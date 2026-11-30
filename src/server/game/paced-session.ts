import type { AnswerValue } from "../../shared/answer-match.ts";
import type { AvatarChoice } from "../../shared/avatars.ts";
import { randomAvatar } from "../../shared/avatars.ts";
import type { GameMode } from "../../shared/mode-entries.ts";
import type { Pacing, QuestionError, QuestionView } from "../../shared/mode-views.ts";
import type { ShuffleOptions } from "../../shared/protocol.ts";
import type { Question } from "../../shared/quiz-schema.ts";
import { BroadcastHold } from "./broadcast-hold.ts";
import type { Clock } from "./common.ts";
import { GameError, realClock } from "./common.ts";
import type { LobbyFacts } from "./lobby-facts.ts";
import type { PacedAnswer, PacedAnswerer, PacedPhase } from "./paced-round.ts";
import { PacedRound } from "./paced-round.ts";
import { GameFinish } from "./phase-timer.ts";
import type { Podium, PodiumPlayer } from "./podium.ts";
import { emptyPodium } from "./podium.ts";
import type { BasePlayer, DepartureReason } from "./roster.ts";
import { Roster } from "./roster.ts";
import type { HubStart } from "./start-context.ts";

interface HubCallbacks<G> {
  onChange?: () => void;
  onActivity?: (playerId: string) => void;
  onFinish?: (game: G) => void;
}

interface PacedSessionOptions<P, Extra extends string, T, G> {
  game: G;
  clock?: Clock;
  rng?: () => number;
  initial: PacedPhase | Extra;
  pacing: Pacing;
  questions: () => readonly Question[];
  source: readonly Question[];
  asked?: () => Iterable<P>;
  opensFrom?: readonly Extra[];
  afterReveal?: readonly Extra[];
  hideAutoCountdown?: boolean;
  settle: () => void;
  advance: () => void;
  cleanup?: () => void;
  podium?: { build: () => T; empty: () => T };
  /** why: the mode's own cleanup when a player is kicked or goes away; the session broadcasts once afterwards. */
  onDeparted?: (player: P, reason: DepartureReason) => void;
  /** why: the mode's state for an accepted join, closing over the game; it runs once per accepted join, after the Roster's nickname and player-cap checks and before the player is in the Roster, so it may change mode state (Showdown's ladder, Racer's bag) but must not read `players` expecting the new player. */
  newJoiner: (base: BasePlayer) => P;
  shuffle?: ShuffleOptions;
  /** why: a mode that intercepts next (Classic's leaderboard, Racer's confidence step) returns true when it handled it; the round's own step is then skipped. */
  onNext?: () => boolean;
  /** why: as onNext, for skip. */
  onSkip?: () => boolean;
  /** why: a mode whose own phases run on pacing (Classic's leaderboard timer) reschedules them; the session broadcasts once afterwards. */
  onSetPacing?: (pacing: Pacing) => void;
  hub: HubCallbacks<G>;
}

type AnswerOf<P> = P extends PacedAnswerer<infer A> ? A : never;

/** why: the fields every Paced host view shows; the shared view shapes name them the same way. */
export interface PacedHostHeader<Phase> {
  phase: Phase;
  pacing: Pacing;
  answeredCount: number;
}

/** why: what a mode still supplies once the session adopts the lobby: its rules, its joiner state, its awards and its podium builder. */
type PacedLobbyOptions<P extends PodiumPlayer, Extra extends string, E extends object, K extends string, G> = Omit<
  PacedSessionOptions<P, Extra, Podium<E, P, K>, G>,
  "game" | "clock" | "rng" | "pacing" | "source" | "shuffle" | "podium" | "hub"
> & {
  /** why: a mode whose lobby players must not run newJoiner (Showdown's ladder, Racer's bag); without it they get the newJoiner state. */
  lobbyPlayer?: (base: BasePlayer) => P;
  awards: Readonly<Record<K, string>>;
  podium: { build: () => Podium<E, P, K> };
};

export class PacedSession<P extends BasePlayer & PacedAnswerer<{ correct: boolean }>, Extra extends string, T = never, G = unknown> {
  private readonly round: PacedRound<Extra | "podium">;
  readonly clock: Clock;
  readonly rng: () => number;
  private shuffleOptions: Readonly<ShuffleOptions>;
  private readonly roster = new Roster<P>();
  private readonly gameFinish: GameFinish<PacedPhase | Extra | "podium", T>;
  private readonly onChange: () => void;
  private readonly onActivity: (playerId: string) => void;
  private readonly onDeparted: (player: P, reason: DepartureReason) => void;
  private readonly hold: BroadcastHold;
  private readonly newJoiner: (base: BasePlayer) => P;
  private started = false;
  private readonly onNext: () => boolean;
  private readonly onSkip: () => boolean;
  private readonly onSetPacing: (pacing: Pacing) => void;

  static fromLobby<P extends BasePlayer & PodiumPlayer & PacedAnswerer<{ correct: boolean }>, Extra extends string, E extends object, K extends string, G>(
    lobby: LobbyFacts<GameMode>,
    ctx: HubStart<G>,
    game: G,
    opts: PacedLobbyOptions<P, Extra, E, K, G>,
  ): PacedSession<P, Extra, Podium<E, P, K>, G> {
    const { lobbyPlayer, awards, podium, ...rules } = opts;
    const session = new PacedSession<P, Extra, Podium<E, P, K>, G>({
      ...rules,
      game,
      clock: ctx.clock,
      rng: ctx.rng,
      pacing: lobby.pacing,
      source: lobby.quiz.questions,
      shuffle: lobby.shuffle,
      podium: { build: podium.build, empty: () => emptyPodium<E, P, K>(awards) },
      hub: { onChange: ctx.onChange, onActivity: ctx.onActivity, onFinish: ctx.onFinish },
    });
    session.roster.adoptFrom(lobby.players, lobbyPlayer ?? opts.newJoiner);
    return session;
  }

  constructor(opts: PacedSessionOptions<P, Extra, T, G>) {
    this.clock = opts.clock ?? realClock;
    this.rng = opts.rng ?? Math.random;
    this.shuffleOptions = opts.shuffle ?? { questions: false, answers: false };
    this.newJoiner = opts.newJoiner;
    this.onNext = opts.onNext ?? (() => false);
    this.onSkip = opts.onSkip ?? (() => false);
    this.onSetPacing = opts.onSetPacing ?? (() => {});
    this.hold = new BroadcastHold(opts.hub.onChange ?? (() => {}));
    const onChange = this.hold.changed;
    this.onChange = onChange;
    this.onActivity = opts.hub.onActivity ?? (() => onChange());
    this.onDeparted = opts.onDeparted ?? (() => {});
    const asked = opts.asked;
    const onFinish = opts.hub.onFinish;
    this.round = new PacedRound<Extra | "podium">(this.clock, {
      initial: opts.initial,
      pacing: opts.pacing,
      questions: opts.questions,
      source: opts.source,
      asked: asked ?? (() => this.players.values()),
      opensFrom: opts.opensFrom,
      afterReveal: opts.afterReveal,
      hideAutoCountdown: opts.hideAutoCountdown,
      settle: opts.settle,
      advance: opts.advance,
      onChange,
    });
    this.gameFinish = new GameFinish<PacedPhase | Extra | "podium", T>(this.round.phases, "podium", {
      cleanup: opts.cleanup,
      podium: opts.podium,
      onFinish: () => onFinish?.(opts.game),
      onChange,
    });
  }

  get phase(): PacedPhase | Extra | "podium" {
    return this.round.phase;
  }

  get shuffle(): Readonly<ShuffleOptions> {
    return this.shuffleOptions;
  }

  setShuffle(opts: ShuffleOptions): void {
    if (this.started) throw new GameError("Shuffle can only be changed before the game starts");
    this.shuffleOptions = { questions: !!opts.questions, answers: !!opts.answers };
    this.onChange();
  }

  get pacing(): Pacing {
    return this.round.pacing;
  }

  get players(): Map<string, P> {
    return this.roster.players;
  }

  get finished(): boolean {
    return this.gameFinish.finished;
  }

  get podium(): T {
    return this.gameFinish.podium;
  }

  errors(): QuestionError[] {
    return this.round.errors(this.players.values());
  }

  /** why: no onJoined hook (ADR-0001): the mode's newJoiner does its join work; the session broadcasts once. */
  join(rawNickname: unknown, avatar?: AvatarChoice | null): P {
    if (this.finished) throw new GameError("This game has finished");
    const player = this.roster.add(rawNickname, avatar ?? randomAvatar(this.rng), this.newJoiner);
    this.onChange();
    return player;
  }

  byToken(token: unknown): P | null {
    return this.roster.byToken(token);
  }

  kick(playerId: string): P | null {
    const player = this.roster.remove(playerId);
    if (player) this.depart(player, "kicked");
    return player;
  }

  setConnected(playerId: string, connected: boolean): void {
    const player = this.roster.setConnected(playerId, connected);
    if (!player) return;
    if (connected) this.onChange();
    else this.depart(player, "away");
  }

  private depart(player: P, reason: DepartureReason): void {
    this.hold.once(() => {
      this.onDeparted(player, reason);
      this.round.closeIfAllAnswered();
    });
  }

  /** why: the round refuses late, repeated or wrong-question answers; shape builds the recorded answer with the mode's scoring. Closes the question once everyone asked has answered, broadcasting once. */
  answer(playerId: string, qIndex: number, value: AnswerValue, shape: (answer: PacedAnswer) => AnswerOf<P>): boolean {
    // checked: P is a PacedAnswerer of AnswerOf<P> by the constraint on P.
    const player = this.players.get(playerId) as PacedAnswerer<AnswerOf<P>> | undefined;
    if (!this.round.take(player, qIndex, value, shape)) return false;
    this.answered(playerId);
    return true;
  }

  get currentQuestion(): Question | null {
    return this.round.currentQuestion;
  }

  get revealed(): boolean {
    return this.round.revealed;
  }

  /** why: sets the question index without its intro, for a mode whose own phase comes first (Racer's confidence step). */
  begin(index: number): void {
    this.round.begin(index);
  }

  intro(index: number): void {
    this.round.intro(index);
  }

  open(): void {
    this.round.open();
  }

  questionView(): QuestionView | null {
    return this.round.view();
  }

  shownAnswer(player: P): AnswerOf<P> | undefined {
    // checked: P is a PacedAnswerer of AnswerOf<P> by the constraint on P.
    return this.round.shownAnswer(player as PacedAnswerer<AnswerOf<P>>);
  }

  get qIndex(): number {
    return this.round.qIndex;
  }

  hostHeader(): PacedHostHeader<PacedPhase | Extra | "podium"> {
    const qIndex = this.round.qIndex;
    let answeredCount = 0;
    for (const p of this.players.values()) if (p.answers[qIndex]) answeredCount++;
    return { phase: this.phase, pacing: this.pacing, answeredCount };
  }

  phoneHeader(): { phase: PacedPhase | Extra | "podium" } {
    return { phase: this.phase };
  }

  phaseRemainingMs(): number {
    return this.round.phases.remainingMs();
  }

  /** why: the scheduled phase's deadline, for a mode that refuses moves once it passes. */
  phaseEndsAt(): number {
    return this.round.phases.endsAt;
  }

  phaseDurationMs(): number {
    return this.round.phases.durationMs;
  }

  /** why: Showdown's reveal animation resumes from here after a reconnect; zero outside the reveal. */
  revealElapsedMs(): number {
    return this.phase === "reveal" ? Math.max(0, this.clock.now() - this.round.phases.enteredAtMs) : 0;
  }

  /** why: a mode's own phase, with a countdown the views show unless hidden; the round's phases stay with the round. */
  schedule(phase: Extra, ms: number, then: () => void, { hidden = false }: { hidden?: boolean } = {}): void {
    this.round.phases.set(phase, ms, then, { hidden });
  }

  enterPhase(phase: Extra): void {
    this.round.phases.enter(phase);
  }

  cancelPhase(): void {
    this.round.phases.cancelPhase();
  }

  answered(playerId: string): void {
    if (!this.round.closeIfAllAnswered()) this.onActivity(playerId);
  }

  changed(): void {
    this.onChange();
  }

  start(pacing: Pacing | undefined, begin: () => void): void {
    if (this.finished) throw new GameError("This game has finished");
    if (this.started) throw new GameError("The game has already started");
    if (this.players.size === 0) throw new GameError("Wait for at least one player to join");
    this.started = true;
    try {
      if (pacing) this.round.pacing = pacing;
      begin();
    } catch (err) {
      this.started = false;
      throw err;
    }
  }

  setPacing(pacing: Pacing): void {
    this.round.setPacing(pacing);
    this.onSetPacing(pacing);
    this.onChange();
  }

  next(): void {
    if (!this.onNext()) this.round.next();
  }

  skip(): void {
    if (!this.onSkip()) this.round.skip();
  }

  end(): void {
    if (this.finished) return;
    if (this.phase === "open") this.round.close();
    this.gameFinish.finish();
  }

  dispose(): void {
    this.round.phases.dispose();
  }
}

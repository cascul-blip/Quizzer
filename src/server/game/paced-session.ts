import type { AnswerValue } from "../../shared/answer-match.ts";
import { checkAnswer, MAX_TYPED_ANSWER } from "../../shared/answer-match.ts";
import type { AvatarChoice } from "../../shared/avatars.ts";
import { randomAvatar } from "../../shared/avatars.ts";
import type { GameMode } from "../../shared/mode-entries.ts";
import type { Pacing, QuestionError, QuestionView } from "../../shared/mode-views.ts";
import type { ShuffleOptions } from "../../shared/protocol.ts";
import type { Question } from "../../shared/quiz-schema.ts";
import { BroadcastHold } from "./broadcast-hold.ts";
import type { Clock } from "./common.ts";
import { AUTO_REVEAL_MS, GameError, GRACE_MS, realClock, topErrors } from "./common.ts";
import type { LobbyChoices, LobbyFacts } from "./lobby-facts.ts";
import { GameFinish, PhaseTimer } from "./phase-timer.ts";
import type { Podium, PodiumPlayer } from "./podium.ts";
import { emptyPodium } from "./podium.ts";
import type { BasePlayer, DepartureReason } from "./roster.ts";
import { Roster } from "./roster.ts";
import type { HubStart } from "./start-context.ts";

export const INTRO_MS = 3000;
const TYPED_ANSWER_OPTION = -1;
const BEFORE_FIRST_QUESTION = -1;

export type PacedPhase = "intro" | "open" | "reveal";

export interface PacedAnswer {
  option: number;
  text?: string;
  correct: boolean;
  msSinceOpen: number;
}

export interface PacedAnswerer<A> {
  connected: boolean;
  answers: (A | undefined)[];
}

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
  /** why: the Lobby choices the game starts with; their pacing is the session's starting pacing. */
  choices: LobbyChoices;
  /** why: read each time, as Classic reshuffles it when the game starts. */
  questions: () => readonly Question[];
  /** why: the quiz's own questions; played copies may repeat or reorder options, so errors are counted per source question by id. */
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
  /** why: a mode that intercepts next (Classic's leaderboard, Racer's confidence step) returns true when it handled it; the session's own step is then skipped. */
  onNext?: () => boolean;
  /** why: as onNext, for skip. */
  onSkip?: () => boolean;
  /** why: a mode whose own phases run on pacing (Classic's leaderboard timer) reschedules them; the session broadcasts once afterwards. */
  onSetPacing?: (pacing: Pacing) => void;
  /** why: shapes and scores an accepted Paced answer before the question can close; defaults to storing the PacedAnswer as-is. */
  onAnswer?: (answer: PacedAnswer, player: P) => AnswerOf<P>;
  /** why: Classic's host view kept the last question's answered count on the podium; the other modes count only while a question is open or revealed. */
  countsAnsweredOnPodium?: boolean;
  hub: HubCallbacks<G>;
}

type AnswerOf<P> = P extends PacedAnswerer<infer A> ? A : never;

/** why: the fields every Paced host view shows; the shared view shapes name them the same way. */
export interface PacedHostHeader<Phase> {
  phase: Phase;
  pacing: Pacing;
  answeredCount: number;
}

/** why: which phase-timer fields a mode's views show: Classic none, Memory Game the time left, Racer and Showdown the time left and the phase length. */
export type PhaseTimeFields = "remaining" | "remaining and duration";

interface PhaseRemaining {
  phaseRemainingMs: number;
}

interface PhaseTiming extends PhaseRemaining {
  phaseDurationMs: number;
}

/** why: what a mode still supplies once the session adopts the lobby: its rules, its joiner state, its awards and its podium builder. */
type PacedLobbyOptions<P extends PodiumPlayer, Extra extends string, E extends object, K extends string, G> = Omit<
  PacedSessionOptions<P, Extra, Podium<E, P, K>, G>,
  "game" | "clock" | "rng" | "choices" | "source" | "shuffle" | "podium" | "hub"
> & {
  /** why: a mode whose lobby players must not run newJoiner (Showdown's ladder, Racer's bag); without it they get the newJoiner state. */
  lobbyPlayer?: (base: BasePlayer) => P;
  awards: Readonly<Record<K, string>>;
  podium: { build: () => Podium<E, P, K> };
};

export class PacedSession<P extends BasePlayer & PacedAnswerer<{ correct: boolean }>, Extra extends string, T = never, G = unknown> {
  readonly clock: Clock;
  readonly rng: () => number;
  private readonly phases: PhaseTimer<PacedPhase | Extra | "podium">;
  private currentQuestionIndex = BEFORE_FIRST_QUESTION;
  private currentPacing: Pacing;
  private openedAt = 0;
  private readonly questions: () => readonly Question[];
  private readonly source: readonly Question[];
  private readonly opensFrom?: readonly Extra[];
  private readonly afterReveal?: readonly Extra[];
  private readonly hideAutoCountdown?: boolean;
  private readonly settle: () => void;
  private readonly advance: () => void;
  private shuffleOptions: Readonly<ShuffleOptions>;
  private readonly roster = new Roster<P>();
  private readonly gameFinish: GameFinish<PacedPhase | Extra | "podium", T>;
  private readonly onChange: () => void;
  private readonly onActivity: (playerId: string) => void;
  private readonly onDeparted: (player: P, reason: DepartureReason) => void;
  private readonly hold: BroadcastHold;
  private readonly newJoiner: (base: BasePlayer) => P;
  private started = false;
  private readonly lobbyChoices: LobbyChoices;
  private readonly onNext: () => boolean;
  private readonly onSkip: () => boolean;
  private readonly onSetPacing: (pacing: Pacing) => void;
  private readonly onAnswer: (answer: PacedAnswer, player: P) => AnswerOf<P>;
  private readonly asked?: () => Iterable<P>;
  private readonly countsAnsweredOnPodium: boolean;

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
      choices: lobby.choices,
      source: lobby.quiz.questions,
      shuffle: lobby.shuffle,
      podium: { build: podium.build, empty: () => emptyPodium<E, P, K>(awards) },
      hub: { onChange: ctx.onChange, onActivity: ctx.onActivity, onFinish: ctx.onFinish },
    });
    session.roster.adoptFrom(lobby.players, lobbyPlayer ?? opts.newJoiner);
    return session;
  }

  constructor(opts: PacedSessionOptions<P, Extra, T, G>) {
    this.lobbyChoices = opts.choices;
    this.clock = opts.clock ?? realClock;
    this.rng = opts.rng ?? Math.random;
    this.phases = new PhaseTimer<PacedPhase | Extra | "podium">(this.clock, opts.initial);
    this.currentPacing = opts.choices.pacing;
    this.questions = opts.questions;
    this.source = opts.source;
    this.opensFrom = opts.opensFrom;
    this.afterReveal = opts.afterReveal;
    this.hideAutoCountdown = opts.hideAutoCountdown;
    this.settle = opts.settle;
    this.advance = opts.advance;
    this.shuffleOptions = opts.shuffle ?? { questions: false, answers: false };
    this.newJoiner = opts.newJoiner;
    this.onNext = opts.onNext ?? (() => false);
    this.onSkip = opts.onSkip ?? (() => false);
    this.onSetPacing = opts.onSetPacing ?? (() => {});
    // checked: when a mode omits onAnswer, its stored answer type is PacedAnswer itself.
    this.onAnswer = opts.onAnswer ?? ((answer) => answer as AnswerOf<P>);
    this.asked = opts.asked;
    this.countsAnsweredOnPodium = opts.countsAnsweredOnPodium ?? false;
    this.hold = new BroadcastHold(opts.hub.onChange ?? (() => {}));
    const onChange = this.hold.changed;
    this.onChange = onChange;
    this.onActivity = opts.hub.onActivity ?? (() => onChange());
    this.onDeparted = opts.onDeparted ?? (() => {});
    const onFinish = opts.hub.onFinish;
    this.gameFinish = new GameFinish<PacedPhase | Extra | "podium", T>(this.phases, "podium", {
      cleanup: opts.cleanup,
      podium: opts.podium,
      onFinish: () => onFinish?.(opts.game),
      onChange,
    });
  }

  get phase(): PacedPhase | Extra | "podium" {
    return this.phases.phase;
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
    return this.currentPacing;
  }

  /** why: the Lobby choices the session adopted, with the live pacing. */
  get choices(): LobbyChoices {
    return { ...this.lobbyChoices, pacing: this.currentPacing };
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

  /** why: counted per source question over every copy played; unanswered doesn't count. */
  errors(): QuestionError[] {
    const sourceIndex = new Map(this.source.map((q, i) => [q.id, i]));
    const wrong = this.source.map(() => 0);
    const played = this.questions();
    for (const p of this.players.values()) {
      played.forEach((q, slot) => {
        const answer = p.answers[slot];
        if (answer && !answer.correct) wrong[sourceIndex.get(q.id)!]!++;
      });
    }
    return topErrors(this.source, wrong);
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
      this.closeIfAllAnswered();
    });
  }

  /** why: refuses late, repeated or wrong-question answers, and when asked is set only asked players may answer; onAnswer shapes and scores the answer before the question can close. Closes the question once everyone asked has answered, broadcasting once. */
  answer(playerId: string, qIndex: number, value: AnswerValue): boolean {
    const player = this.players.get(playerId);
    if (!player) return false;
    if (this.asked) {
      let isAsked = false;
      for (const p of this.asked()) {
        if (p === player) {
          isAsked = true;
          break;
        }
      }
      if (!isAsked) return false;
    }
    const q = this.currentQuestion;
    if (!q || !this.accepts(qIndex) || player.answers[qIndex]) return false;
    const correct = checkAnswer(q, value);
    if (correct === null) return false;
    const choice = typeof value === "string" ? { option: TYPED_ANSWER_OPTION, text: value.slice(0, MAX_TYPED_ANSWER) } : { option: value };
    const answer = this.onAnswer({ ...choice, correct, msSinceOpen: Math.max(0, this.clock.now() - this.openedAt) }, player);
    // checked: P is a PacedAnswerer of AnswerOf<P> by the constraint on P.
    (player as PacedAnswerer<AnswerOf<P>>).answers[qIndex] = answer;
    if (!this.closeIfAllAnswered()) this.onActivity(playerId);
    return true;
  }

  private accepts(qIndex: number): boolean {
    return this.phase === "open" && qIndex === this.currentQuestionIndex && this.clock.now() <= this.phases.endsAt + GRACE_MS;
  }

  private closeIfAllAnswered(): boolean {
    if (this.phase !== "open") return false;
    const asked = this.asked ? this.asked() : this.players.values();
    const connected = [...asked].filter((p) => p.connected);
    if (connected.length === 0 || !connected.every((p) => p.answers[this.currentQuestionIndex])) return false;
    this.close();
    return true;
  }

  private close(): void {
    if (this.phase !== "open") return;
    this.settle();
    this.phases.enter("reveal");
    this.scheduleAuto();
    this.onChange();
  }

  private scheduleAuto(): void {
    if (this.phase !== "reveal") return;
    if (this.currentPacing === "auto") this.phases.set("reveal", AUTO_REVEAL_MS, () => this.moveOn(), { hidden: this.hideAutoCountdown });
    else this.phases.enter("reveal");
  }

  private moveOn(): void {
    if (this.phase === "reveal") this.advance();
  }

  private isOneOf(phase: PacedPhase | Extra | "podium", phases: readonly Extra[] | undefined): boolean {
    return !!phases?.some((p) => p === phase);
  }

  get currentQuestion(): Question | null {
    return this.questions()[this.currentQuestionIndex] ?? null;
  }

  get revealed(): boolean {
    const phase = this.phase;
    return phase === "reveal" || this.isOneOf(phase, this.afterReveal);
  }

  /** why: sets the question index without its intro, for a mode whose own phase comes first (Racer's confidence step). */
  begin(index: number): void {
    this.assertRunning();
    this.currentQuestionIndex = index;
  }

  intro(index: number): void {
    this.assertRunning();
    this.currentQuestionIndex = index;
    this.phases.set("intro", INTRO_MS, () => this.openQuestion());
    this.onChange();
  }

  open(): void {
    this.assertRunning();
    this.openQuestion();
  }

  private openQuestion(): void {
    const q = this.currentQuestion;
    const from = this.phase;
    if (!q || (from !== "intro" && !this.isOneOf(from, this.opensFrom))) return;
    this.openedAt = this.clock.now();
    this.phases.set("open", q.timeLimitSec * 1000, () => this.close(), { graceMs: GRACE_MS });
    this.onChange();
  }

  /** why: the question and mode-phase verbs move play on, so they are refused before start() and after the game finishes. */
  private assertRunning(): void {
    if (this.finished) throw new GameError("This game has finished");
    if (!this.started) throw new GameError("The game has not started");
  }

  questionView(): QuestionView | null {
    const q = this.currentQuestion;
    if (!q) return null;
    const phase = this.phase;
    const beforeOpen = phase === "intro" || this.isOneOf(phase, this.opensFrom);
    const hidesAcceptedAnswers = q.type === "text" && !this.revealed;
    return {
      index: this.currentQuestionIndex,
      total: this.questions().length,
      ...(q.type === "audio" ? { type: q.type, audio: q.audio } : { type: q.type }),
      text: q.text,
      ...(q.image ? { image: q.image } : {}),
      timeLimitSec: q.timeLimitSec,
      options: beforeOpen || hidesAcceptedAnswers ? [] : q.options,
      ...(q.spots && !beforeOpen ? { spots: q.spots } : {}),
      remainingMs: this.revealed ? 0 : this.phases.remainingMs(),
    };
  }

  shownAnswer(player: P): AnswerOf<P> | undefined {
    // checked: P is a PacedAnswerer of AnswerOf<P> by the constraint on P.
    return this.phase === "open" || this.revealed ? (player as PacedAnswerer<AnswerOf<P>>).answers[this.currentQuestionIndex] : undefined;
  }

  get qIndex(): number {
    return this.currentQuestionIndex;
  }

  /** why: the shared host view fields; the answered count covers the open question and its reveal (Classic's also the podium), and time adds the phase-timer fields the mode's view shows. */
  hostHeader(): PacedHostHeader<PacedPhase | Extra | "podium">;
  hostHeader(time: "remaining"): PacedHostHeader<PacedPhase | Extra | "podium"> & PhaseRemaining;
  hostHeader(time: "remaining and duration"): PacedHostHeader<PacedPhase | Extra | "podium"> & PhaseTiming;
  hostHeader(time?: PhaseTimeFields): PacedHostHeader<PacedPhase | Extra | "podium"> & Partial<PhaseTiming> {
    return { phase: this.phase, pacing: this.currentPacing, answeredCount: this.answeredCount(), ...this.phaseTime(time) };
  }

  phoneHeader(): { phase: PacedPhase | Extra | "podium" };
  phoneHeader(time: "remaining"): { phase: PacedPhase | Extra | "podium" } & PhaseRemaining;
  phoneHeader(time: "remaining and duration"): { phase: PacedPhase | Extra | "podium" } & PhaseTiming;
  phoneHeader(time?: PhaseTimeFields): { phase: PacedPhase | Extra | "podium" } & Partial<PhaseTiming> {
    return { phase: this.phase, ...this.phaseTime(time) };
  }

  private answeredCount(): number {
    const counting = this.phase === "open" || this.revealed || (this.countsAnsweredOnPodium && this.phase === "podium");
    if (!counting) return 0;
    const qIndex = this.currentQuestionIndex;
    let answeredCount = 0;
    for (const p of this.players.values()) if (p.answers[qIndex]) answeredCount++;
    return answeredCount;
  }

  private phaseTime(time: PhaseTimeFields | undefined): Partial<PhaseTiming> {
    if (!time) return {};
    const remaining = { phaseRemainingMs: this.phaseRemainingMs() };
    return time === "remaining" ? remaining : { ...remaining, phaseDurationMs: this.phaseDurationMs() };
  }

  phaseRemainingMs(): number {
    return this.phases.remainingMs();
  }

  /** why: the scheduled phase's deadline, for a mode that refuses moves once it passes. */
  phaseEndsAt(): number {
    return this.phases.endsAt;
  }

  phaseDurationMs(): number {
    return this.phases.durationMs;
  }

  /** why: Showdown's reveal animation resumes from here after a reconnect; zero outside the reveal. */
  revealElapsedMs(): number {
    return this.phase === "reveal" ? Math.max(0, this.clock.now() - this.phases.enteredAtMs) : 0;
  }

  /** why: a mode's own phase, with a countdown the views show unless hidden; the session's own phases stay with the session. */
  schedule(phase: Extra, ms: number, then: () => void, { hidden = false }: { hidden?: boolean } = {}): void {
    this.assertRunning();
    this.phases.set(phase, ms, then, { hidden });
  }

  enterPhase(phase: Extra): void {
    this.assertRunning();
    this.phases.enter(phase);
  }

  cancelPhase(): void {
    this.assertRunning();
    this.phases.cancelPhase();
  }

  /** why: public because modes change state the session does not own (an avatar, Racer's lever, Memory Game's board) and broadcast it through the session's hold. */
  changed(): void {
    this.onChange();
  }

  start(pacing: Pacing | undefined, begin: () => void): void {
    if (this.finished) throw new GameError("This game has finished");
    if (this.started) throw new GameError("The game has already started");
    if (this.players.size === 0) throw new GameError("Wait for at least one player to join");
    this.started = true;
    try {
      if (pacing) this.currentPacing = pacing;
      begin();
    } catch (err) {
      this.started = false;
      throw err;
    }
  }

  setPacing(pacing: Pacing): void {
    this.currentPacing = pacing;
    if (this.phase === "reveal") {
      this.phases.cancelPhase();
      this.scheduleAuto();
    }
    this.onSetPacing(pacing);
    this.onChange();
  }

  next(): void {
    if (this.onNext()) return;
    if (this.phase === "intro") this.openQuestion();
    else if (this.phase === "open") this.close();
    else if (this.phase === "reveal") this.moveOn();
  }

  skip(): void {
    if (this.onSkip()) return;
    if (this.phase === "intro") this.openQuestion();
    else if (this.phase === "open") this.close();
  }

  end(): void {
    if (this.finished) return;
    if (this.phase === "open") this.close();
    this.gameFinish.finish();
  }

  dispose(): void {
    this.phases.dispose();
  }
}

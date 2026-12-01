import type { AnswerValue } from "../../shared/answer-match.ts";
import type { AvatarChoice } from "../../shared/avatars.ts";
import { randomAvatar } from "../../shared/avatars.ts";
import type { GameMode } from "../../shared/mode-entries.ts";
import type { AfterAnswerWaitView, QuestionError } from "../../shared/mode-views.ts";
import type { Question } from "../../shared/quiz-schema.ts";
import { BroadcastHold } from "./broadcast-hold.ts";
import type { Clock } from "./common.ts";
import { GameError, realClock } from "./common.ts";
import type { LobbyChoices, LobbyFacts } from "./lobby-facts.ts";
import { GameFinish, GameLengthClock, PhaseTimer } from "./phase-timer.ts";
import type { Podium } from "./podium.ts";
import { emptyPodium } from "./podium.ts";
import type { BasePlayer, DepartureReason } from "./roster.ts";
import { Roster } from "./roster.ts";
import type { HubStart } from "./start-context.ts";
import type { AnswerTotals, StreamFragment } from "./stream.ts";
import { QuestionStream } from "./stream.ts";

type SessionPhase = "countdown" | "podium";
const SESSION_PHASES: readonly string[] = ["countdown", "podium"] satisfies SessionPhase[];

/** why: one player's Streamed question for their phone: the question fragment and the After-answer wait. */
export interface PlayerQuestionView {
  fragment: StreamFragment;
  wait: AfterAnswerWaitView;
}

export interface StreamedViewFrame<Phase> {
  phase: Phase;
  phaseRemainingMs: number;
  errors: QuestionError[] | null;
}

export type AnswerBroadcast = "changed" | "activity";

/** why: Start of play: the play phase a mode enters when its countdown ends, whether the Game-length clock times it (with an optional handler for when time runs out), and the mode's own work at that moment. */
export type StartOfPlay<Ph extends string> = {
  phase: Ph;
  /** why: the mode's own work, after Begin play and before the one broadcast. */
  onPlay?: () => void;
} & ({ timed: false } | { timed: true; onTimeUp?: () => void });

type NewPlayerState<P> = (base: BasePlayer) => Omit<P, keyof AnswerTotals>;

interface HubCallbacks {
  onChange?: () => void;
  onActivity?: (playerId: string) => void;
  onFinish?: () => void;
}

/** why: the countdown length a Streamed mode gets when it names none; only Kingdom Siege names its own. */
export const STREAMED_COUNTDOWN_MS = 3000;

interface StreamedSessionOptions<P, Ph extends string, T> {
  questions: Question[];
  shuffleAnswers: boolean;
  protect?: boolean;
  clock?: Clock;
  rng?: () => number;
  /** why: a mode with its own countdown length (Kingdom Siege); the others get STREAMED_COUNTDOWN_MS. */
  countdownMs?: number;
  minutes?: number;
  inPlay: (phase: Ph | SessionPhase) => boolean;
  canAnswer: (player: P) => boolean;
  cleanup?: () => void;
  /** why: the mode's own work before the session finishes the game; skipped once it has finished. */
  onEnd?: () => void;
  onDispose?: () => void;
  podium: { build: () => T; empty: () => T };
  onDeparted?: (player: P, reason: DepartureReason) => void;
  /** why: the mode scores an accepted Streamed answer and names the one broadcast it needs. */
  onAnswer: (player: P, correct: boolean) => AnswerBroadcast;
  /** why: the mode's state for a player who joins after the lobby. */
  newJoiner: NewPlayerState<P>;
  /** why: a mode that stops taking players before its podium (Gift Grab's finishing bonus rounds) names that phase and its own refusal. */
  joinsClose?: { phase: NoInfer<Ph>; message: string };
  hub: HubCallbacks;
}

/** why: what a mode still supplies once the session adopts the lobby: its rules, its lobby-player state, its awards and its podium builder. */
type LobbyAdoptionOptions<P extends BasePlayer & AnswerTotals, Ph extends string, E extends object, K extends string> = Omit<
  StreamedSessionOptions<P, Ph, Podium<E, P, K>>,
  "questions" | "shuffleAnswers" | "protect" | "clock" | "rng" | "minutes" | "podium" | "hub"
> & {
  /** why: the mode states its game length: the lobby's minutes for a mode with a game-length clock, null for one without (Robot Attack, Cup of Death). */
  minutes: number | null;
  /** why: a mode whose lobby players start differently from late joiners; without it they get the new joiner's state. Lobby players are adopted while the session is being built, before the game holds it, so the hook receives the session. */
  lobbyPlayer?: (base: BasePlayer, session: StreamedSession<P, Ph, Podium<E, P, K>>) => ReturnType<NewPlayerState<P>>;
  awards: Readonly<Record<K, string>>;
  podium: { build: () => Podium<E, P, K> };
};

export class StreamedSession<P extends BasePlayer & AnswerTotals, Ph extends string, T = unknown> {
  private readonly roster = new Roster<P>();
  private readonly stream: QuestionStream<P>;
  private readonly phases: PhaseTimer<Ph | SessionPhase>;
  readonly clock: Clock;
  readonly rng: () => number;
  choices!: LobbyChoices;
  private readonly gameFinish: GameFinish<Ph | SessionPhase, T>;
  private readonly gameLength: GameLengthClock<Ph | SessionPhase> | null;
  /** why: the lobby's game length in ms; 0 for a mode without a game-length clock. */
  readonly gameLengthMs: number;
  private readonly countdownMs: number;
  private readonly inPlay: (phase: Ph | SessionPhase) => boolean;
  private readonly onChange: () => void;
  private readonly onActivity: (playerId: string) => void;
  private readonly onDeparted: (player: P, reason: DepartureReason) => void;
  private readonly onEnd: () => void;
  private readonly onAnswer: (player: P, correct: boolean) => AnswerBroadcast;
  private readonly onDispose: () => void;
  private readonly newJoiner: NewPlayerState<P>;
  private readonly joinsClose: { phase: Ph | SessionPhase; message: string };
  private readonly hold: BroadcastHold;
  private started = false;

  constructor(opts: StreamedSessionOptions<P, Ph, T>) {
    this.clock = opts.clock ?? realClock;
    this.rng = opts.rng ?? Math.random;
    this.countdownMs = opts.countdownMs ?? STREAMED_COUNTDOWN_MS;
    this.inPlay = opts.inPlay;
    this.phases = new PhaseTimer<Ph | SessionPhase>(this.clock, "countdown", this.countdownMs);
    this.stream = new QuestionStream<P>(opts.questions, opts.shuffleAnswers, this.rng, this.clock, {
      penalizeGuessing: opts.protect,
      canAnswer: opts.canAnswer,
    });
    this.hold = new BroadcastHold(opts.hub.onChange ?? (() => {}));
    const onChange = this.hold.changed;
    this.onChange = onChange;
    this.onActivity = opts.hub.onActivity ?? (() => onChange());
    this.onDeparted = opts.onDeparted ?? (() => {});
    this.onEnd = opts.onEnd ?? (() => {});
    this.onAnswer = opts.onAnswer;
    this.newJoiner = opts.newJoiner;
    this.joinsClose = opts.joinsClose ?? { phase: "podium", message: "This game has finished" };
    this.onDispose = opts.onDispose ?? (() => {});
    const onFinish = opts.hub.onFinish ?? (() => {});
    this.gameFinish = new GameFinish<Ph | SessionPhase, T>(this.phases, "podium", { cleanup: opts.cleanup, podium: opts.podium, onFinish, onChange });
    this.gameLength = opts.minutes === undefined ? null : new GameLengthClock(this.phases, this.gameFinish);
    this.gameLengthMs = (opts.minutes ?? 0) * 60_000;
  }

  /** why: the session adopts the lobby (players, choices, shuffle answers, Protect, game length), wires the hub callbacks with onFinish handing back the game, and builds the empty podium from the mode's awards. */
  static fromLobby<P extends BasePlayer & AnswerTotals, Ph extends string, E extends object, K extends string, G>(
    lobby: LobbyFacts<GameMode>,
    ctx: HubStart<G>,
    game: G,
    opts: LobbyAdoptionOptions<P, Ph, E, K>,
  ): StreamedSession<P, Ph, Podium<E, P, K>> {
    const { lobbyPlayer, minutes, awards, podium, ...rules } = opts;
    const session = new StreamedSession<P, Ph, Podium<E, P, K>>({
      ...rules,
      questions: lobby.quiz.questions,
      shuffleAnswers: lobby.shuffle.answers,
      protect: lobby.protect,
      minutes: minutes ?? undefined,
      clock: ctx.clock,
      rng: ctx.rng,
      podium: { build: podium.build, empty: () => emptyPodium<E, P, K>(awards) },
      hub: { onChange: ctx.onChange, onActivity: ctx.onActivity, onFinish: () => ctx.onFinish(game) },
    });
    session.adoptLobby(lobby, lobbyPlayer ? (base) => lobbyPlayer(base, session) : opts.newJoiner);
    return session;
  }

  get phase(): Ph | SessionPhase {
    return this.phases.phase;
  }

  viewFrame(): StreamedViewFrame<Ph | SessionPhase> {
    return { phase: this.phase, phaseRemainingMs: this.phases.remainingMs(), errors: this.stream.errorsWhen(this.phase === "podium") };
  }

  get players(): Map<string, P> {
    return this.roster.players;
  }

  connectedPlayers(): P[] {
    return this.roster.connectedPlayers();
  }

  get podium(): T {
    return this.gameFinish.podium;
  }

  adoptLobby(lobby: { players: readonly BasePlayer[]; choices: LobbyChoices }, newPlayer: NewPlayerState<P>): void {
    this.choices = lobby.choices;
    this.roster.adoptFrom(lobby.players, (base) => this.register(base, newPlayer));
  }

  join(rawNickname: unknown, avatar?: AvatarChoice | null): P {
    if (this.phase === "podium" || this.phase === this.joinsClose.phase) throw new GameError(this.joinsClose.message);
    const player = this.roster.add(rawNickname, avatar ?? randomAvatar(this.rng), (base) => this.register(base, this.newJoiner));
    this.stream.openOnJoin(player, this.inPlay(this.phase));
    this.onChange();
    return player;
  }

  private register(base: BasePlayer, newPlayer: NewPlayerState<P>): P {
    // checked: registerPlayer adds the AnswerTotals that newPlayer leaves out, so the result has every field of P.
    return this.stream.registerPlayer(newPlayer(base)) as P;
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

  /** why: every broadcast the hook or the parts it moves would send is held back, so a Departure reaches phones once. */
  private depart(player: P, reason: DepartureReason): void {
    this.hold.once(() => this.onDeparted(player, reason));
  }

  answer(playerId: string, seq: number, value: AnswerValue): { player: P; correct: boolean } | null {
    const player = this.players.get(playerId);
    if (!player || this.phase === "podium") return null;
    const correct = this.stream.answer(player, seq, value);
    if (correct === null) return null;
    if (this.onAnswer(player, correct) === "changed") this.onChange();
    else this.onActivity(player.id);
    return { player, correct };
  }

  changed(): void {
    this.onChange();
  }

  activity(playerId: string): void {
    this.onActivity(playerId);
  }

  /** why: the session runs the mode's Start of play when the countdown ends. */
  start(play: StartOfPlay<Ph>): void {
    this.startCountdown(() => this.startPlay(play));
  }

  /** why: for a mode whose play begins inside a later phase of its own (Sled, Robot, Cup, Siege): the session runs only the countdown, then hands over, and the mode calls Begin play itself. */
  startOwnPlay(afterCountdown: () => void): void {
    this.startCountdown(afterCountdown);
  }

  private startCountdown(afterCountdown: () => void): void {
    this.assertNotFinished();
    if (this.started) throw new GameError("The game has already started");
    if (this.players.size === 0) throw new GameError("Wait for at least one player to join");
    this.started = true;
    this.phases.set("countdown", this.countdownMs, afterCountdown);
    this.onChange();
  }

  private startPlay(play: StartOfPlay<Ph>): void {
    if (this.phase !== "countdown") return;
    if (play.timed) this.startGameLength(play.phase, play.onTimeUp);
    else this.enterPhase(play.phase);
    this.beginPlay();
    play.onPlay?.();
    this.onChange();
  }

  /** why: Begin play: each mode deals every current player their first Streamed question when its play starts; later joiners get one on joining. */
  beginPlay(): void {
    for (const p of this.players.values()) this.stream.open(p);
  }

  /** why: a mode's own phase, with a countdown the views show unless hidden; the countdown and podium stay with the session. */
  schedule(phase: Ph, ms: number, then: () => void, { hidden = false }: { hidden?: boolean } = {}): void {
    this.assertModePhase(phase);
    this.phases.set(phase, ms, then, { hidden });
  }

  enterPhase(phase: Ph): void {
    this.assertModePhase(phase);
    this.phases.enter(phase);
  }

  cancelPhase(): void {
    this.phases.cancelPhase();
  }

  phaseRemainingMs(): number {
    return this.phases.remainingMs();
  }

  phaseDurationMs(): number {
    return this.phases.durationMs;
  }

  private assertNotFinished(): void {
    if (this.finished) throw new GameError("This game has finished");
  }

  private assertModePhase(phase: string): void {
    this.assertNotFinished();
    if (SESSION_PHASES.includes(phase)) throw new GameError(`The session owns the ${phase} phase`);
  }

  /** why: a per-player or mode deadline lives only here; setting a slot again replaces it, and dispose cancels them all. */
  setSlot(slot: string, ms: number, then: () => void): void {
    this.assertNotFinished();
    this.phases.after(slot, ms, then);
  }

  cancelSlot(slot: string): void {
    this.phases.cancel(slot);
  }

  slotRemainingMs(slot: string): number | null {
    return this.phases.slotRemainingMs(slot);
  }

  /** why: once the game has finished every mode's canAnswer is false anyway, and a player missing from the Podium has no question state to read. */
  playerQuestion(player: P): PlayerQuestionView {
    if (this.finished) return { fragment: { question: null, feedback: null }, wait: { activityKey: 0, remainingMs: 0 } };
    return { fragment: this.stream.fragment(player), wait: this.stream.afterAnswerWaitView(player) };
  }

  /** why: a mode that holds a player's next step starts it when the After-answer wait is over. */
  feedbackEndsAt(player: P): number {
    return this.stream.feedbackEndsAt(player);
  }

  /** why: a mode hands a player back to questions without cutting an After-answer wait short. */
  resume(player: P): void {
    this.stream.resume(player);
  }

  startGameLength(playing: Ph, atDeadline?: () => void): void {
    if (!this.gameLength) throw new GameError("This game has no game length");
    this.gameLength.start(playing, this.gameLengthMs, atDeadline);
  }

  get finished(): boolean {
    return this.gameFinish.finished;
  }

  end(): void {
    if (this.finished) return;
    this.onEnd();
    this.gameFinish.finish();
  }

  dispose(): void {
    this.phases.dispose();
    this.onDispose();
  }
}

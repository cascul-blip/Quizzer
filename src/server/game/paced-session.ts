import type { AvatarChoice } from "../../shared/avatars.ts";
import { randomAvatar } from "../../shared/avatars.ts";
import type { GameMode } from "../../shared/mode-entries.ts";
import type { Pacing, QuestionError } from "../../shared/mode-views.ts";
import type { ShuffleOptions } from "../../shared/protocol.ts";
import type { Question } from "../../shared/quiz-schema.ts";
import { BroadcastHold } from "./broadcast-hold.ts";
import type { Clock } from "./common.ts";
import { GameError, realClock } from "./common.ts";
import type { LobbyFacts } from "./lobby-facts.ts";
import type { PacedAnswerer, PacedPhase } from "./paced-round.ts";
import { PacedRound } from "./paced-round.ts";
import { GameFinish } from "./phase-timer.ts";
import type { Podium, PodiumPlayer } from "./podium.ts";
import { emptyPodium } from "./podium.ts";
import type { BasePlayer, DepartureReason } from "./roster.ts";
import { Roster } from "./roster.ts";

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
  newJoiner?: (base: BasePlayer) => P;
  shuffle?: ShuffleOptions;
  hub: HubCallbacks<G>;
}

/** why: what a mode still supplies once the session adopts the lobby: its rules, its joiner state, its awards and its podium builder. */
type PacedLobbyOptions<P extends PodiumPlayer, Extra extends string, E extends object, K extends string, G> = Omit<
  PacedSessionOptions<P, Extra, Podium<E, P, K>, G>,
  "game" | "clock" | "rng" | "pacing" | "source" | "shuffle" | "podium" | "hub" | "newJoiner"
> & {
  newJoiner: (base: BasePlayer) => P;
  /** why: a mode whose lobby players must not run newJoiner (Showdown's ladder, Racer's bag); without it they get the newJoiner state. */
  lobbyPlayer?: (base: BasePlayer) => P;
  awards: Readonly<Record<K, string>>;
  podium: { build: () => Podium<E, P, K> };
};

/** why: the part of the hub's start context the session wires; onFinish receives the game that owns the session. */
export interface HubStart<G> {
  clock?: Clock;
  rng?: () => number;
  onChange: () => void;
  onActivity: (playerId: string) => void;
  onFinish: (game: G) => void;
}

export class PacedSession<P extends BasePlayer & PacedAnswerer<{ correct: boolean }>, Extra extends string, T = never, G = unknown> {
  readonly paced: PacedRound<Extra | "podium">;
  readonly clock: Clock;
  readonly rng: () => number;
  readonly shuffle: Readonly<ShuffleOptions>;
  private readonly roster = new Roster<P>();
  private readonly gameFinish: GameFinish<PacedPhase | Extra | "podium", T>;
  private readonly onChange: () => void;
  private readonly onActivity: (playerId: string) => void;
  private readonly onDeparted: (player: P, reason: DepartureReason) => void;
  private readonly hold: BroadcastHold;
  private readonly newJoiner: ((base: BasePlayer) => P) | undefined;
  private started = false;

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
    this.shuffle = opts.shuffle ?? { questions: false, answers: false };
    this.newJoiner = opts.newJoiner;
    this.hold = new BroadcastHold(opts.hub.onChange ?? (() => {}));
    const onChange = this.hold.changed;
    this.onChange = onChange;
    this.onActivity = opts.hub.onActivity ?? (() => onChange());
    this.onDeparted = opts.onDeparted ?? (() => {});
    const asked = opts.asked;
    const onFinish = opts.hub.onFinish;
    this.paced = new PacedRound<Extra | "podium">(this.clock, {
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
    this.gameFinish = new GameFinish<PacedPhase | Extra | "podium", T>(this.paced.phases, "podium", {
      cleanup: opts.cleanup,
      podium: opts.podium,
      onFinish: () => onFinish?.(opts.game),
      onChange,
    });
  }

  get phase(): PacedPhase | Extra | "podium" {
    return this.paced.phase;
  }

  get pacing(): Pacing {
    return this.paced.pacing;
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
    return this.paced.errors(this.players.values());
  }

  adoptPlayers(players: Iterable<BasePlayer>, newPlayer: (base: BasePlayer) => P): void {
    this.roster.adoptFrom(players, newPlayer);
  }

  addPlayer(rawNickname: unknown, avatar: AvatarChoice | null | undefined, newPlayer: (base: BasePlayer) => P): P {
    if (this.finished) throw new GameError("This game has finished");
    return this.roster.add(rawNickname, avatar ?? randomAvatar(this.rng), newPlayer);
  }

  /** why: no onJoined hook (ADR-0001): the mode's newJoiner does its join work; the session broadcasts once. */
  join(rawNickname: unknown, avatar?: AvatarChoice | null): P {
    const newJoiner = this.newJoiner;
    if (!newJoiner) throw new Error("This Paced session was built without a newJoiner");
    const player = this.addPlayer(rawNickname, avatar, newJoiner);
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
      this.paced.closeIfAllAnswered();
    });
  }

  answered(playerId: string): void {
    if (!this.paced.closeIfAllAnswered()) this.onActivity(playerId);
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
      if (pacing) this.paced.pacing = pacing;
      begin();
    } catch (err) {
      this.started = false;
      throw err;
    }
  }

  setPacing(pacing: Pacing): void {
    this.paced.setPacing(pacing);
    this.onChange();
  }

  next(): void {
    this.paced.next();
  }

  skip(): void {
    this.paced.skip();
  }

  end(): void {
    if (this.finished) return;
    if (this.phase === "open") this.paced.close();
    this.gameFinish.finish();
  }

  dispose(): void {
    this.paced.phases.dispose();
  }
}

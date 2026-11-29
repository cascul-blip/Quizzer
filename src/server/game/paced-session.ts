import type { AvatarChoice } from "../../shared/avatars.ts";
import { randomAvatar } from "../../shared/avatars.ts";
import type { Pacing, QuestionError } from "../../shared/mode-views.ts";
import type { Question } from "../../shared/quiz-schema.ts";
import type { Clock } from "./common.ts";
import { GameError, realClock } from "./common.ts";
import type { PacedAnswerer, PacedPhase } from "./paced-round.ts";
import { PacedRound } from "./paced-round.ts";
import { GameFinish } from "./phase-timer.ts";
import type { BasePlayer } from "./roster.ts";
import { Roster } from "./roster.ts";

interface HubCallbacks<G> {
  onChange?: () => void;
  onActivity?: (playerId: string) => void;
  onFinish?: (game: G) => void;
}

export type DepartureReason = "kicked" | "away";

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
  hub: HubCallbacks<G>;
}

export class PacedSession<P extends BasePlayer & PacedAnswerer<{ correct: boolean }>, Extra extends string, T = never, G = unknown> {
  readonly paced: PacedRound<Extra | "podium">;
  readonly clock: Clock;
  readonly rng: () => number;
  private readonly roster = new Roster<P>();
  private readonly gameFinish: GameFinish<PacedPhase | Extra | "podium", T>;
  private readonly onChange: () => void;
  private readonly onActivity: (playerId: string) => void;
  private readonly onDeparted: (player: P, reason: DepartureReason) => void;
  private started = false;
  /** why: while a Departure runs, change broadcasts from any part are held back and sent once at its end. */
  private departing = false;

  constructor(opts: PacedSessionOptions<P, Extra, T, G>) {
    this.clock = opts.clock ?? realClock;
    this.rng = opts.rng ?? Math.random;
    const hubChange = opts.hub.onChange ?? (() => {});
    const onChange = () => {
      if (!this.departing) hubChange();
    };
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
    const outer = this.departing;
    this.departing = true;
    try {
      this.onDeparted(player, reason);
      this.paced.closeIfAllAnswered();
    } finally {
      this.departing = outer;
    }
    this.onChange();
  }

  answered(playerId: string): void {
    if (!this.paced.closeIfAllAnswered()) this.onActivity(playerId);
  }

  changed(): void {
    this.onChange();
  }

  start(begin: () => void): void {
    if (this.finished) throw new GameError("This game has finished");
    if (this.started) throw new GameError("The game has already started");
    if (this.players.size === 0) throw new GameError("Wait for at least one player to join");
    this.started = true;
    try {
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

  end(): void {
    if (this.finished) return;
    if (this.phase === "open") this.paced.close();
    this.gameFinish.finish();
  }

  dispose(): void {
    this.paced.phases.dispose();
  }
}

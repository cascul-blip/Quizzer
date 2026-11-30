import type { AnswerValue } from "../../shared/answer-match.ts";
import { answerOf } from "../../shared/answer-match.ts";
import type { AvatarChoice } from "../../shared/avatars.ts";
import { keysOf } from "../../shared/keys-of.ts";
import type { GameMode, SharedOf } from "../../shared/mode-entries.ts";
import { SHARED_MODES } from "../../shared/mode-entries.ts";
import type { Pacing, StreamedAnswerMsg } from "../../shared/mode-views.ts";
import type { ModeSettingsMap, PlayerMsg } from "../../shared/protocol.ts";
import type { SeasonTheme } from "../../shared/themed-modes.ts";
import { isSeasonTheme } from "../../shared/themed-modes.ts";
import type { ClassicGame } from "./classic.ts";
import type { Clock } from "./common.ts";
import { GameError } from "./common.ts";
import type { CupGame } from "./cup.ts";
import type { DuelGame } from "./duel.ts";
import type { FightGame } from "./fight.ts";
import type { GiftGame } from "./gift.ts";
import type { LandGame } from "./land.ts";
import type { LobbyFacts } from "./lobby-facts.ts";
import type { MemoryGame } from "./memory.ts";
import type { RacerGame } from "./racer.ts";
import type { ResultsSheet } from "./results.ts";
import type { RobotGame } from "./robot.ts";
import type { BasePlayer } from "./roster.ts";
import type { SiegeGame } from "./siege.ts";
import type { SledGame } from "./sled.ts";
import type { TowerGame } from "./tower.ts";

export interface ModeGame {
  classic: ClassicGame;
  tower: TowerGame;
  sled: SledGame;
  fight: FightGame;
  robot: RobotGame;
  land: LandGame;
  racer: RacerGame;
  cup: CupGame;
  siege: SiegeGame;
  duel: DuelGame;
  gift: GiftGame;
  memory: MemoryGame;
}

export type LiveGame = ModeGame[GameMode];

type MsgTypeOf<M extends GameMode> = SharedOf<M>["msgTypes"][number];

type MsgModeMap = { [T in MsgTypeOf<GameMode>]: { [M in GameMode]: T extends MsgTypeOf<M> ? M : never }[GameMode] };

export function modeListsMsg(mode: GameMode, type: string): boolean {
  const lists: readonly string[] = SHARED_MODES[mode].msgTypes;
  return lists.includes(type);
}

export function modeOfMsg(type: string): GameMode | undefined {
  return keysOf(SHARED_MODES).find((mode) => modeListsMsg(mode, type));
}

type ModeMsgType = keyof MsgModeMap;

export const EVERY_MSG_HAS_A_MODE: [Exclude<PlayerMsg["type"], "join" | "resume">] extends [ModeMsgType] ? true : never = true;

/** why: a message several modes list (the Streamed answer) belongs to each of them. */
export type ModeMsg<M extends GameMode> = Extract<PlayerMsg, { type: { [T in ModeMsgType]: [M] extends [MsgModeMap[T]] ? T : never }[ModeMsgType] }>;

export type RawSettings = Readonly<Record<string, unknown>>;

export interface StartContext {
  clock?: Clock;
  rng?: () => number;
  dataDir: string;
  onChange: () => void;
  onActivity: (playerId: string) => void;
  onTick: () => void;
  onFinish: (game: LiveGame) => void;
}

/** why: the hub reaches a running game's lifecycle commands through its session, not through the game class. */
export interface SessionLifecycle {
  byToken(token: unknown): BasePlayer | null;
  kick(playerId: string): BasePlayer | null;
  setConnected(playerId: string, connected: boolean): void;
  end(): void;
  dispose(): void;
}

export interface PacedControls extends SessionLifecycle {
  readonly pacing: Pacing;
  setPacing(pacing: Pacing): void;
  next(): void;
  skip(): void;
}

type PacedFlag<M extends GameMode> = SharedOf<M>["flags"]["paced"];

type SessionOf<M extends GameMode> = (
  game: ModeGame[M],
) => [PacedFlag<M>] extends [true] ? PacedControls : [PacedFlag<M>] extends [false] ? SessionLifecycle : PacedControls | SessionLifecycle;

/** why: for paced modes whose pacing commands do more than the session's. */
export function pacedControls(session: SessionLifecycle, commands: Pick<PacedControls, "pacing" | "setPacing" | "next" | "skip">): PacedControls {
  return {
    byToken: (token) => session.byToken(token),
    kick: (playerId) => session.kick(playerId),
    setConnected: (playerId, connected) => session.setConnected(playerId, connected),
    end: () => session.end(),
    dispose: () => session.dispose(),
    get pacing() {
      return commands.pacing;
    },
    setPacing: (pacing) => commands.setPacing(pacing),
    next: () => commands.next(),
    skip: () => commands.skip(),
  };
}

export interface FinishContext {
  dataDir: string;
  log: (message: string) => void;
}

export type ModeEntry<M extends GameMode> = SharedOf<M> & ServerModeEntry<M>;

interface ServerModeEntry<M extends GameMode> {
  lobbyControlError?(message: string): string;
  defaultSettings: ModeSettingsMap[M];
  /** why: throws GameError when the change isn't valid. */
  readSettings(raw: RawSettings, current: ModeSettingsMap[M]): ModeSettingsMap[M];
  /** why: the hub installs the returned game before activation so synchronous updates reach the new game. */
  start(lobby: LobbyFacts<M>, ctx: StartContext): { game: ModeGame[M]; log: string | null };
  session: SessionOf<M>;
  teams(settings: ModeSettingsMap[M]): number | null;
  /** why: the hub joins a player through the entry (ADR-0002); a Streamed mode joins through its session, a Paced mode through its game. */
  join(game: ModeGame[M], nickname: unknown, avatar?: AvatarChoice | null): BasePlayer;
  viewBatch?(game: ModeGame[M], send: () => void): void;
  results(game: ModeGame[M]): ResultsSheet;
  finished?(game: ModeGame[M], ctx: FinishContext): void;
  /** why: "resend" makes the phone get its view again; throw GameError to report an error. */
  handle(game: ModeGame[M], playerId: string, msg: ModeMsg<M>): "resend" | void;
}

/** why: a message that still gets here past the compiler's check is a server bug. */
export function unhandled(msg: never): never {
  throw new Error(`No handler for phone message ${(msg as { type: string }).type}`);
}

export function handoffOptions({ clock, rng, onChange, onActivity, onFinish }: StartContext) {
  return { clock, rng, onChange, onActivity, onFinish };
}

export function pickTheme(value: unknown, current: SeasonTheme, mode: string): SeasonTheme {
  if (value === undefined) return current;
  if (!isSeasonTheme(value)) throw new GameError(`Unknown ${mode} theme`);
  return value;
}

type PacedGame = { session: PacedControls & { join(nickname: unknown, avatar?: AvatarChoice | null): BasePlayer } };

type ModesWithPacedSession = { [K in GameMode]: ModeGame[K] extends PacedGame ? K : never }[GameMode];

type PacedModeEntryInput<M extends GameMode> = Omit<ModeEntry<M>, "start" | "session" | "teams" | "join"> & {
  create(lobby: LobbyFacts<M>, ctx: StartContext): ModeGame[M];
  startLog(game: ModeGame[M]): string;
  /** why: for modes whose pacing commands do more than the session's (Classic, Racer). */
  pacingCommands?(game: ModeGame[M]): Pick<PacedControls, "pacing" | "setPacing" | "next" | "skip">;
};

/** why: the counterpart of streamedModeEntry: a Paced mode's entry reaches its game's Paced session for the lifecycle, joining and pacing. */
export function pacedModeEntry<M extends ModesWithPacedSession>(entry: PacedModeEntryInput<M>): ModeEntry<M> {
  const { create, startLog, pacingCommands, ...rest } = entry;
  // checked: ModesWithPacedSession admits only modes whose game is a PacedGame.
  const sessionOf = (game: ModeGame[M]) => (game as PacedGame).session;
  return {
    ...rest,
    session: (game: ModeGame[M]) => (pacingCommands ? pacedControls(sessionOf(game), pacingCommands(game)) : sessionOf(game)),
    teams: () => null,
    join: (game: ModeGame[M], nickname: unknown, avatar?: AvatarChoice | null) => sessionOf(game).join(nickname, avatar),
    start(lobby: LobbyFacts<M>, ctx: StartContext) {
      const game = create(lobby, ctx);
      return { game, log: startLog(game) };
    },
    // checked: the spread entry is ModeEntry<M> but for start, session, teams and join, filled in above; via unknown since ModeEntry<M> over a generic M intersects every mode's facts into never.
  } as unknown as ModeEntry<M>;
}

type StreamedGame = {
  session: { answer(playerId: string, seq: number, value: AnswerValue): object | null; join(nickname: unknown, avatar?: AvatarChoice | null): BasePlayer };
};

/** why: the compiler holds a Streamed mode entry to listing the Streamed answer and to a game that keeps a Streamed session. */
type StreamedAnswerMode = { [K in GameMode]: StreamedAnswerMsg extends ModeMsg<K> ? (ModeGame[K] extends StreamedGame ? K : never) : never }[GameMode];

/** why: the messages a Streamed mode handles itself; its entry routes the Streamed answer. */
export type StreamedModeMsg<M extends GameMode> = Exclude<ModeMsg<M>, StreamedAnswerMsg>;

/** why: the entry builds the game from the lobby facts and the start context, so the session adopts the lobby (#468). */
type StreamedModeEntryInput<M extends GameMode> = Omit<ModeEntry<M>, "handle" | "start" | "session" | "teams" | "join"> & {
  create(lobby: LobbyFacts<M>, ctx: StartContext): ModeGame[M];
  startLog(game: ModeGame[M]): string;
  session?: ModeEntry<M>["session"];
  teams?: ModeEntry<M>["teams"];
  handle(game: ModeGame[M], playerId: string, msg: StreamedModeMsg<M>): "resend" | void;
};

/** why: a Streamed mode's entry routes the shared Streamed answer to its Streamed session (ADR-0002); the mode keeps only its own messages and scores answers in the session's onAnswer hook. */
export function streamedModeEntry<M extends StreamedAnswerMode>(entry: StreamedModeEntryInput<M>): ModeEntry<M> {
  const { create, startLog, ...rest } = entry;
  return {
    // checked: StreamedAnswerMode admits only modes whose game is a StreamedGame, whose session is its lifecycle.
    session: (game: ModeGame[M]) => (game as StreamedGame).session,
    teams: () => null,
    // checked: StreamedAnswerMode admits only modes whose game is a StreamedGame.
    join: (game: ModeGame[M], nickname: unknown, avatar?: AvatarChoice | null) => (game as StreamedGame).session.join(nickname, avatar),
    ...rest,
    start(lobby: LobbyFacts<M>, ctx: StartContext) {
      const game = create(lobby, ctx);
      return { game, log: startLog(game) };
    },
    handle(game: ModeGame[M], playerId: string, msg: ModeMsg<M>) {
      // checked: every message but the Streamed answer is one the mode handles itself.
      if (msg.type !== "streamed.answer") return entry.handle(game, playerId, msg as StreamedModeMsg<M>);
      // checked: StreamedAnswerMode admits only modes whose game is a StreamedGame.
      const session = (game as StreamedGame).session;
      // checked: the type test above leaves only the Streamed answer.
      const answer = msg as StreamedAnswerMsg;
      return session.answer(playerId, Number(answer.seq), answerOf(answer)) ? undefined : "resend";
    },
    // checked: the spread entry is ModeEntry<M> but for start, session and teams, filled in above, and handle, which now takes every ModeMsg<M>; via unknown since ModeEntry<M> over a generic M intersects every mode's facts into never.
  } as unknown as ModeEntry<M>;
}

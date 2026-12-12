import type { AnswerValue } from "../../shared/answer-match.ts";
import { answerOf } from "../../shared/answer-match.ts";
import type { AvatarChoice } from "../../shared/avatars.ts";
import { keysOf } from "../../shared/keys-of.ts";
import type { GameMode, SharedOf } from "../../shared/mode-entries.ts";
import { SHARED_MODES } from "../../shared/mode-entries.ts";
import type { PacedAnswerMsg, Pacing, StreamedAnswerMsg } from "../../shared/mode-views.ts";
import type { ModeSettingsMap, PlayerMsg } from "../../shared/protocol.ts";
import type { SeasonTheme } from "../../shared/themed-modes.ts";
import { isSeasonTheme } from "../../shared/themed-modes.ts";
import { GameError } from "./common.ts";
import type { LobbyFacts } from "./lobby-facts.ts";
import type { ResultsSheet } from "./results.ts";
import type { BasePlayer } from "./roster.ts";
import type { GameStart } from "./start-context.ts";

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

export type StartContext<G = unknown> = GameStart<G>;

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

type SessionOf<M extends GameMode, G> = (
  game: G,
) => [PacedFlag<M>] extends [true] ? PacedControls : [PacedFlag<M>] extends [false] ? SessionLifecycle : PacedControls | SessionLifecycle;

export interface FinishContext {
  dataDir: string;
  log: (message: string) => void;
}

export type ModeEntry<M extends GameMode, G = unknown> = SharedOf<M> & ServerModeEntry<M, G>;

interface ServerModeEntry<M extends GameMode, G> {
  lobbyControlError?(message: string): string;
  defaultSettings: ModeSettingsMap[M];
  /** why: throws GameError when the change isn't valid. */
  readSettings(raw: RawSettings, current: ModeSettingsMap[M]): ModeSettingsMap[M];
  /** why: the hub installs the returned game before activation so synchronous updates reach the new game. */
  start(lobby: LobbyFacts<M>, ctx: StartContext<G>): { game: G; log: string | null };
  session: SessionOf<M, G>;
  teams(settings: ModeSettingsMap[M]): number | null;
  /** why: the hub joins a player through the entry (ADR-0002); each mode joins through its session. */
  join(game: G, nickname: unknown, avatar?: AvatarChoice | null): BasePlayer;
  viewBatch?(game: G, send: () => void): void;
  results(game: G): ResultsSheet;
  finished?(game: G, ctx: FinishContext): void;
  /** why: "resend" makes the phone get its view again; throw GameError to report an error. */
  handle(game: G, playerId: string, msg: ModeMsg<M>): "resend" | void;
}

/** why: a message that still gets here past the compiler's check is a server bug. */
export function unhandled(msg: never): never {
  throw new Error(`No handler for phone message ${(msg as { type: string }).type}`);
}

export function pickTheme(value: unknown, current: SeasonTheme, mode: string): SeasonTheme {
  if (value === undefined) return current;
  if (!isSeasonTheme(value)) throw new GameError(`Unknown ${mode} theme`);
  return value;
}

type PacedGame = {
  session: PacedControls & {
    answer(playerId: string, qIndex: number, value: AnswerValue): boolean;
    join(nickname: unknown, avatar?: AvatarChoice | null): BasePlayer;
  };
};

/** why: the compiler holds a Paced mode entry to listing the Paced answer and to a game that keeps a Paced session. */
type PacedAnswerMode = { [K in GameMode]: [PacedFlag<K>] extends [true] ? (PacedAnswerMsg extends ModeMsg<K> ? K : never) : never }[GameMode];

/** why: the messages a Paced mode handles itself; its entry routes the Paced answer. */
export type PacedModeMsg<M extends GameMode> = Exclude<ModeMsg<M>, PacedAnswerMsg>;

type PacedHandle<M extends GameMode, G> = [PacedModeMsg<M>] extends [never]
  ? { handle?: never }
  : { handle(game: G, playerId: string, msg: PacedModeMsg<M>): "resend" | void };

type PacedModeEntryInput<M extends GameMode, G> = Omit<ModeEntry<M, G>, "handle" | "start" | "session" | "teams" | "join"> &
  PacedHandle<M, G> & {
    create(lobby: LobbyFacts<M>, ctx: StartContext<G>): G;
    /** why: null for a mode whose start the host log never showed (Classic). */
    startLog(game: G): string | null;
  };

/** why: the counterpart of streamedModeEntry: a Paced mode's entry reaches its game's Paced session for the lifecycle, joining, pacing and the shared Paced answer (ADR-0002). */
export function pacedModeEntry<M extends PacedAnswerMode, G extends PacedGame>(entry: PacedModeEntryInput<M, G>): ModeEntry<M, G> {
  const { create, startLog, ...rest } = entry;
  const sessionOf = (game: G) => game.session;
  return {
    ...rest,
    session: sessionOf,
    teams: () => null,
    join: (game: G, nickname: unknown, avatar?: AvatarChoice | null) => sessionOf(game).join(nickname, avatar),
    start(lobby: LobbyFacts<M>, ctx: StartContext<G>) {
      const game = create(lobby, ctx);
      return { game, log: startLog(game) };
    },
    handle(game: G, playerId: string, msg: ModeMsg<M>) {
      // checked: every message but the Paced answer is one the mode handles itself.
      if (msg.type !== "paced.answer") return entry.handle ? entry.handle(game, playerId, msg as PacedModeMsg<M>) : unhandled(msg as never);
      // checked: the type test above leaves only the Paced answer.
      const answer = msg as PacedAnswerMsg;
      return sessionOf(game).answer(playerId, Number(answer.index), answerOf(answer)) ? undefined : "resend";
    },
    // checked: the spread entry is ModeEntry<M, G> but for start, session, teams, join and handle, filled in above; via unknown since ModeEntry<M, G> over a generic M intersects every mode's facts into never.
  } as unknown as ModeEntry<M, G>;
}

type StreamedGame = {
  session: SessionLifecycle & {
    answer(playerId: string, seq: number, value: AnswerValue): object | null;
    join(nickname: unknown, avatar?: AvatarChoice | null): BasePlayer;
  };
};

/** why: the compiler holds a Streamed mode entry to listing the Streamed answer and to a game that keeps a Streamed session. */
type StreamedAnswerMode = { [K in GameMode]: StreamedAnswerMsg extends ModeMsg<K> ? K : never }[GameMode];

/** why: the messages a Streamed mode handles itself; its entry routes the Streamed answer. */
export type StreamedModeMsg<M extends GameMode> = Exclude<ModeMsg<M>, StreamedAnswerMsg>;

/** why: the entry builds the game from the lobby facts and the start context, so the session adopts the lobby (#468). */
type StreamedModeEntryInput<M extends GameMode, G> = Omit<ModeEntry<M, G>, "handle" | "start" | "session" | "teams" | "join"> & {
  create(lobby: LobbyFacts<M>, ctx: StartContext<G>): G;
  startLog(game: G): string;
  session?: ModeEntry<M, G>["session"];
  teams?: ModeEntry<M, G>["teams"];
  handle(game: G, playerId: string, msg: StreamedModeMsg<M>): "resend" | void;
};

/** why: a Streamed mode's entry routes the shared Streamed answer to its Streamed session (ADR-0002); the mode keeps only its own messages and scores answers in the session's onAnswer hook. */
export function streamedModeEntry<M extends StreamedAnswerMode, G extends StreamedGame>(entry: StreamedModeEntryInput<M, G>): ModeEntry<M, G> {
  const { create, startLog, ...rest } = entry;
  return {
    session: (game: G) => game.session,
    teams: () => null,
    join: (game: G, nickname: unknown, avatar?: AvatarChoice | null) => game.session.join(nickname, avatar),
    ...rest,
    start(lobby: LobbyFacts<M>, ctx: StartContext<G>) {
      const game = create(lobby, ctx);
      return { game, log: startLog(game) };
    },
    handle(game: G, playerId: string, msg: ModeMsg<M>) {
      // checked: every message but the Streamed answer is one the mode handles itself.
      if (msg.type !== "streamed.answer") return entry.handle(game, playerId, msg as StreamedModeMsg<M>);
      // checked: the type test above leaves only the Streamed answer.
      const answer = msg as StreamedAnswerMsg;
      return game.session.answer(playerId, Number(answer.seq), answerOf(answer)) ? undefined : "resend";
    },
    // checked: the spread entry is ModeEntry<M, G> but for start, session and teams, filled in above, and handle, which now takes every ModeMsg<M>; via unknown since ModeEntry<M, G> over a generic M intersects every mode's facts into never.
  } as unknown as ModeEntry<M, G>;
}

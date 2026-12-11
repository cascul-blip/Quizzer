import type { AvatarChoice } from "./avatars.ts";
import type { GameMode, ProtocolOf } from "./mode-entries.ts";
import type { HostPlayer, Pacing, TeamInfo } from "./mode-views.ts";
import type { Quiz } from "./quiz-schema.ts";
import type { PatchOp } from "./view-patch.ts";

export const STREAK_MIN = 4;

export interface ShuffleOptions {
  questions: boolean;
  answers: boolean;
}

/** why: shapes let teams be told apart without relying on colour. */
type TeamShape = "circle" | "square" | "triangle" | "diamond" | "star" | "heart";

export const TEAMS = [
  { name: "Red", color: "#d81e3a", shape: "circle" },
  { name: "Blue", color: "#1f5ee0", shape: "square" },
  { name: "Yellow", color: "#f5c400", shape: "triangle" },
  { name: "Cyan", color: "#12b5cb", shape: "diamond" },
  { name: "Purple", color: "#7d3cc8", shape: "star" },
  { name: "Pink", color: "#f0559e", shape: "heart" },
] as const satisfies readonly { name: string; color: string; shape: TeamShape }[];
export const MAX_TEAMS = TEAMS.length;

export type PlayerConnectionMsg =
  /** why: avatar/accessory are the last pick remembered on the phone. */
  { type: "join"; nickname: string; avatar?: string; accessory?: string } | { type: "resume"; token: string } | { type: "player.resync" };

export type PlayerMsg = PlayerConnectionMsg | ProtocolOf<GameMode>["msg"];

export type ModeSettingsMap = { [M in GameMode]: ProtocolOf<M>["settings"] };

export type ModeSettingsInput = { [M in GameMode]: ProtocolOf<M>["settingsInput"] };

export type ModeSettingsMsg = { [M in GameMode]: { type: "host.setModeSettings"; mode: M; settings: ModeSettingsInput[M] } }[GameMode];

export type HostMsg =
  | { type: "host.hello" }
  | { type: "host.open"; quizId: string }
  | { type: "host.start"; pacing: Pacing }
  | { type: "host.setPacing"; pacing: Pacing }
  | { type: "host.setShuffle"; questions: boolean; answers: boolean }
  | { type: "host.setProtect"; on: boolean }
  | { type: "host.setMode"; mode: GameMode }
  | ModeSettingsMsg
  | { type: "host.next" }
  | { type: "host.skip" }
  | { type: "host.kick"; playerId: string }
  | { type: "host.setTeam"; playerId: string; team: number }
  | { type: "host.end" }
  | { type: "host.close" }
  | { type: "host.setAddress"; address: string };

export type ClientMsg = PlayerMsg | HostMsg;

export const ERRORS_SHOWN = 10;

export interface PlayerLobbyView {
  kind: "lobby";
  phase: "lobby";
  title: string;
  mode: GameMode;
  me: { id: string; nickname: string; avatar: AvatarChoice };
  playerCount: number;
  team: TeamInfo | null;
}

type GameplayHostView = ProtocolOf<GameMode>["hostView"];
type GameplayPlayerView = ProtocolOf<GameMode>["playerView"];
export type GameplayPhase = (GameplayHostView | GameplayPlayerView)["phase"];

export type PlayerView =
  | { kind: "none"; game: null }
  | { kind: "none"; game: { title: string; phase: "lobby" | GameplayPhase } }
  | PlayerLobbyView
  | GameplayPlayerView;

export interface JoinInfo {
  url: string;
  qrSvg: string;
  address: string;
  addresses: { address: string; iface: string }[];
  port: number;
}

export type LobbyQuizAvailability =
  | { kind: "playable"; questionCount: number; skippedAudioCount: number }
  | { kind: "blocked"; questionCount: 0; reason: string };

export interface HostLobbyView {
  kind: "lobby";
  phase: "lobby";
  mode: GameMode;
  settings: ModeSettingsMap;
  teams: (TeamInfo & { members: HostPlayer[] })[] | null;
  quiz: Pick<Quiz, "id" | "title"> & LobbyQuizAvailability;
  pacing: Pacing;
  shuffle: ShuffleOptions;
  protect: boolean;
  players: HostPlayer[];
}

export type HostView = { kind: "idle"; phase: "idle"; join: JoinInfo } | ((HostLobbyView | GameplayHostView) & { join: JoinInfo });

export type GameplayPhasesExcludeLobby = AssertTrue<"lobby" extends GameplayPhase ? false : true>;

type AssertTrue<T extends true> = T;

export type ServerMsg =
  /** why: Browser clients reload when the server identity changes so a restarted server can serve updated code. */
  | { type: "hello"; serverId: string }
  | { type: "player.state"; view: PlayerView }
  | { type: "player.patch"; ops: PatchOp[] }
  | { type: "host.state"; view: HostView }
  | { type: "joined"; token: string; playerId: string /** why: question images, for the phone to preload. */; images?: string[] }
  | { type: "kicked" }
  | { type: "resumeFailed" }
  | { type: "error"; message: string };

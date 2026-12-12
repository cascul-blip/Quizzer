import type { AvatarChoice } from "../avatars.ts";
import type { ShipKind, ShipOrientation } from "../battleship-rules.ts";
import type { AfterAnswerWaitView, QuestionError, StreamedAnswerMsg, StreamFeedbackView, StreamQuestionView, SubAward, TeamInfo } from "../mode-views.ts";
import type { ModeProtocol } from "../shared-mode-entry.ts";
import { MOST_CORRECT_LABEL, podiumAwards, sharedModeEntry } from "../shared-mode-entry.ts";

export type BattleshipPhase = "countdown" | "playing" | "podium";
export type BattleshipState = "question" | "action";
export type BattleshipAction = "torpedo" | "sonar";

export const BATTLESHIP_CORRECT_PER_MOVE = 3;
export const BATTLESHIP_SONAR_DURATION_MS = 15_000;
export const BATTLESHIP_ELIMINATED_BANNER_MS = 4_000;

export interface BattleshipSettings {
  teams: number;
}

export interface BattleshipShipView {
  id: string;
  team: number;
  kind: ShipKind;
  length: number;
  cells: number[];
  orientation: ShipOrientation;
  sunk: boolean;
}

export interface BattleshipShotEvent {
  seq: number;
  kind: "miss" | "hit" | "sunk";
  cell: number;
  shooterTeam: number;
  targetTeam: number | null;
  shipKind: ShipKind | null;
  nickname: string;
  avatar: AvatarChoice;
}

export interface BattleshipSonarPing {
  id: number;
  center: number;
  cells: number[];
  team: number;
  count: number;
  nickname: string;
  avatar: AvatarChoice;
  remainingMs: number;
  durationMs: number;
}

export interface BattleshipBoardView {
  size: number;
  misses: number[];
  hits: { cell: number; team: number }[];
  sunkShips: BattleshipShipView[];
  sonarPings: BattleshipSonarPing[];
  revealedShips: BattleshipShipView[] | null;
}

const BATTLESHIP_AWARDS = {
  mostCorrect: MOST_CORRECT_LABEL,
  sharpshooter: "Sharpshooter",
  shipSinker: "Ship sinker",
} as const;

export const BATTLESHIP_PODIUM_AWARDS = podiumAwards(BATTLESHIP_AWARDS, {
  mostCorrect: { icon: "✅", unit: "correct" },
  sharpshooter: { icon: "🎯", unit: "hits" },
  shipSinker: { icon: "⚓", unit: "ships sunk" },
});

export type BattleshipAwardKey = keyof typeof BATTLESHIP_AWARDS;
export type BattleshipAwards = Record<BattleshipAwardKey, SubAward | null>;

export interface HostBattleshipTeam extends TeamInfo {
  intactSquares: number;
  shipsRemaining: number;
  totalShips: number;
  hitsLanded: number;
  correct: number;
  rank: number;
  out: boolean;
  ships: { kind: ShipKind; length: number; sunk: boolean }[];
  members: { id: string; nickname: string; avatar: AvatarChoice; connected: boolean; acting: boolean }[];
}

export interface HostBattleshipState {
  kind: "battleship";
  phase: BattleshipPhase;
  quiz: { id: string; title: string; questionCount: number };
  remainingMs: number;
  board: BattleshipBoardView;
  teams: HostBattleshipTeam[];
  lastShot: BattleshipShotEvent | null;
  playerCount: number;
  awards: BattleshipAwards | null;
  errors: QuestionError[] | null;
}

export interface PlayerBattleshipView {
  kind: "battleship";
  phase: BattleshipPhase;
  title: string;
  remainingMs: number;
  me: {
    id: string;
    nickname: string;
    avatar: AvatarChoice;
    correct: number;
    hits: number;
    misses: number;
    shipsSunk: number;
    sonarScans: number;
  };
  team: TeamInfo;
  teams: TeamInfo[];
  eliminated: boolean;
  eliminatedBannerRemainingMs: number;
  state: BattleshipState;
  towardMove: number;
  question: StreamQuestionView | null;
  feedback: StreamFeedbackView | null;
  board: BattleshipBoardView | null;
  ownShips: BattleshipShipView[] | null;
  actionWait: AfterAnswerWaitView | null;
  result: { teamRank: number; teamCount: number; intactSquares: number; won: boolean; awards: string[] } | null;
}

export type BattleshipMsg = StreamedAnswerMsg | { type: "battleship.torpedo"; cell: number } | { type: "battleship.sonar"; cell: number };

export const battleshipShared = sharedModeEntry<ModeProtocol<BattleshipMsg, BattleshipSettings, HostBattleshipState, PlayerBattleshipView>>()({
  name: "Battleship",
  flags: { paced: false, protect: true },
  lobbyBanner: false,
  msgTypes: ["streamed.answer", "battleship.torpedo", "battleship.sonar"],
  awards: BATTLESHIP_AWARDS,
});

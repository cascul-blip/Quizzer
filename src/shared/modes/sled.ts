import type { AvatarChoice } from "../avatars.ts";
import type { QuestionError, StreamAnswerMsg, StreamFeedbackView, StreamQuestionView, SubAward } from "../mode-views.ts";
import type { ModeProtocol, NoSettings } from "../shared-mode-entry.ts";
import { MOST_CORRECT_LABEL, podiumAwards, sharedModeEntry } from "../shared-mode-entry.ts";

export type SledPhase = "countdown" | "chase" | "escaped" | "trail" | "caught" | "podium";
export const CORRECT_PER_BOOST = 4;

const SLED_AWARDS = { topBooster: "Top booster", sharpestEyes: "Sharpest eyes", mostCorrect: MOST_CORRECT_LABEL } as const;

export const SLED_PODIUM_AWARDS = podiumAwards(SLED_AWARDS, {
  topBooster: { icon: "⚡", unit: "boosts" },
  sharpestEyes: { icon: "👀", unit: "symbols found" },
  mostCorrect: { icon: "🎯", unit: "correct" },
});

export type SledAwardKey = keyof typeof SLED_AWARDS;
export type SledAwards = Record<SledAwardKey, SubAward | null>;

export interface HostSledState {
  kind: "sled";
  phase: SledPhase;
  quiz: { id: string; title: string; questionCount: number };
  level: number;
  distanceMeters: number;
  phaseRemainingMs: number;
  /** why: The projector extrapolates from this send-time gap, measured in seconds of goblin travel. */
  gapSeconds: number;
  /** why: Wire speed is the number of gap seconds the goblin closes per real second, so the projector can extrapolate between views. */
  speed: number;
  maxGap: number;
  boosts: number;
  required: number;
  lastBoost: { seq: number; nickname: string; avatar: AvatarChoice } | null;
  trail: {
    instructors: { nickname: string; index: number; total: number; found: number; groupSize: number; done: boolean }[];
  } | null;
  players: { id: string; nickname: string; avatar: AvatarChoice; connected: boolean; state: "question" | "boost" | "waiting" }[];
  playerCount: number;
  awards: SledAwards | null;
  errors: QuestionError[] | null;
}

export interface PlayerSledView {
  kind: "sled";
  phase: SledPhase;
  title: string;
  level: number;
  distance: number;
  phaseRemainingMs: number;
  me: { id: string; nickname: string; avatar: AvatarChoice; correct: number; boosts: number; trailHits: number };
  state: "question" | "boost" | "waiting";
  towardBoost: number;
  question: StreamQuestionView | null;
  feedback: StreamFeedbackView | null;
  trail:
    | {
        role: "instructor";
        symbol: string;
        index: number;
        total: number;
        found: number;
        groupSize: number;
        symbolRemainingMs: number;
        symbolDurationMs: number;
      }
    | {
        role: "seeker";
        grid: string[];
        index: number;
        total: number;
        lockRemainingMs: number;
        done: boolean;
        hint: string | null;
        symbolRemainingMs: number;
        symbolDurationMs: number;
      }
    | { role: "waiting" }
    | null;
  result: { distance: number; level: number; awards: string[] } | null;
}

export type SledMsg = StreamAnswerMsg<"sled"> | { type: "sled.boost" } | { type: "sled.tap"; symbol: string };

export const sledShared = sharedModeEntry<ModeProtocol<SledMsg, NoSettings, HostSledState, PlayerSledView>>()({
  name: "Sled Squad",
  flags: { paced: false, protect: true },
  lobbyBanner: false,
  msgTypes: ["sled.answer", "sled.boost", "sled.tap"],
  awards: SLED_AWARDS,
});

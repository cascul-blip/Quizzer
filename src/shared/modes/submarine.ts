import type { AvatarChoice } from "../avatars.ts";
import type { QuestionError, StreamAnswerMsg, StreamFeedbackView, StreamQuestionView, SubAward } from "../mode-views.ts";
import type { ModeProtocol, NoSettings } from "../shared-mode-entry.ts";
import { MOST_CORRECT_LABEL, podiumAwards, sharedModeEntry } from "../shared-mode-entry.ts";

export type SubPhase = "countdown" | "chase" | "escaped" | "dive" | "caught" | "podium";
export const CORRECT_PER_BOOST = 4;

const SUB_AWARDS = { topBooster: "Top booster", sharpestEyes: "Sharpest eyes", mostCorrect: MOST_CORRECT_LABEL } as const;

export const SUBMARINE_PODIUM_AWARDS = podiumAwards(SUB_AWARDS, {
  topBooster: { icon: "⚡", unit: "boosts" },
  sharpestEyes: { icon: "👀", unit: "symbols found" },
  mostCorrect: { icon: "🎯", unit: "correct" },
});

export type SubAwardKey = keyof typeof SUB_AWARDS;
export type SubAwards = Record<SubAwardKey, SubAward | null>;

export interface HostSubState {
  kind: "submarine";
  phase: SubPhase;
  quiz: { id: string; title: string; questionCount: number };
  level: number;
  depthMeters: number;
  phaseRemainingMs: number;
  /** why: The projector extrapolates from this send-time gap, measured in seconds of fish travel. */
  gapSeconds: number;
  /** why: Wire speed is the number of gap seconds the fish close per real second, so the projector can extrapolate between views. */
  speed: number;
  maxGap: number;
  boosts: number;
  required: number;
  lastBoost: { seq: number; nickname: string; avatar: AvatarChoice } | null;
  dive: {
    instructors: { nickname: string; index: number; total: number; found: number; groupSize: number; done: boolean }[];
  } | null;
  players: { id: string; nickname: string; avatar: AvatarChoice; connected: boolean; state: "question" | "boost" | "waiting" }[];
  playerCount: number;
  awards: SubAwards | null;
  errors: QuestionError[] | null;
}

export interface PlayerSubView {
  kind: "submarine";
  phase: SubPhase;
  title: string;
  level: number;
  depth: number;
  phaseRemainingMs: number;
  me: { id: string; nickname: string; avatar: AvatarChoice; correct: number; boosts: number; diveHits: number };
  state: "question" | "boost" | "waiting";
  towardBoost: number;
  question: StreamQuestionView | null;
  feedback: StreamFeedbackView | null;
  dive:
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
        role: "diver";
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
  result: { depth: number; level: number; awards: string[] } | null;
}

export type SubMsg = StreamAnswerMsg<"sub"> | { type: "sub.boost" } | { type: "sub.tap"; symbol: string };

export const submarineShared = sharedModeEntry<ModeProtocol<SubMsg, NoSettings, HostSubState, PlayerSubView>>()({
  name: "Sled Squad",
  flags: { paced: false, protect: true },
  lobbyBanner: false,
  msgTypes: ["sub.answer", "sub.boost", "sub.tap"],
  awards: SUB_AWARDS,
});

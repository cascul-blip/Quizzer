import type { AvatarChoice } from "./avatars.ts";
import type { PinSpot, Question } from "./quiz-schema.ts";

type QuestionPrompt<Q extends Question = Question> = Q extends Question ? Pick<Q, "type" | "text" | "image" | "audio"> : never;

export type StreamQuestionView = Pick<Question, "type" | "text" | "image"> & {
  seq: number;
  options: string[];
  spots?: PinSpot[];
};

export interface StreamFeedbackView {
  seq: number;
  correct: boolean;
  remainingMs: number;
  answers: string[];
  penaltyDurationMs: number;
}

export interface AfterAnswerWaitView {
  activityKey: number;
  remainingMs: number;
}

export interface QuestionError {
  wrong: number;
  text: string;
  /** why: option texts, not indexes, so the table reads without the quiz. */
  answers: string[];
}

export interface SubAward {
  value: number;
  nicknames: string[];
}

export interface TeamInfo {
  index: number;
  name: string;
  color: string;
}

export type Pacing = "manual" | "auto";

export type QuestionView = QuestionPrompt & {
  index: number;
  total: number;
  timeLimitSec: number;
  /** why: empty during the intro phase so phones can't answer early. */
  options: string[];
  /** why: Pin questions only; sent together with options, one spot per option. */
  spots?: PinSpot[];
  /** why: relative to send time; clients add it to their own clock to avoid clock skew. */
  remainingMs: number;
};

/** why: the one Streamed answer message every Streamed mode accepts; its mode entry routes it to the Streamed session. seq identifies the active streamed question so a delayed answer cannot apply to the next one. */
export type StreamedAnswerMsg = { type: "streamed.answer"; seq: number; option: number; text?: string };

/** why: the one Paced answer message every Paced mode accepts; its mode entry routes it to the Paced session. index identifies the paced round so a delayed answer cannot apply to the next one. */
export type PacedAnswerMsg = { type: "paced.answer"; index: number; option: number; text?: string };

export interface HostPlayer {
  id: string;
  nickname: string;
  avatar: AvatarChoice;
  score: number;
  connected: boolean;
}

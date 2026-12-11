import { z } from "zod";
import {
  AUDIO_REF_RE,
  DEFAULT_TIME_LIMIT,
  isAudioRef,
  MAX_OPTIONS,
  MAX_PIN_SPOTS,
  MAX_TIME_LIMIT,
  MEDIA_REF_RE,
  MIN_OPTIONS,
  newId,
  pinLabel,
  QUESTION_ID_RE,
  QUIZ_ID_RE,
  TF_OPTIONS,
} from "./quiz-constants.ts";

export * from "./quiz-constants.ts";

const NonAudioQuestionType = z.enum(["multiple_choice", "true_false", "text", "pin"]);
export const QuestionType = z.enum([...NonAudioQuestionType.options, "audio"]);
export type QuestionType = z.infer<typeof QuestionType>;

const PinSpotSchema = z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) });
export const AudioRefSchema = z
  .string({ error: (issue) => (issue.input === undefined ? "Audio questions need an MP3" : undefined) })
  .refine(isAudioRef, { error: "Invalid MP3 reference" })
  .meta({ pattern: AUDIO_REF_RE.source });

/** why: loose input shape; `normalizeQuestion` adds defaults and enforces cross-field rules. */
export const QuestionDraft = z.object({
  id: z.string().regex(QUESTION_ID_RE).optional().describe("Stable question id. Omit to have one generated."),
  type: QuestionType.describe(
    '"multiple_choice" (2–4 options), "true_false" (options are always ["True","False"]), "text" (players type the answer; options are the accepted answers), "pin" (players drag a pin onto one of several labelled spots on the image; needs image and spots), or "audio" (play an MP3 and pick from 2–4 options).',
  ),
  text: z.string().trim().min(1).max(300).describe("The question text shown on the projector and phones."),
  image: z
    .string()
    .regex(MEDIA_REF_RE)
    .nullable()
    .optional()
    .describe('Image reference like "media/ab12cd.png" (use set_question_image to add one). null removes it.'),
  audio: AudioRefSchema.optional().describe("MP3 reference returned by upload_question_audio. Required for audio questions."),
  timeLimitSec: z.number().int().min(5).max(MAX_TIME_LIMIT).optional().describe(`Seconds to answer, 5–${MAX_TIME_LIMIT}. Default ${DEFAULT_TIME_LIMIT}.`),
  options: z
    .array(z.string().trim().min(1).max(120))
    .min(1)
    .max(MAX_PIN_SPOTS)
    .optional()
    .describe(
      "Answer texts. 2–4 for multiple_choice or audio; 1–4 accepted answers for text (case and plural endings are ignored); omit for true_false. For pin: the spot labels shown on the image, one per spot (omit for A, B, C, …).",
    ),
  spots: z
    .array(PinSpotSchema)
    .min(MIN_OPTIONS)
    .max(MAX_PIN_SPOTS)
    .optional()
    .describe(`pin only: 2–${MAX_PIN_SPOTS} target spots on the image as {x, y} fractions (0 = left/top, 1 = right/bottom). Extra spots act as distractors.`),
  correct: z
    .array(z.number().int().min(0))
    .min(1)
    .optional()
    .describe(
      "0-based indices into options that count as correct. More than one = any of them is accepted. For true_false: [0] = True, [1] = False. Omit for text (every accepted answer counts). For pin: exactly one spot index.",
    ),
});
export type QuestionDraft = z.infer<typeof QuestionDraft>;

const QuestionFields = z.object({
  id: z.string().regex(QUESTION_ID_RE),
  text: z.string().trim().min(1).max(300),
  image: z.string().regex(MEDIA_REF_RE).optional(),
  timeLimitSec: z.number().int().min(5).max(MAX_TIME_LIMIT),
  options: z.array(z.string().trim().min(1).max(120)).min(1).max(MAX_PIN_SPOTS),
  spots: z.array(PinSpotSchema).min(MIN_OPTIONS).max(MAX_PIN_SPOTS).optional(),
  correct: z.array(z.number().int().min(0)).min(1),
});

export const Question = z
  .discriminatedUnion("type", [
    QuestionFields.extend({ type: z.literal("audio"), audio: AudioRefSchema }),
    QuestionFields.extend({ type: NonAudioQuestionType, audio: z.never({ error: "MP3 clips are only for Audio questions" }).optional() }),
  ])
  .superRefine((q, ctx) => {
    if (q.type === "pin") {
      if (!q.image) ctx.addIssue({ code: "custom", path: ["image"], message: "pin questions need an image" });
      if (!q.spots || q.spots.length !== q.options.length) {
        ctx.addIssue({ code: "custom", path: ["spots"], message: "pin questions need one spot per option label" });
      }
      if (q.correct.length !== 1) ctx.addIssue({ code: "custom", path: ["correct"], message: "pin needs exactly one correct spot" });
    } else {
      if (q.options.length > MAX_OPTIONS) {
        ctx.addIssue({ code: "custom", path: ["options"], message: `at most ${MAX_OPTIONS} options` });
      }
      if (q.spots) ctx.addIssue({ code: "custom", path: ["spots"], message: "spots are only for pin questions" });
    }
    if (q.correct.some((i) => i >= q.options.length)) {
      ctx.addIssue({ code: "custom", path: ["correct"], message: `correct index out of range (question has ${q.options.length} options)` });
    }
    if (new Set(q.correct).size !== q.correct.length) {
      ctx.addIssue({ code: "custom", path: ["correct"], message: "correct contains duplicate indices" });
    }
    if ((q.type === "multiple_choice" || q.type === "audio") && q.options.length < MIN_OPTIONS) {
      ctx.addIssue({ code: "custom", path: ["options"], message: `${q.type} needs ${MIN_OPTIONS}–${MAX_OPTIONS} options` });
    }
    if (q.type === "text" && q.correct.length !== q.options.length) {
      ctx.addIssue({ code: "custom", path: ["correct"], message: "text questions accept every listed answer, so correct must list all of them" });
    }
    if (q.type === "true_false") {
      if (q.options.length !== 2 || q.options[0] !== TF_OPTIONS[0] || q.options[1] !== TF_OPTIONS[1]) {
        ctx.addIssue({ code: "custom", path: ["options"], message: 'true_false options must be ["True","False"]' });
      }
      if (q.correct.length !== 1) {
        ctx.addIssue({ code: "custom", path: ["correct"], message: "true_false needs exactly one correct index" });
      }
    }
  });
export type Question = z.infer<typeof Question>;

export const QuizSettings = z.object({
  shuffleQuestions: z.boolean().describe('Default for the lobby\'s "shuffle questions" toggle: randomize question order each game.'),
  shuffleAnswers: z
    .boolean()
    .describe('Default for the lobby\'s "shuffle answers" toggle: randomize answer positions/colors each game (same order for everyone).'),
});
export type QuizSettings = z.infer<typeof QuizSettings>;
export const DEFAULT_SETTINGS: QuizSettings = { shuffleQuestions: false, shuffleAnswers: false };

export const Quiz = z.object({
  id: z.string().regex(QUIZ_ID_RE),
  title: z.string().trim().min(1).max(120),
  description: z.string().max(1000),
  createdAt: z.string(),
  updatedAt: z.string(),
  settings: QuizSettings,
  questions: z.array(Question),
});
export type Quiz = z.infer<typeof Quiz>;
export const SavedQuiz = Quiz.extend({ revision: z.string() });
export type SavedQuiz = z.infer<typeof SavedQuiz>;

export const QuizDraft = z.object({
  title: z.string().trim().min(1).max(120),
  description: z.string().max(1000).optional(),
  settings: QuizSettings.partial().optional(),
  questions: z.array(QuestionDraft).optional(),
});
export type QuizDraft = z.infer<typeof QuizDraft>;

export const QuizSummary = z.object({
  id: Quiz.shape.id,
  title: z.string(),
  description: Quiz.shape.description,
  questionCount: z.number().int().nonnegative(),
  updatedAt: Quiz.shape.updatedAt,
  error: z.string().optional(),
});
export type QuizSummary = z.infer<typeof QuizSummary>;
export const QuizSummaries = z.array(QuizSummary);

export class ValidationError extends Error {}

export function formatZodError(err: z.ZodError): string {
  return err.issues.map((i) => `${i.path.length ? i.path.join(".") + ": " : ""}${i.message}`).join("; ");
}

export function slugify(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "quiz";
}

/** why: throws ValidationError. */
export function normalizeQuestion(draft: unknown, takenIds: Set<string> = new Set()): Question {
  const parsedDraft = QuestionDraft.safeParse(draft);
  if (!parsedDraft.success) throw new ValidationError(formatZodError(parsedDraft.error));
  const d = parsedDraft.data;
  let id = d.id;
  if (!id || takenIds.has(id)) {
    do id = "q" + newId(5);
    while (takenIds.has(id));
  }
  const candidate = {
    id,
    type: d.type,
    text: d.text,
    ...(d.image ? { image: d.image } : {}),
    ...(d.audio ? { audio: d.audio } : {}),
    timeLimitSec: d.timeLimitSec ?? DEFAULT_TIME_LIMIT,
    options: d.type === "true_false" ? [...TF_OPTIONS] : d.type === "pin" && !d.options ? d.spots?.map((_, i) => pinLabel(i)) : d.options,
    ...(d.spots ? { spots: d.spots } : {}),
    correct: d.type === "text" && d.options ? d.options.map((_, i) => i) : d.correct,
  };
  if ((d.type === "multiple_choice" || d.type === "audio") && !d.options) {
    throw new ValidationError(`options: ${d.type} questions need 2–4 options`);
  }
  if (d.type === "text" && !d.options) {
    throw new ValidationError("options: text questions need 1–4 accepted answers");
  }
  if (d.type === "pin" && !d.spots) {
    throw new ValidationError(`spots: pin questions need 2–${MAX_PIN_SPOTS} spots`);
  }
  if (!candidate.correct) throw new ValidationError("correct: required");
  const parsed = Question.safeParse(candidate);
  if (!parsed.success) throw new ValidationError(formatZodError(parsed.error));
  return parsed.data;
}

export function normalizeQuestions(drafts: unknown[]): Question[] {
  const taken = new Set<string>();
  return drafts.map((d, i) => {
    try {
      const q = normalizeQuestion(d, taken);
      taken.add(q.id);
      return q;
    } catch (e) {
      throw new ValidationError(`questions.${i}: ${e instanceof Error ? e.message : String(e)}`);
    }
  });
}

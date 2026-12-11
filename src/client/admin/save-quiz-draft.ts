import type { Question, Quiz, SavedQuiz } from "../../shared/quiz-schema.ts";

export type EditableQuestion = Exclude<Question, { type: "audio" }> | (Omit<Extract<Question, { type: "audio" }>, "audio"> & { audio?: Question["audio"] });
export type Draft = Pick<Quiz, "title" | "description" | "settings"> & { questions: EditableQuestion[] };

export function toDraft({ title, description, settings, questions }: Quiz): Draft {
  return { title, description, settings, questions };
}

/** why: a response only replaces the exact draft it sent, so edits made during the save survive. */
export async function saveQuizDraft(
  current: () => Draft,
  revision: string,
  persist: (draft: Draft, revision?: string) => Promise<SavedQuiz>,
  confirmOverwrite: () => boolean,
) {
  let submitted = current();
  let saved: SavedQuiz;
  try {
    saved = await persist(submitted, revision);
  } catch (error) {
    if (!(error instanceof Error) || !("status" in error) || error.status !== 409) throw error;
    if (!confirmOverwrite()) return null;
    submitted = current();
    saved = await persist(submitted);
  }
  const latest = current();
  return { saved, draft: latest === submitted ? toDraft(saved) : latest, allSaved: latest === submitted };
}

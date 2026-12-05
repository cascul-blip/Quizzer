import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ConflictError, QuizStore } from "../src/server/quiz/store.ts";
import type { QuestionDraft, SavedQuiz } from "../src/shared/quiz-schema.ts";

type Writer = "editor" | "mcp";
type Phase = "waiting" | "reading" | "publishing" | "closing" | "done";
type State = Record<Writer, Phase> & { disk: "original" | Writer };
type Step = { state: State; event: string };
type Model = "current" | "no revision check" | "no writer lock";
type CounterexampleTrace = [...string[], string];
type Exploration = { kind: "passed"; states: number } | { kind: "counterexample"; trace: CounterexampleTrace };

const otherWriter: Record<Writer, Writer> = { editor: "mcp", mcp: "editor" };
const writers: readonly Writer[] = ["editor", "mcp"];
const brokenModels: readonly Exclude<Model, "current">[] = ["no revision check", "no writer lock"];
const initial: State = { editor: "waiting", mcp: "waiting", disk: "original" };

function proceed({ state, writer, model }: { state: State; writer: Writer; model: Model }): Step | undefined {
  const phase = state[writer];
  switch (phase) {
    case "waiting": {
      const otherPhase = state[otherWriter[writer]];
      if (model !== "no writer lock" && otherPhase !== "waiting" && otherPhase !== "done") return;
      return { state: { ...state, [writer]: "reading" }, event: `${writer} begins writing` };
    }
    case "reading":
      if (writer === "editor" && model !== "no revision check" && state.disk !== "original") {
        return { state: { ...state, editor: "closing" }, event: "editor rejects a stale quiz revision" };
      }
      return { state: { ...state, [writer]: "publishing" }, event: `${writer} reads the quiz` };
    case "publishing":
      return { state: { ...state, [writer]: "closing", disk: writer }, event: `${writer} replaces the quiz JSON` };
    case "closing":
      return { state: { ...state, [writer]: "done" }, event: `${writer} closes its SQLite connection` };
    case "done":
      return;
    default: {
      const exhaustive: never = phase;
      return exhaustive;
    }
  }
}

function explore(model: Model): Exploration {
  const queue: { state: State; trace: string[] }[] = [{ state: initial, trace: [] }];
  const seen = new Set([JSON.stringify(initial)]);
  for (const { state, trace } of queue) {
    for (const writer of writers) {
      if (state[writer] === "done") continue;
      const crash: Step = { state: { ...state, [writer]: "done" }, event: `${writer} exits` };
      const next = proceed({ state, writer, model });
      for (const step of next ? [next, crash] : [crash]) {
        const nextTrace: CounterexampleTrace = [...trace, step.event];
        if (state.disk === "mcp" && step.state.disk === "editor") return { kind: "counterexample", trace: nextTrace };
        const key = JSON.stringify(step.state);
        if (seen.has(key)) continue;
        seen.add(key);
        queue.push({ state: step.state, trace: nextTrace });
      }
    }
  }
  return { kind: "passed", states: seen.size };
}

async function checkStore() {
  const dataDir = mkdtempSync(join(tmpdir(), "quizzer-verify-writes-"));
  try {
    const editor = new QuizStore(dataDir);
    const mcp = new QuizStore(dataDir);
    const question = { type: "true_false", text: "Added by MCP", correct: [0] } satisfies QuestionDraft;

    const mcpFirst = await editor.create({ title: "MCP first" });
    await mcp.addQuestion(mcpFirst.id, question);
    const edited = mcp.get(mcpFirst.id);
    await assert.rejects(
      editor.replace(mcpFirst.id, { title: "Stale editor draft" }, { revision: mcpFirst.revision }),
      ConflictError,
      "Editor save must conflict after MCP publishes a question",
    );
    assert.deepEqual(editor.get(mcpFirst.id), edited);

    const editorFirst = await editor.create({ title: "Editor first" });
    const draft = { title: "Saved editor draft" };
    const save = () => editor.replace(editorFirst.id, draft, { revision: editorFirst.revision });
    const append = () => mcp.addQuestion(editorFirst.id, question);
    const saved = await whileLockHeld({ store: editor, quiz: editorFirst, write: save });
    await whileLockHeld({ store: mcp, quiz: saved, write: append });
    const combined = editor.get(editorFirst.id);
    assert.equal(combined.title, draft.title);
    assert.deepEqual(
      combined.questions.map(({ text }) => text),
      [question.text],
    );
  } finally {
    rmSync(dataDir, { recursive: true, force: true });
  }
}

async function whileLockHeld<T>({ store, quiz, write }: { store: QuizStore; quiz: Pick<SavedQuiz, "id" | "revision">; write: () => Promise<T> }): Promise<T> {
  const lock = new Database(join(store.dataDir, ".quiz-writes.sqlite"));
  let pending: Promise<T>;
  let observed: string;
  try {
    lock.run("BEGIN IMMEDIATE");
    pending = write();
    observed = store.get(quiz.id).revision;
  } finally {
    lock.close();
  }
  const result = await pending;
  assert.equal(observed, quiz.revision, "QuizStore published before the other SQLite writer released its lock");
  return result;
}

const current = explore("current");
if (current.kind === "counterexample") throw new Error(`Model counterexample: ${current.trace.join(" → ")}`);
console.log(`Model passed: ${current.states} reachable states.`);
for (const model of brokenModels) {
  const result = explore(model);
  assert.ok(result.kind === "counterexample", `The model should catch ${model}`);
  console.log(`Model rejected ${model}: ${result.trace.join(" → ")}.`);
}
await checkStore();
console.log("QuizStore passed: stale editor saves conflict, and both writers wait for the SQLite lock.");

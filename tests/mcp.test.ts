import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { RunningServer } from "../src/server/http.ts";
import { startServer } from "../src/server/http.ts";
import { createMcpServer } from "../src/server/mcp/tools.ts";
import { QuizStore } from "../src/server/quiz/store.ts";
import { AudioUpload } from "../src/shared/api-schemas.ts";
import { Question, Quiz, QuizSummaries } from "../src/shared/quiz-schema.ts";
import { silentMp3 } from "./audio-fixture.ts";
import { tempDir } from "./helpers.ts";

let t: ReturnType<typeof tempDir>;
let store: QuizStore;
let client: Client;

async function call(name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: unknown; text: string }> {
  const r = await client.callTool({ name, arguments: args });
  const content: unknown = Array.isArray(r.content) ? r.content[0] : undefined;
  if (!content || typeof content !== "object" || !("text" in content) || typeof content.text !== "string") {
    throw new Error(`${name} did not return text`);
  }
  const { text } = content;
  let data: unknown = text;
  try {
    data = JSON.parse(text);
  } catch {
    // why: a tool may answer in plain text rather than JSON.
  }
  return { ok: !r.isError, data, text };
}

beforeAll(async () => {
  t = tempDir();
  store = new QuizStore(t.dir);
  const server = createMcpServer(store, "test");
  const [a, b] = InMemoryTransport.createLinkedPair();
  await server.connect(a);
  client = new Client({ name: "test", version: "1" });
  await client.connect(b);
});
afterAll(() => t.cleanup());

describe("MCP tools", () => {
  test("lists all tools with instructions", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((x) => x.name).sort()).toEqual(
      [
        "add_question",
        "create_quiz",
        "delete_question",
        "delete_quiz",
        "get_quiz",
        "list_quizzes",
        "remove_question_image",
        "reorder_questions",
        "set_question_image",
        "update_question",
        "update_quiz",
        "upload_question_audio",
      ].sort(),
    );
    expect(client.getInstructions()).toContain("true_false");
  });

  test("uploads an MP3 and converts a multiple choice question while keeping its choices", async () => {
    const created = await call("create_quiz", {
      title: "Listening",
      questions: [{ type: "multiple_choice", text: "Which instrument?", options: ["Piano", "Flute"], correct: [1] }],
    });
    expect(created.ok).toBe(true);
    const quiz = Quiz.parse(created.data);
    const quizId = quiz.id;
    const [question] = quiz.questions;
    if (!question) throw new Error("The new quiz did not contain the submitted question");
    const questionId = question.id;
    const uploaded = await call("upload_question_audio", { base64: Buffer.from(silentMp3()).toString("base64") });
    expect(uploaded.ok).toBe(true);
    const upload = AudioUpload.parse(uploaded.data);
    expect(upload.ref).toMatch(/^media\/[a-f0-9]{64}\.mp3$/);
    expect(upload.minTimeLimitSec).toBe(14);
    const patch = { quizId, questionId, audio: upload.ref, type: "audio" };
    const tooShort = await call("update_question", { ...patch, timeLimitSec: 13 });
    expect(tooShort.ok).toBe(false);
    expect(tooShort.text).toContain("at least 14 seconds");
    const saved = await call("update_question", { ...patch, timeLimitSec: 14 });
    expect(saved).toMatchObject({ ok: true, data: { type: "audio", audio: upload.ref, options: ["Piano", "Flute"], correct: [1] } });
    const converted = await call("update_question", { quizId, questionId, type: "multiple_choice" });
    expect(converted.data).toMatchObject({ type: "multiple_choice", options: ["Piano", "Flute"], correct: [1] });
    expect(converted.data).not.toHaveProperty("audio");
    expect((await call("upload_question_audio", { base64: "ZmFrZQ==" })).ok).toBe(false);
    expect((await call("delete_quiz", { id: quizId })).ok).toBe(true);
  });

  test("authoring workflow", async () => {
    const created = await call("create_quiz", {
      title: "Planets",
      questions: [
        { type: "multiple_choice", text: "Largest planet?", options: ["Mars", "Jupiter", "Venus"], correct: [1] },
        { type: "true_false", text: "Pluto is a planet", correct: [1], timeLimitSec: 10 },
      ],
    });
    expect(created.ok).toBe(true);
    const id = Quiz.parse(created.data).id;

    expect(QuizSummaries.parse((await call("list_quizzes")).data)[0]).toMatchObject({ id, questionCount: 2 });

    const added = await call("add_question", { quizId: id, question: { type: "true_false", text: "Earth is round", correct: [0] }, position: 0 });
    expect(added.ok).toBe(true);

    const [q0, q1, q2] = Quiz.parse((await call("get_quiz", { id })).data).questions;
    if (!q0 || !q1 || !q2) throw new Error("Expected three questions after adding Earth");
    expect(q0.text).toBe("Earth is round");

    const upd = await call("update_question", { quizId: id, questionId: q1.id, options: ["Saturn", "Jupiter"], correct: [0, 1] });
    expect(upd.data).toMatchObject({ options: ["Saturn", "Jupiter"], correct: [0, 1] });

    expect((await call("reorder_questions", { quizId: id, questionIds: [q2.id, q1.id, q0.id] })).data).toEqual([q2.id, q1.id, q0.id]);
    expect((await call("update_quiz", { id, title: "Space", settings: { shuffleAnswers: true } })).data).toMatchObject({
      title: "Space",
      settings: { shuffleQuestions: false, shuffleAnswers: true },
    });
    expect((await call("delete_question", { quizId: id, questionId: q0.id })).ok).toBe(true);
    expect(store.get(id).questions).toHaveLength(2);

    const png = join(t.dir, "x.png");
    writeFileSync(png, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]));
    const img = await call("set_question_image", { quizId: id, questionId: q1.id, path: png });
    expect(Question.parse(img.data).image).toMatch(/^media\/.*\.png$/);
    const img64 = await call("set_question_image", { quizId: id, questionId: q2.id, base64: "iVBORw0KGgoAAAABAgM=" });
    expect(img64.ok).toBe(true);
    expect(Question.parse((await call("remove_question_image", { quizId: id, questionId: q1.id })).data).image).toBeUndefined();

    expect((await call("delete_quiz", { id })).ok).toBe(true);
    expect(store.list()).toEqual([]);
  });

  test("validation errors come back as tool errors, not crashes", async () => {
    const bad = await call("create_quiz", { title: "Bad", questions: [{ type: "multiple_choice", text: "x", options: ["a", "b"], correct: [5] }] });
    expect(bad.ok).toBe(false);
    expect(bad.text).toContain("out of range");
    const missing = await call("get_quiz", { id: "nope-1234" });
    expect(missing.ok).toBe(false);
    const img = await call("set_question_image", { quizId: "nope-1234", questionId: "q1", path: "/x", url: "http://x" });
    expect(img.ok).toBe(false);
  });
});

describe("MCP over HTTP", () => {
  let srv: RunningServer;
  beforeAll(() => {
    srv = startServer({ store, port: 0, version: "test" });
  });
  afterAll(() => srv.stop());

  test("Streamable HTTP endpoint works on localhost", async () => {
    let resolveGet!: (status: number) => void;
    const getStatus = new Promise<number>((r) => {
      resolveGet = r;
    });
    const errors: Error[] = [];
    const c = new Client({ name: "http-test", version: "1" });
    c.onerror = (err) => errors.push(err);
    const transport = new StreamableHTTPClientTransport(new URL(`http://localhost:${srv.port}/mcp`), {
      fetch: async (url, init) => {
        const res = await fetch(url, init);
        if (init?.method === "GET") resolveGet(res.status);
        return res;
      },
    });
    await c.connect(transport);
    const r = await c.callTool({ name: "create_quiz", arguments: { title: "Via HTTP" } });
    expect(r.isError).toBeFalsy();
    expect(store.list().some((q) => q.title === "Via HTTP")).toBe(true);
    expect(await getStatus).toBe(405);
    expect(errors).toEqual([]);
    await c.close();
  });

  test("GET and DELETE return 405 Method Not Allowed with Allow: POST", async () => {
    const getRes = await fetch(`http://localhost:${srv.port}/mcp`, {
      method: "GET",
      headers: { Accept: "text/event-stream", "MCP-Protocol-Version": "2025-03-26" },
    });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get("allow")).toBe("POST");
    expect(getRes.headers.get("content-type")).toContain("application/json");
    expect(await getRes.json()).toEqual({
      jsonrpc: "2.0",
      error: { code: -32000, message: "Method not allowed." },
      id: null,
    });

    const delRes = await fetch(`http://localhost:${srv.port}/mcp`, { method: "DELETE" });
    expect(delRes.status).toBe(405);
    expect(delRes.headers.get("allow")).toBe("POST");
  });
});

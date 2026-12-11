import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { QuizStore } from "../src/server/quiz/store.ts";
import { OFFERED_AVATARS } from "../src/shared/avatars.ts";
import { applyPatch, diffView } from "../src/shared/view-patch.ts";
import { FakeClock, tempDir } from "./helpers.ts";
import { fakeHub, HubSocket } from "./hub-harness.ts";

function patched(a: unknown, ops: ReturnType<typeof diffView>): unknown {
  const result = applyPatch(a, ops);
  if (result.kind === "invalid") throw new Error("Expected a valid patch");
  return result.view;
}

const roundTrip = (a: unknown, b: unknown) => patched(structuredClone(a), diffView(a, b));

describe("diffView / applyPatch", () => {
  test("rebuilds the new view from the old one", () => {
    const cases: [unknown, unknown][] = [
      [
        { a: 1, b: "x" },
        { a: 2, b: "x" },
      ],
      [
        { a: 1, b: { c: [1, 2, 3] } },
        { a: 1, b: { c: [1, 9, 3] } },
      ],
      [
        { a: 1, gone: true },
        { a: 1, added: null },
      ],
      [{ list: [1, 2] }, { list: [1, 2, 3] }],
      [{ list: [{ x: 1 }, { x: 2 }] }, { list: [{ x: 1 }, { x: 3, y: 4 }] }],
      [{ v: null }, { v: { deep: [0] } }],
      [{ v: [1] }, { v: "now a string" }],
      [{ same: { deep: [1, 2] } }, { same: { deep: [1, 2] } }],
    ];
    for (const [a, b] of cases) expect(roundTrip(a, b)).toEqual(b);
  });

  test("sends only what changed", () => {
    const terrain = Array.from({ length: 201 }, (_, i) => 300 + i);
    const before = { kind: "fight", question: { text: "A long question", options: ["a", "b", "c", "d"] }, terrain, clock: 5 };
    const crater = terrain.map((h, i) => (i >= 100 && i < 110 ? h + 20 : h));
    const ops = diffView(before, { ...before, terrain: crater, clock: 4 });
    expect(ops).toContainEqual([["clock"], 4]);
    expect(ops).toContainEqual([["terrain", 100], 420]);
    expect(ops).toHaveLength(11);
    expect(JSON.stringify(ops)).not.toContain("A long question");
  });

  test("an array that mostly changed is sent whole", () => {
    expect(diffView({ a: [1, 2, 3] }, { a: [7, 8, 3] })).toEqual([[["a"], [7, 8, 3]]]);
  });

  test("copies along the changed path and shares the rest", () => {
    const view = { question: { text: "Q" }, board: { owners: [0, 1, 2] } };
    const next = patched(view, [[["board", "owners", 1], 5]]);
    if (!next || typeof next !== "object" || !("board" in next) || !("question" in next)) throw new Error("Expected a view");
    expect(view.board.owners).toEqual([0, 1, 2]);
    expect(next.board).toEqual({ owners: [0, 5, 2] });
    expect(next.question).toBe(view.question);
    expect(next).not.toBe(view);
    // why: no ops still gives a new object, so a forced refresh re-renders the page.
    expect(patched(view, [])).not.toBe(view);
  });

  test("ignores a patch with a path that is absent from its baseline", () => {
    const view = { round: 1, answer: null };
    expect(
      applyPatch(view, [
        [["round"], 2],
        [["answer", "choice"], 1],
      ]),
    ).toEqual({ kind: "invalid" });
    expect(view.round).toBe(1);
  });

  test("rejects deletion of missing properties or array items", () => {
    expect(applyPatch({ list: [1, 2] }, [[["missing"]]])).toEqual({ kind: "invalid" });
    expect(applyPatch({ list: [1, 2] }, [[["list", 0]]])).toEqual({ kind: "invalid" });
  });

  test("keeps keys that share names with object properties", () => {
    const before = { toString: "old" };
    const after = { ["__proto__"]: "new" };
    expect(roundTrip(before, after)).toEqual(after);
  });
});

describe("View delivery", () => {
  let t: ReturnType<typeof tempDir>;
  beforeEach(() => {
    t = tempDir();
  });
  afterEach(() => t.cleanup());

  test("patches changes, resends on request, and catches up after drain", async () => {
    const store = new QuizStore(t.dir);
    const quiz = await store.create({ title: "Behind", questions: [{ type: "true_false", text: "Q", correct: [0] }] });
    const hub = fakeHub(store, new FakeClock());
    const host = new HubSocket(hub, { admin: true, role: "host" });
    const phone = new HubSocket(hub);
    host.sendMsg({ type: "host.open", quizId: quiz.id });
    phone.sendMsg({ type: "join", nickname: "Ann", avatar: OFFERED_AVATARS[0]!.id, accessory: "none" });
    await Promise.resolve();
    phone.raw = [];

    const avatar = OFFERED_AVATARS[4]!.id;
    phone.sendMsg({ type: "setAvatar", avatar: OFFERED_AVATARS[1]!.id, accessory: "none" });
    phone.sendMsg({ type: "setAvatar", avatar, accessory: "none" });
    expect(phone.raw).toEqual([]);
    await Promise.resolve();
    expect(phone.raw).toEqual([{ type: "player.patch", ops: [[["me", "avatar", "avatar"], avatar]] }]);

    phone.raw = [];
    hub.broadcast();
    expect(phone.raw).toEqual([]);

    phone.sendMsg({ type: "join", nickname: "Ann" });
    expect(phone.raw).toEqual([{ type: "player.patch", ops: [] }]);
    phone.raw = [];

    hub.onMessage(phone, "{");
    hub.broadcast();
    expect(phone.raw).toEqual([
      { type: "error", message: "Malformed message" },
      { type: "player.patch", ops: [] },
    ]);
    phone.raw = [];

    phone.bufferedAmount = 4096;
    hub.broadcast();
    expect(phone.raw).toEqual([]);
    phone.bufferedAmount = 0;
    hub.onDrain(phone);
    expect(phone.raw).toEqual([{ type: "player.patch", ops: [] }]);
    phone.raw = [];

    phone.bufferedAmount = 4096;
    for (const avatar of OFFERED_AVATARS.slice(1, 4).map((a) => a.id)) {
      phone.sendMsg({ type: "setAvatar", avatar, accessory: "none" });
      await Promise.resolve();
    }
    expect(phone.raw).toEqual([]);

    phone.bufferedAmount = 0;
    hub.onDrain(phone);
    expect(phone.raw).toEqual([{ type: "player.patch", ops: [[["me", "avatar", "avatar"], OFFERED_AVATARS[3]!.id]] }]);

    hub.onDrain(phone);
    expect(phone.raw).toHaveLength(1);
    expect(phone.compression.every((compress) => compress)).toBe(true);
    expect(host.compression.every((compress) => !compress)).toBe(true);
  });

  test("a pending phone drain sends the current projector snapshot after promotion", () => {
    const hub = fakeHub(new QuizStore(t.dir), new FakeClock());
    const socket = new HubSocket(hub, { admin: true });
    expect(socket.raw.map((m) => m.type)).toEqual(["hello", "player.state"]);
    expect(socket.compression).toEqual([true, true]);

    socket.bufferedAmount = 4096;
    hub.broadcast();
    expect(socket.raw).toHaveLength(2);
    socket.sendMsg({ type: "host.hello" });
    expect(socket.raw[2]).toMatchObject({ type: "host.state", view: { kind: "idle", join: { url: "http://127.0.0.1:4321/" } } });
    hub.join.port = 4322;

    socket.bufferedAmount = 0;
    hub.onDrain(socket);
    expect(socket.raw[3]).toMatchObject({ type: "host.state", view: { kind: "idle", join: { url: "http://127.0.0.1:4322/" } } });
    hub.onDrain(socket);
    expect(socket.raw).toHaveLength(4);
    expect(socket.compression).toEqual([true, true, false, false]);
  });
});

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { Window } from "happy-dom";
import { render } from "preact";
import { act } from "preact/test-utils";
import { QuizStore } from "../src/server/quiz/store.ts";
import type { HostView } from "../src/shared/protocol.ts";
import { FakeClock, tempDir } from "./helpers.ts";
import { fakeHub, HubSocket } from "./hub-harness.ts";

const played: string[] = [];
const realSounds = { ...(await import("../src/client/shared/sounds.ts")) };
mock.module("../src/client/shared/sounds.ts", () => ({ ...realSounds, play: (sfx: string) => void played.push(sfx) }));
const { HOST_MODES } = await import("../src/client/host/modes.tsx");

type Streamed = "land" | "tower" | "gift" | "cup" | "robot" | "siege" | "submarine" | "fight";
const STREAMED: Streamed[] = ["land", "tower", "gift", "cup", "robot", "siege", "submarine", "fight"];
const CLOCK_PHASE: Partial<Record<Streamed, string>> = { land: "playing", tower: "playing", gift: "playing", cup: "quiz" };
const PLAY_PHASE: Record<Streamed, string> = {
  land: "playing",
  tower: "playing",
  gift: "playing",
  cup: "quiz",
  robot: "quiz",
  siege: "build",
  submarine: "chase",
  fight: "playing",
};

const window = new Window();
const globals = ["window", "document", "navigator", "requestAnimationFrame", "cancelAnimationFrame", "ResizeObserver", "matchMedia"] as const;
const previous = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));
let root: HTMLDivElement;

beforeAll(() => {
  for (const key of globals) {
    const value = key.endsWith("AnimationFrame") || key === "matchMedia" ? (window[key] as (...a: never[]) => unknown).bind(window) : window[key];
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
});
beforeEach(() => {
  played.length = 0;
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  act(() => render(null, root));
  root.remove();
});
afterAll(() => {
  globals.forEach((key, i) => {
    const descriptor = previous[i];
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  });
  window.close();
});

const data = tempDir();
afterAll(() => data.cleanup());

async function countdownView(mode: Streamed): Promise<HostView> {
  const store = new QuizStore(data.dir);
  const quiz = await store.create({ title: "Wiring quiz", questions: [{ type: "true_false", text: "One", correct: [0] }] });
  const hub = fakeHub(store, new FakeClock());
  const host = new HubSocket(hub, { admin: true, role: "host" });
  host.sendMsg({ type: "host.hello" });
  host.sendMsg({ type: "host.open", quizId: quiz.id });
  host.sendMsg({ type: "host.setMode", mode });
  for (const nickname of ["Noel", "Holly"]) new HubSocket(hub).sendMsg({ type: "join", nickname });
  host.sendMsg({ type: "host.start", pacing: "manual" });
  const state = await host.hostState((v) => v.kind === mode);
  host.sendMsg({ type: "host.close" });
  return state.view;
}

function stage(base: HostView) {
  // checked: each base view comes from the server for its own kind, so it matches the Stage it is rendered by
  const { Stage } = HOST_MODES[base.kind as Streamed] as unknown as {
    Stage: (p: { view: HostView; send: () => void; enteredFromLobby: boolean }) => preact.JSX.Element;
  };
  return (over: Record<string, unknown>) => act(() => render(<Stage view={{ ...base, ...over } as HostView} send={() => {}} enteredFromLobby={false} />, root));
}

const views = new Map<Streamed, HostView>();
beforeAll(async () => {
  for (const mode of STREAMED) views.set(mode, await countdownView(mode));
});

describe("Streamed host modes on the stage", () => {
  for (const mode of STREAMED) {
    test(`${mode} renders the stage topbar with the quiz title`, () => {
      stage(views.get(mode)!)({});
      expect(root.querySelector(".topbar")?.textContent).toContain("Wiring quiz");
      expect(root.querySelectorAll(".topbar .pill").length).toBeGreaterThan(0);
    });

    test(`${mode} ${CLOCK_PHASE[mode] ? "ticks" : "does not tick"} in the last 10 seconds of play`, () => {
      const show = stage(views.get(mode)!);
      const phase = PLAY_PHASE[mode];
      show({ phase, remainingMs: 8_000, phaseRemainingMs: 8_000 });
      const ticks = played.filter((s) => s === "tick" || s === "tickHigh");
      expect(ticks).toEqual(CLOCK_PHASE[mode] ? ["tick"] : []);
    });
  }

  test("Cup and Robot restart the countdown each round", () => {
    for (const mode of ["cup", "robot"] as const) {
      const show = stage(views.get(mode)!);
      show({ phase: "countdown", round: 1, phaseRemainingMs: 2_000 });
      show({ phase: "countdown", round: 1, phaseRemainingMs: 5_000 });
      expect(root.querySelector(".countdown-num")?.textContent).toBe("2");
      show({ phase: "countdown", round: 2, phaseRemainingMs: 5_000 });
      expect(root.querySelector(".countdown-num")?.textContent).toBe("5");
    }
  });

  test("Sled Squad restarts the countdown each level and sounds the fanfare on escaping", () => {
    const show = stage(views.get("submarine")!);
    show({ phase: "countdown", level: 1, phaseRemainingMs: 2_000 });
    show({ phase: "countdown", level: 2, phaseRemainingMs: 5_000 });
    expect(root.querySelector(".countdown-num")?.textContent).toBe("5");
    show({ phase: "chase", level: 2 });
    show({ phase: "escaped", level: 2 });
    expect(played.filter((s) => s === "start" || s === "fanfare")).toEqual(["start", "fanfare"]);
  });

  test("Robot sounds the start only on entering round 1's quiz", () => {
    const show = stage(views.get("robot")!);
    show({ phase: "countdown", round: 0 });
    show({ phase: "quiz", round: 1 });
    show({ phase: "move", round: 1 });
    show({ phase: "quiz", round: 2 });
    expect(played.filter((s) => s === "start")).toEqual(["start"]);
  });

  test("Siege sounds no fanfare after the castle falls or stands, and one after an ended battle", () => {
    for (const [from, fanfares] of [
      ["fallen", 0],
      ["stands", 0],
      ["wave", 1],
    ] as const) {
      played.length = 0;
      const show = stage(views.get("siege")!);
      show({ phase: from });
      show({ phase: "podium" });
      expect(played.filter((s) => s === "fanfare")).toHaveLength(fanfares);
      act(() => render(null, root));
    }
  });

  test("Siege shows connected / total players, and Cup shows its player count once", () => {
    const siege = views.get("siege")! as Extract<HostView, { kind: "siege" }>;
    stage(siege)({ connectedCount: 1, playerCount: 2 });
    expect(root.querySelector(".topbar")!.textContent).toContain("👥 1 / 2");
    act(() => render(null, root));
    stage(views.get("cup")!)({});
    const bar = root.querySelector(".topbar")!.textContent!;
    expect(bar).not.toContain("👥");
    expect(bar).toContain("2 / 2");
  });
});

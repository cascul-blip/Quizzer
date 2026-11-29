import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { render } from "preact";
import { act } from "preact/test-utils";
import { stageOf } from "../src/client/host/modes.tsx";
import { QuizStore } from "../src/server/quiz/store.ts";
import type { GameHub } from "../src/server/ws.ts";
import { keysOf } from "../src/shared/keys-of.ts";
import { SHARED_MODES } from "../src/shared/mode-entries.ts";
import type { ClientMsg, HostMsg, HostView } from "../src/shared/protocol.ts";
import { FakeClock, tempDir } from "./helpers.ts";
import { fakeHub, HubSocket } from "./hub-harness.ts";

// why: every mode's podium goes through the Podium screen; this drives each mode to its real podium view and renders its stage.
const window = new Window();
const globals = {
  window,
  document: window.document,
  navigator: window.navigator,
  HTMLElement: window.HTMLElement,
  Event: window.Event,
  KeyboardEvent: window.KeyboardEvent,
  Image: window.Image,
  matchMedia: window.matchMedia.bind(window),
  ResizeObserver: window.ResizeObserver,
  requestAnimationFrame: window.requestAnimationFrame.bind(window),
  cancelAnimationFrame: window.cancelAnimationFrame.bind(window),
};
const previous = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
let root: HTMLDivElement;
let data: ReturnType<typeof tempDir>;
let hub: GameHub;
let host: HubSocket;
let quizId: string;

beforeAll(() => {
  for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { configurable: true, value });
});
beforeEach(async () => {
  data = tempDir();
  const store = new QuizStore(data.dir);
  const quiz = await store.create({
    title: "Podiums",
    questions: [{ type: "true_false", text: "One", correct: [0] }],
  });
  quizId = quiz.id;
  hub = fakeHub(store, new FakeClock());
  host = new HubSocket(hub, { admin: true, role: "host" });
  host.sendMsg({ type: "host.hello" });
  root = document.createElement("div");
  document.body.appendChild(root);
});
afterEach(() => {
  act(() => render(null, root));
  root.remove();
  host.sendMsg({ type: "host.close" });
  data.cleanup();
});
afterAll(() => {
  for (const [key, descriptor] of previous) {
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  }
  window.close();
});

const winner = { value: 2, nicknames: ["Noel"] };

/** why: fills every award so the screen shows each award's value line. */
function withWinners(view: HostView): HostView {
  const filled: Record<string, unknown> = { ...view };
  const awards = filled.awards as Record<string, unknown> | null | undefined;
  if (awards) filled.awards = Object.fromEntries(Object.keys(awards).map((k) => [k, winner]));
  if ("mostCorrect" in filled) filled.mostCorrect = winner;
  // checked: only award values changed, each to the SubAward shape the view already declares
  return filled as unknown as HostView;
}

async function podiumOf(mode: keyof typeof SHARED_MODES) {
  host.sendMsg({ type: "host.open", quizId });
  host.sendMsg({ type: "host.setMode", mode } as ClientMsg);
  const phone = new HubSocket(hub);
  phone.sendMsg({ type: "join", nickname: "Noel" });
  host.sendMsg({ type: "host.start", pacing: "manual" });
  host.sendMsg({ type: "host.end" });
  const state = await host.hostState((view) => view.kind === mode && view.phase === "podium");
  return state.view;
}

function show(view: HostView) {
  if (view.kind === "lobby" || view.kind === "idle") throw new Error("expected a game view");
  const sent: HostMsg[] = [];
  const Stage = stageOf(view);
  act(() => render(<Stage view={view} send={(m: HostMsg) => sent.push(m)} enteredFromLobby={false} />, root));
  return sent;
}

const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

describe("Podium screen in every mode", () => {
  for (const mode of keysOf(SHARED_MODES)) {
    test(`${SHARED_MODES[mode].name} shows its awards, Play again, Done and the Errors toggle`, async () => {
      const view = withWinners(await podiumOf(mode));
      const sent = show(view);
      expect([...root.querySelectorAll(".award")].map((a) => a.textContent)).toMatchSnapshot();
      act(() => button("Play again")!.click());
      act(() => button("Done")!.click());
      expect(sent).toEqual([{ type: "host.open", quizId }, { type: "host.close" }]);
      act(() => button("Show errors")!.click());
      expect([...root.querySelector("main")!.children].map((c) => c.className || c.tagName)).toMatchSnapshot();
    });
  }
});

describe("Podium awards in the classic theme", () => {
  test("Cup of Death, Kingdom Siege and Showdown word their awards for the classic theme", async () => {
    const shown: Record<string, (string | null)[]> = {};
    for (const mode of ["cup", "siege", "duel"] as const) {
      const view = withWinners(await podiumOf(mode)) as Record<string, unknown>;
      const classic =
        mode === "siege"
          ? {
              ...view,
              settings: { ...(view.settings as object), theme: "classic" },
            }
          : { ...view, theme: "classic" };
      // checked: only the theme changed, to another SeasonTheme
      show(classic as unknown as HostView);
      shown[mode] = [...root.querySelectorAll(".award")].map((a) => a.textContent);
      host.sendMsg({ type: "host.close" });
    }
    expect(shown).toMatchSnapshot();
  });
});

test("Gift Grab shows a dash for Most correct answers when nobody won it", async () => {
  show(await podiumOf("gift"));
  expect(root.querySelector(".award")?.textContent).toBe("✓Most correct answers—");
});

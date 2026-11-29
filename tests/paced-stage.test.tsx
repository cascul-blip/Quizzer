import { expect, mock, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { HostMsg, JoinInfo } from "../src/shared/protocol.ts";
import { usePhoneDom } from "./phone-dom.ts";

const played: string[] = [];
const realSounds = { ...(await import("../src/client/shared/sounds.ts")) };
mock.module("../src/client/shared/sounds.ts", () => ({ ...realSounds, play: (sfx: string) => void played.push(sfx) }));
const { PacedStage } = await import("../src/client/host/paced-stage.tsx");

const dom = usePhoneDom();
const join: JoinInfo = { url: "http://localhost:4321", qrSvg: "", address: "localhost", addresses: [], port: 4321 };
const send = mock((_m: HostMsg) => {});

function show(
  phase: string,
  {
    enteredFromLobby = false,
    startOnEntry = undefined as boolean | undefined,
    canSkip = phase === "open",
    startPhases = undefined as string[] | undefined,
    className = undefined as string | undefined,
  } = {},
) {
  act(() =>
    render(
      <PacedStage
        phase={phase}
        enteredFromLobby={enteredFromLobby}
        startPhases={startPhases}
        startOnEntry={startOnEntry}
        class={className}
        title="Christmas Quiz"
        progressLabel="Question 1 / 3"
        players={[{ connected: true }, { connected: false }]}
        join={join}
        pacing="manual"
        autoAdvanceTitle="Auto-advance"
        canSkip={canSkip}
        send={send}
        podium={<p class="the-podium">Podium</p>}
      >
        <p class="the-board">Board</p>
      </PacedStage>,
      dom.root,
    ),
  );
}

function key(k: string) {
  act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key: k, cancelable: true })));
}

function reset() {
  played.length = 0;
  send.mockClear();
}

test("Paced stage sends next on Space and ArrowRight, and skip on S only while skipping is allowed", () => {
  reset();
  show("open");
  key(" ");
  key("ArrowRight");
  key("s");
  show("reveal");
  key("S");
  expect(send.mock.calls.map(([m]) => m.type)).toEqual(["host.next", "host.next", "host.skip"]);
});

test("Paced stage lets the mode turn next off while the board plays", () => {
  reset();
  act(() =>
    render(
      <PacedStage
        phase="turn"
        enteredFromLobby={false}
        title="Q"
        players={[]}
        join={join}
        pacing="manual"
        autoAdvanceTitle="A"
        canAdvance={false}
        canSkip={false}
        send={send}
        podium={null}
      />,
      dom.root,
    ),
  );
  key(" ");
  expect(send).not.toHaveBeenCalled();
});

test("Paced stage ignores next on the podium", () => {
  reset();
  show("podium");
  key(" ");
  expect(send).not.toHaveBeenCalled();
});

test("Paced stage toggles fullscreen on F", () => {
  reset();
  const request = mock(() => Promise.resolve());
  Object.defineProperty(document.documentElement, "requestFullscreen", { configurable: true, value: request });
  show("open");
  key("f");
  expect(request).toHaveBeenCalledTimes(1);
});

test("Paced stage ends the game only after the host confirms", () => {
  reset();
  show("open");
  const end = () => [...dom.root.querySelectorAll("button")].find((b) => b.textContent === "End game")!;
  act(() => end().click());
  expect(send).not.toHaveBeenCalled();
  const previous = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    act(() => end().click());
  } finally {
    globalThis.confirm = previous;
  }
  expect(send.mock.calls.map(([m]) => m)).toEqual([{ type: "host.end" }]);
});

test("Paced stage sounds the start on entering the intro and the fanfare on reaching the podium", () => {
  reset();
  act(() => render(null, dom.root));
  show("intro", { enteredFromLobby: true });
  show("open");
  show("reveal");
  show("intro");
  show("podium");
  expect(played).toEqual(["start", "start", "fanfare"]);
});

test("Paced stage sounds no start when it opens mid-game on the intro", () => {
  reset();
  act(() => render(null, dom.root));
  show("intro");
  expect(played).toEqual([]);
});

test("Paced stage swaps the board for the podium and drops the game controls", () => {
  reset();
  show("open");
  expect(dom.root.querySelector(".the-board")).not.toBeNull();
  expect(dom.root.querySelector(".pacing-toggle")).not.toBeNull();
  expect(dom.root.textContent).toContain("Question 1 / 3");
  show("podium");
  expect(dom.root.querySelector(".the-board")).toBeNull();
  expect(dom.root.querySelector(".the-podium")).not.toBeNull();
  expect(dom.root.querySelector(".pacing-toggle")).toBeNull();
  expect(dom.root.textContent).not.toContain("End game");
  expect(dom.root.textContent).not.toContain("Question 1 / 3");
});

test("Paced stage sounds the start on entering each of the mode's start phases", () => {
  reset();
  act(() => render(null, dom.root));
  const startPhases = ["intro", "confidence"];
  show("confidence", { enteredFromLobby: true, startPhases });
  show("open", { startPhases });
  show("reveal", { startPhases });
  show("intro", { startPhases });
  show("confidence", { startPhases });
  expect(played).toEqual(["start", "start", "start"]);
});

test("Paced stage adds the mode's own class to its root element", () => {
  reset();
  show("open", { className: "duel-stage christmas" });
  expect(dom.root.firstElementChild?.className.split(/\s+/).filter(Boolean)).toEqual(["stage", "duel-stage", "christmas"]);
});

test("Paced stage toggles pacing in both directions", () => {
  reset();
  show("open");
  const pacing = dom.root.querySelector<HTMLInputElement>(".pacing-toggle input")!;
  expect(pacing.checked).toBe(false);
  act(() => pacing.click());
  expect(send.mock.calls.map(([m]) => m)).toEqual([{ type: "host.setPacing", pacing: "auto" }]);
});

test("Paced stage ignores its shortcuts while a form field has focus", () => {
  reset();
  const request = mock(() => Promise.resolve());
  Object.defineProperty(document.documentElement, "requestFullscreen", { configurable: true, value: request });
  show("open");
  const field = dom.root.querySelector(".pacing-toggle input")!;
  for (const k of [" ", "ArrowRight", "s", "f"]) act(() => void field.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true })));
  expect(send).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

test("Paced stage sounds the start only on a phase change when the mode turns off the start on entry", () => {
  reset();
  act(() => render(null, dom.root));
  show("intro", { enteredFromLobby: true, startOnEntry: false });
  show("open", { startOnEntry: false });
  show("intro", { startOnEntry: false });
  expect(played).toEqual(["start"]);
});

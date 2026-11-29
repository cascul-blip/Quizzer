import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { StreamedStageView } from "../src/client/host/streamed-stage.tsx";
import { StreamedStage } from "../src/client/host/streamed-stage.tsx";
import type { HostMsg } from "../src/shared/protocol.ts";

const window = new Window();
let root: HTMLDivElement;
const globals = ["window", "document", "navigator"] as const;
const previous = globals.map((key) => Object.getOwnPropertyDescriptor(globalThis, key));

beforeAll(() => {
  for (const key of globals) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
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

type Props = Partial<Parameters<typeof StreamedStage>[0]>;

function mount(view: Partial<StreamedStageView>, props: Props = {}) {
  if (root?.isConnected) {
    act(() => render(null, root));
    root.remove();
  }
  root = document.createElement("div");
  document.body.appendChild(root);
  const sent: HostMsg[] = [];
  const played: string[] = [];
  const asked: string[] = [];
  let answer = true;
  const base: StreamedStageView = { quiz: { title: "Fake quiz" }, phase: "countdown", remainingMs: 3000, playerCount: 4, ...view };
  const show = (v: Partial<StreamedStageView>, more: Props = {}) =>
    act(() =>
      render(
        <StreamedStage
          view={{ ...base, ...v }}
          send={(m) => sent.push(m)}
          pill="Fake mode"
          board={<div class="fake-board">Board</div>}
          podium={<div class="fake-podium">Podium</div>}
          countdownText="Get ready to fake"
          play={(s) => played.push(s)}
          confirm={(text) => {
            asked.push(text);
            return answer;
          }}
          {...props}
          {...more}
        />,
        root,
      ),
    );
  show({});
  return {
    sent,
    played,
    asked,
    show,
    refuse: () => (answer = false),
    endButton: () => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === "End game"),
  };
}

const press = (key: string, target: EventTarget = document.body) =>
  act(
    () =>
      // checked: happy-dom's KeyboardEvent is the DOM event the window installed as globals dispatches
      void target.dispatchEvent(new window.KeyboardEvent("keydown", { key, bubbles: true }) as unknown as Event),
  );

describe("Streamed stage", () => {
  test("End game sends host.end only when the host confirms, with the default text", () => {
    const stage = mount({ phase: "playing" });
    stage.refuse();
    act(() => stage.endButton()!.click());
    expect(stage.sent).toEqual([]);
    expect(stage.asked).toEqual(["End the game now and show the final results?"]);
    const again = mount({ phase: "playing" });
    act(() => again.endButton()!.click());
    expect(again.sent).toEqual([{ type: "host.end" }]);
  });

  test("End game asks the mode's own confirm text", () => {
    const stage = mount({ phase: "playing" }, { confirmText: "The least damaged tower wins." });
    act(() => stage.endButton()!.click());
    expect(stage.asked).toEqual(["The least damaged tower wins."]);
  });

  test("the topbar shows title, mode pill, player count and header extras", () => {
    mount({ phase: "playing" }, { headerExtras: <span class="extra">Round 2</span> });
    const bar = root.querySelector(".topbar")!.textContent!;
    for (const text of ["Fake quiz", "Fake mode", "4", "Round 2"]) expect(bar).toContain(text);
  });

  test("the announcer voice toggle shows only for a mode with a voice", () => {
    const voiceToggle = () => root.querySelector("button.voice-btn");
    mount({ phase: "playing" });
    expect(voiceToggle()).toBeNull();
    mount({ phase: "playing" }, { voice: true });
    expect(voiceToggle()).not.toBeNull();
  });

  test("the podium replaces the board and hides End game", () => {
    const stage = mount({ phase: "playing" });
    expect(root.querySelector(".fake-board")).not.toBeNull();
    expect(root.querySelector(".fake-podium")).toBeNull();
    stage.show({ phase: "podium" });
    expect(root.querySelector(".fake-board")).toBeNull();
    expect(root.querySelector(".fake-podium")).not.toBeNull();
    expect(stage.endButton()).toBeUndefined();
  });

  test("F toggles fullscreen, but not while typing in an input", () => {
    let requests = 0;
    document.documentElement.requestFullscreen = (() => {
      requests++;
      return Promise.resolve();
    }) as typeof document.documentElement.requestFullscreen;
    mount({ phase: "playing" });
    const input = document.createElement("input");
    root.appendChild(input);
    press("f", input);
    expect(requests).toBe(0);
    press("f");
    expect(requests).toBe(1);
  });

  test("the countdown shows the mode's text and never shows less than 1", () => {
    const stage = mount({ phase: "countdown", remainingMs: 3000 });
    expect(root.querySelector(".countdown-label")?.textContent).toBe("Get ready to fake");
    expect(root.querySelector(".countdown-num")?.textContent).toBe("3");
    stage.show({ phase: "playing" });
    expect(root.querySelector(".countdown-overlay")).toBeNull();
    mount({ phase: "countdown", remainingMs: 0 });
    expect(root.querySelector(".countdown-num")?.textContent).toBe("1");
  });

  test("the countdown restarts on a new countdown key", () => {
    const stage = mount({ phase: "countdown", remainingMs: 2000 }, { countdownKey: "countdown|1" });
    expect(root.querySelector(".countdown-num")?.textContent).toBe("2");
    stage.show({ remainingMs: 5000 });
    expect(root.querySelector(".countdown-num")?.textContent).toBe("2");
    stage.show({ remainingMs: 5000 }, { countdownKey: "countdown|2" });
    expect(root.querySelector(".countdown-num")?.textContent).toBe("5");
  });

  test("play starting sounds the start, and the podium sounds the fanfare by default", () => {
    const stage = mount({ phase: "countdown" });
    expect(stage.played).toEqual([]);
    stage.show({ phase: "playing" });
    expect(stage.played).toEqual(["start"]);
    stage.show({ phase: "podium" });
    expect(stage.played).toEqual(["start", "fanfare"]);
  });

  test("the start sounds only on entering the start phase, not again on the same phase", () => {
    const stage = mount({ phase: "countdown" });
    stage.show({ phase: "playing" });
    stage.show({ phase: "playing", remainingMs: 1000 });
    stage.show({ phase: "countdown" });
    expect(stage.played).toEqual(["start"]);
  });

  test("a custom start predicate decides when the start plays", () => {
    const stage = mount({ phase: "countdown" }, { start: (prev, next) => prev === "countdown" && next === "build" });
    stage.show({ phase: "playing" });
    expect(stage.played).toEqual([]);
    stage.show({ phase: "countdown" });
    stage.show({ phase: "build" });
    expect(stage.played).toEqual(["start"]);
  });

  test("the clock ticks once per second, not again within the same second", () => {
    const stage = mount({ phase: "playing" }, { clockMs: 9_000 });
    stage.show({ phase: "playing" }, { clockMs: 8_900 });
    expect(stage.played).toEqual(["tick"]);
  });

  test("the board gets the mode's class and style", () => {
    mount({ phase: "playing" }, { boardClass: "fake-wrap", boardStyle: { background: "red" } });
    const main = root.querySelector("main")!;
    expect(main.className).toBe("fake-wrap");
    expect(main.getAttribute("style")).toContain("red");
  });

  test("a mode can replace the player count", () => {
    mount({ phase: "playing" }, { players: <span class="own-count">3 / 4</span> });
    expect(root.querySelector(".own-count")).not.toBeNull();
    expect(root.querySelector(".topbar")!.textContent).not.toContain("👥");
  });

  test("a custom fanfare predicate decides when the fanfare plays", () => {
    const stage = mount({ phase: "playing" }, { fanfare: (_prev, next) => next === "escaped" });
    stage.show({ phase: "podium" });
    expect(stage.played).toEqual([]);
    stage.show({ phase: "escaped" });
    expect(stage.played).toEqual(["fanfare"]);
  });

  test("the clock ticks in its last 10 seconds, high in the last 3", () => {
    expect(mount({ phase: "playing" }, { clockMs: 12_000 }).played).toEqual([]);
    expect(mount({ phase: "playing" }, { clockMs: 9_000 }).played).toEqual(["tick"]);
    expect(mount({ phase: "playing" }, { clockMs: 2_500 }).played).toEqual(["tickHigh"]);
  });

  test("a mode without a clock never ticks", () => {
    expect(mount({ phase: "playing", remainingMs: 2_000 }).played).toEqual([]);
  });
});

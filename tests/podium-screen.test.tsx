import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { Window } from "happy-dom";
import { render } from "preact";
import { act } from "preact/test-utils";
import { PodiumScreen } from "../src/client/host/podium-screen.tsx";
import type { QuestionError } from "../src/shared/mode-views.ts";
import type { HostMsg } from "../src/shared/protocol.ts";
import { podiumAwards } from "../src/shared/shared-mode-entry.ts";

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

const AWARDS = podiumAwards(
  { mostCorrect: "Most correct answers", bestDriver: "Best driver" },
  { mostCorrect: { icon: "✅", unit: "correct" }, bestDriver: { icon: "🏎", valueText: (mph) => `+${mph} mph` } },
);
const errors: QuestionError[] = [{ wrong: 3, text: "Capital of France?", answers: ["Paris"] }];

function mount(awardValues: Parameters<typeof PodiumScreen>[0]["awardValues"] = null) {
  root = document.createElement("div");
  document.body.appendChild(root);
  const sent: HostMsg[] = [];
  act(() =>
    render(
      <PodiumScreen
        view={{ quiz: { id: "quiz-1" }, errors }}
        send={(m) => sent.push(m)}
        class="podium"
        heading={<h1>Final results</h1>}
        awards={AWARDS}
        awardValues={awardValues}
      >
        <div class="places">Noel first</div>
      </PodiumScreen>,
      root,
    ),
  );
  return sent;
}

const button = (label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.includes(label))!;
const awards = () => [...root.querySelectorAll(".award")].map((a) => a.textContent);

describe("Podium screen", () => {
  test("Play again reopens the quiz's lobby and Done closes the game", () => {
    const sent = mount();
    act(() => button("Play again").click());
    act(() => button("Done").click());
    expect(sent).toEqual([{ type: "host.open", quizId: "quiz-1" }, { type: "host.close" }]);
  });

  test("the Errors toggle swaps the places and awards for the most-missed questions, and back", () => {
    mount();
    act(() => button("Show errors").click());
    expect(root.querySelector(".places")).toBeNull();
    expect(root.querySelector(".awards")).toBeNull();
    expect(root.querySelector(".errors-table")?.textContent).toContain("Capital of France?");
    expect(root.querySelector("h1")?.textContent).toBe("Final results");
    act(() => button("Show results").click());
    expect(root.querySelector(".places")?.textContent).toBe("Noel first");
    expect(root.querySelector(".errors")).toBeNull();
  });

  test("lists the awards in the declared order, with a dash for an award nobody won", () => {
    mount({ mostCorrect: null, bestDriver: { value: 40, nicknames: ["Noel", "Holly"] } });
    expect(awards()).toEqual(["✅Most correct answers—", "🏎Best driverNoel, Holly+40 mph"]);
  });

  test("a won award without its own wording reads the value and unit", () => {
    mount({ mostCorrect: { value: 7, nicknames: ["Ivy"] }, bestDriver: null });
    expect(awards()).toEqual(["✅Most correct answersIvy7 correct", "🏎Best driver—"]);
  });
});

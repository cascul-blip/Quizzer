import { describe, expect, mock, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { StreamedPhoneStageView } from "../src/client/player/streamed-phone-stage.tsx";
import { StreamedPhoneStage } from "../src/client/player/streamed-phone-stage.tsx";
import type { StreamQuestionView } from "../src/shared/mode-views.ts";
import type { ClientMsg } from "../src/shared/protocol.ts";
import { usePhoneDom } from "./phone-dom.ts";

const QUESTION: StreamQuestionView = {
  seq: 3,
  type: "multiple_choice",
  text: "2 + 2?",
  options: ["3", "4", "5"],
};

function makeView(overrides: Partial<StreamedPhoneStageView> = {}): StreamedPhoneStageView {
  return {
    phase: "playing",
    question: QUESTION,
    feedback: null,
    ...overrides,
  };
}

describe("StreamedPhoneStage", () => {
  const dom = usePhoneDom();

  test("renders countdown with default layout and updates as time passes", () => {
    const send = mock((_msg: ClientMsg) => {});
    act(() => {
      render(
        <StreamedPhoneStage
          view={makeView({ phase: "countdown", question: null })}
          send={send}
          gameClass="test-game"
          header={<span class="name">Ada</span>}
          countdownMs={3000}
          countdown={<p class="muted">Get ready!</p>}
          podium={<main>Podium</main>}
          rightText="Correct!"
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".game.test-game")).not.toBeNull();
    expect(dom.root.querySelector("header.bar .name")?.textContent).toBe("Ada");
    expect(dom.root.querySelector(".tower-count")?.textContent).toBe("3");

    dom.advance(1100);
    expect(dom.root.querySelector(".tower-count")?.textContent).toBe("2");
  });

  test("dispatches streamed.answer when a question option is tapped", () => {
    const send = mock((_msg: ClientMsg) => {});
    act(() => {
      render(
        <StreamedPhoneStage
          view={makeView()}
          send={send}
          header={<span class="name">Ada</span>}
          beforeQuestion={<div class="banner">Bonus!</div>}
          countdownMs={0}
          countdown={null}
          podium={<main>Podium</main>}
          rightText="Correct!"
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".banner")?.textContent).toBe("Bonus!");
    const buttons = dom.root.querySelectorAll("button.answer");
    expect(buttons.length).toBe(3);

    act(() => {
      (buttons[1] as HTMLButtonElement).click();
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: "streamed.answer", seq: 3, option: 1, text: undefined });
  });

  test("renders spinner when playing with no question and no activity", () => {
    const send = mock((_msg: ClientMsg) => {});
    act(() => {
      render(
        <StreamedPhoneStage
          view={makeView({ question: null })}
          send={send}
          header={<span class="name">Ada</span>}
          countdownMs={0}
          countdown={null}
          podium={<main>Podium</main>}
          rightText="Correct!"
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".spinner")).not.toBeNull();
  });

  test("renders activity instead of StreamQuestion and respects showFeedback", () => {
    const send = mock((_msg: ClientMsg) => {});
    const view = makeView({
      feedback: { seq: 3, correct: true, answers: [], remainingMs: 1000, penaltyDurationMs: 0 },
    });

    act(() => {
      render(
        <StreamedPhoneStage
          view={view}
          send={send}
          header={<span class="name">Ada</span>}
          countdownMs={0}
          countdown={null}
          podium={<main>Podium</main>}
          activity={<main class="custom-activity">Move!</main>}
          showFeedback={false}
          rightText="+1 move"
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".custom-activity")?.textContent).toBe("Move!");
    expect(dom.root.querySelector("button.answer")).toBeNull();
    expect(dom.root.querySelector(".flash")).toBeNull();

    act(() => {
      render(
        <StreamedPhoneStage
          view={view}
          send={send}
          header={<span class="name">Ada</span>}
          countdownMs={0}
          countdown={null}
          podium={<main>Podium</main>}
          activity={<main class="custom-activity">Move!</main>}
          showFeedback={true}
          rightText="+1 move"
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".flash-text")?.textContent).toBe("+1 move");
  });

  test("switches to podium when phase is podium", () => {
    const send = mock((_msg: ClientMsg) => {});
    act(() => {
      render(
        <StreamedPhoneStage
          view={makeView({ phase: "podium", question: null })}
          send={send}
          header={<span class="name">Ada</span>}
          countdownMs={0}
          countdown={null}
          podium={<main class="podium-body">1st place</main>}
          rightText="Correct!"
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".podium-body")?.textContent).toBe("1st place");
  });
});

import { describe, expect, mock, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { StreamedPhoneStageView } from "../src/client/player/streamed-phone-stage.tsx";
import { StreamedPhoneStage } from "../src/client/player/streamed-phone-stage.tsx";
import type { StreamedAnswerMsg, StreamQuestionView } from "../src/shared/mode-views.ts";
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

describe("Streamed phone stage", () => {
  const dom = usePhoneDom();

  test("renders the standard countdown and clamps the display to one second", () => {
    const send = mock((_msg: StreamedAnswerMsg) => {});
    function showCountdown(seconds: number) {
      act(() => {
        render(
          <StreamedPhoneStage
            view={makeView({ phase: "countdown", question: null })}
            send={send}
            gameClass="test-game"
            header={<span class="name">Ada</span>}
            countdown={{ kind: "standard", seconds, copy: <p class="muted">Get ready!</p> }}
            podium={<main>Podium</main>}
            feedbackText={null}
          />,
          dom.root,
        );
      });
    }

    showCountdown(3);
    expect(dom.root.querySelector(".game.test-game")).not.toBeNull();
    expect(dom.root.querySelector("header.bar .name")?.textContent).toBe("Ada");
    expect(dom.root.querySelector("main .muted")?.textContent).toBe("Get ready!");
    expect(dom.root.querySelector(".tower-count")?.textContent).toBe("3");

    showCountdown(2);
    expect(dom.root.querySelector(".tower-count")?.textContent).toBe("2");

    showCountdown(0);
    expect(dom.root.querySelector(".tower-count")?.textContent).toBe("1");
  });

  test("renders custom countdown content", () => {
    act(() => {
      render(
        <StreamedPhoneStage
          view={makeView({ phase: "countdown", question: null })}
          send={() => {}}
          header={<span class="name">Ada</span>}
          countdown={{
            kind: "custom",
            content: (
              <main class="center">
                <h1>3</h1>
              </main>
            ),
          }}
          podium={<main>Podium</main>}
          feedbackText={null}
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector("main h1")?.textContent).toBe("3");
    expect(dom.root.querySelector(".tower-count")).toBeNull();
  });

  test("dispatches streamed.answer when a question option is tapped", () => {
    const send = mock((_msg: StreamedAnswerMsg) => {});
    act(() => {
      render(
        <StreamedPhoneStage
          view={makeView()}
          send={send}
          header={<span class="name">Ada</span>}
          beforeQuestion={<div class="banner">Bonus!</div>}
          countdown={{ kind: "standard", seconds: 0, copy: null }}
          podium={<main>Podium</main>}
          feedbackText={null}
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".banner")?.textContent).toBe("Bonus!");
    const buttons = dom.root.querySelectorAll<HTMLButtonElement>("button.answer");
    expect(buttons.length).toBe(3);

    const correctAnswer = buttons[1];
    expect(correctAnswer).toBeDefined();
    act(() => correctAnswer?.click());

    expect(send).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledWith({ type: "streamed.answer", seq: 3, option: 1, text: undefined });
  });

  test("renders spinner when playing with no question and no activity", () => {
    const send = mock((_msg: StreamedAnswerMsg) => {});
    act(() => {
      render(
        <StreamedPhoneStage
          view={makeView({ question: null })}
          send={send}
          header={<span class="name">Ada</span>}
          countdown={{ kind: "standard", seconds: 0, copy: null }}
          podium={<main>Podium</main>}
          feedbackText={null}
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".spinner")).not.toBeNull();
  });

  test("renders activity and can unmount lingering answer feedback", () => {
    const send = mock((_msg: StreamedAnswerMsg) => {});
    const view = makeView({
      feedback: { seq: 3, correct: true, answers: [], remainingMs: 1000, penaltyDurationMs: 0 },
    });

    function showStage(view: StreamedPhoneStageView, feedbackText: string | null) {
      act(() => {
        render(
          <StreamedPhoneStage
            view={view}
            send={send}
            header={<span class="name">Ada</span>}
            countdown={{ kind: "standard", seconds: 0, copy: null }}
            podium={<main>Podium</main>}
            activity={<main class="custom-activity">Move!</main>}
            feedbackText={feedbackText}
          />,
          dom.root,
        );
      });
    }

    showStage(view, "+1 move");
    expect(dom.root.querySelector(".custom-activity")?.textContent).toBe("Move!");
    expect(dom.root.querySelector("button.answer")).toBeNull();
    expect(dom.root.querySelector(".flash-text")?.textContent).toBe("+1 move");

    showStage(view, null);
    expect(dom.root.querySelector(".flash")).toBeNull();

    showStage({ ...view, feedback: null }, "+1 move");
    expect(dom.root.querySelector(".flash")).toBeNull();
  });

  test("switches to podium when phase is podium", () => {
    const send = mock((_msg: StreamedAnswerMsg) => {});
    act(() => {
      render(
        <StreamedPhoneStage
          view={makeView({ phase: "podium", question: null })}
          send={send}
          header={<span class="name">Ada</span>}
          countdown={{ kind: "standard", seconds: 0, copy: null }}
          podium={<main class="podium-body">1st place</main>}
          feedbackText={null}
        />,
        dom.root,
      );
    });

    expect(dom.root.querySelector(".podium-body")?.textContent).toBe("1st place");
  });
});

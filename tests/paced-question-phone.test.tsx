import { describe, expect, mock, test } from "bun:test";
import type { VNode } from "preact";
import { render } from "preact";
import { act } from "preact/test-utils";
import type { PhoneView } from "../src/client/player/common.tsx";
import { PhoneModeScreen } from "../src/client/player/modes.tsx";
import { PacedQuestionAnswering, PacedQuestionAnswerReveal, PacedQuestionFeedback, PacedQuestionIntro } from "../src/client/player/paced-question.tsx";
import type { QuestionView } from "../src/shared/mode-views.ts";
import type { ClassicView } from "../src/shared/modes/classic.ts";
import type { DuelArenaResult, DuelistResult, DuelPlayerRef, PlayerDuelView } from "../src/shared/modes/duel.ts";
import type { PlayerMemoryView } from "../src/shared/modes/memory.ts";
import type { PlayerRacerView, RacerTurn } from "../src/shared/modes/racer.ts";
import type { ClientMsg } from "../src/shared/protocol.ts";
import { usePhoneDom } from "./phone-dom.ts";

const dom = usePhoneDom();
const question: QuestionView = {
  index: 2,
  total: 5,
  type: "multiple_choice",
  text: "How many?",
  options: ["One", "Two"],
  timeLimitSec: 15,
  remainingMs: 15_000,
};
const pinQuestion: QuestionView = {
  ...question,
  type: "pin",
  image: "locations.png",
  spots: [
    { x: 0.2, y: 0.4 },
    { x: 0.7, y: 0.2 },
  ],
};
const unanswered = { myChoice: null, myText: null };

function show(screen: VNode) {
  act(() => render(screen, dom.root));
}

function click(selector: string) {
  act(() => dom.root.querySelector<HTMLButtonElement>(selector)!.click());
}

describe("Paced question on the phone", () => {
  test("introduces the question before offering any answers", () => {
    show(<PacedQuestionIntro question={question} label="Question 3" />);
    expect(dom.root.querySelector("h1")?.textContent).toBe("How many?");
    expect(dom.root.textContent).toContain("Question 3");
    expect(dom.root.textContent).toContain("Get ready");
    expect(dom.root.querySelector("button")).toBeNull();
  });

  test("shows the question clock, locks a local choice and resets for a different question", () => {
    const submit = mock((_option: number, _text?: string) => {});
    show(<PacedQuestionAnswering question={question} view={unanswered} submit={submit} />);
    expect(dom.root.querySelector(".timer")?.textContent).toBe("15");
    dom.advance(10_005);
    expect(dom.root.querySelector(".timer.urgent")?.textContent).toBe("5");
    click(".answer:last-child");
    expect(dom.root.textContent).toContain("Answer locked in");
    expect(dom.root.textContent).toContain("Two");
    expect(dom.vibrate.mock.calls).toEqual([[30]]);
    expect(submit.mock.calls).toEqual([[1]]);

    const next = { ...question, index: 3, text: "How many now?" };
    show(<PacedQuestionAnswering question={next} view={unanswered} submit={submit} />);
    expect(dom.root.querySelector(".q-text")?.textContent).toBe("How many now?");
    expect(dom.root.querySelector(".timer")?.textContent).toBe("15");
    show(<PacedQuestionAnswering question={next} view={{ ...unanswered, myChoice: 0 }} submit={submit} />);
    expect(dom.root.textContent).toContain("Answer locked in");
    expect(dom.root.textContent).toContain("One");
    expect(submit).toHaveBeenCalledTimes(1);
  });

  test("locks trimmed typed answers until the question changes and accepts the server's locked text", () => {
    const submit = mock((_option: number, _text?: string) => {});
    const text: QuestionView = { ...question, type: "text", options: [], image: "image.png" };
    show(<PacedQuestionAnswering question={text} view={unanswered} submit={submit} />);
    expect(dom.root.querySelector(".q-img")?.getAttribute("src")).toBe("/image.png");
    const input = dom.root.querySelector("input")!;
    act(() => {
      input.value = "  holly  ";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      dom.root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(submit.mock.calls).toEqual([[0, "holly"]]);
    expect(dom.vibrate.mock.calls).toEqual([[30]]);
    expect(dom.root.querySelector(".locked-text")?.textContent).toBe("holly");
    show(<PacedQuestionAnswering question={text} view={{ ...unanswered, myText: "Holly" }} submit={submit} />);
    expect(dom.root.querySelector(".locked-text")?.textContent).toBe("Holly");
    show(<PacedQuestionAnswering question={{ ...text, index: 3 }} view={unanswered} submit={submit} />);
    expect(dom.root.querySelector("input")?.value).toBe("");
    expect(dom.root.querySelector(".locked-text")).toBeNull();
  });

  test("sets the pin without answering, then submits the chosen spot", () => {
    const submit = mock((_option: number, _text?: string) => {});
    show(<PacedQuestionAnswering question={pinQuestion} view={unanswered} submit={submit} />);
    expect(dom.root.querySelector(".pin-img")?.getAttribute("src")).toBe("/locations.png");
    expect(dom.root.querySelector<HTMLButtonElement>(".pin-submit")!.disabled).toBe(true);
    click('[aria-label="Spot Two"]');
    expect(dom.root.querySelector<HTMLButtonElement>(".pin-submit")!.disabled).toBe(false);
    expect(submit).not.toHaveBeenCalled();
    click(".pin-submit");
    expect(submit.mock.calls).toEqual([[1]]);
    expect(dom.vibrate.mock.calls).toEqual([[30]]);
    expect(dom.root.textContent).toContain("Answer locked in");
  });

  test("applies the long class only when visible question text exceeds 140 characters", () => {
    const submit = mock((_option: number, _text?: string) => {});
    const exact = "a".repeat(140);
    show(<PacedQuestionAnswering question={{ ...question, text: exact }} view={unanswered} submit={submit} />);
    expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(false);

    const over = "a".repeat(141);
    show(<PacedQuestionAnswering question={{ ...question, text: over }} view={unanswered} submit={submit} />);
    expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(true);

    const mathWithinLimit = `${"a".repeat(130)} $\\frac{1}{2}$`;
    show(<PacedQuestionAnswering question={{ ...question, text: mathWithinLimit }} view={unanswered} submit={submit} />);
    expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(false);
  });

  test("uses custom locked-screen class, heading and subtitle when provided", () => {
    const submit = mock((_option: number, _text?: string) => {});
    show(
      <PacedQuestionAnswering
        question={question}
        view={{ myChoice: 0, myText: null }}
        submit={submit}
        lockedScreen={{ className: "duel-locked", heading: "Locked in", subtitle: "Hand on your holster…", subtitleClassName: "duel-ask" }}
      />,
    );
    expect(dom.root.querySelector("main.center.duel-locked")).not.toBeNull();
    expect(dom.root.querySelector("h1")?.textContent).toBe("Locked in");
    expect(dom.root.querySelector("p.duel-ask")?.textContent).toBe("Hand on your holster…");
  });

  test("renders the banner slot between the question image and answer controls for choice, text and Pin questions", () => {
    const submit = mock((_option: number, _text?: string) => {});
    const banner = <div class="test-banner">Driver note</div>;

    show(<PacedQuestionAnswering question={{ ...question, image: "pic.png" }} view={unanswered} submit={submit} banner={banner} />);
    const choiceChildren = Array.from(dom.root.querySelector("main.answering")!.children).map((el) => el.className);
    expect(choiceChildren).toEqual(["q-head", "q-img", "test-banner", "answers n2"]);

    show(<PacedQuestionAnswering question={{ ...question, type: "text", options: [], image: "pic.png" }} view={unanswered} submit={submit} banner={banner} />);
    const textChildren = Array.from(dom.root.querySelector("main.answering")!.children).map((el) => el.className);
    expect(textChildren).toEqual(["q-head", "q-img", "test-banner", "text-answer"]);

    show(<PacedQuestionAnswering question={pinQuestion} view={unanswered} submit={submit} banner={banner} />);
    const pinChildren = Array.from(dom.root.querySelector("main.answering")!.children).map((el) => el.className);
    expect(pinChildren).toEqual(["q-head", "test-banner", "pin-dragger"]);
  });

  test("blocks choice clicks, typed input, Pin selection and vibration while disabled", () => {
    const submit = mock((_option: number, _text?: string) => {});
    show(<PacedQuestionAnswering question={question} view={unanswered} submit={submit} disabled />);
    expect(dom.root.querySelector(".answers")?.classList.contains("is-disabled")).toBe(true);
    click(".answer:first-child");
    expect(submit).not.toHaveBeenCalled();
    expect(dom.vibrate).not.toHaveBeenCalled();
    expect(dom.root.textContent).not.toContain("Answer locked in");

    const textQuestion: QuestionView = { ...question, type: "text", options: [] };
    show(<PacedQuestionAnswering question={textQuestion} view={unanswered} submit={submit} disabled />);
    const input = dom.root.querySelector("input")!;
    expect(input.disabled).toBe(true);
    act(() => {
      input.value = "holly";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(dom.root.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    act(() => {
      dom.root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(submit).not.toHaveBeenCalled();
    expect(dom.vibrate).not.toHaveBeenCalled();

    show(<PacedQuestionAnswering question={pinQuestion} view={unanswered} submit={submit} disabled />);
    click('[aria-label="Spot Two"]');
    expect(dom.root.querySelector<HTMLButtonElement>(".pin-submit")!.disabled).toBe(true);
    click(".pin-submit");
    expect(submit).not.toHaveBeenCalled();
    expect(dom.vibrate).not.toHaveBeenCalled();
  });

  test("renders full-list and correct-only option reveals through the shared answer reveal", () => {
    show(<PacedQuestionAnswerReveal question={question} correct={[1]} choice={0} />);
    const fullItems = Array.from(dom.root.querySelectorAll(".reveal-item"));
    expect(fullItems).toHaveLength(2);
    expect(fullItems[0]?.classList.contains("is-other")).toBe(true);
    expect(fullItems[0]?.classList.contains("is-wrong-pick")).toBe(true);
    expect(fullItems[0]?.textContent).toContain("✗ Your pick");
    expect(fullItems[1]?.classList.contains("is-correct")).toBe(true);
    expect(fullItems[1]?.textContent).toContain("✓ Answer");

    show(<PacedQuestionAnswerReveal question={question} correct={[0, 1]} choice={1} />);
    const bothCorrect = Array.from(dom.root.querySelectorAll(".reveal-item"));
    expect(bothCorrect[0]?.textContent).toContain("✓ Correct");
    expect(bothCorrect[1]?.textContent).toContain("Your pick");
    expect(bothCorrect[1]?.textContent).not.toContain("✗ Your pick");

    show(<PacedQuestionAnswerReveal question={question} correct={[1]} choice={0} onlyCorrect />);
    const onlyItems = Array.from(dom.root.querySelectorAll(".reveal-item"));
    expect(onlyItems).toHaveLength(1);
    expect(onlyItems[0]?.classList.contains("is-correct")).toBe(true);
    expect(onlyItems[0]?.textContent).toContain("Two");
    expect(onlyItems[0]?.textContent).toContain("✓ Answer");
    expect(onlyItems[0]?.textContent).not.toContain("Your pick");

    show(<PacedQuestionAnswerReveal question={question} correct={[0, 1]} choice={0} onlyCorrect />);
    expect(dom.root.querySelectorAll(".reveal-item")).toHaveLength(2);
    expect(dom.root.querySelector(".reveal-item")?.textContent).toContain("✓ Correct");
  });

  test("renders typed text with an optional class and Pin question boards in the shared answer reveal", () => {
    const textQuestion: QuestionView = { ...question, type: "text", options: ["Two"] };
    show(<PacedQuestionAnswerReveal question={textQuestion} correct={[0]} myText="two" typedClassName="duel-typed" onlyCorrect />);
    expect(dom.root.querySelector("p.muted.duel-typed")?.textContent).toBe("You typed: two");
    expect(dom.root.querySelector(".reveal-item")?.textContent).toContain("Two");

    show(<PacedQuestionAnswerReveal question={textQuestion} correct={[0]} myText={null} onlyCorrect />);
    expect(dom.root.querySelector("p.muted")).toBeNull();

    show(<PacedQuestionAnswerReveal question={pinQuestion} correct={[1]} choice={0} onlyCorrect />);
    expect(dom.root.querySelector(".pin-result .pin-board")).not.toBeNull();
    expect(dom.root.querySelector(".has-pin.is-wrong")?.getAttribute("aria-label")).toBe("Spot One");
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");

    show(<PacedQuestionAnswerReveal question={pinQuestion} correct={[1]} choice={1} onlyCorrect />);
    expect(dom.root.querySelector(".has-pin.is-wrong")).toBeNull();
    expect(dom.root.querySelector(".has-pin.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");
  });

  test("shows the verdict, right answers, wrong pick, typed answer, reward and standing", () => {
    show(
      <PacedQuestionFeedback question={question} result={{ choice: 0, correct: [1], wasCorrect: false }} myText={null} reward="+0 chips">
        1 chip
      </PacedQuestionFeedback>,
    );
    expect(dom.root.querySelector("h1")?.textContent).toBe("Wrong");
    expect(dom.root.querySelector(".is-wrong-pick")?.textContent).toContain("One");
    expect(dom.root.querySelector(".is-correct")?.textContent).toContain("Two");
    expect(dom.root.querySelector(".points")?.textContent).toBe("+0 chips");
    expect(dom.root.querySelector(".standing")?.textContent).toBe("1 chip");

    show(
      <PacedQuestionFeedback
        question={{ ...question, type: "text" }}
        result={{ choice: null, correct: [0], wasCorrect: true }}
        myText="one"
        reward="+1,000"
        streak={3}
      >
        3,000 points
      </PacedQuestionFeedback>,
    );
    expect(dom.root.querySelector("h1")?.textContent).toBe("Correct!");
    expect(dom.root.textContent).toContain("You typed: one");
    expect(dom.root.querySelector(".streak-note")?.textContent).toContain("3 in a row!");

    show(
      <PacedQuestionFeedback question={question} result={{ choice: null, correct: [0, 1], wasCorrect: false }} myText={null} reward="+0">
        0 points
      </PacedQuestionFeedback>,
    );
    expect(dom.root.querySelector("h1")?.textContent).toBe("Time's up!");
    expect(dom.root.querySelectorAll(".is-correct")).toHaveLength(2);
  });

  test("shows the pin at the player's wrong spot and marks the right spot", () => {
    show(
      <PacedQuestionFeedback question={pinQuestion} result={{ choice: 0, correct: [1], wasCorrect: false }} myText={null} reward="+0 chips">
        1 chip
      </PacedQuestionFeedback>,
    );
    expect(dom.root.querySelector(".has-pin.is-wrong")?.getAttribute("aria-label")).toBe("Spot One");
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");
  });
});

test("Classic sends its paced answer message and shows its score and streak through the phone mode entry", () => {
  const send = mock((_message: ClientMsg) => {});
  const view: ClassicView = {
    kind: "classic",
    title: "Christmas Quiz",
    phase: "intro",
    me: { id: "noel", avatar: { avatar: "santaclaus", accessory: "none" }, nickname: "Noel", score: 3_000, rank: 1, streak: 5 },
    playerCount: 4,
    question,
    ...unanswered,
    result: null,
    podium: null,
  };
  show(<PhoneModeScreen view={view} send={send} resumeVersion={0} />);
  expect(dom.root.textContent).toContain("Question 3 of 5");
  show(<PhoneModeScreen view={{ ...view, phase: "open" }} send={send} resumeVersion={0} />);
  click(".answer:last-child");
  expect(send.mock.calls).toEqual([[{ type: "answer", qIndex: 2, option: 1, text: undefined }]]);
  show(
    <PhoneModeScreen
      view={{ ...view, phase: "leaderboard", result: { choice: 1, correct: [1], wasCorrect: true, points: 1_000 } }}
      send={send}
      resumeVersion={0}
    />,
  );
  expect(dom.root.querySelector(".points")?.textContent).toBe("+1,000");
  expect(dom.root.querySelector(".standing")?.textContent).toBe("3,000 points · 1st of 4");
  expect(dom.root.querySelector(".streak-note")?.textContent).toContain("5 in a row!");
});

const duelMe: DuelPlayerRef = { id: "wyatt", nickname: "Wyatt", avatar: { avatar: "fox", accessory: "none" } };
const duelRival: DuelPlayerRef = { id: "doc", nickname: "Doc", avatar: { avatar: "cat", accessory: "none" } };

function duelView(overrides: Partial<PlayerDuelView> = {}): PlayerDuelView {
  return {
    kind: "duel",
    theme: "classic",
    phase: "open",
    title: "Showdown Quiz",
    me: { ...duelMe, arena: 2, rank: 2, points: 3, wins: 2, losses: 1, draws: 0, reign: 0 },
    playerCount: 4,
    round: 1,
    rounds: 10,
    question,
    phaseRemainingMs: 15_000,
    phaseDurationMs: 15_000,
    arena: 2,
    arenaCount: 3,
    opponents: [duelRival],
    ...unanswered,
    reveal: null,
    myDuel: null,
    result: null,
    ...overrides,
  };
}

function duelResult(meOutcome: DuelistResult["outcome"], nextArena: number, points: number, draw = false): DuelArenaResult {
  const rivalOutcome: DuelistResult["outcome"] = meOutcome === "win" ? "lose" : meOutcome === "lose" ? "win" : "stay";
  return {
    arena: 2,
    draw,
    duelists: [
      { ...duelMe, correct: meOutcome === "win", answerDurationMs: 1_200, outcome: meOutcome, points, nextArena },
      { ...duelRival, correct: rivalOutcome === "win", answerDurationMs: 2_000, outcome: rivalOutcome, points: rivalOutcome === "win" ? 2 : 0, nextArena: 2 },
    ],
  };
}

describe("Showdown on the phone", () => {
  test("applies the long class over 140 visible characters and sends duel.answer with vibration on choice, text and Pin submission", () => {
    const send = mock((_message: ClientMsg) => {});
    show(<PhoneModeScreen view={duelView({ question: { ...question, text: "a".repeat(140) } })} send={send} resumeVersion={0} />);
    expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(false);

    show(<PhoneModeScreen view={duelView({ question: { ...question, text: "a".repeat(141) } })} send={send} resumeVersion={0} />);
    expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(true);

    click(".answer:last-child");
    expect(send.mock.calls).toEqual([[{ type: "duel.answer", index: 2, option: 1 }]]);
    expect(dom.vibrate.mock.calls).toEqual([[30]]);

    const textQuestion: QuestionView = { ...question, index: 3, type: "text", options: [] };
    show(<PhoneModeScreen view={duelView({ question: textQuestion })} send={send} resumeVersion={0} />);
    const input = dom.root.querySelector("input")!;
    act(() => {
      input.value = "  holly  ";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      dom.root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(send.mock.calls[1]).toEqual([{ type: "duel.answer", index: 3, option: 0, text: "holly" }]);
    expect(dom.vibrate.mock.calls).toEqual([[30], [30]]);

    show(<PhoneModeScreen view={duelView({ question: { ...pinQuestion, index: 4 } })} send={send} resumeVersion={0} />);
    click('[aria-label="Spot Two"]');
    click(".pin-submit");
    expect(send.mock.calls[2]).toEqual([{ type: "duel.answer", index: 4, option: 1 }]);
    expect(dom.vibrate.mock.calls).toEqual([[30], [30], [30]]);
  });

  test("shows Showdown's themed locked-in screen for classic and Christmas themes", () => {
    const send = mock((_message: ClientMsg) => {});
    show(<PhoneModeScreen view={duelView({ myChoice: 1 })} send={send} resumeVersion={0} />);
    expect(dom.root.querySelector("main.center.duel-locked")).not.toBeNull();
    expect(dom.root.querySelector("h1")?.textContent).toBe("Locked in");
    expect(dom.root.querySelector("p.duel-ask")?.textContent).toBe("Hand on your holster…");

    show(<PhoneModeScreen view={duelView({ theme: "christmas", myChoice: 1 })} send={send} resumeVersion={0} />);
    expect(dom.root.querySelector("main.center.duel-locked")).not.toBeNull();
    expect(dom.root.querySelector("h1")?.textContent).toBe("Locked in");
    expect(dom.root.querySelector("p.duel-ask")?.textContent).toBe("Snowball ready…");
  });

  test("shows verdict, answer duration, duel line, reveal vibration on round change and wrong-only choice reveal", () => {
    const send = mock((_message: ClientMsg) => {});
    show(
      <PhoneModeScreen
        view={duelView({
          phase: "reveal",
          round: 1,
          reveal: { choice: 1, correct: [1], wasCorrect: true, answerDurationMs: 1_200 },
          myDuel: duelResult("win", 1, 2),
        })}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector("h1")?.textContent).toBe("Correct!");
    expect(dom.root.querySelector(".points")?.textContent).toBe("1.2 s");
    expect(dom.root.querySelector(".duel-line.up")?.textContent).toContain("You drew first! +2 pts ⬆ High Noon");
    expect(dom.vibrate.mock.calls).toEqual([[[40, 40, 80]]]);
    expect(dom.root.querySelector(".reveal-list")).toBeNull();
    expect(dom.root.querySelector(".pin-result")).toBeNull();
    expect(dom.root.querySelector(".duel-typed")).toBeNull();

    show(
      <PhoneModeScreen
        view={duelView({
          phase: "reveal",
          round: 2,
          reveal: { choice: 0, correct: [1], wasCorrect: false, answerDurationMs: 3_400 },
          myDuel: duelResult("lose", 3, 0),
        })}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector("h1")?.textContent).toBe("Wrong");
    expect(dom.root.querySelector(".points")?.textContent).toBe("3.4 s");
    expect(dom.root.querySelector(".duel-line.down")?.textContent).toContain("Too slow, partner.");
    expect(dom.vibrate.mock.calls).toEqual([[[40, 40, 80]], [120]]);
    const wrongChoiceItems = Array.from(dom.root.querySelectorAll(".reveal-list .reveal-item"));
    expect(wrongChoiceItems).toHaveLength(1);
    expect(wrongChoiceItems[0]?.textContent).toContain("Two");
    expect(wrongChoiceItems[0]?.textContent).toContain("✓ Answer");
    expect(wrongChoiceItems[0]?.textContent).not.toContain("Your pick");

    show(
      <PhoneModeScreen
        view={duelView({
          phase: "reveal",
          round: 3,
          reveal: { choice: null, correct: [0, 1], wasCorrect: false, answerDurationMs: null },
          myDuel: duelResult("stay", 2, 0, true),
        })}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector("h1")?.textContent).toBe("No answer");
    expect(dom.root.querySelector(".points")).toBeNull();
    expect(dom.root.querySelector(".duel-line")?.textContent).toBe("Draw — you hold your ground");
    expect(dom.vibrate.mock.calls).toEqual([[[40, 40, 80]], [120], [30]]);
    expect(dom.root.querySelectorAll(".reveal-list .reveal-item")).toHaveLength(2);
    expect(dom.root.querySelector(".reveal-list .reveal-item")?.textContent).toContain("✓ Correct");
  });

  test("shows centered typed text and Pin question spots only when wrong on reveal", () => {
    const send = mock((_message: ClientMsg) => {});
    const textQuestion: QuestionView = { ...question, type: "text", options: ["Two"] };
    show(
      <PhoneModeScreen
        view={duelView({
          phase: "reveal",
          round: 1,
          question: textQuestion,
          myText: "one",
          reveal: { choice: null, correct: [0], wasCorrect: false, answerDurationMs: 2_500 },
          myDuel: duelResult("lose", 3, 0),
        })}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector("p.muted.duel-typed")?.textContent).toBe("You typed: one");
    expect(dom.root.querySelector(".reveal-list .reveal-item")?.textContent).toContain("Two");

    show(
      <PhoneModeScreen
        view={duelView({
          phase: "reveal",
          round: 2,
          question: textQuestion,
          myText: "two",
          reveal: { choice: null, correct: [0], wasCorrect: true, answerDurationMs: 1_800 },
          myDuel: duelResult("win", 1, 2),
        })}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".duel-typed")).toBeNull();
    expect(dom.root.querySelector(".reveal-list")).toBeNull();

    show(
      <PhoneModeScreen
        view={duelView({
          phase: "reveal",
          round: 3,
          question: pinQuestion,
          reveal: { choice: 0, correct: [1], wasCorrect: false, answerDurationMs: 2_100 },
          myDuel: duelResult("lose", 3, 0),
        })}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".pin-result .pin-board")).not.toBeNull();
    expect(dom.root.querySelector(".has-pin.is-wrong")?.getAttribute("aria-label")).toBe("Spot One");
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");

    show(
      <PhoneModeScreen
        view={duelView({
          phase: "reveal",
          round: 4,
          question: pinQuestion,
          reveal: { choice: 1, correct: [1], wasCorrect: true, answerDurationMs: 1_100 },
          myDuel: duelResult("win", 1, 2),
        })}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".pin-result")).toBeNull();
  });
});

const racerBaseView: PlayerRacerView = {
  kind: "racer",
  phase: "open",
  title: "Physics Quiz",
  me: {
    id: "sam",
    avatar: { avatar: "bear", accessory: "none" },
    nickname: "Sam",
    correct: 2,
    wrong: 0,
    turnsDriven: 1,
    mphGained: 20,
    failsAsDriver: 0,
  },
  playerCount: 4,
  question,
  phaseRemainingMs: 15_000,
  phaseDurationMs: 15_000,
  isDriver: false,
  driver: { id: "alex", avatar: { avatar: "fox", accessory: "none" }, nickname: "Alex" },
  lever: "mid",
  confidence: "mid",
  myChoice: null,
  myText: null,
  reveal: null,
  car: { speedMph: 30, crashed: false, distanceMiles: 5, topSpeedMph: 50, crashes: 0 },
  lastTurn: null,
  result: null,
};

describe("Racer phone Paced question", () => {
  test("applies the long class above 140 visible characters, shows the Confidence or repair banner, and sends racer.answer for choice, text and Pin questions", () => {
    const send = mock((_message: ClientMsg) => {});
    show(<PhoneModeScreen view={{ ...racerBaseView, question: { ...question, text: "a".repeat(140) } }} send={send} resumeVersion={0} />);
    expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(false);
    expect(dom.root.querySelector(".racer-chip")?.textContent).toContain("Alex: Confident");
    expect(dom.root.querySelector(".racer-chip")?.textContent).toContain("+20 mph if at least 2 in 3 answer right.");

    show(
      <PhoneModeScreen
        view={{
          ...racerBaseView,
          question: { ...question, text: "a".repeat(141) },
          driver: null,
          confidence: null,
          lever: null,
          car: { ...racerBaseView.car, speedMph: 0, crashed: true },
        }}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(true);
    expect(dom.root.querySelector(".racer-chip")?.textContent).toContain("Repair the car: at least half must be right");

    show(<PhoneModeScreen view={racerBaseView} send={send} resumeVersion={0} />);
    click(".answer:last-child");
    expect(send.mock.calls).toEqual([[{ type: "racer.answer", index: 2, option: 1 }]]);
    expect(dom.vibrate.mock.calls).toEqual([[30]]);
    expect(dom.root.querySelector("h1")?.textContent).toBe("Answer locked in");
    expect(dom.root.textContent).toContain("Waiting for the others…");

    send.mockClear();
    dom.vibrate.mockClear();
    const textQuestion: QuestionView = { ...question, index: 3, type: "text", options: [] };
    show(<PhoneModeScreen view={{ ...racerBaseView, question: textQuestion }} send={send} resumeVersion={0} />);
    const input = dom.root.querySelector("input")!;
    act(() => {
      input.value = "  holly  ";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      dom.root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(send.mock.calls).toEqual([[{ type: "racer.answer", index: 3, option: 0, text: "holly" }]]);
    expect(dom.root.querySelector(".locked-text")?.textContent).toBe("holly");
    expect(dom.root.querySelector("h1")?.textContent).toBe("Answer locked in");
    expect(dom.root.textContent).toContain("Waiting for the others…");

    send.mockClear();
    dom.vibrate.mockClear();
    show(<PhoneModeScreen view={{ ...racerBaseView, question: { ...pinQuestion, index: 4 } }} send={send} resumeVersion={0} />);
    click('[aria-label="Spot Two"]');
    click(".pin-submit");
    expect(send.mock.calls).toEqual([[{ type: "racer.answer", index: 4, option: 1 }]]);
    expect(dom.vibrate.mock.calls).toEqual([[30]]);
    expect(dom.root.querySelector("h1")?.textContent).toBe("Answer locked in");
    expect(dom.root.textContent).toContain("Waiting for the others…");
  });

  test("keeps the driver tap-guard disabled for 600 ms on choice, text and Pin questions while non-drivers answer immediately", () => {
    const send = mock((_message: ClientMsg) => {});
    show(<PhoneModeScreen view={{ ...racerBaseView, isDriver: false }} send={send} resumeVersion={0} />);
    click(".answer:first-child");
    expect(send.mock.calls).toEqual([[{ type: "racer.answer", index: 2, option: 0 }]]);

    send.mockClear();
    show(<PhoneModeScreen view={{ ...racerBaseView, isDriver: true, question: { ...question, index: 3 } }} send={send} resumeVersion={0} />);
    click(".answer:first-child");
    expect(send).not.toHaveBeenCalled();
    dom.advance(599);
    click(".answer:first-child");
    expect(send).not.toHaveBeenCalled();
    dom.advance(1);
    click(".answer:first-child");
    expect(send.mock.calls).toEqual([[{ type: "racer.answer", index: 3, option: 0 }]]);

    send.mockClear();
    const textQuestion: QuestionView = { ...question, index: 4, type: "text", options: [] };
    show(<PhoneModeScreen view={{ ...racerBaseView, isDriver: true, question: textQuestion }} send={send} resumeVersion={0} />);
    expect(dom.root.querySelector("input")!.disabled).toBe(true);
    dom.advance(599);
    expect(dom.root.querySelector("input")!.disabled).toBe(true);
    dom.advance(1);
    const input = dom.root.querySelector("input")!;
    expect(input.disabled).toBe(false);
    act(() => {
      input.value = "two";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      dom.root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(send.mock.calls).toEqual([[{ type: "racer.answer", index: 4, option: 0, text: "two" }]]);

    send.mockClear();
    show(<PhoneModeScreen view={{ ...racerBaseView, isDriver: true, question: { ...pinQuestion, index: 5 } }} send={send} resumeVersion={0} />);
    click('[aria-label="Spot Two"]');
    expect(dom.root.querySelector<HTMLButtonElement>(".pin-submit")!.disabled).toBe(true);
    dom.advance(599);
    click('[aria-label="Spot Two"]');
    expect(dom.root.querySelector<HTMLButtonElement>(".pin-submit")!.disabled).toBe(true);
    dom.advance(1);
    click('[aria-label="Spot Two"]');
    expect(dom.root.querySelector<HTMLButtonElement>(".pin-submit")!.disabled).toBe(false);
    click(".pin-submit");
    expect(send.mock.calls).toEqual([[{ type: "racer.answer", index: 5, option: 1 }]]);
  });

  test("shows verdict, correct options, turn summary card and car strip on reveal", () => {
    const send = mock((_message: ClientMsg) => {});
    const lastTurn: RacerTurn = {
      index: 2,
      driver: { id: "alex", avatar: { avatar: "fox", accessory: "none" }, nickname: "Alex" },
      confidence: "mid",
      correct: 3,
      total: 4,
      gainMph: 20,
      fails: 0,
      speedBefore: 30,
      speedAfter: 50,
      crashed: false,
      repaired: false,
      distanceAdded: 8.33,
    };
    show(
      <PhoneModeScreen
        view={{
          ...racerBaseView,
          phase: "reveal",
          car: { ...racerBaseView.car, speedMph: 50 },
          reveal: { choice: 1, correct: [1], wasCorrect: true },
          lastTurn,
        }}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".verdict h1")?.textContent).toBe("Correct!");
    const items = Array.from(dom.root.querySelectorAll(".reveal-list .reveal-item"));
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("Two");
    expect(items[0]?.textContent).toContain("✓ Answer");
    const cardText = dom.root.querySelector(".racer-card")?.textContent ?? "";
    expect(cardText).toContain("3 of 4 correct (75%)");
    expect(cardText).toContain("Alex said: Confident");
    expect(cardText).toContain("+20 mph");
    expect(cardText).toContain("30 → 50 mph");
    expect(dom.root.querySelector(".racer-strip")).not.toBeNull();

    show(
      <PhoneModeScreen
        view={{
          ...racerBaseView,
          phase: "reveal",
          reveal: { choice: 0, correct: [1], wasCorrect: false },
          lastTurn,
        }}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".verdict h1")?.textContent).toBe("Wrong");

    show(
      <PhoneModeScreen
        view={{
          ...racerBaseView,
          phase: "reveal",
          reveal: { choice: null, correct: [1], wasCorrect: false },
          lastTurn,
        }}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".verdict h1")?.textContent).toBe("No answer");
  });

  test("vibrates 30 ms when submitting a typed text answer", () => {
    const send = mock((_message: ClientMsg) => {});
    const textQuestion: QuestionView = { ...question, index: 3, type: "text", options: [] };
    show(<PhoneModeScreen view={{ ...racerBaseView, question: textQuestion }} send={send} resumeVersion={0} />);
    const input = dom.root.querySelector("input")!;
    act(() => {
      input.value = "holly";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      dom.root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(dom.vibrate.mock.calls).toEqual([[30]]);
  });

  test("shows the Pin question picture and typed text on both right and wrong reveals", () => {
    const send = mock((_message: ClientMsg) => {});
    show(
      <PhoneModeScreen
        view={{
          ...racerBaseView,
          phase: "reveal",
          question: pinQuestion,
          reveal: { choice: 0, correct: [1], wasCorrect: false },
        }}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".pin-result .pin-board")).not.toBeNull();
    expect(dom.root.querySelector(".has-pin.is-wrong")?.getAttribute("aria-label")).toBe("Spot One");
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");

    show(
      <PhoneModeScreen
        view={{
          ...racerBaseView,
          phase: "reveal",
          question: pinQuestion,
          reveal: { choice: 1, correct: [1], wasCorrect: true },
        }}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector(".pin-result .pin-board")).not.toBeNull();
    expect(dom.root.querySelector(".has-pin.is-wrong")).toBeNull();
    expect(dom.root.querySelector(".has-pin.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");

    const textQuestion: QuestionView = { ...question, type: "text", options: ["Two"] };
    show(
      <PhoneModeScreen
        view={{
          ...racerBaseView,
          phase: "reveal",
          question: textQuestion,
          myText: "three",
          reveal: { choice: null, correct: [0], wasCorrect: false },
        }}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector("p.muted")?.textContent).toBe("You typed: three");
    expect(dom.root.querySelector(".reveal-item")?.textContent).toContain("Two");

    show(
      <PhoneModeScreen
        view={{
          ...racerBaseView,
          phase: "reveal",
          question: textQuestion,
          myText: "two",
          reveal: { choice: null, correct: [0], wasCorrect: true },
        }}
        send={send}
        resumeVersion={0}
      />,
    );
    expect(dom.root.querySelector("p.muted")?.textContent).toBe("You typed: two");
    expect(dom.root.querySelector(".reveal-item")?.textContent).toContain("Two");
  });
});

const classicBaseView: ClassicView = {
  kind: "classic",
  title: "Christmas Quiz",
  phase: "open",
  me: { id: "noel", avatar: { avatar: "santaclaus", accessory: "none" }, nickname: "Noel", score: 3_000, rank: 1, streak: 0 },
  playerCount: 4,
  question,
  ...unanswered,
  result: null,
  podium: null,
};

const memoryBaseView: PlayerMemoryView = {
  kind: "memory",
  phase: "open",
  title: "Memory Quiz",
  me: { id: "holly", nickname: "Holly", avatar: { avatar: "elf", accessory: "none" }, pairs: 1, chips: 2 },
  question,
  ...unanswered,
  reveal: null,
  boardSize: 6,
  turn: null,
  phaseRemainingMs: 15_000,
  result: null,
};

interface PacedPhoneRevealParams {
  question: QuestionView;
  choice: number | null;
  myText: string | null;
  correct: number[];
  wasCorrect: boolean;
}

interface PacedPhoneModeCase {
  mode: "classic" | "memory" | "duel" | "racer";
  lockedHeading: string;
  openView: (q: QuestionView) => PhoneView;
  revealView: (params: PacedPhoneRevealParams) => PhoneView;
  expectedMessage: (qIndex: number, option: number, text?: string) => ClientMsg;
}

const pacedPhoneModes: readonly PacedPhoneModeCase[] = [
  {
    mode: "classic",
    lockedHeading: "Answer locked in",
    openView: (q) => ({ ...classicBaseView, phase: "open", question: q }),
    revealView: ({ question: q, choice, myText, correct, wasCorrect }) => ({
      ...classicBaseView,
      phase: "reveal",
      question: q,
      myChoice: choice,
      myText,
      result: { choice, correct, wasCorrect, points: wasCorrect ? 1_000 : 0 },
    }),
    expectedMessage: (qIndex, option, text) => ({ type: "answer", qIndex, option, text }),
  },
  {
    mode: "memory",
    lockedHeading: "Answer locked in",
    openView: (q) => ({ ...memoryBaseView, phase: "open", question: q }),
    revealView: ({ question: q, choice, myText, correct, wasCorrect }) => ({
      ...memoryBaseView,
      phase: "reveal",
      question: q,
      myChoice: choice,
      myText,
      reveal: { choice, correct, wasCorrect },
    }),
    expectedMessage: (qIndex, option, text) => ({ type: "memory.answer", index: qIndex, option, text }),
  },
  {
    mode: "duel",
    lockedHeading: "Locked in",
    openView: (q) => duelView({ phase: "open", question: q }),
    revealView: ({ question: q, choice, myText, correct, wasCorrect }) =>
      duelView({
        phase: "reveal",
        round: q.index,
        question: q,
        myChoice: choice,
        myText,
        reveal: { choice, correct, wasCorrect, answerDurationMs: 1_500 },
        myDuel: duelResult(wasCorrect ? "win" : "lose", wasCorrect ? 1 : 3, wasCorrect ? 2 : 0),
      }),
    expectedMessage: (qIndex, option, text) =>
      text === undefined ? { type: "duel.answer", index: qIndex, option } : { type: "duel.answer", index: qIndex, option, text },
  },
  {
    mode: "racer",
    lockedHeading: "Answer locked in",
    openView: (q) => ({ ...racerBaseView, phase: "open", question: q }),
    revealView: ({ question: q, choice, myText, correct, wasCorrect }) => ({
      ...racerBaseView,
      phase: "reveal",
      question: q,
      myChoice: choice,
      myText,
      reveal: { choice, correct, wasCorrect },
    }),
    expectedMessage: (qIndex, option, text) =>
      text === undefined ? { type: "racer.answer", index: qIndex, option } : { type: "racer.answer", index: qIndex, option, text },
  },
];

describe("Paced question across all paced game modes", () => {
  for (const entry of pacedPhoneModes) {
    test(`${entry.mode} shares long-question sizing, choice/text/Pin answering with vibration, local locking and answer reveal through PhoneModeScreen`, () => {
      const send = mock((_message: ClientMsg) => {});

      show(<PhoneModeScreen view={entry.openView({ ...question, text: "a".repeat(140) })} send={send} resumeVersion={0} />);
      expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(false);

      show(<PhoneModeScreen view={entry.openView({ ...question, text: "a".repeat(141) })} send={send} resumeVersion={0} />);
      expect(dom.root.querySelector(".q-head .q-text")?.classList.contains("long")).toBe(true);

      click(".answer:last-child");
      expect(send.mock.calls).toEqual([[entry.expectedMessage(2, 1)]]);
      expect(dom.vibrate.mock.calls).toEqual([[30]]);
      expect(dom.root.querySelector("h1")?.textContent).toBe(entry.lockedHeading);
      expect(dom.root.textContent).toContain("Two");

      send.mockClear();
      dom.vibrate.mockClear();
      const textQuestion: QuestionView = { ...question, index: 3, type: "text", options: ["Two"] };
      show(<PhoneModeScreen view={entry.openView(textQuestion)} send={send} resumeVersion={0} />);
      const input = dom.root.querySelector("input")!;
      act(() => {
        input.value = "  holly  ";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      });
      act(() => {
        dom.root.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      });
      expect(send.mock.calls).toEqual([[entry.expectedMessage(3, 0, "holly")]]);
      expect(dom.vibrate.mock.calls).toEqual([[30]]);
      expect(dom.root.querySelector("h1")?.textContent).toBe(entry.lockedHeading);
      expect(dom.root.querySelector(".locked-text")?.textContent).toBe("holly");

      send.mockClear();
      dom.vibrate.mockClear();
      const modePinQuestion: QuestionView = { ...pinQuestion, index: 4 };
      show(<PhoneModeScreen view={entry.openView(modePinQuestion)} send={send} resumeVersion={0} />);
      click('[aria-label="Spot Two"]');
      click(".pin-submit");
      expect(send.mock.calls).toEqual([[entry.expectedMessage(4, 1)]]);
      expect(dom.vibrate.mock.calls).toEqual([[30]]);
      expect(dom.root.querySelector("h1")?.textContent).toBe(entry.lockedHeading);

      show(<PhoneModeScreen view={entry.revealView({ question, choice: 0, myText: null, correct: [1], wasCorrect: false })} send={send} resumeVersion={0} />);
      expect(dom.root.querySelector(".reveal-list .reveal-item.is-correct")?.textContent).toContain("Two");

      show(
        <PhoneModeScreen
          view={entry.revealView({ question: textQuestion, choice: null, myText: "one", correct: [0], wasCorrect: false })}
          send={send}
          resumeVersion={0}
        />,
      );
      expect(dom.root.querySelector("p.muted")?.textContent).toBe("You typed: one");
      expect(dom.root.querySelector(".reveal-list .reveal-item.is-correct")?.textContent).toContain("Two");

      show(
        <PhoneModeScreen
          view={entry.revealView({ question: modePinQuestion, choice: 0, myText: null, correct: [1], wasCorrect: false })}
          send={send}
          resumeVersion={0}
        />,
      );
      expect(dom.root.querySelector(".pin-result .pin-board")).not.toBeNull();
      expect(dom.root.querySelector(".has-pin.is-wrong")?.getAttribute("aria-label")).toBe("Spot One");
      expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");
    });
  }
});

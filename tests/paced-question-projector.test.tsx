import { describe, expect, mock, spyOn, test } from "bun:test";
import type { ComponentChildren } from "preact";
import { render } from "preact";
import { act } from "preact/test-utils";
import { stageOf } from "../src/client/host/modes.tsx";
import { everyoneAnswered, NextButton, PacedQuestionBody, PacedQuestionIntro, PacedQuestionScreen, revealCue } from "../src/client/host/paced-question.tsx";
import * as sounds from "../src/client/shared/sounds.ts";
import type { QuestionView } from "../src/shared/mode-views.ts";
import type { HostMsg, HostView, JoinInfo } from "../src/shared/protocol.ts";
import { usePhoneDom } from "./phone-dom.ts";

const dom = usePhoneDom();
const question: QuestionView = {
  index: 2,
  total: 3,
  type: "multiple_choice",
  text: "How many?",
  options: ["One", "Two"],
  timeLimitSec: 15,
  remainingMs: 15_000,
};
const join: JoinInfo = { url: "http://localhost:4321", qrSvg: "", address: "localhost", addresses: [], port: 4321 };
const avatar = { avatar: "santaclaus", accessory: "none" } as const;
const sharedView = { answeredCount: 1, answerCounts: null, correct: null, pacing: "manual", players: [{ connected: true }, { connected: false }] } as const;

function show(screen: ComponentChildren) {
  act(() => render(screen, dom.root));
}

function key(key: string, target: EventTarget = dom.root) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

describe("Paced question on the projector", () => {
  test("shows the intro and opens the question when clicked", () => {
    const send = mock((_message: HostMsg) => {});
    show(<PacedQuestionIntro question={question} send={send} />);
    expect(dom.root.querySelector("h1")?.textContent).toBe("How many?");
    expect(dom.root.querySelector(".intro-num")?.textContent).toBe("Question 3");
    expect(dom.root.querySelector<HTMLElement>(".intro-fill")?.style.animationDuration).toBe("15000ms");
    act(() => dom.root.querySelector<HTMLElement>("main")!.click());
    expect(send.mock.calls).toEqual([[{ type: "host.skip" }]]);
  });

  test("shows the countdown and open options, then the distribution, verdict and advance control", () => {
    const send = mock((_message: HostMsg) => {});
    const view = { ...sharedView, players: [...sharedView.players] };
    show(<PacedQuestionScreen question={question} view={{ ...view, phase: "open" }} send={send} nextLabel="Leaderboard" />);
    expect(dom.root.querySelector(".countdown")?.textContent).toBe("15");
    dom.advance(10_005);
    expect(dom.root.querySelector(".countdown.urgent")?.textContent).toBe("5");
    expect(dom.root.querySelectorAll(".tile")).toHaveLength(2);
    expect(dom.root.querySelector(".tile.right")).toBeNull();
    act(() => dom.root.querySelector<HTMLButtonElement>("footer button")!.click());

    show(
      <PacedQuestionScreen
        question={question}
        view={{ ...view, phase: "reveal", pacing: "auto", correct: [1], answerCounts: [0, 1], answerAvatars: [[], [avatar]] }}
        send={send}
        nextLabel="Leaderboard"
      />,
    );
    expect(dom.root.querySelector(".side-label")?.textContent).toBe("Everyone answered!");
    expect(dom.root.querySelector(".answered-l")?.textContent).toBe("answer");
    expect(dom.root.querySelector(".tile.right")?.textContent).toContain("Two");
    expect([...dom.root.querySelectorAll(".bar-count")].map((node) => node.textContent)).toEqual(["0", "✓ 1"]);
    expect(dom.root.querySelectorAll(".pickers .picker")).toHaveLength(1);
    expect(dom.root.querySelector("footer button")?.textContent).toBe("Leaderboard (auto)");
    act(() => dom.root.querySelector<HTMLButtonElement>("footer button")!.click());
    expect(send.mock.calls).toEqual([[{ type: "host.skip" }], [{ type: "host.next" }]]);
  });

  test("ticks once per second through the final five seconds and raises the pitch for the final three", () => {
    const play = spyOn(sounds, "play").mockImplementation(() => {});
    const send = mock((_message: HostMsg) => {});
    const short = { ...question, remainingMs: 6_000, timeLimitSec: 6 };
    const showOpen = (answeredCount: number) =>
      show(<PacedQuestionScreen question={short} view={{ ...sharedView, players: [], phase: "open", answeredCount }} send={send} nextLabel="Next question" />);

    showOpen(0);
    expect(play).not.toHaveBeenCalled();
    dom.advance(1_005);
    expect(play.mock.calls).toEqual([["tick"]]);
    showOpen(1);
    expect(play).toHaveBeenCalledTimes(1);
    dom.advance(1_000);
    dom.advance(1_000);
    dom.advance(1_000);
    dom.advance(1_000);
    dom.advance(1_000);
    expect(play.mock.calls).toEqual([["tick"], ["tick"], ["tickHigh"], ["tickHigh"], ["tickHigh"]]);
    expect(dom.root.querySelector(".countdown")?.textContent).toBe("0");
  });

  test("shrinks crowded answer avatars and shows how many did not fit", () => {
    const send = mock((_message: HostMsg) => {});
    const counts = [4, 10, 26];
    show(
      <PacedQuestionScreen
        question={{ ...question, options: ["One", "Two", "Three"] }}
        view={{
          ...sharedView,
          players: [],
          phase: "reveal",
          correct: [0],
          answerCounts: counts,
          answerAvatars: counts.map((count) => Array.from({ length: count }, () => avatar)),
        }}
        send={send}
        nextLabel="Next question"
      />,
    );
    expect(dom.root.querySelectorAll(".pickers.lg .picker")).toHaveLength(4);
    expect(dom.root.querySelectorAll(".pickers.md .picker")).toHaveLength(10);
    expect(dom.root.querySelectorAll(".pickers.sm .picker")).toHaveLength(24);
    expect(dom.root.querySelector(".picker-more")?.textContent).toBe("+2");
    expect(dom.root.querySelectorAll(".pickers.dim")).toHaveLength(2);
  });

  test("shows the pin image and marks the correct spot, and keeps typed answers hidden until reveal", () => {
    const send = mock((_message: HostMsg) => {});
    const view = { ...sharedView, players: [{ connected: true }], answeredCount: 0 };
    const pin: QuestionView = {
      ...question,
      type: "pin",
      image: "locations.png",
      spots: [
        { x: 0.2, y: 0.4 },
        { x: 0.7, y: 0.2 },
      ],
    };
    show(<PacedQuestionScreen question={pin} view={{ ...view, phase: "open" }} send={send} nextLabel="Next question" />);
    expect(dom.root.querySelector(".pin-img")?.getAttribute("src")).toBe("/locations.png");
    expect(dom.root.querySelector(".pin-note")?.textContent).toContain("Drag the pin");
    show(<PacedQuestionScreen question={pin} view={{ ...view, phase: "reveal", correct: [0], answerCounts: [0, 0] }} send={send} nextLabel="Next question" />);
    expect(dom.root.querySelector(".side-label")?.textContent).toBe("Time's up");
    expect(dom.root.querySelector(".pin-note.right")?.textContent).toBe("✓ Spot One");
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot One");

    const text: QuestionView = { ...question, type: "text", options: [] };
    show(<PacedQuestionScreen question={text} view={{ ...view, phase: "open" }} send={send} nextLabel="Next question" />);
    expect(dom.root.querySelector(".typing-note")?.textContent).toBe("Type your answer on your phone");
    expect(dom.root.querySelector(".tiles")).toBeNull();
    show(
      <PacedQuestionScreen question={{ ...text, options: ["One"] }} view={{ ...view, phase: "reveal", correct: [0] }} send={send} nextLabel="Next question" />,
    );
    expect(dom.root.querySelector(".tile.right")?.textContent).toContain("One");
    expect(dom.root.querySelector(".bars")).toBeNull();
  });

  test("counts only connected players from the given list when choosing timeUp vs reveal", () => {
    const room = [{ connected: true }, { connected: true }, { connected: false }];
    expect(everyoneAnswered(2, room)).toBe(true);
    expect(everyoneAnswered(1, room)).toBe(false);
    expect(revealCue(true, 2, room)).toBe("reveal");
    expect(revealCue(true, 1, room)).toBe("timeUp");
    expect(revealCue(false, 0, room)).toBe("reveal");
    expect(revealCue(false, 1, room)).toBe("reveal");

    const duelists = [{ connected: true }, { connected: false }];
    expect(everyoneAnswered(1, duelists)).toBe(true);
    expect(revealCue(true, 1, duelists)).toBe("reveal");
    expect(revealCue(true, 0, duelists)).toBe("timeUp");
  });

  test("split-screen body sizes question text by visible length and renders image and surrounding slots", () => {
    for (const [text, expectedClass] of [
      ["a".repeat(79) + "$x$", null],
      ["a".repeat(81), "medium"],
      ["a".repeat(160), "medium"],
      ["a".repeat(161), "long"],
    ] as const) {
      show(
        <PacedQuestionBody question={{ ...question, text, image: "pic.png" }} phase="open" secs={10} afterQuestion={<div class="mode-band">Timer</div>}>
          <div class="mode-after">Next</div>
        </PacedQuestionBody>,
      );
      const box = dom.root.querySelector(".split-question")!;
      expect(box.classList.contains("medium")).toBe(expectedClass === "medium");
      expect(box.classList.contains("long")).toBe(expectedClass === "long");
      expect(box.querySelector("img")?.getAttribute("src")).toBe("/pic.png");
      expect(dom.root.querySelector(".mode-band")?.textContent).toBe("Timer");
      expect(dom.root.querySelector(".mode-after")?.textContent).toBe("Next");
    }
  });

  test("split-screen body plays the last-five-seconds tick schedule only during open and without repeating within a second", () => {
    const play = spyOn(sounds, "play").mockImplementation(() => {});

    for (const phase of ["intro", "confidence", "reveal"] as const) {
      for (const secs of [6, 5, 4, 3, 2, 1, 0]) {
        show(<PacedQuestionBody question={question} phase={phase} secs={secs} />);
      }
    }
    expect(play).not.toHaveBeenCalled();

    show(<PacedQuestionBody question={question} phase="open" secs={6} />);
    expect(play).not.toHaveBeenCalled();
    show(<PacedQuestionBody question={question} phase="open" secs={5} />);
    show(<PacedQuestionBody question={question} phase="open" secs={5} afterQuestion={<span>re-render</span>} />);
    show(<PacedQuestionBody question={question} phase="open" secs={4} />);
    show(<PacedQuestionBody question={question} phase="open" secs={3} />);
    show(<PacedQuestionBody question={question} phase="open" secs={2} />);
    show(<PacedQuestionBody question={question} phase="open" secs={1} />);
    show(<PacedQuestionBody question={question} phase="open" secs={0} />);
    expect(play.mock.calls).toEqual([["tick"], ["tick"], ["tickHigh"], ["tickHigh"], ["tickHigh"]]);

    play.mockClear();
    show(<PacedQuestionBody question={question} phase="reveal" secs={5} />);
    show(<PacedQuestionBody question={question} phase="open" secs={5} />);
    expect(play.mock.calls).toEqual([["tick"]]);
  });

  test("split-screen body ticks again when the next question opens on the same second the last tick played", () => {
    const play = spyOn(sounds, "play").mockImplementation(() => {});
    show(<PacedQuestionBody question={question} phase="open" secs={4} />);
    show(<PacedQuestionBody question={question} phase="reveal" secs={0} />);
    show(<PacedQuestionBody question={{ ...question, index: 3 }} phase="intro" secs={4} />);
    show(<PacedQuestionBody question={{ ...question, index: 3 }} phase="open" secs={4} />);
    expect(play.mock.calls).toEqual([["tick"], ["tick"]]);
  });

  test("next button marks automatic pacing with (auto) and manual pacing with an arrow", () => {
    const send = mock((_message: HostMsg) => {});
    show(<NextButton pacing="auto" send={send} label="Next question" />);
    expect(dom.root.querySelector("button.next")?.textContent).toBe("Next question (auto)");
    expect(dom.root.querySelector(".auto-note")?.textContent).toBe("(auto)");
    show(<NextButton pacing="manual" send={send} label="Next question" />);
    expect(dom.root.querySelector("button.next")?.textContent).toBe("Next question →");
    expect(dom.root.querySelector(".auto-note")).toBeNull();
    act(() => dom.root.querySelector<HTMLButtonElement>("button.next")!.click());
    expect(send.mock.calls).toEqual([[{ type: "host.next" }]]);
  });

  test("split-screen body sizes tiles, manages phase visibility, reveal counts, single-row layout, and text typing note", () => {
    for (const phase of ["intro", "confidence"] as const) {
      show(<PacedQuestionBody question={question} phase={phase} secs={5} />);
      expect(dom.root.querySelector(".tiles")).toBeNull();
      expect(dom.root.querySelector(".typing-note")).toBeNull();
    }

    for (const [option, expectedClass] of [
      ["a".repeat(29) + "$x$", null],
      ["a".repeat(31), "medium"],
      ["a".repeat(60), "medium"],
      ["a".repeat(61), "long"],
    ] as const) {
      show(<PacedQuestionBody question={{ ...question, options: ["Short", "Mid", option] }} phase="open" secs={10} />);
      const tiles = dom.root.querySelector<HTMLElement>(".split-tiles")!;
      expect(tiles.classList.contains("medium")).toBe(expectedClass === "medium");
      expect(tiles.classList.contains("long")).toBe(expectedClass === "long");
      expect(tiles.style.gridTemplateColumns).toBe("");
    }

    show(<PacedQuestionBody question={question} phase="open" secs={10} singleRowTiles />);
    const singleRow = dom.root.querySelector<HTMLElement>(".tiles.split-tiles.n2")!;
    expect(singleRow.style.gridTemplateColumns).toBe("repeat(2, minmax(0, 1fr))");
    expect(dom.root.querySelector(".tile.right")).toBeNull();
    expect(dom.root.querySelector(".tile-count")).toBeNull();

    show(<PacedQuestionBody question={question} phase="reveal" secs={0} correct={[1]} answerCounts={[3, 5]} showTileCounts />);
    expect(dom.root.querySelector(".tile.wrong .tile-count")?.textContent).toBe("3");
    expect(dom.root.querySelector(".tile.right .tick")?.textContent).toBe("✓");
    expect(dom.root.querySelector(".tile.right .tile-count")?.textContent).toBe("5");

    show(<PacedQuestionBody question={question} phase="reveal" secs={0} correct={[1]} answerCounts={[3, 5]} />);
    expect(dom.root.querySelector(".tile-count")).toBeNull();

    const textQuestion: QuestionView = { ...question, type: "text", options: [] };
    show(<PacedQuestionBody question={textQuestion} phase="open" secs={10} />);
    expect(dom.root.querySelector(".typing-note")?.textContent).toBe("Type your answer on your phone");
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<PacedQuestionBody question={{ ...textQuestion, options: ["One"] }} phase="reveal" secs={0} correct={[0]} answerCounts={[2]} showTileCounts />);
    expect(dom.root.querySelector(".typing-note")).toBeNull();
    expect(dom.root.querySelector(".tile.right")?.textContent).toContain("One");
    expect(dom.root.querySelector(".tile-count")).toBeNull();
  });

  test("split-screen body renders Pin question board, optional pick counts, and projector Pin note", () => {
    const pin: QuestionView = {
      ...question,
      type: "pin",
      image: "locations.png",
      spots: [
        { x: 0.2, y: 0.4 },
        { x: 0.7, y: 0.2 },
      ],
    };

    show(<PacedQuestionBody question={pin} phase="intro" secs={3} />);
    expect(dom.root.querySelector(".split-question.is-pin")).not.toBeNull();
    expect(dom.root.querySelector(".pin-img")?.getAttribute("src")).toBe("/locations.png");
    expect(dom.root.querySelector(".pin-note")).toBeNull();
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<PacedQuestionBody question={pin} phase="open" secs={10} showPinCounts />);
    expect(dom.root.querySelector(".pin-note")?.textContent).toContain("Drag the pin");
    expect(dom.root.querySelectorAll(".pin-count")).toHaveLength(0);
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<PacedQuestionBody question={pin} phase="reveal" secs={0} correct={[1]} answerCounts={[2, 4]} showPinCounts />);
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");
    expect([...dom.root.querySelectorAll(".pin-count")].map((n) => n.textContent)).toEqual(["2", "4"]);
    expect(dom.root.querySelector(".pin-note.right")?.textContent).toBe("✓ Spot Two");
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<PacedQuestionBody question={pin} phase="reveal" secs={0} correct={[0]} answerCounts={[2, 4]} />);
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot One");
    expect(dom.root.querySelectorAll(".pin-count")).toHaveLength(0);
    expect(dom.root.querySelector(".pin-note.right")?.textContent).toBe("✓ Spot One");
  });
});

function topbarItems() {
  return [...dom.root.querySelectorAll("header > *")].map((child) => child.getAttribute("aria-label") ?? (child.textContent?.trim() || child.className));
}

function topbarPills() {
  return [...dom.root.querySelectorAll("header .pill")].map((pill) => pill.textContent);
}

function headerButton(label: string) {
  return [...dom.root.querySelectorAll<HTMLButtonElement>("header button")].find(
    (button) => button.getAttribute("aria-label") === label || button.textContent === label,
  );
}

function expectScreenControls() {
  expect(headerButton("Show join QR code")).toBeDefined();
  expect(headerButton("Toggle fullscreen")).toBeDefined();
  expect(dom.root.querySelector('header [aria-label="Music volume"]')).not.toBeNull();
  expect(dom.root.querySelector('header button[aria-label$="sounds"]')).not.toBeNull();
}

type PacedView = Parameters<typeof stageOf>[0];

describe("Paced question through the projector mode entries", () => {
  const quiz = { id: "quiz", title: "Christmas Quiz", questionCount: 3 };
  const person = { id: "noel", nickname: "Noel", avatar, connected: true };
  const common = { join, quiz, question, pacing: "manual", answeredCount: 0, answerCounts: [0, 0], correct: [1] } as const;

  const classic: Extract<HostView, { kind: "classic" }> = {
    ...common,
    answerCounts: [0, 0],
    correct: [1],
    kind: "classic",
    phase: "reveal",
    players: [
      { ...person, score: 0 },
      { ...person, id: "two", connected: false, score: 0 },
    ],
    answerAvatars: null,
    leaderboard: [],
    errors: null,
  };

  const memory: Extract<HostView, { kind: "memory" }> = {
    ...common,
    answerCounts: [0, 0],
    correct: [1],
    kind: "memory",
    phase: "reveal",
    players: [
      { ...person, chips: 1, pairs: 0 },
      { ...person, id: "two", connected: false, chips: 0, pairs: 0 },
    ],
    podium: null,
    awards: null,
    errors: null,
    boardSize: 6,
    board: [],
    turn: null,
    feedback: null,
    phaseRemainingMs: 0,
    revealTurnsNext: false,
  };

  const driver = { ...person, answered: true, correct: 0, wrong: 0, turnsDriven: 0, mphGained: 0, failsAsDriver: 0 };
  const racer: Extract<HostView, { kind: "racer" }> = {
    ...common,
    kind: "racer",
    theme: "christmas",
    phase: "confidence",
    driver,
    lever: "mid",
    confidence: null,
    answeredCount: 1,
    playerCount: 3,
    players: [driver, { ...driver, id: "two", answered: false }, { ...driver, id: "three", connected: false, answered: false }],
    correct: null,
    answerCounts: null,
    car: { speedMph: 30, crashed: false, distanceMiles: 0, topSpeedMph: 30, crashes: 0 },
    lastTurn: null,
    ejected: null,
    phaseRemainingMs: 8_000,
    phaseDurationMs: 20_000,
    result: null,
    awards: null,
    errors: null,
  };

  const duelist = {
    ...person,
    arena: 1,
    rank: 1,
    points: 0,
    wins: 0,
    losses: 0,
    draws: 0,
    correct: 0,
    wrong: 0,
    reign: 0,
    startArena: 1,
  };
  const opponent = { ...duelist, id: "two", nickname: "Rudy", rank: 2 };
  const showdown: Extract<HostView, { kind: "duel" }> = {
    ...common,
    kind: "duel",
    theme: "classic",
    phase: "intro",
    round: 4,
    rounds: 15,
    players: [
      duelist,
      opponent,
      { ...duelist, id: "three", nickname: "Late", rank: 3, arena: 0 },
      { ...duelist, id: "four", nickname: "Away", rank: 4, arena: 0, connected: false },
    ],
    playerCount: 4,
    answeredCount: 1,
    correct: null,
    arenas: [
      {
        arena: 1,
        duelists: [
          { ...duelist, answered: true },
          { ...opponent, answered: false },
        ],
      },
    ],
    lastRound: null,
    phaseRemainingMs: 6_000,
    phaseDurationMs: 15_000,
    awards: null,
    errors: null,
  };

  test("Showdown keeps its themed header, round progress and connected-player answer count", () => {
    const Stage = stageOf(showdown);
    const send = mock((_message: HostMsg) => {});
    for (const [theme, modeLabel, arenaName, podiumHeading] of [
      ["classic", "🤠 Showdown", "High Noon", "🤠 The fastest guns in the West"],
      ["christmas", "❄️ North Pole Snowball Showdown", "North Pole Plaza", "❄️ The snowball champions of the North Pole"],
    ] as const) {
      for (const phase of ["intro", "open", "reveal"] as const) {
        show(<Stage view={{ ...showdown, theme, phase }} send={send} enteredFromLobby={false} />);
        expect(topbarItems()).toEqual([
          "Christmas Quiz",
          modeLabel,
          "Round 4 / 15",
          "spacer",
          ...(phase === "open" ? ["1 / 3 answered"] : []),
          "Auto-advance",
          "👥 3 / 4",
          "🎵",
          "Show join QR code",
          "Mute sounds",
          "Toggle fullscreen",
          "End game",
        ]);
        expect(dom.root.querySelector("header .dim")?.textContent).toBe(" / 4");
        expect(dom.root.querySelector("main h1")?.textContent).toBe("How many?");
        expect(dom.root.querySelector(".duel-sign")?.textContent).toBe(arenaName);
        expect(dom.root.querySelector(".stage.duel-stage")?.classList.contains("christmas")).toBe(theme === "christmas");
        if (phase === "open") expect(dom.root.querySelector(".duel-timer-secs")?.textContent).toBe("6");
      }

      show(<Stage view={{ ...showdown, theme, phase: "podium", question: null }} send={send} enteredFromLobby={false} />);
      expect(topbarItems()).toEqual(["Christmas Quiz", modeLabel, "spacer", "👥 3 / 4", "🎵", "Show join QR code", "Mute sounds", "Toggle fullscreen"]);
      expect(dom.root.querySelector("header .dim")?.textContent).toBe(" / 4");
      expect(dom.root.querySelector("h1")?.textContent).toBe(podiumHeading);
    }

    const players = showdown.players.map((player) => ({ ...player, connected: true }));
    show(<Stage view={{ ...showdown, players, phase: "open" }} send={send} enteredFromLobby={false} />);
    expect(topbarPills()).toEqual(["🤠 Showdown", "Round 4 / 15", "1 / 4 answered", "👥 4"]);
    expect(dom.root.querySelector("header .dim")).toBeNull();
    show(<Stage view={{ ...showdown, players, phase: "podium", question: null }} send={send} enteredFromLobby={false} />);
    expect(topbarPills()).toEqual(["🤠 Showdown", "👥 4"]);
    expect(dom.root.querySelector("header .dim")).toBeNull();
  });

  test("Showdown reveals the correct answer and settles the arena before the host advances", () => {
    const Stage = stageOf(showdown);
    const send = mock((_message: HostMsg) => {});
    show(
      <Stage
        view={{
          ...showdown,
          phase: "reveal",
          correct: [1],
          lastRound: {
            round: 4,
            arenas: [
              {
                arena: 1,
                draw: false,
                duelists: [
                  { ...duelist, correct: true, answerDurationMs: 1_200, outcome: "win", points: 1, nextArena: 1 },
                  { ...opponent, correct: false, answerDurationMs: 2_300, outcome: "lose", points: 0, nextArena: 1 },
                ],
              },
            ],
          },
        }}
        send={send}
        enteredFromLobby={false}
      />,
    );
    expect(dom.root.querySelector(".tile.right .tile-text")?.textContent).toBe("Two");
    expect(dom.root.querySelector(".duel-name-result.right")?.textContent).toBe("✓ 1.2 s");
    expect(dom.root.querySelector(".duel-name-points")).toBeNull();
    dom.advance(1_999);
    expect(dom.root.querySelector(".duel-name-points")).toBeNull();
    dom.advance(1);
    expect(dom.root.querySelector(".duel-name-points")?.textContent).toBe("+1");
    const next = dom.root.querySelector<HTMLButtonElement>("button.next")!;
    expect(next.textContent).toBe("Next →");
    act(() => next.click());
    expect(send.mock.calls).toEqual([[{ type: "host.next" }]]);
  });

  test("Showdown consumes advance at the Podium and skips only during intro and open", () => {
    const Stage = stageOf(showdown);
    const send = mock((_message: HostMsg) => {});
    for (const [phase, commands] of [
      ["intro", [[{ type: "host.next" }], [{ type: "host.next" }], [{ type: "host.skip" }]]],
      ["open", [[{ type: "host.next" }], [{ type: "host.next" }], [{ type: "host.skip" }]]],
      ["reveal", [[{ type: "host.next" }], [{ type: "host.next" }]]],
      ["podium", []],
    ] satisfies [typeof showdown.phase, [HostMsg][]][]) {
      show(<Stage view={{ ...showdown, phase }} send={send} enteredFromLobby={false} />);
      const volume = dom.root.querySelector<HTMLInputElement>('[aria-label="Music volume"]')!;
      volume.focus();
      expect(key(" ", volume)).toBe(false);
      expect(key("ArrowRight", volume)).toBe(false);
      expect(key("s", volume)).toBe(false);
      expect(send).not.toHaveBeenCalled();

      const fullscreen = headerButton("Toggle fullscreen")!;
      fullscreen.focus();
      expect(key(" ", fullscreen)).toBe(true);
      fullscreen.blur();
      expect(key("ArrowRight")).toBe(true);
      expect(key(phase === "open" ? "S" : "s")).toBe(false);
      expect(send.mock.calls).toEqual(commands);
      send.mockClear();
    }

    show(null);
    expect(key(" ")).toBe(false);
    expect(key("ArrowRight")).toBe(false);
    expect(key("s")).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  test("Racer keeps its themed label, progress, open-question countdown and player count in the header", () => {
    const Stage = stageOf(racer);
    const send = mock((_message: HostMsg) => {});
    for (const phase of ["intro", "confidence", "reveal"] as const) {
      show(<Stage view={{ ...racer, phase }} send={send} enteredFromLobby={false} />);
      expect(topbarPills()).toEqual(["🎄 Neon Noel Racer", "Question 3 / 3", "👥 2 / 3"]);
      expect(dom.root.querySelector("header .countdown")).toBeNull();
      expectScreenControls();
    }

    show(<Stage view={{ ...racer, phase: "open", phaseRemainingMs: 6_000, phaseDurationMs: 15_000 }} send={send} enteredFromLobby={false} />);
    expect(topbarItems()).toEqual([
      "Christmas Quiz",
      "🎄 Neon Noel Racer",
      "Question 3 / 3",
      "spacer",
      "1 / 2 answered",
      "6",
      "Auto-advance",
      "👥 2 / 3",
      "🎵",
      "Show join QR code",
      "Mute sounds",
      "Toggle fullscreen",
      "End game",
    ]);
    const countdown = dom.root.querySelector<HTMLElement>("header .racer-countdown")!;
    expect(countdown.style.getPropertyValue("--p")).toBe("0.4");
    dom.advance(1_005);
    expect(countdown.textContent).toBe("5");
    expect(countdown.classList.contains("urgent")).toBe(true);

    show(<Stage view={{ ...racer, phase: "podium" }} send={send} enteredFromLobby={false} />);
    expect(topbarItems()).toEqual([
      "Christmas Quiz",
      "🎄 Neon Noel Racer",
      "spacer",
      "👥 2 / 3",
      "🎵",
      "Show join QR code",
      "Mute sounds",
      "Toggle fullscreen",
    ]);
    expect(dom.root.querySelector("header .countdown")).toBeNull();
    expect(dom.root.querySelector("header .pacing-toggle")).toBeNull();
    expect(headerButton("End game")).toBeUndefined();
    expectScreenControls();
  });

  test.each([
    ["Classic", classic, "Auto-advance after the reveal and leaderboard"],
    ["Memory Game", memory, "Auto-advance after the answer reveal"],
    ["Racer", racer, "Auto-advance after the reveal"],
    ["Showdown", showdown, "Auto-advance after the reveal"],
  ] as const)("%s dispatches pacing changes and confirmed End game and keeps fullscreen and Join information", (_name, view, pacingTitle) => {
    const Stage = stageOf(view);
    const send = mock((_message: HostMsg) => {});
    const confirmEnd = spyOn(globalThis, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const fullscreen = spyOn(document.documentElement, "requestFullscreen").mockResolvedValue();

    show(<Stage view={view} send={send} enteredFromLobby={false} />);
    const label = dom.root.querySelector<HTMLElement>("header .pacing-toggle")!;
    const pacing = label.querySelector<HTMLInputElement>("input")!;
    expect(label.title).toBe(pacingTitle);
    expect(pacing.checked).toBe(false);
    act(() => pacing.click());
    expect(send.mock.calls).toEqual([[{ type: "host.setPacing", pacing: "auto" }]]);

    show(<Stage view={{ ...view, pacing: "auto" }} send={send} enteredFromLobby={false} />);
    expect(pacing.checked).toBe(true);
    act(() => pacing.click());
    act(() => headerButton("End game")!.click());
    expect(send.mock.calls).toEqual([[{ type: "host.setPacing", pacing: "auto" }], [{ type: "host.setPacing", pacing: "manual" }]]);
    act(() => headerButton("End game")!.click());
    expect(confirmEnd.mock.calls).toEqual([["End the game now and show the final results?"], ["End the game now and show the final results?"]]);

    act(() => headerButton("Toggle fullscreen")!.click());
    key("f", pacing);
    key("F");
    expect(fullscreen).toHaveBeenCalledTimes(2);
    act(() => headerButton("Show join QR code")!.click());
    expect(dom.root.querySelector(".join-url")?.textContent).toBe("localhost:4321");
    key("Escape");
    expect(dom.root.querySelector(".join-qr-overlay")).toBeNull();
    key("Q");
    expect(dom.root.querySelector(".join-qr-overlay")).not.toBeNull();
    key("q");
    expect(dom.root.querySelector(".join-qr-overlay")).toBeNull();
    show(<Stage view={{ ...view, phase: "podium" }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector("header .pacing-toggle")).toBeNull();
    expect(headerButton("End game")).toBeUndefined();
    act(() => headerButton("Toggle fullscreen")!.click());
    expect(fullscreen).toHaveBeenCalledTimes(3);
    act(() => headerButton("Show join QR code")!.click());
    expect(dom.root.querySelector(".join-url")?.textContent).toBe("localhost:4321");
    key("Escape");
    expect(dom.root.querySelector(".join-qr-overlay")).toBeNull();

    show(null);
    key("f");
    expect(fullscreen).toHaveBeenCalledTimes(3);
    expect(send.mock.calls).toEqual([[{ type: "host.setPacing", pacing: "auto" }], [{ type: "host.setPacing", pacing: "manual" }], [{ type: "host.end" }]]);
  });

  test("Racer advances only during play and skips only intro, Confidence and open", () => {
    const Stage = stageOf(racer);
    const send = mock((_message: HostMsg) => {});
    for (const phase of ["intro", "confidence", "open", "reveal", "podium"] as const) {
      show(<Stage view={{ ...racer, phase }} send={send} enteredFromLobby={false} />);
      const volume = dom.root.querySelector<HTMLInputElement>('[aria-label="Music volume"]')!;
      expect(key(" ", volume)).toBe(false);
      expect(key("s", volume)).toBe(false);
      expect(key(" ", headerButton("Toggle fullscreen")!)).toBe(true);
      expect(key("ArrowRight")).toBe(true);
      expect(key("S")).toBe(false);
    }
    expect(send.mock.calls).toEqual([
      [{ type: "host.next" }],
      [{ type: "host.next" }],
      [{ type: "host.skip" }],
      [{ type: "host.next" }],
      [{ type: "host.next" }],
      [{ type: "host.skip" }],
      [{ type: "host.next" }],
      [{ type: "host.next" }],
      [{ type: "host.skip" }],
      [{ type: "host.next" }],
      [{ type: "host.next" }],
    ]);

    send.mockClear();
    show(null);
    expect(key(" ")).toBe(false);
    expect(key("ArrowRight")).toBe(false);
    key("s");
    expect(send).not.toHaveBeenCalled();
  });

  test.each([
    ["Classic", classic],
    ["Memory Game", memory],
  ] as const)("%s skips on S during intro and open", (_name, view) => {
    const Stage = stageOf(view);
    const send = mock((_message: HostMsg) => {});
    for (const [phase, shortcut] of [
      ["intro", "s"],
      ["open", "S"],
    ] as const) {
      show(<Stage view={{ ...view, phase, answerCounts: null, correct: null }} send={send} enteredFromLobby={false} />);
      const volume = dom.root.querySelector<HTMLInputElement>('[aria-label="Music volume"]')!;
      volume.focus();
      expect(key(shortcut, volume)).toBe(false);
      expect(send).not.toHaveBeenCalled();
      volume.blur();
      expect(key(shortcut)).toBe(false);
      expect(send.mock.calls).toEqual([[{ type: "host.skip" }]]);
      send.mockClear();
    }
  });

  test("Classic keeps the final-results route and existing keyboard guard", () => {
    const send = mock((_message: HostMsg) => {});
    const view = classic;
    const Stage = stageOf(view);
    show(<Stage view={view} send={send} enteredFromLobby={false} />);
    expect(topbarPills()).toEqual(["Question 3 / 3", "👥 1 / 2"]);
    expect(dom.root.querySelector<HTMLElement>("header .pacing-toggle")?.title).toBe("Auto-advance after the reveal and leaderboard");
    expect(headerButton("End game")).toBeDefined();
    expectScreenControls();
    const next = dom.root.querySelector<HTMLButtonElement>("button.next")!;
    expect(next.textContent).toBe("Final results →");
    act(() => next.click());
    expect(key("ArrowRight", next)).toBe(true);
    expect(key("S")).toBe(false);
    show(<Stage view={{ ...view, phase: "leaderboard" }} send={send} enteredFromLobby={false} />);
    expect(key("S")).toBe(false);
    show(<Stage view={{ ...view, phase: "podium" }} send={send} enteredFromLobby={false} />);
    expect(topbarPills()).toEqual(["👥 1 / 2"]);
    expect(dom.root.querySelector("header .pacing-toggle")).toBeNull();
    expect(headerButton("End game")).toBeUndefined();
    expectScreenControls();
    expect(key(" ")).toBe(true);
    expect(key("ArrowRight")).toBe(true);
    expect(key("S")).toBe(false);
    expect(send.mock.calls).toEqual([[{ type: "host.next" }], [{ type: "host.next" }]]);
  });

  test("Memory Game reads the next step from the projector view and protects focused controls", () => {
    const send = mock((_message: HostMsg) => {});
    const view = memory;
    const Stage = stageOf(view);
    show(<Stage view={view} send={send} enteredFromLobby={false} />);
    expect(topbarPills()).toEqual(["Question 3 / 3 this phase", "👥 1 / 2"]);
    expect(dom.root.querySelector<HTMLElement>("header .pacing-toggle")?.title).toBe("Auto-advance after the answer reveal");
    expect(headerButton("End game")).toBeDefined();
    expectScreenControls();
    expect(dom.root.querySelector("button.next")?.textContent).toBe("Next question →");
    show(<Stage view={{ ...view, revealTurnsNext: true }} send={send} enteredFromLobby={false} />);
    const next = dom.root.querySelector<HTMLButtonElement>("button.next")!;
    expect(next.textContent).toBe("Reveal turns →");
    act(() => next.click());
    expect(key(" ", next)).toBe(false);
    expect(key("ArrowRight", next)).toBe(false);
    expect(key("ArrowRight")).toBe(true);
    expect(key("S")).toBe(false);
    show(<Stage view={{ ...view, phase: "turn", question: null, revealTurnsNext: false }} send={send} enteredFromLobby={false} />);
    expect(key(" ")).toBe(false);
    expect(key("ArrowRight")).toBe(false);
    expect(key("S")).toBe(false);
    expect(topbarPills()).toEqual(["👥 1 / 2"]);
    expect(dom.root.querySelector("header .pacing-toggle")).not.toBeNull();
    expect(headerButton("End game")).toBeDefined();
    expectScreenControls();

    show(<Stage view={{ ...view, phase: "podium", question: null }} send={send} enteredFromLobby={false} />);
    expect(topbarPills()).toEqual(["👥 1 / 2"]);
    expect(dom.root.querySelector("header .pacing-toggle")).toBeNull();
    expect(headerButton("End game")).toBeUndefined();
    expectScreenControls();
    expect(key(" ")).toBe(true);
    expect(key("ArrowRight")).toBe(true);
    expect(key("S")).toBe(false);
    expect(send.mock.calls).toEqual([[{ type: "host.next" }], [{ type: "host.next" }]]);
  });

  const pinQuestion: QuestionView = {
    ...question,
    type: "pin",
    image: "locations.png",
    spots: [
      { x: 0.2, y: 0.4 },
      { x: 0.7, y: 0.2 },
    ],
  };

  function expectTickSchedule(advanceToTicks: () => void) {
    const play = spyOn(sounds, "play").mockImplementation(() => {});
    advanceToTicks();
    expect(play).not.toHaveBeenCalled();
    dom.advance(1_005);
    expect(play.mock.calls).toEqual([["tick"]]);
    for (let i = 0; i < 5; i++) dom.advance(1_000);
    expect(play.mock.calls).toEqual([["tick"], ["tick"], ["tickHigh"], ["tickHigh"], ["tickHigh"]]);
    return play;
  }

  test("Classic ticks only in the last five seconds of open and counts connected players for the reveal sound and verdict", () => {
    const Stage = stageOf(classic);
    const send = mock((_message: HostMsg) => {});
    const timed = { ...question, remainingMs: 6_000, timeLimitSec: 6 };

    const playIntro = spyOn(sounds, "play").mockImplementation(() => {});
    show(<Stage view={{ ...classic, phase: "intro", question: timed }} send={send} enteredFromLobby={false} />);
    dom.advance(6_005);
    expect(playIntro).not.toHaveBeenCalled();
    playIntro.mockRestore();

    show(null);
    const play = expectTickSchedule(() => {
      show(<Stage view={{ ...classic, phase: "open", question: timed, correct: null, answerCounts: null }} send={send} enteredFromLobby={false} />);
    });

    play.mockClear();
    show(<Stage view={{ ...classic, phase: "reveal", question: timed, answeredCount: 1 }} send={send} enteredFromLobby={false} />);
    expect(play.mock.calls).toEqual([["reveal"]]);
    expect(dom.root.querySelector(".side-label")?.textContent).toBe("Everyone answered!");
    dom.advance(6_000);
    expect(play.mock.calls).toEqual([["reveal"]]);

    const twoConnected = [
      { ...person, id: "one", connected: true, score: 0 },
      { ...person, id: "two", connected: true, score: 0 },
      { ...person, id: "three", connected: false, score: 0 },
    ];
    for (const [fromPhase, answeredCount, expectedSound, expectedLabel] of [
      ["open", 1, "timeUp", "Time's up"],
      ["open", 2, "reveal", "Everyone answered!"],
      ["intro", 0, "reveal", "Time's up"],
    ] as const) {
      show(null);
      play.mockClear();
      show(
        <Stage
          view={{ ...classic, phase: fromPhase, players: twoConnected, answeredCount, correct: null, answerCounts: null }}
          send={send}
          enteredFromLobby={false}
        />,
      );
      play.mockClear();
      show(<Stage view={{ ...classic, phase: "reveal", players: twoConnected, answeredCount }} send={send} enteredFromLobby={false} />);
      expect(play.mock.calls).toEqual([[expectedSound]]);
      expect(dom.root.querySelector(".side-label")?.textContent).toBe(expectedLabel);
    }
  });

  test("Classic shows answer bars with picker avatars, Pin question pick counts, and omits tiles on open text questions", () => {
    const Stage = stageOf(classic);
    const send = mock((_message: HostMsg) => {});

    show(
      <Stage
        view={{
          ...classic,
          phase: "reveal",
          correct: [1],
          answerCounts: [1, 2],
          answerAvatars: [[avatar], [avatar, avatar]],
        }}
        send={send}
        enteredFromLobby={false}
      />,
    );
    expect(dom.root.querySelectorAll(".bars .bar-col")).toHaveLength(2);
    expect([...dom.root.querySelectorAll(".bar-count")].map((n) => n.textContent)).toEqual(["1", "✓ 2"]);
    expect(dom.root.querySelector(".bar.opt-0.dim")).not.toBeNull();
    expect(dom.root.querySelector(".bar.opt-1:not(.dim)")).not.toBeNull();
    expect(dom.root.querySelectorAll(".bar-col:first-child .pickers.dim .picker")).toHaveLength(1);
    expect(dom.root.querySelectorAll(".bar-col:last-child .pickers:not(.dim) .picker")).toHaveLength(2);

    show(<Stage view={{ ...classic, phase: "open", question: pinQuestion, correct: null, answerCounts: null }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".question.is-pin")).not.toBeNull();
    expect(dom.root.querySelector(".pin-img")?.getAttribute("src")).toBe("/locations.png");
    expect(dom.root.querySelector(".pin-note")?.textContent).toContain("Drag the pin");
    expect(dom.root.querySelectorAll(".pin-count")).toHaveLength(0);

    show(<Stage view={{ ...classic, phase: "reveal", question: pinQuestion, correct: [0], answerCounts: [3, 1] }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot One");
    expect([...dom.root.querySelectorAll(".pin-count")].map((n) => n.textContent)).toEqual(["3", "1"]);
    expect(dom.root.querySelector(".pin-note.right")?.textContent).toBe("✓ Spot One");

    const textQuestion: QuestionView = { ...question, type: "text", options: [] };
    show(<Stage view={{ ...classic, phase: "open", question: textQuestion, correct: null, answerCounts: null }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".typing-note")?.textContent).toBe("Type your answer on your phone");
    expect(dom.root.querySelector(".tiles")).toBeNull();
    show(
      <Stage
        view={{ ...classic, phase: "reveal", question: { ...textQuestion, options: ["One"] }, correct: [0], answerCounts: [1] }}
        send={send}
        enteredFromLobby={false}
      />,
    );
    expect(dom.root.querySelector(".bars")).toBeNull();
    expect(dom.root.querySelector(".tile.right")?.textContent).toContain("One");
  });

  test("Memory Game keeps the full-screen question with open ticks, silent reveal, and omits tiles on open text questions", () => {
    const Stage = stageOf(memory);
    const send = mock((_message: HostMsg) => {});
    const timed = { ...question, remainingMs: 6_000, timeLimitSec: 6 };

    const playIntro = spyOn(sounds, "play").mockImplementation(() => {});
    show(<Stage view={{ ...memory, phase: "intro", question: timed }} send={send} enteredFromLobby={false} />);
    dom.advance(6_005);
    expect(playIntro).not.toHaveBeenCalled();
    playIntro.mockRestore();

    show(null);
    const play = expectTickSchedule(() => {
      show(
        <Stage
          view={{ ...memory, phase: "open", question: timed, answeredCount: 0, correct: null, answerCounts: null }}
          send={send}
          enteredFromLobby={false}
        />,
      );
      expect(dom.root.querySelector("main.question.is-open")).not.toBeNull();
    });

    play.mockClear();
    show(<Stage view={{ ...memory, phase: "reveal", question: timed, answeredCount: 0 }} send={send} enteredFromLobby={false} />);
    dom.advance(6_000);
    expect(play).not.toHaveBeenCalled();
    expect(dom.root.querySelector("main.question.is-reveal")).not.toBeNull();
    expect(dom.root.querySelector("button.next")?.textContent).toBe("Next question →");

    show(<Stage view={{ ...memory, phase: "reveal", revealTurnsNext: true }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector("button.next")?.textContent).toBe("Reveal turns →");

    const textQuestion: QuestionView = { ...question, type: "text", options: [] };
    show(<Stage view={{ ...memory, phase: "open", question: textQuestion, correct: null, answerCounts: null }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".typing-note")?.textContent).toBe("Type your answer on your phone");
    expect(dom.root.querySelector(".tiles")).toBeNull();
  });

  test("Racer drives open ticks from the phase countdown and keeps intro, Confidence and reveal quiet", () => {
    const Stage = stageOf(racer);
    const send = mock((_message: HostMsg) => {});
    const mismatchedQuestion = { ...question, remainingMs: 20_000, timeLimitSec: 20 };

    for (const quietPhase of ["intro", "confidence"] as const) {
      show(null);
      const playQuiet = spyOn(sounds, "play").mockImplementation(() => {});
      show(<Stage view={{ ...racer, phase: quietPhase, question: mismatchedQuestion, phaseRemainingMs: 6_000 }} send={send} enteredFromLobby={false} />);
      dom.advance(6_005);
      expect(playQuiet).not.toHaveBeenCalled();
      playQuiet.mockRestore();
    }

    show(null);
    const play = expectTickSchedule(() => {
      show(<Stage view={{ ...racer, phase: "open", question: mismatchedQuestion, phaseRemainingMs: 6_000 }} send={send} enteredFromLobby={false} />);
    });

    play.mockClear();
    show(
      <Stage
        view={{ ...racer, phase: "reveal", question: mismatchedQuestion, phaseRemainingMs: 6_000, correct: [1], answerCounts: [0, 1] }}
        send={send}
        enteredFromLobby={false}
      />,
    );
    expect(play.mock.calls).toEqual([["timeUp"]]);
    dom.advance(6_000);
    expect(play.mock.calls).toEqual([["timeUp"]]);
  });

  test("Racer prioritizes turn reveal sounds over the connected-only reveal cue fallback", () => {
    const Stage = stageOf(racer);
    const send = mock((_message: HostMsg) => {});
    const baseTurn: NonNullable<typeof racer.lastTurn> = {
      index: question.index,
      driver,
      confidence: "mid",
      correct: 1,
      total: 2,
      gainMph: 0,
      fails: 0,
      speedBefore: 30,
      speedAfter: 30,
      crashed: false,
      repaired: false,
      distanceAdded: 5,
    };

    const cases: readonly {
      from: "open" | "confidence";
      answeredCount: number;
      lastTurn: typeof racer.lastTurn;
      expected: sounds.Sfx;
    }[] = [
      { from: "open", answeredCount: 1, lastTurn: { ...baseTurn, gainMph: 20, crashed: true, fails: 1, repaired: true }, expected: "gearUp" },
      { from: "open", answeredCount: 1, lastTurn: { ...baseTurn, crashed: true, fails: 2, repaired: true }, expected: "crash" },
      { from: "open", answeredCount: 1, lastTurn: { ...baseTurn, fails: 1, repaired: true }, expected: "skid" },
      { from: "open", answeredCount: 1, lastTurn: { ...baseTurn, repaired: true }, expected: "repair" },
      { from: "open", answeredCount: 1, lastTurn: null, expected: "timeUp" },
      { from: "open", answeredCount: 2, lastTurn: null, expected: "reveal" },
      { from: "confidence", answeredCount: 1, lastTurn: null, expected: "reveal" },
    ];

    for (const c of cases) {
      show(null);
      const play = spyOn(sounds, "play").mockImplementation(() => {});
      show(<Stage view={{ ...racer, phase: c.from, answeredCount: c.answeredCount, phaseRemainingMs: 10_000 }} send={send} enteredFromLobby={false} />);
      play.mockClear();
      show(
        <Stage
          view={{
            ...racer,
            phase: "reveal",
            answeredCount: c.answeredCount,
            lastTurn: c.lastTurn,
            correct: [1],
            answerCounts: [1, 1],
            phaseRemainingMs: 10_000,
          }}
          send={send}
          enteredFromLobby={false}
        />,
      );
      expect(play.mock.calls).toEqual([[c.expected]]);
      play.mockRestore();
    }
  });

  test("Racer sizes question text and tiles, hides tiles in intro and Confidence, shows Pin counts, result banner, manual Next, and no tiles container on open text questions", () => {
    const Stage = stageOf(racer);
    const send = mock((_message: HostMsg) => {});

    for (const [text, expectedClass] of [
      ["a".repeat(79) + "$x$", null],
      ["a".repeat(81), "medium"],
      ["a".repeat(160), "medium"],
      ["a".repeat(161), "long"],
    ] as const) {
      show(<Stage view={{ ...racer, phase: "open", question: { ...question, text } }} send={send} enteredFromLobby={false} />);
      const box = dom.root.querySelector(".split-question")!;
      expect(box.classList.contains("medium")).toBe(expectedClass === "medium");
      expect(box.classList.contains("long")).toBe(expectedClass === "long");
    }

    for (const [option, expectedClass] of [
      ["a".repeat(29) + "$x$", null],
      ["a".repeat(31), "medium"],
      ["a".repeat(60), "medium"],
      ["a".repeat(61), "long"],
    ] as const) {
      show(<Stage view={{ ...racer, phase: "open", question: { ...question, options: ["Short", option] } }} send={send} enteredFromLobby={false} />);
      const tiles = dom.root.querySelector(".racer-tiles")!;
      expect(tiles.classList.contains("medium")).toBe(expectedClass === "medium");
      expect(tiles.classList.contains("long")).toBe(expectedClass === "long");
    }

    show(<Stage view={{ ...racer, phase: "intro" }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".racer-intro")).not.toBeNull();
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<Stage view={{ ...racer, phase: "confidence" }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".racer-confidence")).not.toBeNull();
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<Stage view={{ ...racer, phase: "open" }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelectorAll(".racer-tiles .tile")).toHaveLength(2);
    expect(dom.root.querySelector(".tile.right")).toBeNull();
    expect(dom.root.querySelector(".tile-count")).toBeNull();

    const turn: NonNullable<typeof racer.lastTurn> = {
      index: question.index,
      driver,
      confidence: "mid",
      correct: 2,
      total: 3,
      gainMph: 20,
      fails: 0,
      speedBefore: 30,
      speedAfter: 50,
      crashed: false,
      repaired: false,
      distanceAdded: 8.3,
    };
    show(<Stage view={{ ...racer, phase: "reveal", correct: [1], answerCounts: [1, 2], lastTurn: turn }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".tile.wrong .tile-count")?.textContent).toBe("1");
    expect(dom.root.querySelector(".tile.right .tick")?.textContent).toBe("✓");
    expect(dom.root.querySelector(".tile.right .tile-count")?.textContent).toBe("2");
    expect(dom.root.querySelector(".racer-banner-score")?.textContent).toBe("2 of 3 correct (67%)");
    expect(dom.root.querySelector(".racer-banner-outcome")?.textContent).toBe("Confident: +20 mph");
    const next = dom.root.querySelector<HTMLButtonElement>(".racer-result button.next")!;
    expect(next.textContent).toBe("Next →");
    act(() => next.click());
    expect(send.mock.calls).toEqual([[{ type: "host.next" }]]);

    show(
      <Stage view={{ ...racer, phase: "reveal", pacing: "auto", correct: [1], answerCounts: [1, 2], lastTurn: turn }} send={send} enteredFromLobby={false} />,
    );
    expect(dom.root.querySelector(".racer-result button.next")).toBeNull();

    show(<Stage view={{ ...racer, phase: "open", question: pinQuestion }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".split-question.is-pin")).not.toBeNull();
    expect(dom.root.querySelector(".pin-img")?.getAttribute("src")).toBe("/locations.png");
    expect(dom.root.querySelector(".pin-note")?.textContent).toContain("Drag the pin");
    expect(dom.root.querySelectorAll(".pin-count")).toHaveLength(0);
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<Stage view={{ ...racer, phase: "reveal", question: pinQuestion, correct: [0], answerCounts: [2, 1] }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot One");
    expect([...dom.root.querySelectorAll(".pin-count")].map((n) => n.textContent)).toEqual(["2", "1"]);
    expect(dom.root.querySelector(".pin-note.right")?.textContent).toBe("✓ Spot One");

    const textQuestion: QuestionView = { ...question, type: "text", options: [] };
    show(<Stage view={{ ...racer, phase: "open", question: textQuestion }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".typing-note")?.textContent).toBe("Type your answer on your phone");
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(
      <Stage
        view={{ ...racer, phase: "reveal", question: { ...textQuestion, options: ["One"] }, correct: [0], answerCounts: [2] }}
        send={send}
        enteredFromLobby={false}
      />,
    );
    expect(dom.root.querySelector(".tile.right")?.textContent).toContain("One");
    expect(dom.root.querySelectorAll(".tile-count")).toHaveLength(0);
  });

  test("Showdown drives open ticks from the phase countdown, keeps intro and reveal quiet, and counts only arena duelists for the reveal sound", () => {
    const Stage = stageOf(showdown);
    const send = mock((_message: HostMsg) => {});
    const mismatchedQuestion = { ...question, remainingMs: 20_000, timeLimitSec: 20 };

    const playIntro = spyOn(sounds, "play").mockImplementation(() => {});
    show(<Stage view={{ ...showdown, phase: "intro", question: mismatchedQuestion, phaseRemainingMs: 6_000 }} send={send} enteredFromLobby={false} />);
    dom.advance(6_005);
    expect(playIntro).not.toHaveBeenCalled();
    playIntro.mockRestore();

    show(null);
    const play = expectTickSchedule(() => {
      show(<Stage view={{ ...showdown, phase: "open", question: mismatchedQuestion, phaseRemainingMs: 6_000 }} send={send} enteredFromLobby={false} />);
    });

    play.mockClear();
    show(
      <Stage
        view={{ ...showdown, phase: "reveal", question: mismatchedQuestion, phaseRemainingMs: 6_000, answeredCount: 2, correct: [1] }}
        send={send}
        enteredFromLobby={false}
      />,
    );
    expect(play.mock.calls).toEqual([["reveal"]]);
    dom.advance(6_000);
    expect(play.mock.calls).toEqual([["reveal"]]);

    const oneDisconnectedArena = [
      {
        arena: 1,
        duelists: [
          { ...duelist, answered: true },
          { ...opponent, connected: false, answered: false },
        ],
      },
    ];
    for (const [arenas, answeredCount, expectedSound] of [
      [showdown.arenas, 2, "reveal"],
      [showdown.arenas, 1, "timeUp"],
      [oneDisconnectedArena, 1, "reveal"],
    ] as const) {
      show(null);
      play.mockClear();
      show(<Stage view={{ ...showdown, phase: "open", arenas: [...arenas], answeredCount, phaseRemainingMs: 10_000 }} send={send} enteredFromLobby={false} />);
      play.mockClear();
      show(
        <Stage
          view={{ ...showdown, phase: "reveal", arenas: [...arenas], answeredCount, correct: [1], phaseRemainingMs: 10_000 }}
          send={send}
          enteredFromLobby={false}
        />,
      );
      expect(play.mock.calls).toEqual([[expectedSound]]);
    }
  });

  test("Showdown sizes question text and single-row tiles, hides tiles in intro and open text questions, omits Pin pick counts, and keeps its themed intro and timer bar", () => {
    const Stage = stageOf(showdown);
    const send = mock((_message: HostMsg) => {});

    for (const [theme, introLine] of [
      ["classic", "Hands off your holsters…"],
      ["christmas", "Snowballs ready…"],
    ] as const) {
      show(<Stage view={{ ...showdown, theme, phase: "intro" }} send={send} enteredFromLobby={false} />);
      expect(dom.root.querySelector(".duel-intro")?.textContent).toBe(introLine);
      expect(dom.root.querySelector(".duel-timer")).not.toBeNull();
      expect(dom.root.querySelector(".tiles")).toBeNull();
    }

    for (const [text, expectedClass] of [
      ["a".repeat(79) + "$x$", null],
      ["a".repeat(81), "medium"],
      ["a".repeat(160), "medium"],
      ["a".repeat(161), "long"],
    ] as const) {
      show(<Stage view={{ ...showdown, phase: "open", question: { ...question, text } }} send={send} enteredFromLobby={false} />);
      const box = dom.root.querySelector(".duel-question")!;
      expect(box.classList.contains("medium")).toBe(expectedClass === "medium");
      expect(box.classList.contains("long")).toBe(expectedClass === "long");
    }

    for (const [option, expectedClass] of [
      ["a".repeat(29) + "$x$", null],
      ["a".repeat(31), "medium"],
      ["a".repeat(60), "medium"],
      ["a".repeat(61), "long"],
    ] as const) {
      show(<Stage view={{ ...showdown, phase: "open", question: { ...question, options: ["Short", "Mid", option] } }} send={send} enteredFromLobby={false} />);
      const tiles = dom.root.querySelector<HTMLElement>(".duel-tiles")!;
      expect(tiles.classList.contains("medium")).toBe(expectedClass === "medium");
      expect(tiles.classList.contains("long")).toBe(expectedClass === "long");
      expect(tiles.style.gridTemplateColumns).toBe("repeat(3, minmax(0, 1fr))");
    }

    show(<Stage view={{ ...showdown, phase: "open", question: { ...question, options: ["A", "B", "C", "D"] } }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector<HTMLElement>(".tiles.duel-tiles.n4")?.style.gridTemplateColumns).toBe("repeat(4, minmax(0, 1fr))");
    expect(dom.root.querySelector(".duel-timer-fill.burning")).not.toBeNull();

    show(<Stage view={{ ...showdown, phase: "reveal", correct: [1] }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".duel-timer-fill.spent")).not.toBeNull();
    expect(dom.root.querySelector(".tile.wrong")?.textContent).toBe("One");
    expect(dom.root.querySelector(".tile.right")?.textContent).toBe("Two✓");
    expect(dom.root.querySelector(".tile-count")).toBeNull();

    show(<Stage view={{ ...showdown, phase: "reveal", pacing: "auto", correct: [1] }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector("button.next")).toBeNull();

    show(<Stage view={{ ...showdown, phase: "open", question: pinQuestion }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".duel-question.is-pin")).not.toBeNull();
    expect(dom.root.querySelector(".pin-img")?.getAttribute("src")).toBe("/locations.png");
    expect(dom.root.querySelector(".pin-note")?.textContent).toContain("Drag the pin");
    expect(dom.root.querySelectorAll(".pin-count")).toHaveLength(0);
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<Stage view={{ ...showdown, phase: "reveal", question: pinQuestion, correct: [1] }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label")).toBe("Spot Two");
    expect(dom.root.querySelectorAll(".pin-count")).toHaveLength(0);
    expect(dom.root.querySelector(".pin-note.right")?.textContent).toBe("✓ Spot Two");

    const textQuestion: QuestionView = { ...question, type: "text", options: [] };
    show(<Stage view={{ ...showdown, phase: "open", question: textQuestion }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".typing-note")?.textContent).toBe("Type your answer on your phone");
    expect(dom.root.querySelector(".tiles")).toBeNull();

    show(<Stage view={{ ...showdown, phase: "reveal", question: { ...textQuestion, options: ["One"] }, correct: [0] }} send={send} enteredFromLobby={false} />);
    expect(dom.root.querySelector(".typing-note")).toBeNull();
    expect(dom.root.querySelector(".tile.right")?.textContent).toBe("One✓");
  });

  test("all four paced modes show open and reveal for choice, text and Pin questions through their mode entries", () => {
    const textQuestion: QuestionView = { ...question, type: "text", options: [] };
    const asked = { choice: question, text: textQuestion, pin: pinQuestion } as const;
    const revealed = { choice: question, text: { ...textQuestion, options: ["Two"] }, pin: pinQuestion } as const;
    const entries = [
      { name: "Classic", view: classic, everyone: 1, revealSound: "reveal", pinCounts: true },
      { name: "Memory Game", view: memory, everyone: 1, revealSound: null, pinCounts: true },
      { name: "Racer", view: { ...racer, lastTurn: null }, everyone: 2, revealSound: "reveal", pinCounts: true },
      { name: "Showdown", view: showdown, everyone: 2, revealSound: "reveal", pinCounts: false },
    ] satisfies { name: string; view: PacedView; everyone: number; revealSound: sounds.Sfx | null; pinCounts: boolean }[];
    const send = mock((_message: HostMsg) => {});

    for (const entry of entries) {
      for (const type of ["choice", "text", "pin"] as const) {
        const label = `${entry.name} ${type}`;
        const view = (phase: "open" | "reveal", extra: object) =>
          ({ ...entry.view, phase, answeredCount: entry.everyone, phaseRemainingMs: 6_000, ...extra }) as PacedView;
        const Stage = stageOf(entry.view);
        const timed = { ...asked[type], remainingMs: 6_000, timeLimitSec: 6 };

        show(null);
        const play = expectTickSchedule(() => {
          show(<Stage view={view("open", { question: timed, correct: null, answerCounts: null })} send={send} enteredFromLobby={false} />);
        });
        expect(dom.root.textContent, label).toContain("How many?");
        expect(dom.root.querySelector(".tile.right, .tile.wrong"), label).toBeNull();
        if (type === "choice") expect(dom.root.querySelectorAll(".tiles .tile"), label).toHaveLength(2);
        else expect(dom.root.querySelector(".tiles"), label).toBeNull();
        expect(dom.root.querySelector(".typing-note")?.textContent ?? null, label).toBe(type === "text" ? "Type your answer on your phone" : null);
        expect(dom.root.querySelector(".pin-img")?.getAttribute("src") ?? null, label).toBe(type === "pin" ? "/locations.png" : null);
        if (type === "pin") expect(dom.root.querySelector(".pin-note")?.textContent, label).toContain("Drag the pin");

        play.mockClear();
        const counts = type === "text" ? [2] : [1, 1];
        show(
          <Stage
            view={view("reveal", { question: revealed[type], correct: type === "text" ? [0] : [1], answerCounts: counts, answerAvatars: null })}
            send={send}
            enteredFromLobby={false}
          />,
        );
        expect(play.mock.calls, label).toEqual(entry.revealSound ? [[entry.revealSound]] : []);
        expect(dom.root.textContent, label).toContain("How many?");
        expect(dom.root.querySelector(".typing-note"), label).toBeNull();
        if (type === "pin") {
          expect(dom.root.querySelector(".pin-spot.is-correct")?.getAttribute("aria-label"), label).toBe("Spot Two");
          expect(dom.root.querySelector(".pin-note.right")?.textContent, label).toBe("✓ Spot Two");
          expect(dom.root.querySelectorAll(".pin-count"), label).toHaveLength(entry.pinCounts ? 2 : 0);
          expect(dom.root.querySelector(".tiles"), label).toBeNull();
        } else {
          expect(dom.root.querySelector(".tile.right")?.textContent, label).toContain("Two");
          expect(dom.root.querySelector(".tile.right .tick")?.textContent, label).toBe("✓");
          expect(dom.root.querySelectorAll(".tile.wrong"), label).toHaveLength(type === "choice" ? 1 : 0);
        }
        play.mockRestore();
      }
    }
  });
});

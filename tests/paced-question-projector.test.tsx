import { describe, expect, mock, spyOn, test } from "bun:test";
import type { ComponentChildren } from "preact";
import { render } from "preact";
import { act } from "preact/test-utils";
import { stageOf } from "../src/client/host/modes.tsx";
import { PacedQuestionIntro, PacedQuestionScreen, PacedStageHeader, usePacedShortcuts } from "../src/client/host/paced-question.tsx";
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
    show(
      <PacedQuestionScreen question={{ ...text, options: ["One"] }} view={{ ...view, phase: "reveal", correct: [0] }} send={send} nextLabel="Next question" />,
    );
    expect(dom.root.querySelector(".tile.right")?.textContent).toContain("One");
    expect(dom.root.querySelector(".bars")).toBeNull();
  });

  test("places mode content around the spacer and shows a total only when some players are disconnected", () => {
    const send = mock((_message: HostMsg) => {});
    show(
      <PacedStageHeader
        title="Christmas Quiz"
        modeLabel="🎄 Neon Noel Racer"
        progressLabel="Question 1 / 3"
        beforePacing={<div class="pill">1 / 2 answered</div>}
        connectedCount={2}
        totalPlayerCount={3}
        join={join}
        gameControls={{ pacing: "manual", autoAdvanceTitle: "Advance after reveal" }}
        send={send}
      />,
    );
    expect(topbarItems()).toEqual([
      "Christmas Quiz",
      "🎄 Neon Noel Racer",
      "Question 1 / 3",
      "spacer",
      "1 / 2 answered",
      "Auto-advance",
      "👥 2 / 3",
      "🎵",
      "Show join QR code",
      "Mute sounds",
      "Toggle fullscreen",
      "End game",
    ]);
    const header = dom.root.querySelector("header")!;
    expect(header.querySelector(".dim")?.textContent).toBe(" / 3");

    show(<PacedStageHeader title="Christmas Quiz" connectedCount={2} totalPlayerCount={2} join={join} send={send} />);
    expect(topbarPills()).toEqual(["👥 2"]);
    expect(header.querySelector(".dim")).toBeNull();

    show(<PacedStageHeader title="Christmas Quiz" connectedCount={1} join={join} send={send} />);
    expect(topbarPills()).toEqual(["👥 1"]);
    expect(header.querySelector(".dim")).toBeNull();
  });

  test("offers pacing in both directions and confirms End only while game controls are present", () => {
    const send = mock((_message: HostMsg) => {});
    const confirmEnd = spyOn(globalThis, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    function showHeader(pacing: "manual" | "auto") {
      show(
        <PacedStageHeader
          title="Christmas Quiz"
          connectedCount={1}
          join={join}
          gameControls={{ pacing, autoAdvanceTitle: "Advance after reveal" }}
          send={send}
        />,
      );
    }
    showHeader("manual");
    const label = dom.root.querySelector<HTMLElement>(".pacing-toggle")!;
    expect(label.title).toBe("Advance after reveal");
    const pacing = label.querySelector<HTMLInputElement>("input")!;
    expect(pacing.checked).toBe(false);
    act(() => pacing.click());
    expect(send.mock.calls).toEqual([[{ type: "host.setPacing", pacing: "auto" }]]);

    showHeader("auto");
    expect(pacing.checked).toBe(true);
    act(() => pacing.click());
    const end = headerButton("End game")!;
    act(() => end.click());
    expect(send.mock.calls).toEqual([[{ type: "host.setPacing", pacing: "auto" }], [{ type: "host.setPacing", pacing: "manual" }]]);
    act(() => end.click());
    expect(confirmEnd.mock.calls).toEqual([["End the game now and show the final results?"], ["End the game now and show the final results?"]]);
    expect(send.mock.calls).toEqual([[{ type: "host.setPacing", pacing: "auto" }], [{ type: "host.setPacing", pacing: "manual" }], [{ type: "host.end" }]]);
    show(<PacedStageHeader title="Christmas Quiz" connectedCount={1} join={join} send={send} />);
    expect(dom.root.querySelector(".pacing-toggle")).toBeNull();
    expect(headerButton("End game")).toBeUndefined();
  });

  test("keeps fullscreen and Join information available when game controls are hidden", () => {
    const send = mock((_message: HostMsg) => {});
    const fullscreen = spyOn(document.documentElement, "requestFullscreen").mockResolvedValue();
    show(<PacedStageHeader title="Christmas Quiz" connectedCount={1} join={join} send={send} />);
    expectScreenControls();
    act(() => headerButton("Toggle fullscreen")!.click());
    expect(fullscreen).toHaveBeenCalledTimes(1);
    act(() => headerButton("Show join QR code")!.click());
    expect(dom.root.querySelector("[role=img]")?.getAttribute("aria-label")).toBe("QR code for http://localhost:4321");
    key("Escape");
    expect(dom.root.querySelector(".join-qr-overlay")).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  test("dispatches advance, skip and fullscreen independently and removes its handler", () => {
    const send = mock((_message: HostMsg) => {});
    const fullscreen = spyOn(document.documentElement, "requestFullscreen").mockResolvedValue();
    function Shortcuts() {
      usePacedShortcuts({ advance: "send", canSkip: true, ignoreButtons: false }, send);
      return (
        <>
          <input />
          <select>
            <option>Manual</option>
          </select>
          <textarea />
        </>
      );
    }
    show(<Shortcuts />);
    for (const field of dom.root.querySelectorAll("input, select, textarea")) {
      expect(key(" ", field)).toBe(false);
      expect(key("ArrowRight", field)).toBe(false);
      expect(key("s", field)).toBe(false);
    }
    expect(send).not.toHaveBeenCalled();
    expect(key(" ")).toBe(true);
    expect(key("ArrowRight")).toBe(true);
    key("S");
    key("F", dom.root.querySelector("input")!);
    expect(fullscreen).not.toHaveBeenCalled();
    key("F");
    expect(fullscreen).toHaveBeenCalledTimes(1);
    show(null);
    expect(key("ArrowRight")).toBe(false);
    key("f");
    expect(fullscreen).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([[{ type: "host.next" }], [{ type: "host.next" }], [{ type: "host.skip" }]]);
  });

  test("can suppress advance without sending, ignore it entirely, or defer it to a focused button", () => {
    const send = mock((_message: HostMsg) => {});
    function Shortcuts(settings: Parameters<typeof usePacedShortcuts>[0]) {
      usePacedShortcuts(settings, send);
      return (
        <button type="button">
          <span>A control</span>
        </button>
      );
    }

    show(<Shortcuts advance="prevent-default" canSkip={false} ignoreButtons={false} />);
    expect(key(" ")).toBe(true);
    expect(key("ArrowRight")).toBe(true);
    key("s");
    expect(send).not.toHaveBeenCalled();

    show(<Shortcuts advance="ignore" canSkip={true} ignoreButtons={false} />);
    expect(key(" ")).toBe(false);
    key("s");
    expect(send.mock.calls).toEqual([[{ type: "host.skip" }]]);

    show(<Shortcuts advance="send" canSkip={true} ignoreButtons={false} />);
    const buttonLabel = dom.root.querySelector("button span")!;
    expect(key(" ", buttonLabel)).toBe(true);
    expect(key("ArrowRight", buttonLabel)).toBe(true);
    key("s", buttonLabel);
    expect(send.mock.calls).toEqual([[{ type: "host.skip" }], [{ type: "host.next" }], [{ type: "host.next" }], [{ type: "host.skip" }]]);

    send.mockClear();
    show(<Shortcuts advance="send" canSkip={true} ignoreButtons />);
    expect(key(" ", buttonLabel)).toBe(false);
    expect(key("ArrowRight", buttonLabel)).toBe(false);
    key("s", buttonLabel);
    expect(send).not.toHaveBeenCalled();
    expect(key("ArrowRight")).toBe(true);
    expect(send.mock.calls).toEqual([[{ type: "host.next" }]]);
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
});

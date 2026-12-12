import { afterAll, describe, expect, mock, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { AUTO_LEADERBOARD_MS, AUTO_REVEAL_MS } from "../src/server/game/classic.ts";
import { CONFIDENCE_MS } from "../src/server/game/racer.ts";
import { QuizStore } from "../src/server/quiz/store.ts";
import type { PlayerMemoryView } from "../src/shared/modes/memory.ts";
import { MEMORY_TURN_MS } from "../src/shared/modes/memory.ts";
import type { HostRacerState } from "../src/shared/modes/racer.ts";
import type { ClientMsg, HostMsg, HostView } from "../src/shared/protocol.ts";
import { silentMp3 } from "./audio-fixture.ts";
import { departureHub } from "./departure-harness.ts";
import { FakeClock, tempDir } from "./helpers.ts";
import { fakeHub, HubSocket } from "./hub-harness.ts";
import { usePhoneDom } from "./phone-dom.ts";

const played: string[] = [];
const realSounds = { ...(await import("../src/client/shared/sounds.ts")) };
mock.module("../src/client/shared/sounds.ts", () => ({ ...realSounds, play: (sfx: string) => void played.push(sfx) }));
const { stageOf } = await import("../src/client/host/modes.tsx");

const PACED = ["classic", "memory", "racer", "duel"] as const;
const dom = usePhoneDom();
const data = tempDir();
afterAll(() => data.cleanup());

describe("Paced host modes from lobby to podium", () => {
  for (const mode of PACED) {
    test(`${mode} plays from the lobby to the Podium screen through the Paced stage`, async () => {
      const store = new QuizStore(data.dir);
      const { ref: audio } = store.saveAudio(silentMp3());
      const quiz = await store.create({
        title: "Loop quiz",
        questions: [
          { type: "audio", text: "One", audio, options: ["Yes", "No"], correct: [0] },
          { type: "true_false", text: "Two", correct: [1] },
        ],
      });
      const hub = fakeHub(store, new FakeClock());
      const host = new HubSocket(hub, { admin: true, role: "host" });
      host.sendMsg({ type: "host.hello" });
      host.sendMsg({ type: "host.open", quizId: quiz.id });
      host.sendMsg({ type: "host.setMode", mode });
      for (const nickname of ["Noel", "Holly"]) new HubSocket(hub).sendMsg({ type: "join", nickname });
      host.sendMsg({ type: "host.start", pacing: "manual" });
      const send = (m: HostMsg) => host.sendMsg(m);
      const show = (view: HostView, enteredFromLobby: boolean) => {
        const Stage = stageOf(view as Parameters<typeof stageOf>[0]) as (p: {
          view: HostView;
          send: (m: HostMsg) => void;
          enteredFromLobby: boolean;
        }) => preact.JSX.Element;
        act(() => render(<Stage view={view} send={send} enteredFromLobby={enteredFromLobby} />, dom.root));
      };

      const playing = await host.hostState((v) => v.kind === mode);
      show(playing.view, true);
      expect(dom.root.querySelector(".stage > .topbar .title")?.textContent).toBe("Loop quiz");
      expect(dom.root.querySelector(".audio-clip")).toBeNull();
      send({ type: "host.next" });
      const open = await host.hostState((v) => v.kind === mode && v.phase === "open");
      show(open.view, false);
      expect(dom.root.querySelector(".audio-clip audio")?.getAttribute("src")).toBe(`/${audio}`);

      const previous = globalThis.confirm;
      globalThis.confirm = () => true;
      try {
        const end = [...dom.root.querySelectorAll("button")].find((b) => b.textContent === "End game")!;
        act(() => end.click());
      } finally {
        globalThis.confirm = previous;
      }
      const podium = await host.hostState((v) => v.kind === mode && "phase" in v && v.phase === "podium");
      show(podium.view, false);
      const buttons = [...dom.root.querySelectorAll(".stage footer.controls button")].map((b) => b.textContent);
      expect(buttons.slice(-2)).toEqual(["↻ Play again", "Done"]);
      expect(dom.root.querySelector(".pacing-toggle")).toBeNull();
      expect(dom.root.querySelector(".audio-clip")).toBeNull();
      host.sendMsg({ type: "host.close" });
    });
  }
});

describe("Paced host modes sound the start on entry from the lobby", () => {
  for (const [mode, expected] of [
    ["classic", true],
    ["memory", true],
    ["racer", false],
    ["duel", false],
  ] as const) {
    test(`${mode} ${expected ? "sounds" : "does not sound"} the start on its first render from the lobby`, async () => {
      const store = new QuizStore(data.dir);
      const quiz = await store.create({ title: "Start quiz", questions: [{ type: "true_false", text: "One", correct: [0] }] });
      const hub = fakeHub(store, new FakeClock());
      const host = new HubSocket(hub, { admin: true, role: "host" });
      host.sendMsg({ type: "host.hello" });
      host.sendMsg({ type: "host.open", quizId: quiz.id });
      host.sendMsg({ type: "host.setMode", mode });
      for (const nickname of ["Noel", "Holly"]) new HubSocket(hub).sendMsg({ type: "join", nickname });
      host.sendMsg({ type: "host.start", pacing: "manual" });
      const playing = await host.hostState((v) => v.kind === mode);
      const Stage = stageOf(playing.view as Parameters<typeof stageOf>[0]) as (p: {
        view: HostView;
        send: (m: HostMsg) => void;
        enteredFromLobby: boolean;
      }) => preact.JSX.Element;
      act(() => render(null, dom.root));
      played.length = 0;
      act(() => render(<Stage view={playing.view} send={(msg) => host.sendMsg(msg)} enteredFromLobby={true} />, dom.root));
      expect(played.includes("start")).toBe(expected);
      host.sendMsg({ type: "host.close" });
    });
  }
});

// why: pins each Paced mode's behaviour at the hub's mode-entry seam (spec #488) before the Paced session takes over the round.

const h = departureHub();
type PacedMode = (typeof PACED)[number];
type Phased = { phase: string; pacing: string; answeredCount: number };

const answer: Record<PacedMode, (index: number, option: number) => ClientMsg> = {
  classic: (index, option) => ({ type: "paced.answer", index: index, option }) as ClientMsg,
  racer: (index, option) => ({ type: "paced.answer", index, option }) as ClientMsg,
  duel: (index, option) => ({ type: "paced.answer", index, option }) as ClientMsg,
  memory: (index, option) => ({ type: "paced.answer", index, option }) as ClientMsg,
};
const hostSees = () => h.host<Phased>();
const phase = () => hostSees().phase;
const next = () => h.ctx.host.sendMsg({ type: "host.next" });
const skip = () => h.ctx.host.sendMsg({ type: "host.skip" });
const setPacing = (pacing: "auto" | "manual") => h.ctx.host.sendMsg({ type: "host.setPacing", pacing });
const startWith = (mode: PacedMode, pacing: "auto" | "manual") => {
  h.start(mode);
  if (pacing === "auto") setPacing("auto");
};

/** why: each phase a mode reaches with manual pacing, how to reach it from the start, and what next and skip do there. */
const PHASES: Record<PacedMode, { phase: string; reach: () => void; next: string; skip: string }[]> = {
  classic: [
    { phase: "intro", reach: () => {}, next: "open", skip: "open" },
    { phase: "open", reach: next, next: "reveal", skip: "reveal" },
    { phase: "reveal", reach: () => (next(), next()), next: "leaderboard", skip: "reveal" },
    { phase: "leaderboard", reach: () => (next(), next(), next()), next: "intro", skip: "leaderboard" },
  ],
  racer: [
    { phase: "confidence", reach: () => {}, next: "open", skip: "open" },
    { phase: "open", reach: next, next: "reveal", skip: "reveal" },
    { phase: "reveal", reach: () => (next(), next()), next: "intro", skip: "reveal" },
    // why: nobody answers the first turn, so the car crashes and the next turn has no driver.
    { phase: "intro", reach: () => (next(), next(), next()), next: "open", skip: "open" },
  ],
  duel: [
    { phase: "intro", reach: () => {}, next: "open", skip: "open" },
    { phase: "open", reach: next, next: "reveal", skip: "reveal" },
    { phase: "reveal", reach: () => (next(), next()), next: "intro", skip: "reveal" },
  ],
  memory: [
    { phase: "intro", reach: () => {}, next: "open", skip: "open" },
    { phase: "open", reach: next, next: "reveal", skip: "reveal" },
    { phase: "reveal", reach: () => (next(), next()), next: "intro", skip: "reveal" },
    { phase: "turn", reach: () => toChipTurn(), next: "turn", skip: "turn" },
    { phase: "feedback", reach: () => (toChipTurn(), confirmPair(0, 1)), next: "feedback", skip: "feedback" },
  ],
};

/** why: Noel answers every question right, so he has chips and the third reveal starts his turn. */
function toChipTurn() {
  for (let index = 0; index < 3; index++) {
    next();
    h.send("Noel", answer.memory(index, [0, 1, 0][index]!));
    next();
    next();
  }
}

function confirmPair(first: number, second: number) {
  const turnId = h.view<PlayerMemoryView>("Noel").turn!.id;
  h.send("Noel", { type: "memory.confirm", turnId, step: 1, position: first } as ClientMsg);
  h.send("Noel", { type: "memory.confirm", turnId, step: 2, position: second } as ClientMsg);
}

describe("Paced modes: next and skip in every phase", () => {
  for (const mode of PACED) {
    for (const step of PHASES[mode]) {
      for (const command of ["next", "skip"] as const) {
        test(`${mode}: ${command} in ${step.phase} goes to ${step[command]}`, () => {
          h.start(mode);
          step.reach();
          expect(phase()).toBe(step.phase);

          (command === "next" ? next : skip)();

          expect(phase()).toBe(step[command]);
        });
      }
    }

    for (const command of ["next", "skip"] as const) {
      test(`${mode}: ${command} on the podium stays on the podium`, () => {
        h.start(mode);
        h.ctx.host.sendMsg({ type: "host.end" });
        expect(phase()).toBe("podium");

        (command === "next" ? next : skip)();

        expect(phase()).toBe("podium");
      });
    }
  }

  for (const mode of ["classic", "racer"] as const) {
    test(`${mode}: next on the last question's reveal goes to the podium`, () => {
      h.start(mode);
      for (let i = 0; i < 2; i++) {
        while (phase() !== "reveal") next();
        next();
      }
      while (phase() !== "reveal") next();
      expect(hostSees()).toMatchObject({ question: { index: 2 } });

      next();

      expect(phase()).toBe("podium");
    });
  }
});

describe("Paced modes: pacing chosen with the start", () => {
  for (const mode of PACED) {
    test(`${mode}: auto pacing from the start shows in the view and moves on from the reveal by itself`, () => {
      h.ctx.host.sendMsg({ type: "host.open", quizId: h.ctx.quizId });
      h.ctx.host.sendMsg({ type: "host.setMode", mode } as ClientMsg);
      for (const nickname of ["Noel", "Holly"]) new HubSocket(h.ctx.hub).sendMsg({ type: "join", nickname });
      h.ctx.host.sendMsg({ type: "host.start", pacing: "auto" });
      expect(hostSees().pacing).toBe("auto");
      while (phase() !== "reveal") next();

      h.ctx.clock.advance(AUTO_REVEAL_MS);

      expect(phase()).not.toBe("reveal");
    });
  }
});

describe("Paced modes: answered count and phase time left", () => {
  const timeLeft: Record<PacedMode, (v: unknown) => number> = {
    classic: (v) => (v as { question: { remainingMs: number } }).question.remainingMs,
    racer: (v) => (v as { phaseRemainingMs: number }).phaseRemainingMs,
    duel: (v) => (v as { phaseRemainingMs: number }).phaseRemainingMs,
    memory: (v) => (v as { phaseRemainingMs: number }).phaseRemainingMs,
  };

  for (const mode of PACED) {
    test(`${mode}: the host counts answers and host and phone count down the open question`, () => {
      h.start(mode);
      next();
      expect(phase()).toBe("open");
      expect(hostSees().answeredCount).toBe(0);
      h.ctx.clock.advance(4_000);

      h.send("Noel", answer[mode](0, 0));

      expect(hostSees().answeredCount).toBe(1);
      expect(timeLeft[mode](hostSees())).toBe(16_000);
      expect(timeLeft[mode](h.view("Holly"))).toBe(16_000);
    });

    test(`${mode}: a refused answer leaves the count alone`, () => {
      h.start(mode);
      next();
      h.send("Noel", answer[mode](0, 0));

      h.send("Noel", answer[mode](0, 1));
      h.send("Holly", answer[mode](1, 0));

      expect(hostSees().answeredCount).toBe(1);
    });

    test(`${mode}: the reveal keeps the answered count and shows no time left with manual pacing`, () => {
      h.start(mode);
      next();
      h.send("Noel", answer[mode](0, 0));
      next();
      expect(phase()).toBe("reveal");

      expect(hostSees().answeredCount).toBe(1);
      expect(timeLeft[mode](hostSees())).toBe(0);
      expect(timeLeft[mode](h.view("Holly"))).toBe(0);
    });
  }

  for (const mode of ["classic", "duel", "memory"] as const) {
    test(`${mode}: host and phone count down the intro`, () => {
      h.start(mode);
      h.ctx.clock.advance(1_000);

      expect(timeLeft[mode](hostSees())).toBe(2_000);
      expect(timeLeft[mode](h.view("Holly"))).toBe(2_000);
    });
  }

  test("racer: host and phone count down the confidence phase, and the answered count is zero there", () => {
    h.start("racer");
    h.ctx.clock.advance(5_000);

    expect(hostSees()).toMatchObject({ phase: "confidence", answeredCount: 0, phaseRemainingMs: 15_000, phaseDurationMs: CONFIDENCE_MS });
    expect(h.view("Holly")).toMatchObject({ phaseRemainingMs: 15_000, phaseDurationMs: CONFIDENCE_MS });
  });

  test("memory: host and phone count down a chip turn", () => {
    h.start("memory");
    toChipTurn();
    h.ctx.clock.advance(5_000);

    expect(hostSees()).toMatchObject({ phase: "turn", phaseRemainingMs: MEMORY_TURN_MS - 5_000 });
    expect(h.view("Noel")).toMatchObject({ phaseRemainingMs: MEMORY_TURN_MS - 5_000 });
  });
});

describe("Classic's leaderboard", () => {
  const toLeaderboard = () => {
    while (phase() !== "reveal") next();
    if (hostSees().pacing === "manual") next();
    else h.ctx.clock.advance(AUTO_REVEAL_MS);
    expect(phase()).toBe("leaderboard");
  };
  const index = () => h.host<{ question: { index: number } }>().question.index;

  test("with manual pacing it waits for next, then the next question's intro", () => {
    startWith("classic", "manual");
    toLeaderboard();

    h.ctx.clock.advance(60_000);
    expect(phase()).toBe("leaderboard");

    next();
    expect(phase()).toBe("intro");
    expect(index()).toBe(1);
  });

  test("with auto pacing it follows the reveal and moves on by itself, with no countdown on screen", () => {
    startWith("classic", "auto");
    while (phase() !== "reveal") next();
    expect(timeLeft()).toBe(0);
    h.ctx.clock.advance(AUTO_REVEAL_MS - 1);
    expect(phase()).toBe("reveal");
    h.ctx.clock.advance(1);
    expect(phase()).toBe("leaderboard");
    expect(timeLeft()).toBe(0);

    h.ctx.clock.advance(AUTO_LEADERBOARD_MS - 1);
    expect(phase()).toBe("leaderboard");
    h.ctx.clock.advance(1);

    expect(phase()).toBe("intro");
    expect(index()).toBe(1);
  });

  test("next cancels the auto leaderboard timer", () => {
    startWith("classic", "auto");
    toLeaderboard();
    h.ctx.clock.advance(1_000);

    next();
    expect(index()).toBe(1);
    h.ctx.clock.advance(AUTO_LEADERBOARD_MS);

    expect(phase()).toBe("open");
    expect(index()).toBe(1);
  });

  test("switching to manual on the leaderboard stops it moving on; switching back starts a fresh wait", () => {
    startWith("classic", "auto");
    toLeaderboard();

    setPacing("manual");
    h.ctx.clock.advance(60_000);
    expect(phase()).toBe("leaderboard");

    setPacing("auto");
    h.ctx.clock.advance(AUTO_LEADERBOARD_MS - 1);
    expect(phase()).toBe("leaderboard");
    h.ctx.clock.advance(1);
    expect(phase()).toBe("intro");
  });

  test("the last question's reveal goes straight to the podium with auto pacing", () => {
    startWith("classic", "auto");
    for (let i = 0; i < 2; i++) {
      toLeaderboard();
      next();
    }
    while (phase() !== "reveal") next();

    h.ctx.clock.advance(AUTO_REVEAL_MS);

    expect(phase()).toBe("podium");
  });

  function timeLeft() {
    return h.host<{ question: { remainingMs: number } }>().question.remainingMs;
  }
});

describe("Racer's confidence phase", () => {
  const racer = () => h.host<HostRacerState>();

  test("the driver's lever and Go lock in the confidence and open the question", () => {
    h.start("racer");
    expect(racer()).toMatchObject({ phase: "confidence", driver: { nickname: "Holly" }, lever: "low", confidence: null });

    h.send("Holly", { type: "racer.lever", level: "high" } as ClientMsg);
    expect(racer()).toMatchObject({ phase: "confidence", lever: "high", confidence: null });
    h.send("Holly", { type: "racer.go" } as ClientMsg);

    expect(racer()).toMatchObject({ phase: "open", confidence: "high" });
  });

  test("a non-driver can neither move the lever nor go", () => {
    h.start("racer");

    h.send("Noel", { type: "racer.lever", level: "high" } as ClientMsg);
    h.send("Noel", { type: "racer.go" } as ClientMsg);

    expect(racer()).toMatchObject({ phase: "confidence", lever: "low", confidence: null });
  });

  test("the confidence timer locks in the lever where the driver left it", () => {
    h.start("racer");
    h.send("Holly", { type: "racer.lever", level: "high" } as ClientMsg);

    h.ctx.clock.advance(CONFIDENCE_MS - 1);
    expect(racer().phase).toBe("confidence");
    h.ctx.clock.advance(1);

    expect(racer()).toMatchObject({ phase: "open", confidence: "high" });
  });

  for (const command of ["next", "skip"] as const) {
    test(`${command} locks in the lever where the driver left it`, () => {
      h.start("racer");
      h.send("Holly", { type: "racer.lever", level: "high" } as ClientMsg);

      (command === "next" ? next : skip)();

      expect(racer()).toMatchObject({ phase: "open", confidence: "high" });
    });
  }

  test("an answer is refused while the driver chooses", () => {
    h.start("racer");

    h.send("Noel", answer.racer(0, 0));
    next();

    expect(racer()).toMatchObject({ phase: "open", answeredCount: 0 });
  });
});

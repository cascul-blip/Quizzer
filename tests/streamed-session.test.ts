import { describe, expect, test } from "bun:test";
import { giftMode } from "../src/server/game/gift.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import type { LobbyChoices } from "../src/server/game/lobby-facts.ts";
import type { BasePlayer } from "../src/server/game/roster.ts";
import { sledMode } from "../src/server/game/sled.ts";
import type { AnswerTotals } from "../src/server/game/stream.ts";
import { STREAMED_COUNTDOWN_MS, StreamedSession } from "../src/server/game/streamed-session.ts";
import { randomAvatar } from "../src/shared/avatars.ts";
import { FakeClock, sampleQuiz, startContext } from "./helpers.ts";

type Phase = "countdown" | "playing" | "podium";
type TestPlayer = BasePlayer & AnswerTotals;
type Departed = (session: StreamedSession<TestPlayer, Phase>, player: TestPlayer, reason: "kicked" | "away") => void;

function setup({
  minutes = 1 as number | null,
  onActivity = true,
  onDeparted = undefined as Departed | undefined,
  onEnd = undefined as (() => void) | undefined,
  onDispose = undefined as (() => void) | undefined,
  onAnswer = (() => "activity") as (player: TestPlayer, correct: boolean) => "changed" | "activity",
  joinsClose = undefined as { phase: Phase; message: string } | undefined,
  countdownMs = undefined as number | undefined,
} = {}) {
  const departures: string[] = [];
  const clock = new FakeClock();
  const calls = { change: 0, activity: 0, finish: 0, podium: 0 };
  const q = sampleQuiz();
  const session: StreamedSession<TestPlayer, Phase> = new StreamedSession<TestPlayer, Phase>({
    questions: q.questions,
    shuffleAnswers: false,
    clock,
    rng: () => 0,
    countdownMs,
    minutes: minutes ?? undefined,
    inPlay: (phase) => phase === "playing",
    canAnswer: () => true,
    podium: {
      build: () => {
        calls.podium++;
        return {};
      },
      empty: () => ({}),
    },
    onEnd,
    onDispose,
    onAnswer,
    newJoiner: (base) => base,
    joinsClose,
    onDeparted: (player, reason) => {
      departures.push(`${player.nickname} ${reason}`);
      onDeparted?.(session, player, reason);
    },
    hub: {
      onChange: () => calls.change++,
      onActivity: onActivity ? () => calls.activity++ : undefined,
      onFinish: () => calls.finish++,
    },
  });
  const newPlayer = (base: BasePlayer) => base;
  const join = (name: string) => session.join(name, null);
  const start = () =>
    session.startOwnPlay(() => {
      session.startGameLength("playing");
      session.beginPlay();
    });
  return { clock, calls, session, join, start, newPlayer, departures };
}

describe("Streamed session", () => {
  test("the view frame gives the phase and its time left, and withholds errors until the podium", () => {
    const { join, start, session, clock } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    expect(session.viewFrame()).toEqual({ phase: "countdown", phaseRemainingMs: 0, errors: null });
    start();
    clock.advance(1000);
    expect(session.viewFrame()).toEqual({ phase: "countdown", phaseRemainingMs: 2000, errors: null });
    clock.advance(2000);
    // why: Ann answers 0 and Bob 1, so exactly one of them is wrong whichever option is right.
    session.answer(ann.id, session.playerQuestion(ann).fragment.question!.seq, 0);
    session.answer(bob.id, session.playerQuestion(bob).fragment.question!.seq, 1);
    clock.advance(15_000);
    expect(session.viewFrame()).toEqual({ phase: "playing", phaseRemainingMs: 45_000, errors: null });
    session.end();
    expect(session.viewFrame()).toEqual({ phase: "podium", phaseRemainingMs: 0, errors: [expect.objectContaining({ wrong: 1 })] });
  });

  test("a join adds the player and broadcasts one full change", () => {
    const { join, session, calls } = setup();
    const ann = join("Ann");
    expect(session.players.get(ann.id)?.nickname).toBe("Ann");
    expect(calls).toMatchObject({ change: 1, activity: 0 });
  });

  test("a player joining mid-game gets a question", () => {
    const { join, start, session, clock } = setup();
    join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    const bob = join("Bob");
    expect(session.playerQuestion(bob).fragment.question).not.toBeNull();
  });

  test("a mode that closes joins early refuses them from that phase with its own message", () => {
    const s = setup({ joinsClose: { phase: "playing", message: "Closed" } });
    s.join("Ann");
    s.start();
    expect(() => s.join("Bob")).not.toThrow();
    s.clock.advance(STREAMED_COUNTDOWN_MS);
    expect(() => s.join("Cy")).toThrow("Closed");
    s.session.end();
    expect(() => s.join("Dee")).toThrow("Closed");
    expect(s.session.players.size).toBe(2);
  });

  test("a join once the podium is up is refused without a broadcast", () => {
    const { join, start, session, calls } = setup();
    join("Ann");
    start();
    session.end();
    const before = { ...calls };
    expect(() => join("Bob")).toThrow("This game has finished");
    expect(session.players.size).toBe(1);
    expect(calls).toEqual(before);
  });

  test("a kick removes the player, calls the departure hook and broadcasts once", () => {
    const { join, start, session, calls, departures } = setup();
    const ann = join("Ann");
    join("Bob");
    start();
    calls.change = 0;
    expect(session.kick(ann.id)).toBe(ann);
    expect(session.players.has(ann.id)).toBe(false);
    expect(departures).toEqual(["Ann kicked"]);
    expect(calls.change).toBe(1);
  });

  test("kicking an unknown player does nothing", () => {
    const { join, session, calls, departures } = setup();
    join("Ann");
    calls.change = 0;
    expect(session.kick("nobody")).toBeNull();
    expect(departures).toEqual([]);
    expect(calls.change).toBe(0);
  });

  test("a disconnect calls the departure hook as away and broadcasts once", () => {
    const { join, session, calls, departures } = setup();
    const ann = join("Ann");
    calls.change = 0;
    session.setConnected(ann.id, false);
    expect(ann.connected).toBe(false);
    expect(departures).toEqual(["Ann away"]);
    expect(calls.change).toBe(1);
  });

  test("a reconnect broadcasts once without calling the departure hook", () => {
    const { join, session, calls, departures } = setup();
    const ann = join("Ann");
    session.setConnected(ann.id, false);
    calls.change = 0;
    departures.length = 0;
    session.setConnected(ann.id, true);
    expect(calls.change).toBe(1);
    expect(departures).toEqual([]);
  });

  test("an unchanged setConnected does nothing", () => {
    const { join, session, calls, departures } = setup();
    const ann = join("Ann");
    calls.change = 0;
    session.setConnected(ann.id, true);
    session.setConnected("nobody", false);
    expect(calls.change).toBe(0);
    expect(departures).toEqual([]);
  });

  test("a departure broadcasts once even when the hook broadcasts and moves the game on", () => {
    const { join, start, session, calls, clock } = setup({
      onDeparted: (s) => {
        s.changed();
        s.schedule("playing", 1000, () => s.changed());
        s.changed();
      },
    });
    const ann = join("Ann");
    join("Bob");
    start();
    calls.change = 0;
    session.kick(ann.id);
    expect(session.phase).toBe("playing");
    expect(calls.change).toBe(1);
    clock.advance(1000);
    expect(calls.change).toBe(2);
  });

  test("a departure that ends the game broadcasts once", () => {
    const { join, start, session, calls } = setup({ onDeparted: (s) => s.end() });
    const ann = join("Ann");
    join("Bob");
    start();
    calls.change = 0;
    session.setConnected(ann.id, false);
    expect(session.phase).toBe("podium");
    expect(calls.finish).toBe(1);
    expect(calls.change).toBe(1);
  });

  test("a departure whose hook kicks another player still broadcasts once", () => {
    const { join, session, calls, departures } = setup({
      onDeparted: (s, player) => {
        const bob = [...s.players.values()].find((p) => p.nickname === "Bob");
        if (player.nickname === "Ann" && bob) s.kick(bob.id);
      },
    });
    const ann = join("Ann");
    join("Bob");
    join("Cy");
    calls.change = 0;
    session.kick(ann.id);
    expect(departures).toEqual(["Ann kicked", "Bob kicked"]);
    expect(calls.change).toBe(1);
  });

  test("a departure before the start broadcasts once and leaves the game startable", () => {
    const { join, start, session, calls, departures } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    join("Cy");
    calls.change = 0;
    session.kick(ann.id);
    session.setConnected(bob.id, false);
    expect(departures).toEqual(["Ann kicked", "Bob away"]);
    expect(calls.change).toBe(2);
    expect(calls.finish).toBe(0);
    start();
    expect(session.phase).toBe("countdown");
    expect(calls.change).toBe(3);
  });

  test("a departure after the end broadcasts once and stays on the podium", () => {
    const { join, start, session, calls, departures } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    start();
    session.end();
    calls.change = 0;
    session.kick(ann.id);
    session.setConnected(bob.id, false);
    expect(session.phase).toBe("podium");
    expect(departures).toEqual(["Ann kicked", "Bob away"]);
    expect(calls.finish).toBe(1);
    expect(calls.podium).toBe(1);
    expect(calls.change).toBe(2);
  });

  test("byToken resolves a joined player and nothing for an unknown token", () => {
    const { join, session } = setup();
    const ann = join("Ann");
    expect(session.byToken(ann.token)).toBe(ann);
    expect(session.byToken("nope")).toBeNull();
  });

  test("end runs the onEnd hook once before the podium, and not after the game has finished", () => {
    const seen: string[] = [];
    const { join, start, session } = setup({ onEnd: () => seen.push(session.phase) });
    join("Ann");
    start();
    session.end();
    session.end();
    expect(seen).toEqual(["countdown"]);
    expect(session.phase).toBe("podium");
  });

  test("dispose runs the onDispose hook and cancels the countdown", () => {
    let disposed = 0;
    const { join, start, session, clock } = setup({ onDispose: () => disposed++ });
    join("Ann");
    start();
    session.dispose();
    clock.advance(STREAMED_COUNTDOWN_MS);
    expect(disposed).toBe(1);
    expect(session.phase).toBe("countdown");
  });

  test("refuses a second start", () => {
    const { join, start, session } = setup();
    join("Ann");
    start();
    expect(session.phase).toBe("countdown");
    expect(start).toThrow("already started");
  });

  test("refuses to start with no players", () => {
    const { start, calls } = setup();
    expect(start).toThrow("at least one player");
    expect(calls.change).toBe(0);
  });

  test("refuses joins on the podium", () => {
    const { join, start, session } = setup();
    join("Ann");
    start();
    session.end();
    expect(() => join("Bob")).toThrow("finished");
    expect(session.players.size).toBe(1);
  });

  test("setConnected calls onChange only when the connected flag changes", () => {
    const { join, session, calls } = setup();
    const ann = join("Ann");
    const before = calls.change;
    session.setConnected(ann.id, true);
    expect(calls.change).toBe(before);
    session.setConnected(ann.id, false);
    expect(calls.change).toBe(before + 1);
    session.setConnected(ann.id, false);
    expect(calls.change).toBe(before + 1);
  });

  test("a player the stream never dealt to gets no question once the game has finished", () => {
    const { join, start, session, clock } = setup();
    const ann = join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    session.end();
    expect(session.playerQuestion({ ...ann, id: "late" })).toEqual({
      fragment: { question: null, feedback: null },
      wait: { activityKey: 0, remainingMs: 0 },
    });
  });

  test("refuses an answer after the podium", () => {
    const { join, start, session, clock } = setup();
    const ann = join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    const seq = session.playerQuestion(ann).fragment.question?.seq ?? 0;
    session.end();
    expect(session.answer(ann.id, seq, 0)).toBeNull();
  });

  test("finishes once when the game-length clock runs out after an early end", () => {
    const { join, start, session, clock, calls } = setup({ minutes: 1 });
    join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    session.end();
    session.end();
    clock.advance(60_000);
    expect(session.phase).toBe("podium");
    expect(calls.finish).toBe(1);
  });

  test("finishes once when the game-length clock runs out", () => {
    const { join, start, session, clock, calls } = setup({ minutes: 1 });
    join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS + 60_000);
    session.end();
    expect(session.phase).toBe("podium");
    expect(calls.finish).toBe(1);
  });

  test("activity falls back to onChange without an onActivity callback", () => {
    const { session, calls } = setup({ onActivity: false });
    session.activity("someone");
    expect(calls.change).toBe(1);
    expect(calls.activity).toBe(0);
  });

  test("adoptLobby keeps the lobby's ids, tokens and choices", () => {
    const { session, newPlayer } = setup();
    const lobbyPlayer: BasePlayer = { id: "p1", token: "t1", nickname: "Ann", avatar: randomAvatar(() => 0), connected: true };
    const choices: LobbyChoices = { mode: "tower", settings: {}, protect: false, pacing: "manual" };
    session.adoptLobby({ players: [lobbyPlayer], choices }, newPlayer);
    expect(session.byToken("t1")?.id).toBe("p1");
    expect(session.choices).toBe(choices);
  });

  test("a late joiner gets a question while playing but not in the countdown", () => {
    const { session, join, start, clock } = setup();
    join("Ann");
    start();
    const early = join("Bob");
    expect(session.playerQuestion(early).fragment.question).toBeFalsy();
    clock.advance(STREAMED_COUNTDOWN_MS);
    const late = join("Cat");
    expect(session.playerQuestion(late).fragment.question).toBeTruthy();
  });

  test("the countdown lasts 3000 ms when the mode gives no length", () => {
    const { session, join, start, clock } = setup();
    join("Ann");
    start();
    expect(session.phaseRemainingMs()).toBe(3000);
    clock.advance(2999);
    expect(session.phase).toBe("countdown");
    clock.advance(1);
    expect(session.phase).toBe("playing");
  });

  test("the countdown lasts the length the mode gives", () => {
    const { session, join, start, clock } = setup({ countdownMs: 1500 });
    join("Ann");
    start();
    expect(session.phaseRemainingMs()).toBe(1500);
    clock.advance(1499);
    expect(session.phase).toBe("countdown");
    clock.advance(1);
    expect(session.phase).toBe("playing");
  });

  test("start enters the countdown for its duration and broadcasts", () => {
    const { session, join, start, calls } = setup();
    join("Ann");
    expect(session.phaseDurationMs()).toBe(STREAMED_COUNTDOWN_MS);
    start();
    expect(session.phase).toBe("countdown");
    expect(session.phaseRemainingMs()).toBe(STREAMED_COUNTDOWN_MS);
    expect(calls.change).toBe(2);
  });

  test("startGameLength without minutes refuses", () => {
    const { session } = setup({ minutes: null });
    expect(() => session.startGameLength("playing")).toThrow("no game length");
  });

  test("dispose cancels the countdown", () => {
    const { session, join, clock } = setup();
    join("Ann");
    let began = false;
    session.startOwnPlay(() => {
      began = true;
    });
    session.dispose();
    clock.advance(STREAMED_COUNTDOWN_MS * 2);
    expect(began).toBe(false);
  });

  test("builds the Podium once", () => {
    const { session, join, start, calls } = setup();
    join("Ann");
    start();
    session.end();
    expect(session.podium).toBe(session.podium);
    session.end();
    expect(calls.podium).toBe(1);
  });
});

describe("Late join and kick broadcast once", () => {
  function playing<G extends { start(): void }>(make: (lobby: Lobby, clock: FakeClock, onChange: () => void) => G) {
    const clock = new FakeClock();
    let changes = 0;
    const lobby = new Lobby(sampleQuiz());
    lobby.join("Ann");
    lobby.join("Bob");
    const game = make(lobby, clock, () => changes++);
    game.start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    changes = 0;
    return { game, changes: () => changes };
  }

  test("Gift Grab", () => {
    const { game, changes } = playing((lobby, clock, onChange) => {
      lobby.setMode("gift");
      return giftMode.start(lobby.handoffFacts("gift"), startContext({ clock, onChange })).game;
    });
    const cat = game.session.join("Cat");
    expect(changes()).toBe(1);
    game.session.kick(cat.id);
    expect(changes()).toBe(2);
  });

  test("Sled Squad", () => {
    const { game, changes } = playing((lobby, clock, onChange) => {
      lobby.setMode("sled");
      return sledMode.start(lobby.handoffFacts("sled"), startContext({ clock, onChange })).game;
    });
    const cat = game.session.join("Cat");
    expect(changes()).toBe(1);
    game.session.kick(cat.id);
    expect(changes()).toBe(2);
  });
});

describe("Streamed answer", () => {
  function answering(kind: "changed" | "activity") {
    const scored: string[] = [];
    const s = setup({ onAnswer: (p, correct) => (scored.push(`${p.nickname} ${correct}`), kind) });
    const ann = s.join("Ann");
    s.start();
    s.clock.advance(STREAMED_COUNTDOWN_MS);
    const q = s.session.playerQuestion(ann).fragment.question!;
    const before = { ...s.calls };
    return { ...s, ann, q, scored, before };
  }

  test("an accepted answer calls the scoring hook once with its correctness and sends one activity broadcast", () => {
    const { session, ann, q, scored, calls, before } = answering("activity");
    expect(session.answer(ann.id, q.seq, 0)).not.toBeNull();
    expect(scored).toEqual(["Ann true"]);
    expect([calls.change - before.change, calls.activity - before.activity]).toEqual([0, 1]);
  });

  test("a wrong answer reaches the hook as incorrect", () => {
    const { session, ann, q, scored } = answering("activity");
    session.answer(ann.id, q.seq, 1);
    expect(scored).toEqual(["Ann false"]);
  });

  test("a hook asking for a full change sends exactly one full change", () => {
    const { session, ann, q, calls, before } = answering("changed");
    session.answer(ann.id, q.seq, 0);
    expect([calls.change - before.change, calls.activity - before.activity]).toEqual([1, 0]);
  });

  test("a refused answer never calls the hook and sends nothing", () => {
    const { session, ann, q, scored, calls, before } = answering("changed");
    expect(session.answer(ann.id, q.seq + 99, 0)).toBeNull();
    expect(session.answer("nobody", q.seq, 0)).toBeNull();
    session.answer(ann.id, q.seq, 0);
    expect(session.answer(ann.id, q.seq, 0)).toBeNull();
    expect(scored).toEqual(["Ann true"]);
    expect(calls.change - before.change).toBe(1);
  });

  test("no answers are taken once the podium is up", () => {
    const { session, ann, q, scored, calls } = answering("changed");
    session.end();
    const after = { ...calls };
    expect(session.answer(ann.id, q.seq, 0)).toBeNull();
    expect(scored).toEqual([]);
    expect(calls).toEqual(after);
  });
});

describe("Streamed session verbs", () => {
  const question = (session: StreamedSession<TestPlayer, Phase>, p: TestPlayer) => session.playerQuestion(p).fragment.question;

  test("Begin play deals a question to everyone who joined before it, not on joining", () => {
    const { join, session } = setup();
    const ann = join("Ann");
    expect(question(session, ann)).toBeNull();
    session.startOwnPlay(() => {});
    session.enterPhase("playing");
    expect(question(session, ann)).toBeNull();
    session.beginPlay();
    expect(question(session, ann)).not.toBeNull();
  });

  test("a player joining after Begin play gets a question on joining", () => {
    const { join, start, session, clock } = setup();
    join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    expect(question(session, join("Bob"))).not.toBeNull();
  });

  test("Begin play keeps a player's current question", () => {
    const { join, start, session, clock } = setup();
    const ann = join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    const first = question(session, ann);
    session.beginPlay();
    expect(question(session, ann)).toEqual(first);
  });

  test("schedule enters a mode phase with its time left and duration, then runs the continuation", () => {
    const { join, session, clock } = setup();
    join("Ann");
    let ran = 0;
    session.schedule("playing", 5000, () => ran++);
    expect(session.phase).toBe("playing");
    clock.advance(2000);
    expect(session.phaseRemainingMs()).toBe(3000);
    expect(session.phaseDurationMs()).toBe(5000);
    clock.advance(3000);
    expect(ran).toBe(1);
  });

  test("a hidden phase shows no countdown but still runs its continuation", () => {
    const { session, clock } = setup();
    let ran = 0;
    session.schedule("playing", 5000, () => ran++, { hidden: true });
    expect(session.phaseRemainingMs()).toBe(0);
    clock.advance(5000);
    expect(ran).toBe(1);
  });

  test("cancelPhase stops the pending continuation; enterPhase enters without a countdown", () => {
    const { session, clock } = setup();
    let ran = 0;
    session.schedule("playing", 5000, () => ran++);
    session.cancelPhase();
    clock.advance(5000);
    expect(ran).toBe(0);
    session.enterPhase("playing");
    expect(session.phase).toBe("playing");
    expect(session.phaseRemainingMs()).toBe(0);
  });

  test("refuses to schedule or enter the countdown or the podium", () => {
    const { session } = setup();
    for (const phase of ["countdown", "podium"] as const) {
      expect(() => session.schedule(phase, 1000, () => {})).toThrow();
      expect(() => session.enterPhase(phase)).toThrow();
    }
    expect(session.phase).toBe("countdown");
  });

  test("a slot reports its time left, runs once and then reports none", () => {
    const { session, clock } = setup();
    let ran = 0;
    session.setSlot("bonus:ann", 4000, () => ran++);
    clock.advance(1500);
    expect(session.slotRemainingMs("bonus:ann")).toBe(2500);
    clock.advance(2500);
    expect(ran).toBe(1);
    expect(session.slotRemainingMs("bonus:ann")).toBeNull();
  });

  test("setting a slot again replaces it, and cancelSlot stops it", () => {
    const { session, clock } = setup();
    const runs: string[] = [];
    session.setSlot("s", 1000, () => runs.push("old"));
    session.setSlot("s", 3000, () => runs.push("new"));
    expect(session.slotRemainingMs("s")).toBe(3000);
    clock.advance(3000);
    expect(runs).toEqual(["new"]);
    session.setSlot("s", 1000, () => runs.push("cancelled"));
    session.cancelSlot("s");
    clock.advance(1000);
    expect(runs).toEqual(["new"]);
    expect(session.slotRemainingMs("s")).toBeNull();
  });

  test("refuses phases and slots once the game has finished", () => {
    const { join, session } = setup();
    join("Ann");
    session.end();
    expect(() => session.schedule("playing", 1000, () => {})).toThrow("This game has finished");
    expect(() => session.enterPhase("playing")).toThrow("This game has finished");
    expect(() => session.setSlot("s", 1000, () => {})).toThrow("This game has finished");
    expect(session.phase).toBe("podium");
  });

  test("phases and slots can be set before the start, as the setup tests and lobby-less callers do", () => {
    const { session, clock } = setup();
    const runs: string[] = [];
    session.setSlot("s", 1000, () => runs.push("slot"));
    session.schedule("playing", 2000, () => runs.push("phase"));
    expect(session.phase).toBe("playing");
    clock.advance(2000);
    expect(runs).toEqual(["slot", "phase"]);
    session.enterPhase("playing");
    expect(session.phaseRemainingMs()).toBe(0);
  });

  test("cancelPhase and cancelSlot after the finish do nothing", () => {
    const { join, session, clock, calls } = setup();
    join("Ann");
    session.end();
    const changes = calls.change;
    session.cancelPhase();
    session.cancelSlot("s");
    clock.advance(60_000);
    expect(session.phase).toBe("podium");
    expect(calls).toMatchObject({ change: changes, finish: 1 });
  });

  test("a player on the Podium sees no question, as every mode's canAnswer is false there", () => {
    const { join, start, session, clock } = setup();
    const ann = join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    expect(session.playerQuestion(ann).fragment.question).not.toBeNull();
    session.end();
    expect(session.playerQuestion(ann).fragment).toEqual({ question: null, feedback: null });
  });

  test("dispose cancels every slot", () => {
    const { session, clock } = setup();
    let ran = 0;
    session.setSlot("a", 1000, () => ran++);
    session.setSlot("b", 2000, () => ran++);
    session.dispose();
    clock.advance(2000);
    expect(ran).toBe(0);
  });

  test("the player view gives the question, then feedback and the After-answer wait once answered", () => {
    const { join, start, session, clock } = setup();
    const ann = join("Ann");
    start();
    clock.advance(STREAMED_COUNTDOWN_MS);
    const before = session.playerQuestion(ann);
    expect(before.fragment.question).not.toBeNull();
    expect(before.fragment.feedback).toBeNull();
    expect(before.wait).toEqual({ activityKey: 0, remainingMs: 0 });
    const q = before.fragment.question!;
    session.answer(ann.id, q.seq, 0);
    const after = session.playerQuestion(ann);
    expect(after.fragment.feedback).not.toBeNull();
    expect(after.wait.activityKey).toBeGreaterThan(0);
    expect(after.wait.remainingMs).toBeGreaterThan(0);
    expect(session.feedbackEndsAt(ann)).toBe(clock.now() + after.wait.remainingMs);
    const endsAt = session.feedbackEndsAt(ann);
    session.resume(ann);
    expect(session.feedbackEndsAt(ann)).toBe(endsAt);
    clock.advance(after.wait.remainingMs);
    session.resume(ann);
    expect(session.feedbackEndsAt(ann)).toBe(clock.now());
  });
});

describe("Start of play", () => {
  const question = (session: StreamedSession<TestPlayer, Phase>, p: TestPlayer) => session.playerQuestion(p).fragment.question;

  test("at the countdown's end the session enters play, runs Begin play, then the mode's on-play work, then broadcasts once", () => {
    const { session, join, clock, calls } = setup();
    const ann = join("Ann");
    const seen: unknown[] = [];
    session.start({
      phase: "playing",
      timed: true,
      onPlay: () => seen.push({ phase: session.phase, timeLeft: session.phaseRemainingMs(), dealt: question(session, ann) !== null, changes: calls.change }),
    });
    const before = calls.change;
    clock.advance(STREAMED_COUNTDOWN_MS - 1);
    expect(seen).toEqual([]);
    clock.advance(1);
    expect(seen).toEqual([{ phase: "playing", timeLeft: 60_000, dealt: true, changes: before }]);
    expect(calls.change).toBe(before + 1);
  });

  test("timed play counts down the full game length and finishes the game when it runs out", () => {
    const { session, join, clock, calls } = setup();
    join("Ann");
    session.start({ phase: "playing", timed: true });
    clock.advance(STREAMED_COUNTDOWN_MS + 20_000);
    expect(session.phaseRemainingMs()).toBe(40_000);
    clock.advance(40_000);
    expect(session.phase).toBe("podium");
    expect(calls.finish).toBe(1);
  });

  test("untimed play has no game-length clock and does not finish on its own", () => {
    const { session, join, clock, calls } = setup({ minutes: null });
    const ann = join("Ann");
    session.start({ phase: "playing", timed: false });
    clock.advance(STREAMED_COUNTDOWN_MS);
    expect(session.phase).toBe("playing");
    expect(session.phaseRemainingMs()).toBe(0);
    expect(question(session, ann)).not.toBeNull();
    clock.advance(10 * 60_000);
    expect(session.phase).toBe("playing");
    expect(calls.finish).toBe(0);
  });

  test("a handler for when time runs out replaces the finish", () => {
    const { session, join, clock, calls } = setup();
    join("Ann");
    let timeUp = 0;
    session.start({ phase: "playing", timed: true, onTimeUp: () => timeUp++ });
    clock.advance(STREAMED_COUNTDOWN_MS + 60_000);
    expect(timeUp).toBe(1);
    expect(session.finished).toBe(false);
    expect(calls.finish).toBe(0);
  });

  test("a game ended during the countdown stays ended when the countdown would have run out", () => {
    const { session, join, clock, calls } = setup();
    const ann = join("Ann");
    let played = 0;
    session.start({ phase: "playing", timed: true, onPlay: () => played++ });
    session.end();
    const changes = calls.change;
    clock.advance(STREAMED_COUNTDOWN_MS + 60_000);
    expect(session.phase).toBe("podium");
    expect(played).toBe(0);
    expect(question(session, ann)).toBeNull();
    expect(calls.change).toBe(changes);
    expect(calls.finish).toBe(1);
  });

  test("with the podium up before the countdown ends, play never starts and the podium is built once", () => {
    const { session, join, clock, calls } = setup({ minutes: null });
    join("Ann");
    let played = 0;
    session.start({ phase: "playing", timed: false, onPlay: () => played++ });
    clock.advance(STREAMED_COUNTDOWN_MS - 1);
    session.end();
    expect(session.phase).toBe("podium");
    clock.advance(1);
    expect(session.phase).toBe("podium");
    expect(played).toBe(0);
    expect(calls.podium).toBe(1);
  });

  test("a second start is refused and play starts once", () => {
    const { session, join, clock } = setup();
    join("Ann");
    let played = 0;
    session.start({ phase: "playing", timed: true, onPlay: () => played++ });
    expect(() => session.start({ phase: "playing", timed: true, onPlay: () => played++ })).toThrow("already started");
    clock.advance(STREAMED_COUNTDOWN_MS);
    expect(played).toBe(1);
  });

  test("startOwnPlay leaves play to the mode", () => {
    const { session, join, clock, calls } = setup();
    const ann = join("Ann");
    let ran = 0;
    session.startOwnPlay(() => ran++);
    const changes = calls.change;
    clock.advance(STREAMED_COUNTDOWN_MS);
    expect(ran).toBe(1);
    expect(session.phase).toBe("countdown");
    expect(question(session, ann)).toBeNull();
    expect(calls.change).toBe(changes);
  });

  test("start after the game has ended is refused and the podium stays up", () => {
    const { session, join, clock, calls } = setup();
    join("Ann");
    session.end();
    expect(() => session.start({ phase: "playing", timed: true })).toThrow("This game has finished");
    expect(() => session.startOwnPlay(() => {})).toThrow("This game has finished");
    clock.advance(STREAMED_COUNTDOWN_MS + 60_000);
    expect(session.phase).toBe("podium");
    expect(calls.finish).toBe(1);
  });

  test("untimed play runs the mode's on-play work after Begin play", () => {
    const { session, join, clock } = setup({ minutes: null });
    const ann = join("Ann");
    const seen: unknown[] = [];
    session.start({ phase: "playing", timed: false, onPlay: () => seen.push({ phase: session.phase, dealt: question(session, ann) !== null }) });
    clock.advance(STREAMED_COUNTDOWN_MS);
    expect(seen).toEqual([{ phase: "playing", dealt: true }]);
  });

  test("timed play in a session with no game length fails at the countdown's end", () => {
    const { session, join, clock } = setup({ minutes: null });
    join("Ann");
    session.start({ phase: "playing", timed: true });
    expect(() => clock.advance(STREAMED_COUNTDOWN_MS)).toThrow("This game has no game length");
    expect(session.phase).toBe("countdown");
  });
});

import { describe, expect, test } from "bun:test";
import type { PacedAnswer } from "../src/server/game/paced-session.ts";
import { PacedSession } from "../src/server/game/paced-session.ts";
import { emptyPodium } from "../src/server/game/podium.ts";
import type { BasePlayer } from "../src/server/game/roster.ts";
import { MAX_TYPED_ANSWER } from "../src/shared/answer-match.ts";
import type { Pacing } from "../src/shared/mode-views.ts";
import type { MemoryAwardKey } from "../src/shared/modes/memory.ts";
import { memoryShared } from "../src/shared/modes/memory.ts";
import type { Question } from "../src/shared/quiz-schema.ts";
import { audioRef } from "./audio-fixture.ts";
import { FakeClock, lobbyFacts, sampleQuiz } from "./helpers.ts";

type TestPlayer = BasePlayer & { answers: (PacedAnswer | undefined)[] };

type Departed = (session: PacedSession<TestPlayer, never, string[]>, player: TestPlayer, reason: "kicked" | "away") => void;

function setup(onDeparted?: Departed) {
  const clock = new FakeClock();
  const calls = { change: 0, activity: 0, finish: 0 };
  const events: string[] = [];
  const seen: string[] = [];
  const departures: string[] = [];
  const questions = sampleQuiz().questions;
  const session: PacedSession<TestPlayer, never, string[]> = new PacedSession<TestPlayer, never, string[]>({
    game: null,
    clock,
    rng: () => 0,
    initial: "intro",
    choices: lobbyFacts("memory").choices,
    questions: () => questions,
    source: questions,
    settle: () => events.push("settle"),
    advance: () => session.intro(session.qIndex + 1),
    cleanup: () => events.push("cleanup"),
    podium: { build: () => [...events], empty: () => [] },
    newJoiner: (base) => ({ ...base, answers: [] }),
    onDeparted: (player, reason) => {
      departures.push(`${player.nickname} ${reason}`);
      onDeparted?.(session, player, reason);
    },
    hub: {
      onChange: () => {
        calls.change++;
        seen.push(session.phase);
      },
      onActivity: () => calls.activity++,
      onFinish: () => calls.finish++,
    },
  });
  const join = (name: string) => session.join(name, null);
  const start = () => session.start(undefined, () => session.intro(0));
  const open = () => {
    start();
    session.open();
  };
  const answer = (p: TestPlayer) => {
    if (!session.answer(p.id, session.qIndex, 0)) throw new Error("refused");
  };
  return { clock, calls, events, seen, departures, session, join, start, open, answer };
}

describe("Paced session", () => {
  test("refuses a second start", () => {
    const { join, start } = setup();
    join("Ann");
    start();
    expect(start).toThrow("The game has already started");
  });

  test("shuffle changes before the start, broadcasting once, and is refused after it", () => {
    const { session, calls, join, start } = setup();
    join("Ann");
    const before = calls.change;
    session.setShuffle({ questions: true, answers: false });
    expect(session.shuffle).toEqual({ questions: true, answers: false });
    expect(calls.change).toBe(before + 1);
    start();
    expect(() => session.setShuffle({ questions: false, answers: true })).toThrow("Shuffle can only be changed before the game starts");
    expect(session.shuffle).toEqual({ questions: true, answers: false });
  });

  test("refuses to start once finished", () => {
    const { join, session, calls } = setup();
    join("Ann");
    session.end();
    const changes = calls.change;
    expect(() => session.start(undefined, () => session.intro(0))).toThrow("This game has finished");
    expect(session.phase).toBe("podium");
    expect(calls.change).toBe(changes);
  });

  test("a start whose first step throws can be retried", () => {
    const { join, session, start } = setup();
    join("Ann");
    expect(() =>
      session.start(undefined, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    start();
    expect(session.phase).toBe("intro");
  });

  test("refuses to start with no players", () => {
    const { start, calls } = setup();
    expect(start).toThrow("Wait for at least one player to join");
    expect(calls.change).toBe(0);
  });

  test("refuses joins once finished", () => {
    const { join, start, session } = setup();
    join("Ann");
    start();
    session.end();
    expect(() => join("Bob")).toThrow("This game has finished");
  });

  test("end during an open question settles and reveals it before the podium", () => {
    const { join, open, session, events, calls, seen } = setup();
    join("Ann");
    open();
    seen.length = 0;
    session.end();
    expect(seen).toEqual(["reveal", "podium"]);
    expect(session.phase).toBe("podium");
    expect(session.podium).toEqual(["settle", "cleanup"]);
    expect(calls.finish).toBe(1);
    expect(events).toEqual(["settle", "cleanup"]);
  });

  test("a second end does nothing", () => {
    const { join, open, session, calls } = setup();
    join("Ann");
    open();
    session.end();
    const changes = calls.change;
    session.end();
    expect(calls.finish).toBe(1);
    expect(calls.change).toBe(changes);
  });

  test("a disconnect broadcasts once", () => {
    const { join, open, session, calls, departures } = setup();
    const ann = join("Ann");
    join("Bob");
    open();
    calls.change = 0;
    session.setConnected(ann.id, false);
    expect(calls.change).toBe(1);
    expect(departures).toEqual(["Ann away"]);
    expect(session.phase).toBe("open");
    session.setConnected(ann.id, false);
    expect(calls.change).toBe(1);
  });

  test("an answer reports activity once and leaves the question open", () => {
    const { join, open, session, calls, answer } = setup();
    const ann = join("Ann");
    join("Bob");
    open();
    calls.change = 0;
    answer(ann);
    expect(calls.activity).toBe(1);
    expect(calls.change).toBe(0);
    expect(session.phase).toBe("open");
  });

  test("the last asked player's answer closes the question early, broadcasting once", () => {
    const { join, open, session, calls, answer, events } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    open();
    answer(ann);
    calls.change = 0;
    calls.activity = 0;
    answer(bob);
    expect(session.phase).toBe("reveal");
    expect(events).toEqual(["settle"]);
    expect(calls.change + calls.activity).toBe(1);
  });

  test("the last unanswered player disconnecting closes the question early, broadcasting once", () => {
    const { join, open, session, calls, answer } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    open();
    answer(ann);
    calls.change = 0;
    session.setConnected(bob.id, false);
    expect(session.phase).toBe("reveal");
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

  test("kicking the last unanswered player closes the question early, broadcasting once", () => {
    const { join, open, session, calls, answer, departures } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    open();
    answer(ann);
    calls.change = 0;
    expect(session.kick(bob.id)).toBe(bob);
    expect(session.players.has(bob.id)).toBe(false);
    expect(departures).toEqual(["Bob kicked"]);
    expect(session.phase).toBe("reveal");
    expect(calls.change).toBe(1);
  });

  test("kicking an unknown player does nothing", () => {
    const { join, open, session, calls, departures } = setup();
    join("Ann");
    open();
    calls.change = 0;
    expect(session.kick("nobody")).toBeNull();
    expect(departures).toEqual([]);
    expect(calls.change).toBe(0);
  });

  test("a departure broadcasts once even when the hook moves the game on", () => {
    const { join, open, session, calls, seen } = setup((s) => {
      s.changed();
      s.skip();
      s.changed();
    });
    const ann = join("Ann");
    join("Bob");
    open();
    calls.change = 0;
    seen.length = 0;
    session.kick(ann.id);
    expect(seen).toEqual(["reveal"]);
    expect(calls.change).toBe(1);
  });

  test("a departure that ends the game broadcasts once", () => {
    const { join, open, session, calls } = setup((s) => s.end());
    const ann = join("Ann");
    join("Bob");
    open();
    calls.change = 0;
    session.kick(ann.id);
    expect(session.phase).toBe("podium");
    expect(calls.change).toBe(1);
    expect(calls.finish).toBe(1);
  });

  test("a departure outside the open phase leaves the phase alone", () => {
    const { join, start, session, calls, departures } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    start();
    calls.change = 0;
    session.kick(ann.id);
    session.setConnected(bob.id, false);
    expect(session.phase).toBe("intro");
    expect(departures).toEqual(["Ann kicked", "Bob away"]);
    expect(calls.change).toBe(2);
  });

  test("a departure whose hook kicks another player still broadcasts once", () => {
    const { join, open, session, calls, departures } = setup((s, player) => {
      const other = [...s.players.values()].find((p) => p.nickname === "Bob");
      if (player.nickname === "Ann" && other) s.kick(other.id);
    });
    const ann = join("Ann");
    join("Bob");
    join("Cy");
    open();
    calls.change = 0;
    session.kick(ann.id);
    expect(departures).toEqual(["Ann kicked", "Bob kicked"]);
    expect(calls.change).toBe(1);
  });

  test("a departure before the start broadcasts once and stays before the start", () => {
    const { join, session, calls, departures } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    calls.change = 0;
    session.kick(ann.id);
    session.setConnected(bob.id, false);
    expect(session.phase).toBe("intro");
    expect(departures).toEqual(["Ann kicked", "Bob away"]);
    expect(calls.change).toBe(2);
  });

  test("a departure after the end broadcasts once and stays on the podium", () => {
    const { join, open, session, calls } = setup();
    const ann = join("Ann");
    const bob = join("Bob");
    open();
    session.end();
    calls.change = 0;
    session.kick(ann.id);
    session.setConnected(bob.id, false);
    expect(session.phase).toBe("podium");
    expect(calls.finish).toBe(1);
    expect(calls.change).toBe(2);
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

  test("byToken resolves a joined player and nothing for an unknown token", () => {
    const { join, session } = setup();
    const ann = join("Ann");
    expect(session.byToken(ann.token)).toBe(ann);
    expect(session.byToken("nope")).toBeNull();
  });

  test("next walks intro, open, reveal and on to the next intro", () => {
    const { join, start, session } = setup();
    join("Ann");
    start();
    const phases = [session.phase];
    for (let i = 0; i < 3; i++) {
      session.next();
      phases.push(session.phase);
    }
    expect(phases).toEqual(["intro", "open", "reveal", "intro"]);
    expect(session.qIndex).toBe(1);
  });

  test("skip opens and closes the question but does not move on from the reveal", () => {
    const { join, start, session } = setup();
    join("Ann");
    start();
    session.skip();
    expect(session.phase).toBe("open");
    session.skip();
    expect(session.phase).toBe("reveal");
    session.skip();
    expect(session.phase).toBe("reveal");
  });

  test("set pacing applies at once and broadcasts once", () => {
    const { join, open, session, calls, clock } = setup();
    join("Ann");
    open();
    session.skip();
    calls.change = 0;
    session.setPacing("auto");
    expect(session.pacing).toBe("auto");
    expect(calls.change).toBe(1);
    clock.advance(60_000);
    expect(session.phase).toBe("intro");
  });
});

// why: direct tests of lobby adoption, joining and start(pacing) on the Paced session (CODING_STANDARDS > Extractions), with a fake paced mode.
type FakePlayer = BasePlayer & { answers: (PacedAnswer | undefined)[]; seat: string };

function fakeMode(opts: { lobbyPlayer?: boolean; pacing?: "auto" | "manual"; players?: string[] } = {}) {
  const lobby = lobbyFacts("memory", { players: opts.players ?? ["Ana", "Ben"] });
  const facts = opts.pacing ? { ...lobby, choices: { ...lobby.choices, pacing: opts.pacing } } : lobby;
  const seats: string[] = [];
  const calls = { change: 0, finished: [] as unknown[] };
  const sizes: number[] = [];
  const game = { name: "fake" };
  const ref: { session?: PacedSession<FakePlayer, never, unknown> } = {};
  const session = PacedSession.fromLobby<FakePlayer, never, FakePlayer, MemoryAwardKey, typeof game>(
    facts,
    { clock: new FakeClock(), rng: () => 0, onChange: () => calls.change++, onActivity: () => {}, onFinish: (g) => calls.finished.push(g) },
    game,
    {
      initial: "intro",
      questions: () => facts.quiz.questions,
      settle: () => {},
      advance: () => {},
      newJoiner: (base) => {
        seats.push(base.nickname);
        if (ref.session) sizes.push(ref.session.players.size);
        return { ...base, answers: [], seat: "joiner" };
      },
      lobbyPlayer: opts.lobbyPlayer ? (base) => ({ ...base, answers: [], seat: "lobby" }) : undefined,
      awards: memoryShared.awards,
      podium: { build: () => emptyPodium<FakePlayer, FakePlayer, MemoryAwardKey>(memoryShared.awards) },
    },
  );
  ref.session = session;
  return { lobby: facts, session, seats, sizes, calls, game };
}

describe("Paced session from the lobby", () => {
  test("adopts the lobby players with their avatars, and takes pacing and shuffle from the lobby", () => {
    const { lobby, session } = fakeMode({ pacing: "manual" });
    expect([...session.players.values()].map((p) => [p.id, p.nickname, p.avatar, p.seat])).toEqual(
      lobby.players.map((p) => [p.id, p.nickname, p.avatar, "joiner"]),
    );
    expect(session.pacing).toBe("manual");
    expect(session.shuffle).toEqual(lobby.shuffle);
  });

  test("supplies the lobby's choices with the live pacing", () => {
    const { lobby, session } = fakeMode({ pacing: "manual" });
    expect(session.choices).toEqual({ ...lobby.choices, pacing: "manual" });
    session.start(undefined, () => {});
    session.setPacing("auto");
    expect(session.choices).toEqual({ ...lobby.choices, pacing: "auto" });
  });

  test("lobby players get the lobbyPlayer state and do not run newJoiner", () => {
    const { session, seats } = fakeMode({ lobbyPlayer: true });
    expect([...session.players.values()].map((p) => p.seat)).toEqual(["lobby", "lobby"]);
    expect(seats).toEqual([]);
  });

  test("without lobbyPlayer, lobby players get the newJoiner state", () => {
    const { seats } = fakeMode();
    expect(seats).toEqual(["Ana", "Ben"]);
  });

  test("a join adds the player with the newJoiner state and broadcasts once", () => {
    const { session, seats, calls } = fakeMode({ lobbyPlayer: true });
    const cara = session.join("Cara", null);
    expect(cara.seat).toBe("joiner");
    expect(session.players.get(cara.id)).toBe(cara);
    expect(seats).toEqual(["Cara"]);
    expect(calls.change).toBe(1);
  });

  test("newJoiner runs before the player is in the Roster", () => {
    const { session, sizes } = fakeMode({ lobbyPlayer: true });
    session.join("Cara", null);
    expect(sizes).toEqual([2]);
  });

  test("a join refused for a taken nickname leaves mode state untouched and does not broadcast", () => {
    const { session, seats, calls } = fakeMode({ lobbyPlayer: true });
    expect(() => session.join("ana", null)).toThrow("That nickname is taken, pick another");
    expect(seats).toEqual([]);
    expect(session.players.size).toBe(2);
    expect(calls.change).toBe(0);
  });

  test("a join once the game has finished is refused and leaves mode state untouched", () => {
    const { session, seats, calls } = fakeMode({ lobbyPlayer: true });
    session.end();
    const changes = calls.change;
    expect(() => session.join("Cara", null)).toThrow("This game has finished");
    expect(seats).toEqual([]);
    expect(calls.change).toBe(changes);
  });

  test("start(pacing, begin) applies the pacing, then runs begin", () => {
    const { session } = fakeMode({ pacing: "auto" });
    const seen: string[] = [];
    session.start("manual", () => seen.push(session.pacing));
    expect(seen).toEqual(["manual"]);
  });

  test("start without a pacing keeps the lobby's", () => {
    const { session } = fakeMode({ pacing: "manual" });
    session.start(undefined, () => {});
    expect(session.pacing).toBe("manual");
  });

  test("a refused start does not apply the pacing", () => {
    const { session } = fakeMode({ pacing: "auto", players: [] });
    expect(() => session.start("manual", () => {})).toThrow("Wait for at least one player to join");
    expect(session.pacing).toBe("auto");
  });

  test("finishing hands the game back to the hub", () => {
    const { session, calls, game } = fakeMode();
    session.end();
    expect(calls.finished).toEqual([game]);
  });
});

// why: direct tests of the Paced answer, the pacing hooks, the mode-phase verbs and the view header (CODING_STANDARDS > Extractions), with a fake Paced mode that has one extra phase.
type HookedPlayer = BasePlayer & { answers: ((PacedAnswer & { points: number }) | undefined)[] };

function hookedMode(
  opts: {
    nextHandled?: () => boolean;
    skipHandled?: () => boolean;
    started?: boolean;
    countsAnsweredOnPodium?: boolean;
    onAnswer?: (a: PacedAnswer, player: HookedPlayer, session: PacedSession<HookedPlayer, "bonus">) => void;
    asked?: (session: PacedSession<HookedPlayer, "bonus">) => Iterable<HookedPlayer>;
  } = {},
) {
  const clock = new FakeClock();
  const calls = { change: 0, activity: 0, next: 0, skip: 0, pacing: [] as string[] };
  const questions = sampleQuiz().questions;
  const session: PacedSession<HookedPlayer, "bonus"> = new PacedSession<HookedPlayer, "bonus">({
    game: null,
    clock,
    rng: () => 0,
    initial: "intro",
    choices: lobbyFacts("memory").choices,
    questions: () => questions,
    source: questions,
    afterReveal: ["bonus"],
    settle: () => {},
    advance: () => session.enterPhase("bonus"),
    newJoiner: (base) => ({ ...base, answers: [] }),
    onNext: () => {
      calls.next++;
      return opts.nextHandled?.() ?? false;
    },
    onSkip: () => {
      calls.skip++;
      return opts.skipHandled?.() ?? false;
    },
    onSetPacing: (pacing) => calls.pacing.push(`${pacing} in ${session.phase}`),
    onAnswer: (a, player) => {
      opts.onAnswer?.(a, player, session);
      return { ...a, points: a.correct ? 10 : 0 };
    },
    asked: opts.asked ? () => opts.asked!(session) : undefined,
    countsAnsweredOnPodium: opts.countsAnsweredOnPodium,
    hub: { onChange: () => calls.change++, onActivity: () => calls.activity++ },
  });
  const ann = session.join("Ann", null);
  const bob = session.join("Bob", null);
  if (opts.started ?? true) session.start(undefined, () => session.intro(0));
  calls.change = 0;
  return { clock, calls, session, ann, bob };
}

describe("Paced session hooks, answer, phases and header", () => {
  test("an answer is shaped by the mode's hook and recorded; one report per answer", () => {
    const { session, ann, calls, clock } = hookedMode();
    session.next();
    calls.change = 0;
    clock.advance(1200);
    expect(session.answer(ann.id, 0, 0)).toBe(true);
    expect(ann.answers[0]).toMatchObject({ option: 0, msSinceOpen: 1200 });
    expect(typeof ann.answers[0]!.points).toBe("number");
    expect(calls.activity + calls.change).toBe(1);
    expect(session.phase).toBe("open");
  });

  test("a refused answer is not recorded and does not broadcast", () => {
    const { session, ann, calls } = hookedMode();
    expect(session.answer(ann.id, 0, 0)).toBe(false);
    session.next();
    calls.change = 0;
    expect(session.answer(ann.id, 1, 0)).toBe(false);
    expect(session.answer("nobody", 0, 0)).toBe(false);
    expect(session.answer(ann.id, 0, 0)).toBe(true);
    expect(session.answer(ann.id, 0, 1)).toBe(false);
    expect(calls.activity + calls.change).toBe(1);
  });

  test("when asked is set, a player not in asked is refused", () => {
    const { session, ann, bob, calls } = hookedMode({
      asked: (s) => [...s.players.values()].filter((p) => p.nickname === "Ann"),
    });
    session.next();
    calls.change = 0;
    expect(session.answer(bob.id, 0, 0)).toBe(false);
    expect(bob.answers[0]).toBeUndefined();
    expect(calls.activity + calls.change).toBe(0);
    expect(session.answer(ann.id, 0, 0)).toBe(true);
    expect(session.phase).toBe("reveal");
  });

  test("the last asked player's answer closes the question early, broadcasting once", () => {
    const { session, ann, bob, calls } = hookedMode();
    session.next();
    session.answer(ann.id, 0, 0);
    calls.change = 0;
    calls.activity = 0;
    expect(session.answer(bob.id, 0, 0)).toBe(true);
    expect(session.phase).toBe("reveal");
    expect(calls.change + calls.activity).toBe(1);
  });

  test("onNext returning true skips the round's own step", () => {
    const { session, calls } = hookedMode({ nextHandled: () => true });
    session.next();
    expect(calls.next).toBe(1);
    expect(session.phase).toBe("intro");
  });

  test("onNext returning false lets the round step", () => {
    const { session, calls } = hookedMode();
    session.next();
    expect(calls.next).toBe(1);
    expect(session.phase).toBe("open");
  });

  test("onSkip returning true skips the round's own step, false lets it step", () => {
    let handled = true;
    const { session, calls } = hookedMode({ skipHandled: () => handled });
    session.skip();
    expect(session.phase).toBe("intro");
    handled = false;
    session.skip();
    expect(session.phase).toBe("open");
    expect(calls.skip).toBe(2);
  });

  test("schedule shows a countdown and runs its step when it ends", () => {
    const { session, clock } = hookedMode();
    const ran: string[] = [];
    session.schedule("bonus", 4000, () => ran.push(session.phase));
    expect(session.phase).toBe("bonus");
    expect(session.phaseRemainingMs()).toBe(4000);
    clock.advance(3999);
    expect(ran).toEqual([]);
    clock.advance(1);
    expect(ran).toEqual(["bonus"]);
  });

  test("a hidden schedule runs its step without showing a countdown", () => {
    const { session, clock } = hookedMode();
    const ran: string[] = [];
    session.schedule("bonus", 4000, () => ran.push("done"), { hidden: true });
    expect(session.phaseRemainingMs()).toBe(0);
    clock.advance(4000);
    expect(ran).toEqual(["done"]);
  });

  test("the phase deadline is when the scheduled step runs, and stays put as time passes", () => {
    const { session, clock } = hookedMode();
    const start = clock.now();
    session.schedule("bonus", 4000, () => {});
    expect(session.phaseEndsAt()).toBe(start + 4000);
    clock.advance(1000);
    expect(session.phaseEndsAt()).toBe(start + 4000);
  });

  test("cancelPhase stops a scheduled step and keeps the phase", () => {
    const { session, clock } = hookedMode();
    const ran: string[] = [];
    session.schedule("bonus", 4000, () => ran.push("done"), { hidden: true });
    session.cancelPhase();
    clock.advance(10_000);
    expect(ran).toEqual([]);
    expect(session.phase).toBe("bonus");
  });

  test("enterPhase enters a mode phase with no countdown", () => {
    const { session } = hookedMode();
    session.enterPhase("bonus");
    expect(session.phase).toBe("bonus");
    expect(session.phaseRemainingMs()).toBe(0);
  });

  test("set pacing runs the mode's hook after the change and broadcasts once", () => {
    const { session, calls } = hookedMode();
    session.enterPhase("bonus");
    session.setPacing("auto");
    expect(calls.pacing).toEqual(["auto in bonus"]);
    expect(session.pacing).toBe("auto");
    expect(calls.change).toBe(1);
  });

  test("the host header shows phase, pacing and the answered count; the phone header the phase", () => {
    const { session, ann } = hookedMode();
    session.next();
    expect(session.hostHeader()).toEqual({ phase: "open", pacing: "manual", answeredCount: 0 });
    session.answer(ann.id, 0, 0);
    expect(session.hostHeader()).toEqual({ phase: "open", pacing: "manual", answeredCount: 1 });
    expect(session.phoneHeader()).toEqual({ phase: "open" });
    expect(session.qIndex).toBe(0);
  });

  test("phase duration is the whole current countdown while its time runs down", () => {
    const { session, join, clock } = setup();
    join("Ada");
    session.start(undefined, () => session.intro(0));
    session.open();
    clock.advance(5_000);
    expect([session.phaseDurationMs(), session.phaseRemainingMs()]).toEqual([20_000, 15_000]);
  });

  test("reveal elapsed time counts from the reveal and is zero outside it", () => {
    const { session, join, clock } = setup();
    join("Ada");
    session.start(undefined, () => session.intro(0));
    expect(session.revealElapsedMs()).toBe(0);
    session.open();
    session.skip();
    expect(session.phase).toBe("reveal");
    clock.advance(1_200);
    expect(session.revealElapsedMs()).toBe(1_200);
    session.next();
    expect(session.revealElapsedMs()).toBe(0);
  });
});

describe("Paced session question verbs", () => {
  test("begin sets the question without its intro; intro then open shows the question", () => {
    const { session, join } = setup();
    join("Ada");
    session.start(undefined, () => session.begin(1));
    expect([session.phase, session.qIndex]).toEqual(["intro", 1]);
    expect(session.currentQuestion?.text).toBe(sampleQuiz().questions[1]!.text);
    session.intro(0);
    expect(session.questionView()?.options).toEqual([]);
    session.open();
    expect(session.questionView()?.options).toEqual(sampleQuiz().questions[0]!.options);
  });

  test("a player's answer shows while open and after the reveal, but not before it opens", () => {
    const { session, join, start, answer } = setup();
    const ada = join("Ada");
    join("Bob");
    start();
    expect(session.shownAnswer(ada)).toBeUndefined();
    session.open();
    answer(ada);
    expect(session.shownAnswer(ada)?.option).toBe(0);
    expect(session.revealed).toBe(false);
    session.skip();
    expect(session.revealed).toBe(true);
    expect(session.shownAnswer(ada)?.option).toBe(0);
  });
});

describe("Paced session lifecycle guards on play verbs", () => {
  type Session = ReturnType<typeof hookedMode>["session"];
  const verbs: [string, (s: Session) => void][] = [
    ["schedule", (s) => s.schedule("bonus", 1000, () => {})],
    ["enterPhase", (s) => s.enterPhase("bonus")],
    ["cancelPhase", (s) => s.cancelPhase()],
    ["intro", (s) => s.intro(0)],
    ["open", (s) => s.open()],
    ["begin", (s) => s.begin(0)],
  ];

  test.each(verbs)("%s before start is refused and changes nothing", (_, verb) => {
    const { session, calls } = hookedMode({ started: false });
    expect(() => verb(session)).toThrow("The game has not started");
    expect([session.phase, session.qIndex, calls.change]).toEqual(["intro", -1, 0]);
  });

  test.each(verbs)("%s after end is refused and leaves the podium", (_, verb) => {
    const { session, calls } = hookedMode();
    session.end();
    calls.change = 0;
    expect(() => verb(session)).toThrow("This game has finished");
    expect([session.phase, session.qIndex, calls.change, session.phaseRemainingMs()]).toEqual(["podium", 0, 0, 0]);
  });
});

test("an answer before start or after end is refused by the round and changes nothing", () => {
  const before = hookedMode({ started: false });
  expect(before.session.answer(before.ann.id, -1, 0)).toBe(false);
  const after = hookedMode();
  after.session.next();
  after.session.end();
  after.calls.change = 0;
  expect(after.session.answer(after.ann.id, 0, 0)).toBe(false);
  expect([after.ann.answers[0], after.calls.change, after.calls.activity]).toEqual([undefined, 0, 0]);
});

describe("Paced session view header", () => {
  test("time fields add the phase time left, and with duration the phase length, to both headers", () => {
    const { session, clock } = hookedMode();
    session.next();
    clock.advance(5_000);
    expect(session.hostHeader("remaining")).toEqual({ phase: "open", pacing: "manual", answeredCount: 0, phaseRemainingMs: 15_000 });
    expect(session.hostHeader("remaining and duration")).toEqual({
      phase: "open",
      pacing: "manual",
      answeredCount: 0,
      phaseRemainingMs: 15_000,
      phaseDurationMs: 20_000,
    });
    expect(session.phoneHeader("remaining")).toEqual({ phase: "open", phaseRemainingMs: 15_000 });
    expect(session.phoneHeader("remaining and duration")).toEqual({ phase: "open", phaseRemainingMs: 15_000, phaseDurationMs: 20_000 });
  });

  test("the answered count covers the open question, its reveal and after-reveal phases, and is zero on the podium", () => {
    const { session, ann } = hookedMode();
    expect(session.hostHeader().answeredCount).toBe(0);
    session.next();
    session.answer(ann.id, 0, 0);
    session.skip();
    expect([session.phase, session.hostHeader().answeredCount]).toEqual(["reveal", 1]);
    session.next();
    expect([session.phase, session.hostHeader().answeredCount]).toEqual(["bonus", 1]);
    session.end();
    expect([session.phase, session.hostHeader().answeredCount]).toEqual(["podium", 0]);
  });

  test("countsAnsweredOnPodium keeps the last question's answered count on the podium", () => {
    const { session, ann } = hookedMode({ countsAnsweredOnPodium: true });
    session.next();
    session.answer(ann.id, 0, 0);
    session.end();
    expect([session.phase, session.hostHeader().answeredCount]).toEqual(["podium", 1]);
  });

  test("the answer hook receives the answering player, so a mode can score them before the question closes", () => {
    const seen: string[] = [];
    const { session, ann, bob } = hookedMode({
      onAnswer: (_a, player, s) => seen.push(`${player.nickname} in ${s.phase}`),
    });
    session.next();
    session.answer(ann.id, 0, 0);
    session.answer(bob.id, 0, 0);
    expect(seen).toEqual(["Ann in open", "Bob in open"]);
    expect(session.phase).toBe("reveal");
  });
});

describe("Paced session question cycle", () => {
  const cycleQuestions: Question[] = [
    { id: "a", type: "multiple_choice", text: "A?", timeLimitSec: 10, options: ["x", "y"], correct: [0], spots: undefined },
    { id: "b", type: "text", text: "B?", timeLimitSec: 5, options: ["answer"], correct: [0] },
    { id: "c", type: "audio", text: "Which instrument?", audio: audioRef, timeLimitSec: 14, options: ["Piano", "Flute"], correct: [1] },
  ];

  function cycleSetup(opts: { pacing?: Pacing; hideAutoCountdown?: boolean; played?: Question[] } = {}) {
    const clock = new FakeClock();
    const log: string[] = [];
    const played = opts.played ?? cycleQuestions;
    const session = new PacedSession<TestPlayer, "confidence">({
      game: null,
      clock,
      rng: () => 0,
      initial: "intro",
      choices: { ...lobbyFacts("memory").choices, pacing: opts.pacing ?? "manual" },
      questions: () => played,
      source: cycleQuestions,
      opensFrom: ["confidence"],
      hideAutoCountdown: opts.hideAutoCountdown,
      settle: () => log.push("settle"),
      advance: () => log.push("advance"),
      newJoiner: (base) => ({ ...base, answers: [] }),
      hub: { onChange: () => log.push("change") },
    });
    const ann = session.join("Ann", null);
    const bob = session.join("Bob", null);
    return { clock, log, session, ann, bob };
  }

  test("the intro lasts 3 seconds, then the question opens with its deadline", () => {
    const { clock, session } = cycleSetup();
    session.start(undefined, () => session.intro(0));
    expect(session.phase).toBe("intro");
    clock.advance(2999);
    expect(session.phase).toBe("intro");
    clock.advance(1);
    expect(session.phase).toBe("open");
    expect(session.phaseEndsAt()).toBe(clock.now() + 10_000);
  });

  test("the question closes only after grace, views count down to the deadline, and late answers are refused", () => {
    const { clock, log, session, ann, bob } = cycleSetup();
    session.start(undefined, () => session.intro(0));
    clock.advance(3000);
    clock.advance(9999);
    expect(session.questionView()?.remainingMs).toBe(1);
    clock.advance(1);
    expect(session.questionView()?.remainingMs).toBe(0);
    expect(session.phase).toBe("open");
    clock.advance(499);
    expect(session.answer(ann.id, 0, 1)).toBe(true);
    expect(ann.answers[0]).toEqual({ option: 1, correct: false, msSinceOpen: 10_499 });
    expect(log).not.toContain("settle");
    clock.advance(1);
    expect(session.phase).toBe("reveal");
    expect(log.filter((l) => l === "settle")).toHaveLength(1);
    expect(session.answer(bob.id, 0, 0)).toBe(false);
  });

  test("auto pacing advances from the reveal after 5 seconds and respects hideAutoCountdown", () => {
    for (const [hide, remaining] of [
      [false, 5000],
      [true, 0],
    ] as const) {
      const { clock, log, session } = cycleSetup({ pacing: "auto", hideAutoCountdown: hide });
      session.start(undefined, () => session.intro(0));
      session.skip();
      session.skip();
      expect(session.phase).toBe("reveal");
      expect(session.phaseRemainingMs()).toBe(remaining);
      expect(session.questionView()?.remainingMs).toBe(0);
      clock.advance(4999);
      expect(log).not.toContain("advance");
      clock.advance(1);
      expect(log).toContain("advance");
    }
  });

  test("changing pacing during the reveal schedules or cancels the auto advance", () => {
    const { clock, log, session } = cycleSetup();
    session.start(undefined, () => session.intro(0));
    session.skip();
    session.skip();
    session.setPacing("auto");
    clock.advance(5000);
    expect(log.filter((l) => l === "advance")).toHaveLength(1);

    const other = cycleSetup({ pacing: "auto" });
    other.session.start(undefined, () => other.session.intro(0));
    other.session.skip();
    other.session.skip();
    other.clock.advance(4000);
    other.session.setPacing("manual");
    other.clock.advance(60_000);
    expect(other.log).not.toContain("advance");
  });

  test("a mode phase in opensFrom hides options until it opens the question", () => {
    const { clock, session } = cycleSetup();
    session.start(undefined, () => {
      session.begin(0);
      session.schedule("confidence", 20_000, () => session.open());
    });
    expect(session.questionView()).toMatchObject({ options: [], remainingMs: 20_000 });
    clock.advance(20_000);
    expect(session.phase).toBe("open");
    expect(session.questionView()?.options).toEqual(["x", "y"]);
  });

  test("typed answers stay hidden until the reveal and text is cut to the maximum length", () => {
    const { session, ann } = cycleSetup();
    session.start(undefined, () => session.intro(1));
    session.skip();
    expect(session.questionView()?.options).toEqual([]);
    expect(session.answer(ann.id, 1, "x".repeat(500))).toBe(true);
    expect(ann.answers[1]?.option).toBe(-1);
    expect(ann.answers[1]?.text?.length).toBe(MAX_TYPED_ANSWER);
    session.skip();
    expect(session.questionView()?.options).toEqual(["answer"]);
  });

  test("an Audio question shows its clip and grades choices at the normal deadline", () => {
    const { clock, session, ann, bob } = cycleSetup();
    session.start(undefined, () => session.intro(2));
    expect(session.questionView()).toMatchObject({ audio: audioRef, options: [] });
    clock.advance(3000);
    expect(session.questionView()).toMatchObject({ type: "audio", audio: audioRef, options: ["Piano", "Flute"], remainingMs: 14_000 });
    expect(session.questionView()).not.toHaveProperty("correct");
    clock.advance(14_499);
    expect(session.answer(ann.id, 2, 1)).toBe(true);
    expect(ann.answers[2]).toEqual({ option: 1, correct: true, msSinceOpen: 14_499 });
    clock.advance(1);
    expect(session.phase).toBe("reveal");
    expect(session.answer(bob.id, 2, 1)).toBe(false);
  });

  test("errors count every played copy of a quiz question as one row, shown with the quiz question's own answers", () => {
    const [a, b] = cycleQuestions;
    const reordered = { ...a!, options: ["y", "x"], correct: [1] };
    const { session, ann, bob } = cycleSetup({ played: [a!, b!, reordered] });
    const wrong = { option: 1, correct: false, msSinceOpen: 0 };
    const right = { option: 0, correct: true, msSinceOpen: 0 };
    ann.answers = [wrong, right, wrong];
    bob.answers = [undefined, wrong, wrong];

    expect(session.errors()).toEqual([
      { wrong: 3, text: "A?", answers: ["x"] },
      { wrong: 1, text: "B?", answers: ["answer"] },
    ]);
  });
});

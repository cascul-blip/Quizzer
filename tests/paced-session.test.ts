import { describe, expect, test } from "bun:test";
import { pacedControls } from "../src/server/game/mode-entry.ts";
import type { PacedAnswer } from "../src/server/game/paced-round.ts";
import { PacedSession } from "../src/server/game/paced-session.ts";
import { emptyPodium } from "../src/server/game/podium.ts";
import type { BasePlayer } from "../src/server/game/roster.ts";
import type { MemoryAwardKey } from "../src/shared/modes/memory.ts";
import { memoryShared } from "../src/shared/modes/memory.ts";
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
    pacing: "manual",
    questions: () => questions,
    source: questions,
    settle: () => events.push("settle"),
    advance: () => session.paced.intro(session.paced.qIndex + 1),
    cleanup: () => events.push("cleanup"),
    podium: { build: () => [...events], empty: () => [] },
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
  const join = (name: string) => session.addPlayer(name, null, (base) => ({ ...base, answers: [] }));
  const start = () => session.start(undefined, () => session.paced.intro(0));
  const open = () => {
    start();
    session.paced.open();
  };
  const answer = (p: TestPlayer) => {
    if (!session.paced.take(p, session.paced.qIndex, 0, (a) => a)) throw new Error("refused");
    session.answered(p.id);
  };
  return { clock, calls, events, seen, departures, session, join, start, open, answer };
}

describe("Paced session", () => {
  test("a session built without a newJoiner refuses join", () => {
    const { session } = setup();
    expect(() => session.join("Ann", null)).toThrow("This Paced session was built without a newJoiner");
    expect(session.players.size).toBe(0);
  });

  test("refuses a second start", () => {
    const { join, start } = setup();
    join("Ann");
    start();
    expect(start).toThrow("The game has already started");
  });

  test("refuses to start once finished", () => {
    const { join, session, calls } = setup();
    join("Ann");
    session.end();
    const changes = calls.change;
    expect(() => session.start(undefined, () => session.paced.intro(0))).toThrow("This game has finished");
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
      s.paced.close();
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
    expect(session.paced.qIndex).toBe(1);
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

  test("pacedControls sends lifecycle commands to the session and pacing commands to the mode", () => {
    const { join, session } = setup();
    const ann = join("Ann");
    const calls: string[] = [];
    const controls = pacedControls(session, {
      pacing: "auto",
      setPacing: (pacing) => calls.push(`setPacing ${pacing}`),
      next: () => calls.push("next"),
      skip: () => calls.push("skip"),
    });
    controls.setPacing("manual");
    controls.next();
    controls.skip();
    expect(calls).toEqual(["setPacing manual", "next", "skip"]);
    expect(controls.pacing).toBe("auto");
    expect(controls.byToken(ann.token)).toBe(ann);
    expect(controls.kick(ann.id)).toBe(ann);
    expect(session.players.size).toBe(0);
    controls.end();
    expect(session.phase).toBe("podium");
  });

  test("set pacing applies at once and broadcasts once", () => {
    const { join, open, session, calls, clock } = setup();
    join("Ann");
    open();
    session.paced.close();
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
  const facts = opts.pacing ? { ...lobby, pacing: opts.pacing } : lobby;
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

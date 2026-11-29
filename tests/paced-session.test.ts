import { describe, expect, test } from "bun:test";
import { pacedControls } from "../src/server/game/mode-entry.ts";
import type { PacedAnswer } from "../src/server/game/paced-round.ts";
import { PacedSession } from "../src/server/game/paced-session.ts";
import type { BasePlayer } from "../src/server/game/roster.ts";
import { FakeClock, sampleQuiz } from "./helpers.ts";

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
  const start = () => session.start(() => session.paced.intro(0));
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
    expect(() => session.start(() => session.paced.intro(0))).toThrow("This game has finished");
    expect(session.phase).toBe("podium");
    expect(calls.change).toBe(changes);
  });

  test("a start whose first step throws can be retried", () => {
    const { join, session, start } = setup();
    join("Ann");
    expect(() =>
      session.start(() => {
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

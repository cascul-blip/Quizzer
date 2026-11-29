import { describe, expect, spyOn, test } from "bun:test";
import { buildSiegeResults, SiegeGame } from "../src/server/game/siege.ts";
import type { HostCupState, PlayerCupView } from "../src/shared/modes/cup.ts";
import type { HostFightState, PlayerFightView } from "../src/shared/modes/fight.ts";
import type { HostGiftState, PlayerGiftView } from "../src/shared/modes/gift.ts";
import type { HostLandState, PlayerLandView } from "../src/shared/modes/land.ts";
import type { HostSiegeState, PlayerSiegeView } from "../src/shared/modes/siege.ts";
import type { HostSledState, PlayerSledView } from "../src/shared/modes/sled.ts";
import type { ClientMsg } from "../src/shared/protocol.ts";
import type { Nickname } from "./departure-harness.ts";
import { departureHub } from "./departure-harness.ts";

// why: pins today's Departure (spec #440) before the Streamed session owns it; counts above 1 drop to 1 in #443.

const h = departureHub();

/** why: modes moved onto the shared Streamed answer (spec #459) send streamed.answer; the rest keep their own until their ticket. */
const MOVED = new Set<string>(["sled", "robot", "gift", "land", "cup"]);

const roster = () => [...h.running().players.values()].map((p) => `${p.nickname}${p.connected ? "" : " (away)"}`);

const RIGHT: Record<string, string> = { One: "True", Two: "False", Three: "True" };

function answer(n: Nickname, prefix: string, right = true) {
  const q = h.view<{ question: { seq: number; text: string; options: string[] } | null }>(n).question;
  if (!q) throw new Error(`${n} has no question`);
  const label = right ? RIGHT[q.text]! : q.options.find((o) => o !== RIGHT[q.text])!;
  // checked: every streamed mode's answer message is StreamAnswerMsg with its own prefix.
  h.send(n, { type: MOVED.has(prefix) ? "streamed.answer" : `${prefix}.answer`, seq: q.seq, option: q.options.indexOf(label) } as ClientMsg);
  h.ctx.clock.advance(1_000);
}

function broadcastsDuring(fn: () => void): number {
  // checked: views is the hub's private ViewDelivery; every game change broadcast goes through scheduleBroadcast.
  const views = (h.ctx.hub as unknown as { views: { scheduleBroadcast(): void } }).views;
  const spy = spyOn(views, "scheduleBroadcast");
  try {
    fn();
    return spy.mock.calls.length;
  } finally {
    spy.mockRestore();
  }
}

describe("Departure in Sled Squad", () => {
  function reachTrail() {
    h.start("sled");
    h.ctx.clock.advance(3_000);
    for (let cycle = 0; cycle < 2; cycle++) {
      for (let i = 0; i < 4; i++) for (const n of ["Noel", "Holly", "Ivy"] as const) answer(n, "sled");
      h.ctx.clock.advance(1_500);
      for (const n of ["Noel", "Holly", "Ivy"] as const) h.send(n, { type: "sled.boost" });
    }
    expect(h.host<HostSledState>().phase).toBe("escaped");
    h.ctx.clock.advance(3_500);
    expect(h.host<HostSledState>().phase).toBe("trail");
    const names = ["Noel", "Holly", "Ivy"] as const;
    const lead = names.find((n) => h.view<PlayerSledView>(n).trail?.role === "instructor")!;
    const seekers = names.filter((n) => n !== lead);
    const trail = h.view<PlayerSledView>(lead).trail;
    if (trail?.role !== "instructor") throw new Error("no instructor");
    return { lead, seekers, symbol: trail.symbol };
  }

  const trailOf = () => h.host<HostSledState>().trail!.instructors;

  test("a seeker whose phone drops stops holding back their group: the symbol advances once the rest have found it", () => {
    const { seekers, symbol } = reachTrail();
    h.send(seekers[0], { type: "sled.tap", symbol });
    expect(trailOf()).toMatchObject([{ index: 0, found: 1, groupSize: 2 }]);

    expect(h.depart(seekers[1], "away")).toBe(1);

    expect(h.host<HostSledState>().phase).toBe("trail");
    expect(trailOf()).toMatchObject([{ index: 1, found: 0, groupSize: 2, done: false }]);
    expect(roster()).toEqual(["Noel", "Holly", "Ivy (away)"]);
  });

  test("kicking a seeker shrinks their group but does not advance the symbol, even when the rest have found it", () => {
    const { seekers, symbol } = reachTrail();
    h.send(seekers[0], { type: "sled.tap", symbol });

    expect(h.depart(seekers[1], "kicked")).toBe(1);

    expect(h.host<HostSledState>().phase).toBe("trail");
    expect(trailOf()).toMatchObject([{ index: 0, found: 1, groupSize: 1, done: false }]);
    expect(roster()).toEqual(["Noel", "Holly"]);
  });

  test("kicking the only instructor ends the trail and starts the next chase", () => {
    const { lead } = reachTrail();

    expect(h.depart(lead, "kicked")).toBe(1);

    expect(h.host<HostSledState>().phase).toBe("chase");
    expect(h.host<HostSledState>().level).toBe(2);
    expect(roster()).toEqual(["Noel", "Ivy"]);
  });

  test("an instructor whose phone drops keeps the trail open until their symbol times out", () => {
    const { lead } = reachTrail();

    expect(h.depart(lead, "away")).toBe(1);

    expect(h.host<HostSledState>().phase).toBe("trail");
    expect(trailOf()).toMatchObject([{ index: 0, done: false }]);
    h.ctx.clock.advance(8_000);
    expect(h.host<HostSledState>().phase).toBe("chase");
  });
});

describe("Departure in Cup of Death", () => {
  // why: rng 0 rolls every player a target of 1, so one right answer makes a player safe.
  function reachQuiz() {
    h.start("cup");
    h.ctx.clock.advance(3_000 + 2_500);
    expect(h.host<HostCupState>().phase).toBe("quiz");
  }

  for (const reason of ["kicked", "away"] as const) {
    test(`the quiz ends early when the last player not yet safe is ${reason}`, () => {
      reachQuiz();
      answer("Noel", "cup");
      answer("Holly", "cup");
      expect(h.view<PlayerCupView>("Holly").me.safe).toBe(true);
      expect(h.host<HostCupState>().phase).toBe("quiz");

      // why: one broadcast, though kicked ends the quiz straight into an all-safe reveal and away ends it with Ivy as the only drinker, pouring at once because nobody connected is left to pick.
      expect(h.depart("Ivy", reason)).toBe(1);

      expect(h.host<HostCupState>().phase).toBe("reveal");
      expect(h.host<HostCupState>().reveal?.drinks).toHaveLength(reason === "kicked" ? 0 : 1);
      expect(roster()).toEqual(reason === "kicked" ? ["Noel", "Holly"] : ["Noel", "Holly", "Ivy (away)"]);
    });

    test(`the drink phase ends early when the last drinker yet to pick is ${reason}`, () => {
      reachQuiz();
      answer("Noel", "cup");
      while (h.host<HostCupState>().phase === "quiz") h.ctx.clock.advance(500);
      expect(h.host<HostCupState>().phase).toBe("drink");
      h.send("Holly", { type: "cup.pick", cup: 0 });
      expect(h.host<HostCupState>().phase).toBe("drink");

      // why: one broadcast, though the departure pours into the reveal.
      expect(h.depart("Ivy", reason)).toBe(1);

      expect(h.host<HostCupState>().phase).toBe("reveal");
      expect(roster()).toEqual(reason === "kicked" ? ["Noel", "Holly"] : ["Noel", "Holly", "Ivy (away)"]);
    });
  }
});

describe("Departure in Gift Grab", () => {
  // why: Noel's bonus round, earned 10 s before time, outlasts the game length.
  function reachFinishingWithNoelInBonus() {
    h.start("gift", { minutes: 3 });
    h.ctx.clock.advance(3_000 + 170_000);
    for (let i = 0; i < 5; i++) answer("Noel", "gift");
    expect(h.view<PlayerGiftView>("Noel").bonus).not.toBeNull();
    h.ctx.clock.advance(5_000);
    expect(h.host<HostGiftState>().phase).toBe("finishing");
  }

  test("kicking the last player still in a bonus round finishes the game", () => {
    reachFinishingWithNoelInBonus();

    // why: one broadcast, though the kick runs the Game finish.
    expect(h.depart("Noel", "kicked")).toBe(1);

    expect(h.host<HostGiftState>().phase).toBe("podium");
    expect(roster()).toEqual(["Holly", "Ivy"]);
  });

  test("a player whose phone drops keeps their bonus round, so the game waits for it to run out", () => {
    reachFinishingWithNoelInBonus();

    expect(h.depart("Noel", "away")).toBe(1);

    expect(h.host<HostGiftState>().phase).toBe("finishing");
    expect(h.view<PlayerGiftView>("Noel").bonus).not.toBeNull();
    expect(roster()).toEqual(["Noel (away)", "Holly", "Ivy"]);
    h.ctx.clock.advance(15_000);
    expect(h.host<HostGiftState>().phase).toBe("podium");
  });

  test("kicking a player in a bonus round while play goes on clears their bonus from the standings", () => {
    h.start("gift", { minutes: 3 });
    h.ctx.clock.advance(3_000);
    for (let i = 0; i < 5; i++) answer("Noel", "gift");
    expect(h.host<HostGiftState>().standings.find((s) => s.nickname === "Noel")?.inBonus).toBe(true);

    expect(h.depart("Noel", "kicked")).toBe(1);

    expect(h.host<HostGiftState>().phase).toBe("playing");
    expect(roster()).toEqual(["Holly", "Ivy"]);
    expect(broadcastsDuring(() => h.ctx.clock.advance(16_000))).toBe(0);
  });
});

describe("Departure in Land Grab", () => {
  // why: three wrong answers leave Noel empty-handed, a message that runs on Noel's own timer.
  function reachNoelEmpty() {
    h.start("land");
    h.ctx.clock.advance(3_000);
    for (let i = 0; i < 3; i++) answer("Noel", "land", false);
    expect(h.view<PlayerLandView>("Noel").state).toBe("empty");
  }

  test("kicking a player cancels their pending timer, so it never fires for them", () => {
    reachNoelEmpty();

    expect(h.depart("Noel", "kicked")).toBe(1);
    const host = h.host<HostLandState>();

    expect(broadcastsDuring(() => h.ctx.clock.advance(4_000))).toBe(0);
    expect(h.host<HostLandState>().teams).toEqual(host.teams);
    expect(h.host<HostLandState>().phase).toBe("playing");
    expect(roster()).toEqual(["Holly", "Ivy"]);
  });

  test("a player whose phone drops keeps their timer, which brings them back to questions while away", () => {
    reachNoelEmpty();

    expect(h.depart("Noel", "away")).toBe(1);
    h.ctx.clock.advance(4_000);

    expect(h.view<PlayerLandView>("Noel").state).toBe("question");
    expect(roster()).toEqual(["Noel (away)", "Holly", "Ivy"]);
  });
});

describe("Departure in Tower Fight", () => {
  // why: with no damage to repair Noel goes straight to the catapult; a landed shot starts Noel's result timer.
  function reachNoelWatching() {
    h.start("fight");
    h.ctx.clock.advance(3_000);
    for (let i = 0; i < 4; i++) answer("Noel", "streamed");
    expect(h.view<PlayerFightView>("Noel").state).toBe("aim");
    h.send("Noel", { type: "fight.fire", dx: -90, dy: -90 });
    const shot = h.view<PlayerFightView>("Noel").shot;
    expect(shot).not.toBeNull();
    h.ctx.clock.advance(shot!.durationMs);
    expect(h.view<PlayerFightView>("Noel").state).toBe("watch");
  }

  test("kicking a player cancels their pending timer, so it never fires for them", () => {
    reachNoelWatching();

    expect(h.depart("Noel", "kicked")).toBe(1);
    const host = h.host<HostFightState>();

    expect(broadcastsDuring(() => h.ctx.clock.advance(1_500))).toBe(0);
    expect(h.host<HostFightState>().teams).toEqual(host.teams);
    expect(h.host<HostFightState>().phase).toBe("playing");
    expect(roster()).toEqual(["Holly", "Ivy"]);
  });

  test("a player whose phone drops keeps their timer, which brings them back to questions while away", () => {
    reachNoelWatching();

    expect(h.depart("Noel", "away")).toBe(1);
    h.ctx.clock.advance(1_500);

    expect(h.view<PlayerFightView>("Noel").state).toBe("question");
    expect(roster()).toEqual(["Noel (away)", "Holly", "Ivy"]);
  });
});

describe("Departure in Kingdom Siege", () => {
  function reachBuildWithNoelsMap() {
    h.start("siege");
    h.ctx.clock.advance(3_000);
    expect(h.host<HostSiegeState>().phase).toBe("build");
    h.send("Noel", { type: "siege.place", defender: "archer", lane: 0, square: 1 });
    h.send("Noel", { type: "siege.map", open: true });
    expect(h.host<HostSiegeState>().defenders).toHaveLength(1);
    expect(h.view<PlayerSiegeView>("Noel").map).not.toBeNull();
  }

  const game = () => {
    const g = h.running();
    if (!(g instanceof SiegeGame)) throw new Error("expected Kingdom Siege");
    return g;
  };

  test("a kicked player goes on the kicked list, their defenders stay, and they stay in the results", () => {
    reachBuildWithNoelsMap();

    expect(h.depart("Noel", "kicked")).toBe(1);

    expect(roster()).toEqual(["Holly", "Ivy"]);
    expect(h.host<HostSiegeState>().players.map((p) => p.nickname)).toEqual(["Holly", "Ivy"]);
    expect(h.host<HostSiegeState>().defenders).toHaveLength(1);
    // checked: no view shows the kicked list; the results sheet reads it.
    expect(game().kicked.map((p) => ({ nickname: p.nickname, connected: p.connected, mapOpen: p.mapOpen }))).toEqual([
      { nickname: "Noel", connected: false, mapOpen: false },
    ]);
    h.ctx.host.sendMsg({ type: "host.end" });
    expect(h.host<HostSiegeState>().phase).toBe("podium");
    expect(buildSiegeResults(game()).rows.map((r) => r[0])).toContain("Noel");
  });

  test("a player whose phone drops has their map closed and stays off the kicked list", () => {
    reachBuildWithNoelsMap();

    expect(h.depart("Noel", "away")).toBe(1);

    expect(h.view<PlayerSiegeView>("Noel").map).toBeNull();
    expect(roster()).toEqual(["Noel (away)", "Holly", "Ivy"]);
    expect(h.host<HostSiegeState>().connectedCount).toBe(2);
    // checked: no view shows the kicked list.
    expect(game().kicked).toEqual([]);
    const back = h.reconnect(h.running().players.get(h.id("Noel"))!.token);
    expect(back.view).toMatchObject({ kind: "siege", map: null });
  });
});

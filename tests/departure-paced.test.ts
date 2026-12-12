import { describe, expect, test } from "bun:test";
import { AUTO_REVEAL_MS } from "../src/server/game/common.ts";
import type { HostDuelState } from "../src/shared/modes/duel.ts";
import type { HostMemoryState, PlayerMemoryView } from "../src/shared/modes/memory.ts";
import { MEMORY_MATCH_RESULT_MS, MEMORY_TURN_MS } from "../src/shared/modes/memory.ts";
import type { HostRacerState } from "../src/shared/modes/racer.ts";
import type { ClientMsg } from "../src/shared/protocol.ts";
import type { Reason } from "./departure-harness.ts";
import { departureHub } from "./departure-harness.ts";
import { HubSocket } from "./hub-harness.ts";

// why: pins today's Departure behaviour (spec #440) in the paced modes, before the sessions own it.

const h = departureHub();

const roster = () => [...h.running().session.players.values()].map((p) => `${p.nickname}${p.connected ? "" : " (away)"}`);
const left = (reason: Reason) => (reason === "kicked" ? ["Noel", "Holly"] : ["Noel", "Holly", "Ivy (away)"]);

const answerQuestionOne: Record<"classic" | "duel" | "memory", (option: number) => ClientMsg> = {
  classic: (option) => ({ type: "paced.answer", index: 0, option }) as ClientMsg,
  duel: (option) => ({ type: "paced.answer", index: 0, option }) as ClientMsg,
  memory: (option) => ({ type: "paced.answer", index: 0, option }) as ClientMsg,
};

const PACED = { classic: "Classic", duel: "Showdown", memory: "Memory Game" } as const;
const REASONS: Reason[] = ["kicked", "away"];

describe("Departure during an open paced question", () => {
  for (const mode of ["classic", "duel", "memory"] as const) {
    for (const reason of REASONS) {
      test(`${PACED[mode]}: the last unanswered player ${reason} closes the question into the reveal`, () => {
        h.start(mode);
        h.ctx.clock.advance(3_500);
        expect(h.host().phase).toBe("open");
        h.send("Noel", answerQuestionOne[mode](0));
        h.send("Holly", answerQuestionOne[mode](1));
        expect(h.host().phase).toBe("open");

        expect(h.depart("Ivy", reason)).toBe(1);

        expect(h.host().phase).toBe("reveal");
        expect(h.view("Noel")).toMatchObject({ phase: "reveal" });
        expect(roster()).toEqual(left(reason));
      });

      test(`${PACED[mode]}: a player ${reason} while others still have to answer leaves the question open`, () => {
        h.start(mode);
        h.ctx.clock.advance(3_500);
        h.send("Noel", answerQuestionOne[mode](0));

        expect(h.depart("Ivy", reason)).toBe(1);

        expect(h.host().phase).toBe("open");
        expect(roster()).toEqual(left(reason));
      });
    }
  }
});

/** why: Noel answers first and Holly second, both right, so Noel is fastest and takes the first turn. */
function toMemoryTurn() {
  h.start("memory");
  for (const [index, option] of [0, 1, 0].entries()) {
    if (h.host().phase === "intro") h.ctx.host.sendMsg({ type: "host.skip" });
    expect(h.host().phase).toBe("open");
    h.ctx.clock.advance(100);
    h.send("Noel", { type: "paced.answer", index, option } as ClientMsg);
    h.ctx.clock.advance(100);
    h.send("Holly", { type: "paced.answer", index, option } as ClientMsg);
    if (h.host().phase === "open") h.ctx.host.sendMsg({ type: "host.skip" });
    expect(h.host().phase).toBe("reveal");
    h.ctx.host.sendMsg({ type: "host.next" });
  }
  expect(h.host<HostMemoryState>()).toMatchObject({ phase: "turn", turn: { nickname: "Noel" } });
}

describe("Departure on a Memory Game turn", () => {
  test("kicking the turn player passes the turn to the next player at once", () => {
    toMemoryTurn();

    expect(h.depart("Noel", "kicked")).toBe(1);

    expect(h.host<HostMemoryState>()).toMatchObject({ phase: "turn", turn: { nickname: "Holly" } });
    expect(h.view<PlayerMemoryView>("Holly").turn).toMatchObject({ stage: "picking", step: 1 });
    expect(roster()).toEqual(["Holly", "Ivy"]);
  });

  test("the turn player going away keeps the turn until its timer runs out, unlike a kick", () => {
    toMemoryTurn();

    expect(h.depart("Noel", "away")).toBe(1);

    expect(h.host<HostMemoryState>()).toMatchObject({ phase: "turn", turn: { nickname: "Noel" } });
    expect(h.view<PlayerMemoryView>("Holly").turn).toBeNull();
    expect(roster()).toEqual(["Noel (away)", "Holly", "Ivy"]);

    h.ctx.clock.advance(MEMORY_TURN_MS);
    expect(h.host<HostMemoryState>()).toMatchObject({ phase: "turn", turn: { nickname: "Holly" } });
  });
});

describe("Departure while the Racer driver chooses", () => {
  for (const reason of REASONS) {
    test(`the driver ${reason} locks in the lever they left and opens the question`, () => {
      h.start("racer");
      h.ctx.clock.advance(3_500);
      expect(h.host<HostRacerState>()).toMatchObject({ phase: "confidence", driver: { nickname: "Holly" }, lever: "low", confidence: null });

      expect(h.depart("Holly", reason)).toBe(1);

      expect(h.host<HostRacerState>()).toMatchObject({ phase: "open", driver: { nickname: "Holly" }, confidence: "low" });
      expect(roster()).toEqual(reason === "kicked" ? ["Noel", "Ivy"] : ["Noel", "Holly (away)", "Ivy"]);
    });

    test(`a non-driver ${reason} leaves the driver choosing`, () => {
      h.start("racer");
      h.ctx.clock.advance(3_500);

      expect(h.depart("Ivy", reason)).toBe(1);

      expect(h.host<HostRacerState>()).toMatchObject({ phase: "confidence", driver: { nickname: "Holly" }, confidence: null });
      expect(roster()).toEqual(left(reason));
    });
  }
});

describe("Departure from the Showdown Arena ladder", () => {
  const arenas = () => h.host<HostDuelState>().arenas.map((a) => a.duelists.map((d) => `${d.nickname}${d.connected ? "" : " (away)"}`));
  const ladder = () => h.host<HostDuelState>().players.map((p) => [p.nickname, p.arena, p.rank]);

  test("a kick takes the player out of the ladder and their arena", () => {
    h.start("duel");
    h.ctx.clock.advance(3_500);
    expect(arenas()).toEqual([["Holly", "Ivy", "Noel"]]);

    expect(h.depart("Ivy", "kicked")).toBe(1);

    expect(arenas()).toEqual([["Holly", "Noel"]]);
    expect(ladder()).toEqual([
      ["Holly", 1, 1],
      ["Noel", 1, 1],
    ]);
    expect(h.view("Noel")).toMatchObject({ arenaCount: 1, opponents: [{ nickname: "Holly" }] });
  });

  test("an away player keeps their arena and ladder place", () => {
    h.start("duel");
    h.ctx.clock.advance(3_500);

    expect(h.depart("Ivy", "away")).toBe(1);

    expect(arenas()).toEqual([["Holly", "Ivy (away)", "Noel"]]);
    expect(ladder()).toEqual([
      ["Holly", 1, 1],
      ["Ivy", 1, 1],
      ["Noel", 1, 1],
    ]);
    expect(h.view("Noel")).toMatchObject({ arenaCount: 1, opponents: [{ nickname: "Holly" }, { nickname: "Ivy" }] });
  });
});

describe("Memory Game's Reveal turns", () => {
  const memory = () => h.host<HostMemoryState>();
  const confirm = (n: "Noel" | "Holly", step: number, position: number) => {
    const turnId = h.view<PlayerMemoryView>(n).turn?.id ?? memory().turn?.id ?? 0;
    h.send(n, { type: "memory.confirm", turnId, step, position } as ClientMsg);
  };
  test("the third reveal says the chip phase is next, and next starts the fastest player's turn", () => {
    h.start("memory");
    for (const [index, option] of [0, 1, 0].entries()) {
      h.ctx.host.sendMsg({ type: "host.next" });
      h.send("Noel", { type: "paced.answer", index, option } as ClientMsg);
      h.ctx.host.sendMsg({ type: "host.next" });
      expect(memory()).toMatchObject({ phase: "reveal", revealTurnsNext: index === 2 });
      h.ctx.host.sendMsg({ type: "host.next" });
    }

    expect(memory()).toMatchObject({ phase: "turn", turn: { nickname: "Noel" }, phaseRemainingMs: MEMORY_TURN_MS });
  });

  test("with no chips after the third question, the game asks the fourth question instead", () => {
    h.start("memory");
    for (let i = 0; i < 3; i++) {
      h.ctx.host.sendMsg({ type: "host.next" });
      h.ctx.host.sendMsg({ type: "host.next" });
      expect(h.host().phase).toBe("reveal");
      expect(memory().revealTurnsNext).toBe(false);
      h.ctx.host.sendMsg({ type: "host.next" });
    }

    expect(memory()).toMatchObject({ phase: "intro", question: { index: 3 } });
  });

  test("the first and second reveals go on to the next question even with chips", () => {
    h.start("memory");
    h.ctx.host.sendMsg({ type: "host.next" });
    h.send("Noel", { type: "paced.answer", index: 0, option: 0 } as ClientMsg);
    h.ctx.host.sendMsg({ type: "host.next" });
    expect(memory()).toMatchObject({ phase: "reveal", revealTurnsNext: false });

    h.ctx.host.sendMsg({ type: "host.next" });

    expect(memory()).toMatchObject({ phase: "intro", question: { index: 1 } });
  });

  test("a pick just before the turn deadline is taken; the deadline spends the chip and passes the turn", () => {
    toMemoryTurn();
    h.ctx.clock.advance(MEMORY_TURN_MS - 1);
    confirm("Noel", 1, 0);
    expect(h.view<PlayerMemoryView>("Noel").turn).toMatchObject({ stage: "picking", step: 2 });
    const chips = memory().players.find((p) => p.nickname === "Noel")!.chips;

    h.ctx.clock.advance(1);

    expect(memory()).toMatchObject({ phase: "turn", turn: { nickname: "Holly" }, phaseRemainingMs: MEMORY_TURN_MS });
    expect(memory().players.find((p) => p.nickname === "Noel")!.chips).toBe(chips - 1);
  });

  // why: with rng () => 0 the default board puts different faces on cards 0 and 1.
  test("a second pick shows feedback for the miss time, then passes the turn", () => {
    toMemoryTurn();
    confirm("Noel", 1, 0);
    confirm("Noel", 2, 1);
    expect(memory()).toMatchObject({ phase: "feedback", feedback: { matched: false }, turn: { nickname: "Noel" } });
    expect(h.view<PlayerMemoryView>("Noel").turn).toMatchObject({ stage: "feedback", matched: false });
    expect([memory().board[0], memory().board[1]]).toEqual([expect.objectContaining({ state: "up" }), expect.objectContaining({ state: "up" })]);

    // why: 2 s is Memory Game's miss feedback time (MISS_MS in memory.ts, not exported).

    h.ctx.clock.advance(1_999);
    expect(h.host().phase).toBe("feedback");
    h.ctx.clock.advance(1);

    expect(memory()).toMatchObject({ phase: "turn", turn: { nickname: "Holly" }, feedback: null });
  });

  test("a matching pair shows feedback for the match time and clears the pair", () => {
    toMemoryTurn();
    confirm("Noel", 1, 0);
    confirm("Noel", 2, 1);
    const face = (memory().board[0] as { face: number }).face;
    // why: the miss feedback ends after 2 s (MISS_MS), handing the turn to Holly.
    h.ctx.clock.advance(2_000);
    const partner = memory().board.findIndex((_, i) => i > 0 && i !== 1 && boardFace(i) === face);
    confirm("Holly", 1, 0);
    confirm("Holly", 2, partner);
    expect(memory()).toMatchObject({ phase: "feedback", feedback: { matched: true } });

    h.ctx.clock.advance(MEMORY_MATCH_RESULT_MS - 1);
    expect(h.host().phase).toBe("feedback");
    h.ctx.clock.advance(1);

    expect(memory().board[0]).toEqual({ state: "empty" });
    expect(memory().board[partner]).toEqual({ state: "empty" });
  });

  function boardFace(position: number): number {
    // checked: face-down cards hide their face in every view, so the partner is found in the game's private layout.
    return (h.running() as unknown as { board: number[] }).board[position]!;
  }
});

describe("Showdown's reveal and asked set", () => {
  const duel = () => h.host<HostDuelState>();

  test("the reveal counts its elapsed time in the host and phone views; changing pacing does not restart it", () => {
    h.start("duel");
    h.ctx.host.sendMsg({ type: "host.next" });
    h.ctx.clock.advance(1_000);
    expect(duel().revealElapsedMs).toBe(0);
    h.ctx.host.sendMsg({ type: "host.next" });
    expect(duel()).toMatchObject({ phase: "reveal", revealElapsedMs: 0 });

    h.ctx.clock.advance(1_200);
    expect(duel().revealElapsedMs).toBe(1_200);
    expect(h.view("Noel")).toMatchObject({ revealElapsedMs: 1_200 });

    h.ctx.host.sendMsg({ type: "host.setPacing", pacing: "auto" });
    h.ctx.clock.advance(300);
    expect(duel().revealElapsedMs).toBe(1_500);

    h.ctx.clock.advance(AUTO_REVEAL_MS);
    expect(duel()).toMatchObject({ phase: "intro", revealElapsedMs: 0 });
  });

  test("a player who joins mid-game waits on the ladder: their answer is refused and the duelists alone close the question", () => {
    h.start("duel");
    const late = new HubSocket(h.ctx.hub);
    late.sendMsg({ type: "join", nickname: "Late" });
    h.ctx.host.sendMsg({ type: "host.next" });
    expect(duel().arenas.map((a) => a.duelists.map((d) => d.nickname))).toEqual([["Holly", "Ivy", "Noel"]]);

    late.sendMsg({ type: "paced.answer", index: 0, option: 0 } as ClientMsg);
    expect(duel().answeredCount).toBe(0);
    for (const n of ["Noel", "Holly", "Ivy"] as const) h.send(n, answerQuestionOne.duel(0));

    expect(duel()).toMatchObject({ phase: "reveal", answeredCount: 3 });
  });
});

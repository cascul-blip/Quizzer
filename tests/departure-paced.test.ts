import { describe, expect, test } from "bun:test";
import type { HostDuelState } from "../src/shared/modes/duel.ts";
import type { HostMemoryState, PlayerMemoryView } from "../src/shared/modes/memory.ts";
import { MEMORY_TURN_MS } from "../src/shared/modes/memory.ts";
import type { HostRacerState } from "../src/shared/modes/racer.ts";
import type { ClientMsg } from "../src/shared/protocol.ts";
import type { Reason } from "./departure-harness.ts";
import { departureHub } from "./departure-harness.ts";

// why: pins today's Departure behaviour (spec #440) in the paced modes, before the sessions own it.

const h = departureHub();

const roster = () => [...h.running().session.players.values()].map((p) => `${p.nickname}${p.connected ? "" : " (away)"}`);
const left = (reason: Reason) => (reason === "kicked" ? ["Noel", "Holly"] : ["Noel", "Holly", "Ivy (away)"]);

const answerQuestionOne: Record<"classic" | "duel" | "memory", (option: number) => ClientMsg> = {
  classic: (option) => ({ type: "answer", qIndex: 0, option }) as ClientMsg,
  duel: (option) => ({ type: "duel.answer", index: 0, option }) as ClientMsg,
  memory: (option) => ({ type: "memory.answer", index: 0, option }) as ClientMsg,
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
    h.send("Noel", { type: "memory.answer", index, option } as ClientMsg);
    h.ctx.clock.advance(100);
    h.send("Holly", { type: "memory.answer", index, option } as ClientMsg);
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

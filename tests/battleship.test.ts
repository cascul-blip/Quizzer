import { describe, expect, test } from "bun:test";
import type { BattleshipGame } from "../src/server/game/battleship.ts";
import { buildBattleshipResults } from "../src/server/game/battleship.ts";
import { battleshipMode } from "../src/server/game/battleship-entry.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import { STREAMED_COUNTDOWN_MS } from "../src/server/game/streamed-session.ts";
import {
  BATTLESHIP_FLEET_NAMES,
  battleshipBoardSize,
  coordLabel,
  countSonarTargets,
  placeFleets,
  SHIP_SPECS,
  sonarArea,
  TOTAL_FLEET_SQUARES,
} from "../src/shared/battleship-rules.ts";
import { BATTLESHIP_CORRECT_PER_MOVE, BATTLESHIP_ELIMINATED_BANNER_MS, BATTLESHIP_SONAR_DURATION_MS } from "../src/shared/modes/battleship.ts";
import { FakeClock, sampleQuiz, startContext } from "./helpers.ts";

function seededRng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(1664525, s) + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

function setup(opts: { teams?: number; players?: string[]; seed?: number } = {}) {
  const teams = opts.teams ?? 2;
  const players = opts.players ?? ["Alice", "Bob"];
  const clock = new FakeClock();
  const rng = seededRng(opts.seed ?? 42);
  let finished: BattleshipGame | null = null;
  let changes = 0;
  const quiz = sampleQuiz();
  const lobby = new Lobby(quiz, { rng });
  lobby.setMode("battleship");
  lobby.setModeSettings("battleship", { teams });
  const ids = players.map((nickname) => lobby.join(nickname).id);
  const game = battleshipMode.start(
    lobby.handoffFacts("battleship"),
    startContext({
      clock,
      rng,
      onChange: () => {
        changes++;
      },
      onFinish: (g) => {
        finished = g as BattleshipGame;
      },
    }),
  ).game;
  game.start();
  clock.advance(STREAMED_COUNTDOWN_MS);
  return { game, clock, ids, getFinished: () => finished, getChanges: () => changes };
}

function answerCorrectly(game: BattleshipGame, clock: FakeClock, playerId: string, times = 1) {
  for (let i = 0; i < times; i++) {
    const view = game.playerView(playerId)!;
    const q = view.question!;
    const full = game.questions.find((qq) => qq.text === q.text)!;
    const option = full.correct[0]!;
    const res = game.session.answer(playerId, q.seq, option);
    expect(res?.correct).toBe(true);
    clock.advance(1_500);
  }
}

function answerWrong(game: BattleshipGame, clock: FakeClock, playerId: string) {
  const view = game.playerView(playerId)!;
  const q = view.question!;
  const full = game.questions.find((qq) => qq.text === q.text)!;
  const wrong = full.options.findIndex((_, idx) => !full.correct.includes(idx));
  const res = game.session.answer(playerId, q.seq, wrong);
  expect(res?.correct).toBe(false);
  clock.advance(1_500);
}

describe("Battleship rules", () => {
  test("board scales with team count and labels coordinates", () => {
    expect(battleshipBoardSize(2)).toBe(10);
    expect(battleshipBoardSize(3)).toBe(12);
    expect(battleshipBoardSize(4)).toBe(14);
    expect(coordLabel(10, 0)).toBe("A1");
    expect(coordLabel(10, 19)).toBe("B10");
    expect(coordLabel(14, 14 * 13 + 13)).toBe("N14");
  });

  test("placeFleets places 4 non-overlapping ships per team", () => {
    for (const teams of [2, 3, 4]) {
      const ships = placeFleets(teams, seededRng(100 + teams));
      expect(ships).toHaveLength(teams * SHIP_SPECS.length);
      const occupied = new Set<number>();
      for (const ship of ships) {
        expect(ship.cells).toHaveLength(ship.length);
        for (const c of ship.cells) {
          expect(occupied.has(c)).toBe(false);
          occupied.add(c);
        }
      }
      expect(occupied.size).toBe(teams * TOTAL_FLEET_SQUARES);
    }
  });

  test("sonarArea and countSonarTargets exclude own ships and hit squares", () => {
    const ships = placeFleets(2, seededRng(7));
    const area = sonarArea(10, 0);
    expect(area).toEqual([0, 1, 10, 11]);

    const enemyShip = ships.find((s) => s.team === 1)!;
    const targetCell = enemyShip.cells[0]!;
    const scanArea = sonarArea(10, targetCell);
    const before = countSonarTargets(ships, new Set(), 0, scanArea);
    expect(before).toBeGreaterThanOrEqual(1);

    const afterHit = countSonarTargets(ships, new Set([targetCell]), 0, scanArea);
    expect(afterHit).toBe(before - 1);

    const ownShip = ships.find((s) => s.team === 0)!;
    const ownArea = [ownShip.cells[0]!];
    expect(countSonarTargets(ships, new Set(), 0, ownArea)).toBe(0);
  });
});

describe("Battleship game", () => {
  test("initializes fleets with nautical names and spawns fleets for empty teams", () => {
    const { game } = setup({ teams: 3, players: ["Alice"] });
    const host = game.hostView();
    expect(host.board.size).toBe(12);
    expect(host.teams.map((t) => t.name)).toEqual(BATTLESHIP_FLEET_NAMES.slice(0, 3));
    for (const t of host.teams) {
      expect(t.shipsRemaining).toBe(4);
      expect(t.intactSquares).toBe(TOTAL_FLEET_SQUARES);
    }
    expect(host.board.revealedShips).toBeNull();
  });

  test("earns a move every 3 correct answers and wrong answers do not reset progress", () => {
    const { game, clock, ids } = setup();
    const p0 = ids[0]!;
    answerCorrectly(game, clock, p0, 2);
    expect(game.playerView(p0)!.towardMove).toBe(2);
    expect(game.playerView(p0)!.state).toBe("question");

    answerWrong(game, clock, p0);
    expect(game.playerView(p0)!.towardMove).toBe(2);

    answerCorrectly(game, clock, p0, 1);
    const view = game.playerView(p0)!;
    expect(view.state).toBe("action");
    expect(view.towardMove).toBe(0);
    expect(view.board).not.toBeNull();
    expect(view.ownShips).toHaveLength(4);
  });

  test("torpedo rejects own ship and already-shot squares, records hits and misses", () => {
    const { game, clock, ids } = setup();
    const p0 = ids[0]!;
    const ownCell = game.ships.find((s) => s.team === 0)!.cells[0]!;
    const enemyCell = game.ships.find((s) => s.team === 1)!.cells[0]!;
    const allShipCells = new Set(game.ships.flatMap((s) => s.cells));
    const waterCell = Array.from({ length: 100 }, (_, i) => i).find((c) => !allShipCells.has(c))!;

    answerCorrectly(game, clock, p0, BATTLESHIP_CORRECT_PER_MOVE);
    expect(game.torpedo(p0, ownCell)).toBe(false);
    expect(game.torpedo(p0, waterCell)).toBe(true);
    expect(game.hostView().board.misses).toContain(waterCell);
    expect(game.playerView(p0)!.state).toBe("question");

    answerCorrectly(game, clock, p0, BATTLESHIP_CORRECT_PER_MOVE);
    expect(game.torpedo(p0, waterCell)).toBe(false);
    expect(game.torpedo(p0, enemyCell)).toBe(true);
    expect(game.hostView().board.hits).toContainEqual({ cell: enemyCell, team: 1 });
  });

  test("sonar creates a public ping that fades out after 15 seconds", () => {
    const { game, clock, ids } = setup();
    const p0 = ids[0]!;
    const enemyCell = game.ships.find((s) => s.team === 1)!.cells[0]!;

    answerCorrectly(game, clock, p0, BATTLESHIP_CORRECT_PER_MOVE);
    expect(game.sonar(p0, enemyCell)).toBe(true);

    const host = game.hostView();
    expect(host.board.sonarPings).toHaveLength(1);
    expect(host.board.sonarPings[0]!.team).toBe(0);
    expect(host.board.sonarPings[0]!.count).toBeGreaterThanOrEqual(1);
    expect(host.board.sonarPings[0]!.remainingMs).toBe(BATTLESHIP_SONAR_DURATION_MS);

    clock.advance(BATTLESHIP_SONAR_DURATION_MS);
    expect(game.hostView().board.sonarPings).toHaveLength(0);
  });

  test("sinking a team's last ship eliminates them, cancels pending moves, and ends when 1 team remains", () => {
    const { game, clock, ids } = setup({ teams: 3, players: ["Alice", "Bob", "Cara"] });
    const [p0, p1] = [ids[0]!, ids[1]!];

    answerCorrectly(game, clock, p1, BATTLESHIP_CORRECT_PER_MOVE);
    expect(game.playerView(p1)!.state).toBe("action");

    const team1Cells = game.ships.filter((s) => s.team === 1).flatMap((s) => s.cells);
    for (const cell of team1Cells) {
      answerCorrectly(game, clock, p0, BATTLESHIP_CORRECT_PER_MOVE);
      expect(game.torpedo(p0, cell)).toBe(true);
    }

    const bob = game.playerView(p1)!;
    expect(bob.eliminated).toBe(true);
    expect(bob.state).toBe("question");
    expect(bob.eliminatedBannerRemainingMs).toBe(BATTLESHIP_ELIMINATED_BANNER_MS);

    answerCorrectly(game, clock, p1, BATTLESHIP_CORRECT_PER_MOVE);
    expect(game.playerView(p1)!.state).toBe("question");

    const team2Cells = game.ships.filter((s) => s.team === 2).flatMap((s) => s.cells);
    for (const cell of team2Cells) {
      answerCorrectly(game, clock, p0, BATTLESHIP_CORRECT_PER_MOVE);
      expect(game.torpedo(p0, cell)).toBe(true);
    }

    const host = game.hostView();
    expect(host.phase).toBe("podium");
    expect(host.board.revealedShips).toHaveLength(3 * SHIP_SPECS.length);
    expect(host.teams[0]!.rank).toBe(1);
    expect(host.teams[2]!.rank).toBe(2);
    expect(host.teams[1]!.rank).toBe(3);

    const results = buildBattleshipResults(game);
    expect(results.header).toContain("Shots fired");
    expect(results.header).toContain("Ships sunk");
    expect(results.header).toContain("Sonar scans");
    expect(results.rows).toHaveLength(3);
  });

  test("validates team count settings", () => {
    expect(battleshipMode.readSettings({ teams: 4 }, { teams: 2 })).toEqual({ teams: 4 });
    expect(() => battleshipMode.readSettings({ teams: 1 }, { teams: 2 })).toThrow();
    expect(() => battleshipMode.readSettings({ teams: 5 }, { teams: 2 })).toThrow();
  });
});

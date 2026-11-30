import { describe, expect, test } from "bun:test";
import { Lobby } from "../src/server/game/lobby.ts";
import { records } from "../src/server/game/results.ts";
import type { RobotGame, RobotPlayer } from "../src/server/game/robot.ts";
import { buildRobotResults, FEEDBACK_MS, robotMode, spreadTile } from "../src/server/game/robot.ts";
import { STREAMED_COUNTDOWN_MS as COUNTDOWN_MS } from "../src/server/game/streamed-session.ts";
import {
  ROBOT_ATTACK_MS,
  ROBOT_BOARD,
  ROBOT_LIVES,
  ROBOT_MOVE_MS,
  ROBOT_QUIZ_MIN_MS,
  ROBOT_WARN_MS,
  robotInBounds,
  robotQuizMs,
  robotRing,
} from "../src/shared/modes/robot.ts";
import type { Quiz } from "../src/shared/quiz-schema.ts";
import { FakeClock, sampleQuiz, startContext } from "./helpers.ts";

function quiz(): Quiz {
  return sampleQuiz({
    questions: Array.from({ length: 5 }, (_, i) => ({
      id: `q${i}`,
      type: "multiple_choice" as const,
      text: `Question ${i}`,
      timeLimitSec: 20,
      options: ["yes", "no", "maybe"],
      correct: [0],
    })),
  });
}

function seeded(seed = 42) {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32;
}

function setup(names: string[]) {
  const clock = new FakeClock();
  let finished = 0;
  const lobby = new Lobby(quiz());
  lobby.setMode("robot");
  for (const n of names) lobby.join(n);
  const game = robotMode.start(lobby.handoffFacts("robot"), startContext({ clock, rng: seeded(), onFinish: () => finished++ })).game;
  game.start();
  clock.advance(COUNTDOWN_MS);
  expect(game.session.phase).toBe("quiz");
  return { clock, game, finished: () => finished };
}

const byName = (game: RobotGame, name: string) => [...game.session.players.values()].find((p) => p.nickname === name)!;
const tile = (p: { x: number; y: number }) => p.y * ROBOT_BOARD + p.x;

function answer(game: RobotGame, clock: FakeClock, p: RobotPlayer, right: boolean) {
  const cur = game.playerView(p.id)!.question!;
  const option = right ? cur.options.indexOf("yes") : cur.options.findIndex((option) => option !== "yes");
  expect(game.session.answer(p.id, cur.seq, option)).not.toBeNull();
  clock.advance(FEEDBACK_MS);
}

function toMove(game: RobotGame, clock: FakeClock) {
  clock.advance(game.hostView().phaseRemainingMs);
  expect(game.session.phase).toBe("move");
}

function place(game: RobotGame, p: RobotPlayer, safe: boolean) {
  for (let i = 0; i < ROBOT_BOARD * ROBOT_BOARD; i++) {
    if (robotRing(i) >= game.inset && game.marked.has(i) !== safe) {
      p.x = i % ROBOT_BOARD;
      p.y = Math.floor(i / ROBOT_BOARD);
      return;
    }
  }
}

function playRoundHitting(game: RobotGame, clock: FakeClock, hit: string[]) {
  if (game.session.phase !== "move") toMove(game, clock);
  for (const p of game.session.players.values()) if (p.outRound === null) place(game, p, !hit.includes(p.nickname));
  clock.advance(ROBOT_MOVE_MS);
  expect(game.session.phase).toBe("attack");
  clock.advance(ROBOT_ATTACK_MS);
}

describe("Robot Attack", () => {
  test("players start spread out on distinct tiles with full lives", () => {
    const { game } = setup(["A", "B", "C", "D"]);
    const tiles = new Set([...game.session.players.values()].map(tile));
    expect(tiles.size).toBe(4);
    for (const p of game.session.players.values()) expect(p.lives).toBe(ROBOT_LIVES);
    const ps = [...game.session.players.values()];
    for (const a of ps) for (const b of ps) if (a !== b) expect(Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))).toBeGreaterThanOrEqual(5);
  });

  test("spreadTile shares the least crowded tile once the board is full", () => {
    const order = Array.from({ length: ROBOT_BOARD * ROBOT_BOARD }, (_, i) => i);
    const taken = order.map((i) => ({ x: i % ROBOT_BOARD, y: Math.floor(i / ROBOT_BOARD) }));
    taken.push({ x: 0, y: 0 });
    expect(spreadTile(taken, order)).toBe(1);
  });

  test("correct answers earn movement points; wrong ones don't", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, false);
    answer(game, clock, a, true);
    expect(a.points).toBe(2);
    expect(a.correct).toBe(2);
    expect(a.wrong).toBe(1);
  });

  test("answers are only taken in the quiz phase", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    const nextQuestion = game.playerView(a.id)!.question!;
    toMove(game, clock);
    expect(game.session.answer(a.id, nextQuestion.seq, 0)).toBeNull();
    expect(game.playerView(a.id)!.question).toBeNull();
  });

  test("quiz time starts at 30 s and shrinks by 2 s a round down to 7 s", () => {
    expect([1, 2, 3, 12, 13, 30].map(robotQuizMs)).toEqual([30_000, 28_000, 26_000, 8000, 7000, 7000]);
    const { game, clock } = setup(["A", "B"]);
    expect(game.hostView().phaseDurationMs).toBe(30_000);
    playRoundHitting(game, clock, []);
    expect(game.round).toBe(2);
    expect(game.session.phase).toBe("quiz");
    expect(game.hostView().phaseDurationMs).toBe(28_000);
  });

  test("red Xs appear 5 s before the quiz ends: 3/4 of the board plus every occupied tile", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    clock.advance(robotQuizMs(1) - ROBOT_WARN_MS - 1);
    expect(game.marked.size).toBe(0);
    expect(game.hostView().marked).toEqual([]);
    clock.advance(1);
    expect(game.marked.size).toBeGreaterThanOrEqual(108);
    expect(game.marked.size).toBeLessThanOrEqual(111);
    for (const p of game.session.players.values()) expect(game.marked.has(tile(p))).toBe(true);
    expect(game.playerView(byName(game, "A").id)!.board).toBeNull();
    toMove(game, clock);
    expect(game.playerView(byName(game, "A").id)!.board!.marked.length).toBe(game.marked.size);
  });

  test("at the shortest quiz time, the Xs still appear 5 s before the end", () => {
    const { game, clock } = setup(["A", "B"]);
    while (robotQuizMs(game.round) > ROBOT_QUIZ_MIN_MS) playRoundHitting(game, clock, []);
    expect(game.session.phase).toBe("quiz");
    expect(game.marked.size).toBe(0);
    clock.advance(ROBOT_QUIZ_MIN_MS - ROBOT_WARN_MS);
    expect(game.inset).toBe(3);
    expect(game.marked.size).toBe(27);
  });

  test("moves spend points, stop at the edges and only happen in the move phase", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, true);
    answer(game, clock, a, true);
    expect(game.move(a.id, "left")).toBe(false);
    toMove(game, clock);
    a.x = 0;
    a.y = 5;
    expect(game.move(a.id, "left")).toBe(false);
    expect(a.points).toBe(3);
    expect(game.move(a.id, "right")).toBe(true);
    expect(game.move(a.id, "up")).toBe(true);
    expect(game.move(a.id, "down")).toBe(true);
    expect({ x: a.x, y: a.y, points: a.points, moves: a.moves }).toEqual({ x: 1, y: 5, points: 0, moves: 3 });
    expect(game.move(a.id, "right")).toBe(false);
    expect(game.move(a.id, "sideways" as never)).toBe(false);
  });

  test("a player still waiting out a wrong-answer penalty can move, with no ✗ covering the arrows", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, false);
    clock.advance(game.hostView().phaseRemainingMs - 1);
    const question = game.playerView(a.id)!.question!;
    expect(game.session.answer(a.id, question.seq, 1)).not.toBeNull();
    expect(game.playerView(a.id)!.feedback).toMatchObject({ remainingMs: 4000, penaltyDurationMs: 3000 });
    toMove(game, clock);
    expect(game.playerView(a.id)!.feedback).toBeNull();
    a.x = 5;
    a.y = 5;
    expect(game.move(a.id, "right")).toBe(true);
  });

  test("a player can't move onto another player's tile, and a blocked move costs nothing", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    answer(game, clock, a, true);
    answer(game, clock, a, true);
    toMove(game, clock);
    a.x = 5;
    a.y = 5;
    b.x = 6;
    b.y = 5;
    expect(game.move(a.id, "right")).toBe(false);
    expect({ x: a.x, points: a.points, moves: a.moves }).toEqual({ x: 5, points: 2, moves: 0 });
    b.y = 6;
    expect(game.move(a.id, "right")).toBe(true);
    expect(a.x).toBe(6);
  });

  test("players who are out leave the board and don't block", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    for (let i = 0; i < ROBOT_LIVES; i++) playRoundHitting(game, clock, ["B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    expect(b.outRound).not.toBeNull();
    answer(game, clock, a, true);
    toMove(game, clock);
    a.x = 5;
    a.y = 5;
    b.x = 5;
    b.y = 4;
    expect(game.move(a.id, "up")).toBe(true);
    expect(game.playerView(byName(game, "C").id)!.board!.others).toHaveLength(1);
  });

  test("leftover points are lost when the lasers fire", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, true);
    playRoundHitting(game, clock, []);
    expect(a.points).toBe(0);
  });

  test("the lasers take a life only from players on targeted tiles", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    playRoundHitting(game, clock, ["A"]);
    expect(byName(game, "A").lives).toBe(ROBOT_LIVES - 1);
    expect(byName(game, "B").lives).toBe(ROBOT_LIVES);
    expect(game.lastAttack).toEqual({ seq: 1, round: 1, hit: [byName(game, "A").id], eliminated: [] });
    expect(game.playerView(byName(game, "A").id)!.lastAttack).toEqual({ seq: 1, hit: true, eliminated: false });
    expect(game.playerView(byName(game, "B").id)!.lastAttack).toEqual({ seq: 1, hit: false, eliminated: false });
    expect(game.marked.size).toBe(0);
  });

  test("standing still gets you hit: your own tile is always targeted", () => {
    const { game, clock } = setup(["A", "B"]);
    toMove(game, clock);
    clock.advance(ROBOT_MOVE_MS);
    for (const p of game.session.players.values()) expect(p.lives).toBe(ROBOT_LIVES - 1);
  });

  test("out of lives: out of the game, can still answer for fun but not move", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    for (let i = 0; i < ROBOT_LIVES; i++) playRoundHitting(game, clock, ["A"]);
    const a = byName(game, "A");
    expect(a.lives).toBe(0);
    expect(a.outRound).toBe(3);
    expect(game.session.phase).toBe("quiz");
    answer(game, clock, a, true);
    expect(a.correct).toBe(1);
    expect(a.points).toBe(0);
    toMove(game, clock);
    a.points = 5;
    expect(game.move(a.id, "up")).toBe(false);
    expect(game.move(a.id, "down")).toBe(false);
  });

  test("the last player standing wins", () => {
    const { game, clock, finished } = setup(["A", "B", "C"]);
    for (let i = 0; i < ROBOT_LIVES; i++) playRoundHitting(game, clock, ["A", "B"]);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    const s = game.hostView().standings!;
    expect(s.map((x) => [x.nickname, x.rank])).toEqual([
      ["C", 1],
      ["A", 2],
      ["B", 2],
    ]);
    expect(game.playerView(byName(game, "C").id)!.result).toMatchObject({ rank: 1, won: true, outRound: null });
    expect(game.playerView(byName(game, "A").id)!.result).toMatchObject({ rank: 2, won: false, outRound: 3 });
  });

  test("everyone left knocked out by the same blast shares the win", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    playRoundHitting(game, clock, ["C"]);
    playRoundHitting(game, clock, ["C"]);
    playRoundHitting(game, clock, ["C"]);
    expect(byName(game, "C").outRound).toBe(3);
    for (let i = 0; i < ROBOT_LIVES; i++) playRoundHitting(game, clock, ["A", "B"]);
    expect(game.session.phase).toBe("podium");
    const ranks = Object.fromEntries(game.hostView().standings!.map((s) => [s.nickname, s.rank]));
    expect(ranks).toEqual({ A: 1, B: 1, C: 3 });
  });

  test("a solo game runs until its player is out", () => {
    const { game, clock } = setup(["Solo"]);
    playRoundHitting(game, clock, []);
    playRoundHitting(game, clock, ["Solo"]);
    expect(game.session.phase).toBe("quiz");
    playRoundHitting(game, clock, ["Solo"]);
    playRoundHitting(game, clock, ["Solo"]);
    expect(game.session.phase).toBe("podium");
    expect(game.hostView().standings![0]).toMatchObject({ nickname: "Solo", rank: 1, outRound: 4 });
  });

  test("host ends early: survivors rank by lives left", () => {
    const { game, clock, finished } = setup(["A", "B", "C"]);
    playRoundHitting(game, clock, ["A"]);
    game.session.end();
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    expect(game.hostView().standings!.map((s) => [s.nickname, s.rank])).toEqual([
      ["B", 1],
      ["C", 1],
      ["A", 3],
    ]);
    const view = game.hostView();
    expect(view.standings).toHaveLength(3);
    expect(view.phase).toBe("podium");
  });

  test("late joiners get full lives, a question, and an X on their tile if the targets are up", () => {
    const { game, clock } = setup(["A", "B"]);
    clock.advance(robotQuizMs(1) - ROBOT_WARN_MS);
    const late = game.session.join("Late");
    expect(late.lives).toBe(ROBOT_LIVES);
    expect(game.playerView(late.id)!.question).not.toBeNull();
    expect(game.marked.has(tile(late))).toBe(true);
    toMove(game, clock);
    const later = game.session.join("Later");
    expect(game.marked.has(tile(later))).toBe(false);
  });

  test("every 4th round the outer ring is targeted, and 1/4 of the board inside it stays safe", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    for (let r = 1; r <= 3; r++) {
      toMove(game, clock);
      expect(game.collapsing.size).toBe(0);
      expect(game.hostView().collapsing).toEqual([]);
      playRoundHitting(game, clock, []);
    }
    expect(game.round).toBe(4);
    toMove(game, clock);
    expect(game.inset).toBe(0);
    expect(game.collapsing.size).toBe(44);
    for (const i of game.collapsing) {
      expect(robotRing(i)).toBe(0);
      expect(game.marked.has(i)).toBe(true);
    }
    expect(game.marked.size).toBe(44 + 75);
    const view = game.playerView(byName(game, "A").id)!.board!;
    expect(view.inset).toBe(0);
    expect(view.collapsing.length).toBe(44);
  });

  test("a player left on the destroyed ring loses a life and lands on the closest free tile", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    for (let r = 1; r <= 3; r++) playRoundHitting(game, clock, []);
    toMove(game, clock);
    const [a, b, c] = [byName(game, "A"), byName(game, "B"), byName(game, "C")];
    place(game, c, true);
    Object.assign(a, { x: 0, y: 5 });
    Object.assign(b, { x: 0, y: 6 });
    game.marked.delete(tile({ x: 1, y: 5 }));
    const safeAt = { x: c.x, y: c.y };
    clock.advance(ROBOT_MOVE_MS);
    expect(game.session.phase).toBe("attack");
    expect(game.inset).toBe(1);
    expect(game.lastAttack!.hit.sort()).toEqual([a.id, b.id].sort());
    expect([a.lives, b.lives, c.lives]).toEqual([ROBOT_LIVES - 1, ROBOT_LIVES - 1, ROBOT_LIVES]);
    expect({ x: a.x, y: a.y }).toEqual({ x: 1, y: 5 });
    expect({ x: b.x, y: b.y }).toEqual({ x: 1, y: 6 });
    expect({ x: c.x, y: c.y }).toEqual(safeAt);
    // why: the ring stays in the views through the attack, for the collapse animation.
    expect(game.hostView().collapsing.length).toBe(44);
    expect(game.hostView().inset).toBe(1);
    clock.advance(ROBOT_ATTACK_MS);
    expect(game.collapsing.size).toBe(0);
  });

  test("a player knocked out on the ring is not moved", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    for (let r = 1; r <= 3; r++) playRoundHitting(game, clock, []);
    toMove(game, clock);
    const a = byName(game, "A");
    for (const p of game.session.players.values()) place(game, p, true);
    Object.assign(a, { x: 0, y: 0, lives: 1 });
    clock.advance(ROBOT_MOVE_MS);
    expect(a.outRound).toBe(4);
    expect({ x: a.x, y: a.y }).toEqual({ x: 0, y: 0 });
  });

  test("after a ring is gone, moves stop at the new edge and late joiners start inside it", () => {
    const { game, clock } = setup(["A", "B"]);
    for (let r = 1; r <= 4; r++) playRoundHitting(game, clock, []);
    expect(game.inset).toBe(1);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, true);
    toMove(game, clock);
    Object.assign(a, { x: 1, y: 5 });
    expect(game.move(a.id, "left")).toBe(false);
    expect(game.move(a.id, "right")).toBe(true);
    for (let i = 0; i < 20; i++) {
      const late = game.session.join(`Late${i}`);
      expect(robotInBounds(late.x, late.y, 1)).toBe(true);
    }
  });

  test("the board stops shrinking at 2×2, with one tile in four still safe", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    for (let r = 1; r <= 20; r++) playRoundHitting(game, clock, []);
    expect(game.inset).toBe(5);
    expect(a.lives).toBe(ROBOT_LIVES);
    for (let r = 21; r <= 24; r++) {
      toMove(game, clock);
      expect(game.collapsing.size).toBe(0);
      expect(game.marked.size).toBe(3);
      expect(game.marked.has(tile(a))).toBe(true);
      playRoundHitting(game, clock, []);
    }
    expect(game.inset).toBe(5);
  });

  test("play begins when the 3 s countdown ends: the quiz phase opens and every player gets a question", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("robot");
    const { id } = lobby.join("A");
    const game = robotMode.start(lobby.handoffFacts("robot"), startContext({ clock, rng: seeded() })).game;
    game.start();
    expect(game.hostView()).toMatchObject({ phase: "countdown", phaseRemainingMs: COUNTDOWN_MS, round: 0 });
    expect(game.playerView(id)!.question).toBeNull();
    clock.advance(COUNTDOWN_MS - 1);
    expect(game.playerView(id)).toMatchObject({ phase: "countdown", phaseRemainingMs: 1, question: null });
    clock.advance(1);
    expect(game.hostView()).toMatchObject({ phase: "quiz", round: 1, phaseRemainingMs: robotQuizMs(1) });
    expect(game.playerView(id)!.question).not.toBeNull();
  });

  test("a player who joins during the countdown gets a question when play begins; one who joins later gets one on joining", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("robot");
    lobby.join("A");
    const game = robotMode.start(lobby.handoffFacts("robot"), startContext({ clock, rng: seeded() })).game;
    game.start();
    const early = game.session.join("Early");
    expect(game.playerView(early.id)!.question).toBeNull();
    clock.advance(COUNTDOWN_MS);
    expect(game.playerView(early.id)!.question).not.toBeNull();
    const late = game.session.join("Late");
    expect(game.playerView(late.id)!.question).not.toBeNull();
  });

  test("the round warning comes 5 s before the quiz ends, as a broadcast with the targets in the host view", () => {
    const clock = new FakeClock();
    let changes = 0;
    const lobby = new Lobby(quiz());
    lobby.setMode("robot");
    lobby.join("A");
    lobby.join("B");
    const game = robotMode.start(lobby.handoffFacts("robot"), startContext({ clock, rng: seeded(), onChange: () => changes++ })).game;
    game.start();
    clock.advance(COUNTDOWN_MS + robotQuizMs(1) - ROBOT_WARN_MS - 1);
    const before = changes;
    expect(game.hostView()).toMatchObject({ phase: "quiz", marked: [], phaseRemainingMs: ROBOT_WARN_MS + 1 });
    clock.advance(1);
    expect(changes).toBe(before + 1);
    expect(game.hostView().phase).toBe("quiz");
    expect(game.hostView().marked.length).toBeGreaterThan(0);
    clock.advance(ROBOT_WARN_MS);
    expect(game.hostView().phase).toBe("move");
  });

  test("the views show each phase's full duration and its time left", () => {
    const { game, clock } = setup(["A", "B"]);
    const id = byName(game, "A").id;
    expect(game.hostView()).toMatchObject({ phase: "quiz", phaseDurationMs: robotQuizMs(1), phaseRemainingMs: robotQuizMs(1) });
    clock.advance(robotQuizMs(1));
    expect(game.hostView()).toMatchObject({ phase: "move", phaseDurationMs: ROBOT_MOVE_MS, phaseRemainingMs: ROBOT_MOVE_MS });
    expect(game.playerView(id)).toMatchObject({ phase: "move", phaseRemainingMs: ROBOT_MOVE_MS });
    clock.advance(ROBOT_MOVE_MS);
    expect(game.hostView()).toMatchObject({ phase: "attack", phaseDurationMs: ROBOT_ATTACK_MS, phaseRemainingMs: ROBOT_ATTACK_MS });
    clock.advance(ROBOT_ATTACK_MS);
    expect(game.hostView()).toMatchObject({ phase: "quiz", round: 2, phaseDurationMs: robotQuizMs(2), phaseRemainingMs: robotQuizMs(2) });
  });

  test("kick removes the player", () => {
    const { game } = setup(["A", "B"]);
    expect(game.session.kick(byName(game, "A").id)?.nickname).toBe("A");
    expect(game.session.players.size).toBe(1);
  });

  test("results sheet lists standings", () => {
    const { game, clock } = setup(["A", "B"]);
    answer(game, clock, byName(game, "A"), true);
    for (let i = 0; i < ROBOT_LIVES; i++) playRoundHitting(game, clock, ["B"]);
    const rows = records(buildRobotResults(game));
    expect(rows).toEqual([
      { Rank: 1, Nickname: "A", Status: "Winner", "Lives left": 3, "Rounds survived": 3, Correct: 1, Wrong: 0, "Accuracy %": 100, Moves: 0, "Laser hits": 0 },
      {
        Rank: 2,
        Nickname: "B",
        Status: "Out in round 3",
        "Lives left": 0,
        "Rounds survived": 2,
        Correct: 0,
        Wrong: 0,
        "Accuracy %": "",
        Moves: 0,
        "Laser hits": 3,
      },
    ]);
  });
});

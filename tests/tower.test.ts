import { describe, expect, test } from "bun:test";
import { Lobby } from "../src/server/game/lobby.ts";
import { STREAMED_COUNTDOWN_MS as COUNTDOWN_MS } from "../src/server/game/streamed-session.ts";
import type { TowerGame, TowerPlayer } from "../src/server/game/tower.ts";
import {
  buildTowerResults,
  DROP_COOLDOWN_MS,
  FEEDBACK_MS,
  MONSTER_AT,
  SWEEP_MIN_MS,
  SWEEP_START_MS,
  SWEEP_STEP_MS,
  sweepMsFor,
  towerMode,
} from "../src/server/game/tower.ts";
import type { Quiz } from "../src/shared/quiz-schema.ts";
import { FakeClock, sampleQuiz, startContext } from "./helpers.ts";

function allYesQuiz(): Quiz {
  return sampleQuiz({
    questions: Array.from({ length: 6 }, (_, i) => ({
      id: `q${i}`,
      type: "multiple_choice" as const,
      text: `Question ${i}`,
      timeLimitSec: 20,
      options: ["yes", "no", "maybe", "never"],
      correct: [0],
    })),
  });
}

function setup(
  names: string[],
  opts: { teams?: number; minutes?: number; shuffleAnswers?: boolean; monster?: boolean; protect?: boolean; rng?: () => number } = {},
) {
  const clock = new FakeClock();
  let finished = 0;
  const lobby = new Lobby(allYesQuiz());
  lobby.setMode("tower");
  lobby.setModeSettings("tower", { teams: opts.teams ?? 2, minutes: opts.minutes ?? 5, monster: opts.monster ?? false });
  if (opts.shuffleAnswers) lobby.setShuffle({ questions: false, answers: true });
  if (opts.protect !== undefined) lobby.setProtect(opts.protect);
  for (const n of names) lobby.join(n);
  const game = towerMode.start(lobby.handoffFacts("tower"), startContext({ clock, rng: opts.rng, onFinish: () => finished++ })).game;
  return { clock, game, lobby, finished: () => finished };
}

function play(names: string[], opts?: Parameters<typeof setup>[1]) {
  const s = setup(names, opts);
  s.game.start();
  s.clock.advance(COUNTDOWN_MS);
  expect(s.game.session.phase).toBe("playing");
  return s;
}

const byName = (game: TowerGame, name: string) => [...game.session.players.values()].find((p) => p.nickname === name)!;

function answer(game: TowerGame, clock: FakeClock, p: TowerPlayer, right: boolean) {
  const cur = game.playerView(p.id)!.question!;
  const option = right ? cur.options.indexOf("yes") : cur.options.findIndex((option) => option !== "yes");
  expect(game.session.answer(p.id, cur.seq, option)).not.toBeNull();
  clock.advance(FEEDBACK_MS);
}

describe("Lobby handoff", () => {
  test("themes survive lobby edits and are shared by host and players", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(allYesQuiz());
    lobby.setMode("tower");
    const player = lobby.join("Builder");
    expect(lobby.settings.tower.theme).toBe("christmas");
    for (const theme of ["classic", "christmas"] as const) {
      lobby.setModeSettings("tower", { teams: 2, minutes: 5, theme });
      lobby.setModeSettings("tower", { teams: 3, minutes: 3 });
      expect(lobby.settings.tower.theme).toBe(theme);
      const game = towerMode.start(lobby.handoffFacts("tower"), startContext({ clock })).game;
      expect(game.hostView().theme).toBe(theme);
      expect(game.playerView(player.id)?.theme).toBe(theme);
      game.start();
      clock.advance(COUNTDOWN_MS);
      expect(game.playerView(player.id)?.theme).toBe(theme);
      game.session.end();
      expect(game.hostView().theme).toBe(theme);
    }
    const previous = { ...lobby.settings.tower };
    expect(() => lobby.setModeSettings("tower", { teams: 2, minutes: 5, theme: "invalid" as never })).toThrow("Unknown tower theme");
    expect(lobby.settings.tower).toEqual(previous);
  });

  test("lobby previews teams round-robin by join order and players keep their identity", () => {
    const { lobby, game } = setup(["A", "B", "C", "D", "E"], { teams: 3 });
    const preview = lobby.hostView().teams!;
    expect(preview.map((t) => [t.name, t.members.map((m) => m.nickname)])).toEqual([
      ["Red", ["A", "D"]],
      ["Blue", ["B", "E"]],
      ["Yellow", ["C"]],
    ]);
    const a = lobby.players.get([...lobby.players.keys()][0]!)!;
    const pv = lobby.playerView(a.id);
    expect(pv.kind === "lobby" && pv.team?.name).toBe("Red");
    expect(game.session.byToken(a.token)?.id).toBe(a.id);
    expect([...game.session.players.values()].map((p) => [p.nickname, p.team])).toEqual([
      ["A", 0],
      ["B", 1],
      ["C", 2],
      ["D", 0],
      ["E", 1],
    ]);
  });

  test("changing the team count re-previews; settings are validated", () => {
    const { lobby } = setup(["A", "B", "C"], { teams: 2 });
    lobby.setModeSettings("tower", { teams: 1, minutes: 3 });
    expect(lobby.hostView().teams!.map((t) => t.members.length)).toEqual([3]);
    expect(() => lobby.setModeSettings("tower", { teams: 7, minutes: 3 })).toThrow();
    expect(() => lobby.setModeSettings("tower", { teams: 0, minutes: 3 })).toThrow();
    expect(() => lobby.setModeSettings("tower", { teams: 2, minutes: 4 })).toThrow();
    expect(lobby.hostView().teams).toHaveLength(1);
    lobby.setMode("classic");
    expect(lobby.hostView().teams).toBeNull();
  });

  test("lobby teams are kept, and a player with no lobby team goes to team 0", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(allYesQuiz());
    lobby.setMode("tower");
    lobby.setModeSettings("tower", { teams: 3, minutes: 5, monster: false });
    for (const n of ["A", "B", "C"]) lobby.join(n);
    const facts = lobby.handoffFacts("tower");
    const [a, b] = [...lobby.players.keys()];
    const game = towerMode.start(
      {
        ...facts,
        teams: new Map([
          [a!, 2],
          [b!, 1],
        ]),
      },
      startContext({ clock }),
    ).game;
    expect([...game.session.players.values()].map((p) => [p.nickname, p.team])).toEqual([
      ["A", 2],
      ["B", 1],
      ["C", 0],
    ]);
  });

  test("a late joiner on equally small teams goes to the lowest index", () => {
    const { game } = play(["A", "B", "C", "D"], { teams: 3 });
    game.session.kick(byName(game, "A").id);
    game.session.kick(byName(game, "B").id);
    expect(game.session.join("Late").team).toBe(1);
  });

  test("a disconnected player still counts toward their team's size", () => {
    const { game } = play(["A", "B", "C", "D"], { teams: 2 });
    game.session.setConnected(byName(game, "B").id, false);
    game.session.setConnected(byName(game, "D").id, false);
    game.session.kick(byName(game, "C").id);
    expect(game.session.join("Late").team).toBe(0);
  });

  test("late joiners go to the smallest team", () => {
    const { game, clock } = play(["A", "B", "C"], { teams: 3 });
    game.session.kick(byName(game, "B").id);
    expect(game.session.join("Late").team).toBe(1);
    expect(game.session.join("Later").team).toBe(0);
    expect(game.playerView(byName(game, "Late").id)!.question).not.toBeNull();
    clock.advance(1);
  });
});

describe("questions", () => {
  test("nothing can be answered during the countdown", () => {
    const { game, clock } = setup(["A"]);
    game.start();
    const a = byName(game, "A");
    expect(game.playerView(a.id)!.question).toBeNull();
    clock.advance(COUNTDOWN_MS);
    expect(game.playerView(a.id)!.question).not.toBeNull();
  });

  test("each player answers at their own pace", () => {
    const { game, clock } = play(["Fast", "Idle"]);
    const fast = byName(game, "Fast");
    const idle = byName(game, "Idle");
    const idleSeq = game.playerView(idle.id)!.question!.seq;
    for (let i = 0; i < 3; i++) answer(game, clock, fast, true);
    expect(fast.correct).toBe(3);
    expect(game.playerView(fast.id)!.question!.seq).toBe(4);
    expect(game.playerView(idle.id)!.question!.seq).toBe(idleSeq);
    expect(idle.correct + idle.wrong).toBe(0);
  });

  test("a correct answer earns a block, a wrong one doesn't; both show a 1 s flash", () => {
    const { game, clock } = play(["A"]);
    const a = byName(game, "A");
    const seq = game.playerView(a.id)!.question!.seq;
    expect(game.session.answer(a.id, seq, 0)).not.toBeNull();
    expect(a.blocksHeld).toBe(1);
    const v = game.playerView(a.id)!;
    expect(v.feedback).toEqual({ seq, correct: true, remainingMs: 1000, answers: [], penaltyDurationMs: 0 });
    expect(v.question!.seq).toBe(seq + 1);
    expect(game.session.answer(a.id, game.playerView(a.id)!.question!.seq, 0)).toBeNull();
    clock.advance(FEEDBACK_MS);
    expect(game.playerView(a.id)!.feedback).toBeNull();
    answer(game, clock, a, false);
    expect(a.blocksHeld).toBe(1);
    expect(a.wrong).toBe(1);
  });

  test("a wrong answer's feedback names the correct answer (even when positions are shuffled)", () => {
    const { game } = play(["A"], { shuffleAnswers: true });
    const a = byName(game, "A");
    const cur = game.playerView(a.id)!.question!;
    const wrong = cur.options.findIndex((o) => o !== "yes");
    game.session.answer(a.id, cur.seq, wrong);
    expect(game.playerView(a.id)!.feedback).toMatchObject({ correct: false, answers: ["yes"] });
  });

  test("answer positions can be shuffled per player and stay scoreable", () => {
    const { game, clock } = play(["A", "B"], { shuffleAnswers: true });
    const a = byName(game, "A");
    const positions = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const cur = game.playerView(a.id)!.question!;
      positions.add(cur.options.indexOf("yes"));
      answer(game, clock, a, i % 2 === 0);
      if (a.state === "build") break;
    }
    expect(positions.size).toBeGreaterThan(1);
  });
});

describe("building", () => {
  function toBuild(game: TowerGame, clock: FakeClock, p: TowerPlayer) {
    for (let i = 0; i < 4; i++) answer(game, clock, p, true);
    expect(p.state).toBe("build");
    expect(p.blocksHeld).toBe(4);
  }

  test("the 4th correct answer switches to build mode; no questions while building", () => {
    const { game, clock } = play(["A"]);
    const a = byName(game, "A");
    for (let i = 0; i < 3; i++) answer(game, clock, a, true);
    expect(a.state).toBe("question");
    const cur = game.playerView(a.id)!.question!;
    game.session.answer(a.id, cur.seq, cur.options.indexOf("yes"));
    expect(a.state).toBe("build");
    clock.advance(999);
    expect(game.drop(a.id, 2)).toBeNull();
    clock.advance(1);
    const v = game.playerView(a.id)!;
    expect(v.question).toBeNull();
    expect(v.build).toEqual({ columns: [0, 0, 0], floors: 0, sweepDurationMs: SWEEP_START_MS, wait: { activityKey: 4, remainingMs: 0 } });
    expect(game.session.answer(a.id, cur.seq + 1, 0)).toBeNull();
    expect(game.drop(a.id, 2)).toBe(true);
  });

  test("zones 1–3 land in the left/center/right columns, 0 and 4 miss; floors = full rows", () => {
    const { game, clock } = play(["A", "B"], { teams: 1 });
    const a = byName(game, "A");
    toBuild(game, clock, a);
    const drops = [1, 2, 0, 3];
    const landed = drops.map((z) => {
      const r = game.drop(a.id, z);
      clock.advance(DROP_COOLDOWN_MS);
      return r;
    });
    expect(landed).toEqual([true, true, false, true]);
    expect(game.teams[0]!.columns).toEqual([1, 1, 1]);
    expect(a).toMatchObject({ placed: 3, missed: 1, blocksHeld: 0, state: "question" });
    expect(game.hostView().teams[0]).toMatchObject({ floors: 1, placed: 3 });

    const b = byName(game, "B");
    toBuild(game, clock, b);
    for (const z of [1, 1, 1, 4]) {
      game.drop(b.id, z);
      clock.advance(DROP_COOLDOWN_MS);
    }
    expect(game.teams[0]!.columns).toEqual([4, 1, 1]);
    expect(game.hostView().teams[0]).toMatchObject({ floors: 1, placed: 6 });
  });

  test("drops are rate-limited and validated", () => {
    const { game, clock } = play(["A"]);
    const a = byName(game, "A");
    expect(game.drop(a.id, 2)).toBeNull();
    toBuild(game, clock, a);
    expect(game.drop(a.id, 5)).toBeNull();
    expect(game.drop(a.id, 1.5)).toBeNull();
    expect(game.drop(a.id, 2)).toBe(true);
    expect(game.drop(a.id, 2)).toBeNull();
    clock.advance(DROP_COOLDOWN_MS);
    expect(game.drop(a.id, 2)).toBe(true);
  });

  test("the block sweeps faster as the tower gets taller", () => {
    expect(sweepMsFor(0)).toBe(SWEEP_START_MS);
    expect(sweepMsFor(3)).toBe(SWEEP_START_MS - 3 * SWEEP_STEP_MS);
    expect(sweepMsFor(100)).toBe(SWEEP_MIN_MS);
  });
});

describe("end of game", () => {
  test("the timer ends the game; teams rank by floors then blocks; awards", () => {
    const { game, clock, finished } = play(["A", "B", "C"], { teams: 3, minutes: 2 });
    game.teams[0]!.columns = [2, 2, 2];
    game.teams[1]!.columns = [3, 2, 4];
    game.teams[2]!.columns = [5, 0, 5];
    answer(game, clock, byName(game, "A"), true);
    answer(game, clock, byName(game, "B"), true);
    byName(game, "C").placed = 3;
    clock.advance(120_000 - 2 * 1000 - 1);
    expect(game.session.phase).toBe("playing");
    expect(game.hostView().remainingMs).toBe(1);
    clock.advance(1);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    expect(game.rankedTeams().map((t) => [t.name, t.rank])).toEqual([
      ["Blue", 1],
      ["Red", 2],
      ["Yellow", 3],
    ]);
    expect(game.hostView().awards).toEqual({
      mostCorrect: { value: 1, nicknames: ["A", "B"] },
      masterBuilder: { value: 3, nicknames: ["C"] },
    });
    const b = game.playerView(byName(game, "B").id)!;
    expect(b.result).toEqual({ teamRank: 1, teamCount: 3, floors: 2, placed: 9, awards: ["Most correct answers"] });
    expect(() => game.session.join("Late")).toThrow(/finished/);
  });

  test("identical towers share a rank; end() stops early", () => {
    const { game, finished } = play(["A", "B"], { teams: 2 });
    game.session.end();
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    expect(game.rankedTeams().map((t) => t.rank)).toEqual([1, 1]);
    expect(game.hostView().awards).toEqual({ mostCorrect: null, masterBuilder: null });
  });

  test("results sheet", () => {
    const { game, clock } = play(["Ann", "=Bob"], { teams: 1 });
    const ann = byName(game, "Ann");
    answer(game, clock, ann, true);
    answer(game, clock, ann, false);
    game.session.end();
    const results = buildTowerResults(game);
    expect(results.header).toEqual([
      "Team",
      "Team rank",
      "Team floors",
      "Team blocks",
      "Nickname",
      "Correct",
      "Wrong",
      "Accuracy %",
      "Blocks placed",
      "Blocks missed",
      "Monster hatched",
    ]);
    expect(results.rows).toEqual([
      ["Red", 1, 0, 0, "Ann", 1, 1, 50, 0, 0, 0],
      ["Red", 1, 0, 0, "=Bob", 0, 0, "", 0, 0, 0],
    ]);
  });
});

test("results sheet Team and Team rank follow each player's team's Podium place", () => {
  const { game } = play(["A", "B", "C"], { teams: 2 });
  game.teams[1]!.columns = [1, 1, 1];
  game.session.end();
  expect(buildTowerResults(game).rows.map((r) => [r[0], r[1], r[4]])).toEqual([
    ["Blue", 1, "B"],
    ["Red", 2, "A"],
    ["Red", 2, "C"],
  ]);
});

test("kick and reconnect keep the remaining players' state", () => {
  const { game, clock } = play(["A", "B"]);
  const a = byName(game, "A");
  answer(game, clock, a, true);
  game.session.setConnected(a.id, false);
  game.session.setConnected(a.id, true);
  expect(game.session.byToken(a.token)!.blocksHeld).toBe(1);
  const b = byName(game, "B");
  game.session.kick(b.id);
  expect(game.session.byToken(b.token)).toBeNull();
  expect(game.playerView(b.id)).toBeNull();
});

describe("monster", () => {
  function dropInto(game: TowerGame, clock: FakeClock, p: TowerPlayer, zones: number[]) {
    for (const z of zones) {
      p.state = "build";
      p.blocksHeld = Math.max(p.blocksHeld, 1);
      expect(game.drop(p.id, z)).not.toBeNull();
      clock.advance(DROP_COOLDOWN_MS);
    }
  }

  const egg = (game: TowerGame, team: number) => game.egg?.cells[team] ?? null;

  test("eggs are announced 4 times per game, evenly spaced; none without the setting or with one team", () => {
    const { game, clock } = play(["A", "B"], { minutes: 3, monster: true, rng: () => 0 });
    expect(game.hostView().nextMonsterRemainingMs).toBe(36_000);
    clock.advance(36_000 - 1);
    expect(game.egg).toBeNull();
    clock.advance(1);
    expect(game.egg!.cells).toEqual([
      { col: 0, row: 3 },
      { col: 0, row: 3 },
    ]);
    expect(game.hostView().nextMonsterRemainingMs).toBe(36_000);
    const first = game.egg!.seq;
    clock.advance(36_000);
    expect(game.egg!.seq).toBe(first);
    expect(game.hostView().nextMonsterRemainingMs).toBe(36_000);
    clock.advance(36_000);
    expect(game.hostView().nextMonsterRemainingMs).toBe(36_000);
    clock.advance(36_000);
    expect(game.egg!.seq).toBe(first);
    expect(game.hostView().nextMonsterRemainingMs).toBeNull();
    for (const p of game.session.players.values()) {
      expect(game.playerView(p.id)!.monsterEvent).toMatchObject({ kind: "egg" });
      expect(game.playerView(p.id)!.egg).toEqual({ seq: first, col: 0, row: 3 });
    }

    const off = play(["A", "B"], { minutes: 3, monster: false });
    off.clock.advance(3 * 60_000);
    expect(off.game.egg).toBeNull();
    const solo = play(["A"], { teams: 1, minutes: 3, monster: true });
    expect(solo.game.hostView().monster).toBe(false);
    solo.clock.advance(2 * 60_000);
    expect(solo.game.egg).toBeNull();
    expect(MONSTER_AT).toEqual([1 / 5, 2 / 5, 3 / 5, 4 / 5]);
  });

  test("each tower's egg is 4 levels above its highest full floor, never on a placed block", () => {
    const { game, clock } = play(["A", "B", "C"], { teams: 3, minutes: 3, monster: true, rng: () => 0 });
    game.teams[0]!.columns = [10, 10, 10];
    game.teams[1]!.columns = [8, 9, 8];
    game.teams[2]!.columns = [20, 5, 13];
    clock.advance(60_000);
    expect(egg(game, 0)).toEqual({ col: 0, row: 13 });
    expect(egg(game, 1)).toEqual({ col: 0, row: 11 });
    expect(egg(game, 2)).toEqual({ col: 1, row: 8 });
    for (const r of [0, 0.34, 0.67, 0.99]) {
      const g = play(["A", "B"], { minutes: 3, monster: true, rng: () => r });
      g.game.teams[0]!.columns = [9, 3, 12];
      g.game.teams[1]!.columns = [2, 2, 2];
      g.clock.advance(60_000);
      const cell = egg(g.game, 0)!;
      expect(cell.row).toBe(6);
      expect(g.game.teams[0]!.columns[cell.col]).toBeLessThanOrEqual(cell.row);
    }
  });

  test("first block on its own egg hatches it; the tallest OTHER tower loses 2 floors", () => {
    const { game, clock } = play(["Red1", "Blue1", "Yellow1"], { teams: 3, minutes: 3, monster: true, rng: () => 0.5 });
    const [red, blue, yellow] = game.teams;
    red!.columns = [1, 1, 1];
    blue!.columns = [4, 4, 5];
    yellow!.columns = [3, 3, 3];
    clock.advance(60_000);
    expect(egg(game, 0)).toEqual({ col: 1, row: 4 });

    const r = byName(game, "Red1");
    red!.columns = [1, 4, 1];
    dropInto(game, clock, r, [3, 2]);
    expect(game.egg).toBeNull();
    expect(r.hatched).toBe(1);
    expect(game.lastAttack).toMatchObject({ byTeam: 0, byNickname: "Red1", target: 1, before: [4, 4, 5], after: [2, 2, 2] });
    expect(blue!.columns).toEqual([2, 2, 2]);
    expect(red!.columns).toEqual([1, 5, 2]);
    expect(game.playerView(r.id)!.monsterEvent).toMatchObject({ kind: "hatched", byTeam: "Red", target: "Blue" });
    expect(game.playerView(byName(game, "Blue1").id)!.monsterEvent).toMatchObject({ kind: "smashed" });
    expect(game.playerView(byName(game, "Yellow1").id)!.monsterEvent).toBeNull();
  });

  test("a block on another team's egg position does nothing; ties go to the lower team; small towers drop to 0", () => {
    const { game, clock } = play(["A", "B", "C"], { teams: 3, minutes: 3, monster: true, rng: () => 0 });
    game.teams[0]!.columns = [5, 5, 5];
    game.teams[1]!.columns = [1, 1, 1];
    game.teams[2]!.columns = [1, 1, 1];
    clock.advance(60_000);
    game.teams[1]!.columns = [8, 1, 1];
    dropInto(game, clock, byName(game, "B"), [1]);
    expect(game.egg).not.toBeNull();
    game.teams[0]!.columns = [8, 5, 5];
    dropInto(game, clock, byName(game, "A"), [1]);
    expect(game.lastAttack).toMatchObject({ byTeam: 0, target: 1, after: [0, 0, 0] });
    expect(game.teams[2]!.columns).toEqual([1, 1, 1]);
  });

  test("a block in the egg's column below the egg doesn't hatch it; ending the game clears everything", () => {
    const { game, clock } = play(["A", "B"], { minutes: 3, monster: true, rng: () => 0.99 });
    clock.advance(60_000);
    expect(egg(game, 0)).toEqual({ col: 2, row: 3 });
    dropInto(game, clock, byName(game, "A"), [3, 3]);
    expect(game.egg).not.toBeNull();
    game.session.end();
    expect(game.egg).toBeNull();
    expect(game.hostView().nextMonsterRemainingMs).toBeNull();
    clock.advance(10 * 60_000);
    expect(game.lastAttack).toBeNull();
  });
});

describe("Streamed pins (#498)", () => {
  test("play begins when the countdown ends: phase, time left and the first question", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(allYesQuiz());
    lobby.setMode("tower");
    lobby.setModeSettings("tower", { teams: 2, minutes: 3, monster: false });
    const a = lobby.join("A");
    const game = towerMode.start(lobby.handoffFacts("tower"), startContext({ clock })).game;
    game.start();
    expect(game.playerView(a.id)).toMatchObject({ phase: "countdown", remainingMs: COUNTDOWN_MS, question: null, feedback: null, build: null });
    expect(game.hostView()).toMatchObject({ phase: "countdown", remainingMs: COUNTDOWN_MS, nextMonsterRemainingMs: null });
    clock.advance(COUNTDOWN_MS - 1);
    expect(game.playerView(a.id)).toMatchObject({ phase: "countdown", remainingMs: 1, question: null });
    clock.advance(1);
    const v = game.playerView(a.id)!;
    expect(v).toMatchObject({ phase: "playing", remainingMs: 3 * 60_000, feedback: null });
    expect(v.question!.seq).toBe(1);
    expect(game.hostView().remainingMs).toBe(3 * 60_000);
  });

  test("a player who joins during the countdown gets their first question when play begins; a later joiner on joining", () => {
    const { game, clock } = setup(["A"]);
    game.start();
    const early = game.session.join("Early");
    expect(game.playerView(early.id)!.question).toBeNull();
    clock.advance(COUNTDOWN_MS);
    expect(game.playerView(early.id)!.question!.seq).toBe(1);
    const late = game.session.join("Late");
    expect(game.playerView(late.id)!.question!.seq).toBe(1);
  });

  test("the next monster announcement's time left counts down with the clock", () => {
    const { game, clock } = play(["A", "B"], { minutes: 3, monster: true, rng: () => 0 });
    clock.advance(10_000);
    expect(game.hostView().nextMonsterRemainingMs).toBe(26_000);
    clock.advance(26_000);
    expect(game.hostView().nextMonsterRemainingMs).toBe(36_000);
    clock.advance(36_000 * 3);
    expect(game.hostView().nextMonsterRemainingMs).toBeNull();
    game.session.end();
    expect(game.hostView().nextMonsterRemainingMs).toBeNull();
  });

  test("building hides the question fragment and shows the After-answer wait counting down", () => {
    const { game, clock } = play(["A"]);
    const a = byName(game, "A");
    for (let i = 0; i < 3; i++) answer(game, clock, a, true);
    const cur = game.playerView(a.id)!.question!;
    game.session.answer(a.id, cur.seq, cur.options.indexOf("yes"));
    let v = game.playerView(a.id)!;
    expect(v.question).toBeNull();
    expect(v.feedback).toBeNull();
    expect(v.build!.wait).toEqual({ activityKey: cur.seq, remainingMs: FEEDBACK_MS });
    clock.advance(400);
    expect(game.playerView(a.id)!.build!.wait).toEqual({ activityKey: cur.seq, remainingMs: FEEDBACK_MS - 400 });
    clock.advance(FEEDBACK_MS);
    for (let i = 0; i < 4; i++) {
      expect(game.drop(a.id, 2)).toBe(true);
      clock.advance(DROP_COOLDOWN_MS);
    }
    v = game.playerView(a.id)!;
    expect(v.build).toBeNull();
    expect(v.question!.seq).toBe(cur.seq + 1);
    expect(v.feedback).toBeNull();
  });
});

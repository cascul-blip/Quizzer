import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { Lobby } from "../src/server/game/lobby.ts";
import { records } from "../src/server/game/results.ts";
import type { SiegeGame, SiegeMonster, SiegePlayer } from "../src/server/game/siege.ts";
import { buildSiegeResults, FEEDBACK_MS, SIEGE_NO_GOLD, siegeMode } from "../src/server/game/siege.ts";
import { siegeRecordsPath } from "../src/server/paths.ts";
import { loadSiegeRecord, saveSiegeRecord } from "../src/server/siege-records.ts";
import type { SiegeRecord } from "../src/shared/modes/siege.ts";
import { siegeWords } from "../src/shared/modes/siege.ts";
import type { Quiz } from "../src/shared/quiz-schema.ts";
import type { SiegeWaves } from "../src/shared/siege-rules.ts";
import {
  SIEGE_BREAK_MS,
  SIEGE_COUNTDOWN_MS,
  SIEGE_DEFENDERS,
  SIEGE_ENDING_MS,
  SIEGE_GIANT_WAIT_MS,
  SIEGE_GOLD_PER_CORRECT,
  SIEGE_HEARTS,
  SIEGE_MONSTERS,
  SIEGE_OPENING_MS,
  SIEGE_START_GOLD,
  SIEGE_TICK_MS,
  SIEGE_WARNING_MS,
  siegeBaseBudget,
  siegeClassSizeFactor,
  siegeDefenderGold,
  siegeGiantPace,
  siegeGiants,
  siegeMaxEntering,
  siegeMonsterHealth,
  siegeNextScale,
  siegeSpawnWindowMs,
  siegeTargetScale,
  siegeUpgradeCost,
  siegeWaveBudget,
  siegeWaveStrength,
} from "../src/shared/siege-rules.ts";
import type { SeasonTheme } from "../src/shared/themed-modes.ts";
import { FakeClock, sampleQuiz, startContext, tempDir } from "./helpers.ts";

function quiz(count = 5): Quiz {
  return sampleQuiz({
    questions: Array.from({ length: count }, (_, i) => ({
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

const NAMES = ["Ana", "Ben", "Cal", "Dee", "Eve", "Fay"];

/** why: Endless reads its record from the data dir the hub passes in. */
function recordDir(lobby: Lobby, record: SiegeRecord): string {
  const { dir, cleanup } = tempDir();
  afterEach(cleanup);
  saveSiegeRecord(dir, lobby.quizId, record);
  return dir;
}

function setup({ players = 3, waves = 5 as SiegeWaves, protect = false, seed = 42, theme = "classic" as SeasonTheme } = {}) {
  const clock = new FakeClock();
  let finished = 0;
  const lobby = new Lobby(quiz(), { protect });
  lobby.setMode("siege");
  lobby.setModeSettings("siege", { waves, theme });
  for (const n of NAMES.slice(0, players)) lobby.join(n);
  const game = siegeMode.start(lobby.handoffFacts("siege"), startContext({ clock, rng: seeded(seed), onFinish: () => finished++ })).game;
  game.start();
  clock.advance(SIEGE_COUNTDOWN_MS);
  expect(game.session.phase).toBe("build");
  return { clock, game, finished: () => finished };
}

function quietWave(opts: Parameters<typeof setup>[0] = {}) {
  const s = setup(opts);
  s.clock.advance(SIEGE_OPENING_MS);
  expect(s.game.session.phase).toBe("wave");
  s.game.battlefield.pending = [];
  return s;
}

const withTwelveHealth = (m: SiegeMonster) => Object.assign(m, { health: 12, maxHealth: 12 });

const byName = (game: SiegeGame, name: string) => [...game.session.players.values()].find((p) => p.nickname === name)!;
const fund = (game: SiegeGame, gold = 1000) => {
  for (const p of game.session.players.values()) p.gold = gold;
};

function answer(game: SiegeGame, clock: FakeClock, p: SiegePlayer, right: boolean) {
  const cur = game.playerView(p.id)!.question!;
  const option = right ? cur.options.indexOf("yes") : cur.options.findIndex((option) => option !== "yes");
  expect(game.session.answer(p.id, cur.seq, option)).not.toBeNull();
  clock.advance(FEEDBACK_MS);
}

describe("rules", () => {
  test("budget, class size factor and the giants", () => {
    expect(siegeBaseBudget(1)).toBe(6);
    expect(siegeBaseBudget(5)).toBe(18);
    expect(siegeBaseBudget(10)).toBe(33);
    expect(siegeBaseBudget(11)).toBe(37);
    expect(siegeBaseBudget(12)).toBe(41);
    expect(siegeClassSizeFactor(1)).toBe(0.7);
    expect(siegeClassSizeFactor(3)).toBe(0.9);
    expect(siegeClassSizeFactor(6)).toBe(1.2);
    expect(siegeClassSizeFactor(20)).toBe(1.4);
    expect(siegeWaveBudget(1, 3, 100)).toBe(5);
    expect(siegeWaveBudget(3, 6, 130)).toBe(19);
    expect(siegeWaveBudget(1, 0, 70)).toBe(3);
    expect([1, 2, 3, 4, 5, 6, 9, 10].map((w) => siegeGiants(w, false))).toEqual([0, 0, 0, 0, 1, 0, 0, 1]);
    expect([5, 10, 15, 20, 21].map((w) => siegeGiants(w, true))).toEqual([1, 1, 2, 2, 0]);
    expect(siegeSpawnWindowMs(1)).toBe(30_000);
    expect(siegeSpawnWindowMs(2)).toBe(29_000);
    expect(siegeSpawnWindowMs(11)).toBe(20_000);
    expect(siegeSpawnWindowMs(50)).toBe(20_000);
  });

  test("monsters get 10% tougher every wave, and from wave 5 a lane takes 3 monsters coming on at once", () => {
    expect(siegeMonsterHealth("goblin", 1, 3)).toBe(3);
    expect(siegeMonsterHealth("goblin", 6, 3)).toBe(5);
    expect(siegeMonsterHealth("goblin", 11, 3)).toBe(6);
    expect(siegeMonsterHealth("troll", 3, 3)).toBe(14);
    expect(siegeMonsterHealth("troll", 10, 3)).toBe(23);
    expect(siegeMonsterHealth("giant", 1, 4)).toBe(60);
    expect(siegeMonsterHealth("giant", 5, 4)).toBe(84);
    expect([1, 4, 5, 20].map(siegeMaxEntering)).toEqual([2, 2, 3, 3]);
  });

  test("the adaptive scale: 70% to 130%, at most 20 points per wave, kept without answers", () => {
    expect(siegeTargetScale(0.2)).toBe(70);
    expect(siegeTargetScale(0.4)).toBe(70);
    expect(siegeTargetScale(0.65)).toBe(100);
    expect(siegeTargetScale(0.9)).toBe(130);
    expect(siegeTargetScale(1)).toBe(130);
    expect(siegeNextScale(100, 10, 10)).toBe(120);
    expect(siegeNextScale(120, 10, 10)).toBe(130);
    expect(siegeNextScale(100, 0, 10)).toBe(80);
    expect(siegeNextScale(80, 0, 10)).toBe(70);
    expect(siegeNextScale(100, 13, 20)).toBe(100);
    expect(siegeNextScale(110, 0, 0)).toBe(110);
  });

  test("a strong board's boost: r² over par, +0.35 a wave at most, none after hearts were lost, 4× at most", () => {
    expect(siegeDefenderGold("archer", 3, 4, 4)).toBe(250);
    expect(siegeDefenderGold("knight", 2, 8, 16)).toBe(87.5);
    expect(siegeDefenderGold("wall", 1, 0, 15)).toBe(0);
    const GOLD_PER_BUDGET_POINT = 60;
    expect(siegeWaveStrength(10, 10 * GOLD_PER_BUDGET_POINT)).toEqual({ boost: 1, budget: 10, toughness: 1 });
    expect(siegeWaveStrength(10, 0, 3)).toEqual({ boost: 1, budget: 10, toughness: 1 });
    expect(siegeWaveStrength(10, 2 * 10 * GOLD_PER_BUDGET_POINT)).toEqual({ boost: 1.35, budget: 11, toughness: 1.23 });
    expect(siegeWaveStrength(10, 2 * 10 * GOLD_PER_BUDGET_POINT, 2, false).boost).toBe(2);
    expect(siegeWaveStrength(10, 2 * 10 * GOLD_PER_BUDGET_POINT, 3.9)).toEqual({ boost: 4, budget: 15, toughness: 2.64 });
    expect(siegeWaveStrength(10, 6000, 4).boost).toBe(4);
    expect(siegeWaveStrength(10, 900, 3).boost).toBe(2.25);
    expect(siegeGiantPace(1)).toBe(1);
    expect(siegeGiantPace(2.5)).toBe(1.5);
    expect(siegeGiantPace(4)).toBe(2);
  });

  test("prices: each upgrade costs more, none past Lv 3", () => {
    expect(SIEGE_DEFENDERS.archer.cost).toEqual([50, 75, 125]);
    expect(SIEGE_DEFENDERS.knight.cost).toEqual([75, 100, 150]);
    expect(SIEGE_DEFENDERS.wall.cost).toEqual([50, 50, 100]);
    expect(siegeUpgradeCost("archer", 1)).toBe(75);
    expect(siegeUpgradeCost("archer", 2)).toBe(125);
    expect(siegeUpgradeCost("archer", 3)).toBeNull();
  });
});

describe("when play begins", () => {
  test("the countdown shows its time left and deals no questions; play begins at its end with the build phase's opening time", () => {
    const clock = new FakeClock();
    let changes = 0;
    const lobby = new Lobby(quiz());
    lobby.setMode("siege");
    lobby.join("Ana");
    const game = siegeMode.start(lobby.handoffFacts("siege"), startContext({ clock, rng: seeded(), onChange: () => changes++ })).game;
    game.start();
    const ana = byName(game, "Ana");
    expect(game.playerView(ana.id)!).toMatchObject({
      phase: "countdown",
      phaseRemainingMs: SIEGE_COUNTDOWN_MS,
      phaseDurationMs: SIEGE_COUNTDOWN_MS,
      question: null,
    });
    expect(game.hostView()).toMatchObject({ phase: "countdown", phaseRemainingMs: SIEGE_COUNTDOWN_MS, phaseDurationMs: SIEGE_COUNTDOWN_MS });
    clock.advance(SIEGE_COUNTDOWN_MS - 1);
    expect(game.playerView(ana.id)!).toMatchObject({ phase: "countdown", phaseRemainingMs: 1, question: null });
    const before = changes;
    clock.advance(1);
    expect(changes).toBeGreaterThan(before);
    expect(game.playerView(ana.id)!).toMatchObject({ phase: "build", phaseRemainingMs: SIEGE_OPENING_MS, phaseDurationMs: SIEGE_OPENING_MS });
    expect(game.playerView(ana.id)!.question).not.toBeNull();
    expect(game.hostView()).toMatchObject({ phase: "build", phaseRemainingMs: SIEGE_OPENING_MS, phaseDurationMs: SIEGE_OPENING_MS });
  });

  test("phase durations shown: the opening build, a wave with no time left, then the break before the next wave", () => {
    const { game, clock } = setup({ players: 1 });
    const ana = byName(game, "Ana");
    clock.advance(1000);
    expect(game.playerView(ana.id)!).toMatchObject({ phase: "build", phaseRemainingMs: SIEGE_OPENING_MS - 1000, phaseDurationMs: SIEGE_OPENING_MS });
    clock.advance(SIEGE_OPENING_MS - 1000);
    game.battlefield.pending = [];
    expect(game.playerView(ana.id)!).toMatchObject({ phase: "wave", phaseRemainingMs: 0 });
    expect(game.hostView()).toMatchObject({ phase: "wave", phaseRemainingMs: 0 });
    clock.advance(SIEGE_TICK_MS);
    expect(game.playerView(ana.id)!).toMatchObject({ phase: "build", phaseRemainingMs: SIEGE_BREAK_MS, phaseDurationMs: SIEGE_BREAK_MS, wave: 2 });
    expect(game.hostView()).toMatchObject({ phase: "build", phaseRemainingMs: SIEGE_BREAK_MS, phaseDurationMs: SIEGE_BREAK_MS });
  });

  test("a player who joins during the countdown gets their first question when play begins, not on joining", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("siege");
    lobby.join("Ana");
    const game = siegeMode.start(lobby.handoffFacts("siege"), startContext({ clock, rng: seeded() })).game;
    game.start();
    const zed = game.session.join("Zed");
    expect(game.playerView(zed.id)!.question).toBeNull();
    clock.advance(SIEGE_COUNTDOWN_MS);
    expect(game.playerView(zed.id)!.question).not.toBeNull();
  });

  test("a player who joins during the opening build gets a question on joining", () => {
    const { game } = setup({ players: 1 });
    const zed = game.session.join("Zed");
    expect(game.playerView(zed.id)!.question).not.toBeNull();
  });
});

describe("gold and building", () => {
  test("every player has their own purse, and only their own correct answers add to it", () => {
    const { game, clock } = setup();
    const ana = byName(game, "Ana");
    const ben = byName(game, "Ben");
    expect(ana.gold).toBe(SIEGE_START_GOLD);
    answer(game, clock, ana, true);
    expect(ana.gold).toBe(SIEGE_START_GOLD + SIEGE_GOLD_PER_CORRECT);
    expect(ben.gold).toBe(SIEGE_START_GOLD);
    answer(game, clock, ana, false);
    expect(ana.gold).toBe(SIEGE_START_GOLD + SIEGE_GOLD_PER_CORRECT);
    expect(ana.goldEarned).toBe(25);
    expect(ana.correct).toBe(1);
    expect(ana.wrong).toBe(1);
  });

  test("answers are only taken while playing, not during the countdown", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("siege");
    lobby.join("Ana");
    const game = siegeMode.start(lobby.handoffFacts("siege"), startContext({ clock, rng: seeded() })).game;
    game.start();
    const ana = byName(game, "Ana");
    expect(game.playerView(ana.id)!.question).toBeNull();
    expect(game.place(ana.id, "archer", 0, 1)).not.toBeNull();
    clock.advance(SIEGE_COUNTDOWN_MS);
    expect(game.playerView(ana.id)!.question).not.toBeNull();
  });

  test("placing and upgrading spend the player's own gold; upgrades add the extra health to what is left", () => {
    const { game, clock } = setup();
    const ana = byName(game, "Ana");
    const ben = byName(game, "Ben");
    answer(game, clock, ana, true);
    expect(game.place(ana.id, "knight", 2, 3)).toBeNull();
    expect(ana.gold).toBe(0);
    expect(ben.gold).toBe(50);
    for (let i = 0; i < 2; i++) answer(game, clock, ben, true);
    expect(ben.gold).toBe(100);
    const knight = game.battlefield.defenderAt(2, 3)!;
    knight.health = 4;
    expect(game.upgrade(ben.id, 2, 3)).toBeNull();
    expect(knight.level).toBe(2);
    expect(knight.maxHealth).toBe(16);
    expect(knight.health).toBe(10);
    expect(ben.gold).toBe(0);
    expect(game.upgrade(ben.id, 2, 3)).toBe(SIEGE_NO_GOLD);
    ben.gold = 1000;
    expect(game.upgrade(ben.id, 2, 3)).toBeNull();
    expect(knight.level).toBe(3);
    expect(game.upgrade(ben.id, 2, 3)).toBe("Already at max level.");
    expect(ben.gold).toBe(850);
    expect(ana.goldSpent).toBe(75);
    expect(ben.goldSpent).toBe(250);
    expect(ben.upgrades).toBe(2);
    expect(ana.placed.knight).toBe(1);
    expect(ana.lastPlaced).toBe("knight");
    expect(game.events.map((e) => `${e.nickname} ${e.text}`)).toEqual([
      "Ana placed a knight",
      "Ben upgraded a knight to Lv 2",
      "Ben upgraded a knight to Lv 3",
    ]);
  });

  test("a player can't spend someone else's gold", () => {
    const { game } = setup();
    const ana = byName(game, "Ana");
    const ben = byName(game, "Ben");
    ana.gold = 1000;
    ben.gold = 40;
    expect(game.place(ben.id, "wall", 1, 1)).toBe(SIEGE_NO_GOLD);
    expect(game.place(ana.id, "archer", 0, 1)).toBeNull();
    expect(game.upgrade(ben.id, 0, 1)).toBe(SIEGE_NO_GOLD);
    expect(ana.gold).toBe(950);
    expect(ben.gold).toBe(40);
    expect(game.battlefield.defenders).toHaveLength(1);
  });

  test("taken squares, monster squares, the entry square and bad input are refused", () => {
    const { game } = setup();
    const ana = byName(game, "Ana").id;
    fund(game);
    expect(game.place(ana, "wall", 0, 4)).toBeNull();
    expect(game.place(ana, "archer", 0, 4)).toBe("That square is taken.");
    expect(game.place(ana, "archer", 0, 8)).toBe("You can't build on that square.");
    expect(game.place(ana, "archer", 0, 0)).toBe("You can't build on that square.");
    expect(game.place(ana, "archer", 5, 1)).toBe("You can't build on that square.");
    expect(game.place(ana, "archer", 1.5, 1)).toBe("You can't build on that square.");
    expect(game.place(ana, "catapult", 1, 1)).toBe("Unknown defender.");
    game.battlefield.spawn("goblin", 3, 6);
    expect(game.place(ana, "wall", 3, 6)).toBe("A monster is standing there.");
    expect(game.place(ana, "wall", 3, 5)).toBeNull();
    expect(game.upgrade(ana, 4, 4)).toBe("That defender is gone.");
  });
});

describe("the battle", () => {
  test("battle ticks only push the projector, unless something the phones show changed", () => {
    const clock = new FakeClock();
    let changes = 0;
    let ticks = 0;
    const lobby = new Lobby(quiz());
    lobby.setMode("siege");
    lobby.setModeSettings("siege", { waves: 5, theme: "classic" });
    for (const n of NAMES.slice(0, 3)) lobby.join(n);
    const game = siegeMode.start(lobby.handoffFacts("siege"), startContext({ clock, rng: seeded(), onChange: () => changes++, onTick: () => ticks++ })).game;
    game.start();
    clock.advance(SIEGE_COUNTDOWN_MS + SIEGE_OPENING_MS);
    expect(game.session.phase).toBe("wave");
    game.battlefield.pending = [];
    fund(game);
    game.place(byName(game, "Ana").id, "archer", 1, 1);
    withTwelveHealth(game.battlefield.spawn("goblin", 1, 9));
    const [c0, t0] = [changes, ticks];
    const ARCHER_SHOT_INTERVAL_MS = 1500;
    clock.advance(2 * ARCHER_SHOT_INTERVAL_MS);
    expect(ticks - t0).toBeGreaterThanOrEqual(2);
    expect(changes - c0).toBe(0);
    const hearts = game.hearts;
    game.battlefield.spawn("goblin", 3, 0.6);
    for (let i = 0; i < 100 && game.hearts === hearts; i++) clock.advance(SIEGE_TICK_MS);
    expect(game.hearts).toBeLessThan(hearts);
    expect(changes - c0).toBeGreaterThan(0);
  });

  test("a monster stops at the first defender in its way, attacks it, and walks on once it is destroyed", () => {
    const { game, clock } = quietWave();
    game.place(byName(game, "Ana").id, "wall", 0, 5);
    const wall = game.battlefield.defenderAt(0, 5)!;
    const goblin = game.battlefield.spawn("goblin", 0);
    clock.advance(4000);
    expect(goblin.x).toBeCloseTo(6, 5);
    expect(goblin.state).toBe("attack");
    clock.advance(3000);
    expect(wall.health).toBe(12);
    clock.advance(12_000);
    expect(game.battlefield.defenderAt(0, 5)).toBeUndefined();
    clock.advance(SIEGE_TICK_MS * 2);
    expect(goblin.state).toBe("walk");
    expect(goblin.x).toBeLessThan(6);
  });

  test("archers shoot the nearest monster ahead every 1.5 s, every 1 s at Lv 2, and 2 arrows at Lv 3", () => {
    const { game, clock } = quietWave();
    const ana = byName(game, "Ana");
    fund(game);
    game.place(ana.id, "archer", 1, 1);
    const far = withTwelveHealth(game.battlefield.spawn("goblin", 1, 8));
    const near = withTwelveHealth(game.battlefield.spawn("goblin", 1, 6));
    clock.advance(SIEGE_TICK_MS);
    expect(near.health).toBe(11);
    expect(far.health).toBe(12);
    clock.advance(1400);
    expect(near.health).toBe(11);
    clock.advance(100);
    expect(near.health).toBe(10);
    game.upgrade(ana.id, 1, 1);
    clock.advance(1500);
    expect(near.health).toBe(9);
    clock.advance(1000);
    expect(near.health).toBe(8);
    game.upgrade(ana.id, 1, 1);
    clock.advance(1000);
    expect(near.health).toBe(6);
    expect(game.battlefield.shots.length).toBeGreaterThanOrEqual(5);
  });

  test("an archer's second arrow goes to the next monster when the first one falls", () => {
    const { game, clock } = quietWave();
    const ana = byName(game, "Ana");
    fund(game);
    game.place(ana.id, "archer", 1, 1);
    game.upgrade(ana.id, 1, 1);
    game.upgrade(ana.id, 1, 1);
    const near = game.battlefield.spawn("wolf", 1, 7);
    near.health = 1;
    const far = withTwelveHealth(game.battlefield.spawn("goblin", 1, 8));
    clock.advance(SIEGE_TICK_MS);
    expect(game.battlefield.monsters).not.toContain(near);
    expect(far.health).toBe(11);
    expect(ana.defeated).toBe(1);
    expect(ana.archerKills).toBe(1);
  });

  test("trolls are armored: arrows do half damage, knights full damage", () => {
    const { game, clock } = quietWave();
    const ana = byName(game, "Ana");
    fund(game);
    game.place(ana.id, "archer", 0, 1);
    game.place(ana.id, "knight", 1, 3);
    const shot = game.battlefield.spawn("troll", 0, 8);
    const struck = game.battlefield.spawn("troll", 1, 4);
    clock.advance(SIEGE_TICK_MS);
    expect(shot.health).toBe(11.5);
    expect(struck.health).toBe(10);
  });

  test("monsters that come on in later waves are tougher", () => {
    const { game, clock } = quietWave();
    game.battlefield.spawn("troll", 4);
    clock.advance(SIEGE_TICK_MS);
    game.wave = 4;
    expect(game.battlefield.spawn("goblin", 0).maxHealth).toBe(4);
    expect(game.battlefield.spawn("troll", 1).maxHealth).toBe(16);
  });

  test("knights strike the monster in front of them; Lv 3 hits harder", () => {
    const { game, clock } = quietWave();
    const ana = byName(game, "Ana");
    fund(game);
    game.place(ana.id, "knight", 2, 3);
    const troll = game.battlefield.spawn("troll", 2, 4);
    clock.advance(SIEGE_TICK_MS);
    expect(troll.health).toBe(10);
    clock.advance(1000);
    expect(troll.health).toBe(8);
    game.upgrade(ana.id, 2, 3);
    game.upgrade(ana.id, 2, 3);
    clock.advance(1000);
    expect(troll.health).toBe(5);
  });

  test("a stone wall with spikes hurts whatever hits it", () => {
    const { game, clock } = quietWave();
    const ana = byName(game, "Ana");
    fund(game);
    game.place(ana.id, "wall", 0, 3);
    game.upgrade(ana.id, 0, 3);
    game.upgrade(ana.id, 0, 3);
    const wall = game.battlefield.defenderAt(0, 3)!;
    expect(wall.maxHealth).toBe(25);
    const goblin = game.battlefield.spawn("goblin", 0, 4);
    clock.advance(1000 + SIEGE_TICK_MS);
    expect(wall.health).toBe(24);
    expect(goblin.health).toBe(2);
    clock.advance(2000);
    expect(game.battlefield.monsters).not.toContain(goblin);
    expect(ana.defeated).toBe(1);
    expect(ana.archerKills).toBe(0);
  });

  test("the wolf leaps over the first stone wall in its lane, and only the first", () => {
    const { game, clock } = quietWave();
    const ana = byName(game, "Ana");
    fund(game);
    game.place(ana.id, "wall", 4, 6);
    game.place(ana.id, "wall", 4, 3);
    const wolf = game.battlefield.spawn("wolf", 4);
    clock.advance(1000);
    expect(wolf.state).toBe("leap");
    clock.advance(1000);
    expect(wolf.x).toBeLessThan(6);
    clock.advance(2000);
    expect(wolf.x).toBeCloseTo(4, 5);
    expect(wolf.state).toBe("attack");
    expect(game.battlefield.defenderAt(4, 6)!.health).toBe(15);
    expect(game.battlefield.defenderAt(4, 3)!.health).toBe(14);
    clock.advance(1000);
    expect(game.battlefield.defenderAt(4, 3)!.health).toBe(13);
  });

  test("the wolf doesn't leap a knight, and takes two strikes to fall", () => {
    const { game, clock } = quietWave();
    fund(game);
    game.place(byName(game, "Ana").id, "knight", 4, 6);
    const wolf = game.battlefield.spawn("wolf", 4);
    clock.advance(1100);
    expect(wolf.state).toBe("attack");
    expect(wolf.x).toBeCloseTo(7, 5);
    expect(wolf.health).toBe(1);
    clock.advance(500);
    expect(game.battlefield.monsters).not.toContain(wolf);
  });

  test("a wolf leaping the wall next to the castle lands on the castle wall", () => {
    const { game, clock } = quietWave();
    game.place(byName(game, "Ana").id, "wall", 2, 1);
    game.battlefield.spawn("wolf", 2, 2);
    clock.advance(SIEGE_TICK_MS * 12);
    expect(game.hearts).toBe(SIEGE_HEARTS - 1);
  });

  test("trolls do triple damage to stone walls, normal damage to others", () => {
    const { game, clock } = quietWave();
    fund(game);
    const ana = byName(game, "Ana").id;
    game.place(ana, "wall", 0, 4);
    game.place(ana, "knight", 1, 4);
    game.battlefield.spawn("troll", 0, 5);
    game.battlefield.spawn("troll", 1, 5);
    clock.advance(1000 + SIEGE_TICK_MS);
    expect(game.battlefield.defenderAt(0, 4)!.health).toBe(15 - 6);
    expect(game.battlefield.defenderAt(1, 4)!.health).toBe(10 - 2);
  });

  test("the giant waits 3 s with a horn, then stomps: 6 to the defender in front, 2 to the squares above and below", () => {
    const { game, clock } = quietWave({ players: 4 });
    fund(game);
    const ana = byName(game, "Ana").id;
    game.place(ana, "wall", 2, 6);
    game.place(ana, "knight", 1, 6);
    game.place(ana, "archer", 3, 6);
    game.place(ana, "archer", 4, 6);
    const seq = game.battlefield.giantSeq;
    const giant = game.battlefield.spawn("giant", 2, 7);
    expect(giant.maxHealth).toBe(40 + 5 * 4);
    expect(game.battlefield.giantSeq).toBe(seq + 1);
    expect(game.battlefield.alert?.kind).toBe("giant");
    expect(game.hostView().giant).toEqual({ lane: 2, ms: SIEGE_GIANT_WAIT_MS });
    clock.advance(SIEGE_GIANT_WAIT_MS - SIEGE_TICK_MS);
    expect(giant.state).toBe("wait");
    expect(giant.x).toBe(7);
    clock.advance(SIEGE_TICK_MS * 2);
    expect(giant.state).toBe("attack");
    clock.advance(3000);
    expect(game.battlefield.defenderAt(2, 6)!.health).toBe(15 - 6);
    expect(game.battlefield.defenderAt(1, 6)!.health).toBe(10 - 2);
    expect(game.battlefield.defenderAt(3, 6)!.health).toBe(4 - 2);
    expect(game.battlefield.defenderAt(4, 6)!.health).toBe(4);
  });

  test("monsters that reach the wall take hearts and are gone: goblin and wolf 1, troll 2, giant 5", () => {
    const { game, clock } = quietWave();
    const before = game.battlefield.wallHitSeq;
    game.battlefield.spawn("goblin", 0, 1);
    game.battlefield.spawn("wolf", 1, 1);
    game.battlefield.spawn("troll", 2, 1);
    game.battlefield.spawn("giant", 3, 1).waitUntil = 0;
    clock.advance(2500);
    expect(game.battlefield.monsters).toHaveLength(0);
    expect(game.hearts).toBe(SIEGE_HEARTS - 9);
    expect(game.battlefield.wallHitSeq).toBe(before + 4);
    expect(game.battlefield.fallen.filter((f) => f.reachedWall)).toHaveLength(4);
    expect(game.waveLog[0]!.heartsLost).toBe(9);
  });

  test("a lane is in danger while a monster is within 2 squares of the wall", () => {
    const { game, clock } = quietWave();
    game.battlefield.spawn("troll", 3, 3);
    clock.advance(SIEGE_TICK_MS);
    expect(game.battlefield.danger).toEqual([]);
    clock.advance(2000);
    expect(game.battlefield.danger).toEqual([3]);
    expect(game.hostView().danger).toEqual([3]);
    expect(game.playerView(byName(game, "Ana").id)!.danger).toEqual([3]);
  });
});

describe("waves", () => {
  test("a giant at double pace walks a square in half the time and swings twice as often", () => {
    const { game, clock } = quietWave();
    game.battlefield.giantPace = 2;
    fund(game);
    game.place(byName(game, "Ana").id, "wall", 0, 5);
    const g = game.battlefield.spawn("giant", 0, 7);
    clock.advance(SIEGE_GIANT_WAIT_MS);
    clock.advance(SIEGE_MONSTERS.giant.squareMs / 2);
    expect(g.x).toBeCloseTo(6, 1);
    expect(g.state).toBe("attack");
    clock.advance(SIEGE_MONSTERS.giant.hitIntervalMs);
    expect(g.attackSeq).toBe(2);
  });

  test("a board far above par makes the wave tougher (not the giant), and the boost holds after a wave that cost hearts", () => {
    const { game, clock } = setup();
    fund(game);
    clock.advance(SIEGE_OPENING_MS);
    const first = game.waveLog[0]!;
    expect(first.defense).toBe(3000);
    expect(first.boost).toBe(1.35);
    expect(first.budget).toBe(siegeWaveStrength(siegeWaveBudget(1, 3, 100), 3000).budget);
    expect(game.battlefield.spawn("goblin", 0).health).toBe(Math.round(siegeMonsterHealth("goblin", 1, 3) * first.toughness));
    const giant = game.battlefield.spawn("giant", 1);
    expect(giant.health).toBe(siegeMonsterHealth("giant", 1, 3));
    expect(giant.pace).toBe(siegeGiantPace(1.35));
    expect(game.battlefield.spawn("troll", 2).pace).toBe(1);
    game.battlefield.pending = [];
    game.battlefield.monsters = [];
    game.battlefield.spawn("goblin", 0, 1);
    for (let i = 0; i < 100 && game.session.phase === "wave"; i++) clock.advance(SIEGE_TICK_MS);
    expect(first.heartsLost).toBe(1);
    clock.advance(SIEGE_BREAK_MS);
    expect(game.waveLog[1]!.boost).toBe(1.35);
    game.battlefield.pending = [];
    game.battlefield.monsters = [];
    clock.advance(SIEGE_TICK_MS);
    clock.advance(SIEGE_BREAK_MS);
    expect(game.waveLog[2]!.boost).toBe(1.7);
  });

  test("warning arrows show 2 s before a monster comes on, and wave 1 is goblins only", () => {
    const { game, clock } = setup({ players: 6 });
    clock.advance(SIEGE_OPENING_MS);
    expect(game.wave).toBe(1);
    expect(game.battlefield.pending.every((s) => s.type === "goblin")).toBe(true);
    const first = game.battlefield.pending[0]!;
    expect(first.at - clock.now()).toBeGreaterThanOrEqual(SIEGE_WARNING_MS);
    clock.advance(first.at - clock.now() - SIEGE_WARNING_MS + SIEGE_TICK_MS);
    const warning = game.hostView().warnings;
    expect(warning.length).toBeGreaterThan(0);
    expect(warning[0]!.ms).toBeLessThanOrEqual(SIEGE_WARNING_MS);
    clock.advance(SIEGE_WARNING_MS);
    expect(game.battlefield.monsters.length).toBeGreaterThan(0);
  });

  test("the wave make-up: wolves from wave 2, trolls from wave 3, a giant on top of the budget in wave 5", () => {
    const { game } = setup();
    for (let i = 0; i < 20; i++) {
      expect(game.battlefield.planWave(1, 20).every((s) => s.type === "goblin")).toBe(true);
      expect(game.battlefield.planWave(2, 20).some((s) => s.type === "troll" || s.type === "giant")).toBe(false);
      expect(game.battlefield.planWave(4, 20).some((s) => s.type === "giant")).toBe(false);
    }
    expect(
      Array.from({ length: 20 }, () => game.battlefield.planWave(2, 20))
        .flat()
        .some((s) => s.type === "wolf"),
    ).toBe(true);
    expect(
      Array.from({ length: 20 }, () => game.battlefield.planWave(3, 20))
        .flat()
        .some((s) => s.type === "troll"),
    ).toBe(true);
    const five = game.battlefield.planWave(5, 3);
    expect(five.filter((s) => s.type === "giant")).toHaveLength(1);
    expect(five[five.length - 1]!.type).toBe("giant");
    expect(five.filter((s) => s.type !== "giant").length).toBeGreaterThan(0);
  });

  test("the plan spends the budget at the monster costs and keeps goblin groups at 2–3", () => {
    const { game } = setup();
    for (let i = 0; i < 20; i++) {
      const plan = game.battlefield.planWave(4, 17);
      const cost = { goblin: 1, wolf: 2, troll: 4, giant: 0 };
      expect(plan.reduce((n, s) => n + cost[s.type], 0)).toBe(17);
      const groups = new Map<number, number>();
      for (const s of plan) if (s.type === "goblin") groups.set(s.group, (groups.get(s.group) ?? 0) + 1);
      for (const size of groups.values()) expect(size).toBeLessThanOrEqual(3);
    }
  });

  test("Endless brings 2 giants in different lanes from wave 15 on", () => {
    const { game, clock } = setup({ waves: "endless" });
    expect(game.battlefield.planWave(10, 5).filter((s) => s.type === "giant")).toHaveLength(1);
    const plan = game.battlefield.planWave(15, 5);
    expect(plan.filter((s) => s.type === "giant")).toHaveLength(2);
    clock.advance(SIEGE_OPENING_MS);
    game.battlefield.pending = plan.filter((s) => s.type === "giant");
    clock.advance(siegeSpawnWindowMs(15) + 500);
    const giants = game.battlefield.monsters.filter((m) => m.type === "giant");
    expect(giants).toHaveLength(2);
    expect(giants[0]!.lane).not.toBe(giants[1]!.lane);
  });

  for (const [wave, cap] of [
    [1, 2],
    [5, 3],
  ] as const) {
    test(`no more than ${cap} monsters come onto one lane at once in wave ${wave}`, () => {
      const { game, clock } = setup({ players: 6 });
      clock.advance(SIEGE_OPENING_MS);
      game.wave = wave;
      const now = clock.now();
      game.battlefield.pending = Array.from({ length: 20 }, (_, i) => ({
        at: now + SIEGE_WARNING_MS + i * 50,
        type: "goblin" as const,
        group: 1000 + i,
        lane: -1,
      }));
      let most = 0;
      for (let t = 0; t < 8000; t += SIEGE_TICK_MS) {
        clock.advance(SIEGE_TICK_MS);
        for (let lane = 0; lane < 5; lane++) most = Math.max(most, game.battlefield.monsters.filter((m) => m.lane === lane && m.x > 6.5).length);
      }
      expect(most).toBe(cap);
    });
  }

  test("the budget uses the class size factor at the start of the wave and the scale from the last wave's accuracy", () => {
    const { game, clock } = quietWave({ players: 3 });
    // why: the troll keeps the wave going while the class answers.
    game.battlefield.spawn("troll", 0);
    const log1 = game.waveLog[0]!;
    expect(log1.scale).toBe(100);
    expect(log1.budget).toBe(siegeWaveBudget(1, 3, 100));
    const players = [...game.session.players.values()];
    for (let i = 0; i < 4; i++) for (const p of players) answer(game, clock, p, true);
    game.battlefield.monsters = [];
    clock.advance(SIEGE_TICK_MS);
    expect(game.session.phase).toBe("build");
    expect(game.wave).toBe(2);
    game.session.setConnected(players[0]!.id, false);
    clock.advance(SIEGE_BREAK_MS);
    expect(game.session.phase).toBe("wave");
    const log2 = game.waveLog[1]!;
    expect(log1.correct).toBe(12);
    expect(log1.answered).toBe(12);
    expect(log2.scale).toBe(120);
    expect(log2.budget).toBe(siegeWaveBudget(2, 2, 120));
  });

  test("the wave budget counts only the connected players", () => {
    const { game, clock } = setup({ players: 3 });
    game.session.setConnected([...game.session.players.values()][0]!.id, false);
    clock.advance(SIEGE_OPENING_MS);
    expect(game.session.phase).toBe("wave");
    expect(game.waveLog[0]!.budget).toBe(siegeWaveBudget(1, 2, 100));
  });

  test("the wave budget counts zero connected players as a class of zero", () => {
    const { game, clock } = setup({ players: 3 });
    for (const p of game.session.players.values()) game.session.setConnected(p.id, false);
    clock.advance(SIEGE_OPENING_MS);
    expect(game.session.phase).toBe("wave");
    expect(game.waveLog[0]!.budget).toBe(4);
    expect(game.waveLog[0]!.budget).toBeLessThan(siegeWaveBudget(1, 3, 100));
  });

  test("a wave with no answers keeps the scale", () => {
    const { game, clock } = quietWave();
    game.scale = 110;
    game.waveLog[0]!.scale = 110;
    clock.advance(SIEGE_TICK_MS);
    clock.advance(SIEGE_BREAK_MS);
    expect(game.waveLog[1]!.scale).toBe(110);
  });
});

describe("endings", () => {
  test("the kingdom stands when the last wave is beaten with hearts left", () => {
    const { game, clock, finished } = setup({ waves: 5 });
    clock.advance(SIEGE_OPENING_MS);
    for (let w = 1; w <= 5; w++) {
      expect(game.wave).toBe(w);
      game.battlefield.pending = [];
      game.battlefield.monsters = [];
      clock.advance(SIEGE_TICK_MS);
      if (w < 5) {
        expect(game.session.phase).toBe("build");
        clock.advance(SIEGE_BREAK_MS);
      }
    }
    expect(game.session.phase).toBe("stands");
    expect(game.result().headline).toBe("The kingdom stands with 10 of 10 hearts!");
    clock.advance(SIEGE_ENDING_MS);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    const r = game.result();
    expect(r.outcome).toBe("stands");
    expect(r.wavesSurvived).toBe(5);
    expect(game.playerView(byName(game, "Ana").id)!.result!.headline).toBe(r.headline);
  });

  test("the castle falls at 0 hearts", () => {
    const { game, clock, finished } = quietWave();
    game.battlefield.hearts = 2;
    game.battlefield.spawn("troll", 0, 1);
    clock.advance(4000);
    expect(game.session.phase).toBe("fallen");
    expect(game.hearts).toBe(0);
    expect(game.result().headline).toBe("The castle fell on wave 1 of 5.");
    expect(game.result().wavesSurvived).toBe(0);
    clock.advance(SIEGE_ENDING_MS);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
  });

  test("End game goes straight to the podium", () => {
    const { game, clock, finished } = quietWave();
    game.battlefield.hearts = 6;
    game.battlefield.spawn("goblin", 0);
    game.session.end();
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    expect(game.result().outcome).toBe("ended");
    expect(game.result().headline).toBe("Ended on wave 1 with 6 hearts left.");
    expect(game.hostView().phaseRemainingMs).toBe(0);
    expect(game.playerView(byName(game, "Ana").id)!.phaseRemainingMs).toBe(0);
    clock.advance(10_000);
    expect(game.session.phase).toBe("podium");
    expect(game.hostView().phaseRemainingMs).toBe(0);
    game.session.end();
    expect(finished()).toBe(1);
  });

  test("Endless: waves survived, average difficulty and the record", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("siege");
    lobby.setModeSettings("siege", { waves: "endless" });
    lobby.join("Ana");
    const game = siegeMode.start(
      lobby.handoffFacts("siege"),
      startContext({ clock, rng: seeded(), dataDir: recordDir(lobby, { waves: 2, avgScale: 90, date: "2026-01-01" }) }),
    ).game;
    game.start();
    clock.advance(SIEGE_COUNTDOWN_MS + SIEGE_OPENING_MS);
    for (let w = 1; w <= 3; w++) {
      game.battlefield.pending = [];
      game.battlefield.monsters = [];
      clock.advance(SIEGE_TICK_MS);
      clock.advance(SIEGE_BREAK_MS);
    }
    expect(game.wave).toBe(4);
    game.battlefield.pending = [];
    game.battlefield.hearts = 1;
    game.battlefield.spawn("goblin", 0, 1);
    clock.advance(1000);
    expect(game.session.phase).toBe("fallen");
    const r = game.result();
    expect(r.wavesSurvived).toBe(3);
    expect(r.headline).toBe("Survived 3 waves");
    expect(r.avgScale).toBe(100);
    expect(r.newRecord).toBe(true);
    expect(r.record).toMatchObject({ waves: 3, avgScale: 100 });
  });

  test("Endless: a shorter run doesn't beat the record", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("siege");
    lobby.setModeSettings("siege", { waves: "endless" });
    lobby.join("Ana");
    const record = { waves: 12, avgScale: 108, date: "2026-01-01" };
    const game = siegeMode.start(lobby.handoffFacts("siege"), startContext({ clock, rng: seeded(), dataDir: recordDir(lobby, record) })).game;
    game.start();
    clock.advance(SIEGE_COUNTDOWN_MS + SIEGE_OPENING_MS);
    game.session.end();
    expect(game.result().newRecord).toBe(false);
    expect(game.result().record).toEqual(record);
  });
});

describe("players", () => {
  test("Protect from abuse holds the ✗ longer after wrong answers in a row", () => {
    const { game, clock } = setup({ protect: true });
    const ana = byName(game, "Ana");
    answer(game, clock, ana, false);
    const cur = game.playerView(ana.id)!.question!;
    expect(game.session.answer(ana.id, cur.seq, 1)).not.toBeNull();
    expect(game.playerView(ana.id)!.feedback!.remainingMs).toBe(4000);
  });

  test("reconnects keep the same player; an open map closes on disconnect", () => {
    const { game, clock } = setup();
    const ana = byName(game, "Ana");
    answer(game, clock, ana, true);
    game.setMap(ana.id, true);
    expect(game.playerView(ana.id)!.map).not.toBeNull();
    game.session.setConnected(ana.id, false);
    expect(ana.mapOpen).toBe(false);
    expect(game.session.byToken(ana.token)).toBe(ana);
    game.session.setConnected(ana.id, true);
    expect(byName(game, "Ana").goldEarned).toBe(25);
    expect(game.playerView(ana.id)!.map).toBeNull();
  });

  test("late joiners answer right away and count for the class size from the next wave", () => {
    const { game, clock } = quietWave({ players: 2 });
    const zed = game.session.join("Zed");
    expect(game.playerView(zed.id)!.question).not.toBeNull();
    expect(zed.gold).toBe(SIEGE_START_GOLD);
    answer(game, clock, zed, true);
    expect(zed.gold).toBe(SIEGE_START_GOLD + 25);
    expect(game.waveLog[0]!.budget).toBe(siegeWaveBudget(1, 2, 100));
    clock.advance(SIEGE_TICK_MS);
    clock.advance(SIEGE_BREAK_MS);
    expect(game.waveLog[1]!.budget).toBe(siegeWaveBudget(2, 3, game.waveLog[1]!.scale));
  });

  test("a player who joins during the ending waits for the podium", () => {
    const { game, clock } = quietWave();
    game.battlefield.hearts = 1;
    game.battlefield.spawn("goblin", 0, 1);
    clock.advance(1000);
    expect(game.session.phase).toBe("fallen");
    const late = game.session.join("Late");
    expect(game.playerView(late.id)!.question).toBeNull();
  });

  test("a kicked player's defenders stay on the board and their stats stay in the results", () => {
    const { game } = setup();
    const ana = byName(game, "Ana");
    game.place(ana.id, "archer", 0, 2);
    game.session.kick(ana.id);
    expect(game.session.players.has(ana.id)).toBe(false);
    expect(game.battlefield.defenderAt(0, 2)?.owner).toBe(ana);
    expect(game.everyone).toContain(ana);
    expect(game.hostView().gold).toBe(2 * SIEGE_START_GOLD);
  });

  test("if every phone disconnects, the monsters keep marching", () => {
    const { game, clock } = quietWave();
    for (const p of game.session.players.values()) game.session.setConnected(p.id, false);
    const goblin = game.battlefield.spawn("goblin", 0);
    clock.advance(2000);
    expect(goblin.x).toBeCloseTo(7, 5);
  });

  test("1 and 2 players and 3 and 6 players can play a whole game", () => {
    for (const players of [1, 2, 3, 6]) {
      const { game, clock } = setup({ players, seed: players });
      const rng = seeded(players * 7);
      for (let t = 0; t < 30 * 60_000 && game.session.phase !== "podium"; t += 500) {
        clock.advance(500);
        for (const p of game.session.players.values()) {
          const view = game.playerView(p.id)!;
          if (!view.question || view.feedback || rng() < 0.6) continue;
          const right = rng() < 0.75;
          game.session.answer(p.id, view.question.seq, right ? 0 : 1);
          const lane = Math.floor(rng() * 5);
          const type = (["archer", "knight", "wall"] as const)[Math.floor(rng() * 3)]!;
          if (game.place(p.id, type, lane, 1 + Math.floor(rng() * 7)) !== null) game.upgrade(p.id, lane, 1 + Math.floor(rng() * 7));
        }
      }
      expect(game.session.phase).toBe("podium");
      expect(["stands", "fallen"]).toContain(game.result().outcome);
    }
  });
});

describe("views", () => {
  test("phones get no monster positions, and the lane map only while it is open", () => {
    const { game, clock } = quietWave();
    const ana = byName(game, "Ana");
    game.place(ana.id, "archer", 0, 1);
    game.battlefield.spawn("troll", 2, 6);
    clock.advance(SIEGE_TICK_MS);
    const closed = game.playerView(ana.id)!;
    expect(closed.map).toBeNull();
    expect(JSON.stringify(closed)).not.toContain("troll");
    game.setMap(ana.id, true);
    clock.advance(1000);
    const open = game.playerView(ana.id)!;
    expect(open.map!.defenders).toEqual([{ lane: 0, square: 1, type: "archer", level: 1 }]);
    expect(open.map!.monsters).toEqual([{ lane: 2, square: 6 }]);
    game.setMap(ana.id, false);
    expect(game.playerView(ana.id)!.map).toBeNull();
  });

  test("the phone sees its own gold, the hearts, wave and last defender placed; the projector sees everyone's gold", () => {
    const { game } = setup();
    const ana = byName(game, "Ana");
    game.place(ana.id, "wall", 0, 1);
    byName(game, "Ben").gold = 123;
    const v = game.playerView(ana.id)!;
    expect(v.gold).toBe(0);
    expect(game.hostView().gold).toBe(123 + SIEGE_START_GOLD);
    expect(v.hearts).toBe(SIEGE_HEARTS);
    expect(v.wave).toBe(1);
    expect(v.waves).toBe(5);
    expect(v.lastPlaced).toBe("wall");
  });

  test("the projector gets each monster's position, target and time to get there", () => {
    const { game } = quietWave();
    game.place(byName(game, "Ana").id, "wall", 1, 3);
    game.battlefield.spawn("goblin", 1, 8);
    const m = game.hostView().monsters[0]!;
    expect(m.x).toBe(8);
    expect(m.toX).toBe(4);
    expect(m.moveRemainingMs).toBe(8000);
  });

  test("awards: everyone tied on archer kills shares Top Archer Captain whatever their upgrades; Master Mason and Most correct answers", () => {
    const { game, clock } = setup();
    const [ana, ben, cal] = ["Ana", "Ben", "Cal"].map((n) => byName(game, n));
    ana!.archerKills = 3;
    ben!.archerKills = 3;
    ben!.archerUpgrades = 1;
    cal!.placed.wall = 2;
    cal!.wallUpgrades = 1;
    answer(game, clock, ana!, true);
    game.session.end();
    const a = game.hostView().awards!;
    expect(a.topArcher).toEqual({ value: 3, nicknames: ["Ana", "Ben"] });
    expect(game.playerView(ana!.id)!.result!.awards).toContain("Top Archer Captain");
    expect(game.playerView(ben!.id)!.result!.awards).toContain("Top Archer Captain");
    expect(a.masterMason).toEqual({ value: 3, nicknames: ["Cal"] });
    expect(a.mostCorrect).toEqual({ value: 1, nicknames: ["Ana"] });
  });
  test("a Christmas Toybox game ends with toybox headlines and Christmas award names", () => {
    const { game, clock } = quietWave({ theme: "christmas" });
    game.battlefield.hearts = 2;
    game.battlefield.spawn("troll", 0, 1);
    const [ana, cal] = ["Ana", "Cal"].map((n) => byName(game, n));
    ana!.archerKills = 3;
    cal!.placed.wall = 2;
    clock.advance(4000);
    expect(game.result().headline).toBe("The toybox fell on wave 1 of 5.");
    clock.advance(SIEGE_ENDING_MS);
    expect(game.session.phase).toBe("podium");
    expect(game.playerView(ana!.id)!.result!.awards).toContain("Top Elf Captain");
    expect(game.playerView(cal!.id)!.result!.awards).toContain("Master Wrapper");
    expect(siegeWords("christmas").home).toBe("toybox");
    expect(siegeWords("classic")).toMatchObject({ home: "kingdom", fallen: "castle", topArcher: "Top Archer Captain", masterMason: "Master Mason" });
  });
});

describe("results", () => {
  test("the CSV has a row per player (kicked players too) with the class result, then the wave log", () => {
    const { game, clock } = quietWave();
    game.battlefield.spawn("troll", 4);
    const ana = byName(game, "Ana");
    answer(game, clock, ana, true);
    answer(game, clock, ana, false);
    game.place(ana.id, "archer", 0, 1);
    game.session.kick(byName(game, "Cal").id);
    game.battlefield.hearts = 7;
    game.session.end();
    const results = buildSiegeResults(game);
    const rows = records(results);
    expect(rows[0]).toEqual({
      Nickname: "Ana",
      Correct: 1,
      Wrong: 1,
      "Accuracy %": 50,
      "Gold earned": 25,
      "Gold spent": 50,
      "Archers placed": 1,
      "Knights placed": 0,
      "Walls placed": 0,
      "Upgrades bought": 0,
      "Monsters defeated": 0,
      "Class result": "Ended",
      "Waves survived": 0,
      "Hearts left": 7,
      "Endless record": "",
    });
    expect(rows.filter((r) => r.Nickname === "Cal")).toHaveLength(1);
    expect(results.appendix?.[0]).toEqual([
      "Wave",
      "Difficulty scale %",
      "Defense gold",
      "Strength boost",
      "Monster budget",
      "Monster health ×",
      "Monsters sent",
      "Class accuracy %",
      "Hearts lost",
    ]);
    expect(results.appendix?.at(-1)).toEqual([1, 100, game.waveLog[0]!.defense, 1, siegeWaveBudget(1, 3, 100), 1, 1, 50, 0]);
  });
});

describe("Endless records", () => {
  let t: ReturnType<typeof tempDir>;
  beforeEach(() => {
    t = tempDir();
  });
  afterEach(() => t.cleanup());

  test("are kept per quiz; a missing or broken file means no record", () => {
    expect(loadSiegeRecord(t.dir, "quiz-a")).toBeNull();
    saveSiegeRecord(t.dir, "quiz-a", { waves: 7, avgScale: 104, date: "2026-10-19T00:00:00.000Z" });
    saveSiegeRecord(t.dir, "quiz-b", { waves: 3, avgScale: 90, date: "2026-10-19T00:00:00.000Z" });
    expect(loadSiegeRecord(t.dir, "quiz-a")).toEqual({ waves: 7, avgScale: 104, date: "2026-10-19T00:00:00.000Z" });
    expect(loadSiegeRecord(t.dir, "quiz-b")?.waves).toBe(3);
    writeFileSync(siegeRecordsPath(t.dir), "{ not json");
    expect(loadSiegeRecord(t.dir, "quiz-a")).toBeNull();
  });

  test("keeps valid quiz records beside an invalid record", () => {
    const record = { waves: 7, avgScale: 104, date: "2026-10-19T00:00:00.000Z" };
    writeFileSync(siegeRecordsPath(t.dir), JSON.stringify({ "quiz-a": record, "quiz-b": { ...record, waves: "7" } }));
    expect(loadSiegeRecord(t.dir, "quiz-a")).toEqual(record);
    expect(loadSiegeRecord(t.dir, "quiz-b")).toBeNull();
    expect(loadSiegeRecord(t.dir, "constructor")).toBeNull();
  });
});

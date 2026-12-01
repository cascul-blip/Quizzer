import { describe, expect, test } from "bun:test";
import { Lobby } from "../src/server/game/lobby.ts";
import { records } from "../src/server/game/results.ts";
import type { SledGame, SledPlayer } from "../src/server/game/sled.ts";
import {
  BOOST_MIN_HOLD_MS,
  BOOST_POWER,
  BOOSTS_BASE,
  buildSledResults,
  CAUGHT_MS,
  ESCAPED_MS,
  GAP_MAX,
  GAP_START,
  LEVEL_METERS,
  LOOKALIKES,
  sledMode,
  speedFor,
  TRAIL_METERS_PER_HIT,
  TRAIL_SYMBOL_TIMEOUT_MS,
  TRAIL_SYMBOLS,
  TRAIL_WRONG_LOCK_MS,
} from "../src/server/game/sled.ts";
import { FEEDBACK_MS } from "../src/server/game/stream.ts";
import { STREAMED_COUNTDOWN_MS as COUNTDOWN_MS } from "../src/server/game/streamed-session.ts";
import { CHRISTMAS_GLYPHS, glyphId, parseGlyph } from "../src/shared/glyphs.ts";
import { CORRECT_PER_BOOST } from "../src/shared/modes/sled.ts";
import { FakeClock, sampleQuiz, startContext } from "./helpers.ts";

function setup(names: string[], rng?: () => number) {
  const clock = new FakeClock();
  let finished = 0;
  const lobby = new Lobby(sampleQuiz());
  lobby.setMode("sled");
  for (const n of names) lobby.join(n);
  const game = sledMode.start(lobby.handoffFacts("sled"), startContext({ clock, rng, onFinish: () => finished++ })).game;
  game.start();
  clock.advance(COUNTDOWN_MS);
  return { clock, game, finished: () => finished };
}

const byName = (game: SledGame, name: string) => [...game.session.players.values()].find((p) => p.nickname === name)!;

function answerRight(game: SledGame, clock: FakeClock, p: SledPlayer) {
  const cur = game.playerView(p.id)!.question!;
  expect(game.session.answer(p.id, cur.seq, sampleQuiz().questions.find((q) => q.text === cur.text)!.correct[0]!)).not.toBeNull();
  clock.advance(FEEDBACK_MS);
}

function boostOnce(game: SledGame, clock: FakeClock, p: SledPlayer): number {
  for (let i = 0; i < CORRECT_PER_BOOST; i++) answerRight(game, clock, p);
  expect(p.state).toBe("boost");
  clock.advance(BOOST_MIN_HOLD_MS);
  expect(game.boost(p.id)).toBe(true);
  return CORRECT_PER_BOOST * FEEDBACK_MS + BOOST_MIN_HOLD_MS;
}

describe("chase", () => {
  test("4 correct answers earn a boost; boosting pushes the sled away from the goblin", () => {
    const { game, clock } = setup(["A", "B"]);
    expect(game.session.phase).toBe("chase");
    expect(game.required).toBe(BOOSTS_BASE + 2);
    const a = byName(game, "A");
    for (let i = 0; i < 3; i++) answerRight(game, clock, a);
    expect(a.state).toBe("question");
    expect(game.playerView(a.id)!.towardBoost).toBe(3);
    answerRight(game, clock, a);
    expect(a.state).toBe("boost");
    expect(game.playerView(a.id)!.question).toBeNull();
    expect(game.boost(a.id)).toBe(false);
    clock.advance(BOOST_MIN_HOLD_MS);
    const before = game.gap();
    expect(game.boost(a.id)).toBe(true);
    expect(game.gap()).toBeCloseTo(Math.min(GAP_MAX, before + BOOST_POWER / 2));
    expect(game.boosts).toBe(1);
    expect(a.state).toBe("question");
    expect(game.lastBoost).toMatchObject({ nickname: "A" });
    expect(game.boost(a.id)).toBe(false);
  });

  test("with nobody connected the chase counts at least one player", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(sampleQuiz());
    lobby.setMode("sled");
    for (const n of ["A", "B"]) lobby.join(n);
    const game = sledMode.start(lobby.handoffFacts("sled"), startContext({ clock })).game;
    for (const p of game.session.players.values()) game.session.setConnected(p.id, false);
    game.start();
    clock.advance(COUNTDOWN_MS);
    expect(game.session.phase).toBe("chase");
    expect(game.required).toBe(BOOSTS_BASE + 1);
  });

  test("the boost hold starts when answer feedback ends, even if dealing takes time", () => {
    const clock = new FakeClock();
    const fixture = sampleQuiz();
    const lobby = new Lobby(sampleQuiz({ questions: fixture.questions.slice(0, 2) }));
    lobby.setMode("sled");
    const player = lobby.join("A");
    let dealDelay = 0;
    const game = sledMode.start(
      lobby.handoffFacts("sled"),
      startContext({
        clock,
        rng: () => {
          clock.advance(dealDelay);
          return 0.5;
        },
      }),
    ).game;
    game.start();
    clock.advance(COUNTDOWN_MS);
    const a = byName(game, "A");
    for (let i = 0; i < 3; i++) answerRight(game, clock, a);

    const question = game.playerView(player.id)!.question!;
    const option = fixture.questions.find((q) => q.text === question.text)!.correct[0]!;
    const answeredAt = clock.now();
    // why: the fourth answer rolls over the two-question deck, which is when dealing is slow.
    dealDelay = 3;
    expect(game.session.answer(player.id, question.seq, option)).not.toBeNull();
    expect(clock.now()).toBe(answeredAt + 3);
    clock.advance(answeredAt + 1000 + BOOST_MIN_HOLD_MS - clock.now() - 1);
    expect(game.boost(player.id)).toBe(false);
    clock.advance(1);
    expect(game.boost(player.id)).toBe(true);
  });

  test("more players need more boosts, each worth less", () => {
    const small = setup(["A"]);
    const big = setup(["A", "B", "C", "D", "E", "F", "G", "H"]);
    expect(small.game.required).toBe(BOOSTS_BASE + 1);
    expect(big.game.required).toBe(BOOSTS_BASE + 8);
  });

  test("the goblin closess in over time and catching the sled ends the game", () => {
    const { game, clock, finished } = setup(["A", "B"]);
    expect(game.gap()).toBe(GAP_START);
    clock.advance(10_000);
    expect(game.gap()).toBeCloseTo(GAP_START - 10);
    clock.advance((GAP_START - 10) * 1000 - 1);
    expect(game.session.phase).toBe("chase");
    clock.advance(1);
    expect(game.session.phase).toBe("caught");
    clock.advance(CAUGHT_MS);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
  });

  test("a boost postpones the catch", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    const gapTenMs = (GAP_START - 10) * 1000;
    clock.advance(gapTenMs);
    boostOnce(game, clock, a);
    expect(game.session.phase).toBe("chase");
    const gap = game.gap();
    clock.advance(gap * 1000 - 1);
    expect(game.session.phase).toBe("chase");
    clock.advance(1);
    expect(game.session.phase).toBe("caught");
  });

  test("enough boosts clear the level; later levels have a faster goblin", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    for (let i = 0; i < game.required; i++) boostOnce(game, clock, a);
    expect(game.session.phase).toBe("escaped");
    expect(game.distance).toBe(LEVEL_METERS);
    clock.advance(ESCAPED_MS);
    expect(game.session.phase).toBe("trail");
    expect(speedFor(1)).toBe(1);
    expect(speedFor(3)).toBe(1.5);
  });
});

function toTrail(names: string[], rng?: () => number) {
  const s = setup(names, rng);
  const p = [...s.game.session.players.values()][0]!;
  const squadBoostsBeforeLast = s.game.required - 1;
  s.game.boosts = squadBoostsBeforeLast;
  boostOnce(s.game, s.clock, p);
  s.clock.advance(ESCAPED_MS);
  expect(s.game.session.phase).toBe("trail");
  return s;
}

describe("trail", () => {
  test("instructors: 1 per 6 players, at most 4, always leaving seekers", () => {
    const count = (n: number) => toTrail(Array.from({ length: n }, (_, i) => `P${i}`)).game.instructors.length;
    expect(count(2)).toBe(1);
    expect(count(6)).toBe(1);
    expect(count(7)).toBe(2);
    expect(count(13)).toBe(3);
    expect(count(30)).toBe(4);
    const { game } = toTrail(Array.from({ length: 13 }, (_, i) => `P${i}`));
    const grouped = game.instructors.flatMap((i) => i.group);
    expect(new Set(grouped).size).toBe(13 - game.instructors.length);
    for (const i of game.instructors) expect(grouped).not.toContain(i.playerId);
  });

  test("grids hold the target plus look-alikes; instructors see the symbol", () => {
    const { game } = toTrail(["A", "B", "C"]);
    const ins = game.instructors[0]!;
    const target = ins.symbols[0]!;
    const t = parseGlyph(target)!;
    expect(new Set(ins.symbols).size).toBe(TRAIL_SYMBOLS);
    const leadView = game.playerView(ins.playerId)!.trail;
    expect(leadView).toMatchObject({ role: "instructor", symbol: target, index: 0, total: TRAIL_SYMBOLS });
    for (const id of ins.group) {
      const v = game.playerView(id)!.trail!;
      expect(v.role).toBe("seeker");
      if (v.role !== "seeker") continue;
      expect(v.grid).toHaveLength(6);
      expect(v.grid).toContain(target);
      expect(new Set(v.grid).size).toBe(6);
      for (const s of v.grid) expect(parseGlyph(s)).not.toBeNull();
      const lookAlikes = v.grid.filter((s) => s !== target && parseGlyph(s)!.family === t.family);
      expect(lookAlikes.length).toBe(LOOKALIKES);
    }
  });

  test("all Christmas targets build unique grids, even with a constant RNG", () => {
    const { game } = toTrail(["A", "B"], () => 0);
    for (const g of CHRISTMAS_GLYPHS) {
      const target = glyphId(g);
      const grid = game.makeGrid(target);
      expect(grid).toHaveLength(6);
      expect(new Set(grid).size).toBe(6);
      expect(grid).toContain(target);
      expect(grid.filter((id) => id !== target && parseGlyph(id)!.family === g.family)).toHaveLength(LOOKALIKES);
    }
  });

  test("a full class gets 20 different Christmas targets", () => {
    const { game } = toTrail(
      Array.from({ length: 30 }, (_, i) => `P${i}`),
      () => 0,
    );
    const targets = game.instructors.flatMap((i) => i.symbols);
    expect(targets).toHaveLength(4 * TRAIL_SYMBOLS);
    expect(new Set(targets).size).toBe(targets.length);
    for (const id of targets) expect(parseGlyph(id)).not.toBeNull();
  });

  test("correct taps add distance and advance at 70%; wrong taps lock out", () => {
    const { game, clock } = toTrail(["A", "B", "C", "D"]);
    const ins = game.instructors[0]!;
    expect(ins.group).toHaveLength(3);
    const distance0 = game.distance;
    const [d1, d2] = ins.group;
    const target = ins.symbols[0]!;
    const wrong = game.session.players.get(d1!)!.grid.find((s) => s !== target)!;
    expect(game.tap(d1!, wrong)).toBe(false);
    expect(game.tap(d1!, target)).toBeNull();
    clock.advance(TRAIL_WRONG_LOCK_MS - 1);
    expect(game.tap(d1!, target)).toBeNull();
    clock.advance(1);
    expect(game.tap(d1!, target)).toBe(true);
    expect(game.distance).toBe(distance0 + TRAIL_METERS_PER_HIT);
    expect(game.tap(d1!, target)).toBeNull();
    expect(ins.index).toBe(0);
    expect(game.tap(d2!, target)).toBe(true);
    const twoOfThreeFoundStaysOnSymbol = ins.index === 0;
    expect(twoOfThreeFoundStaysOnSymbol).toBe(true);
    expect(game.tap(ins.group[2]!, target)).toBe(true);
    expect(ins.index).toBe(1);
  });

  test("a seeker whose phone drops no longer counts toward the 70%", () => {
    const { game } = toTrail(["A", "B", "C", "D"]);
    const ins = game.instructors[0]!;
    const [d1, d2, d3] = ins.group;
    const target = ins.symbols[0]!;
    game.session.setConnected(d3!, false);
    expect(game.tap(d1!, target)).toBe(true);
    expect(ins.index).toBe(0);
    expect(game.tap(d2!, target)).toBe(true);
    expect(ins.index).toBe(1);
    expect(game.tap(d1!, ins.symbols[1]!)).toBe(true);
    game.session.setConnected(d3!, true);
    expect(game.tap(d2!, ins.symbols[1]!)).toBe(true);
    const twoOfThreeFoundStaysOnSymbol = ins.index === 1;
    expect(twoOfThreeFoundStaysOnSymbol).toBe(true);
    game.session.setConnected(d3!, false);
    expect(ins.index).toBe(2);
  });

  test("a group whose instructor dropped ends its trail at the next symbol timeout", () => {
    const { game, clock } = toTrail(["A", "B", "C", "D"]);
    const ins = game.instructors[0]!;
    game.session.setConnected(ins.playerId, false);
    clock.advance(TRAIL_SYMBOL_TIMEOUT_MS);
    expect(game.session.phase).toBe("chase");
    expect(game.level).toBe(2);
  });

  test("an instructor moves on after 8 s; the trail ends after 5 symbols, then the next level", () => {
    const { game, clock } = toTrail(["A", "B"]);
    expect(TRAIL_SYMBOL_TIMEOUT_MS).toBe(8000);
    const timers = () =>
      [...game.session.players.values()].map((p) => {
        const d = game.playerView(p.id)!.trail!;
        return d.role === "waiting" ? null : [d.role, d.index, d.symbolRemainingMs, d.symbolDurationMs];
      });
    expect(timers().sort()).toEqual([
      ["instructor", 0, 8000, 8000],
      ["seeker", 0, 8000, 8000],
    ]);
    clock.advance(1500);
    expect(timers().map((t) => t![2])).toEqual([6500, 6500]);
    clock.advance(6500);
    expect(timers().map((t) => [t![1], t![2]])).toEqual([
      [1, 8000],
      [1, 8000],
    ]);
    clock.advance(TRAIL_SYMBOL_TIMEOUT_MS);
    for (let i = 2; i < TRAIL_SYMBOLS - 1; i++) {
      clock.advance(TRAIL_SYMBOL_TIMEOUT_MS);
      expect(game.session.phase).toBe("trail");
    }
    clock.advance(TRAIL_SYMBOL_TIMEOUT_MS);
    expect(game.session.phase).toBe("chase");
    expect(game.level).toBe(2);
    expect(game.speed).toBe(speedFor(2));
    expect(game.gap()).toBe(GAP_MAX);
  });

  test("playing solo: you're your own instructor and see the target", () => {
    const { game } = toTrail(["Solo"]);
    const me = byName(game, "Solo");
    const v = game.playerView(me.id)!.trail!;
    expect(v.role).toBe("seeker");
    if (v.role === "seeker") {
      expect(v.hint).toBe(game.instructors[0]!.symbols[0]!);
      expect(game.tap(me.id, v.hint!)).toBe(true);
    }
    expect(game.instructors[0]!.index).toBe(1);
  });

  test("players joining mid-trail wait for the next level", () => {
    const { game, clock } = toTrail(["A", "B"]);
    const late = game.session.join("Late");
    expect(game.playerView(late.id)!.trail).toEqual({ role: "waiting" });
    clock.advance(TRAIL_SYMBOL_TIMEOUT_MS * TRAIL_SYMBOLS);
    expect(game.session.phase).toBe("chase");
    expect(game.playerView(late.id)!.question).not.toBeNull();
  });
});

test("awards and results sheet", () => {
  const { game, clock } = setup(["Ann", "Bob"]);
  boostOnce(game, clock, byName(game, "Ann"));
  answerRight(game, clock, byName(game, "Bob"));
  game.session.end();
  expect(game.session.phase).toBe("podium");
  expect(game.hostView().awards).toMatchObject({
    topBooster: { value: 1, nicknames: ["Ann"] },
    mostCorrect: { value: 4, nicknames: ["Ann"] },
    sharpestEyes: null,
  });
  expect(game.playerView(byName(game, "Ann").id)!.result).toEqual({ distance: 0, level: 1, awards: ["Top booster", "Most correct answers"] });
  expect(records(buildSledResults(game))[0]).toEqual({
    Nickname: "Ann",
    Correct: 4,
    Wrong: 0,
    Boosts: 1,
    "Trail taps (correct)": 0,
    "Instructor rounds": 0,
    "Squad distance (m)": 0,
    "Level reached": 1,
  });
});

describe("Streamed pins (#498)", () => {
  function unstarted(names: string[]) {
    const clock = new FakeClock();
    let changes = 0;
    const lobby = new Lobby(sampleQuiz());
    lobby.setMode("sled");
    for (const n of names) lobby.join(n);
    const game = sledMode.start(lobby.handoffFacts("sled"), startContext({ clock, onChange: () => changes++ })).game;
    return { clock, game, changes: () => changes };
  }

  test("once the goblin catches the sled no timer fires before the podium or after it", () => {
    const { game, clock, changes } = unstarted(["A"]);
    game.start();
    clock.advance(COUNTDOWN_MS + GAP_START * 1000);
    expect(game.session.phase).toBe("caught");
    const before = changes();
    clock.advance(CAUGHT_MS - 1);
    expect(changes()).toBe(before);
    clock.advance(1);
    expect(game.session.phase).toBe("podium");
    const atPodium = changes();
    clock.advance(10 * 60_000);
    expect(changes()).toBe(atPodium);
  });

  test("play begins when the countdown ends: the chase deals questions and shows no time left", () => {
    const { game, clock, changes } = unstarted(["A"]);
    const a = byName(game, "A");
    game.start();
    expect(game.playerView(a.id)).toMatchObject({ phase: "countdown", phaseRemainingMs: COUNTDOWN_MS, question: null, feedback: null });
    clock.advance(COUNTDOWN_MS - 1);
    expect(game.playerView(a.id)).toMatchObject({ phase: "countdown", phaseRemainingMs: 1, question: null });
    const before = changes();
    clock.advance(1);
    expect(changes()).toBeGreaterThan(before);
    const v = game.playerView(a.id)!;
    expect(v).toMatchObject({ phase: "chase", phaseRemainingMs: 0, feedback: null });
    expect(v.question!.seq).toBe(1);
    expect(game.hostView()).toMatchObject({ phase: "chase", phaseRemainingMs: 0 });
  });

  test("a player who joins during the countdown gets their first question when play begins; a later joiner on joining", () => {
    const { game, clock } = unstarted(["A"]);
    game.start();
    const early = game.session.join("Early");
    expect(game.playerView(early.id)!.question).toBeNull();
    clock.advance(COUNTDOWN_MS);
    expect(game.playerView(early.id)!.question!.seq).toBe(1);
    const late = game.session.join("Late");
    expect(game.playerView(late.id)!.question!.seq).toBe(1);
  });

  test("the escaped and trail countdowns show their time left", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    for (let i = 0; i < game.required; i++) boostOnce(game, clock, a);
    expect(game.playerView(a.id)).toMatchObject({ phase: "escaped", phaseRemainingMs: ESCAPED_MS, question: null });
    clock.advance(1000);
    expect(game.hostView()).toMatchObject({ phase: "escaped", phaseRemainingMs: ESCAPED_MS - 1000 });
    clock.advance(ESCAPED_MS - 1000);
    expect(game.playerView(a.id)).toMatchObject({ phase: "trail", phaseRemainingMs: 100_000, question: null });
    clock.advance(2000);
    expect(game.hostView().phaseRemainingMs).toBe(98_000);
  });

  test("the caught countdown shows its time left before the podium", () => {
    const { game, clock } = setup(["A"]);
    const a = byName(game, "A");
    clock.advance(GAP_START * 1000);
    expect(game.playerView(a.id)).toMatchObject({ phase: "caught", phaseRemainingMs: CAUGHT_MS, question: null });
    clock.advance(CAUGHT_MS - 1);
    expect(game.hostView()).toMatchObject({ phase: "caught", phaseRemainingMs: 1 });
    clock.advance(1);
    expect(game.hostView().phase).toBe("podium");
  });

  test("a wrong trail tap's lock counts down in the seeker's view", () => {
    const { game, clock } = toTrail(["Solo"]);
    const me = byName(game, "Solo");
    const v = game.playerView(me.id)!.trail!;
    if (v.role !== "seeker") throw new Error("expected seeker");
    const wrong = v.grid.find((g) => g !== v.hint)!;
    expect(game.tap(me.id, wrong)).toBe(false);
    expect(game.playerView(me.id)!.trail).toMatchObject({ lockRemainingMs: TRAIL_WRONG_LOCK_MS });
    clock.advance(400);
    expect(game.playerView(me.id)!.trail).toMatchObject({ lockRemainingMs: TRAIL_WRONG_LOCK_MS - 400 });
    clock.advance(TRAIL_WRONG_LOCK_MS);
    expect(game.playerView(me.id)!.trail).toMatchObject({ lockRemainingMs: 0 });
  });
});

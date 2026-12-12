import { describe, expect, spyOn, test } from "bun:test";
import type { DuelGame, DuelPlayer } from "../src/server/game/duel.ts";
import { AUTO_REVEAL_MS, buildDuelResults, duelMode, GRACE_MS, INTRO_MS } from "../src/server/game/duel.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import { viewKey } from "../src/server/view-delivery.ts";
import type { Pacing } from "../src/shared/mode-views.ts";
import { DUEL_DEFAULT_ROUNDS, duelShared } from "../src/shared/modes/duel.ts";
import type { ShuffleOptions } from "../src/shared/protocol.ts";
import type { Quiz } from "../src/shared/quiz-schema.ts";
import { FakeClock, sampleQuiz, startContext } from "./helpers.ts";

function quiz(count = 20): Quiz {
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

const keepJoinOrder = () => 0.999999;

function seeded(seed = 42) {
  let s = seed;
  return () => (s = (s * 1664525 + 1013904223) % 2 ** 32) / 2 ** 32;
}

function setup(names: string[], opts: { questions?: number; rounds?: number; pacing?: Pacing; shuffle?: ShuffleOptions; rng?: () => number } = {}) {
  const clock = new FakeClock();
  let finished = 0;
  const lobby = new Lobby(quiz(opts.questions), { pacing: opts.pacing });
  lobby.setMode("duel");
  if (opts.rounds) lobby.setModeSettings("duel", { rounds: opts.rounds });
  if (opts.shuffle) lobby.setShuffle(opts.shuffle);
  for (const n of names) lobby.join(n);
  const game = duelMode.start(lobby.handoffFacts("duel"), startContext({ clock, rng: opts.rng ?? keepJoinOrder, onFinish: () => finished++ })).game;
  game.start();
  return { clock, game, lobby, finished: () => finished };
}

const byName = (game: DuelGame, name: string) => [...game.session.players.values()].find((p) => p.nickname === name)!;
const ladderNames = (game: DuelGame) => game.onLadder().map((p) => p.nickname);
const arenaNames = (game: DuelGame) => game.arenas.map((a) => a.map((id) => game.session.players.get(id)!.nickname));

function answer(game: DuelGame, p: DuelPlayer, right: boolean): boolean {
  const q = game.session.currentQuestion!;
  const option = right ? q.correct[0]! : q.options.findIndex((_, i) => !q.correct.includes(i));
  return game.session.answer(p.id, game.session.qIndex, option);
}

const ANSWER_SPACING_MS = 100;

function answerInOrderAndReveal(game: DuelGame, clock: FakeClock, orderedAnswers: [name: string, right: boolean][]) {
  expect(game.session.phase).toBe("intro");
  clock.advance(INTRO_MS);
  expect(game.session.phase).toBe("open");
  for (const [name, right] of orderedAnswers) {
    clock.advance(ANSWER_SPACING_MS);
    expect(answer(game, byName(game, name), right)).toBe(true);
  }
  if (game.session.phase === "open") game.session.next();
  expect(game.session.phase).toBe("reveal");
}

describe("Showdown", () => {
  test("a batch of views (one broadcast) ranks the ladder once and matches views built one by one", () => {
    const { game, clock } = setup(["A", "B", "C", "D", "E"], { rounds: 10 });
    const ids = [...game.session.players.keys()];
    const batched = () => {
      const ranked = spyOn(game, "ranked");
      const views = game.viewBatch(() => ids.map((id) => game.playerView(id)));
      expect(ranked.mock.calls.length).toBeLessThanOrEqual(1);
      ranked.mockRestore();
      return views;
    };
    expect(batched()).toEqual(ids.map((id) => game.playerView(id)));
    answerInOrderAndReveal(game, clock, [
      ["A", true],
      ["B", false],
      ["C", true],
    ]);
    expect(batched()).toEqual(ids.map((id) => game.playerView(id)));
    game.session.end();
    expect(game.session.phase).toBe("podium");
    expect(batched()).toEqual(ids.map((id) => game.playerView(id)));
  });

  test("lobby setting: rounds 10/15/20, default 15", () => {
    const lobby = new Lobby(quiz());
    expect(lobby.settings.duel).toEqual({ rounds: DUEL_DEFAULT_ROUNDS, theme: "christmas" });
    expect(lobby.hostView().settings.duel).toEqual({ rounds: 15, theme: "christmas" });
    lobby.setMode("duel");
    lobby.setModeSettings("duel", { rounds: 20 });
    expect(lobby.hostView()).toMatchObject({ mode: "duel", settings: { duel: { rounds: 20 } }, teams: null });
    expect(() => lobby.setModeSettings("duel", { rounds: 12 })).toThrow("Unsupported number of rounds");
    expect(() => lobby.setModeSettings("duel", { rounds: "10" as unknown as number })).not.toThrow();
    expect(lobby.settings.duel.rounds).toBe(10);
    expect(new Lobby(quiz(), { settings: { duel: { rounds: 20 } } }).settings.duel.rounds).toBe(20);
  });

  test("theme defaults, lobby validation, game views and reveal elapsed survive pacing changes", () => {
    const { game, lobby, clock } = setup(["A", "B"]);
    expect(game.theme).toBe("christmas");
    expect(game.hostView().theme).toBe("christmas");
    expect(game.playerView(byName(game, "A").id)?.theme).toBe("christmas");
    lobby.setModeSettings("duel", { rounds: 10, theme: "classic" });
    lobby.setModeSettings("duel", { rounds: 20 });
    expect(lobby.settings.duel).toEqual({ rounds: 20, theme: "classic" });
    const classic = duelMode.start(lobby.handoffFacts("duel"), startContext({ clock })).game;
    expect(classic.theme).toBe("classic");
    expect(() => lobby.setModeSettings("duel", { rounds: 10, theme: "bogus" as never })).toThrow("Unknown Showdown theme");
    answerInOrderAndReveal(game, clock, [
      ["A", true],
      ["B", false],
    ]);
    clock.advance(1800);
    expect(game.hostView().revealElapsedMs).toBe(1800);
    game.session.setPacing("auto");
    expect(game.hostView().revealElapsedMs).toBe(1800);
    expect(game.playerView(byName(game, "B").id)?.revealElapsedMs).toBe(1800);
    classic.session.dispose();
    game.session.dispose();
  });

  test("a phone's view key ignores the phase countdown running down and the reveal clock running up, so it isn't re-sent", () => {
    const { game, clock } = setup(["A", "B"], { pacing: "auto" });
    answerInOrderAndReveal(game, clock, [
      ["A", true],
      ["B", false],
    ]);
    clock.advance(200);
    const b = byName(game, "B").id;
    const before = game.playerView(b)!;
    const key = viewKey(before, clock.now());
    clock.t += 1000;
    const after = game.playerView(b)!;
    expect(after.revealElapsedMs).toBe(before.revealElapsedMs! + 1000);
    expect(after.phaseRemainingMs).toBe(before.phaseRemainingMs - 1000);
    expect(viewKey(after, clock.now())).toBe(key);
  });

  test("starts straight into round 1: the ladder in arenas, options hidden", () => {
    const { game } = setup(["A", "B", "C", "D", "E", "F"]);
    expect(game.session.phase).toBe("intro");
    expect(arenaNames(game)).toEqual([
      ["A", "B"],
      ["C", "D"],
      ["E", "F"],
    ]);
    const v = game.hostView();
    expect(v).toMatchObject({
      kind: "duel",
      phase: "intro",
      round: 1,
      rounds: 15,
      pacing: "manual",
      answeredCount: 0,
      playerCount: 6,
      correct: null,
      lastRound: null,
      awards: null,
      errors: null,
    });
    expect(v.quiz).toEqual({ id: "sample-abcd", title: "Sample", questionCount: 20 });
    expect(v.question).toMatchObject({ index: 0, total: 15, text: "Question 0", options: [], remainingMs: INTRO_MS });
    expect(v.arenas.map((a) => [a.arena, a.duelists.map((d) => [d.nickname, d.connected, d.answered])])).toEqual([
      [
        1,
        [
          ["A", true, false],
          ["B", true, false],
        ],
      ],
      [
        2,
        [
          ["C", true, false],
          ["D", true, false],
        ],
      ],
      [
        3,
        [
          ["E", true, false],
          ["F", true, false],
        ],
      ],
    ]);
    expect(v.players.map((p) => [p.nickname, p.rank, p.arena, p.startArena])).toEqual([
      ["A", 1, 1, 1],
      ["B", 1, 1, 1],
      ["C", 1, 2, 2],
      ["D", 1, 2, 2],
      ["E", 1, 3, 3],
      ["F", 1, 3, 3],
    ]);
    const c = game.playerView(byName(game, "C").id)!;
    expect(c).toMatchObject({
      kind: "duel",
      phase: "intro",
      round: 1,
      rounds: 15,
      arena: 2,
      arenaCount: 3,
      myChoice: null,
      reveal: null,
      myDuel: null,
      result: null,
    });
    expect(c.me).toMatchObject({ nickname: "C", arena: 2, rank: 1, wins: 0 });
    expect(c.opponents.map((o) => o.nickname)).toEqual(["D"]);
    expect(c.question!.options).toEqual([]);
    expect(game.playerView("nobody")).toBeNull();
    expect(answer(game, byName(game, "A"), true)).toBe(false);
  });

  test("lobby players and joiners before the start stay off the ladder until it is shuffled", () => {
    const lobby = new Lobby(quiz());
    lobby.setMode("duel");
    for (const n of ["A", "B"]) lobby.join(n);
    const game = duelMode.start(lobby.handoffFacts("duel"), startContext({ rng: keepJoinOrder })).game;
    expect(game.ladder).toEqual([]);
    duelMode.join(game, "C");
    expect(game.ladder).toEqual([]);
    game.start();
    expect(ladderNames(game)).toEqual(["A", "B", "C"]);
    duelMode.join(game, "D");
    expect(ladderNames(game)).toEqual(["A", "B", "C", "D"]);
  });

  test("a game needs questions", () => {
    const lobby = new Lobby(quiz(0));
    lobby.setMode("duel");
    expect(() => duelMode.start(lobby.handoffFacts("duel"), startContext())).toThrow("no questions");
  });

  test("the faster correct answer wins a duel and a draw blocks ladder movement across that arena", () => {
    const { game, clock } = setup(["A", "B", "C", "D", "E", "F"]);
    answerInOrderAndReveal(game, clock, [
      ["D", true],
      ["C", true],
      ["A", true],
      ["B", false],
      ["E", false],
      ["F", false],
    ]);
    const v = game.hostView();
    expect(v.correct).toEqual([0]);
    expect(v.answeredCount).toBe(6);
    expect(v.question!.options).toEqual(["yes", "no", "maybe"]);
    expect(v.arenas.map((a) => a.duelists.map((d) => d.nickname))).toEqual([
      ["A", "B"],
      ["C", "D"],
      ["E", "F"],
    ]);
    expect(v.lastRound!.round).toBe(1);
    expect(
      v.lastRound!.arenas.map((a) => [a.arena, a.draw, a.duelists.map((d) => [d.nickname, d.correct, d.answerDurationMs, d.outcome, d.nextArena])]),
    ).toEqual([
      [
        1,
        false,
        [
          ["A", true, 300, "win", 1],
          ["B", false, 400, "lose", 2],
        ],
      ],
      [
        2,
        false,
        [
          ["C", true, 200, "lose", 2],
          ["D", true, 100, "win", 1],
        ],
      ],
      [
        3,
        true,
        [
          ["E", false, 500, "stay", 3],
          ["F", false, 600, "stay", 3],
        ],
      ],
    ]);
    expect(ladderNames(game)).toEqual(["A", "D", "B", "C", "E", "F"]);
    expect(v.players.map((p) => [p.nickname, p.arena, p.wins, p.losses, p.draws, p.correct, p.wrong, p.reign])).toEqual([
      ["A", 1, 1, 0, 0, 1, 0, 1],
      ["D", 1, 1, 0, 0, 1, 0, 0],
      ["C", 2, 0, 1, 0, 1, 0, 0],
      ["B", 2, 0, 1, 0, 0, 1, 0],
      ["E", 3, 0, 0, 1, 0, 1, 0],
      ["F", 3, 0, 0, 1, 0, 1, 0],
    ]);
    const d = game.playerView(byName(game, "D").id)!;
    expect(d).toMatchObject({
      phase: "reveal",
      arena: 2,
      myChoice: 0,
      reveal: { choice: 0, correct: [0], wasCorrect: true, answerDurationMs: 100 },
      me: { arena: 1, rank: 2, wins: 1 },
    });
    expect(d.opponents.map((o) => o.nickname)).toEqual(["C"]);
    expect(d.myDuel!.arena).toBe(2);

    game.session.next();
    expect(game.session.phase).toBe("intro");
    expect(game.round).toBe(2);
    expect(arenaNames(game)).toEqual([
      ["A", "D"],
      ["B", "C"],
      ["E", "F"],
    ]);
    expect(game.playerView(byName(game, "B").id)!.opponents.map((o) => o.nickname)).toEqual(["C"]);
  });

  test("7 players: the bottom arena is a 3-way duel", () => {
    const { game, clock } = setup(["A", "B", "C", "D", "E", "F", "G"]);
    expect(arenaNames(game)).toEqual([
      ["A", "B"],
      ["C", "D"],
      ["E", "F", "G"],
    ]);
    expect(game.playerView(byName(game, "F").id)!.opponents.map((o) => o.nickname)).toEqual(["E", "G"]);
    answerInOrderAndReveal(game, clock, [
      ["A", true],
      ["B", true],
      ["C", true],
      ["D", false],
      ["E", false],
      ["G", true],
    ]);
    const arenas = game.lastRound!.arenas;
    expect(arenas[0]!.duelists.map((d) => d.outcome)).toEqual(["win", "lose"]);
    expect(arenas[2]!.duelists.map((d) => [d.nickname, d.correct, d.outcome, d.nextArena])).toEqual([
      ["E", false, "stay", 3],
      ["F", null, "lose", 3],
      ["G", true, "win", 2],
    ]);
    expect(ladderNames(game)).toEqual(["A", "C", "B", "G", "D", "E", "F"]);
    game.session.next();
    expect(arenaNames(game)).toEqual([
      ["A", "C"],
      ["B", "G"],
      ["D", "E", "F"],
    ]);
  });

  test("the question closes early once every connected duelist has answered; away players count as no answer", () => {
    const { game, clock } = setup(["A", "B", "C", "D"]);
    game.session.setConnected(byName(game, "D").id, false);
    clock.advance(INTRO_MS);
    expect(answer(game, byName(game, "A"), true)).toBe(true);
    expect(answer(game, byName(game, "A"), false)).toBe(false);
    expect(answer(game, byName(game, "B"), true)).toBe(true);
    expect(game.session.phase).toBe("open");
    expect(game.hostView().answeredCount).toBe(2);
    expect(answer(game, byName(game, "C"), true)).toBe(true);
    expect(game.session.phase).toBe("reveal");
    expect(game.lastRound!.arenas.map((a) => [a.draw, a.duelists.map((d) => d.outcome)])).toEqual([
      [true, ["stay", "stay"]],
      [false, ["win", "lose"]],
    ]);
    expect(ladderNames(game)).toEqual(["A", "B", "C", "D"]);
    expect(game.hostView().arenas[1]!.duelists.map((d) => [d.nickname, d.connected])).toEqual([
      ["C", true],
      ["D", false],
    ]);
  });

  test("only duelists are asked: a late joiner doesn't hold the question open, and the last duelist leaving closes it with one update", () => {
    const clock = new FakeClock();
    let changes = 0;
    const lobby = new Lobby(quiz());
    lobby.setMode("duel");
    for (const n of ["A", "B"]) lobby.join(n);
    const game = duelMode.start(lobby.handoffFacts("duel"), startContext({ clock, rng: keepJoinOrder, onChange: () => changes++ })).game;
    game.start();
    const late = duelMode.join(game, "Late");
    clock.advance(INTRO_MS);
    expect(game.session.answer(late.id, game.session.qIndex, 0)).toBe(false);
    answer(game, byName(game, "A"), true);
    expect(game.session.phase).toBe("open");
    changes = 0;
    game.session.setConnected(byName(game, "B").id, false);
    expect(game.session.phase).toBe("reveal");
    expect(changes).toBe(1);
  });

  test("a player who disconnects while the question is open may complete it", () => {
    const { game, clock } = setup(["A", "B"]);
    clock.advance(INTRO_MS);
    answer(game, byName(game, "A"), true);
    expect(game.session.phase).toBe("open");
    game.session.setConnected(byName(game, "B").id, false);
    expect(game.session.phase).toBe("reveal");
    expect(ladderNames(game)).toEqual(["A", "B"]);
  });

  test("the timer: intro → open → closes after the time limit plus grace; auto pacing moves on", () => {
    const { game, clock } = setup(["A", "B"], { pacing: "auto" });
    clock.advance(INTRO_MS - 1);
    expect(game.session.phase).toBe("intro");
    clock.advance(1);
    expect(game.session.phase).toBe("open");
    expect(game.hostView()).toMatchObject({ phaseRemainingMs: 20_000, phaseDurationMs: 20_000 });
    clock.advance(20_000);
    expect(answer(game, byName(game, "B"), true)).toBe(true);
    expect(game.lastRound).toBeNull();
    clock.advance(GRACE_MS);
    expect(game.session.phase).toBe("reveal");
    expect(game.lastRound!.arenas[0]!.duelists.map((d) => [d.nickname, d.answerDurationMs, d.outcome])).toEqual([
      ["A", null, "lose"],
      ["B", 20_000, "win"],
    ]);
    expect(ladderNames(game)).toEqual(["B", "A"]);
    expect(game.hostView().phaseRemainingMs).toBe(AUTO_REVEAL_MS);
    clock.advance(AUTO_REVEAL_MS);
    expect(game.session.phase).toBe("intro");
    expect(arenaNames(game)).toEqual([["B", "A"]]);
    game.session.setPacing("manual");
    answerInOrderAndReveal(game, clock, []);
    clock.advance(60_000);
    expect(game.session.phase).toBe("reveal");
    game.session.skip();
    expect(game.session.phase).toBe("reveal");
    game.session.setPacing("auto");
    clock.advance(AUTO_REVEAL_MS);
    expect(game.session.phase).toBe("intro");
    expect(game.round).toBe(3);
  });

  test("late joiners wait at the bottom of the ladder and duel from the next round", () => {
    const { game, clock } = setup(["A", "B", "C", "D"]);
    clock.advance(INTRO_MS);
    duelMode.join(game, "Late");
    const late = byName(game, "Late");
    expect(ladderNames(game)).toEqual(["A", "B", "C", "D", "Late"]);
    const lv = game.playerView(late.id)!;
    expect(lv).toMatchObject({ phase: "open", opponents: [], me: { rank: 1 } });
    expect(lv.arena).toBe(2);
    expect(answer(game, late, true)).toBe(false);
    for (const n of ["A", "B", "C"]) answer(game, byName(game, n), true);
    expect(game.session.phase).toBe("open");
    answer(game, byName(game, "D"), false);
    expect(game.session.phase).toBe("reveal");
    expect(game.lastRound!.arenas.flatMap((a) => a.duelists.map((d) => d.nickname))).not.toContain("Late");
    expect(game.hostView().players.find((p) => p.nickname === "Late")).toMatchObject({ rank: 4, arena: 2, startArena: 2, wins: 0 });
    game.session.next();
    expect(arenaNames(game)).toEqual([
      ["A", "B"],
      ["C", "D", "Late"],
    ]);
    expect(byName(game, "Late").startArena).toBe(2);
    expect(game.playerView(late.id)!.opponents.map((o) => o.nickname)).toEqual(["C", "D"]);
  });

  test("kicking mid-round: the ladder closes up and a lone duelist stays", () => {
    const { game, clock } = setup(["A", "B", "C", "D", "E", "F"]);
    clock.advance(INTRO_MS);
    for (const n of ["A", "B", "C", "F", "E"]) {
      clock.advance(100);
      answer(game, byName(game, n), n !== "B");
    }
    expect(game.session.phase).toBe("open");
    expect(game.session.kick(byName(game, "D").id)!.nickname).toBe("D");
    expect(game.session.phase).toBe("reveal");
    expect(game.lastRound!.arenas.map((a) => [a.draw, a.duelists.map((d) => [d.nickname, d.outcome])])).toEqual([
      [
        false,
        [
          ["A", "win"],
          ["B", "lose"],
        ],
      ],
      [false, [["C", "stay"]]],
      [
        false,
        [
          ["E", "lose"],
          ["F", "win"],
        ],
      ],
    ]);
    expect(ladderNames(game)).toEqual(["A", "B", "C", "F", "E"]);
    game.session.next();
    expect(arenaNames(game)).toEqual([
      ["A", "B"],
      ["C", "F", "E"],
    ]);
    expect(game.session.kick("nobody")).toBeNull();
    const solo = setup(["A", "B", "C", "D", "E"]);
    solo.game.session.kick(byName(solo.game, "A").id);
    solo.game.session.kick(byName(solo.game, "B").id);
    expect(arenaNames(solo.game)).toEqual([["C", "D", "E"]]);
    expect(solo.game.hostView().arenas.map((a) => a.arena)).toEqual([1]);
  });

  test("questions repeat in fresh cycles when the rounds outnumber them; errors count per quiz question", () => {
    const { game, clock } = setup(["A", "B"], { questions: 3, rounds: 10, shuffle: { questions: true, answers: true }, rng: seeded(7) });
    expect(game.questions).toHaveLength(10);
    for (let c = 0; c < 3; c++)
      expect(
        game.questions
          .slice(3 * c, 3 * c + 3)
          .map((q) => q.id)
          .sort(),
      ).toEqual(["q0", "q1", "q2"]);
    expect(game.questions[9]).toBeDefined();
    const seen: string[] = [];
    for (let r = 0; r < 10; r++) {
      expect(game.hostView().question).toMatchObject({ index: r, total: 10 });
      seen.push(game.session.currentQuestion!.id);
      answerInOrderAndReveal(game, clock, [
        ["A", false],
        ["B", game.session.currentQuestion!.id !== "q0"],
      ]);
      game.session.next();
    }
    expect(game.session.phase).toBe("podium");
    const q0 = seen.filter((id) => id === "q0").length;
    const errors = game.errors();
    expect(errors.find((e) => e.text === "Question 0")).toEqual({ wrong: 2 * q0, text: "Question 0", answers: ["yes"] });
    expect(errors.reduce((n, e) => n + e.wrong, 0)).toBe(10 + q0);
    expect(errors[0]!.text).toBe("Question 0");
  });

  test("a full game: podium, final ranking, awards, results sheet", () => {
    const { game, clock, finished } = setup(["A", "B", "C", "D", "E", "F"], { rounds: 10 });
    answerInOrderAndReveal(game, clock, [
      ["A", true],
      ["D", true],
      ["F", true],
      ["B", false],
      ["C", false],
      ["E", false],
    ]);
    expect(ladderNames(game)).toEqual(["A", "D", "B", "F", "C", "E"]);
    game.session.next();
    answerInOrderAndReveal(game, clock, [
      ["D", true],
      ["F", true],
      ["E", true],
      ["A", false],
      ["B", false],
      ["C", false],
    ]);
    expect(ladderNames(game)).toEqual(["D", "F", "A", "E", "B", "C"]);
    game.session.next();
    expect(game.hostView().round).toBe(3);
    game.session.end();
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    game.session.end();
    expect(finished()).toBe(1);
    expect(() => duelMode.join(game, "Too late")).toThrow("finished");

    const v = game.hostView();
    expect(v).toMatchObject({ phase: "podium", question: null, arenas: [], correct: null });
    expect(v.players.map((p) => [p.nickname, p.rank, p.points, p.arena, p.startArena, p.wins, p.reign])).toEqual([
      ["D", 1, 5, 1, 2, 2, 1],
      ["F", 2, 3, 1, 3, 2, 0],
      ["A", 3, 3, 2, 1, 1, 1],
      ["E", 4, 1, 2, 3, 1, 0],
      ["B", 5, 0, 3, 1, 0, 0],
      ["C", 5, 0, 3, 2, 0, 0],
    ]);
    expect(v.awards).toEqual({
      mostArenaOneWins: { value: 1, nicknames: ["D", "A"] },
      mostWins: { value: 2, nicknames: ["D", "F"] },
      mostArenasClimbed: { value: 2, nicknames: ["F"] },
    });
    expect(v.errors!.map((e) => [e.text, e.wrong])).toEqual([
      ["Question 0", 3],
      ["Question 1", 3],
    ]);
    const f = game.playerView(byName(game, "F").id)!;
    expect(f).toMatchObject({
      phase: "podium",
      question: null,
      opponents: [],
      arena: 1,
      arenaCount: 3,
      result: { rank: 2, playerCount: 6, awards: [duelShared.awards.mostWins, duelShared.awards.mostArenasClimbed] },
    });
    expect(game.playerView(byName(game, "D").id)!.result!.awards).toEqual([duelShared.awards.mostArenaOneWins, duelShared.awards.mostWins]);
    expect(game.playerView(byName(game, "C").id)!.result).toEqual({ rank: 5, playerCount: 6, awards: [] });

    const results = buildDuelResults(game);
    expect(results.header).toEqual([
      "Rank",
      "Nickname",
      "Points",
      "Final arena",
      "Start arena",
      "Wins",
      "Losses",
      "Draws",
      "Rounds won in Arena 1",
      "Correct",
      "Wrong",
      "R1 answer (Question 0)",
      "R1 correct",
      "R1 time (s)",
      "R2 answer (Question 1)",
      "R2 correct",
      "R2 time (s)",
    ]);
    expect(results.rows).toEqual([
      [1, "D", 5, 1, 2, 2, 0, 0, 1, 2, 0, "yes", "yes", "0.20", "yes", "yes", "0.10"],
      expect.anything(),
      [3, "A", 3, 2, 1, 1, 1, 0, 1, 1, 1, "yes", "yes", "0.10", "no", "no", "0.40"],
      expect.anything(),
      expect.anything(),
      [5, "C", 0, 3, 2, 0, 2, 0, 0, 0, 2, "no", "no", "0.50", "no", "no", "0.60"],
    ]);
  });

  test("points decide the ranking, not the ladder; the round's arena count sets the value", () => {
    const { game, clock } = setup(["A", "B", "C", "D"], { rounds: 10 });
    answerInOrderAndReveal(game, clock, [
      ["A", true],
      ["D", true],
      ["B", false],
      ["C", false],
    ]);
    expect(game.lastRound!.arenas.map((a) => a.duelists.map((d) => [d.nickname, d.points]))).toEqual([
      [
        ["A", 2],
        ["B", 0],
      ],
      [
        ["C", 0],
        ["D", 1],
      ],
    ]);
    game.session.next();
    answerInOrderAndReveal(game, clock, [
      ["D", true],
      ["B", true],
      ["A", false],
      ["C", false],
    ]);
    game.session.next();
    answerInOrderAndReveal(game, clock, [
      ["A", true],
      ["D", false],
      ["B", false],
      ["C", false],
    ]);
    expect(ladderNames(game)).toEqual(["D", "B", "A", "C"]);
    game.session.end();
    expect(game.hostView().players.map((p) => [p.nickname, p.rank, p.points])).toEqual([
      ["D", 1, 3],
      ["A", 1, 3],
      ["B", 3, 1],
      ["C", 4, 0],
    ]);
    const late = setup(["A", "B", "C", "D"]);
    duelMode.join(late.game, "E");
    duelMode.join(late.game, "F");
    answerInOrderAndReveal(late.game, late.clock, [
      ["C", true],
      ["A", false],
    ]);
    late.game.session.next();
    expect(late.game.hostView().arenas).toHaveLength(3);
    answerInOrderAndReveal(late.game, late.clock, [
      ["A", true],
      ["F", true],
      ["E", false],
    ]);
    expect(late.game.lastRound!.arenas[0]!.duelists.find((d) => d.nickname === "A")!.points).toBe(3);
    expect(late.game.lastRound!.arenas[2]!.duelists.find((d) => d.nickname === "F")!.points).toBe(1);
    expect(late.game.hostView().players.map((p) => [p.nickname, p.points])).toEqual([
      ["A", 3],
      ["C", 1],
      ["F", 1],
      ["B", 0],
      ["D", 0],
      ["E", 0],
    ]);
  });

  test("the host ends the game while a question is open: it is settled first", () => {
    const { game, clock } = setup(["A", "B"]);
    clock.advance(INTRO_MS);
    answer(game, byName(game, "B"), true);
    game.session.end();
    expect(game.session.phase).toBe("podium");
    expect(game.played).toBe(1);
    expect(ladderNames(game)).toEqual(["B", "A"]);
    expect(game.hostView().awards).toEqual({
      mostArenaOneWins: { value: 1, nicknames: ["B"] },
      mostWins: { value: 1, nicknames: ["B"] },
      mostArenasClimbed: null,
    });
  });

  test("one player: an arena of their own, nobody moves", () => {
    const { game, clock } = setup(["Solo"], { rounds: 10 });
    expect(arenaNames(game)).toEqual([["Solo"]]);
    expect(game.playerView(byName(game, "Solo").id)!.opponents).toEqual([]);
    answerInOrderAndReveal(game, clock, [["Solo", true]]);
    expect(game.lastRound!.arenas).toEqual([
      { arena: 1, draw: false, duelists: [expect.objectContaining({ nickname: "Solo", correct: true, outcome: "stay", nextArena: 1 })] },
    ]);
    expect(byName(game, "Solo")).toMatchObject({ correct: 1, wins: 0, draws: 0 });
  });
});

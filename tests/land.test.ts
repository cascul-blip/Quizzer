import { describe, expect, test } from "bun:test";
import type { LandGame, LandPlayer } from "../src/server/game/land.ts";
import { buildLandResults, CONQUEST_MS, FEEDBACK_MS, landMode } from "../src/server/game/land.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import { STREAMED_COUNTDOWN_MS as COUNTDOWN_MS } from "../src/server/game/streamed-session.ts";
import { EMPTY, hexDistance, neighbors } from "../src/shared/land-board.ts";
import { LAND_EMPTY_MS } from "../src/shared/modes/land.ts";
import type { Quiz } from "../src/shared/quiz-schema.ts";
import { FakeClock, sampleQuiz, startContext } from "./helpers.ts";

function quiz(): Quiz {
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

function setup(names: string[], opts: { teams?: number; minutes?: number } = {}) {
  const clock = new FakeClock();
  let finished = 0;
  const lobby = new Lobby(quiz());
  lobby.setMode("land");
  lobby.setModeSettings("land", { teams: opts.teams ?? 2, minutes: opts.minutes ?? 5 });
  for (const n of names) lobby.join(n);
  const game = landMode.start(lobby.handoffFacts("land"), startContext({ clock, onFinish: () => finished++ })).game;
  return { clock, game, lobby, finished: () => finished };
}

function play(names: string[], opts?: Parameters<typeof setup>[1]) {
  const s = setup(names, opts);
  s.game.start();
  s.clock.advance(COUNTDOWN_MS);
  expect(s.game.session.phase).toBe("playing");
  return s;
}

const byName = (game: LandGame, name: string) => [...game.session.players.values()].find((p) => p.nickname === name)!;

function answer(game: LandGame, clock: FakeClock, p: LandPlayer, right: boolean) {
  const cur = game.playerView(p.id)!.question!;
  const option = right ? cur.options.indexOf("yes") : cur.options.findIndex((option) => option !== "yes");
  expect(game.session.answer(p.id, cur.seq, option)).not.toBeNull();
  clock.advance(FEEDBACK_MS);
}

function round(game: LandGame, clock: FakeClock, p: LandPlayer, right: number) {
  for (let i = 0; i < 3; i++) answer(game, clock, p, i < right);
}

function fund(p: LandPlayer, claims = 99) {
  p.claims = claims;
  p.state = "claim";
}

const ringAround = (game: LandGame, tile: number, radius: number) => game.owners.map((_, t) => t).filter((t) => hexDistance(game.size, tile, t) === radius);

describe("lobby → land", () => {
  test("settings are validated and teams are previewed", () => {
    const { lobby } = setup(["A", "B", "C"], { teams: 3 });
    expect(lobby.hostView().teams!.map((t) => t.members.map((m) => m.nickname))).toEqual([["A"], ["B"], ["C"]]);
    expect(() => lobby.setModeSettings("land", { teams: 1, minutes: 5 })).toThrow();
    expect(() => lobby.setModeSettings("land", { teams: 7, minutes: 5 })).toThrow();
    expect(() => lobby.setModeSettings("land", { teams: 2, minutes: 4 })).toThrow();
    for (const minutes of [3, 5, 7, 10]) lobby.setModeSettings("land", { teams: 2, minutes });
    expect(lobby.hostView().settings.land).toEqual({ teams: 2, minutes: 10, theme: "christmas" });
  });

  test("Christmas defaults, Classic persists across settings edits and reaches both screens", () => {
    const { lobby } = setup(["A", "B"]);
    expect(lobby.settings.land.theme).toBe("christmas");
    lobby.setModeSettings("land", { teams: 2, minutes: 5, theme: "classic" });
    lobby.setModeSettings("land", { teams: 3, minutes: 7 });
    expect(lobby.settings.land.theme).toBe("classic");
    const game = landMode.start(lobby.handoffFacts("land"), startContext()).game;
    expect(game.hostView().theme).toBe("classic");
    expect(game.playerView([...game.session.players.keys()][0]!)!.theme).toBe("classic");
    expect(() => lobby.setModeSettings("land", { teams: 3, minutes: 7, theme: "invalid" as "classic" })).toThrow("Unknown Land Grab theme");
    lobby.setModeSettings("land", { teams: 3, minutes: 7, theme: "christmas" });
    const winter = landMode.start(lobby.handoffFacts("land"), startContext()).game;
    expect(winter.hostView().theme).toBe("christmas");
    expect(winter.playerView([...winter.session.players.keys()][0]!)!.theme).toBe("christmas");
  });

  test("board size follows the team count and each team owns its starting tile", () => {
    for (const [teams, size] of [
      [2, 10],
      [4, 12],
      [6, 14],
    ] as const) {
      const { game } = setup(["A"], { teams });
      const v = game.hostView();
      expect(v.board.size).toBe(size);
      expect(v.board.owners).toHaveLength(size * size);
      expect(v.board.starts.map((s) => v.board.owners[s.tile])).toEqual(Array.from({ length: teams }, (_, i) => i));
      expect(v.teams.map((t) => t.tiles)).toEqual(Array(teams).fill(1));
    }
  });
});

describe("team placement", () => {
  test("lobby teams are kept, and a player with no lobby team goes to team 0", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("land");
    lobby.setModeSettings("land", { teams: 3, minutes: 5 });
    for (const n of ["A", "B", "C"]) lobby.join(n);
    const facts = lobby.handoffFacts("land");
    const [a, b] = [...lobby.players.keys()];
    const game = landMode.start(
      {
        ...facts,
        teams: new Map([
          [a!, 2],
          [b!, 1],
        ]),
      },
      startContext({ clock }),
    ).game;
    expect([...game.session.players.values()].map((p) => [p.nickname, p.team, p.firstTeam])).toEqual([
      ["A", 2, 2],
      ["B", 1, 1],
      ["C", 0, 0],
    ]);
  });

  test("a late joiner goes to the smallest team that is not knocked out, ties to the lowest index", () => {
    const { game } = play(["A", "B", "C", "D"], { teams: 4 });
    const a = byName(game, "A");
    fund(a);
    for (const t of ringAround(game, game.teams[1]!.start, 2)) game.place(a.id, t);
    expect(game.teams[1]!.out).toBe(true);
    game.session.kick(byName(game, "C").id);
    game.session.kick(byName(game, "D").id);
    expect(game.session.join("X").team).toBe(2);
    expect(game.session.join("Y").team).toBe(3);
    expect(game.session.join("Z").team).toBe(2);
  });

  test("a disconnected player still counts toward their team's size", () => {
    const { game } = play(["A", "B", "C", "D"], { teams: 2 });
    game.session.setConnected(byName(game, "B").id, false);
    game.session.setConnected(byName(game, "D").id, false);
    game.session.kick(byName(game, "C").id);
    expect(game.session.join("Late").team).toBe(0);
  });

  test("a conquered player's Podium place and results-sheet team follow their first team", () => {
    const { game, clock } = play(["A", "B", "C"], { teams: 3 });
    const a = byName(game, "A");
    const b = byName(game, "B");
    fund(a);
    for (const t of ringAround(game, game.teams[1]!.start, 2)) game.place(a.id, t);
    expect([b.team, b.firstTeam]).toEqual([0, 1]);
    game.session.end();
    clock.advance(1);
    expect(game.playerView(b.id)!.result).toMatchObject({ teamRank: 3, won: false });
    expect(game.playerView(a.id)!.result).toMatchObject({ teamRank: 1, won: true });
    expect(buildLandResults(game).rows.map((r) => [r[0], r[1], r[4]])).toEqual([
      ["Red", 1, "A"],
      ["Yellow", 2, "C"],
      ["Blue", 3, "B"],
    ]);
  });
});

describe("rounds of questions", () => {
  test("after 3 answers the player goes to the land with one claim per correct answer", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, false);
    expect(a.state).toBe("question");
    expect(game.playerView(a.id)!).toMatchObject({ state: "question", claims: 1, answered: 2, board: null });
    const lastQuestion = game.playerView(a.id)!.question!;
    answer(game, clock, a, true);
    const v = game.playerView(a.id)!;
    expect(v).toMatchObject({ state: "claim", claims: 2, answered: 0, question: null });
    expect(v.board!.size).toBe(10);
    expect(game.session.answer(a.id, lastQuestion.seq + 1, 0)).toBeNull();
  });

  test("no correct answers: the message shows for 4 s, then questions come back", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    answer(game, clock, a, false);
    answer(game, clock, a, false);
    const cur = game.playerView(a.id)!.question!;
    game.session.answer(a.id, cur.seq, 1);
    expect(game.playerView(a.id)!).toMatchObject({
      state: "empty",
      emptyRemainingMs: FEEDBACK_MS + LAND_EMPTY_MS,
      question: null,
      board: null,
      claimWait: null,
    });
    clock.advance(FEEDBACK_MS + LAND_EMPTY_MS - 1);
    expect(a.state).toBe("empty");
    expect(game.place(a.id, 0)).toBe(false);
    clock.advance(1);
    expect(game.playerView(a.id)!).toMatchObject({ state: "question", answered: 0 });
    expect(game.playerView(a.id)!.question).not.toBeNull();
  });

  test("Done banks claims during the after-answer wait without allowing an early answer; a later wrong answer opens claim play", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, false);
    const third = game.playerView(a.id)!.question!;
    expect(game.session.answer(a.id, third.seq, 1)).not.toBeNull();
    expect(game.done(a.id)).toBe(true);
    const back = game.playerView(a.id)!;
    expect(back).toMatchObject({ state: "question", claims: 1, board: null, claimWait: null });
    const fourth = back.question!;
    clock.advance(999);
    expect(game.session.answer(a.id, fourth.seq, 1)).toBeNull();
    clock.advance(1);
    expect(game.session.answer(a.id, fourth.seq, 1)).not.toBeNull();
    clock.advance(1000);
    answer(game, clock, a, false);
    const sixth = game.playerView(a.id)!.question!;
    expect(game.session.answer(a.id, sixth.seq, 1)).not.toBeNull();
    expect(game.playerView(a.id)!).toMatchObject({
      state: "claim",
      claims: 1,
      board: { size: 10 },
      claimWait: { activityKey: 6, remainingMs: 1000 },
      question: null,
      feedback: null,
    });
  });
});

describe("when play begins", () => {
  test("the countdown shows its time left and deals no questions; play begins at its end with the game length as time left", () => {
    const { game, clock } = setup(["A", "B"], { minutes: 5 });
    game.start();
    const a = byName(game, "A");
    expect(game.playerView(a.id)!).toMatchObject({ phase: "countdown", remainingMs: COUNTDOWN_MS, question: null });
    expect(game.hostView()).toMatchObject({ phase: "countdown", remainingMs: COUNTDOWN_MS });
    clock.advance(COUNTDOWN_MS - 1);
    expect(game.playerView(a.id)!).toMatchObject({ phase: "countdown", remainingMs: 1, question: null });
    clock.advance(1);
    expect(game.playerView(a.id)!).toMatchObject({ phase: "playing", remainingMs: 5 * 60_000, state: "question" });
    expect(game.playerView(a.id)!.question).not.toBeNull();
    expect(game.hostView()).toMatchObject({ phase: "playing", remainingMs: 5 * 60_000 });
  });

  test("a player who joins during the countdown gets their first question when play begins, not on joining", () => {
    const { game, clock } = setup(["A", "B"]);
    game.start();
    const z = game.session.join("Z");
    expect(game.playerView(z.id)!.question).toBeNull();
    clock.advance(COUNTDOWN_MS);
    expect(game.playerView(z.id)!.question).not.toBeNull();
  });

  test("a player who joins after play begins gets a question on joining", () => {
    const { game } = play(["A", "B"]);
    const z = game.session.join("Z");
    expect(game.playerView(z.id)!).toMatchObject({ state: "question", answered: 0 });
    expect(game.playerView(z.id)!.question).not.toBeNull();
  });
});

describe("placing tiles", () => {
  test("a tile costs one claim; the player returns to questions when they run out", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, false);
    const question = game.playerView(a.id)!.question!;
    expect(game.session.answer(a.id, question.seq, 0)).not.toBeNull();
    clock.advance(999);
    expect(game.place(a.id, 0)).toBe(false);
    clock.advance(1);
    expect(game.place(a.id, 0)).toBe(true);
    expect(game.owners[0]).toBe(0);
    expect(game.playerView(a.id)!).toMatchObject({ state: "claim", claims: 1, teamTiles: 2 });
    expect(game.place(a.id, 0)).toBe(false);
    expect(game.place(a.id, 1)).toBe(true);
    expect(game.playerView(a.id)!).toMatchObject({ state: "question", claims: 0, teamTiles: 3, me: { placed: 2, stolen: 0 } });
    expect(game.hostView().lastPlace).toMatchObject({ tile: 1, team: 0, stolen: false });
    expect(game.place(a.id, 2)).toBe(false);
  });

  test("stealing costs 2 claims; one claim isn't enough", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    round(game, clock, b, 1);
    game.place(b.id, 55);
    round(game, clock, a, 1);
    expect(game.place(a.id, 55)).toBe(false);
    expect(game.done(a.id)).toBe(true);
    answer(game, clock, a, true);
    answer(game, clock, a, true);
    const sixth = game.playerView(a.id)!.question!;
    expect(game.session.answer(a.id, sixth.seq, 1)).not.toBeNull();
    clock.advance(999);
    expect(game.place(a.id, 55)).toBe(false);
    clock.advance(1);
    expect(game.place(a.id, 55)).toBe(true);
    expect(game.owners[55]).toBe(0);
    expect(a).toMatchObject({ claims: 1, stolen: 1, state: "claim" });
    expect(game.hostView().lastPlace).toMatchObject({ tile: 55, stolen: true });
  });

  test("tiles on or next to an opposing start are refused", () => {
    const { game } = play(["A", "B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    fund(a);
    fund(b);
    const blueStart = game.teams[1]!.start;
    expect(game.place(a.id, blueStart)).toBe(false);
    for (const n of neighbors(game.size, blueStart)) expect(game.place(a.id, n)).toBe(false);
    expect(game.place(b.id, neighbors(game.size, blueStart)[0]!)).toBe(true);
    expect(game.place(a.id, -1)).toBe(false);
    expect(game.place(a.id, 1000)).toBe(false);
  });

  test("a tile 2 steps from an opposing start costs 2 claims; around your own start it costs 1", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    const [theirs, mine] = [ringAround(game, game.teams[1]!.start, 2), ringAround(game, game.teams[0]!.start, 2)];
    round(game, clock, a, 1);
    expect(game.place(a.id, theirs[0]!)).toBe(false);
    expect(game.place(a.id, mine[0]!)).toBe(true);
    round(game, clock, a, 3);
    expect(game.place(a.id, theirs[0]!)).toBe(true);
    expect(a).toMatchObject({ claims: 1, stolen: 0, state: "claim" });
    fund(b, 2);
    expect(game.place(b.id, theirs[0]!)).toBe(true);
    expect(b.claims).toBe(0);
    fund(a, 2);
    expect(game.place(a.id, theirs[0]!)).toBe(true);
    expect(a.claims).toBe(0);
  });

  test("a player with claims but nothing affordable goes straight back to questions", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    game.owners.forEach((o, t) => {
      if (o === EMPTY) game.owners[t] = 1;
    });
    round(game, clock, a, 1);
    expect(a).toMatchObject({ state: "question", claims: 1 });
    round(game, clock, a, 1);
    expect(a).toMatchObject({ state: "claim", claims: 2 });
  });
});

describe("surrounding", () => {
  test("closing a ring captures everything inside, including enemy tiles", () => {
    const { game } = play(["A", "B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    fund(a);
    fund(b);
    const mid = 8 * 10 + 4;
    game.place(b.id, mid);
    const ring = neighbors(game.size, mid);
    for (const t of ring.slice(1)) game.place(a.id, t);
    expect(game.owners[mid]).toBe(1);
    expect(game.hostView().lastCapture).toBeNull();
    game.place(a.id, ring[0]!);
    expect(game.owners[mid]).toBe(0);
    expect(game.hostView().lastCapture).toMatchObject({ team: 0, nickname: "A", tiles: [mid], knockedOut: [] });
    expect(a.captured).toBe(1);
    expect(game.hostView().teams.map((t) => t.tiles)).toEqual([8, 1]);
  });

  test("walling off a corner captures nothing", () => {
    const { game } = play(["A", "B"]);
    const a = byName(game, "A");
    fund(a);
    for (const t of neighbors(game.size, 0)) game.place(a.id, t);
    expect(game.owners[0]).toBe(EMPTY);
    expect(game.hostView().lastCapture).toBeNull();
  });

  test("surrounding a start knocks the team out: its land and players join the conquerors", () => {
    const { game, clock, finished } = play(["A", "B", "C"], { teams: 3 });
    const a = byName(game, "A");
    const b = byName(game, "B");
    fund(a);
    fund(b, 3);
    const far = 0;
    game.place(b.id, far);
    const ring = ringAround(game, game.teams[1]!.start, 2);
    expect(ring).toHaveLength(12);
    for (const t of ring) expect(game.place(a.id, t)).toBe(true);
    expect(game.teams[1]).toMatchObject({ out: true, conqueredBy: 0, outOrder: 1 });
    expect(game.owners[game.teams[1]!.start]).toBe(0);
    expect(game.owners[far]).toBe(0);
    expect(game.owners.includes(1)).toBe(false);
    const ownStart = 1;
    const blueStartAndNeighbours = 7;
    const blueFarTile = 1;
    expect(game.teamTiles(0)).toBe(ownStart + ring.length + blueStartAndNeighbours + blueFarTile);
    expect(game.hostView().lastCapture).toMatchObject({ team: 0, knockedOut: [1] });
    expect(game.session.phase).toBe("playing");
    expect(finished()).toBe(0);

    const bv = game.playerView(b.id)!;
    expect(bv.team.name).toBe("Red");
    expect(bv.conquered).toMatchObject({ from: "Blue", by: "Red" });
    expect(bv).toMatchObject({ state: "claim", claims: 2 });
    expect(game.place(b.id, 5)).toBe(true);
    expect(game.owners[5]).toBe(0);
    expect(game.costFor(2, neighbors(game.size, game.teams[1]!.start)[0]!)).toBe(2);

    const host = game.hostView();
    expect(host.teams.map((t) => [t.name, t.out, t.members.map((m) => m.nickname)])).toEqual([
      ["Red", false, ["A", "B"]],
      ["Blue", true, []],
      ["Yellow", false, ["C"]],
    ]);
    expect(host.board.starts[1]).toMatchObject({ team: 1, out: true });
    expect(game.session.join("Late").team).toBe(2);
    clock.advance(1);
  });

  test("the game ends early when only one team is left", () => {
    const { game, clock, finished } = play(["A", "B"]);
    const a = byName(game, "A");
    fund(a);
    for (const t of ringAround(game, game.teams[1]!.start, 2)) game.place(a.id, t);
    expect(game.session.phase).toBe("conquered");
    expect(finished()).toBe(0);
    expect(game.place(a.id, 0)).toBe(false);
    clock.advance(CONQUEST_MS);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    expect(game.playerView(a.id)!.result).toMatchObject({ teamRank: 1, teamCount: 2, won: true });
    expect(game.playerView(byName(game, "B").id)!.result).toMatchObject({ teamRank: 2, won: false });
    clock.advance(10 * 60_000);
    expect(finished()).toBe(1);
  });
});

describe("results", () => {
  test("time runs out: most tiles wins, correct answers break ties", () => {
    const { game, clock, finished } = play(["A", "B", "C"], { teams: 3, minutes: 3 });
    const [a, b, c] = ["A", "B", "C"].map((n) => byName(game, n)) as [LandPlayer, LandPlayer, LandPlayer];
    round(game, clock, a, 1);
    game.place(a.id, 0);
    round(game, clock, b, 2);
    game.place(b.id, 1);
    game.done(b.id);
    round(game, clock, c, 3);
    for (const t of [2, 3, 4]) game.place(c.id, t);
    expect(game.rankedTeams().map((t) => [t.name, t.rank, t.tiles])).toEqual([
      ["Yellow", 1, 4],
      ["Blue", 2, 2],
      ["Red", 3, 2],
    ]);
    const nextQuestion = game.playerView(a.id)!.question!;
    clock.advance(3 * 60_000);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    const host = game.hostView();
    expect(host.phase).toBe("podium");
    expect(host.awards).toEqual({
      mostCorrect: { value: 3, nicknames: ["C"] },
      topSettler: { value: 3, nicknames: ["C"] },
      topSurrounder: null,
    });
    expect(game.playerView(c.id)!.result).toEqual({ teamRank: 1, teamCount: 3, tiles: 4, won: true, awards: ["Most correct answers", "Top settler"] });
    expect(game.playerView(a.id)!.result).toMatchObject({ teamRank: 3, won: false });
    expect(game.session.answer(a.id, nextQuestion.seq, 0)).toBeNull();
  });

  test("equal teams share a rank; knocked-out teams come last", () => {
    const { game } = play(["A", "B", "C"], { teams: 3 });
    expect(game.rankedTeams().map((t) => t.rank)).toEqual([1, 1, 1]);
    const a = byName(game, "A");
    fund(a);
    for (const t of ringAround(game, game.teams[2]!.start, 2)) game.place(a.id, t);
    expect(game.rankedTeams().map((t) => [t.name, t.rank])).toEqual([
      ["Red", 1],
      ["Blue", 2],
      ["Yellow", 3],
    ]);
  });

  test("the results sheet lists players under the team they started on", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    round(game, clock, a, 2);
    game.place(a.id, 0);
    fund(a);
    for (const t of ringAround(game, game.teams[1]!.start, 2)) game.place(a.id, t);
    clock.advance(CONQUEST_MS);
    const results = buildLandResults(game);
    expect(results.header).toEqual([
      "Team",
      "Team rank",
      "Team tiles",
      "Knocked out by",
      "Nickname",
      "Correct",
      "Wrong",
      "Accuracy %",
      "Tiles placed",
      "Tiles stolen",
      "Tiles surrounded",
    ]);
    expect(results.rows).toEqual([
      ["Red", 1, 21, "", "A", 2, 1, 67, 13, 0, 7],
      ["Blue", 2, 0, "Red", "B", 0, 0, "", 0, 0, 0],
    ]);
  });

  test("a conquest cancels a pending message timer: no timer fires after it", () => {
    const clock = new FakeClock();
    let activity = 0;
    const lobby = new Lobby(quiz());
    lobby.setMode("land");
    lobby.setModeSettings("land", { teams: 2, minutes: 5 });
    for (const n of ["A", "B"]) lobby.join(n);
    const game = landMode.start(lobby.handoffFacts("land"), startContext({ clock, onActivity: () => activity++ })).game;
    game.start();
    clock.advance(COUNTDOWN_MS);
    const b = byName(game, "B");
    for (let i = 0; i < 2; i++) answer(game, clock, b, false);
    expect(game.session.answer(b.id, game.playerView(b.id)!.question!.seq, 1)).not.toBeNull();
    expect(b.state).toBe("empty");
    // why: B's message timer is due 1 s into the conquest.
    clock.advance(FEEDBACK_MS + LAND_EMPTY_MS - 1000);
    const a = byName(game, "A");
    fund(a);
    for (const t of ringAround(game, game.teams[1]!.start, 2)) game.place(a.id, t);
    expect(game.session.phase).toBe("conquered");
    const before = activity;
    clock.advance(10 * 60_000);
    expect(game.session.phase).toBe("podium");
    expect(activity).toBe(before);
    expect(b.state).toBe("empty");
  });

  test("kicking a player on the message screen cancels their timer", () => {
    const { game, clock } = play(["A", "B"]);
    const a = byName(game, "A");
    for (let i = 0; i < 2; i++) answer(game, clock, a, false);
    expect(game.session.answer(a.id, game.playerView(a.id)!.question!.seq, 1)).not.toBeNull();
    expect(game.session.kick(a.id)?.nickname).toBe("A");
    clock.advance(LAND_EMPTY_MS + FEEDBACK_MS);
    expect(game.session.players.has(a.id)).toBe(false);
  });
});

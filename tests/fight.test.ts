import { describe, expect, test } from "bun:test";
import type { FightGame, FightPlayer } from "../src/server/game/fight.ts";
import { buildFightResults, COLLAPSE_MS, DECISION_GRACE_MS, FEEDBACK_MS, fightMode, RESULT_MS } from "../src/server/game/fight.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import { records } from "../src/server/game/results.ts";
import { STREAMED_COUNTDOWN_MS as COUNTDOWN_MS } from "../src/server/game/streamed-session.ts";
import { viewKey } from "../src/server/view-delivery.ts";
import { launchVector, MAX_PULL, simulate } from "../src/shared/fight-physics.ts";
import { CORRECT_PER_DECISION, DECISION_MS, FIGHT_MAX_DAMAGE, REPAIR_MS } from "../src/shared/modes/fight.ts";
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

function setup(names: string[], hill: "low" | "medium" | "high" | "random" = "medium") {
  const clock = new FakeClock();
  let finished = 0;
  const lobby = new Lobby(quiz());
  lobby.setMode("fight");
  lobby.setModeSettings("fight", { hill });
  for (const n of names) lobby.join(n);
  const game = fightMode.start(lobby.handoffFacts("fight"), startContext({ clock, onFinish: () => finished++ })).game;
  game.start();
  clock.advance(COUNTDOWN_MS);
  expect(game.session.phase).toBe("playing");
  return { clock, game, lobby, finished: () => finished };
}

const byName = (game: FightGame, name: string) => [...game.session.players.values()].find((p) => p.nickname === name)!;

function answer(game: FightGame, clock: FakeClock, p: FightPlayer, right: boolean) {
  const cur = game.playerView(p.id)!.question!;
  const option = right ? cur.options.indexOf("yes") : cur.options.findIndex((option) => option !== "yes");
  expect(game.session.answer(p.id, cur.seq, option)).not.toBeNull();
  clock.advance(FEEDBACK_MS);
  return cur.seq + 1;
}

function earnDecision(game: FightGame, clock: FakeClock, p: FightPlayer) {
  for (let i = 1; i < CORRECT_PER_DECISION; i++) answer(game, clock, p, true);
  return answer(game, clock, p, true);
}

function pullFor(game: FightGame, team: number, target: number | "ground") {
  for (let angle = -80; angle <= 260; angle += 1) {
    for (let pull = 20; pull <= MAX_PULL; pull += 3) {
      const rad = (angle * Math.PI) / 180;
      const dx = -Math.cos(rad) * pull;
      const dy = -Math.sin(rad) * pull;
      const v = launchVector(dx, dy)!;
      const { impact, durationMs } = simulate(game.terrain, team, v.vx, v.vy);
      if (target === "ground" ? impact.kind === "ground" : impact.kind === "tower" && impact.team === target) return { dx, dy, durationMs };
    }
  }
  throw new Error("no pull found");
}

function shoot(game: FightGame, clock: FakeClock, p: FightPlayer, target: number | "ground") {
  earnDecision(game, clock, p);
  if (p.state === "decide") expect(game.choose(p.id, "attack")).toBe(true);
  const { dx, dy, durationMs } = pullFor(game, p.team, target);
  expect(game.fire(p.id, dx, dy)).not.toBeNull();
  clock.advance(durationMs + RESULT_MS);
}

describe("lobby → fight", () => {
  test("always Red vs Blue, split by join order, with a preview in the lobby", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("fight");
    for (const n of ["A", "B", "C"]) lobby.join(n);
    expect(lobby.hostView().teams!.map((t) => [t.name, t.members.map((m) => m.nickname)])).toEqual([
      ["Red", ["A", "C"]],
      ["Blue", ["B"]],
    ]);
    const game = fightMode.start(lobby.handoffFacts("fight"), startContext({ clock })).game;
    expect(game.teams.map((t) => t.name)).toEqual(["Red", "Blue"]);
    expect([...game.session.players.values()].map((p) => p.team)).toEqual([0, 1, 0]);
  });

  test("late joiners go to the smaller team", () => {
    const { game } = setup(["A", "B", "C"]);
    expect(game.session.join("D").team).toBe(1);
    expect(game.session.join("E").team).toBe(0);
  });

  test("lobby teams are kept, and a player with no lobby team goes to team 0", () => {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("fight");
    for (const n of ["A", "B", "C"]) lobby.join(n);
    const facts = lobby.handoffFacts("fight");
    const [a, b] = [...lobby.players.keys()];
    const game = fightMode.start(
      {
        ...facts,
        teams: new Map([
          [a!, 1],
          [b!, 1],
        ]),
      },
      startContext({ clock }),
    ).game;
    expect([...game.session.players.values()].map((p) => [p.nickname, p.team])).toEqual([
      ["A", 1],
      ["B", 1],
      ["C", 0],
    ]);
  });

  test("a late joiner on equally small teams goes to the lowest index", () => {
    const { game } = setup(["A", "B", "C"]);
    game.session.kick(byName(game, "A").id);
    expect(game.session.join("Late").team).toBe(0);
  });

  test("a disconnected player still counts toward their team's size", () => {
    const { game } = setup(["A", "B", "C"]);
    game.session.setConnected(byName(game, "A").id, false);
    game.session.setConnected(byName(game, "C").id, false);
    expect(game.session.join("Late").team).toBe(1);
  });

  test("hill setting: fixed or random", () => {
    expect(setup(["A"], "high").game.hill).toBe("high");
    expect(["low", "medium", "high"]).toContain(setup(["A"], "random").game.hill);
    const lobby = new Lobby(quiz());
    expect(() => lobby.setModeSettings("fight", { hill: "huge" as never })).toThrow();
  });
});

describe("decisions", () => {
  test("every 4th correct answer earns a decision; wrong answers don't reset the count", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    answer(game, clock, a, true);
    answer(game, clock, a, false);
    answer(game, clock, a, true);
    answer(game, clock, a, true);
    expect(a.state).toBe("question");
    expect(game.playerView(a.id)!.towardDecision).toBe(3);
    const nextSeq = answer(game, clock, a, true);
    expect(a.state).toBe("aim");
    expect(game.playerView(a.id)!.question).toBeNull();
    expect(game.playerView(a.id)!.decisionRemainingMs).toBe(0);
    expect(game.session.answer(a.id, nextSeq, 0)).toBeNull();
  });

  test("with a damaged tower the player chooses; rebuild takes REPAIR_MS, then repairs one damage", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    shoot(game, clock, b, 0);
    expect(game.teams[0]!.damage).toBe(1);
    const nextSeq = earnDecision(game, clock, a);
    expect(a.state).toBe("decide");
    expect(game.choose(a.id, "rebuild")).toBe(true);
    expect(a.state).toBe("repair");
    expect(game.playerView(a.id)!.repairRemainingMs).toBe(REPAIR_MS);
    expect(game.hostView().teams.map((t) => t.repairing)).toEqual([true, false]);
    expect(game.playerView(a.id)!.question).toBeNull();
    expect(game.session.answer(a.id, nextSeq, 0)).toBeNull();
    clock.advance(REPAIR_MS - 1);
    expect(game.teams[0]!.damage).toBe(1);
    expect(a.rebuilds).toBe(0);
    clock.advance(1);
    expect(game.teams[0]!.damage).toBe(0);
    expect(a.rebuilds).toBe(1);
    expect(a.state).toBe("question");
    expect(game.playerView(a.id)!.lastRepair).toMatchObject({ repaired: true });
    expect(game.hostView().teams[0]!.repairing).toBe(false);
    expect(game.hostView().events.at(-1)).toMatchObject({ kind: "rebuild", nickname: "A", team: 0 });
  });

  test("a repair is wasted if teammates already fixed the tower", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    const [a, b, c] = ["A", "B", "C"].map((n) => byName(game, n)) as [FightPlayer, FightPlayer, FightPlayer];
    shoot(game, clock, b, 0);
    earnDecision(game, clock, a);
    earnDecision(game, clock, c);
    expect(game.choose(a.id, "rebuild")).toBe(true);
    clock.advance(100);
    // why: the tower stays damaged until A finishes, so C can start a rebuild too.
    expect(game.choose(c.id, "rebuild")).toBe(true);
    clock.advance(REPAIR_MS);
    expect(game.teams[0]!.damage).toBe(0);
    expect(a.rebuilds).toBe(1);
    expect(c.rebuilds).toBe(0);
    expect(c.state).toBe("question");
    expect(game.playerView(c.id)!.lastRepair).toMatchObject({ repaired: false });
  });

  test("a repair never lands if the tower falls first", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    for (let i = 0; i < FIGHT_MAX_DAMAGE - 1; i++) shoot(game, clock, b, 0);
    earnDecision(game, clock, a);
    earnDecision(game, clock, b);
    expect(game.choose(a.id, "rebuild")).toBe(true);
    const { dx, dy, durationMs } = pullFor(game, 1, 0);
    expect(durationMs).toBeLessThan(REPAIR_MS);
    game.fire(b.id, dx, dy);
    clock.advance(durationMs);
    expect(game.session.phase).toBe("collapse");
    clock.advance(REPAIR_MS);
    expect(game.teams[0]!.damage).toBe(FIGHT_MAX_DAMAGE);
    expect(a.rebuilds).toBe(0);
  });

  test("taking too long to choose attack or rebuild forfeits the move", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    shoot(game, clock, byName(game, "B"), 0);
    earnDecision(game, clock, a);
    expect(a.state).toBe("decide");
    expect(game.playerView(a.id)!.decisionRemainingMs).toBe(DECISION_MS - FEEDBACK_MS);
    clock.advance(DECISION_MS + DECISION_GRACE_MS);
    expect(a.state).toBe("question");
    expect(game.choose(a.id, "attack")).toBeNull();
    expect(a.shots).toBe(0);
  });

  test("aiming has no time limit, whether chosen or skipped to", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    earnDecision(game, clock, a);
    expect(a.state).toBe("aim");
    clock.advance(DECISION_MS * 10);
    expect(a.state).toBe("aim");
    expect(game.fire(a.id, -100, -100)).not.toBeNull();

    const s = setup(["C", "D"]);
    const c = byName(s.game, "C");
    shoot(s.game, s.clock, byName(s.game, "D"), 0);
    earnDecision(s.game, s.clock, c);
    s.clock.advance(DECISION_MS - FEEDBACK_MS - 1);
    expect(s.game.choose(c.id, "attack")).toBe(true);
    s.clock.advance(DECISION_MS * 10);
    expect(c.state).toBe("aim");
    expect(s.game.playerView(c.id)!.decisionRemainingMs).toBe(0);
    expect(s.game.fire(c.id, -100, -100)).not.toBeNull();
  });

  test("a too-short pull is rejected and the player can aim again", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    earnDecision(game, clock, a);
    expect(game.fire(a.id, 2, 2)).toBeNull();
    expect(a.state).toBe("aim");
  });
});

describe("shots", () => {
  test("damage lands when the shot arrives, then the thrower returns to questions", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    earnDecision(game, clock, a);
    const { dx, dy, durationMs } = pullFor(game, 0, 1);
    const shot = game.fire(a.id, dx, dy)!;
    expect(shot.impact).toMatchObject({ kind: "tower", team: 1 });
    expect(a.state).toBe("watch");
    expect(game.playerView(a.id)!.shot?.id).toBe(shot.id);
    expect(game.hostView().shots.map((s) => s.id)).toEqual([shot.id]);
    clock.advance(durationMs - 1);
    expect(game.teams[1]!.damage).toBe(0);
    clock.advance(1);
    expect(game.teams[1]!.damage).toBe(1);
    expect(a.hits).toBe(1);
    expect(a.state).toBe("watch");
    clock.advance(RESULT_MS);
    expect(a.state).toBe("question");
    expect(game.hostView().events.at(-1)).toMatchObject({ kind: "hit", nickname: "A" });
  });

  test("a decider's view key ignores the decision countdown running down, so it isn't re-sent", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    shoot(game, clock, byName(game, "B"), 0);
    earnDecision(game, clock, a);
    expect(a.state).toBe("decide");
    const before = game.playerView(a.id)!;
    const key = viewKey(before, clock.now());
    clock.t += 1000;
    const after = game.playerView(a.id)!;
    expect(after.decisionRemainingMs).toBe(before.decisionRemainingMs - 1000);
    expect(viewKey(after, clock.now())).toBe(key);
  });

  test("a watcher's view key ignores the shot clock running up, so it isn't re-sent", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    earnDecision(game, clock, a);
    const { dx, dy, durationMs } = pullFor(game, 0, 1);
    game.fire(a.id, dx, dy);
    clock.t += 100;
    const before = game.playerView(a.id)!;
    const key = viewKey(before, clock.now());
    const step = Math.floor((durationMs - 100) / 2);
    clock.t += step;
    const after = game.playerView(a.id)!;
    expect(after.shot!.elapsedMs).toBe(before.shot!.elapsedMs + step);
    expect(viewKey(after, clock.now())).toBe(key);
  });

  test("friendly fire damages your own tower but doesn't count as a hit", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    shoot(game, clock, a, 0);
    expect(game.teams[0]!.damage).toBe(1);
    expect(a.hits).toBe(0);
    expect(a.friendlyHits).toBe(1);
    expect(game.hostView().events.at(-1)!.kind).toBe("friendly");
  });

  test("ground hits carve a crater", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    earnDecision(game, clock, a);
    const { dx, dy, durationMs } = pullFor(game, 0, "ground");
    const before = [...game.terrain];
    const shot = game.fire(a.id, dx, dy)!;
    clock.advance(durationMs);
    expect(game.terrain).not.toEqual(before);
    const i = Math.round(shot.impact.x / 5);
    expect(game.terrain[i]!).toBeLessThan(before[i]!);
  });
});

describe("end of game", () => {
  test("the 5th hit collapses the tower, then the podium: the other team wins", () => {
    const { game, clock, finished } = setup(["A", "B"]);
    const a = byName(game, "A");
    for (let i = 0; i < FIGHT_MAX_DAMAGE - 1; i++) shoot(game, clock, a, 1);
    expect(game.session.phase).toBe("playing");
    earnDecision(game, clock, a);
    const { dx, dy, durationMs } = pullFor(game, 0, 1);
    game.fire(a.id, dx, dy);
    clock.advance(durationMs);
    expect(game.session.phase).toBe("collapse");
    expect(game.hostView().outcome).toEqual({ winner: 0, reason: "destroyed" });
    expect(finished()).toBe(0);
    clock.advance(COLLAPSE_MS);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    expect(game.playerView(a.id)!.result).toEqual({ outcome: { winner: 0, reason: "destroyed" }, awards: ["Top gunner", "Most correct answers"] });
    expect(game.hostView().awards!.topGunner).toEqual({ value: 5, nicknames: ["A"] });
  });

  test("the collapse is not answering: a thrower's question and feedback flash are hidden while the tower falls", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    const b = byName(game, "B");
    for (let i = 0; i < FIGHT_MAX_DAMAGE - 1; i++) shoot(game, clock, a, 1);
    earnDecision(game, clock, a);
    const { dx, dy, durationMs } = pullFor(game, 0, 1);
    expect(durationMs).toBeGreaterThan(500);
    game.fire(a.id, dx, dy);
    clock.advance(durationMs - 500);
    // why: the shot must land while B's flash is still showing.
    const question = game.playerView(b.id)!.question!;
    expect(game.session.answer(b.id, question.seq, question.options.indexOf("yes"))).not.toBeNull();
    expect(game.playerView(b.id)!.feedback).not.toBeNull();
    clock.advance(500);
    expect(game.session.phase).toBe("collapse");
    expect(game.playerView(b.id)).toMatchObject({ question: null, feedback: null });
  });

  test("a player who joins during the collapse is dealt no question", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    for (let i = 0; i < FIGHT_MAX_DAMAGE; i++) shoot(game, clock, a, 1);
    expect(game.session.phase).toBe("collapse");
    const late = game.session.join("C");
    expect(game.playerView(late.id)!.question).toBeNull();
  });

  test("host end: least damaged tower wins", () => {
    const { game, clock } = setup(["A", "B"]);
    shoot(game, clock, byName(game, "B"), 0);
    game.session.end();
    expect(game.session.phase).toBe("podium");
    expect(game.outcome).toEqual({ winner: 1, reason: "damage" });
  });

  test("host end with equal damage: more correct answers wins, otherwise a draw", () => {
    const s = setup(["A", "B"]);
    answer(s.game, s.clock, byName(s.game, "B"), true);
    s.game.session.end();
    expect(s.game.outcome).toEqual({ winner: 1, reason: "correct" });

    const t = setup(["A", "B"]);
    t.game.session.end();
    expect(t.game.outcome).toEqual({ winner: null, reason: "draw" });
  });

  test("shots still in the air when a tower falls don't count", () => {
    const { game, clock } = setup(["A", "B", "C"]);
    const a = byName(game, "A");
    const c = byName(game, "C");
    for (let i = 0; i < FIGHT_MAX_DAMAGE - 1; i++) shoot(game, clock, a, 1);
    earnDecision(game, clock, a);
    earnDecision(game, clock, c);
    game.choose(c.id, "attack");
    const pa = pullFor(game, 0, 1);
    game.fire(a.id, pa.dx, pa.dy);
    // why: a slower lob from C stays in flight when A's shot lands.
    game.fire(c.id, pa.dx * 0.99, pa.dy * 1.02);
    clock.advance(pa.durationMs);
    expect(game.session.phase).toBe("collapse");
    clock.advance(5000);
    expect(game.teams[1]!.damage).toBe(FIGHT_MAX_DAMAGE);
    expect(c.hits).toBe(0);
  });

  test("results sheet lists the winners first", () => {
    const { game, clock } = setup(["A", "B"]);
    shoot(game, clock, byName(game, "B"), 0);
    game.session.end();
    const rows = records(buildFightResults(game));
    expect(rows[0]).toMatchObject({ Team: "Blue", Result: "Won", "Tower damage": 0, Nickname: "B", "Enemy hits": 1 });
    expect(rows[1]).toMatchObject({ Team: "Red", Result: "Lost", "Tower damage": 1, Nickname: "A" });
  });

  test("results sheet marks every player Draw when neither team wins", () => {
    const { game } = setup(["A", "B"]);
    game.session.end();
    expect(records(buildFightResults(game)).map((r) => [r.Nickname, r.Team, r.Result])).toEqual([
      ["A", "Red", "Draw"],
      ["B", "Blue", "Draw"],
    ]);
  });
});

describe("fight themes", () => {
  test("theme and hill changes preserve each other, and reach host and phones", () => {
    const lobby = new Lobby(quiz());
    lobby.setMode("fight");
    lobby.setModeSettings("fight", { hill: "high" });
    lobby.setModeSettings("fight", { theme: "christmas" });
    expect(lobby.hostView().settings.fight).toEqual({ hill: "high", theme: "christmas" });
    lobby.setModeSettings("fight", { hill: "low" });
    expect(lobby.settings.fight.theme).toBe("christmas");
    const player = lobby.join("Baker");
    const game = fightMode.start(lobby.handoffFacts("fight"), startContext()).game;
    expect(game.hill).toBe("low");
    expect(game.hostView().theme).toBe("christmas");
    expect(game.playerView(player.id)?.theme).toBe("christmas");
    const late = game.session.join("Late baker");
    expect(game.playerView(late.id)?.theme).toBe("christmas");
    game.session.dispose();
  });

  test("Christmas is the fallback, invalid themes are rejected, and a running game's theme is fixed", () => {
    const lobby = new Lobby(quiz());
    expect(lobby.hostView().settings.fight.theme).toBe("christmas");
    const game = fightMode.start(lobby.handoffFacts("fight"), startContext()).game;
    expect(game.theme).toBe("christmas");
    expect(() => lobby.setModeSettings("fight", { theme: "other" as "classic" })).toThrow("Unknown fight theme");
    lobby.setModeSettings("fight", { theme: "classic" });
    const normal = fightMode.start(lobby.handoffFacts("fight"), startContext()).game;
    expect(normal.theme).toBe("classic");
    normal.session.dispose();
    expect(game.theme).toBe("christmas");
    game.session.dispose();
  });
});

describe("when play begins", () => {
  function unstarted(names: string[]) {
    const clock = new FakeClock();
    const lobby = new Lobby(quiz());
    lobby.setMode("fight");
    for (const n of names) lobby.join(n);
    const game = fightMode.start(lobby.handoffFacts("fight"), startContext({ clock })).game;
    return { clock, game };
  }

  test("play begins at the end of the countdown, dealing everyone a question", () => {
    const { game, clock } = unstarted(["A", "B"]);
    const a = byName(game, "A");
    game.start();
    expect(game.playerView(a.id)).toMatchObject({ phase: "countdown", phaseRemainingMs: COUNTDOWN_MS, question: null });
    clock.advance(COUNTDOWN_MS - 1);
    expect(game.playerView(a.id)).toMatchObject({ phase: "countdown", question: null });
    clock.advance(1);
    expect(game.playerView(a.id)!.phase).toBe("playing");
    expect(game.playerView(a.id)!.question).not.toBeNull();
    expect(game.playerView(byName(game, "B").id)!.question).not.toBeNull();
  });

  test("a player who joins during the countdown gets a first question when play begins; one who joins later gets one on joining", () => {
    const { game, clock } = unstarted(["A"]);
    game.start();
    const early = game.session.join("Early");
    expect(game.playerView(early.id)!.question).toBeNull();
    clock.advance(COUNTDOWN_MS);
    expect(game.playerView(early.id)!.question).not.toBeNull();
    const late = game.session.join("Late");
    expect(game.playerView(late.id)!.question).not.toBeNull();
  });

  test("timed phases: the countdown, an untimed playing phase, then the collapse", () => {
    const { game, clock } = setup(["A", "B"]);
    const a = byName(game, "A");
    expect(game.hostView()).toMatchObject({ phase: "playing", phaseRemainingMs: 0 });
    clock.advance(10 * 60_000);
    expect(game.hostView()).toMatchObject({ phase: "playing", phaseRemainingMs: 0 });
    for (let i = 0; i < FIGHT_MAX_DAMAGE; i++) shoot(game, clock, a, 1);
    expect(game.hostView().phase).toBe("collapse");
    expect(game.playerView(a.id)!.phaseRemainingMs).toBe(COLLAPSE_MS - RESULT_MS);
  });
});

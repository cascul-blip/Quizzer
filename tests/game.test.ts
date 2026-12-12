import { describe, expect, spyOn, test } from "bun:test";
import type { ClassicGame } from "../src/server/game/classic.ts";
import { AUTO_LEADERBOARD_MS, AUTO_REVEAL_MS, GameError, GRACE_MS, INTRO_MS, preparePlayOrder } from "../src/server/game/classic.ts";
import { classicMode } from "../src/server/game/classic-entry.ts";
import { fightMode } from "../src/server/game/fight.ts";
import { landMode } from "../src/server/game/land.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import { towerMode } from "../src/server/game/tower.ts";
import { classicGame, FakeClock, sampleQuiz, startContext } from "./helpers.ts";

function setup(opts: { pacing?: "manual" | "auto" } = {}) {
  const clock = new FakeClock();
  let finished = 0;
  const game = classicGame(sampleQuiz(), { clock, pacing: opts.pacing, onFinish: () => finished++ });
  return { clock, game, finished: () => finished };
}

function toOpen(game: ClassicGame, clock: FakeClock) {
  expect(game.session.phase).toBe("intro");
  clock.advance(INTRO_MS);
  expect(game.session.phase).toBe("open");
}

describe("joining", () => {
  test("nicknames are trimmed and unique (case-insensitive)", () => {
    const { game } = setup();
    expect(game.session.join("  Ann   Lee ").nickname).toBe("Ann Lee");
    expect(() => game.session.join("ann lee")).toThrow(GameError);
    expect(() => game.session.join("")).toThrow(GameError);
    expect(() => game.session.join("x".repeat(21))).toThrow(GameError);
    expect(() => game.session.join(42)).toThrow(GameError);
  });

  test("resume by token", () => {
    const { game } = setup();
    const p = game.session.join("A");
    expect(game.session.byToken(p.token)?.id).toBe(p.id);
    expect(game.session.byToken("nope")).toBeNull();
  });
});

describe("question flow", () => {
  test("closes early when every connected player has answered, and scores by speed", () => {
    const { game, clock } = setup();
    const a = game.session.join("A");
    const b = game.session.join("B");
    game.start();
    toOpen(game, clock);

    clock.advance(2000);
    expect(game.session.answer(a.id, 0, 1)).toBe(true);
    expect(game.session.answer(a.id, 0, 2)).toBe(false);
    expect(game.session.phase).toBe("open");
    const scoreBeforeReveal = a.score;
    expect(scoreBeforeReveal).toBe(0);
    clock.advance(1000);
    expect(game.session.answer(b.id, 0, 0)).toBe(true);
    expect(game.session.phase).toBe("reveal");
    expect(a.score).toBe(950);
    expect(b.score).toBe(0);
    expect(game.hostView().answerCounts).toEqual([1, 1, 0, 0]);
    expect(game.hostView().answerAvatars).toEqual([[b.avatar], [a.avatar], [], []]);
    expect(game.leaderboard().map((e) => e.avatar)).toEqual([a.avatar, b.avatar]);
    expect(game.hostView().correct).toEqual([1]);
  });

  test("disconnected players don't hold up the question", () => {
    const { game, clock } = setup();
    const a = game.session.join("A");
    const b = game.session.join("B");
    game.start();
    toOpen(game, clock);
    game.session.answer(a.id, 0, 1);
    expect(game.session.phase).toBe("open");
    game.session.setConnected(b.id, false);
    expect(game.session.phase).toBe("reveal");
  });

  test("times out after the limit plus grace; late answers rejected", () => {
    const { game, clock } = setup();
    const a = game.session.join("A");
    game.session.join("B");
    game.start();
    toOpen(game, clock);
    clock.advance(20_000 + GRACE_MS - 1);
    expect(game.session.phase).toBe("open");
    expect(game.session.answer(a.id, 0, 1)).toBe(true);
    expect(a.answers[0]!.points).toBe(500);
    clock.advance(1);
    expect(game.session.phase).toBe("reveal");
    expect(game.session.answer(a.id, 0, 1)).toBe(false);
  });

  test("answers for the wrong question or out-of-range options are rejected", () => {
    const { game, clock } = setup();
    const a = game.session.join("A");
    game.session.join("B");
    game.start();
    expect(game.session.answer(a.id, 0, 1)).toBe(false);
    clock.advance(INTRO_MS);
    expect(game.session.answer(a.id, 1, 1)).toBe(false);
    expect(game.session.answer(a.id, 0, 4)).toBe(false);
    expect(game.session.answer(a.id, 0, -1)).toBe(false);
    expect(game.session.answer(a.id, 0, 1.5)).toBe(false);
    expect(game.session.answer("ghost", 0, 1)).toBe(false);
  });

  test("multiple correct answers: any of them counts", () => {
    const { game, clock } = setup();
    const a = game.session.join("A");
    const b = game.session.join("B");
    const c = game.session.join("C");
    game.start();
    for (let i = 0; i < 2; i++) {
      toOpen(game, clock);
      game.session.skip();
      game.session.next();
      game.session.next();
    }
    toOpen(game, clock);
    game.session.answer(a.id, 2, 0);
    game.session.answer(b.id, 2, 2);
    game.session.answer(c.id, 2, 1);
    expect([a, b, c].map((p) => p.answers[2]!.correct)).toEqual([true, true, false]);
  });

  test("manual pacing walks through every phase to the podium", () => {
    const { game, clock, finished } = setup();
    game.session.join("A");
    game.start();
    const seen: string[] = [];
    for (let guard = 0; guard < 50 && game.session.phase !== "podium"; guard++) {
      seen.push(game.session.phase);
      game.session.next();
    }
    expect(seen).toEqual(["intro", "open", "reveal", "leaderboard", "intro", "open", "reveal", "leaderboard", "intro", "open", "reveal"]);
    expect(game.session.phase).toBe("podium");
    expect(finished()).toBe(1);
    clock.advance(60_000);
    expect(game.session.phase).toBe("podium");
  });

  test("manual pacing waits on reveal", () => {
    const { game, clock } = setup();
    game.session.join("A");
    game.start();
    toOpen(game, clock);
    game.session.skip();
    clock.advance(60_000);
    expect(game.session.phase).toBe("reveal");
  });

  test("skip during the intro only opens the question", () => {
    const { game } = setup();
    const a = game.session.join("A");
    game.session.join("B");
    game.start();
    expect(game.session.phase).toBe("intro");
    game.session.skip();
    expect(game.session.phase).toBe("open");
    expect(game.session.answer(a.id, 0, 1)).toBe(true);
    game.session.skip();
    expect(game.session.phase).toBe("reveal");
  });

  test("auto pacing advances reveal → leaderboard → next intro", () => {
    const { game, clock } = setup({ pacing: "auto" });
    game.session.join("A");
    game.start();
    toOpen(game, clock);
    game.session.skip();
    expect(game.session.phase).toBe("reveal");
    clock.advance(AUTO_REVEAL_MS);
    expect(game.session.phase).toBe("leaderboard");
    clock.advance(AUTO_LEADERBOARD_MS);
    expect(game.session.phase).toBe("intro");
    expect(game.session.qIndex).toBe(1);
  });

  test("switching to auto mid-reveal schedules the advance", () => {
    const { game, clock } = setup();
    game.session.join("A");
    game.start();
    toOpen(game, clock);
    game.session.skip();
    game.session.setPacing("auto");
    clock.advance(AUTO_REVEAL_MS);
    expect(game.session.phase).toBe("leaderboard");
  });

  test("end() jumps to the podium from anywhere", () => {
    const { game, clock, finished } = setup();
    const a = game.session.join("A");
    game.start();
    toOpen(game, clock);
    game.session.answer(a.id, 0, 1);
    game.session.end();
    expect(game.session.phase).toBe("podium");
    expect(a.score).toBeGreaterThan(0);
    expect(finished()).toBe(1);
    expect(() => game.session.join("Late")).toThrow(/finished/);
  });

  test("a disconnect updates the screens once", () => {
    const clock = new FakeClock();
    let changes = 0;
    const game = classicGame(sampleQuiz(), { clock, onChange: () => changes++ });
    const a = game.session.join("A");
    const b = game.session.join("B");
    game.start();
    toOpen(game, clock);
    game.session.answer(b.id, 0, 1);
    changes = 0;
    game.session.setConnected(a.id, false);
    expect(game.session.phase).toBe("reveal");
    expect(changes).toBe(1);
  });

  test("kick removes the player and invalidates their token", () => {
    const { game } = setup();
    const a = game.session.join("A");
    game.session.kick(a.id);
    expect(game.session.players.size).toBe(0);
    expect(game.session.byToken(a.token)).toBeNull();
    expect(game.session.join("A").nickname).toBe("A");
  });
});

describe("views", () => {
  test("players never see the correct answer before the reveal", () => {
    const { game, clock } = setup();
    const a = game.session.join("A");
    game.session.join("B");
    game.start();
    let v = game.playerView(a.id);
    expect(v.kind === "classic" && v.question?.options).toEqual([]);
    clock.advance(INTRO_MS);
    v = game.playerView(a.id);
    expect(JSON.stringify(v)).not.toContain('"correct"');
    expect(JSON.stringify(game.hostView().correct)).toBe("null");
    expect(game.hostView().answerAvatars).toBeNull();
    game.session.answer(a.id, 0, 2);
    v = game.playerView(a.id);
    expect(v.kind === "classic" && v.myChoice).toBe(2);
    game.session.skip();
    v = game.playerView(a.id);
    expect(v.kind === "classic" && v.result).toEqual({ choice: 2, correct: [1], wasCorrect: false, points: 0 });
  });

  test("a batch of views (one broadcast) ranks the class once and matches views built one by one", () => {
    const { game, clock } = setup();
    const ids = ["A", "B", "C", "D"].map((n) => game.session.join(n).id);
    const batched = () => {
      const ranked = spyOn(game, "ranked");
      const views = game.viewBatch(() => ids.map((id) => game.playerView(id)));
      expect(ranked.mock.calls.length).toBeLessThanOrEqual(1);
      ranked.mockRestore();
      return views;
    };
    game.start();
    expect(batched()).toEqual(ids.map((id) => game.playerView(id)));
    toOpen(game, clock);
    game.session.answer(ids[2]!, 0, 1);
    clock.advance(500);
    game.session.answer(ids[0]!, 0, 1);
    game.session.skip();
    expect(batched()).toEqual(ids.map((id) => game.playerView(id)));
    while (game.session.phase !== "podium") game.session.next();
    expect(batched()).toEqual(ids.map((id) => game.playerView(id)));
  });

  test("remainingMs counts down", () => {
    const { game, clock } = setup();
    game.session.join("A");
    game.start();
    clock.advance(INTRO_MS + 5000);
    expect(game.hostView().question!.remainingMs).toBe(15_000);
  });
});

describe("preparePlayOrder", () => {
  const off = { questions: false, answers: false };

  test("no shuffle keeps order", () => {
    expect(preparePlayOrder(sampleQuiz().questions, off).map((q) => q.id)).toEqual(["q1", "q2", "q3"]);
  });

  test("answer shuffle remaps correct indices; true/false stays put", () => {
    const quiz = sampleQuiz();
    const q1Positions = new Set<number>();
    for (let seed = 0; seed < 20; seed++) {
      let s = seed + 1;
      const rng = () => (s = (s * 16807) % 2147483647) / 2147483647;
      const [q1, q2, q3] = preparePlayOrder(quiz.questions, { questions: false, answers: true }, rng);
      expect(q1!.correct.map((i) => q1!.options[i])).toEqual(["4"]);
      expect([...q1!.options].sort()).toEqual(["22", "3", "4", "5"]);
      expect(q2!.options).toEqual(["True", "False"]);
      expect(q3!.correct.map((i) => q3!.options[i]).sort()).toEqual(["2", "7"]);
      q1Positions.add(q1!.correct[0]!);
    }
    const correctPositionVaries = q1Positions.size;
    expect(correctPositionVaries).toBeGreaterThan(1);
    expect(quiz.questions[0]!.options).toEqual(["3", "4", "5", "22"]);
  });

  test("question shuffle is a permutation", () => {
    expect(
      preparePlayOrder(sampleQuiz().questions, { questions: true, answers: false }, () => 0)
        .map((q) => q.id)
        .sort(),
    ).toEqual(["q1", "q2", "q3"]);
  });
});

describe("lobby themes", () => {
  test("every themed mode's setter keeps the theme when none is given and refuses unknown ones the same way", () => {
    const game = new Lobby(sampleQuiz());
    const setters: [string, (theme?: unknown) => void, () => unknown][] = [
      ["racer", (theme) => game.setModeSettings("racer", { theme }), () => game.settings.racer.theme],
      ["tower", (theme) => game.setModeSettings("tower", { teams: 2, minutes: 5, theme }), () => game.settings.tower.theme],
      ["fight", (theme) => game.setModeSettings("fight", { theme }), () => game.settings.fight.theme],
      ["Land Grab", (theme) => game.setModeSettings("land", { teams: 2, minutes: 5, theme }), () => game.settings.land.theme],
      ["cup", (theme) => game.setModeSettings("cup", { cups: game.settings.cup.cups, theme }), () => game.settings.cup.theme],
      ["Kingdom Siege", (theme) => game.setModeSettings("siege", { waves: 5, theme }), () => game.settings.siege.theme],
      ["Showdown", (theme) => game.setModeSettings("duel", { rounds: 15, theme }), () => game.settings.duel.theme],
    ];
    for (const [name, set, theme] of setters) {
      set("classic");
      expect(theme()).toBe("classic");
      set(undefined);
      expect(theme()).toBe("classic");
      expect(() => set("halloween")).toThrow(`Unknown ${name} theme`);
      expect(theme()).toBe("classic");
    }
  });
});

describe("lobby shuffle options", () => {
  test("default to the quiz settings and apply when the game starts", () => {
    const clock = new FakeClock();
    const quiz = sampleQuiz({ settings: { shuffleQuestions: true, shuffleAnswers: false } });
    const game = classicGame(quiz, { clock, rng: () => 0 });
    expect(game.session.shuffle).toEqual({ questions: true, answers: false });
    expect(game.questions.map((q) => q.id)).toEqual(["q1", "q2", "q3"]);
    game.session.join("A");
    game.start();
    expect(game.questions.map((q) => q.id)).toEqual(["q2", "q3", "q1"]);
  });

  test("the host can change them in the lobby only", () => {
    const game = classicGame(sampleQuiz(), { clock: new FakeClock(), rng: () => 0 });
    game.setShuffle({ questions: false, answers: true });
    expect(game.session.shuffle).toEqual({ questions: false, answers: true });
    game.session.join("A");
    game.start();
    expect(game.questions.map((q) => q.id)).toEqual(["q1", "q2", "q3"]);
    expect(game.questions[0]!.options).toEqual(["4", "5", "22", "3"]);
    expect(game.questions[0]!.correct).toEqual([0]);
    expect(() => game.setShuffle({ questions: true, answers: true })).toThrow(GameError);
  });
});

describe("lobby Protect from abuse option", () => {
  test("is on by default and the host can change it", () => {
    const game = new Lobby(sampleQuiz());
    expect(game.hostView().protect).toBe(true);
    game.setProtect(false);
    expect(game.hostView().protect).toBe(false);
  });

  test("carries over from the previous lobby", () => {
    expect(new Lobby(sampleQuiz(), { protect: false }).hostView().protect).toBe(false);
  });
});

describe("lobby teams", () => {
  function teamLobby(names: string[], teams = 3) {
    const game = new Lobby(sampleQuiz());
    const clock = new FakeClock();
    game.setMode("tower");
    game.setModeSettings("tower", { teams, minutes: 5 });
    const ids = names.map((n) => game.join(n).id);
    const layout = () => game.hostView().teams!.map((t) => t.members.map((p) => p.nickname));
    const badge = (id: string) => {
      const v = game.playerView(id);
      return v.kind === "lobby" ? v.team : null;
    };
    return { game, clock, ids, layout, badge };
  }

  test("round-robin by join order until the host moves someone", () => {
    const { game, layout } = teamLobby(["A", "B", "C", "D", "E"]);
    expect(layout()).toEqual([["A", "D"], ["B", "E"], ["C"]]);
    game.kick([...game.players.keys()][0]!);
    expect(layout()).toEqual([["B", "E"], ["C"], ["D"]]);
    game.setModeSettings("tower", { teams: 2, minutes: 5 });
    expect(layout()).toEqual([
      ["B", "D"],
      ["C", "E"],
    ]);
  });

  test("setTeam moves only that player; the phone badge follows", () => {
    const { game, ids, layout, badge } = teamLobby(["A", "B", "C", "D", "E"]);
    expect(badge(ids[0]!)?.index).toBe(0);
    game.setTeam(ids[0]!, 2);
    expect(layout()).toEqual([["D"], ["B", "E"], ["A", "C"]]);
    expect(badge(ids[0]!)).toMatchObject({ index: 2, name: "Yellow" });
    expect(badge(ids[3]!)?.index).toBe(0);
  });

  test("after a manual move, joiners go to the smallest team and a kick leaves the rest in place", () => {
    const { game, ids, layout } = teamLobby(["A", "B", "C", "D", "E"]);
    game.setTeam(ids[0]!, 2);
    game.join("F");
    expect(layout()).toEqual([
      ["D", "F"],
      ["B", "E"],
      ["A", "C"],
    ]);
    game.join("G");
    expect(layout()).toEqual([
      ["D", "F", "G"],
      ["B", "E"],
      ["A", "C"],
    ]);
    game.kick(ids[1]!);
    expect(layout()).toEqual([["D", "F", "G"], ["E"], ["A", "C"]]);
    game.join("H");
    expect(layout()).toEqual([
      ["D", "F", "G"],
      ["E", "H"],
      ["A", "C"],
    ]);
  });

  test("shrinking re-homes players of removed teams to the smallest team; growing keeps everyone", () => {
    const { game, ids, layout } = teamLobby(["A", "B", "C", "D", "E"]);
    game.setTeam(ids[3]!, 1);
    expect(layout()).toEqual([["A"], ["B", "D", "E"], ["C"]]);
    game.setModeSettings("tower", { teams: 2, minutes: 5 });
    expect(layout()).toEqual([
      ["A", "C"],
      ["B", "D", "E"],
    ]);
    game.setModeSettings("tower", { teams: 4, minutes: 5 });
    expect(layout()).toEqual([["A", "C"], ["B", "D", "E"], [], []]);
    game.setTeam(ids[4]!, 3);
    game.setMode("fight");
    expect(layout()).toEqual([
      ["A", "C", "E"],
      ["B", "D"],
    ]);
  });

  test("a solo mode hides but does not reset the host's manual team picks", () => {
    const { game, ids, layout, badge } = teamLobby(["A", "B", "C"]);
    game.setTeam(ids[0]!, 2);
    game.setMode("classic");
    expect(game.hostView().teams).toBeNull();
    expect(badge(ids[0]!)).toBeNull();
    game.join("D");
    game.setMode("tower");
    expect(layout()).toEqual([["D"], ["B"], ["A", "C"]]);
    expect(badge(ids[0]!)?.index).toBe(2);
  });

  test("setTeam is rejects solo modes and bad arguments", () => {
    const { game, ids, layout, badge } = teamLobby(["A", "B"], 2);
    expect(() => game.setTeam(ids[0]!, 2)).toThrow(GameError);
    expect(() => game.setTeam(ids[0]!, -1)).toThrow(GameError);
    expect(() => game.setTeam(ids[0]!, 0.5)).toThrow(GameError);
    expect(() => game.setTeam(ids[0]!, NaN)).toThrow(GameError);
    expect(() => game.setTeam("nope", 1)).toThrow(GameError);
    expect(layout()).toEqual([["A"], ["B"]]);
    game.setMode("classic");
    expect(() => game.setTeam(ids[0]!, 1)).toThrow(/no teams/);
    expect(badge(ids[0]!)).toBeNull();
  });

  test("the team games start with the host's arrangement", () => {
    const { game, clock, ids } = teamLobby(["A", "B", "C"], 2);
    game.setTeam(ids[2]!, 1);
    expect([...towerMode.start(game.handoffFacts("tower"), startContext({ clock })).game.session.players.values()].map((p) => p.team)).toEqual([0, 1, 1]);
    game.setMode("fight");
    expect([...fightMode.start(game.handoffFacts("fight"), startContext({ clock })).game.session.players.values()].map((p) => p.team)).toEqual([0, 1, 1]);
    game.setMode("land");
    expect([...landMode.start(game.handoffFacts("land"), startContext({ clock })).game.session.players.values()].map((p) => p.team)).toEqual([0, 1, 1]);
  });
});

describe("streaks", () => {
  test("count consecutive correct answers and reset on a wrong or missing answer", () => {
    const clock = new FakeClock();
    const q = (i: number) => ({ id: `q${i}`, type: "true_false" as const, text: `Q${i}`, timeLimitSec: 10, options: ["True", "False"], correct: [0] });
    const game = classicGame(sampleQuiz({ questions: [1, 2, 3, 4, 5, 6].map(q) }), { clock });
    const a = game.session.join("A");
    const b = game.session.join("B");
    game.start();
    const aPicks = [0, 0, 0, 0, 1, 0];
    const bPicks = [0, null, 0, 0, 0, 0];
    const aStreaks: number[] = [];
    const bStreaks: number[] = [];
    for (let i = 0; i < 6; i++) {
      clock.advance(INTRO_MS);
      game.session.answer(a.id, i, aPicks[i]!);
      if (bPicks[i] !== null) game.session.answer(b.id, i, bPicks[i]!);
      game.session.skip();
      aStreaks.push(a.streak);
      bStreaks.push(b.streak);
      expect(game.leaderboard().find((e) => e.id === a.id)!.streak).toBe(a.streak);
      const v = game.playerView(a.id);
      expect(v.kind === "classic" && v.me.streak).toBe(a.streak);
      game.session.next();
      game.session.next();
    }
    expect(aStreaks).toEqual([1, 2, 3, 4, 0, 1]);
    expect(bStreaks).toEqual([1, 0, 1, 2, 3, 4]);
  });
});

test("answer avatars list pickers in answer order and match the counts", () => {
  const clock = new FakeClock();
  const game = classicGame(sampleQuiz(), { clock });
  const ps = ["P1", "P2", "P3", "P4"].map((n) => game.session.join(n));
  game.start();
  clock.advance(INTRO_MS);
  for (const [p, opt] of [
    [ps[2]!, 1],
    [ps[0]!, 1],
    [ps[1]!, 0],
    [ps[3]!, 1],
  ] as const) {
    clock.advance(500);
    game.session.answer(p.id, 0, opt);
  }
  const v = game.hostView();
  expect(v.answerAvatars![1]).toEqual([ps[2]!.avatar, ps[0]!.avatar, ps[3]!.avatar]);
  expect(v.answerAvatars!.map((x) => x.length)).toEqual(v.answerCounts!);
});

describe("Classic through its mode entry", () => {
  test("the entry's pacing commands are Classic's own: switching to auto on the leaderboard schedules the hidden auto advance", () => {
    const clock = new FakeClock();
    const game = classicGame(sampleQuiz(), { clock });
    const a = game.session.join("Ana");
    game.start();
    game.session.skip();
    game.session.answer(a.id, 0, 0);
    game.session.next();
    expect(game.session.phase).toBe("leaderboard");
    classicMode.session(game).setPacing("auto");
    expect(classicMode.session(game).pacing).toBe("auto");
    clock.advance(AUTO_LEADERBOARD_MS);
    expect(game.session.phase).toBe("intro");
  });

  test("joining through the entry refuses once the game has finished", () => {
    const game = classicGame(sampleQuiz(), { clock: new FakeClock() });
    classicMode.join(game, "Ana");
    game.start();
    classicMode.session(game).end();
    expect(() => classicMode.join(game, "Ben")).toThrow("This game has finished");
  });
});

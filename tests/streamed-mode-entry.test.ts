import { describe, expect, test } from "bun:test";
import type { LobbyFacts } from "../src/server/game/lobby-facts.ts";
import type { ModeEntry, ModeGame, StartContext } from "../src/server/game/mode-entry.ts";
import { modeListsMsg, streamedModeEntry } from "../src/server/game/mode-entry.ts";
import { MODES } from "../src/server/game/modes.ts";
import type { Podium } from "../src/server/game/podium.ts";
import { emptyPodium } from "../src/server/game/podium.ts";
import type { BasePlayer } from "../src/server/game/roster.ts";
import type { AnswerTotals } from "../src/server/game/stream.ts";
import { StreamedSession } from "../src/server/game/streamed-session.ts";
import { towerMode } from "../src/server/game/tower.ts";
import { towerShared } from "../src/shared/modes/tower.ts";
import { FakeClock, lobbyFacts, sampleQuiz, startContext } from "./helpers.ts";

// why: direct tests of the shared mode-entry module (CODING_STANDARDS > Extractions), with a stub mode entry and game.

function stubbed(accept: boolean) {
  const handled: unknown[] = [];
  const answers: unknown[][] = [];
  const entry = streamedModeEntry<"tower">({
    ...towerMode,
    create: (lobby, ctx) => towerMode.start(lobby, ctx).game,
    startLog: () => "",
    handle(_game, playerId, msg) {
      handled.push([playerId, msg]);
      return "resend";
    },
  });
  const session = {
    answer(playerId: string, seq: number, value: unknown) {
      answers.push([playerId, seq, value]);
      return accept ? {} : null;
    },
  };
  // checked: the builder reaches the game only through its Streamed session.
  const game = { session } as unknown as ModeGame["tower"];
  return { entry, game, handled, answers };
}

describe("Streamed mode entry", () => {
  test("hands every message but the Streamed answer to the mode's handler unchanged", () => {
    const { entry, game, handled, answers } = stubbed(true);
    const drop = { type: "tower.drop", zone: 2 } as const;
    expect(entry.handle(game, "p1", drop)).toBe("resend");
    expect(handled).toEqual([["p1", drop]]);
    expect(answers).toEqual([]);
  });

  test("a Streamed answer the session accepts gets no reply, and the mode's handler never sees it", () => {
    const { entry, game, handled, answers } = stubbed(true);
    expect(entry.handle(game, "p1", { type: "streamed.answer", seq: 3, option: 1 })).toBeUndefined();
    expect(answers).toEqual([["p1", 3, 1]]);
    expect(handled).toEqual([]);
  });

  test("a Streamed answer the session refuses tells the phone to resend", () => {
    const { entry, game, handled } = stubbed(false);
    expect(entry.handle(game, "p1", { type: "streamed.answer", seq: 3, option: 0 })).toBe("resend");
    expect(handled).toEqual([]);
  });

  test("joins a player through the game's Streamed session", () => {
    const game = towerMode.start(lobbyFacts("tower"), startContext({ clock: new FakeClock() })).game;
    const p = towerMode.join(game, "Ann", null);
    expect(p.nickname).toBe("Ann");
    expect(game.session.players.get(p.id)?.nickname).toBe("Ann");
  });
});

describe("modeListsMsg", () => {
  test("is true only for a type the mode's shared entry lists", () => {
    expect(modeListsMsg("tower", "tower.drop")).toBe(true);
    expect(modeListsMsg("tower", "streamed.answer")).toBe(true);
    expect(modeListsMsg("gift", "streamed.answer")).toBe(true);
    expect(modeListsMsg("classic", "streamed.answer")).toBe(false);
    expect(modeListsMsg("tower", "sled.tap")).toBe(false);
    expect(modeListsMsg("tower", "toString")).toBe(false);
  });
});

interface FakePlayer extends BasePlayer, AnswerTotals {
  from: "lobby" | "late";
  playersAlreadyAdopted?: number;
}

const FAKE_AWARDS = { mostCorrect: "Most correct", fastest: "Fastest" };

/** why: a Streamed mode with no rules of its own, so the test sees only what the mode entry and session do. */
class FakeStreamedGame {
  podiumBroken = false;
  readonly session: StreamedSession<FakePlayer, "playing", Podium<object, FakePlayer, keyof typeof FAKE_AWARDS>>;
  constructor(lobby: LobbyFacts<"tower">, ctx: StartContext) {
    // checked: the fake stands in for a Tower game, the only game the hub's onFinish is handed here.
    const game = this as unknown as ModeGame["tower"];
    this.session = StreamedSession.fromLobby(lobby, ctx, game, {
      minutes: lobby.settings.minutes,
      countdownMs: 1000,
      inPlay: (phase) => phase === "playing",
      canAnswer: () => true,
      onAnswer: () => "changed",
      lobbyPlayer: (base, session) => ({ ...base, from: "lobby", playersAlreadyAdopted: session.players.size }),
      newJoiner: (base) => ({ ...base, from: "late" }),
      awards: FAKE_AWARDS,
      podium: {
        build: () => {
          if (this.podiumBroken) throw new Error("podium broke");
          return emptyPodium(FAKE_AWARDS);
        },
      },
    });
  }
}

function fakeEntry() {
  return streamedModeEntry<"tower">({
    ...towerShared,
    defaultSettings: towerMode.defaultSettings,
    readSettings: towerMode.readSettings,
    // checked: the fake game stands in for a Tower game; the entry reaches it only through its Streamed session.
    create: (lobby, ctx) => new FakeStreamedGame(lobby, ctx) as unknown as ModeGame["tower"],
    startLog: () => "fake started",
    results: towerMode.results,
    handle: () => undefined,
  });
}

function startFake(opts: Parameters<typeof lobbyFacts>[1] = {}, ctx: Partial<StartContext> = {}) {
  const clock = new FakeClock();
  const entry = fakeEntry();
  const { game, log } = entry.start(lobbyFacts("tower", opts), startContext({ clock, rng: () => 0, ...ctx }));
  // checked: fakeEntry builds every game as a FakeStreamedGame.
  return { entry, clock, log, game: game as unknown as FakeStreamedGame };
}

const fourOptions = sampleQuiz({
  questions: [{ id: "q1", type: "multiple_choice", text: "Pick A", timeLimitSec: 20, options: ["A", "B", "C", "D"], correct: [0] }],
});

describe("Streamed mode entry adopts the lobby", () => {
  test("gives lobby players the new joiner's state when the mode has no lobby-player state", () => {
    // checked: the session only hands the game back to the hub at the finish, which this test never reaches.
    const game = {} as ModeGame["tower"];
    const session = StreamedSession.fromLobby<FakePlayer, "playing", object, keyof typeof FAKE_AWARDS, ModeGame["tower"]>(
      lobbyFacts("tower"),
      startContext({ clock: new FakeClock() }),
      game,
      {
        countdownMs: 1000,
        inPlay: (phase) => phase === "playing",
        canAnswer: () => true,
        onAnswer: () => "changed",
        newJoiner: (base) => ({ ...base, from: "late" }),
        minutes: null,
        awards: FAKE_AWARDS,
        podium: { build: () => emptyPodium(FAKE_AWARDS) },
      },
    );
    expect([...session.players.values()].map((p) => p.from)).toEqual(["late", "late"]);
  });

  test("builds the game from the lobby facts and logs the mode's start line", () => {
    const { game, log } = startFake();
    expect(log).toBe("fake started");
    expect([...game.session.players.values()].map((p) => [p.nickname, p.from])).toEqual([
      ["Ana", "lobby"],
      ["Ben", "lobby"],
    ]);
  });

  test("keeps lobby players' ids, tokens and avatars, and the lobby's choices", () => {
    const facts = lobbyFacts("tower");
    const { game } = fakeEntry().start(facts, startContext({ clock: new FakeClock() }));
    // checked: fakeEntry builds every game as a FakeStreamedGame.
    const session = (game as unknown as FakeStreamedGame).session;
    expect([...session.players.values()].map(({ id, token, avatar }) => ({ id, token, avatar }))).toEqual(
      facts.players.map(({ id, token, avatar }) => ({ id, token, avatar })),
    );
    expect(session.choices).toBe(facts.choices);
  });

  test("each lobby player's state can read the players adopted before it", () => {
    const { game } = startFake({ players: ["Ana", "Ben", "Cy"] });
    expect([...game.session.players.values()].map((p) => p.playersAlreadyAdopted)).toEqual([0, 1, 2]);
  });

  test("a player joining after the lobby gets the mode's joiner state", () => {
    const { game } = startFake();
    expect(game.session.join("Cy", null).from).toBe("late");
  });

  test("deals answers in order unless the lobby shuffles them", () => {
    for (const shuffleAnswers of [false, true]) {
      const { game } = startFake({ quiz: fourOptions, shuffleAnswers });
      const p = [...game.session.players.values()][0]!;
      game.session.stream.open(p);
      const options = game.session.stream.fragment(p).question!.options;
      expect(options.join("") === "ABCD").toBe(!shuffleAnswers);
    }
  });

  test("penalizes guessing only when the lobby's Protect is on", () => {
    for (const protect of [false, true]) {
      const { game, clock } = startFake({ quiz: fourOptions, protect });
      const p = [...game.session.players.values()][0]!;
      game.session.stream.open(p);
      game.session.answer(p.id, game.session.stream.fragment(p).question!.seq, 1);
      clock.advance(5_000);
      game.session.answer(p.id, game.session.stream.fragment(p).question!.seq, 1);
      expect(game.session.stream.fragment(p).feedback!.penaltyDurationMs > 0).toBe(protect);
    }
  });

  test("ends play at the lobby's game length", () => {
    const { game, clock } = startFake({ settings: { minutes: 3 } });
    game.session.start(() => game.session.startGameLength("playing"));
    clock.advance(1000 + 3 * 60_000 - 1);
    expect(game.session.phase).toBe("playing");
    clock.advance(1);
    expect(game.session.phase).toBe("podium");
  });

  test("reports changes and activity to the hub's callbacks", () => {
    const changes: string[] = [];
    const { game } = startFake({}, { onChange: () => changes.push("change"), onActivity: (id) => changes.push(id) });
    game.session.activity("p9");
    game.session.changed();
    expect(changes).toEqual(["p9", "change"]);
  });

  test("hands the hub the finished game, with the mode's awards unwon on the empty podium", () => {
    const finished: unknown[] = [];
    const { game } = startFake({}, { onFinish: (g) => void finished.push(g) });
    game.podiumBroken = true;
    expect(() => game.session.end()).toThrow("podium broke");
    expect(finished).toEqual([game]);
    expect(game.session.podium.rows).toEqual([]);
    expect(game.session.podium.awards).toEqual({ mostCorrect: null, fastest: null });
  });

  test("looks the session up on the game, and declares no teams", () => {
    const { entry, game } = startFake();
    // checked: the entry's game parameter is a Tower game; the fake stands in for it.
    expect(entry.session(game as unknown as ModeGame["tower"])).toBe(game.session);
    expect(entry.teams(towerMode.defaultSettings)).toBeNull();
  });
});

function joinsThroughGame<M extends "classic" | "racer" | "duel" | "memory">(entry: ModeEntry<M>, mode: M) {
  const { game } = entry.start(lobbyFacts(mode), startContext({ clock: new FakeClock() }));
  const p = entry.join(game, "Ann", null);
  expect(p.nickname).toBe("Ann");
  expect(entry.session(game).byToken(p.token)).toBe(p);
}

describe("Paced mode entry join", () => {
  test("Classic joins a player through its own game, whom its session then knows by token", () => joinsThroughGame(MODES.classic, "classic"));
  test("Racer joins a player through its own game, whom its session then knows by token", () => joinsThroughGame(MODES.racer, "racer"));
  test("Showdown joins a player through its own game, whom its session then knows by token", () => joinsThroughGame(MODES.duel, "duel"));
  test("Memory Game joins a player through its own game, whom its session then knows by token", () => joinsThroughGame(MODES.memory, "memory"));
});

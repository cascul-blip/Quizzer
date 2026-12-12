import { afterAll, describe, expect, test } from "bun:test";
import { Lobby } from "../src/server/game/lobby.ts";
import type { StartContext } from "../src/server/game/mode-entry.ts";
import type { LiveGame } from "../src/server/game/modes.ts";
import { MODES } from "../src/server/game/modes.ts";
import { stateOf } from "../src/server/host-commands.ts";
import type { AvatarChoice } from "../src/shared/avatars.ts";
import type { Pacing } from "../src/shared/mode-views.ts";
import { FakeClock, sampleQuiz, tempDir } from "./helpers.ts";

// why: pins today's paced handoff (#481) before lobby adoption and joining move into the Paced session (#480).
const PACED = ["classic", "racer", "duel", "memory"] as const;
type Paced = (typeof PACED)[number];
const AWARDS: Record<Paced, string[]> = {
  classic: [],
  racer: ["mostCorrect", "mostMphGained"],
  duel: ["mostArenaOneWins", "mostWins", "mostArenasClimbed"],
  memory: ["fastestAnswers", "mostCorrect", "worstFlipper"],
};
const OPTIONS = ["A", "B", "C", "D"];
const FOX: AvatarChoice = { avatar: "fox", accessory: "none" } as AvatarChoice;
const data = tempDir();
afterAll(() => data.cleanup());

type LivePlayer = { id: string; token: string; nickname: string; avatar: AvatarChoice; connected: boolean };
// checked: every paced game keeps its Paced session and these public members.
type Live = {
  session: {
    players: Map<string, LivePlayer>;
    phase: string;
    pacing: Pacing;
    finished: boolean;
    podium: { awards: unknown; rows: unknown[] };
    end(): void;
    next(): void;
    answer(playerId: string, qIndex: number, value: number | string): boolean;
    qIndex: number;
    currentQuestion: { options: string[] } | null;
  };
  setup: unknown;
  start(pacing?: Pacing): void;
  answer(playerId: string, qIndex: number, value: number): boolean;
  ladder?: string[];
  driver?: { id: string } | null;
};

function begin<M extends Paced>(mode: M, opts: { players?: string[]; shuffle?: boolean; pacing?: Pacing; rng?: () => number } = {}) {
  const lobby = new Lobby(
    sampleQuiz({
      questions: [
        { id: "q1", type: "multiple_choice", text: "Pick A", timeLimitSec: 20, options: OPTIONS, correct: [0] },
        { id: "q2", type: "multiple_choice", text: "Pick B", timeLimitSec: 20, options: OPTIONS, correct: [1] },
        { id: "q3", type: "multiple_choice", text: "Pick A again", timeLimitSec: 20, options: OPTIONS, correct: [0] },
      ],
    }),
  );
  lobby.setMode(mode);
  lobby.setShuffle({ questions: false, answers: opts.shuffle ?? false });
  if (opts.pacing) lobby.setPacing(opts.pacing);
  for (const nickname of opts.players ?? ["Ana", "Ben", "Cy"]) lobby.join(nickname);
  let changes = 0;
  const finished: unknown[] = [];
  const { game, join } = startEntry(mode, lobby, {
    clock: new FakeClock(),
    rng: opts.rng ?? (() => 0),
    onChange: () => void changes++,
    onActivity: () => {},
    onTick: () => {},
    onFinish: (g) => void finished.push(g),
  });
  return { lobby, game, join, finished, changes: () => changes };
}

function startEntry<M extends Paced>(mode: M, lobby: Lobby, ctx: Omit<StartContext, "dataDir">) {
  const entry = MODES[mode];
  const started = entry.start(lobby.handoffFacts(mode), { ...ctx, dataDir: data.dir }).game;
  // why: the hub joins a phone through the entry, so the pins do too.
  const join = (nickname: unknown, avatar?: AvatarChoice | null) => entry.join(started, nickname, avatar);
  // checked: every paced game keeps its Paced session and the public members Live lists.
  return { game: started as unknown as Live, join };
}

const ids = (s: ReturnType<typeof begin>, names: string[]) => names.map((n) => [...s.game.session.players.values()].find((p) => p.nickname === n)!.id);

describe("Lobby handoff to each paced mode", () => {
  for (const mode of PACED) {
    test(`${mode} adopts the lobby players with their ids, tokens, avatars and connection`, () => {
      const lobby = new Lobby(sampleQuiz());
      lobby.setMode(mode);
      const ana = lobby.join("Ana", FOX);
      const ben = lobby.join("Ben");
      lobby.setConnected(ben.id, false);
      const s = {
        game: startEntry(mode, lobby, { onChange() {}, onActivity() {}, onTick() {}, onFinish() {} }).game,
      };
      const seen = [...s.game.session.players.values()].map(({ id, token, nickname, avatar, connected }) => ({ id, token, nickname, avatar, connected }));
      expect(seen).toEqual([
        { id: ana.id, token: ana.token, nickname: "Ana", avatar: FOX, connected: true },
        { id: ben.id, token: ben.token, nickname: "Ben", avatar: ben.avatar, connected: false },
      ]);
    });

    test(`${mode} takes the lobby's choices and pacing`, () => {
      const s = begin(mode, { pacing: "auto" });
      // checked: begin builds the game through the mode entry, so it is that mode's LiveGame.
      expect(stateOf(s.game as unknown as LiveGame).choices).toEqual(s.lobby.choices);
      expect(s.game.session.pacing).toBe("auto");
    });

    test(`${mode} shuffles answers only when the lobby says so`, () => {
      for (const [shuffle, expected] of [
        [false, OPTIONS],
        [true, ["B", "C", "D", "A"]],
      ] as const) {
        const s = begin(mode, { shuffle });
        s.game.start();
        expect(s.game.session.currentQuestion?.options).toEqual([...expected]);
      }
    });

    test(`${mode} start(pacing) applies the pacing; no pacing keeps the lobby's`, () => {
      const a = begin(mode);
      a.game.start("auto");
      expect(a.game.session.pacing).toBe("auto");
      const b = begin(mode, { pacing: "auto" });
      b.game.start();
      expect(b.game.session.pacing).toBe("auto");
    });

    test(`${mode} refuses to start with no players`, () => {
      const s = begin(mode, { players: [] });
      expect(() => s.game.start("auto")).toThrow("Wait for at least one player to join");
      expect(s.game.session.pacing).toBe("manual");
    });

    test(`${mode} refuses a join after the game has finished`, () => {
      const s = begin(mode);
      s.game.start();
      s.game.session.end();
      const before = s.changes();
      expect(() => s.join("Dee")).toThrow("This game has finished");
      expect(s.changes()).toBe(before);
      expect(s.game.session.players.size).toBe(3);
    });

    test(`${mode} broadcasts once per join and not for a refused one`, () => {
      const s = begin(mode);
      s.game.start();
      const ladder = [...(s.game.ladder ?? [])];
      let before = s.changes();
      expect(() => s.join("Ana")).toThrow();
      expect(s.changes()).toBe(before);
      expect(s.game.session.players.size).toBe(3);
      expect(s.game.ladder ?? []).toEqual(ladder);
      s.join("Dee", FOX);
      expect(s.changes()).toBe(before + 1);
      for (let i = s.game.session.players.size; i < 200; i++) s.join(`P${i}`, FOX);
      const ladderFull = [...(s.game.ladder ?? [])];
      before = s.changes();
      expect(() => s.join("Late", FOX)).toThrow("This game is full");
      expect(s.changes()).toBe(before);
      expect(s.game.session.players.size).toBe(200);
      expect(s.game.ladder ?? []).toEqual(ladderFull);
    });

    test(`${mode} hands the game back at the finish`, () => {
      const s = begin(mode);
      s.game.start();
      s.game.session.end();
      expect(s.game.session.phase).toBe("podium");
      expect(s.finished).toEqual([s.game]);
    });

    test(`${mode} shows its awards, unwon, on the empty podium a failed podium leaves`, () => {
      const s = begin(mode);
      s.game.start();
      // checked: each paced game hands its session a podium builder that calls its own buildPodium.
      (s.game as unknown as { buildPodium(): never }).buildPodium = () => {
        throw new Error("podium broke");
      };
      expect(() => s.game.session.end()).toThrow("podium broke");
      expect(s.game.session.podium.rows).toEqual([]);
      expect(s.game.session.podium.awards).toEqual(Object.fromEntries(AWARDS[mode].map((k) => [k, null])));
      expect(s.finished).toEqual([s.game]);
    });
  }

  test("one lobby hands off to all four paced modes through their entries", () => {
    for (const mode of PACED) {
      const lobby = new Lobby(sampleQuiz());
      lobby.setMode(mode);
      lobby.setPacing("auto");
      const ana = lobby.join("Ana", FOX);
      const { game, join } = startEntry(mode, lobby, { onChange() {}, onActivity() {}, onTick() {}, onFinish() {} });
      expect([...game.session.players.values()].map((p) => [p.id, p.avatar])).toEqual([[ana.id, FOX]]);
      expect(game.session.pacing).toBe("auto");
      game.start();
      const dee = join("Dee", FOX);
      expect(game.session.players.get(dee.id)?.nickname).toBe("Dee");
    }
  });

  test("a refused Racer join leaves the driver bag untouched", () => {
    const s = begin("racer");
    s.game.start();
    s.join("Dee");
    // checked: the bag is Racer's private driver order; the pin reads it to see a refused join never reaches newJoiner.
    const bag = () => [...(s.game as unknown as { bag: string[] }).bag];
    const before = bag();
    expect(before.length).toBeGreaterThan(0);
    expect(() => s.join("Ana")).toThrow("That nickname is taken, pick another");
    expect(bag()).toEqual(before);
    s.game.session.end();
    expect(() => s.join("Eve")).toThrow("This game has finished");
    expect(bag()).toEqual(before);
  });

  test("Racer's bag is empty after lobby adoption, so the first driver comes from a fresh shuffle", () => {
    const s = begin("racer");
    s.game.start();
    // why: shuffle([Ana, Ben, Cy]) under rng 0 is [Ben, Cy, Ana]; a bag seeded at adoption would give Cy.
    expect(s.game.driver?.id).toBe(ids(s, ["Ben"])[0]);
  });

  function nextDriver(s: ReturnType<typeof begin>): string | undefined {
    const current = s.game.driver?.id;
    for (let i = 0; i < 40 && (!s.game.driver || s.game.driver.id === current); i++) {
      // why: everyone answers right so the car does not crash and lose its driver.
      if (s.game.session.phase === "open")
        for (const id of s.game.session.players.keys()) s.game.session.answer(id, s.game.session.qIndex, s.game.session.qIndex === 1 ? 1 : 0);
      s.game.session.next();
    }
    return s.game.driver?.id;
  }

  test.each([
    [0, "Dee"],
    [0.99, "Cy"],
  ])("Racer splices a late joiner into the bag at the rng position (rng %p)", (r, expected) => {
    let value = 0;
    const s = begin("racer", { rng: () => value });
    s.game.start();
    value = r;
    s.join("Dee", FOX);
    value = 0;
    // why: the bag left after Ben drives is [Cy, Ana]; rng 0 puts Dee first, 0.99 last.
    expect(nextDriver(s)).toBe(ids(s, [expected])[0]);
    if (expected === "Cy") {
      expect(nextDriver(s)).toBe(ids(s, ["Ana"])[0]);
    }
  });

  test("Showdown orders the ladder at start under the seeded rng", () => {
    const s = begin("duel");
    s.game.start();
    expect(s.game.ladder).toEqual(ids(s, ["Ben", "Cy", "Ana"]));
  });

  test("Showdown pushes a late joiner on the ladder only once a question has been asked", () => {
    const s = begin("duel");
    s.join("Dee", FOX);
    expect(s.game.session.qIndex).toBe(-1);
    expect(s.game.ladder).toEqual([]);
    s.game.start();
    expect(s.game.session.qIndex).toBe(0);
    const ladder = [...s.game.ladder!];
    expect(ladder).toHaveLength(4);
    s.join("Eve", FOX);
    expect(s.game.ladder).toEqual([...ladder, ids(s, ["Eve"])[0]]);
  });
});

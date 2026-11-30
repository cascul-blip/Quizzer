import { describe, expect, test } from "bun:test";
import { cupMode } from "../src/server/game/cup.ts";
import { fightMode } from "../src/server/game/fight.ts";
import { giftMode } from "../src/server/game/gift.ts";
import { landMode } from "../src/server/game/land.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import { robotMode } from "../src/server/game/robot.ts";
import { siegeMode } from "../src/server/game/siege.ts";
import { sledMode } from "../src/server/game/sled.ts";
import { FEEDBACK_MS } from "../src/server/game/stream.ts";
import { towerMode } from "../src/server/game/tower.ts";
import { FakeClock, sampleQuiz, startContext } from "./helpers.ts";

function answerIn(game: { session: { answer(id: string, seq: number, option: number): object | null } }, id: string, seq: number, option: number): boolean {
  return game.session.answer(id, seq, option) !== null;
}

interface StreamedGame {
  playerView(id: string): { question: { seq: number } | null; feedback: unknown } | null;
  start(): void;
  readonly session: {
    readonly phase: string;
    readonly phases: { readonly endsAt: number };
    readonly players: ReadonlyMap<string, unknown>;
    end(): void;
    answer(id: string, seq: number, option: number): object | null;
  };
}

interface Scenario {
  clock: FakeClock;
  game: StreamedGame;
  id: string;
}

const RIGHT = 0;
const WRONG = 1;

function lobbyFor(mode: "tower" | "land" | "fight" | "sled" | "cup" | "robot" | "siege" | "gift") {
  const lobby = new Lobby(
    sampleQuiz({ questions: [{ id: "q1", type: "multiple_choice", text: "Pick the right one", timeLimitSec: 20, options: ["right", "wrong"], correct: [0] }] }),
  );
  lobby.setMode(mode);
  lobby.setProtect(false);
  lobby.join("Ana");
  lobby.join("Ben");
  return lobby;
}

interface StreamedMode {
  game(clock: FakeClock): StreamedGame;
  advanceToAnswering(clock: FakeClock, game: StreamedGame): void;
  advanceToBetweenRounds: ((scenario: Scenario) => void) | null;
}

function answerUntilPhaseChangesWithFlashVisible(scenario: Scenario, answering: readonly string[]) {
  const { clock, game, id } = scenario;
  let answeredAt = -Infinity;
  // why: off the whole seconds, so no phase ends at the very instant a flash does.
  clock.advance(37);
  for (let i = 0; i < 100_000 && answering.includes(game.session.phase); i++) {
    const question = game.playerView(id)!.question;
    if (question && answerIn(game, id, question.seq, WRONG)) answeredAt = clock.now();
    // why: steps miss the flash's end, so the check below sees a flash still showing.
    for (const ms of [130, 130, 130, 130, 130, 130, 130, 89, 1]) {
      if (answering.includes(game.session.phase)) clock.advance(ms);
    }
  }
  expect(game.session.phase).not.toBeOneOf(answering);
  expect(clock.now() - answeredAt).toBeLessThan(FEEDBACK_MS);
}

function answerThenQuizEnds({ clock, game, id }: Scenario) {
  clock.advance(game.session.phases.endsAt - clock.now() - 500);
  const question = game.playerView(id)!.question!;
  expect(answerIn(game, id, question.seq, WRONG)).toBe(true);
  expect(game.playerView(id)!.feedback).not.toBeNull();
  clock.advance(500);
}

const MODES: Record<string, StreamedMode> = {
  "Tallest Tower": {
    game: (clock) => towerMode.start(lobbyFor("tower").handoffFacts("tower"), startContext({ clock })).game,
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: null,
  },
  "Land Grab": {
    game: (clock) => landMode.start(lobbyFor("land").handoffFacts("land"), startContext({ clock })).game,
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: null,
  },
  "Hill Fight": {
    game: (clock) => fightMode.start(lobbyFor("fight").handoffFacts("fight"), startContext({ clock })).game,
    advanceToAnswering: (clock) => clock.advance(3_000),
    // why: the collapse is covered in tests/fight.test.ts with a tower that falls.
    advanceToBetweenRounds: null,
  },
  Sled: {
    game: (clock) => sledMode.start(lobbyFor("sled").handoffFacts("sled"), startContext({ clock })).game,
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: (scenario) => answerUntilPhaseChangesWithFlashVisible(scenario, ["chase"]),
  },
  "Cup of Death": {
    game: (clock) => cupMode.start(lobbyFor("cup").handoffFacts("cup"), startContext({ clock })).game,
    advanceToAnswering: (clock, game) => {
      clock.advance(3_000);
      clock.advance(game.session.phases.endsAt - clock.now());
    },
    advanceToBetweenRounds: answerThenQuizEnds,
  },
  "Robot Attack": {
    game: (clock) => robotMode.start(lobbyFor("robot").handoffFacts("robot"), startContext({ clock })).game,
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: answerThenQuizEnds,
  },
  "Kingdom Siege": {
    game: (clock) => siegeMode.start(lobbyFor("siege").handoffFacts("siege"), startContext({ clock })).game,
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: (scenario) => answerUntilPhaseChangesWithFlashVisible(scenario, ["build", "wave"]),
  },
  "Gift Grab": {
    game: (clock) => giftMode.start(lobbyFor("gift").handoffFacts("gift"), startContext({ clock })).game,
    advanceToAnswering: (clock) => clock.advance(3_000),
    // why: its bonus round is within playing, not a phase between; see its own test below.
    advanceToBetweenRounds: null,
  },
};

function started(mode: StreamedMode): Scenario {
  const clock = new FakeClock();
  const game = mode.game(clock);
  game.start();
  return { clock, game, id: [...game.session.players.keys()][0]! };
}

function answerOnce({ game, id }: Scenario, option = RIGHT) {
  const question = game.playerView(id)!.question!;
  expect(answerIn(game, id, question.seq, option)).toBeTruthy();
}

describe("Streamed question feedback", () => {
  for (const [name, mode] of Object.entries(MODES)) {
    test(`${name} shows no question or feedback during the countdown`, () => {
      const { game, id } = started(mode);
      expect(game.session.phase).toBe("countdown");
      expect(game.playerView(id)).toMatchObject({ question: null, feedback: null });
    });

    test(`${name} shows feedback while answering and hides it once the game has finished`, () => {
      const scenario = started(mode);
      mode.advanceToAnswering(scenario.clock, scenario.game);
      // why: wrong, so no mode moves the player off answering (Cup's safe step, Gift's bonus round).
      answerOnce(scenario, WRONG);
      expect(scenario.game.playerView(scenario.id)!.feedback).not.toBeNull();
      scenario.game.session.end();
      expect(scenario.game.session.phase).toBe("podium");
      expect(scenario.game.playerView(scenario.id)!.feedback).toBeNull();
      expect(scenario.game.playerView(scenario.id)!.question).toBeNull();
    });

    if (mode.advanceToBetweenRounds) {
      test(`${name} hides the question and the feedback flash between rounds, once the quiz is over`, () => {
        const scenario = started(mode);
        mode.advanceToAnswering(scenario.clock, scenario.game);
        mode.advanceToBetweenRounds!(scenario);
        expect(scenario.game.session.phase).not.toBe("podium");
        expect(scenario.game.playerView(scenario.id)).toMatchObject({ question: null, feedback: null });
      });
    }
  }

  test("Cup of Death hides the feedback flash once an answer makes a player safe, while the quiz goes on", () => {
    const clock = new FakeClock();
    const game = cupMode.start(lobbyFor("cup").handoffFacts("cup"), startContext({ clock })).game;
    game.start();
    MODES["Cup of Death"]!.advanceToAnswering(clock, game);
    const ana = [...game.session.players.values()][0]!;
    while (!ana.safe) {
      answerOnce({ clock, game, id: ana.id });
      if (!ana.safe) clock.advance(FEEDBACK_MS);
    }
    expect(game.session.phase).toBe("quiz");
    expect(game.playerView(ana.id)).toMatchObject({ question: null, feedback: null });
    expect(answerIn(game, ana.id, 1, RIGHT)).toBe(false);
  });

  test("Gift Grab hides the question and the feedback flash during its bonus round", () => {
    const clock = new FakeClock();
    const game = giftMode.start(lobbyFor("gift").handoffFacts("gift"), startContext({ clock })).game;
    game.start();
    clock.advance(3_000);
    const id = [...game.session.players.keys()][0]!;
    for (let i = 0; i < 5; i++) {
      const question = game.playerView(id)!.question!;
      expect(answerIn(game, id, question.seq, RIGHT)).toBe(true);
      if (i < 4) clock.advance(1000);
    }
    const view = game.playerView(id)!;
    expect(view.bonus).not.toBeNull();
    expect(view.question).toBeNull();
    expect(view.feedback).toBeNull();
  });

  test("Gift Grab takes an answer one tick before the game's end and refuses it at the end", () => {
    const clock = new FakeClock();
    const game = giftMode.start(lobbyFor("gift").handoffFacts("gift"), startContext({ clock })).game;
    game.start();
    clock.advance(3_000);
    const id = [...game.session.players.keys()][0]!;
    clock.advance(game.hostView().remainingMs - 1);
    expect(answerIn(game, id, game.playerView(id)!.question!.seq, WRONG)).toBe(true);
    const seq = game.playerView(id)!.question!.seq;
    clock.advance(1);
    expect(game.playerView(id)).toMatchObject({ question: null, feedback: null });
    expect(answerIn(game, id, seq, RIGHT)).toBe(false);
  });
});

import { describe, expect, test } from "bun:test";
import { CupGame } from "../src/server/game/cup.ts";
import { FightGame } from "../src/server/game/fight.ts";
import { GiftGame } from "../src/server/game/gift.ts";
import { LandGame } from "../src/server/game/land.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import { RobotGame } from "../src/server/game/robot.ts";
import { SiegeGame } from "../src/server/game/siege.ts";
import { SledGame } from "../src/server/game/sled.ts";
import { FEEDBACK_MS } from "../src/server/game/stream.ts";
import { TowerGame } from "../src/server/game/tower.ts";
import { FakeClock, sampleQuiz } from "./helpers.ts";

/** why: Tallest Tower answers through its Streamed session (spec #459); the other modes keep their own answer method until their ticket. */
function answerIn(game: object, id: string, seq: number, option: number): boolean {
  if (game instanceof TowerGame || game instanceof FightGame || game instanceof SiegeGame) return game.session.answer(id, seq, option) !== null;
  if (game instanceof SledGame) return game.session.answer(id, seq, option) !== null;
  if (game instanceof RobotGame) return game.session.answer(id, seq, option) !== null;
  if (game instanceof GiftGame) return game.session.answer(id, seq, option) !== null;
  if (game instanceof LandGame) return game.session.answer(id, seq, option) !== null;
  if (game instanceof CupGame) return game.session.answer(id, seq, option) !== null;
  return (game as { answer(id: string, seq: number, option: number): boolean }).answer(id, seq, option);
}

interface StreamedGame {
  readonly phase: string;
  readonly players: ReadonlyMap<string, unknown>;
  readonly phaseEndsAt?: number;
  playerView(id: string): { question: { seq: number } | null; feedback: unknown } | null;
  start(): void;
  readonly session: { end(): void };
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
  for (let i = 0; i < 100_000 && answering.includes(game.phase); i++) {
    const question = game.playerView(id)!.question;
    if (question && answerIn(game, id, question.seq, WRONG)) answeredAt = clock.now();
    // why: steps miss the flash's end, so the check below sees a flash still showing.
    for (const ms of [130, 130, 130, 130, 130, 130, 130, 89, 1]) {
      if (answering.includes(game.phase)) clock.advance(ms);
    }
  }
  expect(game.phase).not.toBeOneOf(answering);
  expect(clock.now() - answeredAt).toBeLessThan(FEEDBACK_MS);
}

function answerThenQuizEnds({ clock, game, id }: Scenario) {
  clock.advance(game.phaseEndsAt! - clock.now() - 500);
  const question = game.playerView(id)!.question!;
  expect(answerIn(game, id, question.seq, WRONG)).toBe(true);
  expect(game.playerView(id)!.feedback).not.toBeNull();
  clock.advance(500);
}

const MODES: Record<string, StreamedMode> = {
  "Tallest Tower": {
    game: (clock) => TowerGame.fromLobby(lobbyFor("tower").handoffFacts("tower"), { clock }),
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: null,
  },
  "Land Grab": {
    game: (clock) => LandGame.fromLobby(lobbyFor("land").handoffFacts("land"), { clock }),
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: null,
  },
  "Hill Fight": {
    game: (clock) => FightGame.fromLobby(lobbyFor("fight").handoffFacts("fight"), { clock }),
    advanceToAnswering: (clock) => clock.advance(3_000),
    // why: the collapse is covered in tests/fight.test.ts with a tower that falls.
    advanceToBetweenRounds: null,
  },
  Sled: {
    game: (clock) => SledGame.fromLobby(lobbyFor("sled").handoffFacts("sled"), { clock }),
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: (scenario) => answerUntilPhaseChangesWithFlashVisible(scenario, ["chase"]),
  },
  "Cup of Death": {
    game: (clock) => CupGame.fromLobby(lobbyFor("cup").handoffFacts("cup"), { clock }),
    advanceToAnswering: (clock, game) => {
      clock.advance(3_000);
      clock.advance(game.phaseEndsAt! - clock.now());
    },
    advanceToBetweenRounds: answerThenQuizEnds,
  },
  "Robot Attack": {
    game: (clock) => RobotGame.fromLobby(lobbyFor("robot").handoffFacts("robot"), { clock }),
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: answerThenQuizEnds,
  },
  "Kingdom Siege": {
    game: (clock) => SiegeGame.fromLobby(lobbyFor("siege").handoffFacts("siege"), { clock }),
    advanceToAnswering: (clock) => clock.advance(3_000),
    advanceToBetweenRounds: (scenario) => answerUntilPhaseChangesWithFlashVisible(scenario, ["build", "wave"]),
  },
  "Gift Grab": {
    game: (clock) => GiftGame.fromLobby(lobbyFor("gift").handoffFacts("gift"), { clock }),
    advanceToAnswering: (clock) => clock.advance(3_000),
    // why: its bonus round is within playing, not a phase between; see its own test below.
    advanceToBetweenRounds: null,
  },
};

function started(mode: StreamedMode): Scenario {
  const clock = new FakeClock();
  const game = mode.game(clock);
  game.start();
  return { clock, game, id: [...game.players.keys()][0]! };
}

function answerOnce({ game, id }: Scenario, option = RIGHT) {
  const question = game.playerView(id)!.question!;
  expect(answerIn(game, id, question.seq, option)).toBeTruthy();
}

describe("Streamed question feedback", () => {
  for (const [name, mode] of Object.entries(MODES)) {
    test(`${name} shows no question or feedback during the countdown`, () => {
      const { game, id } = started(mode);
      expect(game.phase).toBe("countdown");
      expect(game.playerView(id)).toMatchObject({ question: null, feedback: null });
    });

    test(`${name} shows feedback while answering and hides it once the game has finished`, () => {
      const scenario = started(mode);
      mode.advanceToAnswering(scenario.clock, scenario.game);
      // why: wrong, so no mode moves the player off answering (Cup's safe step, Gift's bonus round).
      answerOnce(scenario, WRONG);
      expect(scenario.game.playerView(scenario.id)!.feedback).not.toBeNull();
      scenario.game.session.end();
      expect(scenario.game.phase).toBe("podium");
      expect(scenario.game.playerView(scenario.id)!.feedback).toBeNull();
      expect(scenario.game.playerView(scenario.id)!.question).toBeNull();
    });

    if (mode.advanceToBetweenRounds) {
      test(`${name} hides the question and the feedback flash between rounds, once the quiz is over`, () => {
        const scenario = started(mode);
        mode.advanceToAnswering(scenario.clock, scenario.game);
        mode.advanceToBetweenRounds!(scenario);
        expect(scenario.game.phase).not.toBe("podium");
        expect(scenario.game.playerView(scenario.id)).toMatchObject({ question: null, feedback: null });
      });
    }
  }

  test("Cup of Death hides the feedback flash once an answer makes a player safe, while the quiz goes on", () => {
    const clock = new FakeClock();
    const game = CupGame.fromLobby(lobbyFor("cup").handoffFacts("cup"), { clock });
    game.start();
    MODES["Cup of Death"]!.advanceToAnswering(clock, game);
    const ana = [...game.players.values()][0]!;
    while (!ana.safe) {
      answerOnce({ clock, game, id: ana.id });
      if (!ana.safe) clock.advance(FEEDBACK_MS);
    }
    expect(game.phase).toBe("quiz");
    expect(game.playerView(ana.id)).toMatchObject({ question: null, feedback: null });
    expect(answerIn(game, ana.id, 1, RIGHT)).toBe(false);
  });

  test("Gift Grab hides the question and the feedback flash during its bonus round", () => {
    const clock = new FakeClock();
    const game = GiftGame.fromLobby(lobbyFor("gift").handoffFacts("gift"), { clock });
    game.start();
    clock.advance(3_000);
    const id = [...game.players.keys()][0]!;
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
    const game = GiftGame.fromLobby(lobbyFor("gift").handoffFacts("gift"), { clock });
    game.start();
    clock.advance(3_000);
    const id = [...game.players.keys()][0]!;
    clock.advance(game.hostView().remainingMs - 1);
    expect(answerIn(game, id, game.playerView(id)!.question!.seq, WRONG)).toBe(true);
    const seq = game.playerView(id)!.question!.seq;
    clock.advance(1);
    expect(game.playerView(id)).toMatchObject({ question: null, feedback: null });
    expect(answerIn(game, id, seq, RIGHT)).toBe(false);
  });
});

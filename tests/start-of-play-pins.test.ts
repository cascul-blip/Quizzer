import { describe, expect, test } from "bun:test";
import { cupMode } from "../src/server/game/cup.ts";
import { fightMode } from "../src/server/game/fight.ts";
import { giftMode } from "../src/server/game/gift.ts";
import { landMode } from "../src/server/game/land.ts";
import type { StartContext } from "../src/server/game/mode-entry.ts";
import { robotMode } from "../src/server/game/robot.ts";
import { siegeMode } from "../src/server/game/siege.ts";
import { sledMode } from "../src/server/game/sled.ts";
import { FEEDBACK_MS } from "../src/server/game/stream.ts";
import { towerMode } from "../src/server/game/tower.ts";
import { GIFT_CORRECT_TO_PLAY, GIFT_READY_MS, GIFT_ROUND_MS } from "../src/shared/gift-rules.ts";
import { SIEGE_COUNTDOWN_MS } from "../src/shared/siege-rules.ts";
import { FakeClock, lobbyFacts, startContext } from "./helpers.ts";

// why: pins how each Streamed mode behaves at Start of play before the session takes it over (#508, CODING_STANDARDS > Extractions > Pinned quirks).

const COUNTDOWN = 3000;
const MINUTES = 3;
const GAME_MS = MINUTES * 60_000;

interface QuestionSession<P> {
  players: Map<string, P>;
  playerQuestion(p: P): { fragment: { question: { seq: number } | null } };
}

function begin<P, G extends { start(): void; session: QuestionSession<P> }>(create: (ctx: StartContext) => G) {
  const clock = new FakeClock();
  let changes = 0;
  const onChange = () => {
    changes++;
    onBroadcast?.();
  };
  let onBroadcast: (() => void) | undefined;
  const game = create(startContext({ clock, rng: () => 0, onChange }));
  game.start();
  return {
    game,
    clock,
    changes: () => changes,
    questionSeqs: () => [...game.session.players.values()].map((p) => game.session.playerQuestion(p).fragment.question?.seq ?? null),
    onBroadcast: (fn: () => void) => {
      onBroadcast = fn;
    },
  };
}

const modes = {
  tower: () => begin((ctx) => towerMode.start(lobbyFacts("tower", { settings: { teams: 2, minutes: MINUTES, monster: true } }), ctx).game),
  land: () => begin((ctx) => landMode.start(lobbyFacts("land", { settings: { minutes: MINUTES } }), ctx).game),
  fight: () => begin((ctx) => fightMode.start(lobbyFacts("fight"), ctx).game),
  gift: () => begin((ctx) => giftMode.start(lobbyFacts("gift", { settings: { minutes: MINUTES } }), ctx).game),
};

describe("Start of play pins: all four modes", () => {
  for (const [mode, make] of Object.entries(modes)) {
    test(`${mode}: exactly one broadcast at Start of play, and every current player gets their first Streamed question`, () => {
      const s = make();
      const session = s.game.session;
      const late = session.join("Cid");
      s.clock.advance(COUNTDOWN - 1);
      expect(s.questionSeqs()).toEqual([null, null, null]);
      const before = s.changes();
      s.clock.advance(1);
      expect(s.changes() - before).toBe(1);
      expect(session.phase).toBe("playing");
      expect(session.players.size).toBe(3);
      expect(s.questionSeqs()).toEqual([1, 1, 1]);
      expect(session.players.has(late.id)).toBe(true);
    });
  }
});

describe("Start of play pins: Tower", () => {
  test("monster slots are scheduled at Start of play at 1/5, 2/5, 3/5 and 4/5 of the game length, before the broadcast", () => {
    const s = modes.tower();
    expect(s.game.hostView().nextMonsterRemainingMs).toBeNull();
    s.clock.advance(COUNTDOWN - 1);
    expect(s.game.hostView().nextMonsterRemainingMs).toBeNull();
    let atBroadcast: number | null | undefined;
    s.onBroadcast(() => (atBroadcast ??= s.game.hostView().nextMonsterRemainingMs));
    s.clock.advance(1);
    const slot = GAME_MS / 5;
    expect(atBroadcast).toBe(slot);
    // why: each slot that fires leaves the next one exactly a fifth of the game length away, so the slots sit at 2/5, 3/5 and 4/5 too.
    for (let k = 1; k <= 3; k++) {
      s.clock.advance(slot);
      expect(s.game.hostView().nextMonsterRemainingMs).toBe(slot);
    }
    s.clock.advance(slot);
    expect(s.game.hostView().nextMonsterRemainingMs).toBeNull();
  });

  test("with the monster turned off there are no slots", () => {
    const s = begin((ctx) => towerMode.start(lobbyFacts("tower", { settings: { teams: 2, minutes: MINUTES, monster: false } }), ctx).game);
    s.clock.advance(COUNTDOWN);
    expect(s.game.hostView().nextMonsterRemainingMs).toBeNull();
    s.clock.advance(GAME_MS - 1);
    expect(s.game.egg).toBeNull();
  });
});

describe("Start of play pins: game length", () => {
  test("Tower: the game length is timed from Start of play and counts down from the full length", () => {
    const s = modes.tower();
    s.clock.advance(COUNTDOWN);
    expect(s.game.hostView().remainingMs).toBe(GAME_MS);
    s.clock.advance(1000);
    expect(s.game.hostView().remainingMs).toBe(GAME_MS - 1000);
    s.clock.advance(GAME_MS - 1001);
    expect(s.game.session.phase).toBe("playing");
    s.clock.advance(1);
    expect(s.game.session.phase).toBe("podium");
  });

  test("Land Grab: the game length is timed from Start of play and counts down from the full length", () => {
    const s = modes.land();
    s.clock.advance(COUNTDOWN);
    expect(s.game.hostView().remainingMs).toBe(GAME_MS);
    s.clock.advance(1000);
    expect(s.game.hostView().remainingMs).toBe(GAME_MS - 1000);
    s.clock.advance(GAME_MS - 1001);
    expect(s.game.session.phase).toBe("playing");
    s.clock.advance(1);
    expect(s.game.session.phase).toBe("podium");
  });

  test("Land Grab: the countdown time left shows as remainingMs in the host and phone views", () => {
    const s = modes.land();
    const ana = [...s.game.session.players.values()][0]!;
    expect(s.game.hostView()).toMatchObject({ phase: "countdown", remainingMs: COUNTDOWN });
    expect(s.game.playerView(ana.id)).toMatchObject({ phase: "countdown", remainingMs: COUNTDOWN });
    s.clock.advance(1000);
    expect(s.game.hostView().remainingMs).toBe(COUNTDOWN - 1000);
    expect(s.game.playerView(ana.id)!.remainingMs).toBe(COUNTDOWN - 1000);
  });

  test("Fight: play starts with no game-length clock", () => {
    const s = modes.fight();
    s.clock.advance(COUNTDOWN);
    expect(s.game.session.phase).toBe("playing");
    expect(s.game.session.phaseRemainingMs()).toBe(0);
    expect(s.game.hostView().phaseRemainingMs).toBe(0);
    expect(() => s.game.session.startGameLength("playing")).toThrow("This game has no game length");
  });

  test("Gift Grab: when the game length runs out the game enters its finishing phase, and bonus rounds still play out", () => {
    const s = modes.gift();
    s.clock.advance(COUNTDOWN);
    const ana = [...s.game.session.players.values()][0]!;
    s.clock.advance(GAME_MS - 5 * FEEDBACK_MS);
    for (let i = 0; i < GIFT_CORRECT_TO_PLAY; i++) {
      const question = s.game.playerView(ana.id)!.question!;
      expect(s.game.session.answer(ana.id, question.seq, question.text === "2 + 2?" ? 1 : 0)?.correct).toBe(true);
      s.clock.advance(FEEDBACK_MS);
    }
    expect(s.game.session.phase).toBe("finishing");
    expect(s.game.playerView(ana.id)!.bonus).not.toBeNull();
    s.clock.advance(GIFT_READY_MS + GIFT_ROUND_MS - 1);
    expect(s.game.session.phase).toBe("finishing");
    s.clock.advance(1);
    expect(s.game.session.phase).toBe("podium");
  });
});

describe("Start of play pins: countdown length", () => {
  const all = {
    tower: () => begin((ctx) => towerMode.start(lobbyFacts("tower", { settings: { teams: 2 } }), ctx).game),
    land: () => begin((ctx) => landMode.start(lobbyFacts("land"), ctx).game),
    fight: () => begin((ctx) => fightMode.start(lobbyFacts("fight"), ctx).game),
    gift: () => begin((ctx) => giftMode.start(lobbyFacts("gift"), ctx).game),
    sled: () => begin((ctx) => sledMode.start(lobbyFacts("sled"), ctx).game),
    robot: () => begin((ctx) => robotMode.start(lobbyFacts("robot"), ctx).game),
    cup: () => begin((ctx) => cupMode.start(lobbyFacts("cup"), ctx).game),
  };
  for (const [mode, make] of Object.entries(all)) {
    test(`${mode}: the countdown lasts 3000 ms`, () => {
      const s = make();
      expect(s.game.session.phase).toBe("countdown");
      expect(s.game.session.phaseRemainingMs()).toBe(3000);
      s.clock.advance(2999);
      expect(s.game.session.phase).toBe("countdown");
      s.clock.advance(1);
      expect(s.game.session.phase).not.toBe("countdown");
    });
  }

  test("siege keeps its own countdown length", () => {
    const s = begin((ctx) => siegeMode.start(lobbyFacts("siege"), ctx).game);
    expect(s.game.session.phaseRemainingMs()).toBe(SIEGE_COUNTDOWN_MS);
    s.clock.advance(SIEGE_COUNTDOWN_MS - 1);
    expect(s.game.session.phase).toBe("countdown");
    s.clock.advance(1);
    expect(s.game.session.phase).not.toBe("countdown");
  });
});

describe("Start of play pins: Gift Grab ended during the countdown", () => {
  test("a game ended during the countdown doesn't start play or deal any questions", () => {
    const s = modes.gift();
    s.clock.advance(1000);
    s.game.session.end();
    s.clock.advance(COUNTDOWN);
    expect(s.game.session.phase).toBe("podium");
    expect(s.questionSeqs()).toEqual([null, null]);
  });
});

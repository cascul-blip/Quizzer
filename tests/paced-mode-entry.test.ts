import { describe, expect, test } from "bun:test";
import { classicMode } from "../src/server/game/classic-entry.ts";
import { duelMode } from "../src/server/game/duel.ts";
import type { MemoryGame } from "../src/server/game/memory.ts";
import { memoryMode } from "../src/server/game/memory-entry.ts";
import { pacedModeEntry } from "../src/server/game/mode-entry.ts";
import type { ModeGame } from "../src/server/game/modes.ts";
import { lobbyFacts, startContext } from "./helpers.ts";

// why: direct tests of pacedModeEntry (CODING_STANDARDS > Extractions), with a fake paced game.

function fakeGame(acceptAnswer = true) {
  const calls: string[] = [];
  const session = {
    pacing: "auto",
    answer: (playerId: string, qIndex: number, value: number | string) => {
      calls.push(`answer ${playerId} ${qIndex} ${String(value)}`);
      return acceptAnswer;
    },
    join: (nickname: unknown) => {
      calls.push(`join ${String(nickname)}`);
      return { id: "p1", nickname: String(nickname), token: "t", connected: true, avatar: null };
    },
    byToken: () => null,
    kick: () => null,
    setConnected: () => {},
    end: () => calls.push("end"),
    dispose: () => {},
    setPacing: () => calls.push("session setPacing"),
    next: () => calls.push("session next"),
    skip: () => calls.push("session skip"),
  };
  // checked: the entry reaches the game only through its session.
  return { game: { session } as unknown as ModeGame["memory"], session, calls };
}

describe("Paced mode entry", () => {
  test("start builds the game with create and logs startLog", () => {
    const made: unknown[] = [];
    const entry = pacedModeEntry<"memory", ModeGame["memory"]>({
      ...memoryMode,
      create: (lobby, ctx) => {
        const game = memoryMode.start(lobby, ctx).game;
        made.push(game);
        return game;
      },
      startLog: (game) => `log ${game.session.players.size}`,
    });
    const { game, log } = entry.start(lobbyFacts("memory"), startContext());
    expect(made).toEqual([game]);
    expect(log).toBe("log 2");
  });

  test("a null startLog logs nothing, as Classic's start did before the session adopted the lobby", () => {
    expect(classicMode.start(lobbyFacts("classic"), startContext()).log).toBeNull();
  });

  test("session, join and teams come from the game's Paced session", () => {
    const entry = pacedModeEntry<"memory", ModeGame["memory"]>({ ...memoryMode, create: () => fakeGame().game, startLog: () => "" });
    const { game, session, calls } = fakeGame();
    // checked: the fake session stands in for the game's Paced session.
    expect(entry.session(game)).toBe(session as unknown as MemoryGame["session"]);
    expect(entry.join(game, "Cara", null).nickname).toBe("Cara");
    expect(calls).toEqual(["join Cara"]);
    expect(entry.teams({ boardSize: 6 })).toBeNull();
  });

  test("handle routes paced.answer to session.answer and returns resend when refused", () => {
    const handled: string[] = [];
    const entry = pacedModeEntry<"memory", ModeGame["memory"]>({
      ...memoryMode,
      create: () => fakeGame().game,
      startLog: () => "",
      handle: (_game, playerId, msg) => {
        handled.push(`${playerId} ${msg.type}`);
      },
    });
    const accepted = fakeGame(true);
    expect(entry.handle(accepted.game, "p1", { type: "paced.answer", index: 2, option: 1 })).toBeUndefined();
    expect(accepted.calls).toEqual(["answer p1 2 1"]);
    expect(handled).toEqual([]);

    const refused = fakeGame(false);
    expect(entry.handle(refused.game, "p1", { type: "paced.answer", index: 2, option: 0, text: "hi" })).toBe("resend");
    expect(refused.calls).toEqual(["answer p1 2 hi"]);

    entry.handle(accepted.game, "p1", { type: "memory.confirm", turnId: 1, step: 1, position: 0 });
    expect(handled).toEqual(["p1 memory.confirm"]);
  });

  test("a mode without mode-specific messages omits handle and still routes paced.answer", () => {
    const { game, calls } = fakeGame(true);
    // checked: the fake game stands in for Showdown's game, which only exposes its Paced session to the entry.
    expect(duelMode.handle(game as unknown as ModeGame["duel"], "p1", { type: "paced.answer", index: 0, option: 3 })).toBeUndefined();
    expect(calls).toEqual(["answer p1 0 3"]);
  });
});

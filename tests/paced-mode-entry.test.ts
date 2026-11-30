import { describe, expect, test } from "bun:test";
import { classicMode } from "../src/server/game/classic-entry.ts";
import type { MemoryGame } from "../src/server/game/memory.ts";
import { memoryMode } from "../src/server/game/memory-entry.ts";
import type { ModeGame } from "../src/server/game/mode-entry.ts";
import { pacedModeEntry } from "../src/server/game/mode-entry.ts";
import { lobbyFacts, startContext } from "./helpers.ts";

// why: direct tests of pacedModeEntry (CODING_STANDARDS > Extractions), with a fake paced game.

function fakeGame() {
  const calls: string[] = [];
  const session = {
    pacing: "auto",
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
    const entry = pacedModeEntry<"memory">({
      ...memoryMode,
      create: (lobby, ctx) => {
        const game = memoryMode.start(lobby, ctx).game;
        made.push(game);
        return game;
      },
      startLog: (game) => `log ${game.players.size}`,
    });
    const { game, log } = entry.start(lobbyFacts("memory"), startContext());
    expect(made).toEqual([game]);
    expect(log).toBe("log 2");
  });

  test("a null startLog logs nothing, as Classic's start did before the session adopted the lobby", () => {
    expect(classicMode.start(lobbyFacts("classic"), startContext()).log).toBeNull();
  });

  test("session, join and teams come from the game's Paced session", () => {
    const entry = pacedModeEntry<"memory">({ ...memoryMode, create: () => fakeGame().game, startLog: () => "" });
    const { game, session, calls } = fakeGame();
    // checked: the fake session stands in for the game's Paced session.
    expect(entry.session(game)).toBe(session as unknown as MemoryGame["session"]);
    expect(entry.join(game, "Cara", null).nickname).toBe("Cara");
    expect(calls).toEqual(["join Cara"]);
    expect(entry.teams({ boardSize: 6 })).toBeNull();
  });

  test("a pacing-commands override takes setPacing, next and skip; the lifecycle stays on the session", () => {
    const { game, calls } = fakeGame();
    const entry = pacedModeEntry<"memory">({
      ...memoryMode,
      create: () => game,
      startLog: () => "",
      pacingCommands: () => ({
        pacing: "manual",
        setPacing: () => calls.push("mode setPacing"),
        next: () => calls.push("mode next"),
        skip: () => calls.push("mode skip"),
      }),
    });
    const controls = entry.session(game);
    expect(controls.pacing).toBe("manual");
    controls.setPacing("auto");
    controls.next();
    controls.skip();
    controls.end();
    expect(calls).toEqual(["mode setPacing", "mode next", "mode skip", "end"]);
  });
});

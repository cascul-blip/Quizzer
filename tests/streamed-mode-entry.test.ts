import { describe, expect, test } from "bun:test";
import type { ModeGame } from "../src/server/game/mode-entry.ts";
import { modeListsMsg, streamedModeEntry } from "../src/server/game/mode-entry.ts";
import { towerMode } from "../src/server/game/tower.ts";

// why: direct tests of the shared mode-entry module (CODING_STANDARDS > Extractions), with a stub mode entry and game.

function stubbed(accept: boolean) {
  const handled: unknown[] = [];
  const answers: unknown[][] = [];
  const entry = streamedModeEntry<"tower">({
    ...towerMode,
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

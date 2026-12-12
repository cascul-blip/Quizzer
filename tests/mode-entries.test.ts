import { describe, expect, test } from "bun:test";
import type { ModeEntry } from "../src/server/game/mode-entry.ts";
import { modeOfMsg } from "../src/server/game/mode-entry.ts";
import { MODES } from "../src/server/game/modes.ts";
import { keysOf } from "../src/shared/keys-of.ts";
import { SHARED_MODES } from "../src/shared/mode-entries.ts";
import type { PacedAnswerMsg, StreamedAnswerMsg } from "../src/shared/mode-views.ts";
import { FakeClock, lobbyFacts, startContext } from "./helpers.ts";

// why: the compiler ties these to the shared answer types, so renaming either message breaks the build here.
const STREAMED_ANSWER: StreamedAnswerMsg["type"] = "streamed.answer";
const PACED_ANSWER: PacedAnswerMsg["type"] = "paced.answer";

describe("Shared mode entries", () => {
  test("no two modes list the same phone message type, except the shared Streamed and Paced answers", () => {
    const listed = keysOf(SHARED_MODES).flatMap((mode) =>
      SHARED_MODES[mode].msgTypes.filter((type) => type !== STREAMED_ANSWER && type !== PACED_ANSWER).map((type) => `${type} (${mode})`),
    );
    const types = listed.map((entry) => entry.split(" ")[0]);
    expect(listed.filter((_, i) => types.indexOf(types[i]) !== i)).toEqual([]);
  });

  test("routes each phone message to the mode that lists it", () => {
    expect(modeOfMsg("setAvatar")).toBe("classic");
    expect(modeOfMsg("tower.drop")).toBe("tower");
    expect(modeOfMsg("sled.tap")).toBe("sled");
    expect(modeOfMsg("racer.lever")).toBe("racer");
    expect(modeOfMsg("siege.map")).toBe("siege");
    expect(modeOfMsg("memory.confirm")).toBe("memory");
  });

  test("join, resume and unknown types belong to no mode", () => {
    expect(modeOfMsg("join")).toBeUndefined();
    expect(modeOfMsg("resume")).toBeUndefined();
    expect(modeOfMsg("nope")).toBeUndefined();
    expect(modeOfMsg("toString")).toBeUndefined();
  });
});

function joinsThroughGame<M extends "classic" | "racer" | "duel" | "memory", G>(entry: ModeEntry<M, G>, mode: M) {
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

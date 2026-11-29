import { describe, expect, test } from "bun:test";
import { modeOfMsg } from "../src/server/game/mode-entry.ts";
import { keysOf } from "../src/shared/keys-of.ts";
import { SHARED_MODES } from "../src/shared/mode-entries.ts";
import type { StreamedAnswerMsg } from "../src/shared/mode-views.ts";

// why: the compiler ties this to the Streamed answer's type, so renaming the message breaks the build here.
const STREAMED_ANSWER: StreamedAnswerMsg["type"] = "streamed.answer";

describe("Shared mode entries", () => {
  test("no two modes list the same phone message type, except the shared Streamed answer", () => {
    const listed = keysOf(SHARED_MODES).flatMap((mode) =>
      SHARED_MODES[mode].msgTypes.filter((type) => type !== STREAMED_ANSWER).map((type) => `${type} (${mode})`),
    );
    const types = listed.map((entry) => entry.split(" ")[0]);
    expect(listed.filter((_, i) => types.indexOf(types[i]) !== i)).toEqual([]);
  });

  test("routes each phone message to the mode that lists it", () => {
    expect(modeOfMsg("answer")).toBe("classic");
    expect(modeOfMsg("setAvatar")).toBe("classic");
    expect(modeOfMsg("tower.drop")).toBe("tower");
    expect(modeOfMsg("sled.tap")).toBe("sled");
    expect(modeOfMsg("racer.lever")).toBe("racer");
    expect(modeOfMsg("siege.map")).toBe("siege");
    expect(modeOfMsg("duel.answer")).toBe("duel");
  });

  test("join, resume and unknown types belong to no mode", () => {
    expect(modeOfMsg("join")).toBeUndefined();
    expect(modeOfMsg("resume")).toBeUndefined();
    expect(modeOfMsg("nope")).toBeUndefined();
    expect(modeOfMsg("toString")).toBeUndefined();
  });
});

import { describe, expect, test } from "bun:test";
import { BroadcastHold } from "../src/server/game/broadcast-hold.ts";

function setup() {
  const sent = { count: 0 };
  const hold = new BroadcastHold(() => sent.count++);
  return { sent, hold };
}

describe("Broadcast hold", () => {
  test("changed broadcasts straight away outside a hold", () => {
    const { sent, hold } = setup();
    hold.changed();
    hold.changed();
    expect(sent.count).toBe(2);
  });

  test("a hold sends exactly one broadcast however many changes happen inside it", () => {
    const { sent, hold } = setup();
    hold.once(() => {
      hold.changed();
      hold.changed();
    });
    expect(sent.count).toBe(1);
  });

  test("a hold with no changes inside still broadcasts once", () => {
    const { sent, hold } = setup();
    hold.once(() => {});
    expect(sent.count).toBe(1);
  });

  test("a nested hold broadcasts once, at the end of the outer one", () => {
    const { sent, hold } = setup();
    hold.once(() => {
      hold.once(() => hold.changed());
      expect(sent.count).toBe(0);
    });
    expect(sent.count).toBe(1);
  });

  test("a throwing hold releases without broadcasting, so later changes go out", () => {
    const { sent, hold } = setup();
    expect(() =>
      hold.once(() => {
        hold.changed();
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(sent.count).toBe(0);
    hold.changed();
    expect(sent.count).toBe(1);
  });
});

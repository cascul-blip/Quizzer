import { describe, expect, test } from "bun:test";
import { keysOf } from "../src/shared/keys-of.ts";
import type { GameMode } from "../src/shared/mode-entries.ts";
import { SHARED_MODES } from "../src/shared/mode-entries.ts";
import { departureHub } from "./departure-harness.ts";

const h = departureHub();

const PLAYING: { [M in GameMode]: string } = {
  classic: "open",
  tower: "playing",
  sled: "chase",
  fight: "playing",
  robot: "quiz",
  land: "playing",
  racer: "confidence",
  cup: "roll",
  siege: "build",
  duel: "open",
  gift: "playing",
  memory: "open",
  battleship: "playing",
};

const roster = () => [...h.running().session.players.values()].map((p) => `${p.nickname}${p.connected ? "" : " (away)"}`);

describe("Departure in play, every mode", () => {
  for (const mode of keysOf(SHARED_MODES)) {
    const name = SHARED_MODES[mode].name;

    test(`kicking a player from ${name} drops them from the Roster, tells their phone, and broadcasts once`, () => {
      h.start(mode);
      h.ctx.clock.advance(3_500);
      expect<string>(h.host().phase).toBe(PLAYING[mode]);

      expect(h.depart("Ivy", "kicked")).toBe(1);

      expect<string>(h.host().phase).toBe(PLAYING[mode]);
      expect(roster()).toEqual(["Noel", "Holly"]);
      expect(h.phone("Ivy").raw.at(-1)).toEqual({ type: "kicked" });
    });

    test(`a player whose phone drops in ${name} stays on the Roster as away and the game broadcasts once`, () => {
      h.start(mode);
      h.ctx.clock.advance(3_500);

      expect(h.depart("Ivy", "away")).toBe(1);

      expect<string>(h.host().phase).toBe(PLAYING[mode]);
      expect(roster()).toEqual(["Noel", "Holly", "Ivy (away)"]);
    });

    test(`a player who comes back to ${name} is found by their token and sees the game again`, () => {
      h.start(mode);
      h.ctx.clock.advance(3_500);
      const token = h.phone("Ivy").token!;
      h.depart("Ivy", "away");

      const back = h.reconnect(token);

      expect(back.raw).toContainEqual({ type: "joined", playerId: h.id("Ivy"), token, images: [] });
      expect(back.view?.kind).toBe(mode);
      expect(roster()).toEqual(["Noel", "Holly", "Ivy"]);
    });
  }
});

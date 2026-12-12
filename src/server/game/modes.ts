import type { GameMode } from "../../shared/mode-entries.ts";
import { battleshipMode } from "./battleship-entry.ts";
import { classicMode } from "./classic-entry.ts";
import { cupMode } from "./cup.ts";
import { duelMode } from "./duel.ts";
import { fightMode } from "./fight.ts";
import { giftMode } from "./gift.ts";
import { landMode } from "./land.ts";
import { memoryMode } from "./memory-entry.ts";
import type { ModeEntry } from "./mode-entry.ts";
import { racerMode } from "./racer.ts";
import { robotMode } from "./robot.ts";
import { siegeMode } from "./siege.ts";
import { sledMode } from "./sled.ts";
import { towerMode } from "./tower.ts";

const RAW_MODES = {
  classic: classicMode,
  tower: towerMode,
  sled: sledMode,
  fight: fightMode,
  robot: robotMode,
  land: landMode,
  racer: racerMode,
  cup: cupMode,
  siege: siegeMode,
  duel: duelMode,
  gift: giftMode,
  memory: memoryMode,
  battleship: battleshipMode,
};

export type ModeGame = { [M in GameMode]: ReturnType<(typeof RAW_MODES)[M]["start"]>["game"] };

export type LiveGame = ModeGame[GameMode];

export const MODES: { [M in GameMode]: ModeEntry<M, ModeGame[M]> } = RAW_MODES;

/** why: callers pass back the same game they looked the entry up with. */
export function entryOf(game: LiveGame): ModeEntry<GameMode, LiveGame> {
  // checked: MODES[game.runningMode] is the entry for game's own mode.
  return MODES[game.runningMode] as unknown as ModeEntry<GameMode, LiveGame>;
}

import type { Clock } from "./common.ts";

/** why: generic over the game so a session can name its own game in onFinish without importing every mode's game (mode-entry.ts). */
export interface GameStart<G> {
  clock?: Clock;
  rng?: () => number;
  dataDir: string;
  onChange: () => void;
  onActivity: (playerId: string) => void;
  onTick: () => void;
  onFinish: (game: G) => void;
}

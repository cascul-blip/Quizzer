import { BATTLESHIP_MAX_TEAMS, BATTLESHIP_MIN_TEAMS } from "../../shared/battleship-rules.ts";
import { battleshipShared } from "../../shared/modes/battleship.ts";
import { BattleshipGame, buildBattleshipResults } from "./battleship.ts";
import { GameError } from "./common.ts";
import { streamedModeEntry, unhandled } from "./mode-entry.ts";

export const battleshipMode = streamedModeEntry<"battleship", BattleshipGame>({
  ...battleshipShared,
  defaultSettings: { teams: 2 },
  readSettings(raw) {
    const teams = Math.trunc(Number(raw.teams));
    if (!(teams >= BATTLESHIP_MIN_TEAMS && teams <= BATTLESHIP_MAX_TEAMS)) {
      throw new GameError(`Teams must be between ${BATTLESHIP_MIN_TEAMS} and ${BATTLESHIP_MAX_TEAMS}`);
    }
    return { teams };
  },
  create: (lobby, ctx) => new BattleshipGame(lobby, ctx),
  startLog: (game) => `${battleshipShared.name} started: ${game.teams.length} teams`,
  teams: (settings) => settings.teams,
  results: buildBattleshipResults,
  handle(game, playerId, msg) {
    switch (msg.type) {
      case "battleship.torpedo":
        return game.torpedo(playerId, Number(msg.cell)) ? undefined : "resend";
      case "battleship.sonar":
        return game.sonar(playerId, Number(msg.cell)) ? undefined : "resend";
      default:
        return unhandled(msg);
    }
  },
});

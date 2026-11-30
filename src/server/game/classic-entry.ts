import { answerOf } from "../../shared/answer-match.ts";
import { classicShared } from "../../shared/modes/classic.ts";
import { buildClassicResults, ClassicGame } from "./classic.ts";
import type { ModeEntry } from "./mode-entry.ts";
import { pacedModeEntry, unhandled } from "./mode-entry.ts";

export const classicMode: ModeEntry<"classic"> = pacedModeEntry<"classic">({
  ...classicShared,
  lobbyControlError: (message) => message,
  defaultSettings: {},
  readSettings: () => ({}),
  create: (lobby, ctx) => new ClassicGame(lobby, ctx),
  startLog: (game) => `${classicShared.name} started with ${game.players.size} player(s)`,
  pacingCommands: (game) => game,
  viewBatch: (game, send) => game.viewBatch(send),
  results: buildClassicResults,
  handle(game, playerId, msg) {
    switch (msg.type) {
      case "answer":
        game.answer(playerId, Number(msg.qIndex), answerOf(msg));
        return;
      case "setAvatar":
        game.setAvatar(playerId, msg.avatar, msg.accessory);
        return;
      default:
        return unhandled(msg);
    }
  },
});

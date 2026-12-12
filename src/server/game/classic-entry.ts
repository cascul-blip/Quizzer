import { classicShared } from "../../shared/modes/classic.ts";
import { buildClassicResults, ClassicGame } from "./classic.ts";
import { pacedModeEntry, unhandled } from "./mode-entry.ts";

export const classicMode = pacedModeEntry<"classic", ClassicGame>({
  ...classicShared,
  lobbyControlError: (message) => message,
  defaultSettings: {},
  readSettings: () => ({}),
  create: (lobby, ctx) => new ClassicGame(lobby, ctx),
  startLog: () => null,
  viewBatch: (game, send) => game.viewBatch(send),
  results: buildClassicResults,
  handle(game, playerId, msg) {
    switch (msg.type) {
      case "setAvatar":
        game.setAvatar(playerId, msg.avatar, msg.accessory);
        return;
      default:
        msg.type satisfies never;
        // checked: Classic has one mode-specific message, so TypeScript narrows its type to never above.
        return unhandled(msg as never);
    }
  },
});

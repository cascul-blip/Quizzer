import { answerOf } from "../../shared/answer-match.ts";
import { MEMORY_BOARD_SIZES, MEMORY_DEFAULT_BOARD_SIZE, memoryShared } from "../../shared/modes/memory.ts";
import { MemoryGame } from "./memory.ts";
import type { ModeEntry } from "./mode-entry.ts";
import { pacedModeEntry, unhandled } from "./mode-entry.ts";
import { sheet } from "./results.ts";

export const memoryMode: ModeEntry<"memory"> = pacedModeEntry<"memory">({
  ...memoryShared,
  defaultSettings: { boardSize: MEMORY_DEFAULT_BOARD_SIZE },
  readSettings: (raw, current) => ({
    boardSize: MEMORY_BOARD_SIZES.find((size) => size === raw.boardSize) ?? current.boardSize,
  }),
  create: (lobby, ctx) => new MemoryGame(lobby, ctx),
  startLog: (game) => `${memoryShared.name} started with ${game.session.players.size} player(s)`,
  results: (game) =>
    sheet(
      [
        { header: "Rank", value: (r) => r.place },
        { header: "Nickname", value: (r) => r.player.nickname },
        { header: "Matched pairs", value: (r) => r.player.pairs },
        { header: "Correct answers", value: (r) => r.player.correct },
        { header: "Total time (s)", value: (r) => (r.player.totalMs / 1_000).toFixed(3) },
      ],
      game.podium.rows,
    ),
  handle(game, playerId, msg) {
    switch (msg.type) {
      case "memory.answer":
        return game.answer(playerId, Number(msg.index), answerOf(msg)) ? undefined : "resend";
      case "memory.confirm":
        return game.confirm(playerId, msg.turnId, msg.step, msg.position) ? undefined : "resend";
      default:
        return unhandled(msg);
    }
  },
});

import { answerOf } from "../../shared/answer-match.ts";
import { MEMORY_BOARD_SIZES, MEMORY_DEFAULT_BOARD_SIZE, memoryShared } from "../../shared/modes/memory.ts";
import { MemoryGame } from "./memory.ts";
import type { ModeEntry } from "./mode-entry.ts";
import { handoffOptions, unhandled } from "./mode-entry.ts";
import { sheet } from "./results.ts";

export const memoryMode: ModeEntry<"memory"> = {
  ...memoryShared,
  defaultSettings: { boardSize: MEMORY_DEFAULT_BOARD_SIZE },
  readSettings: (raw, current) => ({
    boardSize: MEMORY_BOARD_SIZES.find((size) => size === raw.boardSize) ?? current.boardSize,
  }),
  start(lobby, ctx) {
    const game = new MemoryGame(lobby, handoffOptions(ctx));
    return { game, log: `${this.name} started with ${game.players.size} player(s)` };
  },
  session: (game) => game.session,
  join: (game, nickname, avatar) => game.join(nickname, avatar),
  teams: () => null,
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
};

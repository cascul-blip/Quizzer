import { tmpdir } from "node:os";
import type { Clock } from "../../src/server/game/common.ts";
import { Lobby } from "../../src/server/game/lobby.ts";
import type { StartContext } from "../../src/server/game/mode-entry.ts";
import { siegeMode } from "../../src/server/game/siege.ts";
import type { Quiz } from "../../src/shared/quiz-schema.ts";

/** why: a clock the preview steps by hand, so the fixture freezes the game a few seconds in. */
let now = 1_000_000;
const timers = new Map<number, { at: number; fn: () => void }>();
let seq = 0;
const clock: Clock = {
  now: () => now,
  setTimeout: (fn, ms) => {
    timers.set(++seq, { at: now + ms, fn });
    return seq;
  },
  clearTimeout: (h) => void timers.delete(h as number),
};
function advance(ms: number) {
  const end = now + ms;
  for (;;) {
    const next = [...timers].filter(([, t]) => t.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
    if (!next) break;
    timers.delete(next[0]);
    now = next[1].at;
    next[1].fn();
  }
  now = end;
}

const quiz: Quiz = {
  id: "preview-toybox",
  title: "Christmas Toybox",
  description: "",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  settings: { shuffleQuestions: false, shuffleAnswers: false },
  questions: [{ id: "q1", type: "multiple_choice", text: "2 + 2?", timeLimitSec: 20, options: ["3", "4", "5", "22"], correct: [1] }],
};
const ctx: StartContext = { clock, dataDir: tmpdir(), onChange: () => {}, onActivity: () => {}, onTick: () => {}, onFinish: () => {} };
const lobby = new Lobby(quiz);
lobby.setMode("siege");
const player = lobby.join("Holly");
const game = siegeMode.start(lobby.handoffFacts("siege"), ctx).game;
game.start();
advance(3000);
const fixture = { host: game.hostView(), phone: game.playerView(player.id) };

import { resolve } from "node:path";

const outdir = "/tmp/quizzer-siege-preview";
const build = await Bun.build({
  entrypoints: [resolve(import.meta.dir, "host.tsx"), resolve(import.meta.dir, "phone.tsx")],
  outdir,
  target: "browser",
  splitting: true,
  loader: { ".webp": "file", ".mp3": "file" },
});
if (!build.success) throw new Error(build.logs.join("\n"));
const server = Bun.serve({
  port: 8095,
  hostname: "127.0.0.1",
  async fetch(req) {
    const path = new URL(req.url).pathname;
    if (path === "/fixture") return Response.json(fixture);
    if (path === "/" || path === "/phone") {
      const entry = path === "/phone" ? "phone" : "host";
      return new Response(
        `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/${entry}.css"></head><body><div id="app"></div><script type="module" src="/${entry}.js"></script></body></html>`,
        { headers: { "Content-Type": "text/html" } },
      );
    }
    if (path.includes("..")) return new Response("Not found", { status: 404 });
    const file = Bun.file(resolve(outdir, path.slice(1)));
    return (await file.exists()) ? new Response(file) : new Response("Not found", { status: 404 });
  },
});
console.log(`Siege art preview: ${server.url}`);

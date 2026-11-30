import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ClassicGame, Clock } from "../src/server/game/classic.ts";
import { classicMode } from "../src/server/game/classic-entry.ts";
import { Lobby } from "../src/server/game/lobby.ts";
import type { LobbyFacts } from "../src/server/game/lobby-facts.ts";
import type { StartContext } from "../src/server/game/mode-entry.ts";
import type { GameMode } from "../src/shared/mode-entries.ts";
import type { Pacing } from "../src/shared/mode-views.ts";
import type { ShuffleOptions } from "../src/shared/protocol.ts";
import type { Quiz } from "../src/shared/quiz-schema.ts";

export class FakeClock implements Clock {
  t = 1_000_000;
  private seq = 0;
  private timers = new Map<number, { at: number; fn: () => void }>();

  now() {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number) {
    const id = ++this.seq;
    this.timers.set(id, { at: this.t + ms, fn });
    return id;
  }
  clearTimeout(h: unknown) {
    this.timers.delete(h as number);
  }
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      let next: [number, { at: number; fn: () => void }] | null = null;
      for (const e of this.timers) if (e[1].at <= end && (!next || e[1].at < next[1].at)) next = e;
      if (!next) break;
      this.timers.delete(next[0]);
      this.t = next[1].at;
      next[1].fn();
    }
    this.t = end;
  }
}

export function tempDir(): { dir: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "quizzer-test-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

export function sampleQuiz(overrides: Partial<Quiz> = {}): Quiz {
  return {
    id: "sample-abcd",
    title: "Sample",
    description: "",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    settings: { shuffleQuestions: false, shuffleAnswers: false },
    questions: [
      { id: "q1", type: "multiple_choice", text: "2 + 2?", timeLimitSec: 20, options: ["3", "4", "5", "22"], correct: [1] },
      { id: "q2", type: "true_false", text: "The sky is blue", timeLimitSec: 10, options: ["True", "False"], correct: [0] },
      { id: "q3", type: "multiple_choice", text: "Pick a prime", timeLimitSec: 10, options: ["2", "4", "7"], correct: [0, 2] },
    ],
    ...overrides,
  };
}

export interface ClassicGameOptions extends Partial<StartContext> {
  pacing?: Pacing;
  shuffle?: ShuffleOptions;
}

/** why: Classic tests build the game through the mode entry's start, from a lobby with no players. */
export function classicGame(quiz: Quiz, opts: ClassicGameOptions = {}): ClassicGame {
  const { pacing, shuffle, ...ctx } = opts;
  const lobby = new Lobby(quiz);
  lobby.setMode("classic");
  if (pacing) lobby.setPacing(pacing);
  if (shuffle) lobby.setShuffle(shuffle);
  return classicMode.start(lobby.handoffFacts("classic"), startContext(ctx)).game;
}

export interface LobbyFactsOptions {
  quiz?: Quiz;
  settings?: Record<string, unknown>;
  shuffleAnswers?: boolean;
  protect?: boolean;
  players?: readonly string[];
}

/** why: tests start games from the same lobby facts the hub hands a mode entry's start. */
export function lobbyFacts<M extends GameMode>(mode: M, opts: LobbyFactsOptions = {}): LobbyFacts<M> {
  const lobby = new Lobby(opts.quiz ?? sampleQuiz());
  lobby.setMode(mode);
  if (opts.settings) lobby.setModeSettings(mode, { ...lobby.settings[mode], ...opts.settings });
  if (opts.shuffleAnswers !== undefined) lobby.setShuffle({ questions: false, answers: opts.shuffleAnswers });
  if (opts.protect !== undefined) lobby.setProtect(opts.protect);
  for (const name of opts.players ?? ["Ana", "Ben"]) lobby.join(name);
  return lobby.handoffFacts(mode);
}

export function startContext(over: Partial<StartContext> = {}): StartContext {
  return { dataDir: tmpdir(), onChange: () => {}, onActivity: () => {}, onTick: () => {}, onFinish: () => {}, ...over };
}

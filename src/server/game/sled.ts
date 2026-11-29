import type { AnswerValue } from "../../shared/answer-match.ts";
import { answerOf } from "../../shared/answer-match.ts";
import type { AvatarChoice } from "../../shared/avatars.ts";
import { CHRISTMAS_GLYPHS, glyphId, parseGlyph, variantsOf } from "../../shared/glyphs.ts";
import type { HostSledState, PlayerSledView, SledAwardKey, SledPhase } from "../../shared/modes/sled.ts";
import { CORRECT_PER_BOOST, sledShared } from "../../shared/modes/sled.ts";
import type { Quiz } from "../../shared/quiz-schema.ts";
import type { Clock } from "./common.ts";
import { GameError, shuffle } from "./common.ts";
import type { LobbyChoices, LobbyFacts } from "./lobby-facts.ts";
import type { ModeEntry } from "./mode-entry.ts";
import { handoffOptions, unhandled } from "./mode-entry.ts";
import type { Podium } from "./podium.ts";
import { buildPodium, emptyPodium } from "./podium.ts";
import type { Column, ResultsSheet } from "./results.ts";
import { sheet } from "./results.ts";
import type { BasePlayer, DepartureReason } from "./roster.ts";
import { most } from "./standings.ts";
import type { AnswerTotals } from "./stream.ts";
import { StreamedSession } from "./streamed-session.ts";

export const COUNTDOWN_MS = 3000;
const SLED_AWARD_VALUES: Record<SledAwardKey, (p: SledPlayer) => number> = {
  topBooster: (p) => p.boosts,
  sharpestEyes: (p) => p.trailHits,
  mostCorrect: (p) => p.correct,
};
export const ESCAPED_MS = 3500;
export const CAUGHT_MS = 4000;
export const GAP_START = 30;
export const GAP_MAX = 45;
const GOBLIN_SPEED_INCREASE_PER_LEVEL = 0.25;
export const BOOST_POWER = 35;
export const BOOSTS_BASE = 3;
/** why: the server accepts a boost a little before the end of the phone's two-second hold. */
export const BOOST_MIN_HOLD_MS = 1500;
export const TRAIL_SYMBOLS = 5;
const TRAIL_ADVANCE_FRACTION = 0.7;
export const TRAIL_SYMBOL_TIMEOUT_MS = 8000;
const TRAIL_MAX_MS = 100_000;
export const TRAIL_WRONG_LOCK_MS = 1000;
export const TRAIL_METERS_PER_HIT = 2;
export const LEVEL_METERS = 100;
const GRID_SIZE = 6;
export const LOOKALIKES = 3;
const PLAYERS_PER_INSTRUCTOR = 6;
const MAX_INSTRUCTORS = 4;

export const speedFor = (level: number) => 1 + GOBLIN_SPEED_INCREASE_PER_LEVEL * (level - 1);

export interface SledPlayer extends BasePlayer, AnswerTotals {
  state: "question" | "boost" | "waiting";
  towardBoost: number;
  boostReadyAt: number;
  boosts: number;
  trailHits: number;
  instructorRounds: number;
  grid: string[];
  lockedUntil: number;
}

interface Instructor {
  playerId: string;
  symbols: string[];
  index: number;
  /** why: the instructor themselves when playing solo. */
  group: string[];
  found: Set<string>;
  solo: boolean;
  endsAt: number;
}

interface SledOptions {
  clock?: Clock;
  rng?: () => number;
  onChange?: () => void;
  onActivity?: (playerId: string) => void;
  onFinish?: (game: SledGame) => void;
}

export class SledGame {
  readonly runningMode = "sled" as const;
  readonly quizId: string;
  readonly title: string;
  readonly questionCount: number;
  level = 1;
  levelsCleared = 0;
  trailMeters = 0;
  boosts = 0;
  required = BOOSTS_BASE + 1;
  lastBoost: { seq: number; nickname: string; avatar: AvatarChoice } | null = null;
  instructors: Instructor[] = [];

  private storedGapSeconds = GAP_START;
  private gapUpdatedAtMs = 0;
  private boostGapSeconds = BOOST_POWER;
  private boostSeq = 0;
  private readonly session: StreamedSession<SledPlayer, SledPhase, Podium<SledPlayer, SledPlayer, SledAwardKey>>;

  constructor(quiz: Quiz, opts: SledOptions & { shuffleAnswers?: boolean; protect?: boolean } = {}) {
    if (quiz.questions.length === 0) throw new GameError("This quiz has no questions");
    this.quizId = quiz.id;
    this.title = quiz.title;
    this.questionCount = quiz.questions.length;
    this.session = new StreamedSession({
      questions: quiz.questions,
      shuffleAnswers: !!opts.shuffleAnswers,
      protect: opts.protect,
      clock: opts.clock,
      rng: opts.rng,
      countdownMs: COUNTDOWN_MS,
      inPlay: (phase) => phase === "chase",
      canAnswer: (p) => this.phase === "chase" && p.state === "question",
      podium: { build: () => this.buildPodium(), empty: () => emptyPodium(sledShared.awards) },
      onDeparted: (player, reason) => this.departed(player, reason),
      hub: { onChange: opts.onChange, onActivity: opts.onActivity, onFinish: () => opts.onFinish?.(this) },
    });
  }

  static fromLobby(lobby: LobbyFacts<"sled">, opts: SledOptions = {}): SledGame {
    const game = new SledGame(lobby.quiz, { ...opts, shuffleAnswers: lobby.shuffle.answers, protect: lobby.protect });
    game.session.adoptLobby(lobby, (base) => game.newPlayer(base));
    return game;
  }

  get choices(): LobbyChoices {
    return this.session.choices;
  }

  get players(): Map<string, SledPlayer> {
    return this.session.players;
  }

  get distance(): number {
    return this.levelsCleared * LEVEL_METERS + this.trailMeters;
  }

  get speed(): number {
    return speedFor(this.level);
  }

  private newPlayer(base: BasePlayer): Omit<SledPlayer, keyof AnswerTotals> {
    return {
      ...base,
      state: "question",
      towardBoost: 0,
      boostReadyAt: 0,
      boosts: 0,
      trailHits: 0,
      instructorRounds: 0,
      grid: [],
      lockedUntil: 0,
    };
  }

  start(): void {
    this.session.start(() => this.startChase());
  }

  end(): void {
    this.session.end();
  }

  dispose(): void {
    this.session.dispose();
  }

  private symbolSlot(ins: Instructor): string {
    return `symbol:${ins.playerId}`;
  }

  private connectedCount(): number {
    return Math.max(1, [...this.players.values()].filter((p) => p.connected).length);
  }

  get phase(): SledPhase {
    return this.session.phase;
  }

  gap(now = this.session.clock.now()): number {
    if (this.phase !== "chase") return this.storedGapSeconds;
    return Math.max(0, this.storedGapSeconds - (this.speed * (now - this.gapUpdatedAtMs)) / 1000);
  }

  private startChase(gapSeconds = GAP_START): void {
    const players = this.connectedCount();
    this.session.phases.enter("chase");
    this.instructors = [];
    this.boosts = 0;
    this.required = BOOSTS_BASE + players;
    this.boostGapSeconds = BOOST_POWER / players;
    this.storedGapSeconds = gapSeconds;
    this.gapUpdatedAtMs = this.session.clock.now();
    for (const p of this.players.values()) {
      if (p.state === "waiting") p.state = "question";
      this.session.stream.open(p);
    }
    this.scheduleCatch();
    this.session.changed();
  }

  private scheduleCatch(): void {
    const ms = Math.ceil((this.gap() / this.speed) * 1000);
    this.session.phases.after("catch", ms, () => {
      if (this.phase === "chase") this.caught();
    });
  }

  private caught(): void {
    this.session.phases.dispose();
    this.storedGapSeconds = 0;
    this.session.phases.set("caught", CAUGHT_MS, () => this.end());
    this.session.changed();
  }

  answer(playerId: string, seq: number, option: AnswerValue): boolean {
    const answered = this.session.answer(playerId, seq, option);
    if (!answered) return false;
    const { player: p, correct } = answered;
    if (correct && ++p.towardBoost >= CORRECT_PER_BOOST) {
      p.towardBoost = 0;
      p.state = "boost";
      p.boostReadyAt = this.session.stream.feedbackEndsAt(p);
    }
    this.session.activity(p.id);
    return true;
  }

  boost(playerId: string): boolean {
    const p = this.players.get(playerId);
    const now = this.session.clock.now();
    if (!p || this.phase !== "chase" || p.state !== "boost" || now - p.boostReadyAt < BOOST_MIN_HOLD_MS) return false;
    this.storedGapSeconds = Math.min(GAP_MAX, this.gap(now) + this.boostGapSeconds);
    this.gapUpdatedAtMs = now;
    this.boosts++;
    p.boosts++;
    p.state = "question";
    this.lastBoost = { seq: ++this.boostSeq, nickname: p.nickname, avatar: p.avatar };
    if (this.boosts >= this.required) {
      this.escaped();
    } else {
      this.scheduleCatch();
      this.session.activity(p.id);
    }
    return true;
  }

  private escaped(): void {
    this.session.phases.cancel("catch");
    this.storedGapSeconds = this.gap();
    this.levelsCleared++;
    this.session.phases.set("escaped", ESCAPED_MS, () => this.startTrail());
    this.session.changed();
  }

  private startTrail(): void {
    const seekers = shuffle(
      [...this.players.values()].filter((p) => p.connected),
      this.session.rng,
    );
    if (seekers.length === 0) return this.nextLevel();
    const count = seekers.length === 1 ? 1 : Math.min(MAX_INSTRUCTORS, Math.max(1, Math.ceil(seekers.length / PLAYERS_PER_INSTRUCTOR)), seekers.length - 1);
    const leads = seekers.slice(0, count);
    const symbols = shuffle(CHRISTMAS_GLYPHS.map(glyphId), this.session.rng);
    const freshSymbols = () => symbols.splice(0, TRAIL_SYMBOLS);
    const rest = seekers.slice(count);
    this.instructors = leads.map((lead, i) => {
      lead.instructorRounds++;
      const solo = seekers.length === 1;
      return {
        playerId: lead.id,
        symbols: freshSymbols(),
        index: 0,
        group: solo ? [lead.id] : rest.filter((_, k) => k % count === i).map((p) => p.id),
        found: new Set<string>(),
        solo,
        endsAt: 0,
      };
    });
    for (const p of this.players.values()) p.lockedUntil = 0;
    this.session.phases.set("trail", TRAIL_MAX_MS, () => this.nextLevel());
    for (const ins of this.instructors) this.beginSymbol(ins);
    this.session.changed();
  }

  private beginSymbol(ins: Instructor): void {
    ins.found.clear();
    const target = ins.symbols[ins.index]!;
    for (const id of ins.group) {
      const p = this.players.get(id);
      if (p) p.grid = this.makeGrid(target);
    }
    ins.endsAt = this.session.clock.now() + TRAIL_SYMBOL_TIMEOUT_MS;
    this.session.phases.after(this.symbolSlot(ins), TRAIL_SYMBOL_TIMEOUT_MS, () => {
      // why: with nobody to describe or find, skip to the last symbol so this advance ends the trail.
      if (!this.players.get(ins.playerId)?.connected || this.liveSeekers(ins) === 0) ins.index = TRAIL_SYMBOLS - 1;
      this.advance(ins);
    });
  }

  private liveSeekers(ins: Instructor): number {
    return ins.group.filter((id) => this.players.get(id)?.connected).length;
  }

  private enoughFound(ins: Instructor): boolean {
    return ins.found.size > 0 && ins.found.size >= Math.ceil(this.liveSeekers(ins) * TRAIL_ADVANCE_FRACTION);
  }

  /** why: 3 same-family look-alikes make seekers listen for the details. */
  makeGrid(target: string): string[] {
    const t = parseGlyph(target)!;
    const near = shuffle(variantsOf(t).map(glyphId), this.session.rng).slice(0, LOOKALIKES);
    const grid = [target, ...near];
    const fillers = shuffle(CHRISTMAS_GLYPHS.filter((g) => g.family !== t.family).map(glyphId), this.session.rng);
    grid.push(...fillers.slice(0, GRID_SIZE - grid.length));
    return shuffle(grid, this.session.rng);
  }

  private instructorOf(playerId: string): Instructor | null {
    return this.instructors.find((i) => i.group.includes(playerId)) ?? null;
  }

  tap(playerId: string, symbol: string): boolean | null {
    const p = this.players.get(playerId);
    const ins = this.instructorOf(playerId);
    const now = this.session.clock.now();
    if (!p || !ins || this.phase !== "trail" || ins.index >= TRAIL_SYMBOLS) return null;
    if (ins.found.has(playerId) || now < p.lockedUntil || !p.grid.includes(symbol)) return null;
    if (symbol !== ins.symbols[ins.index]) {
      p.lockedUntil = now + TRAIL_WRONG_LOCK_MS;
      this.session.activity(p.id);
      return false;
    }
    ins.found.add(playerId);
    p.trailHits++;
    this.trailMeters += TRAIL_METERS_PER_HIT;
    if (this.enoughFound(ins)) this.advance(ins);
    else this.session.activity(p.id);
    return true;
  }

  private advance(ins: Instructor): void {
    if (this.phase !== "trail" || ins.index >= TRAIL_SYMBOLS) return;
    this.session.phases.cancel(this.symbolSlot(ins));
    ins.index++;
    if (ins.index < TRAIL_SYMBOLS) this.beginSymbol(ins);
    if (this.instructors.every((i) => i.index >= TRAIL_SYMBOLS)) return this.nextLevel();
    this.session.changed();
  }

  private nextLevel(): void {
    for (const i of this.instructors) this.session.phases.cancel(this.symbolSlot(i));
    this.level++;
    this.startChase(GAP_MAX);
  }

  join(rawNickname: unknown, avatar?: AvatarChoice | null): SledPlayer {
    const onTrail = this.phase === "trail";
    const p = this.session.addPlayer(rawNickname, avatar, (base) => ({ ...this.newPlayer(base), state: onTrail ? "waiting" : "question" }));
    this.session.changed();
    return p;
  }

  byToken(token: unknown): SledPlayer | null {
    return this.session.byToken(token);
  }

  setConnected(playerId: string, connected: boolean): void {
    this.session.setConnected(playerId, connected);
  }

  kick(playerId: string): SledPlayer | null {
    return this.session.kick(playerId);
  }

  private departed(p: SledPlayer, reason: DepartureReason): void {
    if (reason === "away") {
      // why: a seeker whose phone dropped no longer holds the group back.
      const ins = this.phase === "trail" ? this.instructorOf(p.id) : null;
      if (ins && ins.index < TRAIL_SYMBOLS && this.enoughFound(ins)) this.advance(ins);
      return;
    }
    for (const ins of this.instructors) {
      ins.group = ins.group.filter((id) => id !== p.id);
      ins.found.delete(p.id);
      if (ins.playerId === p.id || ins.group.length === 0) ins.index = TRAIL_SYMBOLS;
    }
    if (this.phase === "trail" && this.instructors.every((i) => i.index >= TRAIL_SYMBOLS)) this.nextLevel();
  }

  private buildPodium(): Podium<SledPlayer, SledPlayer, SledAwardKey> {
    const players = [...this.players.values()];
    return buildPodium({
      entries: players,
      order: [],
      then: [most((p) => p.boosts), most((p) => p.correct)],
      players,
      entryOf: (p) => p,
      awards: { labels: sledShared.awards, values: SLED_AWARD_VALUES },
    });
  }

  get podium(): Podium<SledPlayer, SledPlayer, SledAwardKey> {
    return this.session.podium;
  }

  hostView(): HostSledState {
    return {
      kind: "sled",
      phase: this.phase,
      quiz: { id: this.quizId, title: this.title, questionCount: this.questionCount },
      level: this.level,
      distanceMeters: this.distance,
      phaseRemainingMs: this.session.phases.remainingMs(),
      gapSeconds: this.gap(),
      speed: this.speed,
      maxGap: GAP_MAX,
      boosts: this.boosts,
      required: this.required,
      lastBoost: this.lastBoost,
      trail:
        this.phase === "trail"
          ? {
              instructors: this.instructors.map((i) => ({
                nickname: this.players.get(i.playerId)?.nickname ?? "?",
                index: Math.min(i.index, TRAIL_SYMBOLS - 1),
                total: TRAIL_SYMBOLS,
                found: i.found.size,
                groupSize: i.group.length,
                done: i.index >= TRAIL_SYMBOLS,
              })),
            }
          : null,
      players: [...this.players.values()].map((p) => ({ id: p.id, nickname: p.nickname, avatar: p.avatar, connected: p.connected, state: p.state })),
      playerCount: this.players.size,
      awards: this.phase === "podium" ? this.podium.awards : null,
      errors: this.session.stream.errorsWhen(this.phase === "podium"),
    };
  }

  private trailView(p: SledPlayer): PlayerSledView["trail"] {
    if (this.phase !== "trail") return null;
    const timer = (i: Instructor) => ({
      symbolRemainingMs: i.index >= TRAIL_SYMBOLS ? 0 : Math.max(0, i.endsAt - this.session.clock.now()),
      symbolDurationMs: TRAIL_SYMBOL_TIMEOUT_MS,
    });
    const lead = this.instructors.find((i) => i.playerId === p.id && !i.solo);
    if (lead) {
      return {
        role: "instructor",
        symbol: lead.symbols[Math.min(lead.index, TRAIL_SYMBOLS - 1)]!,
        index: lead.index,
        total: TRAIL_SYMBOLS,
        found: lead.found.size,
        groupSize: lead.group.length,
        ...timer(lead),
      };
    }
    const ins = this.instructorOf(p.id);
    if (!ins) return { role: "waiting" };
    return {
      role: "seeker",
      grid: p.grid,
      index: ins.index,
      total: TRAIL_SYMBOLS,
      lockRemainingMs: Math.max(0, p.lockedUntil - this.session.clock.now()),
      done: ins.index >= TRAIL_SYMBOLS || ins.found.has(p.id),
      hint: ins.solo ? (ins.symbols[ins.index] ?? null) : null,
      ...timer(ins),
    };
  }

  playerView(playerId: string): PlayerSledView | null {
    const p = this.players.get(playerId);
    if (!p) return null;
    let result: PlayerSledView["result"] = null;
    if (this.phase === "podium") {
      result = { distance: this.distance, level: this.level, awards: this.podium.result(p.id)?.awards ?? [] };
    }
    return {
      kind: "sled",
      phase: this.phase,
      title: this.title,
      level: this.level,
      distance: this.distance,
      phaseRemainingMs: this.session.phases.remainingMs(),
      me: { id: p.id, nickname: p.nickname, avatar: p.avatar, correct: p.correct, boosts: p.boosts, trailHits: p.trailHits },
      state: p.state,
      towardBoost: p.towardBoost,
      ...this.session.stream.fragment(p),
      trail: this.trailView(p),
      result,
    };
  }
}

function sledColumns(game: SledGame): Column<SledPlayer>[] {
  return [
    { header: "Nickname", value: (p) => p.nickname },
    { header: "Correct", value: (p) => p.correct },
    { header: "Wrong", value: (p) => p.wrong },
    { header: "Boosts", value: (p) => p.boosts },
    { header: "Trail taps (correct)", value: (p) => p.trailHits },
    { header: "Instructor rounds", value: (p) => p.instructorRounds },
    { header: "Squad distance (m)", value: () => game.distance },
    { header: "Level reached", value: () => game.level },
  ];
}

export function buildSledResults(game: SledGame): ResultsSheet {
  return sheet(
    sledColumns(game),
    game.podium.rows.map((r) => r.player),
  );
}

export const sledMode: ModeEntry<"sled"> = {
  ...sledShared,
  defaultSettings: {},
  readSettings: () => ({}),
  start(lobby, ctx) {
    const game = SledGame.fromLobby(lobby, handoffOptions(ctx));
    return { game, log: `${this.name} started with ${game.players.size} player(s)` };
  },
  pacing: null,
  teams: () => null,
  results: buildSledResults,
  handle(game, playerId, msg) {
    switch (msg.type) {
      case "sled.answer":
        return game.answer(playerId, Number(msg.seq), answerOf(msg)) ? undefined : "resend";
      case "sled.boost":
        return game.boost(playerId) ? undefined : "resend";
      case "sled.tap":
        return game.tap(playerId, String(msg.symbol)) === null ? "resend" : undefined;
      default:
        return unhandled(msg);
    }
  },
};

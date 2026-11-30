import type { AnswerValue } from "../../shared/answer-match.ts";
import { cleanAvatar } from "../../shared/avatars.ts";
import type { Pacing, QuestionError, QuestionView } from "../../shared/mode-views.ts";
import type { ClassicPhase, HostClassicState, RankedEntry } from "../../shared/modes/classic.ts";
import type { PlayerView, ShuffleOptions } from "../../shared/protocol.ts";
import type { Question, Quiz } from "../../shared/quiz-schema.ts";
import { GameError, preparePlayOrder } from "./common.ts";
import type { LobbyChoices, LobbyFacts } from "./lobby-facts.ts";
import type { PacedAnswer } from "./paced-round.ts";
import { INTRO_MS } from "./paced-round.ts";
import { PacedSession } from "./paced-session.ts";
import type { Podium } from "./podium.ts";
import { buildPodium } from "./podium.ts";
import type { Column, ResultsSheet } from "./results.ts";
import { sheet } from "./results.ts";
import type { BasePlayer } from "./roster.ts";
import { scoreAnswer } from "./scoring.ts";
import { most, rankBy } from "./standings.ts";
import type { HubStart } from "./start-context.ts";

export { AUTO_REVEAL_MS, type Clock, GameError, GRACE_MS, preparePlayOrder } from "./common.ts";

export { INTRO_MS };
export const AUTO_LEADERBOARD_MS = 5000;
const LEADERBOARD_SIZE = 10;

interface Answer extends PacedAnswer {
  points: number;
}

interface Player extends BasePlayer {
  score: number;
  lastQuestionPoints: number;
  streak: number;
  answers: (Answer | undefined)[];
}

export class ClassicGame {
  readonly quiz: Quiz;
  readonly quizId: string;
  readonly title: string;
  questions: Question[];
  readonly runningMode = "classic" as const;

  private readonly source: Question[];
  readonly session: PacedSession<Player, "lobby" | "leaderboard", Podium<Player, Player, never>, ClassicGame>;
  private batch: { ranked?: (Player & { rank: number })[]; rankById?: Map<string, number> } | null = null;

  constructor(lobby: LobbyFacts<"classic">, ctx: HubStart<ClassicGame>) {
    const quiz = lobby.quiz;
    this.quiz = quiz;
    this.quizId = quiz.id;
    this.title = quiz.title;
    this.source = quiz.questions;
    this.questions = preparePlayOrder(quiz.questions, { questions: false, answers: false });
    this.setup = lobby.choices;
    this.session = PacedSession.fromLobby<Player, "lobby" | "leaderboard", Player, never, ClassicGame>(lobby, ctx, this, {
      initial: "lobby",
      questions: () => this.questions,
      afterReveal: ["leaderboard"],
      hideAutoCountdown: true,
      settle: () => this.settleQuestion(),
      advance: () => this.afterReveal(),
      podium: { build: () => this.buildPodium() },
      awards: {},
      newJoiner: newPlayer,
      onNext: () => this.interceptNext(),
      onSetPacing: () => this.onSetPacing(),
    });
  }

  get phase(): ClassicPhase | "lobby" {
    return this.session.paced.phase;
  }

  get qIndex(): number {
    return this.session.paced.qIndex;
  }

  get pacing(): Pacing {
    return this.session.paced.pacing;
  }

  readonly setup: LobbyChoices;

  get choices(): LobbyChoices {
    return { ...this.setup, pacing: this.pacing };
  }

  get openedAt(): number {
    return this.session.paced.openedAt;
  }

  get players(): Map<string, Player> {
    return this.session.players;
  }

  get currentQuestion(): Question | null {
    return this.session.paced.currentQuestion;
  }

  setAvatar(playerId: string, avatar: unknown, accessory: unknown): void {
    const p = this.players.get(playerId);
    if (!p) return;
    if (this.phase !== "lobby") throw new GameError("The game has already started");
    const choice = cleanAvatar(avatar, accessory);
    if (!choice) throw new GameError("Unknown avatar");
    p.avatar = choice;
    this.session.changed();
  }

  answer(playerId: string, qIndex: number, answer: AnswerValue): boolean {
    const limitSec = this.currentQuestion?.timeLimitSec ?? 0;
    return this.session.answer(playerId, qIndex, answer, (a) => ({ ...a, points: scoreAnswer(a.correct, a.msSinceOpen, limitSec) }));
  }

  start(pacing?: Pacing): void {
    if (this.phase === "lobby" && this.questions.length === 0) throw new GameError("This quiz has no questions");
    this.session.start(pacing, () => {
      this.questions = preparePlayOrder(this.source, this.session.shuffle, this.session.rng);
      this.enterIntro(0);
    });
  }

  setShuffle(opts: ShuffleOptions): void {
    this.session.setShuffle(opts);
  }

  next(): void {
    this.session.next();
  }

  skip(): void {
    this.session.skip();
  }

  setPacing(pacing: Pacing): void {
    this.session.setPacing(pacing);
  }

  private onSetPacing(): void {
    if (this.phase !== "leaderboard") return;
    this.session.cancelPhase();
    this.scheduleLeaderboardAuto();
  }

  /** why: true when Classic handled next itself (start from the lobby, leave the leaderboard). */
  private interceptNext(): boolean {
    switch (this.phase) {
      case "lobby":
        this.start();
        return true;
      case "leaderboard":
        this.enterIntro(this.qIndex + 1);
        return true;
      default:
        return false;
    }
  }

  private enterIntro(index: number): void {
    this.session.paced.intro(index);
  }

  private settleQuestion(): void {
    for (const p of this.players.values()) {
      const ans = p.answers[this.qIndex];
      p.score += ans?.points ?? 0;
      p.lastQuestionPoints = ans?.points ?? 0;
      p.streak = ans?.correct ? p.streak + 1 : 0;
    }
  }

  private afterReveal(): void {
    if (this.qIndex >= this.questions.length - 1) return this.session.end();
    this.session.enterPhase("leaderboard");
    this.scheduleLeaderboardAuto();
    this.session.changed();
  }

  private scheduleLeaderboardAuto(): void {
    if (this.pacing === "auto" && this.phase === "leaderboard") {
      // why: auto pacing advances the leaderboard without putting a countdown on that screen.
      this.session.schedule("leaderboard", AUTO_LEADERBOARD_MS, () => this.enterIntro(this.qIndex + 1), { hidden: true });
    }
  }

  ranked(): (Player & { rank: number })[] {
    return rankBy([...this.players.values()], [most((p) => p.score)]);
  }

  private answerAvatars(optionCount: number): HostClassicState["answerAvatars"] {
    const picks = [...this.players.values()]
      .map((p) => ({ p, a: p.answers[this.qIndex] }))
      .filter((x): x is { p: Player; a: Answer } => !!x.a)
      .sort((x, y) => x.a.msSinceOpen - y.a.msSinceOpen);
    return Array.from({ length: optionCount }, (_, i) => picks.filter((x) => x.a.option === i).map((x) => x.p.avatar));
  }

  private buildPodium(): Podium<Player, Player, never> {
    const players = [...this.players.values()];
    return buildPodium({ entries: players, order: [most((p) => p.score)], players, entryOf: (p) => p, awards: { labels: {}, values: {} } });
  }

  get podium(): Podium<Player, Player, never> {
    return this.session.podium;
  }

  leaderboard(limit = LEADERBOARD_SIZE): RankedEntry[] {
    const ranked = this.phase === "podium" ? this.podium.places.map((p) => ({ ...p, rank: p.place })) : this.rankedNow();
    return ranked.slice(0, limit).map((p) => ({
      id: p.id,
      nickname: p.nickname,
      avatar: p.avatar,
      score: p.score,
      rank: p.rank,
      lastQuestionPoints: p.lastQuestionPoints,
      streak: p.streak,
    }));
  }

  errors(): QuestionError[] {
    return this.session.errors();
  }

  private questionView(): QuestionView | null {
    return this.phase === "lobby" || this.phase === "podium" ? null : this.session.paced.view();
  }

  private get revealed(): boolean {
    return this.session.paced.revealed;
  }

  hostView(): HostClassicState {
    const header = this.session.hostHeader();
    if (header.phase === "lobby") throw new GameError("The game has not started");
    const q = this.currentQuestion;
    const answered = [...this.players.values()].map((p) => p.answers[this.qIndex]).filter((a): a is Answer => !!a);
    const hostPlayer = (p: Player) => ({ id: p.id, nickname: p.nickname, avatar: p.avatar, score: p.score, connected: p.connected });
    return {
      kind: "classic",
      ...header,
      // why: restates the phase narrowed past "lobby" above, which the spread alone does not carry.
      phase: header.phase,
      quiz: { id: this.quizId, title: this.title, questionCount: this.questions.length },
      players: [...this.players.values()].map(hostPlayer),
      question: this.questionView(),
      correct: this.revealed && q ? q.correct : null,
      answerCounts: this.revealed && q ? q.options.map((_, i) => answered.filter((a) => a.option === i).length) : null,
      answerAvatars: this.revealed && q ? this.answerAvatars(q.options.length) : null,
      leaderboard: this.leaderboard(),
      errors: this.phase === "podium" ? this.errors() : null,
    };
  }

  viewBatch<T>(build: () => T): T {
    if (this.batch) return build();
    this.batch = {};
    try {
      return build();
    } finally {
      this.batch = null;
    }
  }

  private rankedNow(): (Player & { rank: number })[] {
    return this.batch ? (this.batch.ranked ??= this.ranked()) : this.ranked();
  }

  private rankOf(playerId: string): number {
    if (this.phase === "podium") return this.podium.result(playerId)?.place ?? this.players.size;
    if (!this.batch) return this.ranked().find((r) => r.id === playerId)!.rank;
    this.batch.rankById ??= new Map(this.rankedNow().map((r) => [r.id, r.rank]));
    return this.batch.rankById.get(playerId)!;
  }

  playerView(playerId: string): PlayerView {
    const p = this.players.get(playerId);
    const header = this.session.phoneHeader();
    if (header.phase === "lobby") throw new GameError("The game has not started");
    if (!p) return { kind: "none", game: { title: this.title, phase: header.phase } };
    const q = this.currentQuestion;
    const ans = this.session.paced.shownAnswer(p);
    return {
      kind: "classic",
      ...header,
      // why: restates the phase narrowed past "lobby" above, which the spread alone does not carry.
      phase: header.phase,
      title: this.title,
      me: { id: p.id, nickname: p.nickname, avatar: p.avatar, score: p.score, rank: this.rankOf(p.id), streak: p.streak },
      playerCount: this.players.size,
      question: this.questionView(),
      myChoice: ans && ans.option >= 0 ? ans.option : null,
      myText: ans?.text ?? null,
      result:
        this.revealed && q
          ? { choice: ans && ans.option >= 0 ? ans.option : null, correct: q.correct, wasCorrect: !!ans?.correct, points: ans?.points ?? 0 }
          : null,
      podium: this.phase === "podium" ? this.leaderboard(5) : null,
    };
  }
}

function newPlayer(base: BasePlayer): Player {
  return { ...base, score: 0, lastQuestionPoints: 0, streak: 0, answers: [] };
}

type ClassicPlayer = ReturnType<ClassicGame["ranked"]>[number];

function classicColumns(game: ClassicGame): Column<ClassicPlayer>[] {
  const columns: Column<ClassicPlayer>[] = [
    { header: "Rank", value: (p) => p.rank },
    { header: "Nickname", value: (p) => p.nickname },
    { header: "Score", value: (p) => p.score },
    { header: "Correct answers", value: (p) => p.answers.filter((a) => a?.correct).length },
  ];
  game.questions.forEach((q, i) => {
    const n = i + 1;
    columns.push(
      {
        header: `Q${n} answer (${q.text})`,
        value: (p) => {
          const a = p.answers[i];
          return a ? ((q.type === "text" ? a.text : q.options[a.option]) ?? "") : "";
        },
      },
      {
        header: `Q${n} correct`,
        value: (p) => {
          const a = p.answers[i];
          return a ? (a.correct ? "yes" : "no") : "no answer";
        },
      },
      { header: `Q${n} points`, value: (p) => p.answers[i]?.points ?? 0 },
      {
        header: `Q${n} time (s)`,
        value: (p) => {
          const a = p.answers[i];
          return a ? (a.msSinceOpen / 1000).toFixed(2) : "";
        },
      },
    );
  });
  return columns;
}

export function buildClassicResults(game: ClassicGame): ResultsSheet {
  return sheet(
    classicColumns(game),
    game.podium.rows.map((r) => ({ ...r.player, rank: r.place })),
  );
}

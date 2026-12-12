import type { AvatarChoice } from "../../shared/avatars.ts";
import type { PlacedShip } from "../../shared/battleship-rules.ts";
import { BATTLESHIP_FLEET_NAMES, battleshipBoardSize, countSonarTargets, placeFleets, sonarArea } from "../../shared/battleship-rules.ts";
import type { TeamInfo } from "../../shared/mode-views.ts";
import type {
  BattleshipAwardKey,
  BattleshipBoardView,
  BattleshipPhase,
  BattleshipSettings,
  BattleshipShipView,
  BattleshipShotEvent,
  BattleshipState,
  HostBattleshipState,
  PlayerBattleshipView,
} from "../../shared/modes/battleship.ts";
import { BATTLESHIP_CORRECT_PER_MOVE, BATTLESHIP_ELIMINATED_BANNER_MS, BATTLESHIP_SONAR_DURATION_MS, battleshipShared } from "../../shared/modes/battleship.ts";
import type { Question } from "../../shared/quiz-schema.ts";
import { GameError, teamInfo } from "./common.ts";
import type { LobbyFacts } from "./lobby-facts.ts";
import type { Podium } from "./podium.ts";
import { buildPodium } from "./podium.ts";
import type { Column, ResultsSheet } from "./results.ts";
import { accuracy, sheet } from "./results.ts";
import type { BasePlayer, DepartureReason } from "./roster.ts";
import type { RankKey } from "./standings.ts";
import { fewest, most, rankBy } from "./standings.ts";
import type { GameStart } from "./start-context.ts";
import type { AnswerTotals } from "./stream.ts";
import { StreamedSession } from "./streamed-session.ts";
import type { TeamMember, TeamPlacement } from "./team-roster.ts";
import { TeamRoster, teamColumns } from "./team-roster.ts";

export { FEEDBACK_MS } from "./stream.ts";

interface BattleshipTeam {
  index: number;
  name: string;
  color: string;
  out: boolean;
  outOrder: number;
}

export interface BattleshipPlayer extends TeamMember, AnswerTotals {
  state: BattleshipState;
  towardMove: number;
  shots: number;
  hits: number;
  misses: number;
  shipsSunk: number;
  sonarScans: number;
}

interface ActiveSonarPing {
  id: number;
  center: number;
  cells: number[];
  team: number;
  count: number;
  nickname: string;
  avatar: AvatarChoice;
}

type BattleshipTeamTotals = BattleshipTeam & {
  intactSquares: number;
  shipsRemaining: number;
  hitsLanded: number;
  correct: number;
};

type BattleshipPodium = Podium<BattleshipTeamTotals, BattleshipPlayer, BattleshipAwardKey>;

const BATTLESHIP_ORDER: RankKey<BattleshipTeamTotals>[] = [
  fewest((t) => Number(t.out)),
  most((t) => t.outOrder),
  most((t) => t.intactSquares),
  most((t) => t.hitsLanded),
  most((t) => t.correct),
];
const BATTLESHIP_THEN: RankKey<BattleshipTeamTotals>[] = [fewest((t) => t.index)];

const BATTLESHIP_AWARD_VALUES: Record<BattleshipAwardKey, (p: BattleshipPlayer) => number> = {
  mostCorrect: (p) => p.correct,
  sharpshooter: (p) => p.hits,
  shipSinker: (p) => p.shipsSunk,
};

function fleetTeamInfo(index: number): TeamInfo {
  const base = teamInfo(index);
  return { index, name: BATTLESHIP_FLEET_NAMES[index] ?? base.name, color: base.color };
}

export class BattleshipGame {
  readonly runningMode = "battleship" as const;
  readonly quizId: string;
  readonly title: string;
  readonly questions: Question[];
  readonly teams: BattleshipTeam[];
  readonly settings: Readonly<BattleshipSettings>;
  readonly size: number;
  readonly ships: PlacedShip[];
  readonly misses = new Set<number>();
  readonly hits = new Map<number, number>();
  lastShot: BattleshipShotEvent | null = null;
  private sonarPings: ActiveSonarPing[] = [];
  private shotSeq = 0;
  private sonarSeq = 0;
  private outCount = 0;

  readonly session: StreamedSession<BattleshipPlayer, BattleshipPhase, BattleshipPodium>;
  private readonly teamRoster: TeamRoster<BattleshipPlayer>;
  private readonly shipByCell = new Map<number, PlacedShip>();

  constructor(lobby: LobbyFacts<"battleship">, ctx: GameStart<BattleshipGame>) {
    const { quiz, settings } = lobby;
    if (quiz.questions.length === 0) throw new GameError("This quiz has no questions");
    this.quizId = quiz.id;
    this.title = quiz.title;
    this.questions = quiz.questions;
    this.settings = settings;
    this.size = battleshipBoardSize(settings.teams);
    this.teams = Array.from({ length: settings.teams }, (_, i) => ({
      ...fleetTeamInfo(i),
      out: false,
      outOrder: 0,
    }));
    this.teamRoster = new TeamRoster(
      settings.teams,
      lobby.teams,
      () => this.session.players.values(),
      (team) => this.teams[team]!.out,
    );
    this.session = StreamedSession.fromLobby(lobby, ctx, this, {
      minutes: null,
      inPlay: (phase) => phase === "playing",
      canAnswer: (p) => this.session.phase === "playing" && p.state === "question",
      lobbyPlayer: (base) => this.newPlayer(base, this.teamRoster.lobbyPlayer(base)),
      newJoiner: (base) => this.newPlayer(base, this.teamRoster.newJoiner()),
      onAnswer: (p, correct) => this.scoreAnswer(p, correct),
      awards: battleshipShared.awards,
      podium: { build: () => this.buildPodium() },
      onDeparted: (player, reason) => this.departed(player, reason),
    });
    this.ships = placeFleets(settings.teams, this.session.rng);
    for (const ship of this.ships) {
      for (const cell of ship.cells) this.shipByCell.set(cell, ship);
    }
  }

  private newPlayer(base: BasePlayer, placement: TeamPlacement): Omit<BattleshipPlayer, keyof AnswerTotals> {
    return {
      ...base,
      ...placement,
      state: "question",
      towardMove: 0,
      shots: 0,
      hits: 0,
      misses: 0,
      shipsSunk: 0,
      sonarScans: 0,
    };
  }

  start(): void {
    this.session.start({ phase: "playing", timed: false });
  }

  private elimSlot(p: BattleshipPlayer): string {
    return `elim:${p.id}`;
  }

  private sonarSlot(id: number): string {
    return `sonar:${id}`;
  }

  private departed(p: BattleshipPlayer, reason: DepartureReason): void {
    if (reason === "kicked") this.session.cancelSlot(this.elimSlot(p));
  }

  private scoreAnswer(p: BattleshipPlayer, correct: boolean): "activity" {
    if (correct && !this.teams[p.team]!.out) {
      if (++p.towardMove >= BATTLESHIP_CORRECT_PER_MOVE) {
        p.towardMove = 0;
        p.state = "action";
      }
    }
    return "activity";
  }

  private isShipSunk(ship: PlacedShip): boolean {
    return ship.cells.every((c) => this.hits.has(c));
  }

  private toShipView(ship: PlacedShip): BattleshipShipView {
    return {
      id: ship.id,
      team: ship.team,
      kind: ship.kind,
      length: ship.length,
      cells: [...ship.cells],
      orientation: ship.orientation,
      sunk: this.isShipSunk(ship),
    };
  }

  private eliminateTeam(teamIndex: number): void {
    const team = this.teams[teamIndex]!;
    if (team.out) return;
    team.out = true;
    team.outOrder = ++this.outCount;
    for (const p of this.session.players.values()) {
      if (p.team !== teamIndex) continue;
      p.state = "question";
      p.towardMove = 0;
      this.session.setSlot(this.elimSlot(p), BATTLESHIP_ELIMINATED_BANNER_MS, () => this.session.changed());
    }
  }

  torpedo(playerId: string, cell: number): boolean {
    if (this.session.phase !== "playing") return false;
    const p = this.session.players.get(playerId);
    if (!p || p.state !== "action" || this.teams[p.team]!.out) return false;
    if (!Number.isInteger(cell) || cell < 0 || cell >= this.size * this.size) return false;
    if (this.misses.has(cell) || this.hits.has(cell)) return false;

    const targetShip = this.shipByCell.get(cell);
    if (targetShip && targetShip.team === p.team) return false;

    p.shots++;
    p.state = "question";

    if (!targetShip) {
      this.misses.add(cell);
      p.misses++;
      this.lastShot = {
        seq: ++this.shotSeq,
        kind: "miss",
        cell,
        shooterTeam: p.team,
        targetTeam: null,
        shipKind: null,
        nickname: p.nickname,
        avatar: p.avatar,
      };
      this.session.changed();
      return true;
    }

    this.hits.set(cell, targetShip.team);
    p.hits++;
    const sunk = this.isShipSunk(targetShip);
    if (sunk) p.shipsSunk++;
    this.lastShot = {
      seq: ++this.shotSeq,
      kind: sunk ? "sunk" : "hit",
      cell,
      shooterTeam: p.team,
      targetTeam: targetShip.team,
      shipKind: sunk ? targetShip.kind : null,
      nickname: p.nickname,
      avatar: p.avatar,
    };

    if (sunk) {
      const targetShips = this.ships.filter((s) => s.team === targetShip.team);
      if (targetShips.every((s) => this.isShipSunk(s))) {
        this.eliminateTeam(targetShip.team);
        const activeTeams = this.teams.filter((t) => !t.out);
        if (activeTeams.length <= 1) {
          this.session.end();
          return true;
        }
      }
    }

    this.session.changed();
    return true;
  }

  sonar(playerId: string, cell: number): boolean {
    if (this.session.phase !== "playing") return false;
    const p = this.session.players.get(playerId);
    if (!p || p.state !== "action" || this.teams[p.team]!.out) return false;
    if (!Number.isInteger(cell) || cell < 0 || cell >= this.size * this.size) return false;

    const cells = sonarArea(this.size, cell);
    const count = countSonarTargets(this.ships, new Set(this.hits.keys()), p.team, cells);
    p.sonarScans++;
    p.state = "question";

    const id = ++this.sonarSeq;
    const ping: ActiveSonarPing = {
      id,
      center: cell,
      cells,
      team: p.team,
      count,
      nickname: p.nickname,
      avatar: p.avatar,
    };
    this.sonarPings.push(ping);
    this.session.setSlot(this.sonarSlot(id), BATTLESHIP_SONAR_DURATION_MS, () => {
      this.sonarPings = this.sonarPings.filter((s) => s.id !== id);
      this.session.changed();
    });

    this.session.changed();
    return true;
  }

  private teamTotals(): BattleshipTeamTotals[] {
    const hitsByTeam = Array.from({ length: this.teams.length }, () => 0);
    const correctByTeam = Array.from({ length: this.teams.length }, () => 0);
    for (const p of this.session.players.values()) {
      hitsByTeam[p.team] = (hitsByTeam[p.team] ?? 0) + p.hits;
      correctByTeam[p.team] = (correctByTeam[p.team] ?? 0) + p.correct;
    }
    return this.teams.map((t) => {
      const teamShips = this.ships.filter((s) => s.team === t.index);
      let intactSquares = 0;
      let shipsRemaining = 0;
      for (const ship of teamShips) {
        const remaining = ship.cells.filter((c) => !this.hits.has(c)).length;
        intactSquares += remaining;
        if (remaining > 0) shipsRemaining++;
      }
      return {
        ...t,
        intactSquares,
        shipsRemaining,
        hitsLanded: hitsByTeam[t.index]!,
        correct: correctByTeam[t.index]!,
      };
    });
  }

  private buildPodium(): BattleshipPodium {
    const entries = this.teamTotals();
    return buildPodium({
      entries,
      order: BATTLESHIP_ORDER,
      then: BATTLESHIP_THEN,
      players: [...this.session.players.values()],
      entryOf: (p) => entries[p.firstTeam]!,
      awards: { labels: battleshipShared.awards, values: BATTLESHIP_AWARD_VALUES },
    });
  }

  podiumTeam(p: BattleshipPlayer): (BattleshipTeamTotals & { place: number }) | undefined {
    return this.teamRoster.podiumTeam(this.session.podium.places, p);
  }

  private boardView(revealAll: boolean): BattleshipBoardView {
    const sunkShips = this.ships.filter((s) => this.isShipSunk(s)).map((s) => this.toShipView(s));
    const revealedShips = revealAll ? this.ships.map((s) => this.toShipView(s)) : null;
    return {
      size: this.size,
      misses: [...this.misses],
      hits: [...this.hits.entries()].map(([cell, team]) => ({ cell, team })),
      sunkShips,
      sonarPings: this.sonarPings.map((s) => ({
        ...s,
        remainingMs: this.session.slotRemainingMs(this.sonarSlot(s.id)) ?? 0,
        durationMs: BATTLESHIP_SONAR_DURATION_MS,
      })),
      revealedShips,
    };
  }

  hostView(): HostBattleshipState {
    const { phaseRemainingMs, ...frame } = this.session.viewFrame();
    const isPodium = frame.phase === "podium";
    const ranked = isPodium ? this.session.podium.places.map((t) => ({ ...t, rank: t.place })) : rankBy(this.teamTotals(), BATTLESHIP_ORDER, BATTLESHIP_THEN);
    const rankByTeam = new Map(ranked.map((t) => [t.index, t]));

    return {
      kind: "battleship",
      ...frame,
      remainingMs: phaseRemainingMs,
      quiz: { id: this.quizId, title: this.title, questionCount: this.questions.length },
      board: this.boardView(isPodium),
      teams: this.teams.map((t) => {
        const stats = rankByTeam.get(t.index)!;
        const teamShips = this.ships.filter((s) => s.team === t.index);
        return {
          index: t.index,
          name: t.name,
          color: t.color,
          intactSquares: stats.intactSquares,
          shipsRemaining: stats.shipsRemaining,
          totalShips: teamShips.length,
          hitsLanded: stats.hitsLanded,
          correct: stats.correct,
          rank: stats.rank,
          out: t.out,
          ships: teamShips.map((s) => ({ kind: s.kind, length: s.length, sunk: this.isShipSunk(s) })),
          members: [...this.session.players.values()]
            .filter((p) => p.team === t.index)
            .map((p) => ({ id: p.id, nickname: p.nickname, avatar: p.avatar, connected: p.connected, acting: p.state === "action" })),
        };
      }),
      lastShot: this.lastShot,
      playerCount: this.session.players.size,
      awards: isPodium ? this.session.podium.awards : null,
    };
  }

  playerView(playerId: string): PlayerBattleshipView | null {
    const p = this.session.players.get(playerId);
    if (!p) return null;
    const playing = this.session.phase === "playing";
    const state: BattleshipState = playing ? p.state : "question";
    const question = this.session.playerQuestion(p);
    let result: PlayerBattleshipView["result"] = null;
    if (this.session.phase === "podium") {
      const mine = this.session.podium.result(p.id);
      const team = this.podiumTeam(p);
      if (mine && team) {
        result = {
          teamRank: mine.place,
          teamCount: this.teams.length,
          intactSquares: team.intactSquares,
          won: mine.place === 1,
          awards: mine.awards,
        };
      }
    }
    const { phase, phaseRemainingMs } = this.session.viewFrame();
    const showBoard = state === "action";
    return {
      kind: "battleship",
      phase,
      title: this.title,
      remainingMs: phaseRemainingMs,
      me: {
        id: p.id,
        nickname: p.nickname,
        avatar: p.avatar,
        correct: p.correct,
        hits: p.hits,
        misses: p.misses,
        shipsSunk: p.shipsSunk,
        sonarScans: p.sonarScans,
      },
      team: fleetTeamInfo(p.team),
      teams: this.teams.map((t) => ({ index: t.index, name: t.name, color: t.color })),
      eliminated: this.teams[p.team]!.out,
      eliminatedBannerRemainingMs: this.session.slotRemainingMs(this.elimSlot(p)) ?? 0,
      state,
      towardMove: p.towardMove,
      ...question.fragment,
      board: showBoard ? this.boardView(false) : null,
      ownShips: showBoard ? this.ships.filter((s) => s.team === p.team).map((s) => this.toShipView(s)) : null,
      actionWait: showBoard ? question.wait : null,
      result,
    };
  }
}

type BattleshipResultRow = { team: BattleshipTeamTotals & { place: number }; p: BattleshipPlayer };

function battleshipColumns(): Column<BattleshipResultRow>[] {
  return [
    ...teamColumns<BattleshipResultRow>((r) => r.team),
    { header: "Nickname", value: (r) => r.p.nickname },
    { header: "Correct", value: (r) => r.p.correct },
    { header: "Wrong", value: (r) => r.p.wrong },
    { header: "Accuracy %", value: (r) => accuracy(r.p) },
    { header: "Shots fired", value: (r) => r.p.shots },
    { header: "Hits", value: (r) => r.p.hits },
    { header: "Misses", value: (r) => r.p.misses },
    { header: "Ships sunk", value: (r) => r.p.shipsSunk },
    { header: "Sonar scans", value: (r) => r.p.sonarScans },
  ];
}

export function buildBattleshipResults(game: BattleshipGame): ResultsSheet {
  return sheet(
    battleshipColumns(),
    game.session.podium.rows.flatMap((r) => {
      const team = game.podiumTeam(r.player);
      return team ? [{ team, p: r.player }] : [];
    }),
  );
}

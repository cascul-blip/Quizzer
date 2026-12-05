import type { AvatarChoice } from "../../shared/avatars.ts";
import { cleanAvatar, randomAvatar } from "../../shared/avatars.ts";
import type { GameMode } from "../../shared/mode-entries.ts";
import type { Pacing } from "../../shared/mode-views.ts";
import type { HostLobbyView, LobbyQuizAvailability, ModeSettingsMap, PlayerView, ShuffleOptions } from "../../shared/protocol.ts";
import type { Quiz } from "../../shared/quiz-schema.ts";
import { isSeasonTheme } from "../../shared/themed-modes.ts";
import { assignTeams, GameError, teamInfo } from "./common.ts";
import type { InitialSettings, LobbyChoices, LobbyFacts } from "./lobby-facts.ts";
import type { ModeEntry, RawSettings } from "./mode-entry.ts";
import { MODES } from "./modes.ts";
import type { BasePlayer } from "./roster.ts";
import { Roster } from "./roster.ts";

interface LobbyOptions extends Partial<LobbyChoices> {
  rng?: () => number;
  onChange?: () => void;
}

type LobbyQuizSelection = { kind: "playable"; quiz: Quiz; skippedAudioCount: number } | Extract<LobbyQuizAvailability, { kind: "blocked" }>;

export class Lobby {
  readonly phase = "lobby";
  readonly quizId: string;
  readonly title: string;
  private readonly roster = new Roster<BasePlayer>();
  private readonly rng: () => number;
  private readonly onChange: () => void;
  private readonly teams = new Map<string, number>();
  private hasManualTeams = false;
  private mode: GameMode;
  private readonly modeSettings: ModeSettingsMap;
  pacing: Pacing;
  shuffle: ShuffleOptions;
  protect: boolean;

  constructor(
    private readonly quiz: Quiz,
    opts: LobbyOptions = {},
  ) {
    this.quizId = quiz.id;
    this.title = quiz.title;
    this.rng = opts.rng ?? Math.random;
    this.onChange = opts.onChange ?? (() => {});
    this.mode = opts.mode ?? "classic";
    this.modeSettings = initialSettings(opts.settings);
    this.pacing = opts.pacing ?? "manual";
    this.protect = opts.protect ?? true;
    this.shuffle = { questions: quiz.settings.shuffleQuestions, answers: quiz.settings.shuffleAnswers };
  }

  get players(): ReadonlyMap<string, BasePlayer> {
    return this.roster.players;
  }

  get settings(): { readonly [M in GameMode]: Readonly<ModeSettingsMap[M]> } {
    return this.modeSettings;
  }

  join(nickname: unknown, avatar?: AvatarChoice | null): BasePlayer {
    const player = this.roster.add(nickname, avatar ?? randomAvatar(this.rng), (base) => base);
    this.reconcileTeams();
    this.onChange();
    return player;
  }

  byToken(token: unknown): BasePlayer | null {
    return this.roster.byToken(token);
  }

  setConnected(playerId: string, connected: boolean): void {
    if (this.roster.setConnected(playerId, connected)) this.onChange();
  }

  kick(playerId: string): BasePlayer | null {
    const player = this.roster.remove(playerId);
    if (player) {
      this.teams.delete(playerId);
      this.reconcileTeams();
      this.onChange();
    }
    return player;
  }

  setAvatar(playerId: string, avatar: unknown, accessory: unknown): void {
    const p = this.players.get(playerId);
    if (!p) return;
    const choice = cleanAvatar(avatar, accessory);
    if (!choice) throw new GameError("Unknown avatar");
    p.avatar = choice;
    this.onChange();
  }

  setShuffle(opts: ShuffleOptions): void {
    this.shuffle = { questions: !!opts.questions, answers: !!opts.answers };
    this.onChange();
  }

  setProtect(on: boolean): void {
    this.protect = !!on;
    this.onChange();
  }

  setMode(mode: GameMode): void {
    if (!Object.hasOwn(MODES, mode)) throw new GameError("Unknown game mode");
    this.mode = mode;
    this.reconcileTeams();
    this.onChange();
  }

  setModeSettings(mode: GameMode, raw: unknown): void {
    if (!Object.hasOwn(MODES, mode)) throw new GameError("Unknown game mode");
    this.applySettings(mode, raw && typeof raw === "object" ? (raw as RawSettings) : {});
  }

  private applySettings<M extends GameMode>(mode: M, raw: RawSettings): void {
    const entry: ModeEntry<M> = MODES[mode];
    this.modeSettings[mode] = entry.readSettings(raw, this.modeSettings[mode]);
    if (mode === this.mode) this.reconcileTeams();
    this.onChange();
  }

  teamCount(): number | null {
    return this.teamsIn(this.mode);
  }

  /** why: preserve valid assignments once the host has arranged teams by hand. */
  private reconcileTeams(): void {
    const count = this.teamCount();
    // why: solo modes hide the arrangement without changing it.
    if (count === null) return;
    const ids = [...this.players.keys()];
    if (!this.hasManualTeams) {
      const indices = assignTeams(ids.length, count);
      ids.forEach((id, i) => this.teams.set(id, indices[i]!));
      return;
    }
    const sizes = Array<number>(count).fill(0);
    const unassigned: string[] = [];
    for (const id of ids) {
      const team = this.teams.get(id);
      if (team === undefined || team >= count) unassigned.push(id);
      else sizes[team]!++;
    }
    for (const id of unassigned) {
      const team = sizes.indexOf(Math.min(...sizes));
      sizes[team]!++;
      this.teams.set(id, team);
    }
  }

  setTeam(playerId: string, team: number): void {
    const count = this.teamCount();
    if (count === null) throw new GameError("This game mode has no teams");
    if (!Number.isInteger(team) || team < 0 || team >= count) throw new GameError("Unknown team");
    if (!this.players.has(playerId)) throw new GameError("Unknown player");
    this.hasManualTeams = true;
    this.teams.set(playerId, team);
    this.onChange();
  }

  private teamsIn<M extends GameMode>(mode: M): number | null {
    const entry: ModeEntry<M> = MODES[mode];
    return entry.teams(this.modeSettings[mode]);
  }

  setPacing(pacing: Pacing): void {
    this.pacing = pacing;
    this.onChange();
  }

  dispose(): void {}

  get choices(): LobbyChoices {
    return { mode: this.mode, settings: { ...this.settings }, protect: this.protect, pacing: this.pacing };
  }

  private quizForMode(mode: GameMode): LobbyQuizSelection {
    const questions = MODES[mode].flags.paced ? this.quiz.questions : this.quiz.questions.filter((question) => question.type !== "audio");
    const skippedAudioCount = this.quiz.questions.length - questions.length;
    if (skippedAudioCount > 0 && questions.length === 0) {
      return { kind: "blocked", questionCount: 0, reason: "This quiz has only Audio questions. Choose a Paced game mode to start." };
    }
    return { kind: "playable", quiz: skippedAudioCount > 0 ? { ...this.quiz, questions } : this.quiz, skippedAudioCount };
  }

  handoffFacts<M extends GameMode>(mode: M): LobbyFacts<M> {
    const selection = this.quizForMode(mode);
    if (selection.kind === "blocked") throw new GameError(selection.reason);
    return {
      quiz: selection.quiz,
      settings: this.modeSettings[mode],
      shuffle: { ...this.shuffle },
      protect: MODES[mode].flags.protect && this.protect,
      choices: this.choices,
      players: [...this.players.values()],
      teams: this.teamCount() === null ? new Map([...this.players.keys()].map((id) => [id, 0])) : new Map(this.teams),
    };
  }

  hostView(): HostLobbyView {
    const players = [...this.players.values()].map(({ id, nickname, avatar, connected }) => ({ id, nickname, avatar, score: 0, connected }));
    const count = this.teamCount();
    const selection = this.quizForMode(this.mode);
    return {
      kind: "lobby",
      phase: this.phase,
      mode: this.mode,
      settings: this.settings,
      teams:
        count === null
          ? null
          : Array.from({ length: count }, (_, i) => ({
              ...teamInfo(i),
              members: players.filter((player) => this.teams.get(player.id) === i),
            })),
      quiz: {
        id: this.quizId,
        title: this.title,
        ...(selection.kind === "blocked"
          ? selection
          : { kind: selection.kind, questionCount: selection.quiz.questions.length, skippedAudioCount: selection.skippedAudioCount }),
      },
      pacing: this.pacing,
      shuffle: this.shuffle,
      protect: this.protect,
      players,
    };
  }

  playerView(playerId: string): PlayerView {
    const player = this.players.get(playerId);
    if (!player) return { kind: "none", game: { title: this.title, phase: this.phase } };
    const { id, nickname, avatar } = player;
    return {
      kind: "lobby",
      phase: this.phase,
      title: this.title,
      me: { id, nickname, avatar },
      playerCount: this.players.size,
      mode: this.mode,
      team: this.teamCount() === null ? null : teamInfo(this.teams.get(id) ?? 0),
    };
  }
}

function initialSettings(given: InitialSettings = {}): ModeSettingsMap {
  const read = <M extends GameMode>(mode: M): ModeSettingsMap[M] => {
    const defaults = MODES[mode].defaultSettings;
    return knownTheme(Object.assign({ ...defaults }, given[mode]), defaults);
  };
  return {
    classic: read("classic"),
    tower: read("tower"),
    sled: read("sled"),
    fight: read("fight"),
    robot: read("robot"),
    land: read("land"),
    racer: read("racer"),
    cup: read("cup"),
    siege: read("siege"),
    duel: read("duel"),
    gift: read("gift"),
    memory: read("memory"),
  };
}

function knownTheme<S extends object>(settings: S, defaults: S): S {
  if (!("theme" in settings) || isSeasonTheme(settings.theme) || !("theme" in defaults)) return settings;
  return { ...settings, theme: defaults.theme };
}

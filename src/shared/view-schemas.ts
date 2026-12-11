import * as z from "zod/mini";
import { ACCESSORIES, AVATARS } from "./avatars.ts";
import { GIFT_DUDS, GIFT_GOODS, GIFT_POWERS } from "./gift-rules.ts";
import { keysOf } from "./keys-of.ts";
import { SHARED_MODES } from "./mode-entries.ts";
import type { HostView as HostSnapshot, PlayerView as PhoneSnapshot } from "./protocol.ts";
import type { AudioRef as AudioReference } from "./quiz-constants.ts";
import { isAudioRef } from "./quiz-constants.ts";
import { RACER_CONFIDENCE_LEVELS } from "./racer-rules.ts";
import { SIEGE_DEFENDER_TYPES, SIEGE_WAVE_CHOICES } from "./siege-rules.ts";
import { SEASON_THEMES } from "./themed-modes.ts";

const AudioRef = z.custom<AudioReference>(isAudioRef);
const GameMode = z.enum(keysOf(SHARED_MODES));
const SeasonTheme = z.enum(SEASON_THEMES);
const RacerConfidence = z.enum(RACER_CONFIDENCE_LEVELS);
const text = z.string();
const number = z.number();
const flag = z.boolean();
const texts = z.array(text);
const numbers = z.array(number);
const nullableNumber = z.nullable(number);
const nullableText = z.nullable(text);

const AvatarChoice = z.object({ avatar: z.enum(AVATARS.map(({ id }) => id)), accessory: z.enum(ACCESSORIES.map(({ id }) => id)) });

const PlayerIdentity = z.object({ id: text, nickname: text, avatar: AvatarChoice });
const QuizHeader = z.object({ id: text, title: text, questionCount: number });

const TeamInfo = z.object({ index: number, name: text, color: text });

const PlayerLobbyView = z.object({
  kind: z.literal("lobby"),
  phase: z.literal("lobby"),
  title: text,
  mode: GameMode,
  me: PlayerIdentity,
  playerCount: number,
  team: z.nullable(TeamInfo),
});

const ClassicPhase = z.enum(["intro", "open", "reveal", "leaderboard", "podium"]);

const PinSpot = z.object({ x: number, y: number });

const prompt = {
  text,
  image: z.optional(text),
  index: number,
  total: number,
  timeLimitSec: number,
  options: texts,
  spots: z.optional(z.array(PinSpot)),
  remainingMs: number,
};
const PacedQuestion = z.discriminatedUnion("type", [
  z.object({ ...prompt, type: z.literal("audio"), audio: AudioRef }),
  z.object({ ...prompt, type: z.enum(["text", "multiple_choice", "true_false", "pin"]), audio: z.optional(z.undefined()) }),
]);

const PlayerResult = z.object({ choice: nullableNumber, correct: numbers, wasCorrect: flag, points: number });

const RankedEntry = z.object({ ...PlayerIdentity.shape, score: number, rank: number, lastQuestionPoints: number, streak: number });

const ClassicView = z.object({
  kind: z.literal("classic"),
  phase: ClassicPhase,
  title: text,
  me: z.object({ ...PlayerIdentity.shape, score: number, rank: number, streak: number }),
  playerCount: number,
  question: z.nullable(PacedQuestion),
  myChoice: nullableNumber,
  myText: nullableText,
  result: z.nullable(PlayerResult),
  podium: z.nullable(z.array(RankedEntry)),
});

const TowerPhase = z.enum(["podium", "countdown", "playing"]);

const StreamQuestionView = z.object({
  type: z.enum(["text", "audio", "multiple_choice", "true_false", "pin"]),
  text: text,
  image: z.optional(text),
  seq: number,
  options: texts,
  spots: z.optional(z.array(PinSpot)),
});

const StreamFeedbackView = z.object({ seq: number, correct: flag, remainingMs: number, answers: texts, penaltyDurationMs: number });

const MonsterEgg = z.object({ seq: number, col: number, row: number });

const AfterAnswerWaitView = z.object({ activityKey: number, remainingMs: number });

const PlayerTowerView = z.object({
  kind: z.literal("tower"),
  theme: z.optional(SeasonTheme),
  phase: TowerPhase,
  title: text,
  remainingMs: number,
  me: z.object({ ...PlayerIdentity.shape, correct: number, placed: number }),
  team: TeamInfo,
  state: z.enum(["build", "question"]),
  blocksHeld: number,
  question: z.nullable(StreamQuestionView),
  feedback: z.nullable(StreamFeedbackView),
  egg: z.nullable(MonsterEgg),
  monsterEvent: z.nullable(z.object({ seq: number, kind: z.enum(["egg", "hatched", "smashed"]), byTeam: nullableText, target: nullableText })),
  build: z.nullable(z.object({ columns: numbers, floors: number, sweepDurationMs: number, wait: AfterAnswerWaitView })),
  result: z.nullable(z.object({ teamRank: number, teamCount: number, floors: number, placed: number, awards: texts })),
});

const SledPhase = z.enum(["podium", "countdown", "chase", "escaped", "trail", "caught"]);

const PlayerSledView = z.object({
  kind: z.literal("sled"),
  phase: SledPhase,
  title: text,
  level: number,
  distance: number,
  phaseRemainingMs: number,
  me: z.object({ ...PlayerIdentity.shape, correct: number, boosts: number, trailHits: number }),
  state: z.enum(["question", "boost", "waiting"]),
  towardBoost: number,
  question: z.nullable(StreamQuestionView),
  feedback: z.nullable(StreamFeedbackView),
  trail: z.nullable(
    z.union([
      z.object({
        role: z.literal("instructor"),
        symbol: text,
        index: number,
        total: number,
        found: number,
        groupSize: number,
        symbolRemainingMs: number,
        symbolDurationMs: number,
      }),
      z.object({
        role: z.literal("seeker"),
        grid: texts,
        index: number,
        total: number,
        lockRemainingMs: number,
        done: flag,
        hint: nullableText,
        symbolRemainingMs: number,
        symbolDurationMs: number,
      }),
      z.object({ role: z.literal("waiting") }),
    ]),
  ),
  result: z.nullable(z.object({ distance: number, level: number, awards: texts })),
});

const FightPhase = z.enum(["podium", "countdown", "playing", "collapse"]);

const FightState = z.enum(["question", "decide", "aim", "watch", "repair"]);

const ShotImpact = z.union([
  z.object({ kind: z.literal("tower"), team: number, x: number, y: number }),
  z.object({ kind: z.literal("ground"), x: number, y: number }),
  z.object({ kind: z.literal("offscreen"), x: number, y: number }),
]);

const FightShot = z.object({
  id: number,
  playerId: text,
  nickname: text,
  avatar: AvatarChoice,
  team: number,
  vx: number,
  vy: number,
  durationMs: number,
  elapsedMs: number,
  impact: ShotImpact,
});

const FightOutcome = z.object({ winner: nullableNumber, reason: z.enum(["correct", "destroyed", "damage", "draw"]) });

const PlayerFightView = z.object({
  kind: z.literal("fight"),
  hill: z.optional(z.enum(["low", "medium", "high"])),
  theme: z.optional(SeasonTheme),
  phase: FightPhase,
  title: text,
  phaseRemainingMs: number,
  me: z.object({ ...PlayerIdentity.shape, correct: number, hits: number, rebuilds: number }),
  team: TeamInfo,
  teams: z.array(TeamInfo),
  state: FightState,
  towardDecision: number,
  decisionRemainingMs: number,
  repairRemainingMs: number,
  lastRepair: z.nullable(z.object({ seq: number, repaired: flag })),
  question: z.nullable(StreamQuestionView),
  feedback: z.nullable(StreamFeedbackView),
  damage: numbers,
  terrain: numbers,
  shot: z.nullable(FightShot),
  result: z.nullable(z.object({ outcome: FightOutcome, awards: texts })),
});

const RobotPhase = z.enum(["podium", "countdown", "quiz", "move", "attack"]);

const PlayerRobotView = z.object({
  kind: z.literal("robot"),
  phase: RobotPhase,
  title: text,
  round: number,
  phaseRemainingMs: number,
  me: z.object({ ...PlayerIdentity.shape, lives: number, out: flag, points: number, correct: number, x: number, y: number }),
  question: z.nullable(StreamQuestionView),
  feedback: z.nullable(StreamFeedbackView),
  board: z.nullable(z.object({ marked: numbers, inset: number, collapsing: numbers, others: z.array(z.object({ x: number, y: number })) })),
  lastAttack: z.nullable(z.object({ seq: number, hit: flag, eliminated: flag })),
  result: z.nullable(z.object({ rank: number, playerCount: number, won: flag, outRound: nullableNumber, awards: texts })),
});

const LandPhase = z.enum(["podium", "countdown", "playing", "conquered"]);

const LandState = z.enum(["question", "claim", "empty"]);

const LandStart = z.object({ team: number, tile: number, out: flag });

const LandBoard = z.object({ size: number, owners: numbers, starts: z.array(LandStart) });

const PlayerLandView = z.object({
  theme: z.optional(SeasonTheme),
  kind: z.literal("land"),
  phase: LandPhase,
  title: text,
  remainingMs: number,
  me: z.object({ ...PlayerIdentity.shape, correct: number, placed: number, stolen: number }),
  team: TeamInfo,
  teamTiles: number,
  state: LandState,
  claims: number,
  answered: number,
  emptyRemainingMs: number,
  question: z.nullable(StreamQuestionView),
  feedback: z.nullable(StreamFeedbackView),
  board: z.nullable(LandBoard),
  claimWait: z.nullable(AfterAnswerWaitView),
  conquered: z.nullable(z.object({ seq: number, from: text, by: text })),
  result: z.nullable(z.object({ teamRank: number, teamCount: number, tiles: number, won: flag, awards: texts })),
});

const RacerPhase = z.enum(["intro", "open", "reveal", "podium", "confidence"]);

const RacerDriver = PlayerIdentity;

const RacerCar = z.object({ speedMph: number, crashed: flag, distanceMiles: number, topSpeedMph: number, crashes: number });

const RacerTurn = z.object({
  index: number,
  driver: z.nullable(RacerDriver),
  confidence: z.nullable(RacerConfidence),
  correct: number,
  total: number,
  gainMph: number,
  fails: number,
  speedBefore: number,
  speedAfter: number,
  crashed: flag,
  repaired: flag,
  distanceAdded: number,
});

const PlayerRacerView = z.object({
  kind: z.literal("racer"),
  theme: z.optional(SeasonTheme),
  phase: RacerPhase,
  title: text,
  me: z.object({
    id: text,
    nickname: text,
    avatar: AvatarChoice,
    correct: number,
    wrong: number,
    turnsDriven: number,
    mphGained: number,
    failsAsDriver: number,
  }),
  playerCount: number,
  question: z.nullable(PacedQuestion),
  phaseRemainingMs: number,
  phaseDurationMs: number,
  isDriver: flag,
  driver: z.nullable(RacerDriver),
  lever: z.nullable(RacerConfidence),
  confidence: z.nullable(RacerConfidence),
  myChoice: nullableNumber,
  myText: nullableText,
  reveal: z.nullable(z.object({ choice: nullableNumber, correct: numbers, wasCorrect: flag })),
  car: RacerCar,
  lastTurn: z.nullable(RacerTurn),
  result: z.nullable(z.object({ distanceMiles: number, topSpeedMph: number, crashes: number, turns: number, awards: texts })),
});

const CupPhase = z.enum(["reveal", "podium", "countdown", "quiz", "roll", "drink"]);

const PlayerCupView = z.object({
  kind: z.literal("cup"),
  theme: z.optional(SeasonTheme),
  phase: CupPhase,
  title: text,
  round: number,
  phaseRemainingMs: number,
  phaseDurationMs: number,
  me: z.object({ ...PlayerIdentity.shape, cups: number, out: flag, target: number, progress: number, safe: flag, correct: number }),
  startCups: number,
  question: z.nullable(StreamQuestionView),
  feedback: z.nullable(StreamFeedbackView),
  drink: z.nullable(z.object({ picked: nullableNumber })),
  myDrink: z.nullable(
    z.object({
      id: text,
      cup: number,
      cupsBefore: number,
      auto: flag,
      verdict: z.nullable(z.enum(["poison", "safe"])),
      seq: number,
      turn: flag,
      waiting: flag,
    }),
  ),
  alive: number,
  result: z.nullable(z.object({ rank: number, playerCount: number, won: flag, outRound: nullableNumber, awards: texts })),
});

const SiegePhase = z.enum(["podium", "countdown", "build", "wave", "stands", "fallen"]);

const SiegeWaves = z.literal(SIEGE_WAVE_CHOICES);

const SiegeDefenderType = z.enum(SIEGE_DEFENDER_TYPES);

const SiegeMapView = z.object({
  defenders: z.array(z.object({ lane: number, square: number, type: SiegeDefenderType, level: number })),
  monsters: z.array(z.object({ lane: number, square: number })),
});

const PlayerSiegeView = z.object({
  kind: z.literal("siege"),
  theme: z.optional(SeasonTheme),
  phase: SiegePhase,
  title: text,
  phaseRemainingMs: number,
  phaseDurationMs: number,
  wave: number,
  waves: SiegeWaves,
  hearts: number,
  gold: number,
  danger: numbers,
  me: z.object({ ...PlayerIdentity.shape, correct: number, goldEarned: number }),
  question: z.nullable(StreamQuestionView),
  feedback: z.nullable(StreamFeedbackView),
  lastPlaced: z.nullable(z.enum(["archer", "knight", "wall"])),
  alert: z.nullable(z.object({ seq: number, kind: z.enum(["wall", "giant"]) })),
  map: z.nullable(SiegeMapView),
  result: z.nullable(
    z.object({
      outcome: z.enum(["stands", "fallen", "ended"]),
      headline: text,
      goldEarned: number,
      goldSpent: number,
      placed: z.object({ archer: number, knight: number, wall: number }),
      upgrades: number,
      defeated: number,
      awards: texts,
    }),
  ),
});

const DuelPhase = z.enum(["intro", "open", "reveal", "podium"]);

const DuelistResult = z.object({
  correct: z.nullable(flag),
  answerDurationMs: nullableNumber,
  outcome: z.enum(["win", "lose", "stay"]),
  points: number,
  nextArena: number,
  id: text,
  nickname: text,
  avatar: AvatarChoice,
});

const DuelArenaResult = z.object({ arena: number, duelists: z.array(DuelistResult), draw: flag });

const PlayerDuelView = z.object({
  revealElapsedMs: z.optional(number),
  theme: z.optional(SeasonTheme),
  kind: z.literal("duel"),
  phase: DuelPhase,
  title: text,
  me: z.object({
    id: text,
    nickname: text,
    avatar: AvatarChoice,
    arena: number,
    rank: number,
    points: number,
    wins: number,
    losses: number,
    draws: number,
    reign: number,
  }),
  playerCount: number,
  round: number,
  rounds: number,
  question: z.nullable(PacedQuestion),
  phaseRemainingMs: number,
  phaseDurationMs: number,
  arena: number,
  arenaCount: number,
  opponents: z.array(PlayerIdentity),
  myChoice: nullableNumber,
  myText: nullableText,
  reveal: z.nullable(z.object({ choice: nullableNumber, correct: numbers, wasCorrect: flag, answerDurationMs: nullableNumber })),
  myDuel: z.nullable(DuelArenaResult),
  result: z.nullable(z.object({ rank: number, playerCount: number, awards: texts })),
});

const GiftPhase = z.enum(["podium", "countdown", "playing", "finishing"]);

const GiftItemKind = z.enum([...GIFT_GOODS, ...GIFT_DUDS, ...GIFT_POWERS]);

const GiftItem = z.object({ id: number, kind: GiftItemKind, lane: number, from: number, until: number });

const GiftHit = z.object({ item: number, delta: number, effect: z.nullable(z.enum(["star", "shield", "blocked"])) });

const PlayerGiftView = z.object({
  kind: z.literal("gift"),
  phase: GiftPhase,
  remainingMs: number,
  progress: number,
  score: number,
  correct: number,
  rank: nullableNumber,
  question: z.nullable(StreamQuestionView),
  feedback: z.nullable(StreamFeedbackView),
  bonus: z.nullable(
    z.object({
      round: number,
      remainingMs: number,
      multiplier: number,
      items: z.array(GiftItem),
      hits: z.array(GiftHit),
      power: z.nullable(z.enum(["star", "shield"])),
    }),
  ),
});

const MemoryPhase = z.enum(["intro", "open", "reveal", "podium", "turn", "feedback"]);

const MemoryPlayer = z.object({ ...PlayerIdentity.shape, pairs: number, chips: number });

const MemoryCardView = z.union([z.object({ state: z.enum(["empty", "down"]) }), z.object({ state: z.literal("up"), face: number })]);

const PlayerMemoryView = z.object({
  kind: z.literal("memory"),
  phase: MemoryPhase,
  title: text,
  me: MemoryPlayer,
  question: z.nullable(PacedQuestion),
  myChoice: nullableNumber,
  myText: nullableText,
  reveal: z.nullable(z.object({ choice: nullableNumber, correct: numbers, wasCorrect: flag })),
  boardSize: number,
  turn: z.nullable(
    z.union([
      z.object({ id: number, board: z.array(MemoryCardView), stage: z.literal("picking"), step: z.literal([1, 2]) }),
      z.object({ id: number, board: z.array(MemoryCardView), stage: z.literal("feedback"), matched: flag }),
    ]),
  ),
  phaseRemainingMs: number,
  result: z.nullable(z.object({ place: number, playerCount: number, awards: texts })),
});

const gameplayPhoneViews = [
  ClassicView,
  PlayerTowerView,
  PlayerSledView,
  PlayerFightView,
  PlayerRobotView,
  PlayerLandView,
  PlayerRacerView,
  PlayerCupView,
  PlayerSiegeView,
  PlayerDuelView,
  PlayerGiftView,
  PlayerMemoryView,
] as const;
const currentGamePhase = z.union([PlayerLobbyView.shape.phase, ...gameplayPhoneViews.map((view) => view.shape.phase)]);

const PlayerView = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("none"), game: z.nullable(z.object({ title: text, phase: currentGamePhase })) }),
  PlayerLobbyView,
  ...gameplayPhoneViews,
]);

const JoinInfo = z.object({ url: text, qrSvg: text, address: text, addresses: z.array(z.object({ address: text, iface: text })), port: number });

const Pacing = z.enum(["manual", "auto"]);

const HostPlayer = z.object({ ...PlayerIdentity.shape, score: number, connected: flag });

const QuestionError = z.object({ wrong: number, text: text, answers: texts });

const HostTowerTeam = z.object({
  columns: numbers,
  floors: number,
  placed: number,
  rank: number,
  members: z.array(z.object({ ...PlayerIdentity.shape, connected: flag, building: flag })),
  index: number,
  name: text,
  color: text,
});

const MonsterEggs = z.object({ seq: number, cells: z.array(z.object({ col: number, row: number })) });

const MonsterAttack = z.object({ seq: number, byTeam: number, byNickname: text, target: number, before: numbers, after: numbers });

const SubAward = z.object({ value: number, nicknames: texts });

const TowerAwards = z.object({ mostCorrect: z.nullable(SubAward), masterBuilder: z.nullable(SubAward) });

const SledAwards = z.object({ mostCorrect: z.nullable(SubAward), topBooster: z.nullable(SubAward), sharpestEyes: z.nullable(SubAward) });

const HostFightTeam = z.object({
  damage: number,
  repairing: flag,
  correct: number,
  members: z.array(z.object({ ...PlayerIdentity.shape, connected: flag, state: FightState, hits: number, rebuilds: number })),
  index: number,
  name: text,
  color: text,
});

const FightEvent = z.object({ seq: number, kind: z.enum(["hit", "friendly", "miss", "rebuild"]), nickname: text, team: number });

const FightAwards = z.object({ mostCorrect: z.nullable(SubAward), masterBuilder: z.nullable(SubAward), topGunner: z.nullable(SubAward) });

const HostRobotPlayer = z.object({
  id: text,
  nickname: text,
  avatar: AvatarChoice,
  connected: flag,
  x: number,
  y: number,
  lives: number,
  out: flag,
  points: number,
});

const RobotAttack = z.object({ seq: number, round: number, hit: texts, eliminated: texts });

const RobotStanding = z.object({ ...PlayerIdentity.shape, rank: number, lives: number, outRound: nullableNumber, correct: number });

const RobotAwards = z.object({ mostCorrect: z.nullable(SubAward), mostMoves: z.nullable(SubAward) });

const HostLandTeam = z.object({
  tiles: number,
  correct: number,
  rank: number,
  out: flag,
  conqueredBy: nullableNumber,
  members: z.array(z.object({ ...PlayerIdentity.shape, connected: flag, claiming: flag })),
  index: number,
  name: text,
  color: text,
});

const LandPlace = z.object({ seq: number, tile: number, team: number, stolen: flag });

const LandCapture = z.object({ seq: number, team: number, nickname: text, tiles: numbers, knockedOut: numbers });

const LandAwards = z.object({ mostCorrect: z.nullable(SubAward), topSettler: z.nullable(SubAward), topSurrounder: z.nullable(SubAward) });

const HostRacerPlayer = z.object({
  id: text,
  nickname: text,
  avatar: AvatarChoice,
  connected: flag,
  answered: flag,
  correct: number,
  wrong: number,
  turnsDriven: number,
  mphGained: number,
  failsAsDriver: number,
});

const RacerResult = z.object({ distanceMiles: number, topSpeedMph: number, crashes: number, turns: number });

const RacerAwards = z.object({ mostCorrect: z.nullable(SubAward), mostMphGained: z.nullable(SubAward) });

const HostCupPlayer = z.object({
  id: text,
  nickname: text,
  avatar: AvatarChoice,
  connected: flag,
  cups: number,
  out: flag,
  target: number,
  progress: number,
  safe: flag,
  drinker: flag,
  picked: flag,
});

const CupDrinkView = z.object({ id: text, cup: number, cupsBefore: number, auto: flag, verdict: z.nullable(z.enum(["poison", "safe"])) });

const CupRevealView = z.object({ seq: number, round: number, drinks: z.array(CupDrinkView), current: number });

const CupStanding = z.object({ ...PlayerIdentity.shape, rank: number, cups: number, outRound: nullableNumber, correct: number });

const CupAwards = z.object({
  mostCorrect: z.nullable(SubAward),
  mostDrinksSurvived: z.nullable(SubAward),
  mostSafeRounds: z.nullable(SubAward),
  earliestFirstCupOut: z.nullable(SubAward),
});

const SiegeSettings = z.object({ theme: z.optional(SeasonTheme), waves: SiegeWaves });

const HostSiegeDefender = z.object({
  id: number,
  type: SiegeDefenderType,
  lane: number,
  square: number,
  level: number,
  health: number,
  maxHealth: number,
  hitSeq: number,
  attackSeq: number,
});

const SiegeMonsterType = z.enum(["giant", "goblin", "wolf", "troll"]);

const HostSiegeMonster = z.object({
  id: number,
  type: SiegeMonsterType,
  lane: number,
  x: number,
  toX: number,
  moveRemainingMs: number,
  state: z.enum(["attack", "wait", "walk", "leap"]),
  health: number,
  maxHealth: number,
  hitSeq: number,
  attackSeq: number,
});

const SiegeShot = z.object({ seq: number, lane: number, square: number, toX: number });

const SiegeFallen = z.object({ seq: number, id: number, type: SiegeMonsterType, lane: number, x: number, reachedWall: flag });

const SiegeEvent = z.object({ seq: number, nickname: text, text: text });

const SiegeRecord = z.object({ waves: number, avgScale: number, date: text });

const SiegeResult = z.object({
  outcome: z.enum(["stands", "fallen", "ended"]),
  wave: number,
  waves: SiegeWaves,
  wavesSurvived: number,
  hearts: number,
  headline: text,
  avgScale: nullableNumber,
  record: z.nullable(SiegeRecord),
  newRecord: flag,
});

const SiegeAwards = z.object({ mostCorrect: z.nullable(SubAward), topArcher: z.nullable(SubAward), masterMason: z.nullable(SubAward) });

const DuelArena = z.object({ arena: number, duelists: z.array(z.object({ ...PlayerIdentity.shape, connected: flag, answered: flag })) });

const DuelRound = z.object({ round: number, arenas: z.array(DuelArenaResult) });

const HostDuelPlayer = z.object({
  connected: flag,
  arena: number,
  rank: number,
  points: number,
  wins: number,
  losses: number,
  draws: number,
  correct: number,
  wrong: number,
  reign: number,
  startArena: number,
  id: text,
  nickname: text,
  avatar: AvatarChoice,
});

const DuelAwards = z.object({ mostArenaOneWins: z.nullable(SubAward), mostWins: z.nullable(SubAward), mostArenasClimbed: z.nullable(SubAward) });

const GiftStanding = z.object({ ...PlayerIdentity.shape, rank: number, score: number, correct: number, connected: flag, inBonus: flag });

const MemoryAwards = z.object({ mostCorrect: z.nullable(SubAward), fastestAnswers: z.nullable(SubAward), worstFlipper: z.nullable(SubAward) });

const NoSettings = z.record(text, z.never());

const TowerSettings = z.object({ theme: z.optional(SeasonTheme), teams: number, minutes: number, monster: flag });

const HillSetting = z.enum(["low", "medium", "high", "random"]);

const FightSettings = z.object({ theme: z.optional(SeasonTheme), hill: HillSetting });

const LandSettings = z.object({ theme: z.optional(SeasonTheme), teams: number, minutes: number });

const RacerSettings = z.object({ theme: SeasonTheme });

const CupSettings = z.object({ cups: number, theme: z.optional(SeasonTheme) });

const DuelSettings = z.object({ theme: z.optional(SeasonTheme), rounds: number });

const GiftSettings = z.object({ minutes: number });

const MemorySettings = z.object({ boardSize: z.literal([6, 10, 8]) });

const ModeSettingsMap = z.object({
  classic: NoSettings,
  tower: TowerSettings,
  sled: NoSettings,
  fight: FightSettings,
  robot: NoSettings,
  land: LandSettings,
  racer: RacerSettings,
  cup: CupSettings,
  siege: SiegeSettings,
  duel: DuelSettings,
  gift: GiftSettings,
  memory: MemorySettings,
});

const ShuffleOptions = z.object({ questions: flag, answers: flag });

const HostView = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("idle"), phase: z.literal("idle"), join: JoinInfo }),
  z.object({
    kind: z.literal("classic"),
    phase: ClassicPhase,
    quiz: QuizHeader,
    pacing: Pacing,
    players: z.array(HostPlayer),
    question: z.nullable(PacedQuestion),
    correct: z.nullable(numbers),
    answeredCount: number,
    answerCounts: z.nullable(numbers),
    answerAvatars: z.nullable(z.array(z.array(AvatarChoice))),
    leaderboard: z.array(RankedEntry),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("tower"),
    theme: z.optional(SeasonTheme),
    phase: TowerPhase,
    quiz: QuizHeader,
    remainingMs: number,
    teams: z.array(HostTowerTeam),
    playerCount: number,
    dropCount: number,
    monster: flag,
    egg: z.nullable(MonsterEggs),
    lastAttack: z.nullable(MonsterAttack),
    nextMonsterRemainingMs: nullableNumber,
    awards: z.nullable(TowerAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("sled"),
    phase: SledPhase,
    quiz: QuizHeader,
    level: number,
    distanceMeters: number,
    phaseRemainingMs: number,
    gapSeconds: number,
    speed: number,
    maxGap: number,
    boosts: number,
    required: number,
    lastBoost: z.nullable(z.object({ seq: number, nickname: text, avatar: AvatarChoice })),
    trail: z.nullable(
      z.object({ instructors: z.array(z.object({ nickname: text, index: number, total: number, found: number, groupSize: number, done: flag })) }),
    ),
    players: z.array(z.object({ ...PlayerIdentity.shape, connected: flag, state: z.enum(["question", "boost", "waiting"]) })),
    playerCount: number,
    awards: z.nullable(SledAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("fight"),
    theme: z.optional(SeasonTheme),
    phase: FightPhase,
    quiz: QuizHeader,
    phaseRemainingMs: number,
    hill: z.enum(["low", "medium", "high"]),
    terrain: numbers,
    teams: z.array(HostFightTeam),
    shots: z.array(FightShot),
    events: z.array(FightEvent),
    outcome: z.nullable(FightOutcome),
    playerCount: number,
    awards: z.nullable(FightAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("robot"),
    phase: RobotPhase,
    quiz: QuizHeader,
    round: number,
    phaseRemainingMs: number,
    phaseDurationMs: number,
    marked: numbers,
    inset: number,
    collapsing: numbers,
    players: z.array(HostRobotPlayer),
    lastAttack: z.nullable(RobotAttack),
    playerCount: number,
    standings: z.nullable(z.array(RobotStanding)),
    awards: z.nullable(RobotAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    theme: z.optional(SeasonTheme),
    kind: z.literal("land"),
    phase: LandPhase,
    quiz: QuizHeader,
    remainingMs: number,
    board: LandBoard,
    teams: z.array(HostLandTeam),
    lastPlace: z.nullable(LandPlace),
    lastCapture: z.nullable(LandCapture),
    playerCount: number,
    awards: z.nullable(LandAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("racer"),
    theme: z.optional(SeasonTheme),
    phase: RacerPhase,
    quiz: QuizHeader,
    pacing: Pacing,
    question: z.nullable(PacedQuestion),
    driver: z.nullable(RacerDriver),
    lever: z.nullable(RacerConfidence),
    confidence: z.nullable(RacerConfidence),
    answeredCount: number,
    playerCount: number,
    players: z.array(HostRacerPlayer),
    correct: z.nullable(numbers),
    answerCounts: z.nullable(numbers),
    car: RacerCar,
    lastTurn: z.nullable(RacerTurn),
    ejected: z.nullable(z.array(PlayerIdentity)),
    phaseRemainingMs: number,
    phaseDurationMs: number,
    result: z.nullable(RacerResult),
    awards: z.nullable(RacerAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("cup"),
    theme: z.optional(SeasonTheme),
    phase: CupPhase,
    quiz: QuizHeader,
    round: number,
    phaseRemainingMs: number,
    phaseDurationMs: number,
    players: z.array(HostCupPlayer),
    startCups: number,
    reveal: z.nullable(CupRevealView),
    playerCount: number,
    standings: z.nullable(z.array(CupStanding)),
    awards: z.nullable(CupAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("siege"),
    phase: SiegePhase,
    quiz: QuizHeader,
    settings: SiegeSettings,
    wave: number,
    gold: number,
    hearts: number,
    maxHearts: number,
    phaseRemainingMs: number,
    phaseDurationMs: number,
    defenders: z.array(HostSiegeDefender),
    monsters: z.array(HostSiegeMonster),
    shots: z.array(SiegeShot),
    fallen: z.array(SiegeFallen),
    events: z.array(SiegeEvent),
    warnings: z.array(z.object({ lane: number, ms: number })),
    danger: numbers,
    giant: z.nullable(z.object({ lane: number, ms: number })),
    giantSeq: number,
    wallHitSeq: number,
    monsterCount: number,
    players: z.array(z.object({ ...PlayerIdentity.shape, connected: flag })),
    playerCount: number,
    connectedCount: number,
    result: z.nullable(SiegeResult),
    awards: z.nullable(SiegeAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    revealElapsedMs: z.optional(number),
    theme: z.optional(SeasonTheme),
    kind: z.literal("duel"),
    phase: DuelPhase,
    quiz: QuizHeader,
    pacing: Pacing,
    round: number,
    rounds: number,
    question: z.nullable(PacedQuestion),
    arenas: z.array(DuelArena),
    answeredCount: number,
    playerCount: number,
    correct: z.nullable(numbers),
    lastRound: z.nullable(DuelRound),
    players: z.array(HostDuelPlayer),
    phaseRemainingMs: number,
    phaseDurationMs: number,
    awards: z.nullable(DuelAwards),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("gift"),
    phase: GiftPhase,
    quiz: QuizHeader,
    remainingMs: number,
    standings: z.array(GiftStanding),
    mostCorrect: z.nullable(SubAward),
    errors: z.nullable(z.array(QuestionError)),
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("memory"),
    phase: MemoryPhase,
    quiz: QuizHeader,
    pacing: Pacing,
    question: z.nullable(PacedQuestion),
    correct: z.nullable(numbers),
    answeredCount: number,
    revealTurnsNext: flag,
    answerCounts: z.nullable(numbers),
    players: z.array(z.object({ ...PlayerIdentity.shape, pairs: number, chips: number, connected: flag })),
    podium: z.nullable(z.array(z.object({ place: number, player: MemoryPlayer }))),
    awards: z.nullable(MemoryAwards),
    errors: z.nullable(z.array(QuestionError)),
    boardSize: number,
    board: z.array(MemoryCardView),
    turn: z.nullable(z.object({ id: number, playerId: text, nickname: text })),
    feedback: z.nullable(z.object({ matched: flag })),
    phaseRemainingMs: number,
    join: JoinInfo,
  }),
  z.object({
    kind: z.literal("lobby"),
    phase: z.literal("lobby"),
    mode: GameMode,
    settings: ModeSettingsMap,
    teams: z.nullable(z.array(z.object({ index: number, name: text, color: text, members: z.array(HostPlayer) }))),
    quiz: z.union([
      z.object({ id: text, title: text, kind: z.literal("playable"), questionCount: number, skippedAudioCount: number }),
      z.object({ id: text, title: text, kind: z.literal("blocked"), questionCount: z.literal(0), reason: text }),
    ]),
    pacing: Pacing,
    shuffle: ShuffleOptions,
    protect: flag,
    players: z.array(HostPlayer),
    join: JoinInfo,
  }),
]);

type AssertTrue<T extends true> = T;
export type PhoneViewSchemaMatchesProtocol = AssertTrue<PhoneSnapshot extends z.output<typeof PlayerView> ? true : false>;
export type HostViewSchemaMatchesProtocol = AssertTrue<HostSnapshot extends z.output<typeof HostView> ? true : false>;

export function isPhoneView(value: unknown): value is PhoneSnapshot {
  const schema: z.ZodMiniType<PhoneSnapshot> = PlayerView;
  return schema.safeParse(value).success;
}

export function isHostView(value: unknown): value is HostSnapshot {
  const schema: z.ZodMiniType<HostSnapshot> = HostView;
  return schema.safeParse(value).success;
}

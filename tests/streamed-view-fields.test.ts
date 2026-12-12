import { describe, expect, test } from "bun:test";
import { keysOf } from "../src/shared/keys-of.ts";
import type { GameMode } from "../src/shared/mode-entries.ts";
import type { ServerMsg } from "../src/shared/protocol.ts";
import { departureHub } from "./departure-harness.ts";
import { HubSocket } from "./hub-harness.ts";

// why: pins each Streamed mode's view fields and the join path (spec #475) before the Streamed session supplies them; these must pass unchanged through #477 and #478.

const h = departureHub();

interface Fields {
  phase: string;
  errors?: unknown;
  remainingMs?: number;
  phaseRemainingMs?: number;
  phaseDurationMs?: number;
}

interface StreamedPin {
  phases: readonly string[];
  timeKey: "remainingMs" | "phaseRemainingMs";
  untimed: readonly string[];
  durationOnHost: boolean;
  durationOnPhone: boolean;
}

const STREAMED = {
  tower: { phases: ["countdown", "playing"], timeKey: "remainingMs", untimed: [], durationOnHost: false, durationOnPhone: false },
  siege: {
    phases: ["countdown", "build", "wave", "stands", "fallen"],
    timeKey: "phaseRemainingMs",
    untimed: ["wave"],
    durationOnHost: true,
    durationOnPhone: true,
  },
  land: { phases: ["countdown", "playing", "conquered"], timeKey: "remainingMs", untimed: [], durationOnHost: false, durationOnPhone: false },
  cup: { phases: ["countdown", "roll", "quiz", "drink", "reveal"], timeKey: "phaseRemainingMs", untimed: [], durationOnHost: true, durationOnPhone: true },
  fight: { phases: ["countdown", "playing", "collapse"], timeKey: "phaseRemainingMs", untimed: [], durationOnHost: false, durationOnPhone: false },
  sled: {
    phases: ["countdown", "chase", "escaped", "trail", "caught"],
    timeKey: "phaseRemainingMs",
    untimed: [],
    durationOnHost: false,
    durationOnPhone: false,
  },
  robot: { phases: ["countdown", "quiz", "move", "attack"], timeKey: "phaseRemainingMs", untimed: [], durationOnHost: true, durationOnPhone: false },
  gift: { phases: ["countdown", "playing", "finishing"], timeKey: "remainingMs", untimed: [], durationOnHost: false, durationOnPhone: false },
} satisfies Partial<Record<GameMode, StreamedPin>>;
const STREAMED_MODES = keysOf(STREAMED);

const hostFields = () => h.host<Fields>();
const phoneFields = () => h.view<Fields>("Noel");
const OTHER_TIME_KEY = { remainingMs: "phaseRemainingMs", phaseRemainingMs: "remainingMs" } as const;

/** why: puts the session in a phase with a known timer, so each phase's time fields read against one length. */
function force(phase: string, ms: number) {
  const session = h.running().session;
  if (!("schedule" in session)) throw new Error("expected a Streamed session");
  // why: each mode's phase union differs; a method-shorthand type accepts any of their sessions and takes the pinned phase name.
  const modeSession: { schedule(phase: string, ms: number, then: () => void): void } = session;
  modeSession.schedule(phase, ms, () => {});
}

function lateJoin(nickname: string): ServerMsg[] {
  const socket = new HubSocket(h.ctx.hub);
  socket.sendMsg({ type: "join", nickname });
  return socket.raw;
}
const joined = (raw: ServerMsg[]) => raw.some((m) => m.type === "joined");

function answerWrong() {
  for (let i = 0; i < 40; i++) {
    const q = h.view<{ question: { seq: number; options: string[] } | null }>("Noel").question;
    if (q) {
      // why: Noel answers 0 and Holly 1, so exactly one of them is wrong whichever option is right.
      h.send("Noel", { type: "streamed.answer", seq: q.seq, option: 0 });
      h.send("Holly", { type: "streamed.answer", seq: q.seq, option: 1 });
      return;
    }
    h.ctx.clock.advance(500);
  }
  throw new Error("no question reached Noel");
}

describe.each(STREAMED_MODES)("%s view fields", (mode) => {
  const pin: StreamedPin = STREAMED[mode];

  test("phase and time left in every phase, on projector and phone", () => {
    h.start(mode);
    expect(hostFields().phase).toBe("countdown");
    expect(phoneFields().phase).toBe("countdown");
    expect(hostFields()[pin.timeKey]).toBe(3_000);
    expect(phoneFields()[pin.timeKey]).toBe(3_000);
    for (const phase of pin.phases) {
      // why: the game is already in the session's own countdown, which a mode cannot schedule.
      const ms = phase === "countdown" ? 3_000 : 7_000;
      if (phase !== "countdown") force(phase, ms);
      h.ctx.clock.advance(2_000);
      const left = pin.untimed.includes(phase) ? 0 : ms - 2_000;
      for (const v of [hostFields(), phoneFields()]) {
        expect(v.phase).toBe(phase);
        expect(v[pin.timeKey]).toBe(left);
        expect(OTHER_TIME_KEY[pin.timeKey] in v).toBe(false);
      }
      expect(hostFields().phaseDurationMs).toBe(pin.durationOnHost ? ms : undefined);
      expect(phoneFields().phaseDurationMs).toBe(pin.durationOnPhone ? ms : undefined);
    }
  });

  test("errors are null before the podium and listed on it; the phone view never carries them", () => {
    h.start(mode);
    expect(hostFields().errors).toBeNull();
    answerWrong();
    for (const phase of pin.phases) {
      if (phase !== "countdown") force(phase, 7_000);
      expect(hostFields().errors).toBeNull();
      expect("errors" in phoneFields()).toBe(false);
    }
    h.ctx.host.sendMsg({ type: "host.end" });
    expect(hostFields().phase).toBe("podium");
    expect(phoneFields().phase).toBe("podium");
    expect(hostFields().errors).toEqual([expect.objectContaining({ wrong: 1 })]);
    expect("errors" in phoneFields()).toBe(false);
    expect(hostFields()[pin.timeKey]).toBe(0);
    expect(phoneFields()[pin.timeKey]).toBe(0);
  });

  test("a phone cannot join on the podium", () => {
    h.start(mode);
    h.ctx.host.sendMsg({ type: "host.end" });
    const late = lateJoin("Late");
    expect(joined(late)).toBe(false);
    // why: Gift Grab's own refusal covers its podium as well as its finishing phase.
    const message = mode === "gift" ? "This game has finished accepting players" : "This game has finished";
    expect(late).toContainEqual({ type: "error", message });
  });
});

describe("Phase durations in the timed phases of play", () => {
  test("Cup of Death: roll, then the first quiz", () => {
    h.start("cup");
    h.ctx.clock.advance(3_000);
    expect(hostFields()).toMatchObject({ phase: "roll", phaseDurationMs: 2_500 });
    expect(phoneFields()).toMatchObject({ phase: "roll", phaseDurationMs: 2_500 });
    h.ctx.clock.advance(2_500);
    expect(hostFields()).toMatchObject({ phase: "quiz", phaseDurationMs: 30_000 });
    expect(phoneFields()).toMatchObject({ phase: "quiz", phaseDurationMs: 30_000 });
  });

  test("Robot Attack: the first quiz", () => {
    h.start("robot");
    h.ctx.clock.advance(3_000);
    expect(hostFields()).toMatchObject({ phase: "quiz", phaseDurationMs: 30_000 });
  });

  test("Kingdom Siege: the opening build", () => {
    h.start("siege");
    h.ctx.clock.advance(3_000);
    expect(hostFields()).toMatchObject({ phase: "build", phaseDurationMs: 15_000 });
    expect(phoneFields()).toMatchObject({ phase: "build", phaseDurationMs: 15_000 });
  });
});

describe("Gift Grab's podium-only fields", () => {
  test("mostCorrect and errors stay null until the podium, through the finishing phase", () => {
    h.start("gift");
    answerWrong();
    force("finishing", 7_000);
    expect(h.host<{ mostCorrect: unknown; errors: unknown }>()).toMatchObject({ mostCorrect: null, errors: null });
    h.ctx.host.sendMsg({ type: "host.end" });
    const podium = h.host<{ mostCorrect: unknown; errors: unknown }>();
    expect(podium.mostCorrect).not.toBeNull();
    expect(podium.errors).toEqual([expect.objectContaining({ wrong: 1 })]);
  });

  test("a phone cannot join in the finishing phase, with Gift Grab's own message", () => {
    h.start("gift");
    force("finishing", 7_000);
    const late = lateJoin("Late");
    expect(joined(late)).toBe(false);
    expect(late).toContainEqual({ type: "error", message: "This game has finished accepting players" });
  });
});

const ALL_MODES = keysOf({
  classic: true,
  tower: true,
  sled: true,
  fight: true,
  robot: true,
  land: true,
  racer: true,
  cup: true,
  siege: true,
  duel: true,
  gift: true,
  memory: true,
  battleship: true,
} satisfies Record<GameMode, true>);

describe.each(ALL_MODES)("phone join in %s", (mode) => {
  test("a phone joins through the hub before play and during play", () => {
    h.start(mode);
    const late = lateJoin("Late");
    expect(joined(late)).toBe(true);
    expect(h.running().session.players.size).toBe(4);
    h.ctx.clock.advance(3_000);
    const later = lateJoin("Later");
    expect(joined(later)).toBe(true);
    expect(h.running().session.players.size).toBe(5);
  });
});

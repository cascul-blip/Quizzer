import { describe, expect, spyOn, test } from "bun:test";
import { SiegeGame } from "../src/server/game/siege.ts";
import { FEEDBACK_MS } from "../src/server/game/stream.ts";
import type { HostCupState, PlayerCupView } from "../src/shared/modes/cup.ts";
import type { HostGiftState } from "../src/shared/modes/gift.ts";
import type { PlayerLandView } from "../src/shared/modes/land.ts";
import { LAND_EMPTY_MS } from "../src/shared/modes/land.ts";
import type { PlayerSiegeView } from "../src/shared/modes/siege.ts";
import type { PlayerSledView } from "../src/shared/modes/sled.ts";
import { CORRECT_PER_BOOST } from "../src/shared/modes/sled.ts";
import type { ClientMsg } from "../src/shared/protocol.ts";
import { SIEGE_GOLD_PER_CORRECT } from "../src/shared/siege-rules.ts";
import type { Nickname } from "./departure-harness.ts";
import { departureHub } from "./departure-harness.ts";
import { HubSocket } from "./hub-harness.ts";

// why: the Streamed answer and join (spec #459) in all eight Streamed modes, at the hub seam.

const h = departureHub();

const STREAMED = ["sled", "fight", "robot", "land", "tower", "gift", "cup", "siege"] as const;
type Streamed = (typeof STREAMED)[number];

const RIGHT: Record<string, string> = { One: "True", Two: "False", Three: "True" };

interface Delivery {
  broadcasts: number;
  activity: number;
  refreshes: number;
}

/** why: the hub merges game change broadcasts into one delivery, so phones can't tell a full change from activity. */
function deliveryDuring(fn: () => void): Delivery {
  // checked: views is the hub's private ViewDelivery; a full change goes through scheduleBroadcast, activity through onActivity, resend through refresh.
  const views = (h.ctx.hub as unknown as { views: { scheduleBroadcast(): void; onActivity(id: string): void; refresh(ws: unknown): void } }).views;
  const spies = [spyOn(views, "scheduleBroadcast"), spyOn(views, "onActivity"), spyOn(views, "refresh")] as const;
  try {
    fn();
    return { broadcasts: spies[0].mock.calls.length, activity: spies[1].mock.calls.length, refreshes: spies[2].mock.calls.length };
  } finally {
    for (const s of spies) s.mockRestore();
  }
}

function question(n: Nickname) {
  const q = h.view<{ question: { seq: number; text: string; options: string[] } | null }>(n).question;
  if (!q) throw new Error(`${n} has no question`);
  return q;
}

function answerMsg(n: Nickname, right: boolean, seq?: number): ClientMsg {
  const q = question(n);
  const label = right ? RIGHT[q.text]! : q.options.find((o) => o !== RIGHT[q.text])!;
  return { type: "streamed.answer", seq: seq ?? q.seq, option: q.options.indexOf(label) };
}

function answer(mode: Streamed, n: Nickname, right = true): Delivery {
  const d = deliveryDuring(() => h.send(n, answerMsg(n, right)));
  h.ctx.clock.advance(FEEDBACK_MS);
  return d;
}

function reachQuestions(mode: Streamed) {
  h.start(mode);
  // why: Cup of Death rolls dice for 2.5 s after the countdown before its quiz opens.
  h.ctx.clock.advance(mode === "cup" ? 5_500 : 3_000);
  question("Noel");
}

describe("the Streamed answer in every Streamed mode", () => {
  for (const mode of STREAMED) {
    // why: the spec assumed a full change only for Kingdom Siege's correct answer, so the projector's gold total moves.
    const correctKind = mode === "siege" ? "change" : "activity";

    test(`${mode}: a correct answer sends ${correctKind === "change" ? "a full change" : "activity"}`, () => {
      reachQuestions(mode);
      const d = answer(mode, "Noel", true);
      expect(d).toEqual(correctKind === "change" ? { broadcasts: 1, activity: 0, refreshes: 0 } : { broadcasts: 0, activity: 1, refreshes: 1 });
    });

    test(`${mode}: a wrong answer sends activity for the answerer only`, () => {
      reachQuestions(mode);
      expect(answer(mode, "Noel", false)).toEqual({ broadcasts: 0, activity: 1, refreshes: 1 });
    });

    test(`${mode}: a stale answer is refused and the phone is told to resend`, () => {
      reachQuestions(mode);
      const seq = question("Noel").seq;
      answer(mode, "Noel", false);
      const d = deliveryDuring(() => h.send("Noel", answerMsg("Noel", true, seq)));
      expect(d).toEqual({ broadcasts: 0, activity: 0, refreshes: 1 });
    });

    test(`${mode}: an answer to an unknown question is refused and the phone is told to resend`, () => {
      reachQuestions(mode);
      const d = deliveryDuring(() => h.send("Noel", answerMsg("Noel", true, 9_999)));
      expect(d).toEqual({ broadcasts: 0, activity: 0, refreshes: 1 });
    });

    test(`${mode}: an answer once the podium is up is refused and the phone is told to resend`, () => {
      reachQuestions(mode);
      const msg = answerMsg("Noel", true);
      h.ctx.host.sendMsg({ type: "host.end" });
      expect(h.host<{ phase: string }>().phase).toBe("podium");
      expect(deliveryDuring(() => h.send("Noel", msg))).toEqual({ broadcasts: 0, activity: 0, refreshes: 1 });
    });

    test(`${mode}: a player joining mid-game is added with one full change and gets a question`, () => {
      reachQuestions(mode);
      const phone = new HubSocket(h.ctx.hub);
      const d = deliveryDuring(() => phone.sendMsg({ type: "join", nickname: "Rudolph" }));
      const joined = phone.raw.find((m) => m.type === "joined");
      if (joined?.type !== "joined") throw new Error("Rudolph did not join");
      expect(d.broadcasts).toBe(1);
      expect(h.running().session.players.get(joined.playerId)?.nickname).toBe("Rudolph");
      expect(h.running().playerView(joined.playerId)).toMatchObject({ question: { seq: expect.any(Number) } });
    });
  }
});

describe("Land Grab", () => {
  test("the empty-handed wait starts after the feedback flash of the answer that ran out", () => {
    reachQuestions("land");
    answer("land", "Noel", false);
    answer("land", "Noel", false);
    h.send("Noel", answerMsg("Noel", false));
    expect(h.view<PlayerLandView>("Noel").state).toBe("empty");
    expect(h.view<PlayerLandView>("Noel").emptyRemainingMs).toBe(FEEDBACK_MS + LAND_EMPTY_MS);
    h.ctx.clock.advance(FEEDBACK_MS + LAND_EMPTY_MS - 1);
    expect(h.view<PlayerLandView>("Noel").state).toBe("empty");
    h.ctx.clock.advance(1);
    expect(h.view<PlayerLandView>("Noel").state).toBe("question");
  });
});

describe("Sled Squad", () => {
  test("the boost becomes ready when the feedback flash of the Nth correct answer ends", () => {
    reachQuestions("sled");
    for (let i = 1; i < CORRECT_PER_BOOST; i++) answer("sled", "Noel");
    expect(h.view<PlayerSledView>("Noel").state).toBe("question");
    h.send("Noel", answerMsg("Noel", true));
    expect(h.view<PlayerSledView>("Noel").state).toBe("boost");
    // why: the server takes a boost held 1.5 s from when it became ready.
    h.ctx.clock.advance(FEEDBACK_MS + 1_499);
    h.send("Noel", { type: "sled.boost" });
    expect(h.view<PlayerSledView>("Noel").state).toBe("boost");
    h.ctx.clock.advance(1);
    h.send("Noel", { type: "sled.boost" });
    expect(h.view<PlayerSledView>("Noel").state).not.toBe("boost");
  });
});

describe("Cup of Death", () => {
  // why: rng 0 rolls every player a target of 1 and poisons every drinker, whose auto-picked cup is cup 0.
  test("a correct answer reaching the target makes the player safe, and the quiz ends once everyone is safe", () => {
    reachQuestions("cup");
    answer("cup", "Noel");
    expect(h.view<PlayerCupView>("Noel").me).toMatchObject({ progress: 1, safe: true });
    answer("cup", "Holly");
    expect(h.host<HostCupState>().phase).toBe("quiz");
    // why: the hook ends the quiz with a full change before the session sends the answer's activity; the extra activity only refreshes Ivy's phone.
    expect(answer("cup", "Ivy")).toEqual({ broadcasts: 1, activity: 1, refreshes: 1 });
    expect(h.host<HostCupState>().phase).toBe("reveal");
    expect(h.view<PlayerCupView>("Ivy").question).toBeNull();
  });

  test("a player out of the round still answers, but a correct answer does not progress", () => {
    reachQuestions("cup");
    answer("cup", "Noel");
    answer("cup", "Holly");
    while (h.view<PlayerCupView>("Ivy").me.out === false) h.ctx.clock.advance(500);
    while (h.host<HostCupState>().phase !== "quiz") h.ctx.clock.advance(500);
    const d = answer("cup", "Ivy");
    expect(d).toEqual({ broadcasts: 0, activity: 1, refreshes: 1 });
    expect(h.view<PlayerCupView>("Ivy").me).toMatchObject({ out: true, progress: 0, safe: false });
  });
});

describe("Kingdom Siege", () => {
  const game = () => {
    const g = h.running();
    if (!(g instanceof SiegeGame)) throw new Error("expected Kingdom Siege");
    return g;
  };

  test("each correct answer earns gold, and the wave log counts answered and correct for the period", () => {
    reachQuestions("siege");
    while (game().waveLog.length === 0) h.ctx.clock.advance(500);
    const gold = h.view<PlayerSiegeView>("Noel").gold;
    answer("siege", "Noel", true);
    answer("siege", "Noel", false);
    answer("siege", "Holly", true);
    expect(h.view<PlayerSiegeView>("Noel").gold).toBe(gold + SIEGE_GOLD_PER_CORRECT);
    h.ctx.host.sendMsg({ type: "host.end" });
    // checked: no view shows the wave log; the results sheet reads it.
    expect(game().waveLog[0]).toMatchObject({ answered: 3, correct: 2 });
  });
});

describe("Gift Grab", () => {
  test("joining once the podium is up is refused", () => {
    reachQuestions("gift");
    h.ctx.host.sendMsg({ type: "host.end" });
    expect(h.host<HostGiftState>().phase).toBe("podium");
    const phone = new HubSocket(h.ctx.hub);
    phone.sendMsg({ type: "join", nickname: "Rudolph" });
    expect(phone.raw.find((m) => m.type === "joined")).toBeUndefined();
    expect(phone.raw).toContainEqual({ type: "error", message: "This game has finished accepting players" });
  });

  test("joining while the last bonus rounds finish is refused", () => {
    h.start("gift", { minutes: 3 });
    h.ctx.clock.advance(3_000 + 170_000);
    for (let i = 0; i < 5; i++) answer("gift", "Noel");
    h.ctx.clock.advance(5_000);
    expect(h.host<HostGiftState>().phase).toBe("finishing");
    const phone = new HubSocket(h.ctx.hub);
    phone.sendMsg({ type: "join", nickname: "Rudolph" });
    expect(phone.raw.find((m) => m.type === "joined")).toBeUndefined();
    expect(phone.raw).toContainEqual({ type: "error", message: "This game has finished accepting players" });
  });
});

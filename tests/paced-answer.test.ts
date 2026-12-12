import { describe, expect, spyOn, test } from "bun:test";
import { INTRO_MS } from "../src/server/game/paced-session.ts";
import type { ClientMsg } from "../src/shared/protocol.ts";
import { departureHub } from "./departure-harness.ts";

// why: the Paced answer in all four Paced modes, at the hub seam (counterpart of streamed-answer.test.ts).

const h = departureHub();

const PACED = ["classic", "racer", "duel", "memory"] as const;
type Paced = (typeof PACED)[number];

interface Delivery {
  broadcasts: number;
  activity: number;
  refreshes: number;
}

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

function openQuestion(mode: Paced): number {
  h.start(mode);
  if (mode === "racer") {
    h.ctx.host.sendMsg({ type: "host.next" });
  } else {
    h.ctx.clock.advance(INTRO_MS);
  }
  const view = h.host<{ phase: string; question: { index: number } | null }>();
  expect(view.phase).toBe("open");
  return view.question!.index;
}

function answerMsg(index: number, option = 0): ClientMsg {
  return { type: "paced.answer", index, option };
}

describe("the Paced answer in every Paced mode", () => {
  for (const mode of PACED) {
    test(`${mode}: an accepted answer sends activity for the answerer`, () => {
      const index = openQuestion(mode);
      const d = deliveryDuring(() => h.send("Noel", answerMsg(index, 0)));
      expect(d).toEqual({ broadcasts: 0, activity: 1, refreshes: 1 });
    });

    test(`${mode}: a duplicate or wrong-index answer is refused and the phone is told to resend`, () => {
      const index = openQuestion(mode);
      expect(deliveryDuring(() => h.send("Noel", answerMsg(index + 99, 0)))).toEqual({ broadcasts: 0, activity: 0, refreshes: 1 });
      h.send("Noel", answerMsg(index, 0));
      expect(deliveryDuring(() => h.send("Noel", answerMsg(index, 1)))).toEqual({ broadcasts: 0, activity: 0, refreshes: 1 });
    });

    test(`${mode}: an answer once the podium is up is refused and the phone is told to resend`, () => {
      const index = openQuestion(mode);
      h.ctx.host.sendMsg({ type: "host.end" });
      expect(h.host<{ phase: string }>().phase).toBe("podium");
      expect(deliveryDuring(() => h.send("Noel", answerMsg(index, 0)))).toEqual({ broadcasts: 0, activity: 0, refreshes: 1 });
    });

    test(`${mode}: the last asked player's answer closes the question early with one broadcast`, () => {
      const index = openQuestion(mode);
      h.send("Noel", answerMsg(index, 0));
      h.send("Holly", answerMsg(index, 0));
      const d = deliveryDuring(() => h.send("Ivy", answerMsg(index, 0)));
      expect(d).toEqual({ broadcasts: 1, activity: 0, refreshes: 0 });
      expect(h.host<{ phase: string }>().phase).toBe("reveal");
    });
  }
});

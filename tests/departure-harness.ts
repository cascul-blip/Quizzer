import { afterEach, beforeEach, spyOn } from "bun:test";
import { Lobby } from "../src/server/game/lobby.ts";
import { QuizStore } from "../src/server/quiz/store.ts";
import type { GameHub } from "../src/server/ws.ts";
import type { GameMode } from "../src/shared/mode-entries.ts";
import type { ClientMsg, HostView, PlayerView } from "../src/shared/protocol.ts";
import { FakeClock, tempDir } from "./helpers.ts";
import { fakeHub, HubSocket } from "./hub-harness.ts";

export const NICKNAMES = ["Noel", "Holly", "Ivy"] as const;
export type Nickname = (typeof NICKNAMES)[number];
export type Reason = "kicked" | "away";

interface Seat {
  phone: HubSocket;
  id: string;
}

/** why: registers beforeEach/afterEach hooks, so call it at the top level of a test file. */
export function departureHub() {
  let data: ReturnType<typeof tempDir>;
  const ctx = {} as { clock: FakeClock; hub: GameHub; host: HubSocket; quizId: string; seats: Map<Nickname, Seat> };

  beforeEach(async () => {
    data = tempDir();
    const store = new QuizStore(data.dir);
    const quiz = await store.create({
      title: "Departures",
      questions: [
        { type: "true_false", text: "One", correct: [0] },
        { type: "true_false", text: "Two", correct: [1] },
        { type: "true_false", text: "Three", correct: [0] },
      ],
    });
    ctx.quizId = quiz.id;
    ctx.clock = new FakeClock();
    ctx.hub = fakeHub(store, ctx.clock, 4321, () => 0);
    ctx.host = new HubSocket(ctx.hub, { admin: true, role: "host" });
    ctx.host.sendMsg({ type: "host.hello" });
    ctx.seats = new Map();
  });

  afterEach(() => {
    ctx.host.sendMsg({ type: "host.close" });
    data.cleanup();
  });

  function running() {
    const game = ctx.hub.game;
    if (!game || game instanceof Lobby) throw new Error("expected a running game");
    return game;
  }

  function start(mode: GameMode, settings?: Record<string, unknown>, nicknames: readonly Nickname[] = NICKNAMES) {
    ctx.host.sendMsg({ type: "host.open", quizId: ctx.quizId });
    ctx.host.sendMsg({ type: "host.setMode", mode } as ClientMsg);
    if (settings) ctx.host.sendMsg({ type: "host.setModeSettings", mode, settings } as ClientMsg);
    for (const nickname of nicknames) {
      const phone = new HubSocket(ctx.hub);
      phone.sendMsg({ type: "join", nickname });
      const joined = phone.raw.find((m) => m.type === "joined");
      if (joined?.type !== "joined") throw new Error(`${nickname} did not join`);
      ctx.seats.set(nickname, { phone, id: joined.playerId });
    }
    ctx.host.sendMsg({ type: "host.start", pacing: "manual" });
    const error = ctx.host.raw.find((m) => m.type === "error");
    if (error) throw new Error(JSON.stringify(error));
    return running();
  }

  const id = (n: Nickname) => ctx.seats.get(n)!.id;
  const phone = (n: Nickname) => ctx.seats.get(n)!.phone;
  const send = (n: Nickname, msg: ClientMsg) => phone(n).sendMsg(msg);
  const host = <V = HostView>() => ctx.hub.hostView() as V;
  const view = <V = PlayerView>(n: Nickname) => running().playerView(id(n)) as V;

  /** why: counts the broadcasts the game asks for; the hub merges them into one delivery, so phones can't see the count. */
  function depart(n: Nickname, reason: Reason): number {
    // checked: views is the hub's private ViewDelivery; every game change broadcast goes through scheduleBroadcast.
    const views = (ctx.hub as unknown as { views: { scheduleBroadcast(): void } }).views;
    const spy = spyOn(views, "scheduleBroadcast");
    try {
      if (reason === "kicked") ctx.host.sendMsg({ type: "host.kick", playerId: id(n) });
      else phone(n).close();
      return spy.mock.calls.length;
    } finally {
      spy.mockRestore();
    }
  }

  function reconnect(token: string): HubSocket {
    const socket = new HubSocket(ctx.hub);
    socket.sendMsg({ type: "resume", token });
    const seat = [...ctx.seats.entries()].find(([, s]) => running().session.players.get(s.id)?.token === token);
    if (seat) seat[1].phone = socket;
    return socket;
  }

  return { ctx, running, start, id, phone, send, host, view, depart, reconnect };
}

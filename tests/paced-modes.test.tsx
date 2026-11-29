import { afterAll, describe, expect, mock, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { QuizStore } from "../src/server/quiz/store.ts";
import type { HostMsg, HostView } from "../src/shared/protocol.ts";
import { FakeClock, tempDir } from "./helpers.ts";
import { fakeHub, HubSocket } from "./hub-harness.ts";
import { usePhoneDom } from "./phone-dom.ts";

const played: string[] = [];
const realSounds = { ...(await import("../src/client/shared/sounds.ts")) };
mock.module("../src/client/shared/sounds.ts", () => ({ ...realSounds, play: (sfx: string) => void played.push(sfx) }));
const { stageOf } = await import("../src/client/host/modes.tsx");

const PACED = ["classic", "memory", "racer", "duel"] as const;
const dom = usePhoneDom();
const data = tempDir();
afterAll(() => data.cleanup());

describe("Paced host modes from lobby to podium", () => {
  for (const mode of PACED) {
    test(`${mode} plays from the lobby to the Podium screen through the Paced stage`, async () => {
      const store = new QuizStore(data.dir);
      const quiz = await store.create({
        title: "Loop quiz",
        questions: [
          { type: "true_false", text: "One", correct: [0] },
          { type: "true_false", text: "Two", correct: [1] },
        ],
      });
      const hub = fakeHub(store, new FakeClock());
      const host = new HubSocket(hub, { admin: true, role: "host" });
      host.sendMsg({ type: "host.hello" });
      host.sendMsg({ type: "host.open", quizId: quiz.id });
      host.sendMsg({ type: "host.setMode", mode });
      for (const nickname of ["Noel", "Holly"]) new HubSocket(hub).sendMsg({ type: "join", nickname });
      host.sendMsg({ type: "host.start", pacing: "manual" });
      const send = (m: HostMsg) => host.sendMsg(m);
      const show = (view: HostView, enteredFromLobby: boolean) => {
        const Stage = stageOf(view as Parameters<typeof stageOf>[0]) as (p: {
          view: HostView;
          send: (m: HostMsg) => void;
          enteredFromLobby: boolean;
        }) => preact.JSX.Element;
        act(() => render(<Stage view={view} send={send} enteredFromLobby={enteredFromLobby} />, dom.root));
      };

      const playing = await host.hostState((v) => v.kind === mode);
      show(playing.view, true);
      expect(dom.root.querySelector(".stage > .topbar .title")?.textContent).toBe("Loop quiz");

      const previous = globalThis.confirm;
      globalThis.confirm = () => true;
      try {
        const end = [...dom.root.querySelectorAll("button")].find((b) => b.textContent === "End game")!;
        act(() => end.click());
      } finally {
        globalThis.confirm = previous;
      }
      const podium = await host.hostState((v) => v.kind === mode && "phase" in v && v.phase === "podium");
      show(podium.view, false);
      const buttons = [...dom.root.querySelectorAll(".stage footer.controls button")].map((b) => b.textContent);
      expect(buttons.slice(-2)).toEqual(["↻ Play again", "Done"]);
      expect(dom.root.querySelector(".pacing-toggle")).toBeNull();
      host.sendMsg({ type: "host.close" });
    });
  }
});

describe("Paced host modes sound the start on entry from the lobby", () => {
  for (const [mode, expected] of [
    ["classic", true],
    ["memory", true],
    ["racer", false],
    ["duel", false],
  ] as const) {
    test(`${mode} ${expected ? "sounds" : "does not sound"} the start on its first render from the lobby`, async () => {
      const store = new QuizStore(data.dir);
      const quiz = await store.create({ title: "Start quiz", questions: [{ type: "true_false", text: "One", correct: [0] }] });
      const hub = fakeHub(store, new FakeClock());
      const host = new HubSocket(hub, { admin: true, role: "host" });
      host.sendMsg({ type: "host.hello" });
      host.sendMsg({ type: "host.open", quizId: quiz.id });
      host.sendMsg({ type: "host.setMode", mode });
      for (const nickname of ["Noel", "Holly"]) new HubSocket(hub).sendMsg({ type: "join", nickname });
      host.sendMsg({ type: "host.start", pacing: "manual" });
      const playing = await host.hostState((v) => v.kind === mode);
      const Stage = stageOf(playing.view as Parameters<typeof stageOf>[0]) as (p: {
        view: HostView;
        send: (m: HostMsg) => void;
        enteredFromLobby: boolean;
      }) => preact.JSX.Element;
      act(() => render(null, dom.root));
      played.length = 0;
      act(() => render(<Stage view={playing.view} send={(msg) => host.sendMsg(msg)} enteredFromLobby={true} />, dom.root));
      expect(played.includes("start")).toBe(expected);
      host.sendMsg({ type: "host.close" });
    });
  }
});

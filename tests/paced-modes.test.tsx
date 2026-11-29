import { afterAll, describe, expect, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { stageOf } from "../src/client/host/modes.tsx";
import { QuizStore } from "../src/server/quiz/store.ts";
import type { HostMsg, HostView } from "../src/shared/protocol.ts";
import { FakeClock, tempDir } from "./helpers.ts";
import { fakeHub, HubSocket } from "./hub-harness.ts";
import { usePhoneDom } from "./phone-dom.ts";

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

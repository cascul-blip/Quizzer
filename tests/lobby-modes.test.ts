import { describe, expect, mock, test } from "bun:test";
import type { ComponentChildren, FunctionComponent } from "preact";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { LobbyStage } from "../src/client/host/lobby.tsx";
import type { LobbySettingsProps } from "../src/client/host/lobby-modes.tsx";
import { HOST_MODES, lobbyEntryOf } from "../src/client/host/modes.tsx";
import { Lobby } from "../src/server/game/lobby.ts";
import { MODES } from "../src/server/game/modes.ts";
import { keysOf } from "../src/shared/keys-of.ts";
import type { GameMode } from "../src/shared/mode-entries.ts";
import { SHARED_MODES } from "../src/shared/mode-entries.ts";
import type { HostMsg } from "../src/shared/protocol.ts";
import { audioRef } from "./audio-fixture.ts";
import { sampleQuiz } from "./helpers.ts";
import { usePhoneDom } from "./phone-dom.ts";

const dom = usePhoneDom();

function containsInChildren(tree: ComponentChildren, node: unknown): boolean {
  if (tree === node) return true;
  if (Array.isArray(tree)) return tree.some((child) => containsInChildren(child, node));
  if (tree && typeof tree === "object" && "props" in tree) return containsInChildren((tree.props as { children?: ComponentChildren }).children, node);
  return false;
}

describe("Lobby mode entries", () => {
  test("projector mode entries preserve the Game mode menu order", () => {
    expect(Object.keys(HOST_MODES)).toEqual([
      "classic",
      "tower",
      "sled",
      "fight",
      "robot",
      "land",
      "racer",
      "gift",
      "cup",
      "siege",
      "duel",
      "memory",
      "battleship",
    ]);
  });

  for (const mode of keysOf(HOST_MODES)) {
    test.if(SHARED_MODES[mode].flags.paced)(`${SHARED_MODES[mode].name}'s settings panel places the shared rows`, () => {
      const rows = h("span", { class: "shared-rows" });
      const Settings = lobbyEntryOf(mode).Settings as FunctionComponent<LobbySettingsProps<GameMode>>;
      expect(containsInChildren(Settings({ settings: MODES[mode].defaultSettings, send: () => {}, children: rows }), rows)).toBe(true);
    });
  }
});

test("the Audio-only quiz lobby disables Start and its shortcuts in a Streamed game mode", () => {
  const lobby = new Lobby(
    sampleQuiz({ questions: [{ id: "a", type: "audio", text: "Listen", audio: audioRef, timeLimitSec: 14, options: ["A", "B"], correct: [0] }] }),
  );
  lobby.join("Ann");
  const send = mock((_message: HostMsg) => {});
  const join = { url: "http://localhost:3000/", qrSvg: "", address: "localhost", addresses: [], port: 3000 };
  const show = () => act(() => render(h(LobbyStage, { view: { ...lobby.hostView(), join }, send }), dom.root));
  const start = () => dom.root.querySelector<HTMLButtonElement>("button.start")!;
  const key = (key: string) => act(() => void window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true })));

  lobby.setMode("tower");
  show();
  expect(start().disabled).toBe(true);
  expect(dom.root.querySelector('[role="status"]')?.textContent).toContain("Choose a Paced game mode to start.");
  key(" ");
  key("ArrowRight");
  expect(send).not.toHaveBeenCalled();

  lobby.setMode("classic");
  show();
  expect(start().disabled).toBe(false);
  expect(dom.root.querySelector('[role="status"]')).toBeNull();
  act(() => start().click());
  key(" ");
  key("ArrowRight");
  expect(send.mock.calls).toEqual(Array.from({ length: 3 }, () => [{ type: "host.start", pacing: "manual" }]));
});

test("a mixed quiz lobby shows the playable and skipped question counts for a Streamed game mode", () => {
  const quiz = sampleQuiz();
  const lobby = new Lobby({
    ...quiz,
    questions: [{ id: "a", type: "audio", text: "Listen", audio: audioRef, timeLimitSec: 14, options: ["A", "B"], correct: [0] }, quiz.questions[0]!],
  });
  lobby.join("Ann");
  const join = { url: "http://localhost:3000/", qrSvg: "", address: "localhost", addresses: [], port: 3000 };
  const send = mock((_message: HostMsg) => {});
  const show = () => act(() => render(h(LobbyStage, { view: { ...lobby.hostView(), join }, send }), dom.root));
  const status = () => dom.root.querySelector('[role="status"]')?.textContent;

  lobby.setMode("tower");
  show();
  const start = dom.root.querySelector<HTMLButtonElement>("button.start")!;
  expect(start.disabled).toBe(false);
  expect(status()).toBe("1 Audio question will be skipped in this mode.");
  expect(dom.root.querySelector(".hint")?.textContent).toStartWith("1 question ·");
  act(() => start.click());
  expect(send.mock.calls).toEqual([[{ type: "host.start", pacing: "manual" }]]);

  lobby.setMode("classic");
  show();
  expect(status()).toBeUndefined();
  expect(dom.root.querySelector(".hint")?.textContent).toStartWith("2 questions ·");
});

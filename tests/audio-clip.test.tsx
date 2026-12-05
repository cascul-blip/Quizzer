import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { render } from "preact";
import { act } from "preact/test-utils";
import { AudioClip } from "../src/client/host/audio-clip.tsx";
import { PacedQuestionBody, PacedQuestionScreen } from "../src/client/host/paced-question.tsx";
import { PacedQuestionAnswering } from "../src/client/player/paced-question.tsx";
import { StreamQuestion } from "../src/client/player/stream-question.tsx";
import { music } from "../src/client/shared/music/index.ts";
import { isMuted, setMuted } from "../src/client/shared/sounds.ts";
import type { QuestionView } from "../src/shared/mode-views.ts";
import { audioRef } from "./audio-fixture.ts";
import { usePhoneDom } from "./phone-dom.ts";

const dom = usePhoneDom();
const initialMute = isMuted();
afterEach(() => setMuted(initialMute));
const question: QuestionView = {
  type: "audio",
  audio: audioRef,
  index: 0,
  total: 2,
  text: "What do you hear?",
  options: ["Flute", "Piano"],
  remainingMs: 14_000,
  timeLimitSec: 14,
};

function prepareMedia() {
  const prototype = dom.window.HTMLMediaElement.prototype;
  const play = spyOn(prototype, "play").mockResolvedValue(undefined);
  const pause = spyOn(prototype, "pause").mockImplementation(() => {});
  return { play, pause };
}

function mediaEvent(type: "ended" | "error" | "pause" | "playing" | "waiting") {
  act(() => {
    dom.root.querySelector("audio")!.dispatchEvent(new Event(type));
  });
}

function clickPlay() {
  act(() => dom.root.querySelector<HTMLButtonElement>(".audio-clip button")!.click());
}

describe("Audio clip", () => {
  test("starts the automatic replay three seconds after the first play finishes and stops after it", () => {
    const { play } = prepareMedia();
    const musicDucking = spyOn(music, "setClipPlaying");
    act(() => render(<AudioClip audio={audioRef} />, dom.root));
    expect(play).toHaveBeenCalledTimes(1);
    expect(musicDucking).not.toHaveBeenCalledWith(true);
    mediaEvent("playing");
    expect(musicDucking).toHaveBeenLastCalledWith(true);
    dom.advance(4500);
    expect(play).toHaveBeenCalledTimes(1);
    mediaEvent("ended");
    expect(dom.root.textContent).toContain("Replaying in 3 seconds");
    dom.advance(2999);
    expect(play).toHaveBeenCalledTimes(1);
    expect(musicDucking).toHaveBeenLastCalledWith(false);
    dom.advance(1);
    expect(play).toHaveBeenCalledTimes(2);
    expect(musicDucking).toHaveBeenLastCalledWith(false);
    mediaEvent("playing");
    expect(musicDucking).toHaveBeenLastCalledWith(true);
    mediaEvent("ended");
    dom.advance(3000);
    expect(play).toHaveBeenCalledTimes(2);
    expect(musicDucking).toHaveBeenLastCalledWith(false);
    expect(dom.root.textContent).toContain("Replay audio");
    clickPlay();
    expect(play).toHaveBeenCalledTimes(3);
    mediaEvent("ended");
    dom.advance(3000);
    expect(play).toHaveBeenCalledTimes(3);
  });

  test("offers a Play button after autoplay rejects, then allows one automatic replay", async () => {
    const { play } = prepareMedia();
    const musicDucking = spyOn(music, "setClipPlaying");
    play.mockRejectedValueOnce(new Error("Autoplay blocked"));
    const view = { players: [], answeredCount: 0, answerCounts: null, correct: null, pacing: "manual" as const };
    await act(async () => render(<PacedQuestionScreen question={question} view={{ ...view, phase: "open" }} send={() => {}} nextLabel="Next" />, dom.root));
    expect(play).toHaveBeenCalledTimes(1);
    expect(dom.root.querySelector(".audio-clip button")?.textContent).toBe("Play audio");
    expect(dom.root.querySelector('[role="status"]')?.textContent).toBe("Press play to listen.");
    expect(musicDucking).not.toHaveBeenCalledWith(true);
    clickPlay();
    expect(play).toHaveBeenCalledTimes(2);
    mediaEvent("ended");
    dom.advance(3000);
    expect(play).toHaveBeenCalledTimes(3);
  });

  test("retrying a failed automatic replay does not schedule a third play", () => {
    const { play } = prepareMedia();
    const musicDucking = spyOn(music, "setClipPlaying");
    act(() => render(<AudioClip audio={audioRef} />, dom.root));
    mediaEvent("ended");
    dom.advance(3000);
    expect(play).toHaveBeenCalledTimes(2);
    mediaEvent("playing");
    mediaEvent("error");
    expect(musicDucking).toHaveBeenLastCalledWith(false);
    expect(dom.root.textContent).toContain("Audio unavailable");
    clickPlay();
    expect(play).toHaveBeenCalledTimes(3);
    mediaEvent("ended");
    dom.advance(3000);
    expect(play).toHaveBeenCalledTimes(3);
  });

  test("reveal cancels the replay and the next question can autoplay the same clip", () => {
    const { play, pause } = prepareMedia();
    const musicDucking = spyOn(music, "setClipPlaying");
    const show = (phase: "intro" | "open" | "reveal", index: number) =>
      act(() => render(<PacedQuestionBody question={{ ...question, index }} phase={phase} secs={14} />, dom.root));
    show("intro", 0);
    expect(play).toHaveBeenCalledTimes(0);
    show("open", 0);
    expect(play).toHaveBeenCalledTimes(1);
    mediaEvent("ended");
    show("reveal", 0);
    expect(pause).toHaveBeenCalledTimes(1);
    expect(dom.root.querySelector("audio")).toBeNull();
    dom.advance(3000);
    expect(play).toHaveBeenCalledTimes(1);
    show("open", 1);
    expect(play).toHaveBeenCalledTimes(2);
    mediaEvent("playing");
    act(() => render(null, dom.root));
    expect(pause).toHaveBeenCalledTimes(2);
    expect(musicDucking).toHaveBeenLastCalledWith(false);
  });

  test("waiting and pausing restore music until the clip plays again", () => {
    prepareMedia();
    const musicDucking = spyOn(music, "setClipPlaying");
    act(() => render(<AudioClip audio={audioRef} />, dom.root));
    for (const event of ["waiting", "pause"] as const) {
      mediaEvent("playing");
      expect(musicDucking).toHaveBeenLastCalledWith(true);
      mediaEvent(event);
      expect(musicDucking).toHaveBeenLastCalledWith(false);
    }
    mediaEvent("playing");
    expect(musicDucking).toHaveBeenLastCalledWith(true);
    expect(dom.root.querySelector<HTMLButtonElement>(".audio-clip button")?.disabled).toBe(true);
  });

  test("a paused clip resumes at the same time and keeps its replay", () => {
    const { play } = prepareMedia();
    act(() => render(<AudioClip audio={audioRef} />, dom.root));
    const audio = dom.root.querySelector("audio")!;
    mediaEvent("playing");
    audio.currentTime = 1;
    mediaEvent("pause");
    expect(dom.root.querySelector(".audio-clip button")?.textContent).toBe("Resume audio");
    clickPlay();
    expect(play).toHaveBeenCalledTimes(2);
    expect(audio.currentTime).toBe(1);
    mediaEvent("ended");
    dom.advance(3000);
    expect(play).toHaveBeenCalledTimes(3);
    expect(audio.currentTime).toBe(0);
    mediaEvent("ended");
    dom.advance(3000);
    expect(play).toHaveBeenCalledTimes(3);
  });

  test("the Audio clip follows projector mute changes", () => {
    prepareMedia();
    setMuted(true);
    act(() => render(<AudioClip audio={audioRef} />, dom.root));
    const audio = dom.root.querySelector("audio")!;
    expect(audio.muted).toBe(true);
    setMuted(false);
    expect(audio.muted).toBe(false);
    setMuted(true);
    expect(audio.muted).toBe(true);
  });

  test("a Paced phone offers answers without playing the clip", () => {
    const { play } = prepareMedia();
    act(() => render(<PacedQuestionAnswering question={question} view={{ myChoice: null, myText: null }} submit={() => {}} />, dom.root));
    expect(dom.root.querySelector("audio")).toBeNull();
    expect(dom.root.querySelectorAll(".answer")).toHaveLength(2);
    expect(play).toHaveBeenCalledTimes(0);
  });

  test("a Streamed phone ignores a clip reference in a question view", () => {
    const { play } = prepareMedia();
    const submit = mock((_seq: number, _option: number, _text?: string) => {});
    act(() => render(<StreamQuestion question={{ ...question, seq: 1 }} onAnswer={submit} />, dom.root));
    expect(dom.root.querySelector("audio")).toBeNull();
    expect(dom.root.querySelectorAll(".answer")).toHaveLength(2);
    act(() => dom.root.querySelector<HTMLButtonElement>(".answer")!.click());
    expect(submit).toHaveBeenCalledWith(1, 0, undefined);
    expect(play).not.toHaveBeenCalled();
  });
});

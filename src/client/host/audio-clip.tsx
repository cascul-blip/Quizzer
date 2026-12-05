import { useLayoutEffect, useRef, useState } from "preact/hooks";
import type { AudioRef } from "../../shared/quiz-constants.ts";
import { AUDIO_REPLAY_GAP_MS } from "../../shared/quiz-constants.ts";
import { music } from "../shared/music/index.ts";
import { isMuted, onMuteChange } from "../shared/sounds.ts";

type Play = "first" | "automatic" | "manual";
type Playback = { phase: "ready" | "gap" | "finished" } | { phase: "playing" | "paused" | "blocked" | "unavailable"; play: Play };

export function AudioClip({ audio }: { audio: AudioRef }) {
  const element = useRef<HTMLAudioElement>(null);
  const playClip = useRef<() => void>(() => {});
  const [playback, setPlayback] = useState<Playback>({ phase: "ready" });
  useLayoutEffect(() => {
    const clip = element.current!;
    clip.src = `/${audio}`;
    let state: Playback = { phase: "ready" };
    setPlayback(state);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let attempt = 0;
    const enter = (next: Playback) => {
      state = next;
      setPlayback(next);
    };
    const playing = () => {
      if (state.phase === "paused") enter({ phase: "playing", play: state.play });
      if (state.phase === "playing") music.setClipPlaying(true);
    };
    const stopDucking = () => music.setClipPlaying(false);
    const paused = () => {
      stopDucking();
      if (!clip.ended && state.phase === "playing") enter({ phase: "paused", play: state.play });
    };
    const start = (play: Play, resume = false) => {
      const currentAttempt = ++attempt;
      if (!resume) clip.currentTime = 0;
      enter({ phase: "playing", play });
      void clip.play().catch(() => {
        if (!disposed && attempt === currentAttempt && state.phase === "playing") {
          stopDucking();
          enter({ phase: clip.error ? "unavailable" : "blocked", play });
        }
      });
    };
    const ended = () => {
      stopDucking();
      if (state.phase !== "playing") return;
      if (state.play === "first") {
        enter({ phase: "gap" });
        timer = setTimeout(() => start("automatic"), AUDIO_REPLAY_GAP_MS);
      } else {
        enter({ phase: "finished" });
      }
    };
    const failed = () => {
      stopDucking();
      clearTimeout(timer);
      const play = "play" in state ? state.play : state.phase === "gap" ? "automatic" : state.phase === "finished" ? "manual" : "first";
      enter({ phase: "unavailable", play });
    };
    const syncMute = () => {
      clip.muted = isMuted();
    };
    syncMute();
    const unsubscribe = onMuteChange(syncMute);
    clip.addEventListener("playing", playing);
    clip.addEventListener("waiting", stopDucking);
    clip.addEventListener("pause", paused);
    clip.addEventListener("ended", ended);
    clip.addEventListener("error", failed);
    playClip.current = () => {
      if (state.phase === "playing" || state.phase === "gap") return;
      if (state.phase === "unavailable") clip.load();
      start("play" in state ? state.play : state.phase === "finished" ? "manual" : "first", state.phase === "paused" || state.phase === "blocked");
    };
    start("first");
    return () => {
      disposed = true;
      clearTimeout(timer);
      unsubscribe();
      clip.removeEventListener("playing", playing);
      clip.removeEventListener("waiting", stopDucking);
      clip.removeEventListener("pause", paused);
      clip.removeEventListener("ended", ended);
      clip.removeEventListener("error", failed);
      clip.pause();
      clip.removeAttribute("src");
      clip.load();
      stopDucking();
    };
  }, [audio]);

  const label =
    playback.phase === "playing"
      ? "Playing audio…"
      : playback.phase === "gap"
        ? "Replaying in 3 seconds…"
        : playback.phase === "paused"
          ? "Resume audio"
          : playback.phase === "finished" || ("play" in playback && playback.play !== "first")
            ? "Replay audio"
            : "Play audio";
  return (
    <div class="audio-clip">
      <audio hidden ref={element} preload="auto" />
      <button
        class="btn"
        type="button"
        disabled={playback.phase === "playing" || playback.phase === "gap"}
        onClick={() => playClip.current()}
        onKeyDown={(event) => {
          if (event.key === " ") event.stopPropagation();
        }}
      >
        {label}
      </button>
      <span role="status">
        {playback.phase === "unavailable" ? "Audio unavailable. Try playing it again." : playback.phase === "blocked" ? "Press play to listen." : ""}
      </span>
    </div>
  );
}

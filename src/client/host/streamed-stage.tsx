import type { ComponentChildren, JSX } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { JoinInfo } from "../../shared/protocol.ts";
import type { Sfx } from "../shared/sounds.ts";
import { play as playSound } from "../shared/sounds.ts";
import { useCountdown } from "../shared/ui.tsx";
import type { Send } from "./common.tsx";
import { ScreenControls, useFullscreenKey } from "./common.tsx";

export type StreamedStageView = {
  quiz: { title: string };
  phase: string;
  remainingMs: number;
  playerCount: number;
  join?: JoinInfo;
};

const DEFAULT_CONFIRM = "End the game now and show the final results?";
const enteringPodium = (_prev: string, next: string) => next === "podium";

export function StreamedStage({
  view,
  send,
  pill,
  board,
  podium,
  countdownText,
  confirmText = DEFAULT_CONFIRM,
  fanfare = enteringPodium,
  countdownKey = view.phase,
  headerExtras,
  clockMs,
  voice = false,
  stageClass = "",
  boardClass,
  boardStyle,
  play = playSound,
  confirm = (text: string) => window.confirm(text),
}: {
  view: StreamedStageView;
  send: Send;
  pill: ComponentChildren;
  board: ComponentChildren;
  podium: ComponentChildren;
  countdownText: ComponentChildren;
  confirmText?: string;
  fanfare?: (prev: string, next: string) => boolean;
  countdownKey?: string;
  headerExtras?: ComponentChildren;
  clockMs?: number;
  voice?: boolean;
  stageClass?: string;
  boardClass?: string;
  boardStyle?: JSX.CSSProperties;
  play?: (sfx: Sfx) => void;
  confirm?: (text: string) => boolean;
}) {
  useFullscreenKey();
  const secs = useCountdown(view.remainingMs, countdownKey);

  const prevPhase = useRef(view.phase);
  useEffect(() => {
    const prev = prevPhase.current;
    if (view.phase === prev) return;
    prevPhase.current = view.phase;
    if (view.phase === "playing") play("start");
    if (fanfare(prev, view.phase)) play("fanfare");
  }, [view.phase]);

  const onPodium = view.phase === "podium";
  return (
    <div class={`stage ${stageClass}`}>
      <header class="topbar">
        <div class="title">{view.quiz.title}</div>
        <div class="pill">{pill}</div>
        <div class="spacer" />
        {headerExtras}
        <div class="spacer" />
        <div class="pill">👥 {view.playerCount}</div>
        <ScreenControls voice={voice} join={view.join} />
        {!onPodium && (
          <button class="btn ghost small" onClick={() => confirm(confirmText) && send({ type: "host.end" })}>
            End game
          </button>
        )}
      </header>
      {clockMs !== undefined && <ClockTicks clockMs={clockMs} clockKey={countdownKey} play={play} />}
      {onPodium ? (
        podium
      ) : (
        <main class={boardClass} style={boardStyle}>
          {board}
          {view.phase === "countdown" && (
            <div class="countdown-overlay">
              <div class="countdown-label">{countdownText}</div>
              <div class="countdown-num" key={secs}>
                {Math.max(1, secs)}
              </div>
            </div>
          )}
        </main>
      )}
    </div>
  );
}

function ClockTicks({ clockMs, clockKey, play }: { clockMs: number; clockKey: string; play: (sfx: Sfx) => void }) {
  const secs = useCountdown(clockMs, clockKey);
  const lastTick = useRef(-1);
  useEffect(() => {
    if (secs === lastTick.current) return;
    lastTick.current = secs;
    if (secs > 0 && secs <= 10) play(secs <= 3 ? "tickHigh" : "tick");
  }, [secs]);
  return null;
}

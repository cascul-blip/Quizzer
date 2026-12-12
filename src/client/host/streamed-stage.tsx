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
  playerCount: number;
  join?: JoinInfo;
} & ({ remainingMs: number } | { phaseRemainingMs: number });

const DEFAULT_CONFIRM = "End the game now and show the final results?";
const enteringPodium = (_prev: string, next: string) => next === "podium";
const enteringPlay = (_prev: string, next: string) => next === "playing";

/** why: eight modes share these props, so their contract is spelled out here.
 * The projector frame shared by the streamed host modes: topbar, countdown overlay, podium swap, phase sounds and clock ticks.
 *
 * - pill / headerExtras: the mode name and any mode-specific topbar pills.
 * - players: replaces the default 👥 player-count pill (for example "connected / total").
 * - start / fanfare: predicates over (previous phase, new phase) that decide when "start" and "fanfare" play.
 * - countdownKey: restarts the countdown when it changes (for example per round or level).
 * - clockMs: the remaining time of a timed phase; the stage ticks in its last 10 seconds.
 * - voice: shows the announcer voice toggle, for modes that speak.
 * - stageClass: extra classes on the outer .stage element, for mode theming.
 * - boardClass / boardStyle: class and inline style of the <main> that holds the board and countdown overlay.
 */
export function StreamedStage({
  view,
  send,
  pill,
  board,
  podium,
  countdownText,
  confirmText = DEFAULT_CONFIRM,
  start = enteringPlay,
  fanfare = enteringPodium,
  countdownKey = view.phase,
  headerExtras,
  players,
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
  start?: (prev: string, next: string) => boolean;
  fanfare?: (prev: string, next: string) => boolean;
  countdownKey?: string;
  headerExtras?: ComponentChildren;
  players?: ComponentChildren;
  clockMs?: number;
  voice?: boolean;
  stageClass?: string;
  boardClass?: string;
  boardStyle?: JSX.CSSProperties;
  play?: (sfx: Sfx) => void;
  confirm?: (text: string) => boolean;
}) {
  useFullscreenKey();
  const remainingMs = "remainingMs" in view ? view.remainingMs : view.phaseRemainingMs;
  const secs = useCountdown(remainingMs, countdownKey);

  const prevPhase = useRef(view.phase);
  useEffect(() => {
    const prev = prevPhase.current;
    if (view.phase === prev) return;
    prevPhase.current = view.phase;
    if (start(prev, view.phase)) play("start");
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
        {players ?? <div class="pill">👥 {view.playerCount}</div>}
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

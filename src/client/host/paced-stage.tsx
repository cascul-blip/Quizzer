import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { Pacing } from "../../shared/mode-views.ts";
import type { JoinInfo } from "../../shared/protocol.ts";
import { play } from "../shared/sounds.ts";
import type { Send } from "./common.tsx";
import { ScreenControls, useFullscreenKey } from "./common.tsx";

const DEFAULT_START_PHASES = ["intro"];

export function PacedStage({
  phase,
  enteredFromLobby,
  startPhases = DEFAULT_START_PHASES,
  startOnEntry = true,
  class: className,
  title,
  modeLabel,
  progressLabel,
  beforePacing,
  players,
  join,
  pacing,
  autoAdvanceTitle,
  canAdvance = true,
  canSkip,
  ignoreButtons = false,
  send,
  podium,
  children,
}: {
  phase: string;
  enteredFromLobby: boolean;
  startPhases?: string[];
  startOnEntry?: boolean;
  class?: string;
  title: string;
  modeLabel?: string;
  progressLabel?: string;
  beforePacing?: ComponentChildren;
  players: { connected: boolean }[];
  join: JoinInfo;
  pacing: Pacing;
  autoAdvanceTitle: string;
  canAdvance?: boolean;
  canSkip: boolean;
  ignoreButtons?: boolean;
  send: Send;
  podium: ComponentChildren;
  children?: ComponentChildren;
}) {
  const prevPhase = useRef<string | null>(null);
  useEffect(() => {
    const p = prevPhase.current;
    prevPhase.current = phase;
    if (startPhases.includes(phase) && (p !== null ? p !== phase : startOnEntry && enteredFromLobby)) play("start");
    if (p !== null && p !== phase && phase === "podium") play("fanfare");
  }, [phase, enteredFromLobby, startPhases, startOnEntry]);

  const inGame = phase !== "podium";
  const advance = !inGame ? "prevent-default" : canAdvance ? "send" : "ignore";
  useFullscreenKey();
  useEffect(() => {
    const controlSelector = ignoreButtons ? "input, select, textarea, button" : "input, select, textarea";
    const onKey = (event: KeyboardEvent) => {
      const target = event.target;
      if (target && (!ignoreButtons || target instanceof HTMLElement) && "closest" in target && typeof target.closest === "function") {
        if (target.closest(controlSelector)) return;
      }
      if (event.key === " " || event.key === "ArrowRight") {
        if (advance === "ignore") return;
        event.preventDefault();
        if (advance === "send") send({ type: "host.next" });
      } else if (event.key === "s" || event.key === "S") {
        if (canSkip) send({ type: "host.skip" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [advance, canSkip, ignoreButtons, send]);
  const connectedCount = players.filter((p) => p.connected).length;

  return (
    <div class={className ? `stage ${className}` : "stage"}>
      <header class="topbar">
        <div class="title">{title}</div>
        {modeLabel && <div class="pill">{modeLabel}</div>}
        {inGame && progressLabel && <div class="pill">{progressLabel}</div>}
        <div class="spacer" />
        {beforePacing}
        {inGame && (
          <label class="pacing-toggle" title={autoAdvanceTitle}>
            <input
              type="checkbox"
              checked={pacing === "auto"}
              onChange={(event) => send({ type: "host.setPacing", pacing: event.currentTarget.checked ? "auto" : "manual" })}
            />
            Auto-advance
          </label>
        )}
        <div class="pill">
          👥 {connectedCount}
          {connectedCount < players.length && <span class="dim"> / {players.length}</span>}
        </div>
        <ScreenControls join={join} />
        {inGame && (
          <button class="btn ghost small" onClick={() => confirm("End the game now and show the final results?") && send({ type: "host.end" })}>
            End game
          </button>
        )}
      </header>
      {inGame ? children : podium}
    </div>
  );
}

import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { Pacing } from "../../shared/mode-views.ts";
import type { JoinInfo } from "../../shared/protocol.ts";
import { play } from "../shared/sounds.ts";
import type { Send } from "./common.tsx";
import { PacedStageHeader, usePacedShortcuts } from "./paced-question.tsx";

export function PacedStage({
  phase,
  enteredFromLobby,
  startPhases = ["intro"],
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
    if (startPhases.includes(phase) && (p !== null ? p !== phase : enteredFromLobby)) play("start");
    if (p !== null && p !== phase && phase === "podium") play("fanfare");
  }, [phase, enteredFromLobby]);

  const inGame = phase !== "podium";
  usePacedShortcuts({ advance: !inGame ? "prevent-default" : canAdvance ? "send" : "ignore", canSkip, ignoreButtons }, send);
  const connectedCount = players.filter((p) => p.connected).length;

  return (
    <div class={className ? `stage ${className}` : "stage"}>
      <PacedStageHeader
        title={title}
        modeLabel={modeLabel}
        progressLabel={inGame ? progressLabel : undefined}
        beforePacing={beforePacing}
        connectedCount={connectedCount}
        totalPlayerCount={players.length}
        join={join}
        gameControls={inGame ? { pacing, autoAdvanceTitle } : undefined}
        send={send}
      />
      {inGame ? children : podium}
    </div>
  );
}

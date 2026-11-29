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
  class: stageClass,
  title,
  modeLabel,
  progressLabel,
  beforePacing,
  players,
  join,
  pacing,
  autoAdvanceTitle,
  canSkip,
  send,
  podium,
  children,
}: {
  phase: string;
  enteredFromLobby: boolean;
  class?: string;
  title: string;
  modeLabel?: string;
  progressLabel?: string;
  beforePacing?: ComponentChildren;
  players: { connected: boolean }[];
  join: JoinInfo;
  pacing: Pacing;
  autoAdvanceTitle: string;
  canSkip: boolean;
  send: Send;
  podium: ComponentChildren;
  children?: ComponentChildren;
}) {
  const prevPhase = useRef<string | null>(null);
  useEffect(() => {
    const p = prevPhase.current;
    prevPhase.current = phase;
    if (phase === "intro" && (p !== null ? p !== "intro" : enteredFromLobby)) play("start");
    if (p !== null && p !== phase && phase === "podium") play("fanfare");
  }, [phase, enteredFromLobby]);

  const inGame = phase !== "podium";
  usePacedShortcuts({ advance: inGame ? "send" : "prevent-default", canSkip, ignoreButtons: false }, send);
  const connectedCount = players.filter((p) => p.connected).length;

  return (
    <div class={stageClass ? `stage ${stageClass}` : "stage"}>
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

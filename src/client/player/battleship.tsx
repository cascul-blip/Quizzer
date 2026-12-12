import { useEffect, useState } from "preact/hooks";
import { coordLabel } from "../../shared/battleship-rules.ts";
import type { BattleshipAction, PlayerBattleshipView } from "../../shared/modes/battleship.ts";
import { BATTLESHIP_CORRECT_PER_MOVE } from "../../shared/modes/battleship.ts";
import type { ClientMsg } from "../../shared/protocol.ts";
import { OceanGrid } from "../shared/battleship-art.tsx";
import { ordinal, teamInk, teamVars, useCountdown } from "../shared/ui.tsx";
import { useAfterAnswerWait } from "./after-answer-wait.ts";
import { usePanZoom } from "./pan-zoom.ts";
import { StreamedPhoneStage } from "./streamed-phone-stage.tsx";

type Send = (m: ClientMsg) => void;

export function BattleshipPlayer({ view, send }: { view: PlayerBattleshipView; send: Send }) {
  const secs = useCountdown(view.remainingMs, view.phase);
  const playing = view.phase === "playing";
  const showElimBanner = playing && view.eliminated && view.eliminatedBannerRemainingMs > 0;

  let activity;
  if (playing && view.board && view.state === "action") {
    activity = <ActionMap view={view} send={send} />;
  }

  return (
    <StreamedPhoneStage
      view={view}
      send={send}
      gameClass="tower-game land-game battleship-crt"
      gameStyle={{ ...teamVars(view.team.color), background: "#02090d" }}
      headerClass="team-bar"
      header={
        <>
          <span class="name">{view.me.nickname}</span>
          {playing && !view.eliminated && (
            <span class="land-meter" aria-label={`${view.towardMove} of ${BATTLESHIP_CORRECT_PER_MOVE} correct answers toward next move`}>
              <span class="blocks-meter">
                {Array.from({ length: BATTLESHIP_CORRECT_PER_MOVE }, (_, i) => (
                  <i key={i} class={i < view.towardMove ? "full" : ""} />
                ))}
              </span>
            </span>
          )}
          <span class="score" style={{ color: view.team.color }}>
            {view.team.name}
          </span>
        </>
      }
      countdown={{
        kind: "standard",
        seconds: secs,
        copy: (
          <>
            <div class="team-badge big" style={{ background: view.team.color, color: teamInk(view.team.color) }}>
              {view.team.name}
            </div>
            <p>Answer {BATTLESHIP_CORRECT_PER_MOVE} questions right to launch a torpedo or run a sonar scan!</p>
          </>
        ),
      }}
      overlays={
        showElimBanner ? (
          <div class="battleship-callout" style={{ textAlign: "center" }}>
            ◈ FLEET SUNK · Keep answering questions to study.
          </div>
        ) : undefined
      }
      feedbackText={view.eliminated ? "Keep studying!" : view.towardMove > 0 ? `${BATTLESHIP_CORRECT_PER_MOVE - view.towardMove} more right for a move` : null}
      activity={activity}
      podium={
        view.result ? (
          <main class="center">
            <div class="big-icon">{view.result.won ? "🏆" : "⚓"}</div>
            <div class="team-badge big" style={{ background: view.team.color, color: teamInk(view.team.color) }}>
              {view.team.name}
            </div>
            <p class="big-score">
              {ordinal(view.result.teamRank)} of {view.result.teamCount}
            </p>
            <p class="sub">
              {view.me.hits} hits · {view.me.shipsSunk} sunk · {view.me.correct} correct
            </p>
            {view.result.awards.length > 0 && (
              <div class="awards-earned">
                {view.result.awards.map((a) => (
                  <span key={a} class="award-pill">
                    🏅 {a}
                  </span>
                ))}
              </div>
            )}
          </main>
        ) : null
      }
    />
  );
}

function ActionMap({ view, send }: { view: PlayerBattleshipView; send: Send }) {
  const [action, setAction] = useState<BattleshipAction>("torpedo");
  const [selectedCell, setSelectedCell] = useState<number | null>(null);
  const wait = useAfterAnswerWait(view.actionWait);
  const { box, inner, pointerHandlers } = usePanZoom({});

  useEffect(() => {
    setSelectedCell(null);
  }, [action]);

  const board = view.board!;
  const confirm = () => {
    if (selectedCell === null || wait.isWaiting()) return;
    if (action === "torpedo") send({ type: "battleship.torpedo", cell: selectedCell });
    else send({ type: "battleship.sonar", cell: selectedCell });
  };

  return (
    <main style={{ display: "flex", flexDirection: "column", flex: "1 1 auto", padding: "0.75rem", gap: "0.6rem", overflow: "hidden" }}>
      <div style={{ display: "flex", justifyContent: "center", gap: "0.5rem" }}>
        <button type="button" class={`battleship-hud-btn ${action === "torpedo" ? "active" : ""}`} onClick={() => setAction("torpedo")}>
          ⌖ Torpedo
        </button>
        <button type="button" class={`battleship-hud-btn ${action === "sonar" ? "active" : ""}`} onClick={() => setAction("sonar")}>
          ◎ Sonar 3×3
        </button>
      </div>

      <div
        ref={box}
        {...pointerHandlers}
        style={{
          flex: "1 1 auto",
          overflow: "hidden",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          touchAction: "none",
        }}
      >
        <div ref={inner} style={{ width: "min(92vw, 420px)" }}>
          <OceanGrid
            board={board}
            teams={view.teams}
            ownShips={view.ownShips}
            interactive
            action={action}
            selectedCell={selectedCell}
            onSelectCell={(cell) => setSelectedCell(cell)}
          />
        </div>
      </div>

      <div style={{ display: "flex", justifyContent: "center", gap: "0.5rem" }}>
        <button type="button" class="battleship-fire-btn" disabled={selectedCell === null || wait.seconds > 0} onClick={confirm}>
          {selectedCell === null
            ? action === "torpedo"
              ? "Select target square"
              : "Select sonar center"
            : action === "torpedo"
              ? `Launch Torpedo ▸ ${coordLabel(board.size, selectedCell)}`
              : `Run Sonar ▸ ${coordLabel(board.size, selectedCell)}`}
        </button>
      </div>
    </main>
  );
}

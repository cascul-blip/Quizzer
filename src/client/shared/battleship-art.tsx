import "./battleship-art.css";
import { colLabel, rowLabel, sonarArea } from "../../shared/battleship-rules.ts";
import type { TeamInfo } from "../../shared/mode-views.ts";
import type { BattleshipAction, BattleshipBoardView, BattleshipShipView, BattleshipShotEvent } from "../../shared/modes/battleship.ts";
import commandBg from "./battleship/command-bg.webp";
import { teamInk } from "./ui.tsx";

export const BATTLESHIP_BG = commandBg;

interface OceanGridProps {
  board: BattleshipBoardView;
  teams: readonly TeamInfo[];
  ownShips?: readonly BattleshipShipView[] | null;
  interactive?: boolean;
  action?: BattleshipAction;
  selectedCell?: number | null;
  onSelectCell?: (cell: number) => void;
  lastShot?: BattleshipShotEvent | null;
}

export function OceanGrid({
  board,
  teams,
  ownShips,
  interactive = false,
  action = "torpedo",
  selectedCell = null,
  onSelectCell,
  lastShot = null,
}: OceanGridProps) {
  const { size } = board;
  const teamColor = (idx: number) => teams[idx]?.color ?? "#00f0ff";
  const missSet = new Set(board.misses);
  const hitMap = new Map(board.hits.map((h) => [h.cell, h.team]));

  const visibleShips = board.revealedShips ?? board.sunkShips;
  const shipByCell = new Map<number, BattleshipShipView>();
  for (const ship of visibleShips) {
    for (const cell of ship.cells) shipByCell.set(cell, ship);
  }

  const ownShipCells = new Set<number>();
  if (ownShips) {
    for (const ship of ownShips) {
      for (const cell of ship.cells) ownShipCells.add(cell);
    }
  }

  const previewCells = new Set<number>();
  if (interactive && selectedCell !== null) {
    if (action === "sonar") {
      for (const c of sonarArea(size, selectedCell)) previewCells.add(c);
    } else {
      previewCells.add(selectedCell);
    }
  }

  const sonarCellTint = new Map<number, string>();
  const sonarCenterPing = new Map<number, (typeof board.sonarPings)[number]>();
  for (const ping of board.sonarPings) {
    sonarCenterPing.set(ping.center, ping);
    for (const c of ping.cells) sonarCellTint.set(c, teamColor(ping.team));
  }

  const canTarget = (cell: number): boolean => {
    if (!interactive) return false;
    if (action === "sonar") return true;
    return !missSet.has(cell) && !hitMap.has(cell) && !ownShipCells.has(cell);
  };

  const labelColWidth = interactive ? "1.15rem" : "1.6rem";
  const coordSize = interactive ? "0.62rem" : "0.74rem";

  return (
    <div class="battleship-hud-frame">
      <div class="battleship-grid" style={{ gridTemplateColumns: `${labelColWidth} 1fr`, gap: "2px" }}>
        <div />
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${size}, minmax(0, 1fr))`, gap: "2px" }}>
          {Array.from({ length: size }, (_, c) => (
            <div key={`col-${c}`} class="battleship-coord" style={{ fontSize: coordSize, lineHeight: "1.25rem" }}>
              {colLabel(c)}
            </div>
          ))}
        </div>

        <div style={{ display: "grid", gridTemplateRows: `repeat(${size}, minmax(0, 1fr))`, gap: "2px" }}>
          {Array.from({ length: size }, (_, r) => (
            <div key={`row-${r}`} class="battleship-coord" style={{ fontSize: coordSize }}>
              {rowLabel(r)}
            </div>
          ))}
        </div>

        <div class="battleship-play-area" style={{ gridTemplateColumns: `repeat(${size}, minmax(0, 1fr))` }}>
          <div class="battleship-radar-rings" />
          <div class="battleship-radar-beam" />
          {Array.from({ length: size * size }, (_, cell) => {
            const r = Math.floor(cell / size);
            const c = cell % size;
            const isMiss = missSet.has(cell);
            const hitTeam = hitMap.get(cell);
            const visibleShip = shipByCell.get(cell);
            const isOwnShip = ownShipCells.has(cell);
            const isPreview = previewCells.has(cell);
            const sonarTint = sonarCellTint.get(cell);
            const sonarCenter = sonarCenterPing.get(cell);
            const isLastShot = lastShot?.cell === cell;
            const targetable = canTarget(cell);

            let background = "rgba(4, 26, 36, 0.78)";
            if (visibleShip) {
              background = visibleShip.sunk ? `${teamColor(visibleShip.team)}77` : `${teamColor(visibleShip.team)}50`;
            } else if (hitTeam !== undefined) {
              background = `${teamColor(hitTeam)}55`;
            } else if (isOwnShip) {
              background = "rgba(52, 211, 153, 0.24)";
            }

            let border = "1px solid rgba(0, 240, 255, 0.16)";
            if (isPreview) {
              border = "2px solid #facc15";
            } else if (sonarTint) {
              border = `1.5px solid ${sonarTint}`;
            } else if (isLastShot) {
              border = "2px solid #ffffff";
            } else if (hitTeam !== undefined) {
              border = `1.5px solid ${teamColor(hitTeam)}`;
            } else if (visibleShip) {
              border = `1px solid ${teamColor(visibleShip.team)}`;
            } else if (isOwnShip) {
              border = "1px dashed rgba(52, 211, 153, 0.58)";
            }

            return (
              <button
                key={cell}
                type="button"
                class="battleship-cell"
                disabled={!interactive || !targetable}
                aria-label={`${rowLabel(r)}${colLabel(c)}`}
                onClick={() => targetable && onSelectCell?.(cell)}
                style={{
                  zIndex: 1,
                  background,
                  border,
                  cursor: targetable ? "pointer" : "default",
                }}
              >
                {isMiss && (
                  <span
                    aria-label="Miss"
                    style={{
                      color: "#ffffff",
                      fontSize: interactive ? "1.05rem" : "clamp(1.15rem, 2.1vw, 1.5rem)",
                      fontWeight: 900,
                      lineHeight: 1,
                      textShadow: "0 1px 4px rgba(0, 0, 0, 0.85)",
                    }}
                  >
                    ✕
                  </span>
                )}
                {hitTeam !== undefined && (
                  <span
                    aria-label="Hit"
                    style={{
                      width: "62%",
                      height: "62%",
                      borderRadius: "3px",
                      transform: "rotate(45deg)",
                      background: teamColor(hitTeam),
                      border: "2px solid #ffffff",
                      boxShadow: `0 0 12px ${teamColor(hitTeam)}, 0 0 6px #ffffff`,
                      display: "block",
                    }}
                  />
                )}
                {sonarCenter && (
                  <span
                    aria-label={`Sonar ${sonarCenter.count}`}
                    class="battleship-sonar-badge"
                    style={{
                      background: teamColor(sonarCenter.team),
                      color: teamInk(teamColor(sonarCenter.team)),
                      fontSize: interactive ? "1rem" : "clamp(1.1rem, 2.2vw, 1.55rem)",
                    }}
                  >
                    {sonarCenter.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}

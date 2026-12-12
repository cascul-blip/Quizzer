export const BATTLESHIP_MIN_TEAMS = 2;
export const BATTLESHIP_MAX_TEAMS = 4;

export const BATTLESHIP_FLEET_NAMES = ["Crimson Fleet", "Cobalt Fleet", "Gold Fleet", "Aqua Fleet"] as const;

export type ShipKind = "battleship" | "cruiser" | "submarine" | "destroyer";
export type ShipOrientation = "h" | "v";

export interface ShipSpec {
  kind: ShipKind;
  name: string;
  length: number;
}

export const SHIP_SPECS: readonly ShipSpec[] = [
  { kind: "battleship", name: "Battleship", length: 4 },
  { kind: "cruiser", name: "Cruiser", length: 3 },
  { kind: "submarine", name: "Submarine", length: 3 },
  { kind: "destroyer", name: "Destroyer", length: 2 },
];

export const TOTAL_FLEET_SQUARES = SHIP_SPECS.reduce((sum, s) => sum + s.length, 0);

export interface PlacedShip {
  id: string;
  team: number;
  kind: ShipKind;
  length: number;
  cells: number[];
  orientation: ShipOrientation;
}

export function battleshipBoardSize(teams: number): number {
  if (teams <= 2) return 10;
  if (teams === 3) return 12;
  return 14;
}

export function rowLabel(row: number): string {
  return String.fromCharCode(65 + row);
}

export function colLabel(col: number): string {
  return String(col + 1);
}

export function coordLabel(size: number, cell: number): string {
  const row = Math.floor(cell / size);
  const col = cell % size;
  return `${rowLabel(row)}${colLabel(col)}`;
}

export function sonarArea(size: number, center: number): number[] {
  const cr = Math.floor(center / size);
  const cc = center % size;
  const cells: number[] = [];
  for (let dr = -1; dr <= 1; dr++) {
    const r = cr + dr;
    if (r < 0 || r >= size) continue;
    for (let dc = -1; dc <= 1; dc++) {
      const c = cc + dc;
      if (c < 0 || c >= size) continue;
      cells.push(r * size + c);
    }
  }
  return cells;
}

export function countSonarTargets(ships: readonly PlacedShip[], hitCells: ReadonlySet<number>, scanningTeam: number, area: readonly number[]): number {
  const areaSet = new Set(area);
  let count = 0;
  for (const ship of ships) {
    if (ship.team === scanningTeam) continue;
    for (const cell of ship.cells) {
      if (areaSet.has(cell) && !hitCells.has(cell)) count++;
    }
  }
  return count;
}

function candidateCells(size: number, row: number, col: number, length: number, orientation: ShipOrientation): number[] | null {
  if (orientation === "h") {
    if (col + length > size) return null;
    return Array.from({ length }, (_, i) => row * size + col + i);
  }
  if (row + length > size) return null;
  return Array.from({ length }, (_, i) => (row + i) * size + col);
}

export function placeFleets(teamCount: number, rng: () => number): PlacedShip[] {
  const size = battleshipBoardSize(teamCount);
  const occupied = new Set<number>();
  const placed: PlacedShip[] = [];

  for (let team = 0; team < teamCount; team++) {
    for (const spec of SHIP_SPECS) {
      let cells: number[] | null = null;
      let orientation: ShipOrientation = "h";

      for (let attempt = 0; attempt < 200; attempt++) {
        const tryOrientation: ShipOrientation = rng() < 0.5 ? "h" : "v";
        const maxRow = tryOrientation === "v" ? size - spec.length + 1 : size;
        const maxCol = tryOrientation === "h" ? size - spec.length + 1 : size;
        const row = Math.floor(rng() * maxRow);
        const col = Math.floor(rng() * maxCol);
        const candidate = candidateCells(size, row, col, spec.length, tryOrientation);
        if (candidate && candidate.every((c) => !occupied.has(c))) {
          cells = candidate;
          orientation = tryOrientation;
          break;
        }
      }

      if (!cells) {
        outer: for (const tryOrientation of ["h", "v"] as const) {
          for (let row = 0; row < size; row++) {
            for (let col = 0; col < size; col++) {
              const candidate = candidateCells(size, row, col, spec.length, tryOrientation);
              if (candidate && candidate.every((c) => !occupied.has(c))) {
                cells = candidate;
                orientation = tryOrientation;
                break outer;
              }
            }
          }
        }
      }

      if (!cells) throw new Error(`Could not place ${spec.kind} for team ${team}`);
      for (const c of cells) occupied.add(c);
      placed.push({
        id: `${team}-${spec.kind}`,
        team,
        kind: spec.kind,
        length: spec.length,
        cells,
        orientation,
      });
    }
  }

  return placed;
}

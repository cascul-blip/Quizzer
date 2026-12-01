import type { Column } from "./results.ts";
import type { BasePlayer } from "./roster.ts";

export interface TeamPlacement {
  team: number;
  firstTeam: number;
}

export interface TeamMember extends BasePlayer, TeamPlacement {}

export interface PlacedTeam {
  index: number;
  name: string;
  place: number;
}

/** why: the only writer of team and firstTeam; modes spread its placements into new players and only read them after. */
export class TeamRoster<P extends TeamMember> {
  constructor(
    private readonly teamCount: number,
    private readonly lobbyTeams: ReadonlyMap<string, number>,
    private readonly players: () => Iterable<P>,
  ) {}

  lobbyPlayer(base: BasePlayer): TeamPlacement {
    return placed(this.lobbyTeams.get(base.id) ?? 0);
  }

  /** why: sizes count disconnected players too, so a dropped phone keeps its team's slot; ties go to the lowest index. */
  newJoiner(): TeamPlacement {
    const sizes = Array.from({ length: this.teamCount }, () => 0);
    for (const p of this.players()) sizes[p.team]!++;
    return placed(sizes.indexOf(Math.min(...sizes)));
  }

  podiumTeam<T extends { index: number }>(places: readonly T[], player: P): T | undefined {
    return places.find((t) => t.index === player.firstTeam);
  }
}

const placed = (team: number): TeamPlacement => ({ team, firstTeam: team });

export function teamColumns<R>(team: (row: R) => Omit<PlacedTeam, "index">): Column<R>[] {
  return [
    { header: "Team", value: (r) => team(r).name },
    { header: "Team rank", value: (r) => team(r).place },
  ];
}

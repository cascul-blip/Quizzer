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

/** why: the only writer of team and firstTeam; modes spread its placements into new players, report conquests, and only read the fields after. */
export class TeamRoster<P extends TeamMember> {
  constructor(
    private readonly teamCount: number,
    private readonly lobbyTeams: ReadonlyMap<string, number>,
    private readonly players: () => Iterable<P>,
    /** why: the mode owns which teams are out (Land Grab's LandTeam.out); the roster only reads it. */
    private readonly knockedOut: (team: number) => boolean = () => false,
  ) {}

  lobbyPlayer(base: BasePlayer): TeamPlacement {
    return placed(this.lobbyTeams.get(base.id) ?? 0);
  }

  /** why: sizes count disconnected players too, so a dropped phone keeps its team's slot; ties go to the lowest index; knocked-out teams are never picked. */
  newJoiner(): TeamPlacement {
    const sizes = Array.from({ length: this.teamCount }, (_, i) => (this.knockedOut(i) ? Infinity : 0));
    for (const p of this.players()) sizes[p.team]!++;
    return placed(sizes.indexOf(Math.min(...sizes)));
  }

  /** why: a conquered player plays on for the conquerors but keeps their first team for the Podium and results sheet. */
  conquer(player: P, by: number): void {
    player.team = by;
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

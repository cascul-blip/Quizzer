import { describe, expect, test } from "bun:test";
import { buildPodium } from "../src/server/game/podium.ts";
import { sheet } from "../src/server/game/results.ts";
import type { BasePlayer } from "../src/server/game/roster.ts";
import { fewest, most } from "../src/server/game/standings.ts";
import type { TeamMember } from "../src/server/game/team-roster.ts";
import { TeamRoster, teamColumns } from "../src/server/game/team-roster.ts";
import { randomAvatar } from "../src/shared/avatars.ts";

type Player = TeamMember & { score: number };

function base(id: string, connected = true): BasePlayer {
  return { id, nickname: id.toUpperCase(), token: "t-" + id, connected, avatar: randomAvatar(() => 0) };
}

function teams(count: number, lobby: [string, number][] = []) {
  const players: Player[] = [];
  const out = new Set<number>();
  const roster = new TeamRoster<Player>(
    count,
    new Map(lobby),
    () => players,
    (team) => out.has(team),
  );
  const lobbyPlayer = (id: string, connected = true) => {
    const p = { ...base(id, connected), ...roster.lobbyPlayer(base(id)), score: 0 };
    players.push(p);
    return p;
  };
  const join = (id: string) => {
    const p = { ...base(id), ...roster.newJoiner(), score: 0 };
    players.push(p);
    return p;
  };
  return { roster, players, out, lobbyPlayer, join };
}

describe("Team roster", () => {
  describe("lobby players", () => {
    test("keep their lobby team, and start on it", () => {
      const t = teams(3, [
        ["a", 2],
        ["b", 1],
      ]);
      expect(t.lobbyPlayer("a")).toMatchObject({ team: 2, firstTeam: 2 });
      expect(t.lobbyPlayer("b")).toMatchObject({ team: 1, firstTeam: 1 });
    });

    test("a player with no lobby team goes to team 0", () => {
      expect(teams(3).lobbyPlayer("a")).toMatchObject({ team: 0, firstTeam: 0 });
    });
  });

  describe("late joiners", () => {
    test("go to the smallest team, and start on it", () => {
      const t = teams(3, [
        ["a", 0],
        ["b", 0],
        ["c", 1],
        ["d", 2],
        ["e", 2],
      ]);
      for (const id of ["a", "b", "c", "d", "e"]) t.lobbyPlayer(id);
      expect(t.join("late")).toMatchObject({ team: 1, firstTeam: 1 });
    });

    test("ties go to the lowest team index", () => {
      const t = teams(3, [["a", 0]]);
      t.lobbyPlayer("a");
      expect(t.join("x").team).toBe(1);
      expect(t.join("y").team).toBe(2);
      expect(t.join("z").team).toBe(0);
    });

    test("disconnected players still count toward their team's size", () => {
      const t = teams(2, [
        ["a", 0],
        ["b", 1],
        ["c", 1],
      ]);
      t.lobbyPlayer("a");
      t.lobbyPlayer("b", false);
      t.lobbyPlayer("c", false);
      expect(t.join("late").team).toBe(0);
    });
  });

  describe("knocked-out teams and conquest", () => {
    test("a late joiner never goes to a knocked-out team, even the smallest", () => {
      const t = teams(3, [
        ["a", 0],
        ["b", 2],
      ]);
      t.lobbyPlayer("a");
      t.lobbyPlayer("b");
      t.out.add(1);
      expect(t.join("x").team).toBe(0);
      expect(t.join("y").team).toBe(2);
      expect(t.join("z").team).toBe(0);
    });

    test("conquering a team moves each of its players to the conquerors, keeps their first team, and returns them", () => {
      const t = teams(3, [
        ["a", 1],
        ["b", 0],
        ["c", 1],
      ]);
      const [a, b, c] = ["a", "b", "c"].map((id) => t.lobbyPlayer(id));
      t.out.add(1);
      expect(t.roster.conquerTeam(1, 2)).toEqual([a!, c!]);
      expect([a, b, c].map((p) => [p!.team, p!.firstTeam])).toEqual([
        [2, 1],
        [0, 0],
        [2, 1],
      ]);
    });

    test("a conquest moves the player to the conquering team and keeps their first team", () => {
      const t = teams(2, [["a", 1]]);
      const a = t.lobbyPlayer("a");
      t.out.add(1);
      t.roster.conquer(a, 0);
      expect(a).toMatchObject({ team: 0, firstTeam: 1 });
    });

    test("a conquered player's Podium team is still their first team", () => {
      const t = teams(2, [["a", 1]]);
      const a = t.lobbyPlayer("a");
      t.roster.conquer(a, 0);
      const places = [
        { index: 0, place: 1 },
        { index: 1, place: 2 },
      ];
      expect(t.roster.podiumTeam(places, a)).toEqual({ index: 1, place: 2 });
    });
  });

  describe("Podium and results sheet", () => {
    function finished() {
      const t = teams(2, [
        ["a", 0],
        ["b", 1],
        ["c", 0],
      ]);
      for (const id of ["a", "b", "c"]) t.lobbyPlayer(id);
      t.players[1]!.score = 5;
      const entries = [
        { index: 0, name: "Red", points: 1 },
        { index: 1, name: "Blue", points: 9 },
      ];
      const podium = buildPodium({
        entries,
        order: [most((e) => e.points)],
        then: [fewest((e) => e.index)],
        players: t.players,
        entryOf: (p) => entries[p.firstTeam]!,
        awards: { labels: {}, values: {} },
      });
      return { ...t, podium };
    }

    test("a player's Podium team is their first team's place", () => {
      const { roster, podium, players } = finished();
      expect(roster.podiumTeam(podium.places, players[0]!)).toMatchObject({ name: "Red", place: 2 });
      expect(roster.podiumTeam(podium.places, players[1]!)).toMatchObject({ name: "Blue", place: 1 });
    });

    test("the Team and Team rank columns show the team's name and Podium place", () => {
      const { roster, podium, players } = finished();
      const rows = players.map((p) => ({ team: roster.podiumTeam(podium.places, p)!, p }));
      const out = sheet([...teamColumns<(typeof rows)[number]>((r) => r.team), { header: "Nickname", value: (r) => r.p.nickname }], rows);
      expect(out.header).toEqual(["Team", "Team rank", "Nickname"]);
      expect(out.rows).toEqual([
        ["Red", 2, "A"],
        ["Blue", 1, "B"],
        ["Red", 2, "C"],
      ]);
    });
  });
});

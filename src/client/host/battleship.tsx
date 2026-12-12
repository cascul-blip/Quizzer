import { useEffect } from "preact/hooks";
import { BATTLESHIP_MAX_TEAMS, BATTLESHIP_MIN_TEAMS, coordLabel } from "../../shared/battleship-rules.ts";
import type { HostBattleshipTeam } from "../../shared/modes/battleship.ts";
import { BATTLESHIP_PODIUM_AWARDS } from "../../shared/modes/battleship.ts";
import type { HostView } from "../../shared/protocol.ts";
import { BATTLESHIP_BG, OceanGrid } from "../shared/battleship-art.tsx";
import type { MusicCue } from "../shared/music/index.ts";
import { play } from "../shared/sounds.ts";
import { useEventFlash } from "../shared/tower-art.tsx";
import { ordinal, teamVars } from "../shared/ui.tsx";
import type { Send } from "./common.tsx";
import type { LobbyModeEntry, LobbySettingsProps } from "./lobby-modes.tsx";
import { PodiumScreen } from "./podium-screen.tsx";
import { StreamedStage } from "./streamed-stage.tsx";

type BattleshipView = Extract<HostView, { kind: "battleship" }>;

export function BattleshipStage({ view, send }: { view: BattleshipView; send: Send }) {
  const shot = useEventFlash(view.lastShot, view.lastShot?.seq, 3500);
  const latestPing = view.board.sonarPings[view.board.sonarPings.length - 1] ?? null;
  const ping = useEventFlash(latestPing, latestPing?.id, 4500);
  useEffect(() => {
    if (!shot) return;
    if (shot.kind === "sunk") play("conquer");
    else if (shot.kind === "hit") play("capture");
    else play("plant");
  }, [shot?.seq]);
  useEffect(() => {
    if (ping) play("plant");
  }, [ping?.id]);

  const pingText = ping
    ? `📡 SONAR CONTACT · ${ping.nickname} scanned ${coordLabel(view.board.size, ping.center)} — Radar found ${ping.count} enemy ${ping.count === 1 ? "signature" : "signatures"}!`
    : null;

  const shotText = shot
    ? shot.kind === "sunk"
      ? `💥 TARGET DESTROYED · ${shot.nickname} sunk ${view.teams[shot.targetTeam!]?.name ?? "an enemy"}'s ${shot.shipKind} at ${coordLabel(view.board.size, shot.cell)}!`
      : shot.kind === "hit"
        ? `◆ DIRECT HIT · ${shot.nickname} struck ${view.teams[shot.targetTeam!]?.name ?? "a ship"} at ${coordLabel(view.board.size, shot.cell)}!`
        : `× SPLASH · ${shot.nickname} missed at ${coordLabel(view.board.size, shot.cell)}`
    : null;

  const bannerText = pingText ?? shotText;

  return (
    <StreamedStage
      view={view}
      send={send}
      pill="◈ AEGIS BATTLESHIP"
      countdownText="Answer 3 questions right to launch a torpedo or run a 3×3 sonar scan!"
      boardClass="land-wrap battleship-stage"
      boardStyle={{ backgroundImage: `url(${BATTLESHIP_BG})` }}
      podium={<BattleshipPodium view={view} send={send} />}
      board={
        <>
          <div style={{ flex: "1 1 auto", display: "flex", alignItems: "center", justifyContent: "center", padding: "1rem", minWidth: 0 }}>
            <div style={{ width: "min(74vh, 100%)", maxWidth: "680px" }}>
              <OceanGrid board={view.board} teams={view.teams} lastShot={shot} />
            </div>
          </div>
          <aside class="land-side" style={{ display: "flex", flexDirection: "column", gap: "0.75rem", padding: "1rem", minWidth: "250px" }}>
            {view.teams.map((t) => (
              <FleetCard key={t.index} team={t} />
            ))}
          </aside>
          {bannerText && (
            <div class="monster-banner land-banner battleship-callout">
              <span>{bannerText}</span>
            </div>
          )}
        </>
      }
    />
  );
}

function FleetCard({ team }: { team: HostBattleshipTeam }) {
  return (
    <section class={`battleship-fleet-card ${team.out ? "out" : ""}`} style={teamVars(team.color)}>
      <header class="battleship-fleet-head">
        <span style={{ color: team.color }}>{team.name}</span>
        <span style={{ color: team.out ? "#f87171" : "#34d399", fontSize: "0.72rem" }}>
          {team.out ? "KIA" : `${team.shipsRemaining}/${team.totalShips} ONLINE`}
        </span>
      </header>
      <div>
        {team.ships.map((s) => (
          <div key={s.kind} class={`battleship-ship-row ${s.sunk ? "sunk" : ""}`}>
            <span>{s.kind}</span>
            <div class="battleship-pips">
              {Array.from({ length: s.length }, (_, i) => (
                <i key={i} class={`battleship-pip ${s.sunk ? "off" : ""}`} />
              ))}
            </div>
          </div>
        ))}
      </div>
      <div style={{ marginTop: "0.45rem", fontSize: "0.7rem", color: "#67e8f9" }}>
        {team.intactSquares} HULL INTACT · {team.hitsLanded} HITS
      </div>
    </section>
  );
}

function BattleshipPodium({ view, send }: { view: BattleshipView; send: Send }) {
  const ordered = [...view.teams].sort((a, b) => a.rank - b.rank || a.index - b.index);
  const winners = ordered.filter((t) => t.rank === 1);
  const heading = winners.length === 1 ? `${winners[0]!.name} rules the seas!` : `${winners.map((t) => t.name).join(" & ")} tie for victory!`;

  return (
    <PodiumScreen
      view={view}
      class="podium battleship-stage"
      style={{ backgroundImage: `url(${BATTLESHIP_BG})` }}
      heading={heading}
      send={send}
      awards={BATTLESHIP_PODIUM_AWARDS}
      awardValues={view.awards}
    >
      <div style={{ width: "min(44vh, 380px)", margin: "0 auto 1rem" }}>
        <OceanGrid board={view.board} teams={view.teams} />
      </div>
      <ol class="podium-teams">
        {ordered.map((t) => (
          <li key={t.index} style={{ borderColor: t.color }}>
            <span class="podium-rank">{ordinal(t.rank)}</span>
            <span class="podium-team-name" style={{ color: t.color }}>
              {t.name}
            </span>
            <span class="podium-team-stat">
              {t.out ? "Sunk" : `${t.intactSquares} intact`} · {t.hitsLanded} hits
            </span>
          </li>
        ))}
      </ol>
    </PodiumScreen>
  );
}

export function battleshipCue(view: BattleshipView): MusicCue {
  if (view.phase === "podium") return { track: "battleship-results", intensity: 0 };
  const totalShips = view.teams.reduce((sum, t) => sum + t.totalShips, 0);
  const remaining = view.teams.reduce((sum, t) => sum + t.shipsRemaining, 0);
  const progress = totalShips > 0 ? 1 - remaining / totalShips : 0;
  return { track: "battleship-play", intensity: Math.max(0, Math.min(1, progress)) };
}

function BattleshipLobbySettings({ settings, send }: LobbySettingsProps<"battleship">) {
  const counts = Array.from({ length: BATTLESHIP_MAX_TEAMS - BATTLESHIP_MIN_TEAMS + 1 }, (_, i) => BATTLESHIP_MIN_TEAMS + i);
  return (
    <div class="lobby-setting-row">
      <label class="lobby-setting-label">Teams</label>
      <div class="seg">
        {counts.map((n) => (
          <button
            key={n}
            type="button"
            class={settings.teams === n ? "on" : ""}
            onClick={() => send({ type: "host.setModeSettings", mode: "battleship", settings: { teams: n } })}
          >
            {n}
          </button>
        ))}
      </div>
    </div>
  );
}

export const battleshipLobby: LobbyModeEntry<"battleship"> = {
  label: () => "⚓ Battleship",
  Settings: BattleshipLobbySettings,
  lobbyTrack: () => "battleship-lobby",
};

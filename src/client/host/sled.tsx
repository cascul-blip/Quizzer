import type { RefObject } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { SLED_PODIUM_AWARDS } from "../../shared/modes/sled.ts";
import type { HostView } from "../../shared/protocol.ts";
import { Avatar } from "../shared/avatar-art.tsx";
import type { MusicCue } from "../shared/music/index.ts";
import { play } from "../shared/sounds.ts";
import { useEventFlash } from "../shared/tower-art.tsx";
import type { SledRider } from "../shared/winter-art.tsx";
import { ChristmasGoblin, DogSled, WinterBackdrop, winterGradient } from "../shared/winter-art.tsx";
import type { Send } from "./common.tsx";
import type { LobbyModeEntry } from "./lobby-modes.tsx";
import { PodiumScreen } from "./podium-screen.tsx";
import { StreamedStage } from "./streamed-stage.tsx";

type SledView = Extract<HostView, { kind: "sled" }>;

function useLiveGap(view: SledView): number {
  const base = useRef({ gap: view.gapSeconds, at: performance.now() });
  const last = useRef(view);
  if (last.current !== view) {
    last.current = view;
    base.current = { gap: view.gapSeconds, at: performance.now() };
  }
  const [, tick] = useState(0);
  useEffect(() => {
    if (view.phase !== "chase") return;
    let raf = 0;
    const loop = () => {
      tick((n) => n + 1);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [view.phase]);
  if (view.phase !== "chase") return view.gapSeconds;
  return Math.max(0, base.current.gap - (view.speed * (performance.now() - base.current.at)) / 1000);
}

const GOBLIN_CONTACT_LEFT_PCT = 32;
const GOBLIN_MAX_GAP_LEFT_PCT = -15;
const GOBLIN_LUNGE_OFFSET_PCT = 3;
const LUNGE_MS = 450;
const GRAB_MS = 140;
const GRAB_AT_MS = LUNGE_MS + GRAB_MS + 60;

function useCatchClock(caught: boolean): number {
  const start = useRef(0);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!caught) return;
    start.current = performance.now();
    let raf = 0;
    const loop = () => {
      tick((n) => n + 1);
      if (performance.now() - start.current < GRAB_AT_MS + 100) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [caught]);
  return caught && start.current ? performance.now() - start.current : 0;
}

const easeOut = (t: number) => 1 - (1 - Math.max(0, Math.min(1, t))) ** 3;

function backdropPaceMultiplier(phase: SledView["phase"], level: number, boosting: boolean): number {
  const cruise = 1 + 0.14 * (Math.min(level, 8) - 1);
  if (phase === "chase") return cruise * (boosting ? 2.5 : 1);
  if (phase === "escaped") return cruise * 2.8;
  if (phase === "countdown") return 0.16;
  if (phase === "trail") return 0.24;
  return 0;
}

const POP_MS = 2600;
const MAX_POPS = 3;
const SLED_SEATS = 3;
function useSledRiders(players: SledView["players"], boost: SledView["lastBoost"]): SledRider[] {
  const [offset, setOffset] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setOffset((n) => n + 1), 6000);
    return () => clearInterval(timer);
  }, []);
  return useMemo(() => {
    const connected = players.filter((p) => p.connected);
    const pool = connected.length ? connected : players;
    const riders = Array.from({ length: Math.min(SLED_SEATS, pool.length) }, (_, i) => {
      const p = pool[(offset + i) % pool.length]!;
      return { key: p.id, choice: p.avatar };
    });
    if (boost) {
      const existing = riders.findIndex((r) => r.choice.avatar === boost.avatar.avatar && r.choice.accessory === boost.avatar.accessory);
      if (existing >= 0) riders.splice(existing, 1);
      riders.splice(1, 0, { key: `boost-${boost.seq}`, choice: boost.avatar });
    }
    return riders.slice(0, SLED_SEATS);
  }, [players, offset, boost?.seq]);
}

export function SledStage({ view, send }: { view: SledView; send: Send }) {
  const gap = useLiveGap(view);
  const caught = view.phase === "caught";
  const closeness = caught ? 1 : Math.max(0, Math.min(1, 1 - gap / view.maxGap));
  const catchMs = useCatchClock(caught);
  const goblinLeft = caught
    ? GOBLIN_CONTACT_LEFT_PCT + GOBLIN_LUNGE_OFFSET_PCT * easeOut(catchMs / LUNGE_MS)
    : GOBLIN_CONTACT_LEFT_PCT - (gap / view.maxGap) * (GOBLIN_CONTACT_LEFT_PCT - GOBLIN_MAX_GAP_LEFT_PCT);
  const grabbed = caught && catchMs >= GRAB_AT_MS;

  const boost = useEventFlash(view.lastBoost, view.lastBoost?.seq, 700);
  const [pops, setPops] = useState<NonNullable<SledView["lastBoost"]>[]>([]);
  // why: the boost flash ends before the notice expires, so its cleanup would cancel notice removal.
  const popTimers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => () => popTimers.current.forEach(clearTimeout), []);
  useEffect(() => {
    if (!boost) return;
    play("whoosh");
    setPops((p) => [boost, ...p].slice(0, MAX_POPS));
    const t = setTimeout(() => {
      popTimers.current.delete(t);
      setPops((p) => p.filter((x) => x.seq !== boost.seq));
    }, POP_MS);
    popTimers.current.add(t);
  }, [boost?.seq]);
  useEffect(() => {
    if (view.phase !== "chase") setPops([]);
  }, [view.phase]);
  const faces = useSledRiders(view.players, boost);
  const paceRef = useRef(0);
  paceRef.current = backdropPaceMultiplier(view.phase, view.level, !!boost);
  // why: chase frames update the goblin position, so keep those updates from diffing the sled and backdrop.
  const sledMoving = view.phase === "chase" || view.phase === "escaped";
  const backdrop = useMemo(() => <WinterBackdrop paceRef={paceRef} />, []);
  const sled = useMemo(() => <DogSled riders={faces} moving={sledMoving} boosting={!!boost} />, [faces, sledMoving, !!boost]);
  const craftRef = useRef<HTMLDivElement>(null);
  const prevPhase = useRef(view.phase);
  useEffect(() => {
    const p = prevPhase.current;
    prevPhase.current = view.phase;
    if (p === view.phase) return;
    if (view.phase === "trail") play("reveal");
    if (view.phase === "caught") play("chomp");
  }, [view.phase]);
  const danger = view.phase === "chase" && closeness > 0.78;
  useEffect(() => {
    if (!danger) return;
    play("heartbeat");
    const id = setInterval(() => play("heartbeat"), 1100);
    return () => clearInterval(id);
  }, [danger]);

  return (
    <StreamedStage
      view={{ ...view, remainingMs: view.phaseRemainingMs }}
      send={send}
      stageClass="winter-game"
      pill="🛷 Sled Squad"
      headerExtras={
        <div class="distance-badge">
          Level {view.level} · <b>{view.distanceMeters} m</b>
        </div>
      }
      start={(_prev, next) => next === "chase"}
      fanfare={(_prev, next) => next === "escaped"}
      countdownKey={`${view.phase}:${view.level}`}
      countdownText="Answer questions to earn boosts. Keep the sled away from the Christmas goblin!"
      boardClass={`sled-board winter-stage ${danger ? "danger" : ""}`}
      boardStyle={{ background: winterGradient() }}
      podium={<SledPodium view={view} send={send} />}
      board={
        <>
          {backdrop}
          {view.phase === "trail" ? (
            <Trail view={view} faces={faces} craftRef={craftRef} />
          ) : (
            <>
              <div class="boost-progress" aria-label={`${view.boosts} of ${view.required} boosts`}>
                <div class="boost-label">
                  ⚡ Boosts <b>{view.boosts}</b> / {view.required}
                </div>
                <div class="boost-track">
                  <div class="boost-fill" style={{ width: `${(100 * view.boosts) / view.required}%` }} />
                </div>
              </div>
              <div class={`goblin-pos ${caught ? "biting" : ""}`} style={{ left: `${goblinLeft}%` }}>
                <ChristmasGoblin closeness={closeness} caught={caught} />
              </div>
              <div
                ref={craftRef}
                class={`sled-pos ${boost ? "boosting" : ""} ${view.phase === "escaped" ? "escaping" : ""} ${caught ? "in-mouth" : ""} ${grabbed ? "eaten" : ""}`}
              >
                {boost && <div class="speed-lines" />}
                <div class="boost-pops">
                  {pops.map((b, i) => (
                    <div key={b.seq} class={`boost-pop ${i === 0 ? "newest" : ""}`}>
                      <Avatar choice={b.avatar} />
                      <span>
                        <b>{b.nickname}</b> boosted! ⚡
                      </span>
                    </div>
                  ))}
                </div>
                {sled}
              </div>
              {view.phase === "escaped" && <div class="sled-banner good">🎉 Level {view.level} cleared! Get ready for the trail challenge!</div>}
              {view.phase === "caught" && <div class="sled-banner bad">SNATCH! The Christmas goblin caught the sled at {view.distanceMeters} m</div>}
            </>
          )}
        </>
      }
    />
  );
}

function Trail({ view, faces, craftRef }: { view: SledView; faces: SledRider[]; craftRef: RefObject<HTMLDivElement> }) {
  const trail = view.trail!;
  return (
    <>
      <div class="trail-instructors">
        {trail.instructors.map((i) => (
          <div key={i.nickname} class={`instructor-card ${i.done ? "done" : ""}`}>
            <div class="instructor-name">📣 {i.nickname}</div>
            <div class="instructor-dots">
              {Array.from({ length: i.total }, (_, k) => (
                <span key={k} class={k < i.index || i.done ? "on" : k === i.index ? "now" : ""} />
              ))}
            </div>
            <div class="instructor-found">{i.done ? "✓ Done" : `${i.found} / ${i.groupSize} found`}</div>
          </div>
        ))}
      </div>
      <div class="trail-sled" ref={craftRef}>
        <DogSled riders={faces} moving={view.phase === "chase" || view.phase === "escaped"} />
      </div>
      <div class="trail-help">
        <b>Trail challenge!</b> Instructors: describe the symbol on your phone. Everyone else: find it on yours!
      </div>
    </>
  );
}

function SledPodium({ view, send }: { view: SledView; send: Send }) {
  return (
    <PodiumScreen
      view={view}
      send={send}
      class="podium sled-podium winter-podium"
      style={{ background: winterGradient() }}
      heading={<h1>🛷 Caught at {view.distanceMeters} m</h1>}
      awards={SLED_PODIUM_AWARDS}
      awardValues={view.awards}
    >
      <div class="sled-final">
        <div class="sled-final-distance">{view.distanceMeters} m</div>
        <div class="sled-final-level">The squad reached level {view.level}</div>
      </div>
    </PodiumScreen>
  );
}

function SledSettings() {
  return <span class="opt mode-hint">Everyone works together to outrun the Christmas goblin. The game ends when it catches you.</span>;
}

/** why: the track ids keep their `submarine-` names so hosts' custom files in data/music/ still match. */
export function sledCue(view: SledView): MusicCue {
  if (view.phase === "podium") return { track: "submarine-results" };
  if (view.phase === "trail") return { track: "submarine-dive" };
  if (view.phase === "countdown") return { track: "submarine-lobby" };
  if (view.phase === "caught") return { track: "submarine-chase", intensity: 1 };
  return { track: "submarine-chase", intensity: Math.max(0, Math.min(1, 1 - view.gapSeconds / view.maxGap)) };
}

export const sledLobby: LobbyModeEntry<"sled"> = {
  label: () => "🛷 Sled Squad",
  Settings: SledSettings,
  lobbyTrack: () => "submarine-lobby",
};

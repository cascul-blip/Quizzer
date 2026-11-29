import { useEffect, useRef, useState } from "preact/hooks";
import type { PlayerSledView } from "../../shared/modes/sled.ts";
import { CORRECT_PER_BOOST } from "../../shared/modes/sled.ts";
import type { ClientMsg } from "../../shared/protocol.ts";
import { GlyphSymbol } from "../shared/glyph-symbol.tsx";
import type { Rev } from "../shared/sounds.ts";
import { play, startRev } from "../shared/sounds.ts";
import { useCountdown } from "../shared/ui.tsx";
import { winterGradient } from "../shared/winter-gradient.ts";
import { Feedback, StreamQuestion } from "./stream-question.tsx";

type Send = (m: ClientMsg) => void;

const CHARGE_MS = 2000;
const DRAIN_MS = 2 * CHARGE_MS;
const BOOST_RETRY_MS = 1500;

/** why: so lifting the finger can't tap the next answer. */
const NEXT_ANSWER_TAP_GUARD_MS = 1200;

export function SledPlayer({ view, send }: { view: PlayerSledView; send: Send }) {
  const secs = useCountdown(view.phaseRemainingMs, `${view.phase}:${view.level}`);
  const [afterBoost, setAfterBoost] = useState(false);
  const afterTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(afterTimer.current), []);
  const onBoost = () => {
    send({ type: "sled.boost" });
    setAfterBoost(true);
    clearTimeout(afterTimer.current);
    afterTimer.current = setTimeout(() => setAfterBoost(false), NEXT_ANSWER_TAP_GUARD_MS);
  };
  let body;
  if (view.phase === "countdown") {
    body = (
      <main class="center">
        <div class="sled-emoji">🐕🛷🎄</div>
        <h1>Get ready!</h1>
        <p class="muted">
          Answer questions to earn boosts. Every {CORRECT_PER_BOOST} correct answers, hold the boost button to send the sled racing away from the Christmas
          goblin!
        </p>
        <div class="tower-count">{Math.max(1, secs)}</div>
      </main>
    );
  } else if (view.phase === "escaped") {
    body = (
      <main class="center">
        <div class="sled-emoji">🎉</div>
        <h1>Level {view.level} cleared!</h1>
        <p class="muted">Get ready for the trail challenge. Listen for the instructors!</p>
      </main>
    );
  } else if (view.phase === "caught") {
    body = (
      <main class="center">
        <div class="sled-emoji">😱</div>
        <h1>SNATCH!</h1>
        <p class="muted">The Christmas goblin caught the sled at {view.distance} m.</p>
      </main>
    );
  } else if (view.phase === "podium") {
    body = <SledResult view={view} />;
  } else if (view.phase === "trail") {
    body = <TrailScreen view={view} send={send} />;
  } else if (view.state === "boost" || afterBoost) {
    body = <BoostButton onBoost={onBoost} />;
  } else if (view.question) {
    body = <StreamQuestion question={view.question} onAnswer={(seq, option, text) => send({ type: "streamed.answer", seq, option, text })} />;
  } else {
    body = (
      <main class="center">
        <div class="spinner" />
      </main>
    );
  }

  return (
    <div class="game sled-game" style={{ background: winterGradient() }}>
      <header class="bar sled-bar">
        <span class="name">{view.me.nickname}</span>
        {view.phase === "chase" && (
          <span class="blocks-meter boost-meter" aria-label={`${view.towardBoost} of ${CORRECT_PER_BOOST} toward a boost`}>
            {Array.from({ length: CORRECT_PER_BOOST }, (_, i) => (
              <i key={i} class={i < view.towardBoost || view.state === "boost" ? "full" : ""} />
            ))}
          </span>
        )}
        <span class="score">{view.distance} m</span>
      </header>
      {body}
      <Feedback feedback={view.feedback} rightText={view.state === "boost" ? "⚡ Boost ready!" : "Correct!"} />
    </div>
  );
}

function BoostButton({ onBoost }: { onBoost: () => void }) {
  const [charge, setCharge] = useState(0);
  const [fired, setFired] = useState(false);
  const holding = useRef(false);
  const level = useRef(0);
  const rev = useRef<Rev | null>(null);
  const lastBuzz = useRef(0);

  useEffect(() => {
    let raf = 0;
    let last = performance.now();
    const loop = (t: number) => {
      const dt = t - last;
      last = t;
      if (!fired) {
        const next = holding.current ? level.current + dt / CHARGE_MS : level.current - dt / DRAIN_MS;
        level.current = Math.max(0, Math.min(1, next));
        rev.current?.set(level.current);
        if (holding.current && t - lastBuzz.current > 220) {
          lastBuzz.current = t;
          navigator.vibrate?.(12);
        }
        if (level.current >= 1) {
          setFired(true);
          holding.current = false;
          rev.current?.stop();
          rev.current = null;
          play("whoosh");
          navigator.vibrate?.([60, 30, 120]);
          onBoost();
        } else if (level.current === 0 && !holding.current && rev.current) {
          rev.current.stop();
          rev.current = null;
        }
        setCharge(level.current);
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      rev.current?.stop();
    };
  }, [fired]);

  // why: if the server didn't take the boost (too early), let the player try again.
  useEffect(() => {
    if (!fired) return;
    const t = setTimeout(() => {
      level.current = 0;
      setFired(false);
    }, BOOST_RETRY_MS);
    return () => clearTimeout(t);
  }, [fired]);

  const press = (e: PointerEvent) => {
    e.preventDefault();
    if (fired) return;
    holding.current = true;
    rev.current ??= startRev();
  };
  const release = () => {
    holding.current = false;
  };
  const r = 44;
  const circ = 2 * Math.PI * r;
  return (
    <main class="boost-screen">
      <h1>{fired ? "⚡ BOOST!" : "Boost ready!"}</h1>
      <p class="muted">{fired ? "The sled races ahead!" : "Hold the button until it's fully charged"}</p>
      <button
        class={`boost-button ${charge > 0 ? "charging" : ""} ${fired ? "fired" : ""}`}
        onPointerDown={press}
        onPointerUp={release}
        onPointerCancel={release}
        onPointerLeave={release}
        onContextMenu={(e) => e.preventDefault()}
        style={{ "--charge": String(charge) }}
      >
        <svg viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r={r} class="ring-bg" />
          <circle cx="50" cy="50" r={r} class="ring" style={{ strokeDasharray: `${circ}`, strokeDashoffset: `${circ * (1 - charge)}` }} />
        </svg>
        <span class="boost-text">{fired ? "⚡" : charge > 0 ? `${Math.round(charge * 100)}%` : "HOLD"}</span>
      </button>
    </main>
  );
}

function SymbolTimer({ index, remainingMs, totalMs }: { index: number; remainingMs: number; totalMs: number }) {
  // why: catch up once, when the symbol starts. Updating the delay on every snapshot would
  // count the time already animated twice and empty the bar early.
  const start = useRef<{ index: number; elapsedMs: number } | null>(null);
  if (!start.current || start.current.index !== index) start.current = { index, elapsedMs: Math.max(0, totalMs - remainingMs) };
  return (
    <div class="trail-timer" role="timer" aria-label="Time left for this symbol">
      <div key={index} class="trail-timer-fill" style={{ animationDuration: `${totalMs}ms`, animationDelay: `-${start.current.elapsedMs}ms` }} />
    </div>
  );
}

function TrailScreen({ view, send }: { view: PlayerSledView; send: Send }) {
  const trail = view.trail;
  const [, rerender] = useState(0);
  const lockedUntil = useRef(0);
  if (trail?.role === "seeker" && trail.lockRemainingMs > 0) lockedUntil.current = performance.now() + trail.lockRemainingMs;
  const locked = performance.now() < lockedUntil.current;
  useEffect(() => {
    if (!locked) return;
    const t = setTimeout(() => rerender((n) => n + 1), lockedUntil.current - performance.now() + 20);
    return () => clearTimeout(t);
  });

  if (!trail || trail.role === "waiting") {
    return (
      <main class="center">
        <div class="sled-emoji">❄️</div>
        <h1>The squad is on the trail</h1>
        <p class="muted">You'll join in at the next level.</p>
      </main>
    );
  }
  if (trail.role === "instructor") {
    return (
      <main class="center instructor">
        {trail.index < trail.total && <SymbolTimer index={trail.index} remainingMs={trail.symbolRemainingMs} totalMs={trail.symbolDurationMs} />}
        <div class="role-tag">📣 You're an INSTRUCTOR</div>
        <p class="muted">Describe this symbol out loud so your teammates can find it!</p>
        <div class="big-symbol" key={trail.symbol}>
          <GlyphSymbol id={trail.symbol} />
        </div>
        <p class="trail-progress">
          Symbol {Math.min(trail.index + 1, trail.total)} of {trail.total} · {trail.found} of {trail.groupSize} found
        </p>
      </main>
    );
  }
  return (
    <main class="trail-seeker">
      <div class="trail-head">
        <b>❄️ Listen to the instructors!</b>
        <span>
          Tap the symbol being described · {Math.min(trail.index + 1, trail.total)} / {trail.total}
        </span>
      </div>
      {trail.index < trail.total && <SymbolTimer index={trail.index} remainingMs={trail.symbolRemainingMs} totalMs={trail.symbolDurationMs} />}
      {trail.done ? (
        <div class="center">
          <div class="big-check">✓</div>
          <h1>Found it!</h1>
          <p class="muted">Wait for the next symbol…</p>
        </div>
      ) : (
        <div class={`symbol-grid ${locked ? "locked" : ""}`}>
          {trail.grid.map((id) => (
            <button key={id} class={`symbol-btn ${trail.hint === id ? "hint" : ""}`} disabled={locked} onClick={() => send({ type: "sled.tap", symbol: id })}>
              <GlyphSymbol id={id} />
            </button>
          ))}
        </div>
      )}
      {locked && <div class="locked-note">✗ Not that one. Listen again!</div>}
    </main>
  );
}

function SledResult({ view }: { view: PlayerSledView }) {
  const r = view.result;
  if (!r) return null;
  return (
    <main class="center">
      <div class="sled-emoji">🛷</div>
      <p class="muted">The squad was caught at</p>
      <div class="final-rank top">
        {r.distance} <span class="unit">m</span>
      </div>
      <p class="big-score">Level {r.level}</p>
      <p class="muted">
        You: {view.me.correct} correct · {view.me.boosts} boost{view.me.boosts === 1 ? "" : "s"} · {view.me.trailHits} symbols found
      </p>
      {r.awards.map((a) => (
        <div key={a} class="award-chip">
          🏆 {a}
        </div>
      ))}
    </main>
  );
}

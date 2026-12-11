import { useEffect, useState } from "preact/hooks";
import type { QuestionError } from "../../shared/mode-views.ts";
import type { HostMsg, JoinInfo } from "../../shared/protocol.ts";
import { musicEnabled, musicVolume, setMusicEnabled, setMusicVolume } from "../shared/music/index.ts";
import { isMuted, setMuted } from "../shared/sounds.ts";
import { Tex, TexList } from "../shared/tex.tsx";
import { setVoiceEnabled, voiceEnabled } from "../shared/voice.ts";

export type Send = (m: HostMsg) => void;

export function toggleFullscreen() {
  if (document.fullscreenElement) void document.exitFullscreen();
  else void document.documentElement.requestFullscreen?.().catch(() => {});
}

export function useFullscreenKey() {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "f" && event.key !== "F") return;
      const target = event.target;
      if (target && "closest" in target && typeof target.closest === "function" && target.closest("input, select, textarea")) return;
      toggleFullscreen();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export function ScreenControls({ voice = false, join }: { voice?: boolean; join?: JoinInfo } = {}) {
  const [muted, setMutedState] = useState(isMuted());
  const [musicOn, setMusicOn] = useState(musicEnabled());
  const [volume, setVolume] = useState(musicVolume());
  const [voiceOn, setVoiceOn] = useState(voiceEnabled());
  const [qrOpen, setQrOpen] = useState(false);

  useEffect(() => {
    if (!join) {
      setQrOpen(false);
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof window.Element && e.target.closest("input, select, textarea")) return;
      if (e.key === "q" || e.key === "Q") setQrOpen((o) => !o);
      else if (e.key === "Escape") setQrOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [!join]);
  return (
    <>
      <div class={`music-ctl ${musicOn ? "" : "off"}`}>
        <button
          class="icon-btn"
          title={musicOn ? "Turn music off" : "Turn music on"}
          aria-label={musicOn ? "Turn music off" : "Turn music on"}
          aria-pressed={musicOn}
          onClick={() => {
            setMusicEnabled(!musicOn);
            setMusicOn(!musicOn);
          }}
        >
          🎵
        </button>
        <input
          type="range"
          min="0"
          max="1"
          step="0.05"
          value={volume}
          aria-label="Music volume"
          title="Music volume"
          disabled={!musicOn}
          onInput={(e) => {
            const v = Number(e.currentTarget.value);
            setMusicVolume(v);
            setVolume(v);
          }}
        />
      </div>
      {voice && (
        <button
          class={`icon-btn voice-btn ${voiceOn ? "" : "off"}`}
          title={voiceOn ? "Turn the announcer voice off" : "Turn the announcer voice on"}
          aria-label={voiceOn ? "Turn the announcer voice off" : "Turn the announcer voice on"}
          aria-pressed={voiceOn}
          onClick={() => {
            setVoiceEnabled(!voiceOn);
            setVoiceOn(!voiceOn);
          }}
        >
          🗣
        </button>
      )}
      {join && (
        <button class="icon-btn" title="Show join QR code (Q)" aria-label="Show join QR code" aria-pressed={qrOpen} onClick={() => setQrOpen(!qrOpen)}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true">
            <path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z" />
            <path d="M14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5z" fill="currentColor" stroke-width="1" />
          </svg>
        </button>
      )}
      <button
        class="icon-btn"
        title={muted ? "Unmute sounds" : "Mute sounds"}
        aria-label={muted ? "Unmute sounds" : "Mute sounds"}
        onClick={() => {
          setMuted(!muted);
          setMutedState(!muted);
        }}
      >
        {muted ? "🔇" : "🔊"}
      </button>
      <button class="icon-btn" title="Fullscreen (F)" aria-label="Toggle fullscreen" onClick={toggleFullscreen}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" aria-hidden="true">
          <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
        </svg>
      </button>
      {join && qrOpen && (
        <div class="join-qr-overlay" onClick={() => setQrOpen(false)}>
          <div class="join-qr-card">
            <div class="join-qr-title">Scan to join or rejoin</div>
            <div class="qr" dangerouslySetInnerHTML={{ __html: join.qrSvg }} aria-label={`QR code for ${join.url}`} role="img" />
            <div class="join-url">{join.url.replace(/^http:\/\//, "").replace(/\/$/, "")}</div>
            <div class="join-qr-hint">Click anywhere or press Esc to close</div>
          </div>
        </div>
      )}
    </>
  );
}

export function ErrorsButton({ shown, onToggle }: { shown: boolean; onToggle: () => void }) {
  return (
    <button class="btn ghost" aria-pressed={shown} onClick={onToggle}>
      {shown ? "🏆 Show results" : "❓ Show errors"}
    </button>
  );
}

export function ErrorsTable({ errors }: { errors: QuestionError[] }) {
  if (errors.length === 0) {
    return (
      <div class="errors">
        <p class="errors-none">No wrong answers. Nice work!</p>
      </div>
    );
  }
  return (
    <div class="errors">
      <table class="errors-table">
        <thead>
          <tr>
            <th class="errors-count"># Wrong answers</th>
            <th>Question</th>
            <th>Correct answer</th>
          </tr>
        </thead>
        <tbody>
          {errors.map((e, i) => (
            <tr key={i}>
              <td class="errors-count">{e.wrong}</td>
              <td>
                <Tex text={e.text} />
              </td>
              <td class="errors-answer">
                <TexList items={e.answers} sep=" / " />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

import { MEMORY_BOARD_SIZES, MEMORY_PODIUM_AWARDS, MEMORY_QUESTIONS_PER_PHASE, MEMORY_URGENT_SECONDS_LEFT } from "../../shared/modes/memory.ts";
import type { HostView } from "../../shared/protocol.ts";
import { themedLabel, themedTrack } from "../../shared/themed-modes.ts";
import { memoryMotionStyle, useCardMotion } from "../shared/memory/card-flips.ts";
import { memoryThemeArt as art, memoryFacePosition, memoryFaceSize } from "../shared/memory/themes.ts";
import type { MusicCue } from "../shared/music/index.ts";
import { ordinal, useCountdown } from "../shared/ui.tsx";
import type { Send } from "./common.tsx";
import type { LobbyModeEntry } from "./lobby-modes.tsx";
import { PacedQuestionIntro, PacedQuestionScreen } from "./paced-question.tsx";
import { PacedStage } from "./paced-stage.tsx";
import { PodiumScreen } from "./podium-screen.tsx";
import "./memory.css";

type MemoryView = Extract<HostView, { kind: "memory" }>;

export const memoryLobby: LobbyModeEntry<"memory"> = {
  label: () => themedLabel("memory"),
  lobbyTrack: () => themedTrack("memory", undefined, "lobby"),
  Settings: ({ children, settings, send }) => (
    <>
      <label class="opt">
        Board size
        <select
          value={settings.boardSize}
          onChange={(event) => {
            const boardSize = MEMORY_BOARD_SIZES[event.currentTarget.selectedIndex];
            if (boardSize !== undefined) send({ type: "host.setModeSettings", mode: "memory", settings: { boardSize } });
          }}
        >
          {MEMORY_BOARD_SIZES.map((size) => (
            <option key={size} value={size}>
              {size}×{size}
            </option>
          ))}
        </select>
      </label>
      {children}
      <span class="opt mode-hint">Correct answers earn chips to turn over pairs of cards on the shared board.</span>
    </>
  ),
};

export function memoryCue(view: MemoryView): MusicCue {
  return { track: themedTrack("memory", undefined, view.phase === "podium" ? "results" : "play") };
}

export function MemoryStage({ view, send, enteredFromLobby }: { view: MemoryView; send: Send; enteredFromLobby: boolean }) {
  const { phase, question } = view;
  return (
    <PacedStage
      phase={phase}
      enteredFromLobby={enteredFromLobby}
      title={view.quiz.title}
      progressLabel={question ? `Question ${(question.index % MEMORY_QUESTIONS_PER_PHASE) + 1} / ${MEMORY_QUESTIONS_PER_PHASE} this phase` : undefined}
      players={view.players}
      join={view.join}
      pacing={view.pacing}
      autoAdvanceTitle="Auto-advance after the answer reveal"
      canAdvance={!!question}
      canSkip={!!question && (phase === "intro" || phase === "open")}
      ignoreButtons
      send={send}
      podium={<MemoryPodium view={view} send={send} />}
    >
      <link rel="preload" as="image" href={art.faces.image} />
      {phase === "intro" && question ? (
        <PacedQuestionIntro question={question} send={send} />
      ) : question ? (
        <PacedQuestionScreen question={question} view={view} send={send} nextLabel={view.revealTurnsNext ? "Reveal turns" : "Next question"} />
      ) : (
        <MemoryBoard view={view} />
      )}
    </PacedStage>
  );
}

function MemoryBoard({ view }: { view: MemoryView }) {
  const phaseKey = `${view.phase}:${view.turn?.id}`;
  const left = useCountdown(view.phaseRemainingMs, phaseKey);
  const { image, names } = art.faces;
  const matched = view.phase === "feedback" && view.feedback?.matched === true;
  const flipBack = view.phase === "turn" || (view.phase === "feedback" && view.feedback?.matched === false);
  const motionOf = useCardMotion({ board: view.board, flipBackInMs: flipBack ? view.phaseRemainingMs : null, matched, resetKey: phaseKey });
  return (
    <main class={`memory-stage ${art.stageClass}`} style={{ "--memory-backdrop": `url("${art.backdrop}")`, "--memory-holly": `url("${art.hollyCorner}")` }}>
      <section class="memory-table" aria-label="Memory board">
        <div class="memory-board-space">
          <div class="memory-board-frame">
            <div
              class="memory-board"
              style={{
                "--memory-size": view.boardSize,
                "--memory-face-image": `url("${image}")`,
                "--memory-face-size": memoryFaceSize,
                ...memoryMotionStyle,
              }}
            >
              {view.board.map((card, position) => {
                const { motion, readsFaceUp, hasFlipBack } = motionOf(position);
                return (
                  <div
                    key={position}
                    class={`memory-card memory-${card.state}${card.state === "down" ? ` ${art.cardBackClass}` : ""}${motion ? ` ${motion}` : ""}`}
                    role="img"
                    aria-label={`Card ${position + 1}, ${card.state === "up" && readsFaceUp ? (names[card.face] ?? "revealed") : card.state === "empty" ? "empty" : "face down"}`}
                    style={card.state === "up" ? { backgroundPosition: memoryFacePosition(card.face) } : undefined}
                  >
                    {hasFlipBack && <span class={`memory-flip-back ${art.cardBackClass}`} aria-hidden="true" />}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </section>
      <aside class="memory-scores">
        <div class="memory-turn">
          <span class="memory-turn-eyebrow">Current turn</span>
          <div class="memory-turn-row">
            <h1>{view.turn?.nickname}</h1>
            {view.phase === "turn" ? (
              <span class={`memory-turn-clock${left <= MEMORY_URGENT_SECONDS_LEFT ? " urgent" : ""}`} aria-label={`${left} seconds left`}>
                {left}s
              </span>
            ) : (
              <span class={`memory-turn-result${view.feedback?.matched ? " matched" : ""}`}>{view.feedback?.matched ? "Matched a pair!" : "Missed"}</span>
            )}
          </div>
        </div>
        <hr class="memory-rail-divider" aria-hidden="true" />
        <h2>Matched pairs</h2>
        <ol>
          {view.players.map((player) => (
            <li key={player.id} class={player.id === view.turn?.playerId ? "memory-active-score" : ""}>
              <div class="memory-score-row">
                <span title={player.nickname}>{player.nickname}</span>
                <strong>{player.pairs}</strong>
              </div>
              <div class="memory-chips" aria-label={`${player.chips} ${player.chips === 1 ? "chip" : "chips"} left`}>
                <PlayerChips chips={player.chips} />
              </div>
            </li>
          ))}
        </ol>
      </aside>
    </main>
  );
}

const MAX_CHIP_TOKENS = 5;

function PlayerChips({ chips }: { chips: number }) {
  if (chips === 0) return <span class="memory-no-chips">No chips</span>;
  if (chips > MAX_CHIP_TOKENS) {
    return (
      <>
        <span class="memory-chip" aria-hidden="true" />
        <span class="memory-chip-count">×{chips}</span>
      </>
    );
  }
  return (
    <>
      {Array.from({ length: chips }, (_, index) => (
        <span key={index} class="memory-chip" aria-hidden="true" />
      ))}
    </>
  );
}

function MemoryPodium({ view, send }: { view: MemoryView; send: Send }) {
  return (
    <PodiumScreen
      view={view}
      send={send}
      class="podium"
      heading={<h1>🏆 Final results</h1>}
      awards={MEMORY_PODIUM_AWARDS}
      awardValues={view.awards}
      below={
        <ol class="rest">
          {(view.podium ?? []).map(({ place, player }) => (
            <li key={player.id}>
              <span class="rest-who">
                {ordinal(place)} {player.nickname}
              </span>
              <span>
                {player.pairs} {player.pairs === 1 ? "pair" : "pairs"}
              </span>
            </li>
          ))}
        </ol>
      }
    />
  );
}

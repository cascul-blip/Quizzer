import type { ComponentChildren } from "preact";
import { useEffect, useRef } from "preact/hooks";
import type { AvatarChoice } from "../../shared/avatars.ts";
import type { Pacing, QuestionView } from "../../shared/mode-views.ts";
import type { GameplayPhase } from "../../shared/protocol.ts";
import { Avatar } from "../shared/avatar-art.tsx";
import { PinBoard, ProjectorPinNote } from "../shared/pin.tsx";
import { play } from "../shared/sounds.ts";
import { Tex, visibleLength } from "../shared/tex.tsx";
import { optionColor, Shape, useCountdown } from "../shared/ui.tsx";
import { AudioClip } from "./audio-clip.tsx";
import type { Send } from "./common.tsx";

// why: dropped phones don't count, because the server closes the question once every connected player has answered.
export function everyoneAnswered(answeredCount: number, players: { connected: boolean }[]): boolean {
  return answeredCount >= players.filter((p) => p.connected).length;
}

export function revealCue(wasOpen: boolean, answeredCount: number, players: { connected: boolean }[]): "timeUp" | "reveal" {
  return wasOpen && !everyoneAnswered(answeredCount, players) ? "timeUp" : "reveal";
}

export function PacedQuestionIntro({ question: q, send }: { question: QuestionView; send: Send }) {
  return (
    <main class="intro" onClick={() => send({ type: "host.skip" })}>
      <div class="intro-num">Question {q.index + 1}</div>
      <h1 class="intro-text">
        <Tex text={q.text} />
      </h1>
      {q.audio && <audio hidden src={`/${q.audio}`} preload="auto" />}
      <div class="intro-bar">
        <div class="intro-fill" style={{ animationDuration: `${q.remainingMs}ms` }} key={q.index} />
      </div>
    </main>
  );
}

type PacedQuestionState = {
  answeredCount: number;
  answerCounts: number[] | null;
  correct: number[] | null;
  pacing: Pacing;
  phase: GameplayPhase;
  players: { connected: boolean }[];
  answerAvatars?: AvatarChoice[][] | null;
};

const LAST_TICK_SECS = 5;
const HIGH_TICK_SECS = 3;

function useOpenTicks(open: boolean, secs: number) {
  const lastTick = useRef(-1);
  useEffect(() => {
    if (!open) {
      // why: consecutive questions can open on the same whole second; without this reset the second question's first tick is skipped.
      lastTick.current = -1;
      return;
    }
    if (secs === lastTick.current) return;
    lastTick.current = secs;
    if (secs > 0 && secs <= LAST_TICK_SECS) play(secs <= HIGH_TICK_SECS ? "tickHigh" : "tick");
  }, [secs, open]);
}

export function PacedQuestionScreen({
  question: q,
  view,
  send,
  nextLabel,
}: {
  question: QuestionView;
  view: PacedQuestionState;
  send: Send;
  nextLabel: string;
}) {
  const open = view.phase === "open";
  const secs = useCountdown(q.remainingMs, `${view.phase}:${q.index}`);
  useOpenTicks(open, secs);

  const { correct, counts, pin } = revealData(q, view.correct, view.answerCounts);
  const maxCount = Math.max(1, ...counts);
  const audio = open ? q.audio : undefined;

  return (
    <main class={`question ${open ? "is-open" : "is-reveal"} ${pin ? "is-pin" : ""}`}>
      <h1 class="q-title">
        <Tex text={q.text} />
      </h1>
      <div class="q-middle">
        <div class="side">
          {open ? (
            <div class={`countdown ${secs <= LAST_TICK_SECS ? "urgent" : ""}`} style={{ "--p": String(secs / q.timeLimitSec) }}>
              <span>{secs}</span>
            </div>
          ) : (
            <div class="side-label">{everyoneAnswered(view.answeredCount, view.players) ? "Everyone answered!" : "Time's up"}</div>
          )}
        </div>
        <div class={audio ? "center-media has-audio" : "center-media"}>
          {pin ? (
            <PinBoard
              image={pin.image}
              spots={pin.spots}
              labels={q.options}
              correctSpotIndexes={open ? undefined : [...correct]}
              revealPickCountsBySpot={open ? undefined : counts}
            />
          ) : !open && q.type !== "text" ? (
            <div class="bars" role="img" aria-label="Answer distribution">
              {q.options.map((_, i) => {
                const c = optionColor(q.type, i);
                return (
                  <div class="bar-col" key={i}>
                    <PickerAvatars avatars={view.answerAvatars?.[i] ?? []} dim={!correct.has(i)} />
                    <div class="bar-count">
                      {correct.has(i) && "✓ "}
                      {counts[i] ?? 0}
                    </div>
                    <div class={`bar opt-${c} ${correct.has(i) ? "" : "dim"}`} style={{ height: `${6 + ((counts[i] ?? 0) / maxCount) * 50}%` }} />
                    <div class={`bar-base opt-${c}`}>
                      <Shape index={c} />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : q.image ? (
            <img class="q-image" src={`/${q.image}`} alt="" />
          ) : (
            !audio && <div class="no-image" />
          )}
          {audio && <AudioClip key={`${q.index}:${audio}`} audio={audio} />}
        </div>
        <div class="side">
          <div class="answered">
            <div class="answered-n">{view.answeredCount}</div>
            <div class="answered-l">answer{view.answeredCount === 1 ? "" : "s"}</div>
          </div>
        </div>
      </div>
      {q.type === "text" && open && <TypingNote />}
      {pin ? (
        <ProjectorPinNote open={open} labels={[...correct].map((i) => q.options[i]!)} />
      ) : (
        (q.type !== "text" || !open) && <OptionTiles question={q} reveal={!open} correct={correct} />
      )}
      <footer class="controls">
        {open ? (
          <button class="btn ghost" onClick={() => send({ type: "host.skip" })}>
            Skip (S)
          </button>
        ) : (
          <NextButton pacing={view.pacing} send={send} label={nextLabel} />
        )}
      </footer>
    </main>
  );
}

export function NextButton({ pacing, send, label }: { pacing: Pacing; send: Send; label: string }) {
  return (
    <button class="btn primary next" onClick={() => send({ type: "host.next" })}>
      {label} {pacing === "auto" ? <span class="auto-note">(auto)</span> : "→"}
    </button>
  );
}

const QUESTION_MEDIUM_CHARS = 80;
const QUESTION_LONG_CHARS = 160;
const TILE_MEDIUM_CHARS = 30;
const TILE_LONG_CHARS = 60;

function lengthClass(chars: number, mediumAfter: number, longAfter: number): string {
  return chars > longAfter ? "long" : chars > mediumAfter ? "medium" : "";
}

function revealData(q: QuestionView, correct: number[] | null | undefined, answerCounts: number[] | null | undefined) {
  return {
    correct: new Set(correct ?? []),
    counts: answerCounts ?? [],
    pin: q.type === "pin" && q.image && q.spots ? { image: q.image, spots: q.spots } : null,
  };
}

function TypingNote() {
  return <p class="typing-note">Type your answer on your phone</p>;
}

function OptionTiles({
  question: q,
  reveal,
  correct,
  className,
  sizeClass,
  singleRow = false,
  counts,
}: {
  question: QuestionView;
  reveal: boolean;
  correct: Set<number>;
  className?: string;
  sizeClass?: string;
  singleRow?: boolean;
  counts?: number[] | null;
}) {
  return (
    <div
      class={["tiles", className, `n${q.options.length}`, sizeClass].filter(Boolean).join(" ")}
      style={singleRow ? { gridTemplateColumns: `repeat(${q.options.length}, minmax(0, 1fr))` } : undefined}
    >
      {q.options.map((text, i) => {
        const c = optionColor(q.type, i);
        const state = reveal ? (correct.has(i) ? "right" : "wrong") : "";
        return (
          <div key={i} class={["tile", `opt-${c}`, state].filter(Boolean).join(" ")}>
            <Shape index={c} />
            <span class="tile-text">
              <Tex text={text} />
            </span>
            {state === "right" && <span class="tick">✓</span>}
            {counts && reveal && q.type !== "text" && <span class="tile-count">{counts[i] ?? 0}</span>}
          </div>
        );
      })}
    </div>
  );
}

export function PacedQuestionBody({
  question: q,
  phase,
  secs,
  correct: correctIndices,
  answerCounts,
  showPinCounts = false,
  showTileCounts = false,
  singleRowTiles = false,
  questionClass,
  tilesClass,
  afterQuestion,
  children,
}: {
  question: QuestionView;
  phase: GameplayPhase;
  secs: number;
  correct?: number[] | null;
  answerCounts?: number[] | null;
  showPinCounts?: boolean;
  showTileCounts?: boolean;
  singleRowTiles?: boolean;
  questionClass?: string;
  tilesClass?: string;
  afterQuestion?: ComponentChildren;
  children?: ComponentChildren;
}) {
  const open = phase === "open";
  const reveal = phase === "reveal";
  useOpenTicks(open, secs);
  const { correct, counts, pin } = revealData(q, correctIndices, answerCounts);
  const questionSize = lengthClass(visibleLength(q.text), QUESTION_MEDIUM_CHARS, QUESTION_LONG_CHARS);
  const longestOption = Math.max(0, ...q.options.map(visibleLength));
  const tileSize = lengthClass(longestOption, TILE_MEDIUM_CHARS, TILE_LONG_CHARS);
  const showTiles = (open || reveal) && !pin && (q.type !== "text" || reveal);
  return (
    <>
      <div class={["split-question", questionClass, questionSize, pin ? "is-pin" : ""].filter(Boolean).join(" ")}>
        <h1>
          <Tex text={q.text} />
        </h1>
        {pin ? (
          <PinBoard
            image={pin.image}
            spots={pin.spots}
            labels={q.options}
            correctSpotIndexes={reveal ? [...correct] : undefined}
            revealPickCountsBySpot={reveal && showPinCounts ? counts : undefined}
          />
        ) : (
          q.image && <img src={`/${q.image}`} alt="" />
        )}
      </div>
      {q.audio &&
        (open ? (
          <AudioClip key={`${q.index}:${q.audio}`} audio={q.audio} />
        ) : phase === "intro" || phase === "confidence" ? (
          <audio hidden src={`/${q.audio}`} preload="auto" />
        ) : null)}
      {afterQuestion}
      {open && q.type === "text" && <TypingNote />}
      {(open || reveal) && pin && <ProjectorPinNote open={open} labels={[...correct].map((i) => q.options[i]!)} />}
      {showTiles && (
        <OptionTiles
          question={q}
          reveal={reveal}
          correct={correct}
          className={["split-tiles", tilesClass, singleRowTiles ? "single-row" : ""].filter(Boolean).join(" ")}
          sizeClass={tileSize}
          singleRow={singleRowTiles}
          counts={showTileCounts ? counts : null}
        />
      )}
      {children}
    </>
  );
}

const MAX_PICKER_AVATARS = 24;

function PickerAvatars({ avatars, dim }: { avatars: AvatarChoice[]; dim: boolean }) {
  if (avatars.length === 0) return <div class="pickers" />;
  const shown = avatars.slice(0, MAX_PICKER_AVATARS);
  const extra = avatars.length - shown.length;
  const size = avatars.length <= 4 ? "lg" : avatars.length <= 10 ? "md" : "sm";
  return (
    <div class={`pickers ${size} ${dim ? "dim" : ""}`}>
      {shown.map((a, k) => (
        <Avatar key={k} choice={a} class="picker" />
      ))}
      {extra > 0 && <span class="picker-more">+{extra}</span>}
    </div>
  );
}

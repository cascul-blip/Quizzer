import type { ComponentChildren } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { QuestionView } from "../../shared/mode-views.ts";
import { PinBoard, PinDragger } from "../shared/pin.tsx";
import { Tex, visibleLength } from "../shared/tex.tsx";
import { LockedChoice, optionColor, Shape, TextAnswer, useCountdown } from "../shared/ui.tsx";
import { Center } from "./common.tsx";

/** why: longer questions are set in smaller type so every screen fits without scrolling. */
const LONG_QUESTION_CHARS = 140;

export function longQuestionClass(text: string): string {
  return visibleLength(text) > LONG_QUESTION_CHARS ? "long" : "";
}

export function PacedQuestionIntro({ question, label }: { question: QuestionView; label: string }) {
  return (
    <Center>
      <p class="muted">{label}</p>
      <h1 class="q-text">
        <Tex text={question.text} />
      </h1>
      <p class="muted">Get ready…</p>
    </Center>
  );
}

function pinAssets(q: QuestionView) {
  return q.type === "pin" && q.image && q.spots ? { image: q.image, spots: q.spots } : null;
}

export interface LockedScreen {
  className?: string;
  heading: string;
  subtitle: string;
  subtitleClassName?: string;
}

export function PacedQuestionAnswering({
  question: q,
  view,
  submit,
  lockedScreen,
  banner,
  disabled = false,
}: {
  question: QuestionView;
  view: { myChoice: number | null; myText: string | null };
  submit: (option: number, text?: string) => void;
  lockedScreen?: LockedScreen;
  banner?: ComponentChildren;
  disabled?: boolean;
}) {
  const [pending, setPending] = useState<number | null>(null);
  const secs = useCountdown(q.remainingMs, `open:${q.index}`);
  useEffect(() => setPending(null), [q.index]);
  const [pendingText, setPendingText] = useState<string | null>(null);
  useEffect(() => setPendingText(null), [q.index]);
  const chosen = view.myChoice ?? pending;
  const typed = view.myText ?? pendingText;

  if (chosen !== null || typed !== null) {
    return (
      <main class={lockedScreen?.className ? `center ${lockedScreen.className}` : "center"}>
        {typed !== null ? <div class="locked-text">{typed}</div> : <LockedChoice type={q.type} index={chosen!} label={q.options[chosen!] ?? ""} />}
        <h1>{lockedScreen?.heading ?? "Answer locked in"}</h1>
        <p class={lockedScreen?.subtitleClassName ?? "muted"}>{lockedScreen?.subtitle ?? "Waiting for the others…"}</p>
      </main>
    );
  }

  const choose = (i: number) => {
    if (disabled) return;
    navigator.vibrate?.(30);
    setPending(i);
    submit(i);
  };
  const submitText = (text: string) => {
    if (disabled) return;
    navigator.vibrate?.(30);
    setPendingText(text);
    submit(0, text);
  };
  const pin = pinAssets(q);
  return (
    <main class="answering">
      <div class="q-head">
        <div class={`timer ${secs <= 5 ? "urgent" : ""}`}>{secs}</div>
        <h2 class={`q-text ${longQuestionClass(q.text)}`}>
          <Tex text={q.text} />
        </h2>
      </div>
      {q.image && !pin && <img class="q-img" src={`/${q.image}`} alt="" />}
      {banner}
      {pin ? (
        <PinDragger key={q.index} image={pin.image} spots={pin.spots} labels={q.options} disabled={disabled} onSubmit={choose} />
      ) : q.type === "text" ? (
        <TextAnswer key={q.index} disabled={disabled} onSubmit={submitText} />
      ) : (
        <div class={`answers n${q.options.length}${disabled ? " is-disabled" : ""}`}>
          {q.options.map((text, i) => {
            const c = optionColor(q.type, i);
            return (
              <button key={i} class={`answer opt-${c}`} onClick={() => choose(i)}>
                <Shape index={c} />
                <span>
                  <Tex text={text} />
                </span>
              </button>
            );
          })}
        </div>
      )}
    </main>
  );
}

export function PacedQuestionAnswerReveal({
  question: q,
  correct,
  choice = null,
  myText = null,
  onlyCorrect = false,
  typedClassName,
}: {
  question: QuestionView;
  correct: number[];
  choice?: number | null;
  myText?: string | null;
  onlyCorrect?: boolean;
  typedClassName?: string;
}) {
  const correctSet = new Set(correct);
  const pin = pinAssets(q);
  const correctTag = `✓ ${correct.length > 1 ? "Correct" : "Answer"}`;
  const indexes = onlyCorrect ? correct : q.options.map((_, i) => i);
  return (
    <>
      {myText !== null && (
        <p class={typedClassName ? `muted ${typedClassName}` : "muted"}>
          You typed: <b>{myText}</b>
        </p>
      )}
      {pin ? (
        <div class="pin-result">
          <PinBoard
            image={pin.image}
            spots={pin.spots}
            labels={q.options}
            correctSpotIndexes={correct}
            placedSpotIndex={choice}
            wrongSpotIndex={choice !== null && !correctSet.has(choice) ? choice : null}
          />
        </div>
      ) : (
        <ul class="reveal-list">
          {indexes.map((i) => {
            const isCorrect = onlyCorrect || correctSet.has(i);
            const isMine = !onlyCorrect && choice === i;
            const c = optionColor(q.type, i);
            const itemClass = onlyCorrect
              ? `reveal-item opt-${c} is-correct`
              : `reveal-item opt-${c} ${isCorrect ? "is-correct" : "is-other"} ${isMine && !isCorrect ? "is-wrong-pick" : ""}`;
            return (
              <li key={i} class={itemClass}>
                <Shape index={c} />
                <span class="t">
                  <Tex text={q.options[i] ?? ""} />
                </span>
                {isCorrect && <span class="tag">{correctTag}</span>}
                {isMine && <span class="tag mine">{isCorrect ? "Your pick" : "✗ Your pick"}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

export function PacedQuestionFeedback({
  question: q,
  result: r,
  myText,
  reward,
  streak = 0,
  children,
}: {
  question: QuestionView;
  result: { choice: number | null; correct: number[]; wasCorrect: boolean };
  myText: string | null;
  reward: string;
  streak?: number;
  children: ComponentChildren;
}) {
  const heading = r.choice === null && myText === null ? "Time's up!" : r.wasCorrect ? "Correct!" : "Wrong";
  return (
    <main class={`result ${r.wasCorrect ? "good" : "bad"}`}>
      <div class="verdict">
        <div class="verdict-icon">{r.wasCorrect ? "✓" : "✗"}</div>
        <h1>{heading}</h1>
        <div class="points">{reward}</div>
        {streak > 0 && <div class="streak-note">🔥 {streak} in a row!</div>}
      </div>
      <p class="q-text small-q">
        <Tex text={q.text} />
      </p>
      <PacedQuestionAnswerReveal question={q} correct={r.correct} choice={r.choice} myText={myText} />
      <p class="standing">{children}</p>
    </main>
  );
}

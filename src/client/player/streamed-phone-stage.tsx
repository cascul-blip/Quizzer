import type { ComponentChildren, JSX } from "preact";
import type { StreamFeedbackView, StreamQuestionView } from "../../shared/mode-views.ts";
import type { ClientMsg } from "../../shared/protocol.ts";
import { useCountdown } from "../shared/ui.tsx";
import { Feedback, StreamQuestion } from "./stream-question.tsx";

export type StreamedPhoneStageView = {
  phase: string;
  question: StreamQuestionView | null;
  feedback: StreamFeedbackView | null;
};

/** why: eight streamed phone modes share these props, so their contract is spelled out here.
 * The phone frame shared by the streamed modes: outer .game frame, header bar, countdown screen,
 * StreamQuestion with streamed.answer dispatch, spinner fallback, Feedback and podium switch.
 *
 * - header / headerClass / afterHeader: contents of <header class="bar ..."> and any bar/banner below it.
 * - countdown / countdownMs / countdownKey: countdown copy (rendered in <main class="center"> above the
 *   countdown number) or a function receiving the countdown seconds for a custom countdown screen.
 * - podium: rendered when view.phase === "podium".
 * - activity: when truthy outside countdown and podium, replaces StreamQuestion and the spinner.
 * - beforeQuestion: rendered directly above StreamQuestion when a question is shown.
 * - showFeedback / rightText: controls whether <Feedback> is mounted (default true) and its correct-answer text.
 * - overlays: extra elements rendered after <Feedback> inside the outer .game container.
 */
export function StreamedPhoneStage({
  view,
  send,
  gameClass = "",
  gameStyle,
  dataTheme,
  headerClass = "",
  header,
  afterHeader,
  countdownMs,
  countdownKey = view.phase,
  countdown,
  podium,
  activity,
  beforeQuestion,
  rightText,
  showFeedback = true,
  overlays,
}: {
  view: StreamedPhoneStageView;
  send: (msg: ClientMsg) => void;
  gameClass?: string;
  gameStyle?: JSX.CSSProperties;
  dataTheme?: string;
  headerClass?: string;
  header: ComponentChildren;
  afterHeader?: ComponentChildren;
  countdownMs: number;
  countdownKey?: string;
  countdown: ComponentChildren | ((secs: number) => ComponentChildren);
  podium: ComponentChildren;
  activity?: ComponentChildren;
  beforeQuestion?: ComponentChildren;
  rightText: string;
  showFeedback?: boolean;
  overlays?: ComponentChildren;
}) {
  const secs = useCountdown(countdownMs, countdownKey);
  const count = Math.max(1, secs);

  let body: ComponentChildren;
  if (view.phase === "countdown") {
    body =
      typeof countdown === "function" ? (
        countdown(count)
      ) : (
        <main class="center">
          {countdown}
          <div class="tower-count">{count}</div>
        </main>
      );
  } else if (view.phase === "podium") {
    body = podium;
  } else if (activity) {
    body = activity;
  } else if (view.question) {
    body = (
      <>
        {beforeQuestion}
        <StreamQuestion question={view.question} onAnswer={(seq, option, text) => send({ type: "streamed.answer", seq, option, text })} />
      </>
    );
  } else {
    body = (
      <main class="center">
        <div class="spinner" />
      </main>
    );
  }

  return (
    <div class={`game ${gameClass}`.trim()} data-theme={dataTheme} style={gameStyle}>
      <header class={`bar ${headerClass}`.trim()}>{header}</header>
      {afterHeader}
      {body}
      {showFeedback && <Feedback feedback={view.feedback} rightText={rightText} />}
      {overlays}
    </div>
  );
}

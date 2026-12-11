import type { ComponentChildren, JSX } from "preact";
import type { StreamedAnswerMsg, StreamFeedbackView, StreamQuestionView } from "../../shared/mode-views.ts";
import type { PhoneView } from "./common.tsx";
import { Feedback, StreamQuestion } from "./stream-question.tsx";

type StreamedPhoneView = Extract<
  PhoneView,
  {
    question: StreamQuestionView | null;
    feedback: StreamFeedbackView | null;
  }
>;

export type StreamedPhoneStageView = Pick<StreamedPhoneView, "phase" | "question" | "feedback">;

type Countdown = { kind: "standard"; seconds: number; copy: ComponentChildren } | { kind: "custom"; content: ComponentChildren };

export function StreamedPhoneStage({
  view,
  send,
  gameClass = "",
  gameStyle,
  dataTheme,
  headerClass = "",
  header,
  afterHeader,
  countdown,
  podium,
  activity,
  beforeQuestion,
  feedbackText,
  overlays,
}: {
  view: StreamedPhoneStageView;
  send: (msg: StreamedAnswerMsg) => void;
  gameClass?: string;
  gameStyle?: JSX.CSSProperties;
  dataTheme?: string;
  headerClass?: string;
  header: ComponentChildren;
  afterHeader?: ComponentChildren;
  countdown: Countdown;
  podium: ComponentChildren;
  activity?: ComponentChildren;
  beforeQuestion?: ComponentChildren;
  feedbackText: string | null;
  overlays?: ComponentChildren;
}) {
  let body: ComponentChildren;
  if (view.phase === "countdown") {
    body =
      countdown.kind === "custom" ? (
        countdown.content
      ) : (
        <main class="center">
          {countdown.copy}
          <div class="tower-count">{Math.max(1, countdown.seconds)}</div>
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
      {feedbackText !== null && <Feedback feedback={view.feedback} rightText={feedbackText} />}
      {overlays}
    </div>
  );
}

import type { ComponentChildren, JSX } from "preact";
import { useState } from "preact/hooks";
import type { QuestionError, SubAward } from "../../shared/mode-views.ts";
import type { PodiumAward } from "../../shared/shared-mode-entry.ts";
import type { Send } from "./common.tsx";
import { ErrorsButton, ErrorsTable } from "./common.tsx";

interface PodiumScreenProps<K extends string> {
  view: { quiz: { id: string }; errors: QuestionError[] | null };
  send: Send;
  /** why: each mode styles its own screen, so the classes are the mode's in full. */
  class: string;
  style?: JSX.CSSProperties;
  background?: ComponentChildren;
  heading: ComponentChildren;
  intro?: ComponentChildren;
  children?: ComponentChildren;
  awards?: readonly PodiumAward<K>[];
  awardValues?: Readonly<Record<K, SubAward | null>> | null;
  awardsClass?: string;
  below?: ComponentChildren;
  footnote?: ComponentChildren;
  after?: ComponentChildren;
}

/** why: the Errors toggle hides children, awards and below; intro and footnote stay. */
export function PodiumScreen<K extends string>(props: PodiumScreenProps<K>) {
  const { view, send, awards = [] } = props;
  const [showErrors, setShowErrors] = useState(false);
  return (
    <main class={props.class} style={props.style}>
      {props.background}
      {props.heading}
      {props.intro}
      {showErrors ? (
        <ErrorsTable errors={view.errors ?? []} />
      ) : (
        <>
          {props.children}
          {awards.length > 0 && (
            <div class={props.awardsClass ? `awards ${props.awardsClass}` : "awards"}>
              {awards.map((award) => (
                <Award key={award.key} award={award} winner={props.awardValues?.[award.key] ?? null} />
              ))}
            </div>
          )}
          {props.below}
        </>
      )}
      {props.footnote}
      <footer class="controls">
        <ErrorsButton shown={showErrors} onToggle={() => setShowErrors(!showErrors)} />
        <button class="btn ghost" onClick={() => send({ type: "host.open", quizId: view.quiz.id })}>
          ↻ Play again
        </button>
        <button class="btn primary" onClick={() => send({ type: "host.close" })}>
          Done
        </button>
      </footer>
      {props.after}
    </main>
  );
}

function Award({ award, winner }: { award: PodiumAward; winner: SubAward | null }) {
  return (
    <div class="award">
      <div class="award-icon" aria-hidden="true">
        {award.icon}
      </div>
      <div>
        <div class="award-title">{award.label}</div>
        <div class="award-who">{winner ? winner.nicknames.join(", ") : "—"}</div>
        {winner && <div class="award-value">{award.valueText ? award.valueText(winner.value) : `${winner.value} ${award.unit}`}</div>}
      </div>
    </div>
  );
}

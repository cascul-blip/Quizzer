import { useEffect, useRef } from "preact/hooks";
import type { HostView } from "../../shared/protocol.ts";
import { Avatar } from "../shared/avatar-art.tsx";
import type { MusicCue } from "../shared/music/index.ts";
import { play } from "../shared/sounds.ts";
import { ordinal, StreakBadge } from "../shared/ui.tsx";
import type { Send } from "./common.tsx";
import { NextButton, PacedQuestionIntro, PacedQuestionScreen } from "./paced-question.tsx";
import { PacedStage } from "./paced-stage.tsx";
import { PodiumScreen } from "./podium-screen.tsx";
import { revealCue } from "./reveal-cue.ts";

type GameView = Extract<HostView, { kind: "classic" }>;

export function classicCue(view: GameView): MusicCue {
  if (view.phase === "podium") return { track: "classic-results" };
  if (view.phase === "reveal" || view.phase === "leaderboard") return { track: "classic-leaderboard" };
  const q = view.question;
  if (view.phase === "open" && q) {
    return { track: "classic-question", intensity: 0.2, rampTo: 1, rampMs: q.remainingMs, key: `q${q.index}-open` };
  }
  return { track: "classic-question", intensity: 0.1, key: `q${q?.index ?? 0}-intro` };
}

export function ClassicStage({ view, send, enteredFromLobby }: { view: GameView; send: Send; enteredFromLobby: boolean }) {
  const prev = useRef<GameView | null>(null);

  useEffect(() => {
    const p = prev.current;
    prev.current = view;
    if (p && view.phase !== p.phase && view.phase === "reveal") play(revealCue(p.phase === "open", view.answeredCount, view.players));
  }, [view]);

  return (
    <PacedStage
      phase={view.phase}
      enteredFromLobby={enteredFromLobby}
      title={view.quiz.title}
      progressLabel={view.question ? `Question ${view.question.index + 1} / ${view.question.total}` : undefined}
      players={view.players}
      join={view.join}
      pacing={view.pacing}
      autoAdvanceTitle="Auto-advance after the reveal and leaderboard"
      canSkip={view.phase === "open" || view.phase === "intro"}
      send={send}
      podium={<Podium view={view} send={send} />}
    >
      <PhaseView view={view} send={send} />
    </PacedStage>
  );
}

function PhaseView({ view, send }: { view: GameView; send: Send }) {
  switch (view.phase) {
    case "intro":
      return <PacedQuestionIntro question={view.question!} send={send} />;
    case "open":
    case "reveal":
      return (
        <PacedQuestionScreen
          question={view.question!}
          view={view}
          send={send}
          nextLabel={view.question!.index + 1 >= view.question!.total ? "Final results" : "Leaderboard"}
        />
      );
    case "leaderboard":
      return <Leaderboard view={view} send={send} />;
    case "podium":
      return null;
  }
}

function Leaderboard({ view, send }: { view: GameView; send: Send }) {
  const top = view.leaderboard.slice(0, 5);
  return (
    <main class="leaderboard">
      <h1>Leaderboard</h1>
      <ol class="lb-list">
        {top.map((p, i) => (
          <li key={p.id} class="lb-row" style={{ animationDelay: `${i * 80}ms` }}>
            <span class="lb-rank">{p.rank}</span>
            <Avatar choice={p.avatar} class="lb-avatar" />
            <span class="lb-name">
              {p.nickname}
              <StreakBadge streak={p.streak} />
            </span>
            {p.lastQuestionPoints > 0 && <span class="lb-delta">+{p.lastQuestionPoints}</span>}
            <span class="lb-score">{p.score.toLocaleString()}</span>
          </li>
        ))}
      </ol>
      <footer class="controls">
        <NextButton pacing={view.pacing} send={send} label="Next question" />
      </footer>
    </main>
  );
}

function Podium({ view, send }: { view: GameView; send: Send }) {
  const lb = view.leaderboard;
  const byPlace = (rankIdx: number) => lb[rankIdx];
  const places = [
    { entry: byPlace(1), cls: "second" },
    { entry: byPlace(0), cls: "first" },
    { entry: byPlace(2), cls: "third" },
  ];
  return (
    <PodiumScreen view={view} send={send} class="podium" heading={<h1>🏆 Final results</h1>}>
      <div class="podium-blocks">
        {places.map(({ entry, cls }) =>
          entry ? (
            <div key={cls} class={`place ${cls}`}>
              <div class="place-avatar">
                <Avatar choice={entry.avatar} title={entry.nickname} />
              </div>
              <div class="place-name">
                {entry.nickname}
                <StreakBadge streak={entry.streak} />
              </div>
              <div class="place-score">{entry.score.toLocaleString()}</div>
              <div class="place-block">{ordinal(entry.rank)}</div>
            </div>
          ) : (
            <div key={cls} class={`place ${cls} empty`} />
          ),
        )}
      </div>
      {lb.length > 3 && (
        <ol class="rest" start={4}>
          {lb.slice(3).map((p) => (
            <li key={p.id}>
              <span class="rest-who">
                {ordinal(p.rank)} <Avatar choice={p.avatar} class="rest-avatar" /> {p.nickname}
                <StreakBadge streak={p.streak} />
              </span>
              <span>{p.score.toLocaleString()}</span>
            </li>
          ))}
        </ol>
      )}
    </PodiumScreen>
  );
}

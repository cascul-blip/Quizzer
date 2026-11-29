/** Actual phone UI with deterministic Christmas pictures; serve.ts --symbols. */
import { render } from "preact";
import { useState } from "preact/hooks";
import { SledPlayer } from "../../src/client/player/sled.tsx";
import { CHRISTMAS_GLYPHS, glyphId } from "../../src/shared/glyphs.ts";
import type { PlayerSledView } from "../../src/shared/modes/sled.ts";
import "../../src/client/shared/theme.css";
import "../../src/client/player/player.css";

function Preview() {
  const query = new URLSearchParams(location.search);
  const index = Number(query.get("symbol") || 0) % CHRISTMAS_GLYPHS.length;
  const symbol = CHRISTMAS_GLYPHS[index]!;
  const target = glyphId(symbol);
  const [done, setDone] = useState(false);
  const [locked, setLocked] = useState(false);
  const timer = { index: 0, total: 5, symbolRemainingMs: 8000, symbolDurationMs: 8000 };
  const same = CHRISTMAS_GLYPHS.filter((g) => g.family === symbol.family && glyphId(g) !== target).slice(0, 3);
  const other = CHRISTMAS_GLYPHS.filter((g) => g.family !== symbol.family).slice(0, 2);
  const grid = [glyphId(same[0]!), glyphId(other[0]!), target, glyphId(same[1]!), glyphId(other[1]!), glyphId(same[2]!)];
  const view: PlayerSledView = {
    kind: "sled",
    phase: "trail",
    title: "Christmas symbols",
    level: 1,
    distance: 100,
    phaseRemainingMs: 100000,
    me: { id: "preview", nickname: "Holly", avatar: { avatar: "fox", accessory: "scarf" }, correct: 4, boosts: 1, trailHits: 0 },
    state: "waiting",
    towardBoost: 0,
    question: null,
    feedback: null,
    result: null,
    trail: query.has("instructor")
      ? { role: "instructor", symbol: target, found: 1, groupSize: 3, ...timer }
      : { role: "seeker", grid, done, lockRemainingMs: locked ? 1000 : 0, hint: query.has("solo") ? target : null, ...timer },
  };
  return (
    <SledPlayer
      view={view}
      send={(message) => {
        if (message.type !== "sled.tap") return;
        if (message.symbol === target) setDone(true);
        else {
          setLocked(true);
          setTimeout(() => setLocked(false), 1000);
        }
      }}
    />
  );
}
render(<Preview />, document.getElementById("app")!);

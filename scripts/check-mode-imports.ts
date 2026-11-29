// why: a mode importing another mode's screen hid shared code there (Award lived in tower.tsx), so copies drifted; shared screen code belongs in a shared module.
import { readdirSync, readFileSync } from "node:fs";

const modes = new Set(
  readdirSync("src/shared/modes")
    .filter((f) => f.endsWith(".ts"))
    .map((f) => f.slice(0, -3)),
);
const importFrom = /from\s+"\.\/([\w-]+)\.tsx?"/g;
const failures: string[] = [];

for (const dir of ["src/client/host", "src/client/player"]) {
  for (const file of readdirSync(dir)) {
    const mode = file.replace(/\.tsx?$/, "");
    if (!modes.has(mode) || mode === file) continue;
    const lines = readFileSync(`${dir}/${file}`, "utf8").split("\n");
    lines.forEach((text, i) => {
      for (const [, target] of text.matchAll(importFrom)) {
        if (target !== mode && modes.has(target)) {
          failures.push(`${dir}/${file}:${i + 1}: imports another mode's screen (./${target}); move the shared code to a shared module`);
        }
      }
    });
  }
}

for (const f of failures) console.error(f);
process.exit(failures.length ? 1 : 0);

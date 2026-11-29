// why: an unseeded Math.random in a test plays a different game each run, so a failure can't be replayed; pass a seeded rng or a fixed function instead.
import { readdirSync, readFileSync } from "node:fs";

const failures: string[] = [];
for (const file of readdirSync("tests", { recursive: true, encoding: "utf8" })) {
  if (!/\.tsx?$/.test(file)) continue;
  readFileSync(`tests/${file}`, "utf8")
    .split("\n")
    .forEach((text, i) => {
      if (text.includes("Math.random")) failures.push(`tests/${file}:${i + 1}: uses Math.random; pass a seeded rng so the run can be replayed`);
    });
}

for (const f of failures) console.error(f);
process.exit(failures.length ? 1 : 0);

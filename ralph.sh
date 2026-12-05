#!/usr/bin/env bash
# Loop Claude over open GitHub issues until none remain.
set -euo pipefail

MAX_ITERATIONS="${MAX_ITERATIONS:-50}"
DONE_TOKEN="<<ALL_ISSUES_COMPLETE>>"
cd "$(dirname "$0")"
touch progress.txt

PROMPT=$(cat <<EOF
You are working through this repo's GitHub issues one at a time.

1. Read the open issues in this repo (use \`gh issue list\` and \`gh issue view\`), the open PRs (\`gh pr list\`), and progress.txt to see what earlier runs already did.
2. Pick the lowest-numbered open issue that has no open PR and is not marked done in progress.txt.
3. Start from an up-to-date main: \`git checkout main && git pull --ff-only\`, then create a branch for the issue (e.g. \`issue-<number>-<short-slug>\`).
4. Complete the issue fully, following AGENTS.md. Run \`bun run check\` and make it pass.
5. Commit your changes on that branch, push it, and open a PR against main with \`gh pr create\`. The PR body must include "Closes #<number>".
6. Switch back to main (\`git checkout main\`), then append a short entry to progress.txt: date, issue number, PR URL, what you did, and anything left unfinished. Do not commit progress.txt.

Do exactly ONE issue per run, then stop.
If every open issue already has an open PR or is done in progress.txt, make no changes and reply with exactly: $DONE_TOKEN
EOF
)

for ((i = 1; i <= MAX_ITERATIONS; i++)); do
  echo "=== Iteration $i ($(date '+%F %T')) ==="
  output=$(claude --permission-mode acceptEdits -p "$PROMPT" 2>&1 | tee /dev/stderr) || {
    echo "claude exited with an error; stopping." >&2
    exit 1
  }
  if grep -qF "$DONE_TOKEN" <<<"$output"; then
    echo "All issues complete after $i iteration(s)."
    exit 0
  fi
done

echo "Reached MAX_ITERATIONS=$MAX_ITERATIONS without finishing." >&2
exit 1

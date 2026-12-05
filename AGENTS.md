## Agent skills

### Issue tracker

Track Quizzer issues and specs in GitHub Issues. See `docs/agents/issue-tracker.md`.

Before reporting implementation complete, account for every requirement in the issue or spec, including named test scenarios. Implement and verify each one, or report what remains and why.

### Triage labels

Use the five labels in `docs/agents/triage-labels.md` when triaging issues.

### Domain docs

Quizzer uses one root glossary and one directory for architecture decisions.
See `docs/agents/domain.md` before exploring the codebase.

### Formal verification

For changes to quiz write locking, revision checks, or atomic quiz replacement, follow [verify-quiz-write-isolation](.claude/skills/verify-quiz-write-isolation/SKILL.md).

### Review

Changing a session, the Paced question round or the QuestionStream, extracting logic into a shared module, or moving a mode onto any of them: pick test seams by the Extractions section in `CODING_STANDARDS.md`, which requires a direct test against the shared module, and run the Standards review on the working tree before committing. The branch is not ready to push until that review has run; put its verdict in your final report.

### Building

`bun run build` replaces the `dist/` executables the user runs; check the build with `bun run build -- linux --outdir <scratch dir>`. Run `bun run format` after a codemod. Run all `bun` commands outside the sandbox (`bun` is not on the sandbox `PATH`, and server tests listen on loopback). A fresh git worktree has no `node_modules`; symlink it from the main checkout (`ln -s <main-repo>/node_modules node_modules`) or run `bun install --frozen-lockfile` first.

For phone and projector component DOM tests, use the shared Happy DOM and Preact fixture in `tests/phone-dom.ts`.

### Game modes

Game mode changes, lobby handoff, or host controls: read `docs/agents/game-modes.md`.

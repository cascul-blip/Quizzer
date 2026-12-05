---
name: verify-quiz-write-isolation
description: Check that a stale Quizzer editor save cannot erase a question that MCP added to the same quiz. Use when changing the quiz revision guard, SQLite writer lock, or atomic quiz JSON replacement.
---

# Verify quiz write isolation

An editor save based on an older quiz revision must conflict if MCP has already published a question addition. Otherwise, saving an open editor tab can silently erase the new question.

## Run the check

From the repository root, use the Bun version pinned in [`mise.toml`](../../../mise.toml), currently 1.4.2. Install the locked dependencies with `bun install --frozen-lockfile` if needed. Run Bun outside the Codex sandbox as required by `AGENTS.md`.

```sh
bun run scripts/verify-quiz-write-isolation.ts
```

The script exhaustively explores a finite state model in breadth-first order, then runs deterministic probes against `QuizStore` with real SQLite and temporary quiz files. Exit zero means the current model held, both deliberately broken models produced counterexamples, and the real store probes passed. Each counterexample is a shortest sequence of editor and MCP steps. In the model with no writer lock, the editor reads the old revision, MCP publishes its question, and the editor then replaces the JSON using the earlier read.

If the current model fails, map each step to the production operation below. If the ordering can happen in production, report the sequence and the lost change. If the ordering depends on a model step that the code cannot take, correct that step and keep the property. If the model passes and a store probe fails, inspect the real revision comparison, the writer lock’s lifetime, and the failing assertion. A matching old revision followed by a published MCP edit must never let the old draft replace the file.

## Scope and coverage

The model starts with one existing quiz and its revision already open in one editor. It models one guarded editor save and one MCP question addition, with every interleaving of lock acquisition, read or revision rejection, atomic publication, and lock release. Either writer may exit at any step and release its SQLite lock. An exit after publication leaves the published JSON in place. Waiting for the lock adds no state change, and the model abstracts revisions as distinct versions. It assumes SQLite gives exclusive writers on the same lock file and a successful rename publishes the whole replacement.

The real store probes validate both save orders and hold a competing SQLite writer lock while each write starts. They use separate `QuizStore` instances and connections in one Bun process. The model covers independent-process interleavings under the stated assumptions. HTTP and MCP transport, process-exit behavior of the SQLite runtime, filesystem or power failures, lock timeout and progress, unguarded saves, legacy timestamps, deletes, and more than two writes are outside scope.

| Model step | Production code |
| --- | --- |
| Enter the editor or MCP write | The quiz `PUT` route in [`src/server/http.ts`](../../../src/server/http.ts) passes the open revision to `replace`. The question addition tool in [`src/server/mcp/tools.ts`](../../../src/server/mcp/tools.ts) calls `addQuestion`. |
| Acquire and release the writer lock | `QuizStore.withWriteLock` in [`src/server/quiz/store.ts`](../../../src/server/quiz/store.ts) uses `BEGIN IMMEDIATE`, runs the synchronous callback under that lock, and closes the connection in `finally`. |
| Read and check the revision | `QuizStore.replace` reads and checks the revision of the raw JSON within the lock. `addQuestion` reads via `editQuestions` under the same lock. |
| Publish the next quiz revision | `QuizStore.write` calls `writeAtomic`, whose `renameSync` publishes the updated JSON. |

Last matched to production at commit `ce0851116018d9df2e3d1f838f665387493e965b`. Review the listed code when a covered path changes. Update the model and probes if the intended behavior or publication boundaries change. Move the sync commit forward only after confirming the mapping and rerunning the check against the new code.

## Verify that the check can fail

In a scratch checkout with the script and dependencies, remove the object revision comparison and its `ConflictError` from `QuizStore.replace`. Run the command and expect the real store probe to fail because the stale save succeeds. Separately, restore the comparison and skip the `BEGIN IMMEDIATE` statement in `QuizStore.withWriteLock`. Run again and expect the real store probe to report publication while another connection holds the lock. Discard the scratch changes and rerun on the original code. The script itself verifies that the two corresponding model variants both yield a counterexample.

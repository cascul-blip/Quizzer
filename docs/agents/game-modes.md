# Mode docs

Design notes for the app and individual modes live in `docs/modes/`. [Quizzer](../modes/Quizzer.md) holds the original requirements for the app.

Issues and docs name a mode by its plain name; the code uses its key (`src/server/game/<key>.ts`, `src/shared/modes/<key>.ts`, `kind: "<key>"`).

| Mode | Key | Design notes |
| --- | --- | --- |
| Classic | `classic` | |
| Tallest Tower | `tower` | |
| Sled Squad | `sled` | |
| Tower Fight | `fight` | |
| Robot Attack | `robot` | [Robot Attack](../modes/Robot%20Attack.md) |
| Land Grab | `land` | [Land Grab](../modes/Land%20Grab.md) |
| Racer | `racer` | [Racer](../modes/Racer.md) |
| Cup of Death | `cup` | [Cup of Death](../modes/Cup%20of%20Death.md) |
| Kingdom Siege | `siege` | |
| Showdown | `duel` | [Showdown](../modes/Showdown.md) |
| Gift Grab | `gift` | |
| Memory Game | `memory` | [Memory Game](../modes/Memory%20Game.md) |

Add a new mode's row here, and put its design notes in `docs/modes/`.

Robot Attack uses the seasonal snowman artwork while `ROBOT_SKIN` is `"snowman"`. To restore the standard artwork after the season, set it to `"robot"` in [robot-skin.ts](../../src/client/shared/robot-skin.ts).

# Lobby handoff

GameHub gives the mode entry the quiz, choices, player identities and team assignments, then installs the game before activation. The sessions adopt them: `StreamedSession.fromLobby` for the Streamed modes and `PacedSession.fromLobby` for the four paced modes (Classic, Racer, Showdown, Memory Game), whose entries `pacedModeEntry` builds. It remembers the lobby choices after activation succeeds. If activation fails, GameHub restores the lobby and disposes of the new game.

Before moving ownership or migrating handoff tests, match each case to existing hub coverage in [hub.test.ts](../../tests/hub.test.ts), [host-commands.test.ts](../../tests/host-commands.test.ts), and [lobby-handoff.test.ts](../../tests/lobby-handoff.test.ts). Add tests for gaps and keep one test for each identical scenario.

| Host command in the lobby | Empty lobby | At least one player |
| --- | --- | --- |
| Start (`host.start`) | Refuse and keep the lobby open for retry. | Launch the selected game mode. |
| Next (`host.next`) | Refuse and keep the lobby open for retry. | Start Classic even when another mode is selected. |
| End (`host.end`) | Go straight to the Classic podium even when another mode is selected. | Go straight to the Classic podium even when another mode is selected. |

The Lobby selects playable questions for the mode that will run. Paced modes receive the full quiz. Streamed modes skip Audio questions. The projector lobby shows the playable question count and the number of Audio questions the selected mode will skip. If skipping Audio leaves no questions, Start is disabled and the server keeps the lobby open. GameHub validates the Audio clips in the handoff quiz before starting play. End can still go straight to the Classic podium without the clips.

# Adding or removing a game mode

The [mode entry ADR](../adr/0002-route-game-behavior-through-mode-entries.md) records the rationale for the registries and import boundaries.

A mode's server knowledge lives in its entry: a `ModeEntry` (`src/server/game/mode-entry.ts`) exported from the mode's own file in `src/server/game/`, collected in `MODES` (`src/server/game/modes.ts`). `MODES` is typed over `GameMode`, so a mode without an entry is a compile error. The hub, lobby and handoff look the entry up by `game.runningMode` and never branch on the mode; `tests/standards.test.ts` enforces that.

Lobby imports the registry. Put code that needs both Lobby and the registry in a separate module, as in [phone message dispatch](../../src/server/game/phone-message-dispatch.ts). The cycle check in `tests/standards.test.ts` includes type-only imports. When a refactor breaks a listed cycle, remove its entry from `KNOWN_CYCLES`. Keep that list limited to the cycles grandfathered by the check.

Every mode ends through its Game finish (`GameFinish` in `src/server/game/phase-timer.ts`), built on its phase timer (the paced modes use `paced.phases`). Call `gameFinish.finish()` from `end()` and from wherever play runs out; pass only the mode's own clean-up, and check `gameFinish.finished` for "already over". The paced modes (Classic, Racer, Duel, Memory Game) own theirs through their Paced session (`src/server/game/paced-session.ts`): call `session.end()` and check `session.finished` instead. Finishing cancels every timer, the phase's and every slot, so no mode keeps a timer running on the podium (Classic, Showdown, Racer, Memory Game and Kingdom Siege used to). The clean-up runs before the podium is entered: Kingdom Siege computes its result there and Cup of Death pours the rest of the reveal. Memory Game no longer catches finish errors itself.

The hub reaches a running game's lifecycle commands (byToken, kick, setConnected, end, dispose) through the mode entry's `session(game)`, never through the game class, and joins a phone through the entry's `join(game, nickname, avatar)`: `streamedModeEntry` fills it from the Streamed session, and `pacedModeEntry` fills it from the Paced session; paced modes add the pacing commands (setPacing, next, skip) from the session (Classic, Racer, Showdown, Memory Game); callers reach them on `game.session`, never on the game class. The Paced session owns those commands: a mode that intercepts next or skip passes `onNext`/`onSkip` returning true when it handled the command, and `onSetPacing` to reschedule its own phases; it takes answers with `session.answer`, whose record hook shapes the stored answer and scores the player before the question can close; runs its extra phases with `session.schedule`/`enterPhase`/`cancelPhase` (refused before `start()` and after the game finishes, like `begin`/`intro`/`open`); and spreads `session.hostHeader()`/`phoneHeader()` into its views. The header carries phase, pacing and the answered count (counted only while a question is open or revealed; Classic passes `countsAnsweredOnPodium`, Showdown overrides it to count duelists only), and `"remaining"` or `"remaining and duration"` adds `phaseRemainingMs`/`phaseDurationMs` for a mode whose view shows them. A mode reads `revealElapsedMs()` and a phase deadline (`session.phaseEndsAt()`) from the session (Classic, Racer, Showdown, Memory Game). The hub reads a Paced game's choices through `stateOf`, which joins the game's `setup` with the session's pacing. Modes write no forwarders: work a mode must do as the game ends or is disposed goes in the Streamed session's `onEnd` and `onDispose` hooks (Kingdom Siege, Tower Fight, Gift Grab), and a mode ends itself with `session.end()`. Gameplay messages still go through `handle` (ADR-0002).

A ranked mode hands its Game finish (`GameFinish`) a `podium` step, which builds the Podium (`src/server/game/podium.ts`, GLOSSARY.md) once after the clean-up and keeps it (`gameFinish.podium`); if building throws, an empty Podium stands in so the host still reaches the podium and the results download, and the error goes to whoever called `finish()`. The mode gives it its entries, Standings order, a way to find a player's entry, and its awards (labels in the shared mode entry's `awards`, values in the server mode file). The shared mode file also lists each award's icon and unit or wording with `podiumAwards`, in the order the projector's Podium screen (`src/client/host/podium-screen.tsx`) shows them; every mode's podium goes through that screen, which owns the awards, the Errors toggle and Play again and Done. The podium screen, the phone's result and the results sheet read only from it. Robot Attack, Classic, Showdown, Tallest Tower, Land Grab, Racer, Cup of Death, Tower Fight, Gift Grab, Sled Squad and Memory Game use it (the team modes rank teams; Land Grab finds a conquered player's entry by the team they started on). Every award follows the one rule, highest value wins: Cup of Death's Unluckiest (earliestFirstCupOut) scores rounds from the knockout to the end, so the earliest is highest. A player missing from the Podium (`result()` is null) gets no result on their phone. Classic and Showdown's View batching shares only live Standings and arenas, never the podium.

Kingdom Siege's award labels depend on the theme: `siegeAwardLabels(theme)` in its shared mode file gives them to the server and the podium screen. Its Podium has no places to show; it orders the results sheet (gold earned, then correct answers). Everyone tied on archer kills shares Top archer.

When a game finishes, GameHub logs failures from the results sheet and the mode's finish hook separately so the game can publish the podium. [The game mode tests](../../tests/game-modes.test.ts) verify podium delivery for every mode when results preparation fails.

The projector and the phone have a mode entry each, collected the same way: `HOST_MODES` (`src/client/host/modes.tsx`) holds the mode's stage, its music cue and its lobby part, and `PLAYER_MODES` (`src/client/player/modes.tsx`) its phone screen and lobby banner. Both are typed over `GameMode`. Each `main.tsx` looks the entry up by `view.kind`, which is the mode, and never branches on the mode, and neither does `src/client/host/music-cues.ts`, which plays the entry's cue; `tests/standards.test.ts` enforces that for all three files. The server sends dedicated projector and joined-phone lobby views with `kind: "lobby"`. The projector, phone and music handler use that kind to select the lobby and use its selected mode for settings, banners and lobby music. Classic and Memory Game keep their server classes in `classic.ts` and `memory.ts` and their server mode entries in `classic-entry.ts` and `memory-entry.ts`.

Keep rules shared by game engines and browser views usable in both runtimes. Put runtime-neutral dependencies alongside the shared rules. The Showdown ladder, Racer lever rules, and Kingdom Siege prices are examples.

The lobby part of a projector entry (`LobbyModeEntry`) is the mode's line in the Game mode menu, its settings panel with its hint text, an optional preview below the settings, and its lobby track, the music the lobby plays while the mode is selected. The projector lobby and its music selection both look up the selected mode in `HOST_MODES`.

The [shared mode entry](../../GLOSSARY.md#language) for each mode lives in `src/shared/modes/<mode>.ts`. The entries are collected in `SHARED_MODES` (`src/shared/mode-entries.ts`). `GameMode` is the keys of `SHARED_MODES`, and `dispatchPhoneMessage` checks which shared mode entry lists a phone message and invokes that mode’s server handler when its game is running. The server's `ModeEntry` spreads the shared mode entry, and the phone's `banner` must be set exactly when `lobbyBanner` is (compiler). The lobby draws the Pacing and Shuffle question order rows for a paced mode and hands them to its settings panel, which places them (`tests/lobby-modes.test.ts` checks it does), and the Protect from abuse row for a mode that protects. On the server, a `ModeEntry`'s `pacing` must be a function exactly when the mode is paced (compiler), and the lobby handoff decides Protect from abuse from the flag and the host’s setting, then includes the effective value in the handoff facts.

The following checklist covers adding a mode. "Compiler" marks the places where `bun run typecheck` reports a mode that is missing. The others fail silently:

- [ ] `src/shared/modes/<mode>.ts`: the mode's own protocol types (phase, settings, views, constants), its phone message union (`<Mode>Msg`, for example `TowerMsg`), and its shared mode entry (`<mode>Shared`, built with `sharedModeEntry<ModeProtocol<...>>()`): the mode's one plain name, its flags, `lobbyBanner`, and `msgTypes`, which the compiler holds to exactly the union's message types. Supply the message union, stored settings type (`NoSettings` for a mode without settings), host view and phone view to `ModeProtocol`. Give it a fifth type argument if the host sends a different settings shape. Both gameplay views must use the mode key as their `kind` (compiler). `protocol.ts` derives the gameplay messages, settings, views and phases from `SHARED_MODES`. A streamed-question mode lists the shared `StreamedAnswerMsg` (`streamed.answer`) in its union and builds its server mode entry with `streamedModeEntry` (`src/server/game/mode-entry.ts`), which routes the answer to the game's Streamed session; the mode scores it in the session's `onAnswer` hook, adds late joiners in `newJoiner` (the entry's `join` reaches the session; the mode declares none), and names a phase that closes joining before the podium with `joinsClose`. A paced-question mode's answer message is `PacedAnswerMsg<"<prefix>">` from `src/shared/mode-views.ts`. Every file in `modes/` is a mode file: it imports no other mode file and nothing from `protocol.ts`, and collections of modes live outside it (`src/shared/mode-entries.ts`); view pieces several modes share live in `src/shared/mode-views.ts`. `tests/import-graph.test.ts` checks these import boundaries and requires a file for every mode in `SHARED_MODES`.
- [ ] `src/shared/view-schemas.ts`: validate the mode’s projector snapshot and phone view. Reuse its phase schema for both views and include its phone schema in the phase options for phones waiting to join. The compiler checks that the wire schemas and view types agree.
- [ ] Its row in the mode table under Mode docs.
- [ ] `SHARED_MODES` in `src/shared/mode-entries.ts`: the import and entry for the mode's shared mode entry. `GameMode` follows from it. Also add the name to `GLOSSARY.md` if the glossary lists it.
- [ ] A protected mode's `start` passes the handoff’s `protect` value on to its game.
- [ ] `ModeGame` in `src/server/game/mode-entry.ts`: the mode's game class (compiler).
- [ ] `initialSettings` in `src/server/game/lobby.ts` (compiler).
- [ ] `HOST_MODES` in `src/client/host/modes.tsx`: the mode's stage, gameplay cue and lobby part (compiler), in Game mode menu order. Put the stage, cue (as `<mode>Cue`) and lobby part (as `<mode>Lobby`) in `src/client/host/<mode>.tsx`. A paced mode's settings panel places the shared rows passed as `children`.
- [ ] `PLAYER_MODES` in `src/client/player/modes.tsx`: the mode's phone screen (compiler), and its `banner` if its shared mode entry sets `lobbyBanner` (null otherwise). Put the screen and banner in `src/client/player/<mode>.tsx`.
- [ ] Music tracks: a new track id goes in `THEMED_MODES` for a themed mode's screen, else in `OTHER_TRACKS` (`src/shared/music-tracks.ts`), and its track in `TRACKS` (`src/client/shared/music/tracks.ts`, compiler once the id exists).
- [ ] Themes: a themed mode's entry in `THEMED_MODES` (`src/shared/themed-modes.ts`): its default theme, its screens, and for each theme its name, icon and the track each screen plays. The cue and lobby track read tracks with `themedTrack` and choose only intensity; `MUSIC_TRACKS` builds the mode's rows from the table, and `tests/themed-modes.test.ts` independently checks every theme × screen → track. Update its expected tracks when deliberately changing a mapping. Theme words beyond the name (Kingdom Siege's defenders, say) go in the mode file.
- [ ] Art: keep shared rules in `src/shared/<mode>-rules.ts` when needed, and bundle assets in `src/client/shared/<mode>/`. Modes with selectable themes use `src/client/shared/<mode>-art.tsx` and `<mode>-skin.tsx` (`createSkin("<mode>")`). A mode with one fixed theme can expose its art through a shared registry, as Gift Grab and Memory Game do.
- [ ] Tests: in `tests/game-modes.test.ts`, the `CHANGED`, `TEAM_COUNTS_WITH_CHANGED_SETTINGS` and `PHONE_MSG` tables (compiler). Put the mode's own rules in `tests/<mode>.test.ts`.
- [ ] `README.md`: the mode's section, and the list of modes under "Protect from abuse".

The preview pages in `scripts/*-preview/` and `scripts/winter-art/` import the mode view types, so a renamed view field must be renamed there too. `bun run typecheck` covers them.

To remove a mode, delete it from each of these places, then run `bun run typecheck`, which lists any references left.

# Moving a mode onto a shared module

Before moving a mode onto a shared module (the Paced stage, QuestionStream, a session), write a test that pins each of its quirks (which phase plays which sound, what counts it shows, which phases it treats specially) and confirm it passes on the old code. Keep it passing through the move. A quirk changes only when the spec asks for it.

# Behaviour every mode shares

When every mode's host or phone screen must offer the same thing, assert it in the loops that cover all modes (`tests/podium-screens.test.tsx`, `tests/streamed-modes.test.tsx`), not in one mode's test. A mode that drifts then fails the loop. Shared screen code goes in a shared module; `scripts/check-mode-imports.ts` fails when one mode's screen imports another's.

# Paced projector controls

Classic, Racer, Showdown and Memory Game render through `PacedStage` in `src/client/host/paced-stage.tsx`. The stage supplies its own labels, counts and open-question header content, along with the phase and focus rules for Next and Skip. The Paced stage renders the topbar and common controls, owns keyboard handling (next, skip, fullscreen), phase sounds and the podium swap.

# Projector cues

For sound and voice cues scheduled with `useDelayedCues`, call the hook before the effect that schedules cues. On a phase change its cleanup must clear the previous phase's timers before the new phase queues its cues.

# Testing mode timers

Tests run each mode on a `FakeClock` from its test file's `setup` and move time with `clock.advance(ms)`. Some timers run only in certain states:

- Showdown's phase countdown runs only with `pacing: "auto"`. Under manual pacing the reveal waits for the host and `phaseRemainingMs` stays put.
- In Tower Fight, a player reaches the `decide` state only after taking damage. Have another player shoot them before calling `earnDecision` (`tests/fight.test.ts`).

# Phone reconnect

Keep the phone mode screen mounted on resume for the same mode. Use `PhoneResumeVersion` when a countdown needs the server's fresh timing after reconnect. See the [view delivery ADR](../adr/0003-deliver-phone-views-from-per-socket-baselines.md) for how the phone handles the first snapshot.

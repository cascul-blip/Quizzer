# Quizzer

Players join a host's quiz from their phones and play together in the selected game mode.

## Language

**Game mode**:
A way of playing a quiz that the host selects in the lobby, such as Classic, Racer or Gift Grab. Each game mode has one name; a seasonal theme may decorate how it is shown.
_Avoid_: game type, variant

**Mode settings**:
The options the host chooses in the lobby for one game mode, such as Gift Grab's minutes or Kingdom Siege's waves. They carry over to the next lobby.
_Avoid_: mode options, setup

**Protect from abuse**:
A lobby switch, on by default, for the game modes it applies to: a player who answers wrong several times in a row waits longer before their next question. Like mode settings, it carries over to the next lobby.
_Avoid_: anti-spam, abuse mode

**Mode entry**:
Everything one game mode brings to Quizzer, declared together: how its game runs, what the projector and phones show, its mode settings in the lobby, and its music. The server, the projector and the phone each have one mode entry per game mode.
_Avoid_: mode config, mode registration

**Shared mode entry**:
The part of a game mode's mode entry that the server, the projector and the phone all read: its one plain name, whether it is paced, whether Protect from abuse applies, whether phones show a lobby banner, which phone messages belong to it, and the shapes of its mode settings and gameplay views. Each game mode declares it once, and the three mode entries build on it.
_Avoid_: mode descriptor, mode metadata

**Themed mode**:
A game mode that can be shown in a seasonal theme (classic or Christmas). Its default theme, the name and icon it shows in each theme, and the music track each of its screens plays in each theme are declared together in one table. Several themed modes may share a track; the table is the one place that says so.
_Avoid_: skinned mode, seasonal mode

**Sled Squad**:
The cooperative game mode where the whole class keeps a dog sled ahead of the Christmas goblin, with a trail challenge between levels. Its code id is `sled`; only its custom music files keep the older `submarine-` names, so hosts' files in `data/music/` still match.
_Avoid_: Submarine Squad, submarine, dive

**Sting**:
A short music track that plays once over the background music. Showdown plays a sting during its classic reveal.

**Results sheet**:
What a finished game saves for the host as a spreadsheet: one row per player in the game mode's order, under the columns the mode declares, and optionally a free-form appendix such as Kingdom Siege's wave log. Every row has one cell per column.
_Avoid_: results table, results CSV (the CSV is the file written from it)

**Standings**:
The places of a finished (or running) game: entries sorted by the game mode's comparison order, such as Tallest Tower's floors then blocks placed, with competition ranks (1, 2, 2, 4) where entries equal on every key share a place. One module (`src/server/game/standings.ts`) computes them; the podium, the phone's rank and the results sheet's Rank column all read from it. Showdown ranks by points, then correct answers; players equal on both share a place, listed higher on the ladder first.
_Avoid_: leaderboard (Classic's between-question screen), ranking loop

**Podium**:
The finished game's places, awards and each player's result, worked out once when the game finishes and unchanged after. A game mode gives it its entries (players, or teams for Tallest Tower and Land Grab), its Standings order, a way to find a player's entry, and its awards. Each award is a label (declared in the mode's shared file, so the projector reads the same text) and a value: the highest value wins, everyone tied on it shares the award, and nobody gets it when the highest value is 0. The podium screen, the phone's result and the results sheet all read from it.
_Avoid_: awards helper, results summary

**Podium screen**:
The projector's last screen of a game, shared by every game mode: the mode's places and scene, the awards in the order and wording the mode's shared file declares, the Errors toggle that swaps the results for the most-missed questions, and Play again and Done. The mode supplies only its places, scene and heading.
_Avoid_: results screen, final screen

**Battlefield**:
Kingdom Siege's lanes and squares, with the defenders players place on them, the monsters marching down them, and the castle's hearts. The battlefield decides who hits whom and what may stand where; the projector and the phone's lane map both show it.
_Avoid_: board, map (the phone's lane map is only a view of it)

**Phase timer**:
The one timer a game mode's server class keeps for the phase it is in, built on the injected clock. Setting a phase cancels the previous phase's pending continuation, so a stale timer cannot fire. It reports the phase's remaining time and progress, and holds the mode's other timers (Robot Attack's warning before a round ends, a player's cooldown) in named slots that are cancelled when replaced and on dispose.
_Avoid_: countdown timer, phase clock

**Game-length clock**:
The overall deadline of a minute-limited game mode (Tallest Tower, Land Grab, Gift Grab), on top of its phase timer. It reports the time left and runs the game's finish exactly once, whether the deadline or an early end by the host comes first.
_Avoid_: deadline timer, match clock

**Game finish**:
The one step that ends a game, shared by every game mode: the mode's own clean-up, cancel every timer on its phase timer, enter the podium once, hand the finished game to the hub, and broadcast even if handing over fails. Finishing again does nothing. The game-length clock finishes through it. It enters the podium and broadcasts even if the clean-up or the hand-over throws; the hub logs its own failures, so the mode catches nothing.
_Avoid_: finish handler, podium step

**Streamed session**:
The parts every streamed game mode assembles, built together: Roster, QuestionStream, Phase timer, Game finish, an optional Game-length clock, the start guard and the hub callbacks. It owns its Roster, QuestionStream and Phase timer, which modes reach only through it; the clock and random source stay readable. It owns Start of play and Begin play. A per-player deadline (a bonus, a cooldown) lives only in a Phase timer slot, which reports its own time left. It owns kick and disconnect: it updates the Roster, calls the mode's departure hook, and holds back every other broadcast until the Departure ends, so a Departure broadcasts once. It owns the Streamed answer: it accepts or refuses it, calls the mode's scoring hook once on acceptance and sends the one broadcast the hook asks for. Unlike the Paced session it has no question to close. It owns adopting the lobby: it takes the lobby's players (with their avatars), choices, shuffle answers, Protect and game length from the lobby facts, builds the hub callbacks from the start context (`onFinish` always hands back the finished game) and builds the empty Podium from the mode's awards; the mode supplies only its mode settings, its state for a lobby player and its Podium builder. It owns joining: it refuses a join once the podium is up (or from an earlier phase the mode names, as Gift Grab does for its finishing bonus rounds), adds the player with the mode's joiner state, deals a question when play is on, and broadcasts one full change. It supplies the view fields every Streamed mode shows: the phase, its time left, and the podium errors once the game has finished.
_Avoid_: base game, mode lifecycle

**Streamed stage**:
The projector frame every Streamed session mode shares: topbar, End game, fullscreen key, countdown overlay, podium switch and stage sounds. The mode supplies its board and podium.
_Avoid_: stage frame, host shell

**Streamed phone stage**:
The phone frame every Streamed session mode shares: outer game frame, header bar, countdown screen, Streamed question with Streamed answer dispatch, spinner fallback, answer feedback and podium switch. The mode supplies its header, countdown copy, optional activity screen, feedback text and podium result.
_Avoid_: phone shell, player frame

**Paced stage**:
The projector frame the paced modes share: topbar, pacing controls, End game with its confirm, next and skip shortcuts, fullscreen key, start and fanfare sounds on phase change, and the swap to the Podium screen. The mode supplies its phase screens and podium, and can set its own start phases. The paced counterpart of the Streamed stage.
_Avoid_: paced header, paced shell

**Departure**:
A player leaving a running game, either kicked by the host or away because their phone dropped. The session owns it: it updates the Roster, calls the mode's departure hook with the reason, and sends one broadcast. A reconnect is not a Departure.
_Avoid_: drop-out

**Team roster**:
The players of a team game mode (Tallest Tower, Tower Fight, Land Grab) grouped into teams. Each player has a current team and a first team, the one they started on; conquest can move a player to another team, but their first team never changes. A late joiner goes to the smallest team that is not knocked out. A team's Podium place and the results sheet's team columns follow the first team.
_Avoid_: team manager, team assignment

**Paced session**:
The paced counterpart of the Streamed session: the parts every paced game mode assembles, built together: Roster, Paced question round (with its Phase timer), Game finish, the start guard and the hub callbacks. It ends a game by settling and revealing an open question first, and broadcasts once per Departure, reconnect, answer or pacing change. It owns kick and disconnect: it updates the Roster, calls the mode's departure hook, closes an open question once every connected player has answered, and holds back every other broadcast until the Departure ends. It owns adopting the lobby: it takes the lobby's players (with their avatars), choices, pacing and shuffle from the lobby facts, and supplies the choices with the live pacing (which its Paced question round owns), builds the hub callbacks from the start context (`onFinish` hands back the game) and builds the empty Podium from the mode's awards. It owns joining: it refuses a join once the game has finished, adds the player with the mode's new-joiner state (which may place the player, as Showdown's ladder and Racer's bag do) and broadcasts once. It applies the host's pacing at start. It owns the Paced question round, which modes reach only through it: it takes the Paced answer (the mode shapes and scores it through a hook) and closes the question once everyone asked has answered; it owns the pacing commands (set pacing, next, skip), with hooks for a mode that handles next or skip itself (Classic's leaderboard, Racer's confidence step); it schedules, enters and cancels the mode's own phases, but never the round's intro, open, reveal or podium; and it supplies the view fields every Paced mode shows (phase, pacing, question index, answered count, phase time left, and the reveal elapsed time and phase deadline for the modes that show them).
_Avoid_: base game, mode lifecycle

**Streamed answer**:
A player's answer to their current Streamed question. The Streamed session accepts or refuses it and tells the mode the outcome, so the mode scores it. Phones send it as the one shared `streamed.answer` message, which each Streamed mode entry routes to its Streamed session.
_Avoid_: mode answer message

**Streamed question**:
A question one player gets on their own phone in a self-paced game mode, such as Tallest Tower or Kingdom Siege. Each player moves through questions at their own speed, and an answer names the question by its sequence number.
_Avoid_: self-paced question, stream question

**Begin play**:
The moment a Streamed session deals every player their first Streamed question. The mode says when it happens; a player who joins after it gets a question on joining.
_Avoid_: open all, start stream

**Start of play**:
The step from the countdown into a Streamed mode's play phase: if the game is still counting down, play starts (timed by the Game-length clock or untimed), Begin play follows, then the mode's own work for that moment, then one broadcast. A game that ended during the countdown never reaches it. Modes whose play begins inside their own phase (Sled Squad's chase, for example) say when Begin play happens instead.
_Avoid_: begin playing, go live

**After-answer wait**:
The time after answering a Streamed question before the next answer is legal, including any Protect from abuse penalty. The QuestionStream owns this deadline. Tallest Tower also waits before allowing the first drop, and Land Grab before allowing Claim or Steal. Their activity screens show the wait instead of the answer feedback.

**Paced question round**:
The one module that runs the question cycle of a paced mode (Classic, Racer, Showdown, Memory Game): the question index, the intro, the open question with its deadline plus grace, the reveal and its auto-advance after five seconds, the pacing, the question view, and taking answers: it refuses an answer after the deadline plus grace or a second one from the same player, checks the answer, records the chosen option or the typed text cut to the maximum length, keeps typed answers hidden until the reveal, and closes the question early once every connected player asked has answered. It also reports the podium errors, counted per quiz question over every copy played, so a repeated question is one row. The paced counterpart of the QuestionStream. A mode composes it, says which players are asked (Showdown asks only the duelists in arenas), adds its own scoring to each answer and brings what it adds through hooks (how a question settles, what follows the reveal) and its own phases (Racer's confidence step, Classic's leaderboard).
_Avoid_: question loop, round engine

**Paced question**:
A question the whole game answers together, opened and closed for everyone at once, as in Classic, Racer and Showdown. An answer names the question by its index in the quiz.
_Avoid_: shared question, round question

**Memory Game**:
A game mode in which players earn chips by answering paced questions and score points by matching pairs on a shared board.

**Memory board**:
The shared grid of paired cards in Memory Game. Card positions stay fixed, and matched cards leave empty spaces.

**Pan and zoom** is a phone board control in Land Grab and Memory Game. Dragging moves a zoomed board, and pinching changes its scale. Land Grab also has zoom buttons. A tap can select a position.

**Question phase**:
The part of Memory Game in which players earn chips by answering a batch of paced questions.

**Reveal phase**:
The part of Memory Game in which players take turns spending their earned chips to reveal cards on the shared board.
_Avoid_: reveal mode

**Chip**:
A Memory Game reward for a correct answer. One chip pays for one attempt to match a pair of cards.

**Reveal turn**:
One player's timed attempt to match two cards in Memory Game by selecting and confirming them one at a time. Each card flips as soon as it is confirmed. A matched pair then slides off the board, and a missed pair flips back face down.
_Avoid_: reveal opportunity

**Lobby handoff** is the transition that carries the players who joined the lobby into the selected game when the host presses Start. Each player keeps their identity and can reconnect to the game from their phone.

**Join information** is where players join: the address the host selected, the join URL built from it and the port, and the QR code for that URL. The projector, the host's `/api/info` and the startup output show the same join information.

**Quiz revision** is the saved version of a quiz that an editor opened or last saved. Each successful edit creates a new revision, even when two edits happen in the same millisecond.

**Phone attachment** is the association of an open phone connection with a player identity. A player can have multiple attached connections and becomes disconnected when the last one closes or switches to another player. Attachments carry over through the Lobby handoff.

**Host command** is an instruction the host sends, in the lobby or during a game, such as Start, changing mode settings, or ending the game.

**View delivery** is how the server sends projector snapshots and phone views. A phone can receive a patch based on its last view and catch up from the latest view when its socket drains.

**High Noon** is Showdown's top arena, Arena 1 on Main Street, which the top two players fight in. Its winner stays there. Below it the arenas are numbered streets.

**Reveal step** is one point in Showdown's projector animation for a round's reveal. The duelists face off, draw, fire, settle, then walk to their new arenas.

**View batching** is building every view of one broadcast together, so work the views share (a ranking, a podium) is done once. A game mode opts in through its mode entry (Classic and Showdown do).

**Pin question** is a question answered by selecting a spot on a picture. The quiz saves each spot's coordinates as fractions of the picture so spots keep their positions across screen sizes.

**Audio question** uses an Audio clip as part of the prompt and has two to four answer choices. Paced game modes play Audio questions on the projector. Streamed game modes skip them.

**Audio clip** is the stored MP3 for an Audio question. The projector plays the clip when the question opens. It repeats once after a three-second pause if the question is still open.

**Confidence lever** is Racer's three-stop control for the driver's confidence in the team's next answer. The handle follows a drag continuously and selects the nearest stop as it moves.

**Arena ladder** is the order Showdown uses to pair players. Arenas are numbered from High Noon down. An odd player count makes the bottom arena a three-way duel. A win earns one point in the bottom arena and one more for each arena above it. At each boundary, the upper arena’s loser swaps with the lower arena’s winner when both exist. Exact ties leave the tied players in place. An arena draws if nobody answers correctly or if nobody wins or loses.

**Confidence** is the Racer driver’s locked lever choice for a turn. It sets how many correct answers the class needs to gain or keep its speed. Each fail halves the car’s speed and a drop below the crash threshold stops the car. The class can repair a crashed car by answering at least half correctly. The car covers ten minutes’ worth of travel at the speed it has after the turn settles.

**Claim** is the currency Land Grab players spend to take tiles. A grass tile costs one claim and taking a rival tile costs two. A live rival start and its neighbors are protected from placement. A tile two steps away is guarded and costs at least two claims, including when it is grass. A team captures tiles by closing a ring around them with its own land. Capturing a rival start conquers that team, moves its players to the capturing team, and ends that start’s protection.

**Purse** is one Kingdom Siege player’s unspent gold. Late arrivals receive the same starting purse as other players. The projector combines players’ purses to show the class total.

**Thorns** is the damage a Kingdom Siege defender deals back to a monster that hits it.

**Wave budget** is the allowance Kingdom Siege spends to pick ordinary monsters for a wave. Giants arrive separately. Class size and answer accuracy affect the allowance. The battlefield’s defense value can then boost the allowance and the monsters’ toughness.

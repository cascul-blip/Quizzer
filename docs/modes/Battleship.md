# Battleship

A streamed, team-based naval battle for **2 to 4 teams** on one **shared ocean**. Teams answer questions at their own pace to fire torpedoes and run sonar scans, trying to sink every other team's fleet.

There is no timer: the game runs until **only one team has ships left**, or the host clicks **End game**.

## Lobby settings

- **Teams:** 2, 3, or 4 (default 2). Players are assigned in join order, and the host can drag players between teams in the lobby. Late joiners go to the smallest team still in the game.
- **Shuffle answer positions:** Shuffles each player's answers independently.
- **Protect from abuse:** On by default (same wrong-answer cooldown as other Streamed modes).

Audio questions are skipped, as in all Streamed modes.

## Board and fleets

All teams share one square ocean grid with classic Battleship row/column coordinate labels (`A–J` / `1–10`, scaling with board size) on both the projector and phones. The board scales with the number of teams:

| Teams | Board size | Total squares |
| --- | --- | --- |
| 2 | 10 × 10 | 100 |
| 3 | 12 × 12 | 144 |
| 4 | 14 × 14 | 196 |

Each team has a fleet of **4 ships** (12 squares total):

- **Battleship** — 4 squares
- **Cruiser** — 3 squares
- **Submarine** — 3 squares
- **Destroyer** — 2 squares

At game start, the server automatically places every team's ships horizontally or vertically on the shared board with no overlapping squares (adjacent placement is allowed). Empty teams at start still receive a full fleet.

Teams keep Quizzer's standard team color schemes with nautical fleet names.

## Core loop

1. **Quiz.** Everyone answers questions on their phone at their own pace, with the correct answer shown after a wrong one. Questions repeat in a fresh random order if the quiz runs out.
2. **Earning a move.** Every **3 correct answers** earns a **move** (wrong answers do not reset progress). The phone switches to the ocean map.
3. **Choosing an action.** On the ocean map, the player chooses either **Torpedo** (default) or **Sonar**, then taps a square and confirms:
   - **Torpedo (1 square):** Fires at any untouched square that does not belong to the player's own team.
     - **Miss:** Marks the square with a white splash.
     - **Hit:** Marks the square with flames tinted in the **hit team's color**, revealing which team was struck.
     - **Sunk:** When a ship's final square is hit, the full ship silhouette is revealed in that team's color and crossed off their fleet tracker.
   - **Sonar (3 × 3 area):** Scans a 3 × 3 box centered on any square on the board.
     - Displays a public radar ping and a number on the projector and all phones (tagged with the scanning team's color) showing **how many unhit enemy ship squares** are inside that 3 × 3 area (excluding the scanning team's own ships).
     - Sonar pings fade out after **15 seconds**.
4. After firing or scanning, the player immediately returns to answering questions.

## Projector vs. phone visibility

- **Projector (Fog of War):** Shows the entire shared ocean, team fleet trackers along the sides, misses, hits (colored by the team that was hit), sunk ship silhouettes, and live shot/sonar animations with the shooter's avatar. **Intact ships are never shown on the projector.**
- **Phone:** Shows the same ocean grid (with pan/zoom on larger boards) **plus** the player's own team's ships drawn faintly underneath. Own-team ship squares are locked so players cannot accidentally shoot their own fleet.

## Elimination ("Keep studying")

When a team's last ship sinks, that team is **eliminated** from the battle:

- Eliminated players see a brief "Your fleet was sunk!" banner, then **continue answering questions** at their own pace so they keep studying and stay eligible for individual awards (*Most correct answers*).
- If an eliminated player has a pending move on the ocean map, it is cancelled immediately.
- They no longer earn torpedoes or sonar scans.
- Late joiners are placed on the smallest **active** team.

## Ending and podium

- **Normal win:** The game ends as soon as only **1 team** has ships remaining.
- **Host ends early:** Active teams are ranked by **remaining intact ship squares** (most wins), with ties broken by **enemy hits landed**, then **correct answers**.
- **Eliminated teams** rank below active teams in reverse order of elimination (the first team knocked out finishes last).
- **Podium board reveal:** On the podium, fog of war is lifted to reveal all remaining intact ships on the ocean board.

### Podium awards

- **Most correct answers** — highest total correct answers (all players, including eliminated teams).
- **Sharpshooter** — most enemy ship squares hit.
- **Ship sinker** — most finishing blows that sank an enemy ship.

### Results CSV

One row per player: team, team rank, correct, wrong, accuracy, shots fired, hits, misses, ships sunk, and sonar scans used.

## Music

Nautical / maritime adventure theme: calm ocean strings and brass in the lobby, steady rhythmic percussion and strings during play that build in intensity as fewer ships remain across the board, and a brass fanfare on the podium.

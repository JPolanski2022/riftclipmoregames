# Riftclip

A personal League of Legends companion for Windows, written in Rust: automatic
match recording with an event timeline and clips, plus an in-game rank viewer
and item-gold difference panel. It also records Rainbow Six Siege, CS2, Valorant
and any game you add (see [Other games](#other-games)). Nothing is injected into the game; all data
comes from Riot's local APIs.

## Status

Personal-use and in daily use on Windows 11: recording (1440p60, game audio only), the library
window, automatic clips, champ select, the in-game rank and gold overlay and instant death replays
all work. The in-game overlay and replay need the game in Borderless mode and Smart App Control off.

## Requirements (Windows PC)

- Windows 10 2004 or later (Windows 11 recommended)
- [Rust](https://rustup.rs) with the MSVC toolchain and the Visual Studio C++ build tools
- `ffmpeg.exe` on PATH: `winget install Gyan.FFmpeg`, then open a new terminal
- The WebView2 runtime (already present on Windows 11)

## Install and update

From the repository (after `git pull` to update):

```
powershell -ExecutionPolicy Bypass -File install.ps1
```

It quits a running Riftclip (finishing any recording first; it refuses while a game is running),
builds everything, copies the programs to `%LOCALAPPDATA%\Programs\Riftclip`, adds a Start menu
shortcut and starts it. Riftclip then starts by itself when you sign in to Windows (Settings >
Recording turns this off). A green-triangle icon appears in the system tray (it may be under the ^
arrow). Matches are recorded automatically; "Open library" in the tray menu opens the library window.

To run a build without installing: quit Riftclip from its tray icon, then `cargo build --release`
and `target\release\riftclip-app.exe`. Use a full build, not `cargo run -p riftclip-app`: the in-game
overlay is a separate program, `riftclip-overlay.exe`, that only a full build updates. If it is out
of date the app says so in its status and in `riftclip.log`, and runs without it.

Everything is stored in `Videos\Riftclip`. If something misbehaves, `riftclip.log` in that folder
says what happened (it is kept under 5 MB; the previous part is `riftclip.old.log`).

## Using the library window

The match page opens on a large player with the result, KDA, CS per minute and gold lead over it
(they fade while the video plays). Below it: performance tiles compared with your earlier games,
the gold lead over the game (click it to jump there), the players with ranks and op.gg links,
Highlights (the match's clips; closed until you click it, and it remembers) and Moments (each with
the gold lead at that time and how it swung over the next 15 seconds). The gold lead is recorded for
matches played from this version on, in games with opponents.


- **Matches:** pick a match on the left. Click a marker or a timeline row to jump to 5 seconds before that moment.
- **Timeline filters:** the chips above the moment list (Kills, Deaths, Assists, Objectives, Marks, Others) choose which
  markers show, each with its own icon. Your choice is remembered.
- **Watching clips:** clicking a clip plays it on the full match timeline, with its range highlighted; it stops at the
  clip end. For older matches whose full recording was deleted, the clip plays in the same viewer on its own.
- **Favorites:** star a clip (☆) in a match, in Clips, or while watching it; the ★ Favorites tab lists them.
- **Cutting a clip:** press **Clip** on a timeline row, or use **Set start** / **Set end** (keys **I** / **O**) and drag the gold handles, then **Save clip**. Clips are cut on one-second boundaries.
- **Bigger player:** **Larger** (key **L**) hides the side list and panels; **Full screen** (key **F**, or double-click the video) fills the screen. **Esc** returns.
- **Keys:** Space plays and pauses, Left/Right skip 5 seconds (with Shift: 1 second).
- **Grouping:** Date, Champion or Mode above the Recent list. Champion and Mode make collapsible
  sections, biggest first, each with its games, record (where known) and overall KDA ratio.
- **Calendar:** above the Recent list (the calendar button hides it). Days you played are marked,
  green or red by more wins or losses; click one to jump to that day's games.
- **Clips:** every clip, automatic or saved by you; click one to play it, rename, delete or show its file.
- **Settings:** the heading font (Inter by default, 15 others bundled under the SIL Open Font License), recording quality, which moments become automatic clips and their padding, how many full recordings are kept, and the hotkeys.
- **Storage:** full recordings of only the **3 most recent matches** are kept (changeable in Settings). Clips are never deleted, and older matches keep their timeline and players.

## Other games

Besides League, Riftclip records **Rainbow Six Siege**, **Counter-Strike 2** and **Valorant** by
itself, and **any other game you add**. Matches appear in the same library with a game tag (LoL, R6,
CS2, VAL, or an added game's initials); group by **Game** above the Recent list to see each game on
its own. The mark hotkey, automatic clips and retention work the same way.

| Game | Recorded | Moments on the timeline |
|---|---|---|
| Counter-Strike 2 | Each match | Your kills (headshots noted), 3K/4K/ACE, deaths, assists, bomb plants and defuses, every round's result, final score and win/loss. Instant replay works on deaths. |
| Valorant | Game open to game closed | Manual marks only, by default. See below. |
| Rainbow Six Siege | Game open to game closed | Manual marks only: Siege shares no match data. |
| Games you add | Game open to game closed | Manual marks only. |

- **Adding a game:** Settings > Other games. Start the game, press Refresh, pick its window from the
  list (or type its name and program, e.g. `Lethal Company.exe`), press Add game, then Save settings.
  Untick a game to stop recording it without removing it.
- **CS2:** Riftclip writes `gamestate_integration_riftclip.cfg` into CS2's `game\csgo\cfg` folder
  (Valve's Game State Integration; nothing touches the game itself). CS2 reads it at launch, so
  **restart CS2 once** after the first run. The game posts to `127.0.0.1:3417`.
- **Valorant:** by default Riftclip only records it and never contacts Riot. Settings > Other games >
  "Valorant: fill in kills and deaths after each match" records each match on its own and fills in
  your kills, multikills, deaths, assists and spike plants/defuses about a minute after it ends. That
  uses the Riot client's local API and Riot's match-details endpoint: unofficial sources that tracker
  sites use but that Riot does not approve, so it is off unless you turn it on.
- **Whole-session recordings** (Siege, Valorant by default, added games) can be large: about 9 GB per hour at 20 Mbps. Use
  the mark hotkey on moments you want; only the 3 most recent full recordings are kept (Settings).

## Insights Capture

Riftclip can be the library for [Insights Capture](https://insights.gg): Insights records your games
and finds the moments, and Riftclip shows its videos with those moments. Turn it on in Settings >
Insights Capture (and turn League recording off in Insights, since Riftclip records League itself).

- **What appears:** each full recording is a match; highlights and clips cut from it become its
  clips. Highlights and clips without a recording (Insights in highlight or clip mode) are matches
  of their own. Champion, agent or operator, K/D/A, map, mode and win/loss come from Insights' file
  names; kills, deaths and assists come from the events Insights logged (Valorant's kill feed needs
  your Valorant names in Settings, main and alts, to tell which kills are yours).
- **Kept in sync:** Riftclip reads Insights' library (read-only) at start and every minute between
  matches; new videos appear on their own.
- **Insights' files are only deleted when you ask:** Riftclip's storage limits ignore them. On an
  Insights match, **Remove from library** hides it in Riftclip (it is not added again) and keeps the
  files; **Delete full recording** deletes the full game's file and the match switches to its
  highlight; **Delete match files** deletes the match's recording and Insights' highlights and clips of
  it. On an Insights clip, **Remove** hides it and **Delete** deletes its file (a highlight is one file
  holding several clips, so all of them go). Deleted files are gone for good, also from Insights'
  folder; Insights may still list them until you remove them there. Clips you cut in Riftclip are
  saved in Riftclip's folder and kept.
- **While this is on Riftclip records only League;** the other games are Insights' to record.
- **League matches without a champion or K/D/A** (from Insights, Outplayed or older recordings) are
  looked up in your League match history while the League client is open, a couple of minutes after
  it opens and every half hour: they get the champion, K/D/A, CS, result and queue of the game that
  started at the same time. Games older than what the client's match history goes back to stay as
  they are.

## Trash

Deleting a match, a full recording or a clip (Riftclip's own or Insights Capture's) moves it to the
**Trash** tab: it disappears from the library at once, and its files are deleted for good after 30
days (Settings > Storage; 0 deletes at once). Until then **Restore** puts it back and **Delete now**
or **Empty Trash** frees the space right away. Automatic storage limits (keep the last N full
recordings) still delete at once, without the Trash.

## Importing from Outplayed

Settings > Import from Outplayed finds every League clip Outplayed saved through Outplayed's own
records (its library backups in `%APPDATA%\Overwolf\<Outplayed>\media-db-backup`), on any drive,
plus any clips in Outplayed's usual folder (or the "Also look in" folder) its records miss. They are
moved into one **archive folder** (setting, e.g. `E:\RiftclipArchive`; empty means the data folder's
`clips`), a folder per game, as one match per game with Outplayed's own timing. Clips imported
earlier move there too. "Look for clips" only counts them (and says on which drives they are, and
how many recorded clips were not found); nothing moves until you press the Move button. Moving
between drives copies, then deletes the original once the copy is complete. If it is interrupted,
run it again: clips already moved are not planned again. Other games' clips stay where they are.

**Champions:** "Fill in champions" (also run right after an import) reads Outplayed's own records
(its library backups in `%APPDATA%\Overwolf\<Outplayed>\media-db-backup`) and fills in each imported
match's champion and K/D/A (not win/loss: Outplayed's is not reliable), and puts the kills, deaths and assists from each clip on the
timeline. Keep Outplayed installed until this has run. Anything Outplayed has no record of is looked
up in your League match history when the League client is open.

## Champ select

When a champ select starts, Riftclip opens its library window on the **Champ select** page (turn this off in Settings). The page shows:

- **Your pick** with links to its **op.gg build** for your role and its **onetricks.gg** page.
- **Both teams:** champion (dimmed while only hovered), role, Riot ID linked to op.gg, and solo rank. **Your team on op.gg** / **Enemy team on op.gg** open a multisearch.
- **Enemy picks** each get an **op.gg matchup** link (counters page for your champion against theirs) and an **onetricks matchup** link (your champion's build against theirs, in your role, e.g. `onetricks.gg/champions/builds/Viktor?matchup=Jinx&role=bot`). The enemy in your lane is marked **Lane opponent**.
- **Hidden names:** when Riot hides players' names (usually allies and enemies in ranked solo/duo), Riftclip shows "Hidden by Riot" and never tries to look them up. Picks still appear.

To check what the League client reports, run `cargo run -p league --example lcu_probe` during a champ select and paste the output.

## In-game overlay

Needs **Smart App Control off** (Windows Security > App & browser control >
Smart App Control settings); it blocks the overlay program because it is not
signed. The game must be in **Borderless** mode.

- **Ranks:** on the loading screen and for 10 seconds into the game, then while **F7** is held.
- **op.gg:** the overlay cannot be clicked, so the links are in the tray menu ("Enemy team on op.gg")
  and in the library window's Players panel (each name, plus team buttons), also during a match.
- **Gold difference:** while **Tab** is held (the scoreboard), between each pair of lane
  opponents, plus the team total. Green means your side has more item gold.
- Settings > In-game overlay turns each part on or off, sets the ranks key and panel size,
  and moves the gold numbers if they do not line up with the scoreboard.

To check the panels without the app:

```
target\release\riftclip-overlay.exe --demo
target\release\riftclip-overlay.exe --demo-gold
```

Close a demo with `taskkill /IM riftclip-overlay.exe /F`.

## Instant replay

When you die, the last 8 seconds (ending 2 seconds after the death) play muted
in a corner window over the game, about 3 seconds after the death. It closes
when it has played or when you respawn.

- **F10** switches it between the corner and a large view (95% of the screen, centred, with a red
  border so the live game shows around it), or with no replay showing, plays the
  last one again; **F11** closes it. Riftclip reads these keys without taking them, so the game
  still receives them.
- Length, corner, size, keys and on/off are in Settings > Instant replay.
- The game must be in **Borderless** mode; nothing can show over exclusive Fullscreen.

## Command-line tool (same engine, no tray or window)

```
cargo run -p engine --release --bin riftclip-cli
```

## Tests

```
cargo test --workspace
```

To capture real API data for the tests, run during a match:

```
cargo run -p league --example dump_live -- crates/league/tests/fixtures/allgamedata_real.json
```

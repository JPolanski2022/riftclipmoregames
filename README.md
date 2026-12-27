# Riftclips

A personal League of Legends companion for Windows, written in Rust: automatic
match recording with an event timeline and clips, plus an in-game rank viewer
and item-gold difference panel. Nothing is injected into the game; all data
comes from Riot's local APIs.

## Status

Personal-use and in daily use on Windows 11: recording (1440p60, optional separate game, Discord, system and microphone tracks), the library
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

It quits a running Riftclips (finishing any recording first; it refuses while a game is running),
builds everything (if that fails, the version you had is started again), copies the programs to `%LOCALAPPDATA%\Programs\Riftclip`, adds a Start menu
shortcut and starts it. Riftclips then starts by itself when you sign in to Windows (Settings >
App turns this off). A scissors icon appears in the system tray (it may be under the ^
arrow). Matches are recorded automatically; "Open library" in the tray menu opens the library window.

**Updates from inside Riftclips:** it checks for new code a minute after starting and every six
hours (with `git fetch` in the repository it was built from, using your own git login). When there is
some, "Update available" shows in the sidebar; Settings > App lists what changed and **Update now**
opens a PowerShell window that runs `install.ps1 -Pull`: it quits Riftclips (finishing any recording),
pulls, builds, installs and starts it again. It refuses while a game is running.

To run a build without installing: quit Riftclips from its tray icon, then `cargo build --release`
and `target\release\riftclip-app.exe`. Use a full build, not `cargo run -p riftclip-app`: the in-game
overlay is a separate program, `riftclip-overlay.exe`, that only a full build updates. If it is out
of date the app says so in its status and in `riftclip.log`, and runs without it.

Everything is stored in `Videos\Riftclip`. If something misbehaves, `riftclip.log` in that folder
says what happened (it is kept under 5 MB; the previous part is `riftclip.old.log`).

## Using the library window

The match page has two views. Watch puts playback and the timeline next to Moments. Review
has five tabs, and shows the ones the match has data for (ARAM has no Laning):

| Tab | What is in it |
| --- | --- |
| Summary | your numbers against your last games, plays to review, the team's gold lead, your score |
| Laning | your lead in gold, XP and CS, what you did with it, and you against your lane opponent |
| Fights | each death on the map, who did the damage and of which kind, damage for what it cost |
| Teams | all ten players, team against team (totals, lanes, every number), objectives and bans |
| Build | items in the order you bought them, skill order, runes and spells |

Stepping to an older or newer match keeps the tab. The website's match page has the same tabs.

- **Plays to review** picks up to three distinct fights or objectives. Playback includes the
  setup when available. The death breakdown uses the League client's postgame timeline.
- **Gold lead** uses the gold each player actually earned (kills, CS, plates, objectives, passive
  income) once the game's timeline has been read from the League client: the team's lead, or your
  lead over your lane opponent in gold, XP or CS, a point a minute. It marks your kills, deaths and
  objectives, says when the game turned for good, and plays the biggest one-minute gain and drop
  with what happened in it. Games without a timeline (older than the client's ~21) keep:
- **Team item gold lead** shows the difference in inventory value. The biggest gain and drop
  compare one-minute windows in recording time, skipping gaps longer than 12 seconds.
  Purchases and sales can change the lead even without a fight.
- **Insights → Review by pattern** counts deaths in games with timelines under the current filters.
  With at least ten tracked games it compares the latest 5–10 games with the same number before them.
  Select a pattern and choose Review examples to check up to 20 recent matching games for footage.

- **After the game** (while the League client is open) Riftclips reads the game's record and
  timeline. Laning, Fights and Build fill in then; until it has, Summary and Fights say what it is
  waiting for.
- **LP:** after each ranked game Riftclips compares your rank with the one after your previous game
  and shows the change on the match ("+20 LP · up to Gold I"), in the **Rank & LP** card in Insights
  (rank now, net LP lately, average win and loss, LP by champion; Solo/Duo and Flex each on their
  own) and in the champ select panel. Games it
  cannot tell apart (several since it last looked, or played on another PC) get none.
- **What a death cost** (Fights): what the enemy took while you were dead and what your team took,
  whether a teammate was already dead when it began, and a gap of two levels or more. **Fights you
  won after laning** lists the ones two or more kills ahead that you took part in, and what you took
  in the minute after. Insights adds these up, and **Review by pattern** finds examples. It works for
  any recorded game whose timeline has been read, old ones included. The timeline doesn't say when
  players respawn, so that part goes by the respawn time for each level and minute, and is close, not exact.
- **Damage for what it cost** (Fights) sets each player's damage against the damage they took, or
  the gold they had. The experimental **3D** chart plots damage dealt, damage taken and gold: drag or
  use the arrow keys to turn it, Ctrl and the wheel (or + and −) to zoom, 0 or a double-click to
  reset, **Expand** for a bigger view.
- **Riftclips score:** 0 to 10 for each player, on the match list and in Review. It measures you
  against the rest of the lobby in KDA, kill participation, damage, gold, CS, vision and more,
  weighed for the role. The best on the winning side is the MVP, on the losing side the ACE.
- **Your lane** (Laning): from the game's timeline, whether a lead over your lane opponent was
  pressed, held or given back (or a deficit made up), and what you did after laning. It counts a
  little towards the score.
- **Insights** has five pages: Overview, Performance, Laning & deaths, Matchups and Habits. The row
  under them picks the queue (one, all ranked queues together as **Ranked**, or every queue), the
  period, a champion and an account, for all five at once.
- **Champions** has a page for each champion you play, with its splash art on top: how it's going next
  to your other champions, what stands out, how you die, what you do with a lead, wins against losses,
  and its clips and games. **Your matchups** places each lane opponent by your gold at 10 minutes and
  your win rate (two games or more; the list has them all). Pick one for your games against it, to watch
  those deaths, and to keep a note, which champ select shows when you meet that matchup again. Notes stay
  on this PC. The art is downloaded from Riot once per champion.
  The website has the same page, without the notes and the deaths to watch.
- **Moments** shows recording time, matching the player and timeline. Hover for the game clock too.
  A jump starts up to five seconds early, within the available footage. The timeline uses recording time.
- **Multikills** appear as a single fight. Expand the arrow to jump to a specific kill.
  With a full recording, use the scissors on the fight or an individual kill to start a clip.
- **Filters** above Moments control the list and timeline together. The larger player and full screen
  keep them in the Filters menu. Riftclips remembers your selection.
- **Watching clips:** clicking a clip plays it on the full match timeline, with its range highlighted; it stops at the
  clip end. For older matches whose full recording was deleted, the clip plays in the same viewer on its own.
- **Quick find** (Ctrl+K) jumps to a page, finds recent matches by champion, queue, result or account, and offers to search all clips. Use the arrow keys to move, Enter to open, or Esc to close.
- **Sidebar** shows up to three recent games and direct links to Storage and Settings; Favorites is a filter on the Clips page. Use the panel button or Ctrl+\\ to collapse or expand it. Riftclips remembers your choice. Alt+Left goes back from a match or Settings.
- **Clips** opens a searchable grid. Filter by champion, match date, involvement or Favorites. Ctrl+F focuses clip search. Open a clip in its match to see it in Watch, then use the Clips or Favorites breadcrumb to return.
- **Online history** can sync match data and copies of clips with their first audio track. Full recordings stay local. Preview upload selection and size in Settings before signing in. Favorites, recent clips and individual Always overrides can each qualify.
- **Cutting a clip** uses **Make a clip**, **Set start** / **Set end** (keys **I** / **O**), and **Save clip**. Drag the handles to adjust the selection.
- **Bigger player:** **Larger** (key **L**) hides the side list and panels; **Full screen** (key **F**, or double-click the video) fills the screen. **Esc** returns.
- **Keys:** Space plays and pauses, Left/Right skip 5 seconds (with Shift: 1 second).
- **Matches** shows a line per game: your champion and lane opponent, result, K/D/A, score, items, CS and
  kill participation, and in a wider window your damage and both teams (hover a portrait for the name).
  Filter by queue, champion and account, or jump to a date to load games from that point.
- **Lane vs par:** for matches played from this version on, your lane gold lead (item gold, you
  against your lane opponent) is plotted against your champion's **par** for your role from
  [Summoner Select](https://summonerselect.com/par): the lane lead at which it wins half its games.
  It shows your win chance (rest of the team even) at 10, 15 and 20 minutes, and at any minute on
  hover. In game, the Tab scoreboard shows par and that win chance under your lane's gold number.
  Par data is downloaded at most once a day and cached in the data folder (`par`).
- **Clips:** every clip, automatic or saved by you; click one to play it, rename, delete or show its file.
- **Themes:** Settings > Appearance has Linen & Ink, Frost Glass, Night Relay, Keycap, Coverdash and Original.
  The website's Me tab has its own choice of theme and look (Classic, Scoreboard or Stream).
- **Practice Tool games** are left out of your stats. **Ignore Practice Tool games** in Settings also
  stops recording them and shows nothing over them.
- **Settings:** the heading font (Inter by default, 15 others bundled under the SIL Open Font License), recording quality, which moments become automatic clips and their padding, how many full recordings are kept, and the hotkeys.
- **Storage:** full recordings of only the **3 most recent matches** are kept (changeable in Settings). Clips are never deleted, and older matches keep their timeline and players.

## Importing from Outplayed

Settings > Clips finds every League clip Outplayed saved through Outplayed's own
records (its library backups in `%APPDATA%\Overwolf\<Outplayed>\media-db-backup`), on any drive,
plus any clips in Outplayed's usual folder (or the "Also look in" folder) its records miss. They are
moved into one **archive folder** (setting, e.g. `E:\RiftclipArchive`; empty means the data folder's
`clips`), a folder per game, as one match per game with Outplayed's own timing. Clips imported
earlier move there too. "Look for clips" only counts them (and says on which drives they are, and
how many recorded clips were not found); nothing moves until you press the Move button. Moving
within a drive is an instant rename (put the archive on the drive the clips are on for big imports);
between drives it copies, then deletes the original once the copy is complete. Clips are in the
library as soon as they are moved; thumbnails are made afterwards, several at a time. If it is interrupted,
run it again: clips already moved are not planned again. Other games' clips stay where they are.

**Champions:** "Fill in champions" (also run right after an import) reads Outplayed's own records
(its library backups in `%APPDATA%\Overwolf\<Outplayed>\media-db-backup`) and fills in each imported
match's champion and K/D/A (not win/loss: Outplayed's is not reliable), and puts the kills, deaths and assists from each clip on the
timeline. Keep Outplayed installed until this has run. Anything Outplayed has no record of is looked
up in your League match history when the League client is open.

**Recognise from video:** for imported matches that still have no champion (older clips Outplayed
kept no record of), "Recognise from video" looks at a few frames from each match's clips and
recognises the champion from the four ability icons in the HUD (they look the same in almost every
skin). The first run searches a sample of frames for where your HUD shows the abilities (about a
minute) and saves it in `champion-layouts.json`; after that each match takes a moment. A match is
only filled in when its frames agree, so a match with only death or spectator footage stays empty.
It uses every core and stops by itself if a game starts; "Stop" keeps what it found so far.

To check one clip or screenshot by hand (and see where it looked), run
`cargo run --release -p engine --example champ_detect -- <clip.mp4|screenshot.png> [seconds]`;
it saves `<input>.detect.png` with the matched icons boxed.

## Trying out: what was still up when you died

An experiment, not in the app yet. It reads the ability bar in your latest deaths that still have
footage (R, both summoner spells, health) and makes a page to mark each answer right or wrong:

```
cargo run --release -p engine --example ready_check
```

It only reads your library, and writes the page to `ready-check` in the Riftclips folder. `--deaths 30`
looks further back; `--dir` picks another Riftclips folder.

## Champ select

When a champ select starts, Riftclips opens its library window on the **Champ select** page (turn this off in Settings). The page shows:

- **Your lane,** on top: your champion with its **op.gg build** and **onetricks.gg** page, and your
  record on it once you lock in; next to it the lane opponent, your record against them, and links to
  the matchup on op.gg and onetricks.gg and to their counters on u.gg.
- **Both teams,** a line per player: champion (dimmed while only hovered), role, Riot ID linked to
  op.gg, solo rank, and the same links for the other picks. **All on op.gg** opens a multisearch.
- **Your games on the champion,** under the teams once you lock in: KDA, CS per minute, lane gold at
  10, LP, how you most often die on it, five games to open in Review (those against your lane
  opponent first), and **Review by pattern** for its deaths. Practice Tool games are left out.

The sidebar entry then follows the game: Game loading, Live game.

- **Hidden names:** when Riot hides players' names (usually allies and enemies in ranked solo/duo), Riftclips says so and never tries to look them up. Picks still appear.

To check what the League client reports, run `cargo run -p league --example lcu_probe` during a champ select and paste the output.

## In-game overlay

Needs **Smart App Control off** (Windows Security > App & browser control >
Smart App Control settings); it blocks the overlay program because it is not
signed. The game must be in **Borderless** mode.

- **Ranks:** on the loading screen and for 10 seconds into the game, then while **F7** is held.
  Each row also shows the player's mastery of the champion they are on (crest, level, points), from
  the League client; a match's Players table keeps it too.
- **Match overview** opens and closes with **Ctrl+X** by default. Drag the header to move it. It shows
  what Tab doesn't: rank and mastery, CS a minute and kill participation, each full item with the
  time it was finished under it, and item gold against the lane opponent. On your team's rows green is ahead of the lane
  opponent and red behind. The header has your team's item gold lead, how it moved in the last five
  minutes, and full items on each side. Select a row for its items with their times, how they compare
  with the lane opponent's, vision and account level, and any column or older item a narrow screen has no room for.
  Select a linked player name to open OP.GG. The F7 and Tab panels stay click-through.
  The game rounds everyone's live CS down to the nearest 10, so CS a minute is a close estimate. Item
  times need Riftclips running when the item was finished ("done" otherwise), and a full item is one
  costing 1,900 gold or more.
- **Gold difference:** while **Tab** is held (the scoreboard), between each pair of lane
  opponents, plus the team total. Green means your side has more item gold.
- Settings > In game turns each part on or off, sets the panel size and moves the gold numbers if they do not line up with the scoreboard. Its keys are in Settings > Hotkeys.

To check the panels without the app:

```
target\release\riftclip-overlay.exe --demo
target\release\riftclip-overlay.exe --demo-gold
target\release\riftclip-overlay.exe --demo-page
```

Close a demo with `taskkill /IM riftclip-overlay.exe /F`.

## Instant replay

When you die, the last 8 seconds (ending 2 seconds after the death) play muted
in a corner window over the game, about 3 seconds after the death. It closes
when it has played or when you respawn.

- **F10** switches it between the corner and a large view (95% of the screen, centred, with a red
  border so the live game shows around it), or with no replay showing, plays the
  last one again; **F11** closes it. Riftclips reads these keys without taking them, so the game
  still receives them.
- Length, corner, size and on/off are in Settings > In game, the keys in Settings > Hotkeys.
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

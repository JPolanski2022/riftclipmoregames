# Riftclip

A personal League of Legends companion for Windows, written in Rust: automatic
match recording with an event timeline and clips, plus an in-game rank viewer
and item-gold difference panel. Nothing is injected into the game; all data
comes from Riot's local APIs.

## Status

| Part | Where | State |
|---|---|---|
| League data (live API, events, gold, ranks, client parsing) | `crates/league` | Unit-tested; client endpoints confirmed against a real client |
| Clip library (SQLite, auto-clips, retention, ffmpeg) | `crates/library` | Unit-tested; ffmpeg operations tested for real |
| Recorder | `crates/recorder` | Confirmed working on Windows (1440p60, game-only audio) |
| Match engine, runner, command-line tool | `crates/engine` | Tested with a fake recorder and real ffmpeg; recording confirmed on Windows |
| Tray app | `app/src-tauri` | Recording and playback confirmed on Windows |
| Library window (player, timeline, clip cutting, clips, settings) | `app/ui` | Tested in a browser against a stand-in backend; **not yet run inside the app on Windows** |
| Instant death replay | `crates/engine/src/replay.rs`, `app/src-tauri/src/replay_window.rs`, `app/ui/replay.html` | Cutting tested against a growing file; page tested in a browser; **window over the game not yet tried on Windows** |
| In-game overlay (ranks; gold difference on the Tab scoreboard) | `crates/overlay` | Renders on a Linux test display; **not yet run on Windows**. Needs Smart App Control off |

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
- **Clips:** every clip, automatic or saved by you; click one to play it, rename, delete or show its file.
- **Settings:** the heading font (Inter by default, 15 others bundled under the SIL Open Font License), recording quality, which moments become automatic clips and their padding, how many full recordings are kept, and the hotkeys.
- **Storage:** full recordings of only the **3 most recent matches** are kept (changeable in Settings). Clips are never deleted, and older matches keep their timeline and players.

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

- **F10** switches it between the corner and full screen, or with no replay showing, plays the
  last one again; **F11** closes it. Riftclip reads these keys without taking them, so the game
  still receives them.
- Length, corner, size, keys and on/off are in Settings > Instant replay.
- The game must be in **Borderless** mode; nothing can show over exclusive Fullscreen.

## Instant-replay feasibility test

Checks whether an in-game "replay of your death" can be cut from the recording
while it is still being written. Quit the Riftclip tray app first, start a
Practice Tool game in **Borderless** mode, then run:

```
cargo run -p recorder --release --example replay_probe
```

Play normally for the 90 seconds it runs. It prints a line every few seconds and
a summary at the end; paste everything from "Summary" down. The replays it cut
are in the `replay-probe` folder.

## Command-line tool (same engine, no tray or window)

```
cargo run -p engine --release --bin riftclip-cli
```

## Capture spike (milestone 1, done)

```
cargo run -p recorder --release --example spike -- --seconds 120 --out spike.mp4
```

Options: `--process NAME`, `--out PATH`, `--seconds N`, `--fps N`,
`--bitrate KBPS`, `--no-audio`. Without `--seconds` it records until Enter.

## Tests

```
cargo test --workspace
```

To capture real API data for the tests, run during a match:

```
cargo run -p league --example dump_live -- crates/league/tests/fixtures/allgamedata_real.json
```

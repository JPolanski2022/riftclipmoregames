//! Reads Insights Capture's library (its `db.sqlite3`, opened read-only):
//! the videos it recorded and the game events it logged in them.
//!
//! Insights gets the events from Overwolf's game events (kills, deaths,
//! assists, kill feed); each is stored with its time in the video
//! (`timestamp`, seconds) and on the wall clock (`occurred_at`, Unix seconds).

use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// `%APPDATA%\Insights Capture\db.sqlite3`.
pub fn default_db() -> Option<PathBuf> {
    let appdata = std::env::var_os("APPDATA")?;
    Some(PathBuf::from(appdata).join("Insights Capture").join("db.sqlite3"))
}

#[derive(Debug, Clone, PartialEq)]
pub struct Video {
    pub uuid: String,
    /// "recording", "imported", "highlight", "clip" or "replay".
    pub kind: String,
    /// Unix seconds.
    pub created_at: f64,
    pub duration: f64,
    pub path: String,
    /// Overwolf's game id, when Insights knew the game.
    pub game_class: Option<i64>,
    /// The parts of another video this one was cut from: (source video,
    /// start, end in the source). Empty when it was not cut from one.
    pub segments: Vec<Segment>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Segment {
    pub source: String,
    pub start: f64,
    pub end: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Event {
    /// Seconds into the video.
    pub timestamp: f64,
    /// Unix seconds.
    pub occurred_at: f64,
    pub game_class: i64,
    pub feature: String,
    pub key: String,
    pub value: Option<String>,
}

/// Insights' database, open read-only. Insights keeps writing to it while
/// this is open; reads wait briefly if it is busy.
pub struct Reader {
    conn: Connection,
}

impl Reader {
    pub fn open(path: &Path) -> rusqlite::Result<Reader> {
        let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX)?;
        conn.busy_timeout(Duration::from_secs(5))?;
        Ok(Reader { conn })
    }

    fn has_table(&self, name: &str) -> bool {
        self.conn
            .query_row("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1", [name], |_| Ok(()))
            .is_ok()
    }

    /// Every video Insights has that is not in its recycle bin.
    pub fn videos(&self) -> rusqlite::Result<Vec<Video>> {
        let recycled = if self.has_table("video_recycled_at") {
            "AND v.uuid NOT IN (SELECT video_uuid FROM video_recycled_at)"
        } else {
            ""
        };
        let sql = format!(
            "SELECT v.uuid, v.type, v.created_at, v.duration, v.file_path,
                    (SELECT i.game_id FROM video_game_info_internal i
                      WHERE i.video_uuid = v.uuid AND i.id_type = 'overwolf_game_class_id' LIMIT 1)
             FROM video v WHERE 1 = 1 {recycled} ORDER BY v.created_at"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let mut videos: Vec<Video> = stmt
            .query_map([], |r| {
                Ok(Video {
                    uuid: r.get(0)?,
                    kind: r.get(1)?,
                    created_at: r.get(2)?,
                    duration: r.get(3)?,
                    path: r.get(4)?,
                    game_class: r.get(5)?,
                    segments: Vec::new(),
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        let mut stmt = self.conn.prepare(
            "SELECT video_uuid, source_video_uuid, source_start_time, source_end_time FROM video_clip
             WHERE source_video_uuid IS NOT NULL AND source_start_time IS NOT NULL AND source_end_time IS NOT NULL
             ORDER BY video_uuid, start_time",
        )?;
        let segs: Vec<(String, Segment)> = stmt
            .query_map([], |r| Ok((r.get(0)?, Segment { source: r.get(1)?, start: r.get(2)?, end: r.get(3)? })))?
            .collect::<rusqlite::Result<_>>()?;
        let index: std::collections::HashMap<String, usize> = videos.iter().enumerate().map(|(i, v)| (v.uuid.clone(), i)).collect();
        for (video, seg) in segs {
            if let Some(&i) = index.get(&video) {
                videos[i].segments.push(seg);
            }
        }
        Ok(videos)
    }

    /// The latest value Insights logged for `feature`/`key` while recording a
    /// video (its game info: champion, score, end-of-game stats), skipping
    /// empty ones. JSON text.
    pub fn info(&self, video: &str, feature: &str, key: &str) -> rusqlite::Result<Option<String>> {
        use rusqlite::OptionalExtension;
        if !self.has_table("video_game_info_update") {
            return Ok(None);
        }
        self.conn
            .query_row(
                "SELECT value FROM video_game_info_update WHERE video_uuid = ?1 AND feature = ?2 AND key = ?3
                   AND value IS NOT NULL AND value NOT IN ('null', '\"\"', '{}')
                 ORDER BY timestamp DESC LIMIT 1",
                [video, feature, key],
                |r| r.get(0),
            )
            .optional()
    }

    /// The events logged in one video (without the once-a-second clock).
    pub fn events(&self, video: &str) -> rusqlite::Result<Vec<Event>> {
        let mut stmt = self.conn.prepare(
            "SELECT timestamp, occurred_at, game_class_id, feature, key, value FROM video_game_event
             WHERE video_uuid = ?1 AND key <> 'match_clock' ORDER BY timestamp",
        )?;
        let rows = stmt.query_map([video], |r| {
            Ok(Event { timestamp: r.get(0)?, occurred_at: r.get(1)?, game_class: r.get(2)?, feature: r.get(3)?, key: r.get(4)?, value: r.get(5)? })
        })?;
        rows.collect()
    }
}

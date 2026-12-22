//! The online match history: signing in to the user's own Supabase project
//! with an emailed code, and uploading the library's matches to it.
//!
//! Only match information is uploaded (no recordings, clips or file paths).
//! Row level security on the project keeps the rows readable by the signed-in
//! user alone.

mod api;
mod clips;
mod sync;

pub use api::{Client, Config, Error, Session};
pub use clips::{preview as preview_clips, sync_clips, wanted as clip_wanted, ClipOptions, ClipReport};
pub use sync::{payload, sync, Report};

use library::Library;

/// Where the sign-in is kept, next to the settings.
const SESSION_KEY: &str = "cloud_session";

pub fn load_session(lib: &Library) -> Option<Session> {
    lib.value(SESSION_KEY).ok().flatten().and_then(|j| serde_json::from_str(&j).ok())
}

pub fn save_session(lib: &Library, session: &Session) -> Result<(), Error> {
    let json = serde_json::to_string(session).map_err(|e| Error::Other(e.to_string()))?;
    lib.store_value(SESSION_KEY, Some(&json)).map_err(|e| Error::Other(e.to_string()))
}

/// Sign out: forget the sign-in and what was uploaded, so signing in again
/// (perhaps to another project) uploads the whole library.
pub fn sign_out(lib: &Library) -> Result<(), Error> {
    lib.store_value(SESSION_KEY, None).map_err(|e| Error::Other(e.to_string()))?;
    lib.clear_cloud_synced().map_err(|e| Error::Other(e.to_string()))
}

/// Swap a sign-in that is about to run out for a new one, stored at once
/// (the old refresh token stops working). To be called right before every
/// request: an access token lasts an hour, and a rejected one is taken to
/// mean the user is signed out.
pub(crate) fn keep_fresh(lib: &Library, client: &Client, session: &mut Session, now: i64) -> Result<(), Error> {
    if session.expiring(now) {
        *session = client.refresh(session)?;
        save_session(lib, session)?;
    }
    Ok(())
}

/// What [`wipe`] removed.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct WipeReport {
    pub matches: usize,
    pub clips: usize,
}

/// Remove everything this PC put online: every match (with its details) and
/// every clip with its files. Nothing on this PC changes; the caller should
/// turn automatic uploads off, or the next upload puts it all back.
pub fn wipe(lib: &Library, client: &Client, session: &mut Session, now: i64) -> Result<WipeReport, Error> {
    let e = |e: library::Error| Error::Other(e.to_string());
    keep_fresh(lib, client, session, now)?;
    let mut matches: Vec<i64> = lib.cloud_synced().map_err(e)?.into_keys().collect();
    matches.sort_unstable();
    let mut clips: Vec<i64> = lib.cloud_clips().map_err(e)?.into_keys().collect();
    clips.sort_unstable();
    for chunk in clips.chunks(100) {
        let paths: Vec<String> = chunk.iter().flat_map(|id| [format!("{}/{id}.mp4", session.user_id), format!("{}/{id}.jpg", session.user_id)]).collect();
        client.delete_files(session, &paths)?;
        client.delete_rows(session, "clips", chunk)?;
    }
    for chunk in matches.chunks(100) {
        client.delete_matches(session, chunk)?;
    }
    lib.clear_cloud_synced().map_err(e)?;
    Ok(WipeReport { matches: matches.len(), clips: clips.len() })
}

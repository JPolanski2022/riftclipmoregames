//! Updates from the GitHub releases of the repository the installer was
//! built from. Only builds made by the release workflow can update: it puts
//! the release address and the public key of the signing key into the
//! program; updates must be signed with the matching private key.
//! Copies built at home with install.ps1 have neither and never check.

use crate::AppState;
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::UpdaterExt;

/// Public key matching the key releases are signed with (minisign, base64).
pub const PUBKEY: Option<&str> = option_env!("RIFTCLIP_UPDATER_PUBKEY");
/// `https://github.com/<owner>/<repo>/releases/latest/download/latest.json`.
pub const URL: Option<&str> = option_env!("RIFTCLIP_UPDATE_URL");

/// How often to look for an update while running.
const EVERY: std::time::Duration = std::time::Duration::from_secs(6 * 3600);

pub fn enabled() -> bool {
    PUBKEY.is_some_and(|k| !k.trim().is_empty()) && URL.is_some_and(|u| u.starts_with("https://"))
}

/// The updater plugin, set up with the public key (None for home builds).
pub fn plugin() -> Option<tauri::plugin::TauriPlugin<tauri::Wry, tauri_plugin_updater::Config>> {
    enabled().then(|| tauri_plugin_updater::Builder::new().pubkey(PUBKEY.unwrap_or_default().trim()).build())
}

fn updater(app: &AppHandle) -> Result<tauri_plugin_updater::Updater, String> {
    let url = tauri::Url::parse(URL.unwrap_or_default().trim()).map_err(|e| e.to_string())?;
    app.updater_builder()
        .pubkey(PUBKEY.unwrap_or_default().trim())
        .endpoints(vec![url])
        .map_err(|e| e.to_string())?
        .build()
        .map_err(|e| e.to_string())
}

/// Look for a newer release. Remembers it (for the window and the tray) and
/// returns its version.
pub async fn check(app: &AppHandle) -> Result<Option<String>, String> {
    if !enabled() {
        return Err("This copy was built at home, so it does not update itself: use git pull and install.ps1.".into());
    }
    let found = updater(app)?.check().await.map_err(|e| format!("could not look for updates: {e}"))?;
    let version = found.map(|u| u.version);
    app.state::<AppState>().status.lock().unwrap().update = version.clone();
    if let (Some(v), Some(tray)) = (&version, app.tray_by_id("main")) {
        let _ = tray.set_tooltip(Some(format!("Riftclip: update {v} available")));
    }
    if let Some(item) = app.state::<AppState>().update_item.lock().unwrap().as_ref() {
        let _ = item.set_text(match &version {
            Some(v) => format!("Install update {v}"),
            None => "Check for updates".to_string(),
        });
    }
    Ok(version)
}

/// Check at start and every few hours.
pub fn check_in_background(app: AppHandle) {
    if !enabled() {
        return;
    }
    tauri::async_runtime::spawn(async move {
        loop {
            match check(&app).await {
                Ok(Some(v)) => crate::log(&app.state::<AppState>().base_dir, &format!("update {v} is available")),
                Ok(None) => {}
                Err(e) => crate::log(&app.state::<AppState>().base_dir, &e),
            }
            tokio_sleep(EVERY).await;
        }
    });
}

async fn tokio_sleep(d: std::time::Duration) {
    let (tx, rx) = tauri::async_runtime::channel::<()>(1);
    std::thread::spawn(move || {
        std::thread::sleep(d);
        let _ = tx.blocking_send(());
    });
    let mut rx = rx;
    let _ = rx.recv().await;
}

/// Download and install the newest release, then restart. Refused while a
/// match is being recorded.
pub async fn install(app: &AppHandle) -> Result<(), String> {
    if app.state::<AppState>().status.lock().unwrap().match_id.is_some() {
        return Err("A match is being recorded. Update after it ends.".into());
    }
    let Some(update) = updater(app)?.check().await.map_err(|e| e.to_string())? else {
        return Err("Riftclip is already up to date.".into());
    };
    crate::log(&app.state::<AppState>().base_dir, &format!("installing update {}", update.version));
    update.download_and_install(|_, _| {}, || {}).await.map_err(|e| format!("the update could not be installed: {e}"))?;
    // On Windows the installer takes over and starts the new version itself.
    app.restart();
}

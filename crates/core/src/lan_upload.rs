//! Adding photos and videos from a phone to one folder the user has chosen. Existing files are never
//! replaced, and a file only appears under its real name once it has arrived completely.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime};

use axum::body::Body;
use axum::extract::{Query, State};
use axum::http::{HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest, Sha256};
use shibapix_media::scanner::{classify_extension, compute_sha256, picture_date};
use shibapix_store::{NewStorage, StorageKind};
use tokio::io::AsyncWriteExt;

use crate::lan::{App, blocking, from_own_page};
use crate::{Core, CoreError, Event, Result};

const DIR_KEY: &str = "lan_upload_dir";
const ENABLED_KEY: &str = "lan_upload";
const BY_MONTH_KEY: &str = "lan_upload_by_month";
const PART_PREFIX: &str = ".shibapix-";
const PART_SUFFIX: &str = ".part";
/// The library is updated once no further file has arrived for this long.
const SETTLE: Duration = Duration::from_secs(3);

#[derive(Debug, Serialize)]
pub struct UploadStatus {
    pub enabled: bool,
    pub dir: Option<String>,
    /// Sorted into `2026/2026-12` instead of all in one folder.
    pub by_month: bool,
}

#[derive(Default)]
pub(crate) struct Uploads {
    /// Choosing a free name and moving the file there is done by one upload at a time.
    placing: Arc<std::sync::Mutex<()>>,
    received: AtomicU64,
}

impl Core {
    pub(crate) fn lan_upload_status(&self) -> UploadStatus {
        let settings = self.reader.lock().unwrap().get_settings().unwrap_or_default();
        UploadStatus {
            enabled: settings.get(ENABLED_KEY).and_then(|v| v.as_bool()).unwrap_or(false),
            dir: settings.get(DIR_KEY).and_then(|v| v.as_str()).map(String::from),
            by_month: settings.get(BY_MONTH_KEY).and_then(|v| v.as_bool()).unwrap_or(false),
        }
    }

    /// Where phones may add files, if they may.
    pub(crate) fn lan_upload_dir(&self) -> Option<PathBuf> {
        let status = self.lan_upload_status();
        status.dir.filter(|_| status.enabled).map(PathBuf::from)
    }

    /// The folder joins the library unless it already is part of it, so that imports show up there.
    pub fn lan_set_upload(&self, enabled: bool, dir: Option<&str>) -> Result<()> {
        if let Some(dir) = dir {
            if !Path::new(dir).is_dir() {
                return Err(CoreError::BadRequest(format!("Folder not found: {dir}")));
            }
        }
        let dir = dir.map(String::from).or_else(|| self.lan_upload_status().dir);
        if enabled {
            let dir = dir.as_deref().ok_or_else(|| CoreError::BadRequest("Choose a folder first".into()))?;
            if self.storage_containing(Path::new(dir))?.is_none() {
                let name = Path::new(dir).file_name().map_or(dir.into(), |n| n.to_string_lossy().into_owned());
                self.store.lock().unwrap().add_storage(NewStorage {
                    name,
                    kind: StorageKind::Local,
                    root_path: dir.into(),
                    config: json!({}),
                })?;
                self.emit(Event::LibraryChanged);
            }
        }
        let store = self.store.lock().unwrap();
        store.set_setting(DIR_KEY, &json!(dir))?;
        store.set_setting(ENABLED_KEY, &json!(enabled))?;
        Ok(())
    }

    pub fn lan_set_upload_by_month(&self, by_month: bool) -> Result<()> {
        Ok(self.store.lock().unwrap().set_setting(BY_MONTH_KEY, &json!(by_month))?)
    }

    fn storage_containing(&self, dir: &Path) -> Result<Option<String>> {
        let comparable = |p: &Path| {
            let p = p.to_string_lossy().replace('\\', "/");
            PathBuf::from(if cfg!(windows) { p.to_lowercase() } else { p })
        };
        let dir = comparable(dir);
        let storages = self.reader.lock().unwrap().list_storages()?;
        let found = storages
            .into_iter()
            .find(|s| s.enabled && s.kind != StorageKind::R2 && dir.starts_with(comparable(Path::new(&s.root_path))));
        Ok(found.map(|s| s.id))
    }

    /// Removes what interrupted uploads of earlier days have left behind.
    pub(crate) fn clean_up_uploads(&self) {
        let Some(dir) = self.lan_upload_dir() else { return };
        tokio::task::spawn_blocking(move || {
            for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                let old = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok());
                if name.starts_with(PART_PREFIX)
                    && name.ends_with(PART_SUFFIX)
                    && old.is_some_and(|age| age > Duration::from_secs(24 * 3600))
                {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        });
    }
}

/// A plain file name that is safe on every system, or `None` if it is not a photo or video.
fn safe_name(name: &str) -> Option<String> {
    let base = name.rsplit(['/', '\\']).next()?;
    let clean: String = base
        .chars()
        .map(|c| if c.is_control() || "<>:\"|?*".contains(c) { '_' } else { c })
        .collect();
    let (stem, ext) = clean.trim().trim_start_matches('.').rsplit_once('.')?;
    let ext = ext.trim().to_ascii_lowercase();
    classify_extension(&ext)?;
    let mut stem: String = stem.trim_end_matches(['.', ' ']).chars().take(100).collect();
    let device = stem.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || (device.len() == 4
            && (device.starts_with("COM") || device.starts_with("LPT"))
            && device.ends_with(|c: char| c.is_ascii_digit()));
    if stem.is_empty() || reserved {
        stem.insert(0, '_');
    }
    Some(format!("{stem}.{ext}"))
}

struct RemoveOnDrop(PathBuf);

impl Drop for RemoveOnDrop {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Outcome {
    Saved,
    /// The same picture is already in the folder.
    Exists,
}

/// `2026/2026-12`, from the date inside the picture or else the one the phone gave.
fn month_folder(part: &Path, name: &str, modified: Option<SystemTime>) -> PathBuf {
    let ext = name.rsplit_once('.').map_or("", |(_, ext)| ext);
    let inside = classify_extension(ext)
        .filter(|(kind, ..)| *kind == "image")
        .and_then(|(_, format, _)| picture_date(part, format))
        .and_then(|t| chrono::DateTime::from_timestamp(t, 0))
        .map(|t| t.with_timezone(&chrono::Local));
    let time = inside.unwrap_or_else(|| modified.unwrap_or_else(SystemTime::now).into());
    PathBuf::from(time.format("%Y").to_string()).join(time.format("%Y-%m").to_string())
}

fn is_same_file(path: &Path, size: u64, sha256: &str) -> bool {
    std::fs::symlink_metadata(path).is_ok_and(|m| m.is_file() && m.len() == size)
        && compute_sha256(path).as_deref() == Some(sha256)
}

/// Moves a complete upload to its name, or the next free "name (2)", without ever replacing a file.
fn place(dir: &Path, part: &Path, name: &str, size: u64, sha256: &str) -> Result<Outcome> {
    let (stem, ext) = name.rsplit_once('.').unwrap_or((name, ""));
    for n in 1..100_000 {
        let target = dir.join(if n == 1 { name.to_string() } else { format!("{stem} ({n}).{ext}") });
        match std::fs::symlink_metadata(&target) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                std::fs::rename(part, &target)?;
                return Ok(Outcome::Saved);
            }
            Err(e) => return Err(e.into()),
            Ok(_) if is_same_file(&target, size, sha256) => return Ok(Outcome::Exists),
            Ok(_) => {}
        }
    }
    Err(CoreError::Internal("no free file name".into()))
}

#[derive(Deserialize)]
pub(crate) struct UploadQuery {
    name: String,
    /// When the picture was last changed on the phone, in ms: its date if it carries none itself.
    modified: Option<u64>,
}

/// One file per request, sent as the plain body.
pub(crate) async fn upload(
    State(app): App,
    Query(q): Query<UploadQuery>,
    headers: HeaderMap,
    body: Body,
) -> Response {
    let Some(dir) = app.core.lan_upload_dir().filter(|_| from_own_page(&headers)) else {
        return StatusCode::FORBIDDEN.into_response();
    };
    let Some(name) = safe_name(&q.name) else {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    };
    let by_month = app.core.lan_upload_status().by_month;
    match receive(&app.uploads, dir.clone(), name, q.modified, by_month, body).await {
        Ok(outcome) => {
            if outcome == Outcome::Saved {
                scan_when_settled(Arc::clone(&app), dir);
            }
            axum::Json(json!({ "status": outcome })).into_response()
        }
        Err(e) => {
            tracing::warn!("import from phone failed: {e}");
            StatusCode::INTERNAL_SERVER_ERROR.into_response()
        }
    }
}

async fn receive(
    uploads: &Uploads,
    dir: PathBuf,
    name: String,
    modified: Option<u64>,
    by_month: bool,
    body: Body,
) -> Result<Outcome> {
    let part = dir.join(format!("{PART_PREFIX}{}{PART_SUFFIX}", uuid::Uuid::new_v4().simple()));
    // Also runs when the phone disconnects halfway and this future is dropped.
    let cleanup = RemoveOnDrop(part.clone());
    let mut file = tokio::fs::File::create_new(&part).await?;
    let (mut hash, mut size) = (Sha256::new(), 0u64);
    let mut chunks = body.into_data_stream();
    while let Some(chunk) = chunks.next().await {
        let chunk = chunk.map_err(|e| CoreError::Internal(e.to_string()))?;
        hash.update(&chunk);
        size += chunk.len() as u64;
        file.write_all(&chunk).await?;
    }
    if size == 0 {
        return Err(CoreError::BadRequest("empty file".into()));
    }
    file.flush().await?;
    let file = file.into_std().await;
    let sha256 = hex::encode(hash.finalize());
    let placing = Arc::clone(&uploads.placing);
    blocking(move || {
        let taken = modified.and_then(|ms| SystemTime::UNIX_EPOCH.checked_add(Duration::from_millis(ms)));
        let taken = taken.filter(|t| *t <= SystemTime::now());
        if let Some(time) = taken {
            let _ = file.set_modified(time);
        }
        // People delete pictures from the phone once they are imported, so they must really be on disk.
        file.sync_all()?;
        drop(file);
        let _one_at_a_time = placing.lock().unwrap();
        // Before sorting was turned on, it may have arrived in the folder itself.
        if by_month && is_same_file(&dir.join(&name), size, &sha256) {
            return Ok(Outcome::Exists);
        }
        let target = if by_month { dir.join(month_folder(&part, &name, taken)) } else { dir };
        std::fs::create_dir_all(&target)?;
        let outcome = place(&target, &part, &name, size, &sha256);
        drop(cleanup);
        outcome
    })
    .await
}

fn scan_when_settled(app: Arc<crate::lan::Shared>, dir: PathBuf) {
    let mine = app.uploads.received.fetch_add(1, Ordering::SeqCst) + 1;
    tokio::spawn(async move {
        tokio::time::sleep(SETTLE).await;
        if app.uploads.received.load(Ordering::SeqCst) != mine {
            return; // a later file takes care of it
        }
        let core = &app.core;
        let Ok(Some(id)) = core.storage_containing(&dir) else { return };
        // A scan that is already under way may have passed the folder; look again after it.
        while core.scanning.lock().unwrap().contains(&id) {
            tokio::time::sleep(Duration::from_secs(1)).await;
        }
        if let Err(e) = core.scan_storage(&id).await {
            tracing::warn!("scan after import failed: {e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_inside_the_folder_and_are_media() {
        let ok = |a: &str, b: &str| assert_eq!(safe_name(a).as_deref(), Some(b), "{a}");
        ok("IMG_1.HEIC", "IMG_1.heic");
        ok("../../合影 1.jpg", "合影 1.jpg");
        ok("C:\\Windows\\a.png", "a.png");
        ok("a:b?.jpg", "a_b_.jpg");
        ok("con.jpg", "_con.jpg");
        ok("COM1.x.jpg", "_COM1.x.jpg");
        ok("trail. .jpg", "trail.jpg");
        for bad in ["", ".jpg", "run.exe", "a.jpg.lnk", "noext", "a/..", "page.html", "x.svg"] {
            assert_eq!(safe_name(bad), None, "{bad}");
        }
    }
}

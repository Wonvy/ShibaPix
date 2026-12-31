//! Daily backups of the library data, in the data folder and in a folder of the user's choice, and
//! going back to one of them.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use chrono::{Datelike, Local, NaiveDateTime, TimeZone};
use serde::Serialize;
use serde_json::json;
use shibapix_media::thumbs::{ThumbSize, thumb_path};
use shibapix_store::{BackupInfo, Store};

use crate::{Core, CoreError, Event, Result};

const DIR_KEY: &str = "backup_dir";
const ID_KEY: &str = "library_id";
const EVERY: i64 = 24 * 3600;
const KEEP_NEWEST: usize = 7;
const KEEP_MONTHS: usize = 6;
const PREFIX: &str = "ShibaPix-";
const TIME: &str = "%Y%m%d-%H%M%S";

#[derive(Debug, Clone, Serialize)]
pub struct BackupFile {
    pub path: String,
    pub created_at: i64,
    pub size_bytes: u64,
    /// In the chosen folder rather than on this computer only.
    pub external: bool,
    /// Made by this installation; false for those of another computer in the same folder.
    pub own: bool,
}

#[derive(Debug, Serialize)]
pub struct BackupStatus {
    pub dir: Option<String>,
    pub files: Vec<BackupFile>,
    /// Why the last copy to the chosen folder did not work.
    pub error: Option<String>,
    /// Set if the library was damaged at this start and has been brought back from a backup.
    pub recovered: Option<bool>,
}

/// `ShibaPix-1a2b3c4d-20261231-093000.db`: which installation, and when.
fn parse_name(name: &str) -> Option<(&str, i64)> {
    let (id, time) = name.strip_prefix(PREFIX)?.strip_suffix(".db")?.split_once('-')?;
    let time = NaiveDateTime::parse_from_str(time, TIME).ok()?;
    let valid = id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit());
    valid.then_some((id, Local.from_local_datetime(&time).earliest()?.timestamp()))
}

fn list(dir: &Path, own_id: &str, external: bool) -> std::io::Result<Vec<BackupFile>> {
    let mut files: Vec<BackupFile> = std::fs::read_dir(dir)?
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let (id, created_at) = parse_name(&name)?;
            Some(BackupFile {
                path: entry.path().to_string_lossy().into_owned(),
                created_at,
                size_bytes: entry.metadata().ok()?.len(),
                external,
                own: id == own_id,
            })
        })
        .collect();
    files.sort_by_key(|f| std::cmp::Reverse(f.created_at));
    Ok(files)
}

/// Which of the times (newest first) to give up: all but the newest few and the last of recent months.
fn outdated(times: &[i64]) -> Vec<usize> {
    let mut months = Vec::new();
    let mut drop = Vec::new();
    for (i, time) in times.iter().enumerate() {
        let month = Local.timestamp_opt(*time, 0).earliest().map(|t| (t.year(), t.month()));
        let last_of_month = !months.contains(&month);
        if last_of_month {
            months.push(month);
        }
        if i >= KEEP_NEWEST && !(last_of_month && months.len() <= KEEP_MONTHS) {
            drop.push(i);
        }
    }
    drop
}

fn tidy(dir: &Path, own_id: &str) {
    let mut files = list(dir, own_id, false).unwrap_or_default();
    files.retain(|f| f.own);
    let times: Vec<i64> = files.iter().map(|f| f.created_at).collect();
    for i in outdated(&times) {
        let _ = std::fs::remove_file(&files[i].path);
    }
}

/// Copies under a temporary name first, so a half-written backup never looks like a good one.
pub(crate) fn copy_whole(from: &Path, to: &Path) -> std::io::Result<()> {
    let part = to.with_extension("part");
    let result = std::fs::copy(from, &part)
        .and_then(|_| std::fs::File::options().write(true).open(&part)?.sync_all())
        .and_then(|()| std::fs::rename(&part, to));
    if result.is_err() {
        let _ = std::fs::remove_file(&part);
    }
    result
}

fn local_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("backups")
}

/// Opens the library. If its file is damaged beyond reading, sets it aside and goes back to the newest
/// usable backup on this computer. The second value tells whether there was one.
pub(crate) fn open_or_recover(data_dir: &Path) -> Result<(Store, Option<bool>)> {
    let db = data_dir.join("shibapix.db");
    let error = match Store::open(&db) {
        Ok(store) => return Ok((store, None)),
        Err(e) if e.is_damaged_file() => e,
        Err(e) => return Err(e.into()),
    };
    tracing::error!("library is damaged: {error}");
    let stamp = Local::now().format(TIME);
    for suffix in ["", "-wal", "-shm"] {
        let from = data_dir.join(format!("shibapix.db{suffix}"));
        if from.exists() {
            std::fs::rename(&from, data_dir.join(format!("shibapix-damaged-{stamp}.db{suffix}")))?;
        }
    }
    let mut store = Store::open(&db)?;
    let backups = list(&local_dir(data_dir), "", false).unwrap_or_default();
    let restored = backups.iter().any(|b| store.restore_backup(Path::new(&b.path)).is_ok());
    Ok((store, Some(restored)))
}

impl Core {
    /// Tells backups of several computers in one folder apart.
    pub(crate) fn library_id(&self) -> Result<String> {
        let store = self.store.lock().unwrap();
        if let Some(id) = store.get_settings()?.get(ID_KEY).and_then(|v| v.as_str()) {
            return Ok(id.to_string());
        }
        let id = uuid::Uuid::new_v4().simple().to_string()[..8].to_string();
        store.set_setting(ID_KEY, &json!(id))?;
        Ok(id)
    }

    fn backup_dir(&self) -> Option<PathBuf> {
        let settings = self.reader.lock().unwrap().get_settings().ok()?;
        settings.get(DIR_KEY)?.as_str().filter(|d| !d.is_empty()).map(PathBuf::from)
    }

    pub fn backup_status(&self) -> Result<BackupStatus> {
        let id = self.library_id()?;
        let dir = self.backup_dir();
        let mut error = self.backup_error.lock().unwrap().clone();
        let mut files = match dir.as_deref().map(|d| list(d, &id, true)) {
            Some(Ok(files)) => files,
            Some(Err(e)) => {
                error = Some(e.to_string());
                Vec::new()
            }
            None => Vec::new(),
        };
        // Each backup once, preferably where it survives a broken disk.
        for file in list(&local_dir(&self.data_dir), &id, false).unwrap_or_default() {
            if !files.iter().any(|f| f.own && f.created_at == file.created_at) {
                files.push(file);
            }
        }
        files.sort_by_key(|f| std::cmp::Reverse(f.created_at));
        Ok(BackupStatus {
            dir: dir.map(|d| d.to_string_lossy().into_owned()),
            files,
            error,
            recovered: self.recovered,
        })
    }

    /// `None` keeps backups on this computer only.
    pub fn set_backup_dir(&self, dir: Option<&str>) -> Result<()> {
        if let Some(dir) = dir {
            if !Path::new(dir).is_dir() {
                return Err(CoreError::BadRequest(format!("Folder not found: {dir}")));
            }
        }
        self.store.lock().unwrap().set_setting(DIR_KEY, &json!(dir))?;
        *self.backup_error.lock().unwrap() = None;
        Ok(())
    }

    /// Makes a backup if the last one is old enough, or in any case if `force`d, and brings the chosen
    /// folder up to date.
    pub fn back_up(&self, force: bool) -> Result<()> {
        let _one_at_a_time = self.backup_lock.lock().unwrap();
        self.back_up_locked(force)
    }

    fn back_up_locked(&self, force: bool) -> Result<()> {
        if self.reader.lock().unwrap().list_storages()?.is_empty() {
            return Ok(()); // nothing worth keeping, and it must not push out older ones
        }
        let id = self.library_id()?;
        let dir = local_dir(&self.data_dir);
        std::fs::create_dir_all(&dir)?;
        let mut newest = list(&dir, &id, false)?.into_iter().find(|f| f.own);
        let now = chrono::Utc::now().timestamp();
        // A clock that was set back must not stop backups.
        if force || newest.as_ref().is_none_or(|f| !(0..EVERY).contains(&(now - f.created_at))) {
            let mut time = Local::now();
            let target = loop {
                let target = dir.join(format!("{PREFIX}{id}-{}.db", time.format(TIME)));
                if !target.exists() {
                    break target;
                }
                time += chrono::Duration::seconds(1);
            };
            let part = target.with_extension("part");
            let _ = std::fs::remove_file(&part);
            let db = self.data_dir.join("shibapix.db");
            let written = shibapix_store::write_backup(&db, &part, now, env!("CARGO_PKG_VERSION"));
            if let Err(e) = written.map_err(CoreError::from).and_then(|()| Ok(std::fs::rename(&part, &target)?)) {
                let _ = std::fs::remove_file(&part);
                return Err(e);
            }
            tidy(&dir, &id);
            newest = list(&dir, &id, false)?.into_iter().find(|f| f.own);
        }
        let (Some(newest), Some(external)) = (newest, self.backup_dir()) else {
            return Ok(());
        };
        let name = Path::new(&newest.path).file_name().unwrap_or_default().to_owned();
        let copied = match external.join(&name) {
            target if target.exists() => Ok(()),
            target => copy_whole(Path::new(&newest.path), &target).map(|()| tidy(&external, &id)),
        };
        *self.backup_error.lock().unwrap() = copied.as_ref().err().map(ToString::to_string);
        copied.map_err(Into::into)
    }

    /// A private copy to read from: the original may be on a slow or read-only share.
    fn fetch_backup(&self, path: &str) -> Result<TempCopy> {
        let dir = local_dir(&self.data_dir);
        std::fs::create_dir_all(&dir)?;
        let copy = TempCopy(dir.join(format!("{}.tmp", uuid::Uuid::new_v4().simple())));
        std::fs::copy(path, &copy.0)?;
        Ok(copy)
    }

    /// What a backup contains, and what the library contains now.
    pub fn inspect_backup(&self, path: &str) -> Result<(BackupInfo, BackupInfo)> {
        let copy = self.fetch_backup(path)?;
        let info = shibapix_store::read_backup_info(&copy.0)?;
        Ok((info, self.reader.lock().unwrap().library_info()?))
    }

    /// Replaces the library data with a backup, after backing up the current state.
    pub fn restore_backup(self: &Arc<Self>, path: &str) -> Result<()> {
        let _one_at_a_time = self.backup_lock.lock().unwrap();
        let copy = self.fetch_backup(path)?;
        shibapix_store::read_backup_info(&copy.0)?;
        if let Err(e) = self.back_up_locked(true) {
            // An unreachable folder is no reason to stop; a missing local backup is.
            let external_only = self.backup_error.lock().unwrap().is_some();
            if !external_only {
                return Err(e);
            }
        }
        {
            let _folders = self.folder_lock.lock().unwrap();
            let _files = self.trash_lock.lock().unwrap();
            let mut store = self.store.lock().unwrap();
            let _reader = self.reader.lock().unwrap();
            store.restore_backup(&copy.0)?;
            self.prefer_mine_in_folders(&store)?;
            // On another computer there are no thumbnails yet.
            let sample = store.sample_thumbed(50)?;
            let cache = self.cache_dir();
            let present = sample.iter().filter(|id| thumb_path(&cache, id, ThumbSize::Sm).is_file()).count();
            if present * 2 < sample.len() {
                store.reset_thumbs()?;
            }
        }
        self.emit(Event::LibraryChanged);
        self.resume_indexing();
        Ok(())
    }

    /// Runs for as long as the app is open: daily backups, and emptying what has expired in the bin.
    pub(crate) fn start_housekeeping(self: &Arc<Self>) {
        let core = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(20)).await;
            while let Some(core) = core.upgrade() {
                let _ = tokio::task::spawn_blocking(move || {
                    if let Err(e) = core.back_up(false) {
                        tracing::warn!("backup failed: {e}");
                    }
                    if let Err(e) = core.purge_expired_trash() {
                        tracing::warn!("could not empty the recycle bin: {e}");
                    }
                })
                .await;
                tokio::time::sleep(Duration::from_secs(3600)).await;
            }
        });
    }
}

/// A file for a moment, removed when done.
pub(crate) struct TempCopy(pub(crate) PathBuf);

impl Drop for TempCopy {
    fn drop(&mut self) {
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let mut path = self.0.clone().into_os_string();
            path.push(suffix);
            let _ = std::fs::remove_file(path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_only_its_own_file_names() {
        let (id, time) = parse_name("ShibaPix-1a2b3c4d-20261231-093000.db").unwrap();
        assert_eq!(id, "1a2b3c4d");
        assert_eq!(Local.timestamp_opt(time, 0).unwrap().format(TIME).to_string(), "20261231-093000");
        for other in ["ShibaPix-1a2b3c4d-20261231-093000.part", "ShibaPix-x-20261231-093000.db", "photos.db", "ShibaPix-notes.db"] {
            assert!(parse_name(other).is_none(), "{other}");
        }
    }

    #[test]
    fn keeps_a_week_and_one_per_month() {
        // One backup a day for a year, newest first.
        let start = Local.with_ymd_and_hms(2026, 12, 20, 12, 0, 0).unwrap();
        let times: Vec<i64> = (0..365).map(|d| (start - chrono::Duration::days(d)).timestamp()).collect();
        let dropped = outdated(&times);
        let kept: Vec<i64> = (0..365).filter(|i| !dropped.contains(i)).map(|i| times[i]).collect();
        assert_eq!(kept.len(), KEEP_NEWEST + KEEP_MONTHS - 1);
        assert_eq!(kept[..KEEP_NEWEST], times[..KEEP_NEWEST]);
        let oldest = Local.timestamp_opt(*kept.last().unwrap(), 0).unwrap();
        assert_eq!((oldest.month(), oldest.day()), (7, 31));
        assert!(outdated(&times[..5]).is_empty());
    }
}

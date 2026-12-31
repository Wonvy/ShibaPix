//! Keeps what people did with their photos next to the photos, in a hidden folder at the root of each
//! storage. Every computer writes one file of its own there and reads those of the others, so nobody
//! ever overwrites somebody else's work. The library itself stays on this computer.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime};

use serde::Serialize;
use serde_json::json;
use shibapix_store::{Merge, StorageKind, StorageLocation, folder_data_digest, write_folder_data};

use crate::backup::{TempCopy, copy_whole};
use crate::indexer::is_online;
use crate::{Core, CoreError, Event, Result};

pub const FOLDER_DATA_DIR: &str = ".shibapix";
const ON_KEY: &str = "folder_data";
/// Storages whose files must not undo a backup that was just restored.
const MINE_KEY: &str = "folder_data_mine";
const TICK: Duration = Duration::from_secs(30);
/// Save at least this often while somebody keeps working.
const LONGEST_WAIT: Duration = Duration::from_secs(300);
const RETRY: Duration = Duration::from_secs(600);

#[derive(Debug, Default, Clone)]
pub(crate) struct FolderState {
    root: String,
    /// Files as they were when last read or written.
    seen: HashMap<String, (u64, Option<SystemTime>)>,
    /// What our own file in the folder contains.
    digest: Option<String>,
    /// All files were read since the start.
    read: bool,
    saved_at: Option<i64>,
    others: usize,
    offline: bool,
    error: Option<String>,
}

#[derive(Debug, Default)]
pub(crate) struct Pace {
    /// State of the edits when last looked at, and when last saved.
    seen: Option<(i64, i64, i64)>,
    done: Option<(i64, i64, i64)>,
    since: Option<Instant>,
    failed: Option<Instant>,
}

struct Synced {
    /// Without problems.
    fine: bool,
    /// None was left out for now.
    complete: bool,
}

#[derive(Debug, Serialize)]
pub struct FolderDataStatus {
    pub on: bool,
    pub folders: Vec<FolderDataFolder>,
}

#[derive(Debug, Serialize)]
pub struct FolderDataFolder {
    pub storage_id: String,
    pub name: String,
    pub path: String,
    /// `None` if nothing had to be saved yet.
    pub saved_at: Option<i64>,
    /// Files of other computers.
    pub others: usize,
    /// Could not be reached when last tried.
    pub offline: bool,
    pub error: Option<String>,
}

/// `library-1a2b3c4d.db`: one per computer.
fn is_data_file(name: &str) -> bool {
    name.strip_prefix("library-")
        .and_then(|n| n.strip_suffix(".db"))
        .is_some_and(|id| id.len() == 8 && id.bytes().all(|b| b.is_ascii_hexdigit()))
}

fn list(dir: &Path) -> std::io::Result<Vec<(String, (u64, Option<SystemTime>))>> {
    let entries = match std::fs::read_dir(dir) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries?,
    };
    Ok(entries
        .flatten()
        .filter_map(|entry| {
            let name = entry.file_name().to_string_lossy().into_owned();
            let meta = entry.metadata().ok().filter(|m| m.is_file() && is_data_file(&name))?;
            Some((name, (meta.len(), meta.modified().ok())))
        })
        .collect())
}

fn seconds(time: Option<SystemTime>) -> Option<i64> {
    Some(time?.duration_since(SystemTime::UNIX_EPOCH).ok()?.as_secs() as i64)
}

fn takes_part(storage: &StorageLocation) -> bool {
    // Before the first complete scan the photos are not known, so there is nothing to tell.
    storage.enabled && storage.kind != StorageKind::R2 && storage.last_scanned_at.is_some()
}

impl Core {
    fn folder_data_on(&self) -> bool {
        let settings = self.reader.lock().unwrap().get_settings().unwrap_or_default();
        settings.get(ON_KEY).and_then(|v| v.as_bool()) != Some(false)
    }

    fn temp_copy(&self) -> TempCopy {
        TempCopy(self.data_dir.join(format!("folder-{}.tmp", uuid::Uuid::new_v4().simple())))
    }

    /// What is known about a storage, as a file on this computer.
    fn make_folder_data(&self, storage_id: &str) -> Result<(TempCopy, Option<String>)> {
        let file = self.temp_copy();
        let db = self.data_dir.join("shibapix.db");
        let digest = write_folder_data(&db, storage_id, &file.0, env!("CARGO_PKG_VERSION"))?;
        Ok((file, digest))
    }

    /// Reads what other computers left in the folder and saves what is new here. With `quick`, the
    /// folder is left alone if there is nothing new to save, so that a sleeping disk can sleep on.
    pub fn sync_folder(&self, storage_id: &str, quick: bool) -> Result<()> {
        if !self.folder_data_on() {
            return Ok(());
        }
        let _one_at_a_time = self.folder_lock.lock().unwrap();
        let storage = self.reader.lock().unwrap().get_storage(storage_id)?;
        if !takes_part(&storage) {
            return Ok(());
        }
        let mut state = self.folder_states.lock().unwrap().get(storage_id).cloned().unwrap_or_default();
        if state.root != storage.root_path {
            state = FolderState { root: storage.root_path.clone(), ..Default::default() };
        }
        let result = if quick && state.read && state.error.is_none() {
            self.make_folder_data(storage_id).and_then(|(file, digest)| match digest {
                Some(digest) if state.digest.as_ref() != Some(&digest) => {
                    drop(file); // others may have something to add first
                    self.exchange(&storage, &mut state, true)
                }
                _ => Ok(()),
            })
        } else {
            self.exchange(&storage, &mut state, quick)
        };
        state.error = result.as_ref().err().map(ToString::to_string);
        self.folder_states.lock().unwrap().insert(storage_id.to_string(), state);
        result
    }

    fn exchange(&self, storage: &StorageLocation, state: &mut FolderState, quick: bool) -> Result<()> {
        let root = Path::new(&storage.root_path);
        state.offline = !is_online(root);
        if state.offline {
            return Err(CoreError::Internal(format!("{} is not reachable", storage.root_path)));
        }
        let dir = root.join(FOLDER_DATA_DIR);
        let own = format!("library-{}.db", self.library_id()?);
        let mine: Vec<String> = {
            let settings = self.reader.lock().unwrap().get_settings()?;
            settings.get(MINE_KEY).and_then(|v| serde_json::from_value(v.clone()).ok()).unwrap_or_default()
        };
        let how = if mine.contains(&storage.id) { Merge::Mine } else { Merge::Newest };

        let files = list(&dir)?;
        let mut own_there = files.iter().any(|(name, _)| *name == own);
        let mut changed = 0;
        let mut problem = None;
        for (name, stamp) in &files {
            if quick && state.read && how == Merge::Newest && state.seen.get(name) == Some(stamp) {
                continue;
            }
            // Never opened where it is: databases and network drives do not get along.
            let copy = self.temp_copy();
            if let Err(e) = std::fs::copy(dir.join(name), &copy.0) {
                if *name == own {
                    return Err(e.into()); // must be read before it is replaced
                }
                problem = Some(CoreError::from(e));
                continue;
            }
            let merged = self.store.lock().unwrap().merge_folder_data(&storage.id, &copy.0, how);
            match merged {
                Ok(report) => {
                    changed += report.changed;
                    if *name == own {
                        if !state.read && self.missed_something(root, &report.unknown) {
                            // It knows photos that this scan could not see. Keep it as if it were from
                            // another computer, until they turn up.
                            let id = &uuid::Uuid::new_v4().simple().to_string()[..8];
                            std::fs::rename(dir.join(name), dir.join(format!("library-{id}.db")))?;
                            own_there = false;
                            continue;
                        }
                        state.digest = folder_data_digest(&copy.0).ok();
                        state.saved_at = seconds(stamp.1);
                    }
                }
                Err(e) => {
                    tracing::warn!("Could not use {name} in {}: {e}", storage.root_path);
                    let newer = e.is_newer_version();
                    if newer && *name == own {
                        return Err(e.into());
                    }
                    if newer {
                        problem = Some(e.into());
                    }
                }
            }
            state.seen.insert(name.clone(), *stamp);
        }
        state.read = problem.is_none();
        state.others = files.iter().filter(|(name, _)| *name != own).count();
        if how == Merge::Mine {
            let left: Vec<&String> = mine.iter().filter(|id| **id != storage.id).collect();
            self.store.lock().unwrap().set_setting(MINE_KEY, &json!(left))?;
        }
        if changed > 0 {
            self.emit(Event::LibraryChanged);
        }

        let (file, digest) = self.make_folder_data(&storage.id)?;
        // An existing file is kept up to date even if everything in it was taken back.
        let worth_it = digest.is_some() || own_there;
        let digest = match digest {
            Some(digest) => digest,
            None => folder_data_digest(&file.0)?,
        };
        if worth_it && (!own_there || state.digest.as_ref() != Some(&digest)) {
            std::fs::create_dir_all(&dir)?;
            let target = dir.join(&own);
            copy_whole(&file.0, &target)?;
            let meta = std::fs::metadata(&target)?;
            state.seen.insert(own, (meta.len(), meta.modified().ok()));
            state.digest = Some(digest);
            state.saved_at = Some(chrono::Utc::now().timestamp());
        }
        problem.map_or(Ok(()), Err)
    }

    /// Whether any of these photos exist after all, or could not be looked for.
    fn missed_something(&self, root: &Path, unknown: &[String]) -> bool {
        let path = |rel: &str| rel.split('/').fold(root.to_path_buf(), |p: PathBuf, part| p.join(part));
        let safe = |rel: &&String| !rel.split('/').any(|part| part.is_empty() || part.contains(['\\', ':']) || part == "..");
        unknown.iter().filter(safe).take(500).any(|rel| !matches!(path(rel).try_exists(), Ok(false)))
    }

    /// After a backup was restored: what the folders say is older from now on, whatever the date.
    pub(crate) fn prefer_mine_in_folders(&self, store: &shibapix_store::Store) -> Result<()> {
        let ids: Vec<String> = store.list_storages()?.into_iter().map(|s| s.id).collect();
        store.set_setting(MINE_KEY, &json!(ids))?;
        self.folder_states.lock().unwrap().clear();
        Ok(())
    }

    pub fn folder_data_status(&self) -> Result<FolderDataStatus> {
        let on = self.folder_data_on();
        let storages = self.reader.lock().unwrap().list_storages()?;
        let states = self.folder_states.lock().unwrap();
        let folders = storages
            .iter()
            .filter(|s| s.enabled && s.kind != StorageKind::R2)
            .map(|s| {
                let state = states.get(&s.id);
                FolderDataFolder {
                    storage_id: s.id.clone(),
                    name: s.name.clone(),
                    path: Path::new(&s.root_path).join(FOLDER_DATA_DIR).to_string_lossy().into_owned(),
                    saved_at: state.and_then(|f| f.saved_at),
                    others: state.map_or(0, |f| f.others),
                    offline: state.is_some_and(|f| f.offline),
                    error: state.and_then(|f| f.error.clone()),
                }
            })
            .collect();
        Ok(FolderDataStatus { on, folders })
    }

    /// Every folder, right now. Problems are told in the status.
    pub fn sync_all_folders(&self) -> Result<bool> {
        Ok(self.sync_folders(false)?.fine)
    }

    fn sync_folders(&self, quick: bool) -> Result<Synced> {
        let storages = self.reader.lock().unwrap().list_storages()?;
        let (mut fine, mut complete) = (true, true);
        for storage in storages.iter().filter(|s| takes_part(s)) {
            // While photos keep coming in, saving can wait, unless somebody asked for it.
            if quick && self.scanning.lock().unwrap().contains_key(&storage.id) {
                complete = false;
                continue;
            }
            if let Err(e) = self.sync_folder(&storage.id, quick) {
                tracing::warn!("Could not save to {}: {e}", storage.root_path);
                fine = false;
            }
        }
        Ok(Synced { fine, complete })
    }

    /// Saves once nobody has changed anything for a moment.
    fn folder_data_tick(&self) -> Result<()> {
        if !self.folder_data_on() {
            return Ok(());
        }
        let mark = self.reader.lock().unwrap().edits_mark()?;
        {
            let mut pace = self.folder_pace.lock().unwrap();
            let retry = pace.failed.is_some_and(|at| at.elapsed() > RETRY);
            if pace.done.is_some() && !retry {
                if pace.done == Some(mark) {
                    return Ok(());
                }
                let since = *pace.since.get_or_insert_with(Instant::now);
                if pace.seen != Some(mark) && since.elapsed() < LONGEST_WAIT {
                    pace.seen = Some(mark);
                    return Ok(());
                }
            }
        }
        let Synced { fine, complete } = self.sync_folders(true)?;
        let mark = self.reader.lock().unwrap().edits_mark()?;
        let failed = (!fine).then(Instant::now);
        *self.folder_pace.lock().unwrap() = Pace {
            seen: Some(mark),
            // What had to wait is made up for the next time.
            done: complete.then_some(mark),
            since: None,
            failed,
        };
        Ok(())
    }

    pub(crate) fn start_folder_data(self: &Arc<Self>) {
        let core = Arc::downgrade(self);
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(TICK).await;
                let Some(core) = core.upgrade() else { break };
                let _ = tokio::task::spawn_blocking(move || {
                    if let Err(e) = core.folder_data_tick() {
                        tracing::warn!("Could not save next to the photos: {e}");
                    }
                })
                .await;
            }
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use shibapix_store::NewStorage;

    #[tokio::test(flavor = "multi_thread")]
    async fn what_waits_for_a_scan_is_saved_later() {
        let (data, share) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        std::fs::write(share.path().join("a.jpg"), "x").unwrap();
        let core = Core::open(data.path().into()).unwrap();
        let root_path = share.path().to_string_lossy().into_owned();
        let input = NewStorage { name: "nas".into(), kind: StorageKind::Nas, root_path, config: json!({}) };
        let sid = core.store.lock().unwrap().add_storage(input).unwrap().id;
        core.scan_storage(&sid).await.unwrap();
        let id = core.reader.lock().unwrap().list_media(&Default::default()).unwrap()[0].id.clone();
        let rate = |stars| core.store.lock().unwrap().set_rating(&[id.clone()], stars).unwrap();
        let saved = || core.folder_states.lock().unwrap()[&sid].digest.clone();

        rate(3);
        core.scanning.lock().unwrap().insert(sid.clone(), crate::indexer::Indexing::Scan);
        core.folder_data_tick().unwrap();
        assert_eq!(saved(), None, "busy with a scan");
        core.scanning.lock().unwrap().remove(&sid);
        core.folder_data_tick().unwrap();
        let first = saved();
        assert!(first.is_some(), "made up for without another change");

        rate(4);
        core.scanning.lock().unwrap().insert(sid.clone(), crate::indexer::Indexing::Scan);
        core.sync_all_folders().unwrap();
        assert_ne!(saved(), first, "at once if somebody asks for it");
    }
}

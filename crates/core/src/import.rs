//! Bringing photos and videos from anywhere on the computer into a folder of the library. They are copied;
//! the originals stay where they are. What is in the library already is not copied again.

use std::collections::{BTreeSet, HashSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use serde::{Deserialize, Serialize};
use serde_json::json;
use shibapix_media::scanner::{discover_files, look_at_file};
use shibapix_storage::files::{Placed, copy_into};
use shibapix_store::{FoundFile, Job, StorageKind, StorageLocation};

use crate::export::MAX_PROBLEMS;
use crate::lan_upload::month_folder;
use crate::queue::{Finished, JobControl, Outcome};
use crate::{Core, CoreError, Event, Result};

const DIR_KEY: &str = "import_dir";
const BY_MONTH_KEY: &str = "import_by_month";
/// As many ids as an answer names.
const MAX_IDS: usize = 200;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Import {
    /// Files, and folders with everything in them.
    pub paths: Vec<String>,
    pub dir: String,
    #[serde(default)]
    pub by_month: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub album_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct ImportDefaults {
    pub dir: Option<String>,
    pub by_month: bool,
}

/// What an import would bring.
#[derive(Debug, Default, Serialize)]
pub struct ImportLook {
    pub photos: usize,
    pub videos: usize,
    pub audios: usize,
    pub bytes: i64,
    /// Of these, how many already are in a folder of the library.
    pub in_library: usize,
}

impl ImportLook {
    pub(crate) fn is_empty(&self) -> bool {
        self.photos + self.videos + self.audios == 0
    }
}

struct Found {
    path: PathBuf,
    file: FoundFile,
}

fn comparable(part: std::path::Component) -> String {
    let text = part.as_os_str().to_string_lossy().replace('\\', "/");
    if cfg!(windows) { text.to_lowercase() } else { text }
}

/// Path inside a storage, with `/`, if it is there.
fn inside(storage: &StorageLocation, path: &Path) -> Option<String> {
    let root: Vec<_> = Path::new(&storage.root_path).components().map(comparable).collect();
    let all: Vec<_> = path.components().collect();
    if all.len() <= root.len() || !all.iter().zip(&root).all(|(a, b)| comparable(*a) == *b) {
        return None;
    }
    let rel: Vec<_> = all[root.len()..].iter().map(|c| c.as_os_str().to_string_lossy()).collect();
    Some(rel.join("/"))
}

/// Everything the library could show, without doubles.
fn find(paths: &[String], problems: &mut Vec<String>) -> Vec<Found> {
    let (mut found, mut seen) = (Vec::new(), HashSet::new());
    let mut add = |file: FoundFile| {
        let path = PathBuf::from(&file.abs_path);
        if seen.insert(path.clone()) {
            found.push(Found { path, file });
        }
    };
    for text in paths {
        let path = Path::new(text);
        if path.is_dir() {
            match discover_files(path, &mut add) {
                Ok(report) => problems.extend(report.unreadable.into_iter().map(|p| format!("{p}: cannot be read"))),
                Err(e) => problems.push(format!("{text}: {e}")),
            }
        } else {
            match look_at_file(path.parent().unwrap_or(path), path) {
                Some(file) => add(file),
                None if path.is_file() => problems.push(format!("{text}: not a supported media file")),
                None => problems.push(format!("{text}: not found")),
            }
        }
    }
    found
}

impl Core {
    fn folders(&self) -> Result<Vec<StorageLocation>> {
        let storages = self.reader.lock().unwrap().list_storages()?;
        Ok(storages.into_iter().filter(|s| s.enabled && s.kind != StorageKind::R2).collect())
    }

    /// What was chosen last, or else the folder that phones add to, or else the first of the library.
    pub fn import_defaults(&self) -> Result<ImportDefaults> {
        let settings = self.reader.lock().unwrap().get_settings()?;
        let text = |key: &str| settings.get(key).and_then(|v| v.as_str()).filter(|d| Path::new(d).is_dir()).map(String::from);
        let phone = self.lan_upload_status();
        let dir = text(DIR_KEY)
            .or(phone.dir.filter(|d| Path::new(d).is_dir()))
            .or(self.folders()?.into_iter().map(|s| s.root_path).find(|d| Path::new(d).is_dir()));
        let by_month = settings.get(BY_MONTH_KEY).and_then(|v| v.as_bool()).unwrap_or(phone.by_month);
        Ok(ImportDefaults { dir, by_month })
    }

    /// The folder the user has chosen for imports.
    pub(crate) fn import_dir(&self) -> Option<String> {
        let settings = self.reader.lock().unwrap().get_settings().ok()?;
        settings.get(DIR_KEY)?.as_str().map(String::from)
    }

    pub(crate) fn set_import_dir(&self, dir: &str) -> Result<()> {
        if !Path::new(dir).is_dir() || !Path::new(dir).is_absolute() {
            return Err(CoreError::BadRequest(format!("Folder not found: {dir}")));
        }
        Ok(self.store.lock().unwrap().set_setting(DIR_KEY, &json!(dir))?)
    }

    pub fn look_at_import(&self, paths: &[String]) -> Result<ImportLook> {
        let folders = self.folders()?;
        let mut look = ImportLook::default();
        for found in find(paths, &mut Vec::new()) {
            match found.file.media_type {
                "video" => look.videos += 1,
                "audio" => look.audios += 1,
                _ => look.photos += 1,
            }
            look.bytes += found.file.size_bytes;
            look.in_library += usize::from(folders.iter().any(|s| inside(s, &found.path).is_some()));
        }
        Ok(look)
    }

    /// Remembers the folder for the next time.
    pub fn start_import(&self, import: Import) -> Result<Job> {
        self.set_import_dir(&import.dir)?;
        if import.paths.is_empty() {
            return Err(CoreError::BadRequest("nothing to import".into()));
        }
        self.include_folder(&import.dir)?;
        let job = {
            let store = self.store.lock().unwrap();
            store.set_setting(BY_MONTH_KEY, &json!(import.by_month))?;
            store.create_job("import", None, None, None, &serde_json::to_value(&import)?, 0)?
        };
        self.wake_queue();
        self.emit(Event::JobUpdated { job_id: job.id.clone() });
        Ok(job)
    }

    /// Copies what is not in the library yet. Also after a stop, what has arrived is told.
    fn copy_all(&self, import: &Import, job: &Job, control: &JobControl) -> Result<Copied> {
        let mut out = Copied::default();
        let folders = self.folders()?;
        let target = Path::new(&import.dir);
        let files = find(&import.paths, &mut out.problems);
        let whole = files.iter().map(|f| f.file.size_bytes.max(1)).sum::<i64>().max(1) as f32;
        let part = format!(".shibapix-{}.part", job.id);
        // A live photo and its clip stay together, whatever date the clip has.
        let stem = |p: &Path| p.with_extension("").to_string_lossy().to_lowercase();
        let pictures: std::collections::HashMap<String, &Found> =
            files.iter().filter(|f| f.file.media_type == "image").map(|f| (stem(&f.path), f)).collect();
        let place_of = |path: &Path| folders.iter().find_map(|s| Some((s.id.clone(), inside(s, path)?)));
        let mut before = 0u64;
        for found in &files {
            let (start, within) = (before, AtomicU64::new(0));
            let go = |n: u64| {
                let done = start + within.fetch_add(n, Ordering::Relaxed) + n;
                control.report(self, &job.id, done as f32 / whole)
            };
            if !go(0) {
                out.stopped = true;
                break;
            }
            before += found.file.size_bytes.max(1) as u64;
            if let Some(place) = place_of(&found.path) {
                out.known += 1;
                out.places.push(place);
                continue;
            }
            let dir = if import.by_month {
                let dated = pictures.get(&stem(&found.path)).copied().unwrap_or(found);
                let modified = dated.path.metadata().and_then(|m| m.modified()).ok();
                target.join(month_folder(&dated.path, &dated.file.file_name, modified))
            } else {
                target.into()
            };
            match copy_into(&found.path, &dir, &part, &found.file.file_name, &go) {
                Ok(Some(placed)) => {
                    match &placed {
                        Placed::New(_) => (out.added, out.bytes) = (out.added + 1, out.bytes + found.file.size_bytes),
                        Placed::Same(_) => out.known += 1,
                    }
                    out.places.extend(place_of(placed.path()));
                }
                Ok(None) => {
                    out.stopped = true;
                    break;
                }
                Err(e) => out.problems.push(format!("{}: {e}", found.file.file_name)),
            }
        }
        Ok(out)
    }

    async fn scan_after_import(self: &Arc<Self>, storages: BTreeSet<String>) {
        for id in storages {
            // A scan that is under way may have passed the folder already; look again after it.
            while self.scanning.lock().unwrap().contains_key(&id) {
                tokio::time::sleep(Duration::from_millis(500)).await;
            }
            if let Err(e) = self.scan_storage(&id).await {
                tracing::warn!("scan after import failed: {e}");
            }
        }
    }
}

#[derive(Default)]
struct Copied {
    added: usize,
    known: usize,
    bytes: i64,
    problems: Vec<String>,
    /// Storage and path inside it, of everything that was asked for.
    places: Vec<(String, String)>,
    stopped: bool,
}

pub(crate) async fn run(core: &Arc<Core>, job: &Job, control: &Arc<JobControl>) -> Outcome {
    let mut params = job.params.clone();
    if let Some(p) = params.as_object_mut() {
        p.remove("result"); // of an earlier attempt
    }
    let import: Import = serde_json::from_value(params).map_err(|e| e.to_string())?;
    let copied = {
        let (core, control, job, import) = (Arc::clone(core), Arc::clone(control), job.clone(), import.clone());
        tokio::task::spawn_blocking(move || core.copy_all(&import, &job, &control))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?
    };
    let look_up = || -> Result<Vec<Option<String>>> {
        let store = core.reader.lock().unwrap();
        copied.places.iter().map(|(storage, rel)| Ok(store.media_at(storage, rel)?)).collect()
    };
    // Files of the library that it has seen need no scan.
    let unseen = look_up().map_err(|e| e.to_string())?;
    let storages = copied.places.iter().zip(&unseen).filter(|(_, id)| id.is_none()).map(|((s, _), _)| s.clone()).collect();
    core.scan_after_import(storages).await;
    let ids: Vec<String> = look_up().map_err(|e| e.to_string())?.into_iter().flatten().collect();
    if copied.stopped {
        return Ok(None);
    }
    if ids.is_empty() {
        return Err(copied.problems.into_iter().next().unwrap_or("there are no supported media files".into()));
    }
    let sorted = {
        let store = core.store.lock().unwrap();
        let album = import.album_id.as_ref().map(|album| store.add_to_album(album, &ids)).transpose();
        let tags = if import.tags.is_empty() { Ok(()) } else { store.update_tags(&ids, &import.tags, &[]) };
        album.and(tags)
    };
    let mut problems = copied.problems;
    problems.extend(sorted.err().map(|e| e.to_string()));
    let failed = problems.len();
    problems.truncate(MAX_PROBLEMS);
    Ok(Some(Finished {
        bytes: copied.bytes,
        path: Some(import.dir),
        problem: (failed > 0).then(|| problems.join("\n")),
        result: Some(json!({
            "added": copied.added,
            "already_there": copied.known,
            "failed": failed,
            "problems": problems,
            "media_ids": &ids[..ids.len().min(MAX_IDS)],
        })),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_place_inside_a_folder() {
        let root = if cfg!(windows) { "C:/Photos/Trip" } else { "/photos/trip" };
        let storage: StorageLocation = serde_json::from_value(json!({
            "id": "s", "name": "s", "kind": "local", "mode": "reference", "root_path": root, "config": {},
            "enabled": true, "last_scanned_at": null, "created_at": 0,
        }))
        .unwrap();
        assert_eq!(inside(&storage, &Path::new(root).join("a").join("b.jpg")).as_deref(), Some("a/b.jpg"));
        assert_eq!(inside(&storage, Path::new(root)), None);
        assert_eq!(inside(&storage, Path::new(&format!("{root}2/b.jpg"))), None);
        if cfg!(windows) {
            assert_eq!(inside(&storage, Path::new("c:\\photos\\TRIP\\B.jpg")).as_deref(), Some("B.jpg"));
        }
    }
}

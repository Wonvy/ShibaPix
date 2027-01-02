//! Offline speech-to-text for audio files in ShibaPix, powered by sherpa-onnx
//! (SenseVoice, Whisper, Parakeet, etc.) and Silero VAD.
//!
//! Layout under `root` (`<data_dir>/speech`):
//! ```text
//! speech/
//!   catalog.json         cached remote catalog
//!   state.json           active selected model id
//!   silero_vad.onnx      bundled Silero VAD extracted on demand
//!   models/<model-id>/   model.json + ONNX & tokens files
//! ```

pub mod audio;
pub mod catalog;
pub mod cues;
pub mod engine;

use std::collections::HashMap;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub use audio::{AudioReader, extract_waveform_peaks};
pub use catalog::{Catalog, Model, RemoteFile, TASK_ASR};
pub use cues::{Cue, join_text};
pub use engine::{Engine, Outcome, Step, default_threads};

const CATALOG_MAX_AGE: Duration = Duration::from_secs(24 * 3600);
const CATALOG_FILE: &str = "catalog.json";
const STATE_FILE: &str = "state.json";
const MODEL_FILE: &str = "model.json";
const STALL: Duration = Duration::from_secs(60);
const PROBE_BYTES: u64 = 1024 * 1024;
const PROBE_TIME: Duration = Duration::from_secs(8);
const MAX_CATALOG: usize = 1024 * 1024;

const VAD_MODEL: &[u8] = include_bytes!("../assets/silero_vad.onnx");
const VAD_FILE: &str = "silero_vad.onnx";

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("no such speech model: {0}")]
    UnknownModel(String),
    #[error("speech model {0} is not downloaded")]
    NotInstalled(String),
    #[error("this version of ShibaPix cannot load {0} models")]
    Unsupported(String),
    #[error("download failed: {0}")]
    Download(String),
    #[error("downloaded file {0} is corrupt")]
    Checksum(String),
    #[error("{0} was not found in that folder")]
    MissingFile(String),
    #[error("cannot load the speech model: {0}")]
    Load(String),
    #[error("cannot read the audio: {0}")]
    Audio(String),
    #[error("io: {0}")]
    Io(#[from] io::Error),
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Error::UnknownModel(_) => "speech_unknown_model",
            Error::NotInstalled(_) => "speech_not_installed",
            Error::Unsupported(_) => "speech_unsupported",
            Error::Download(_) => "speech_download_failed",
            Error::Checksum(_) => "speech_download_failed",
            Error::MissingFile(_) => "speech_import_missing",
            Error::Load(_) => "speech_load_failed",
            Error::Audio(_) => "speech_audio_failed",
            Error::Io(_) => "io",
        }
    }
}

pub type Result<T, E = Error> = std::result::Result<T, E>;

#[derive(Debug, Clone, Serialize)]
pub struct Progress {
    pub id: String,
    pub received: u64,
    pub total: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModelInfo {
    #[serde(flatten)]
    pub model: Model,
    pub size: u64,
    pub installed: bool,
    pub supported: bool,
    pub retired: bool,
    pub received: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Overview {
    pub models: Vec<ModelInfo>,
    pub selected: Option<String>,
    pub dir: String,
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct State {
    #[serde(default)]
    selected: Option<String>,
}

pub struct Speech {
    root: PathBuf,
    builtin: &'static str,
    catalog_urls: Vec<String>,
    http: reqwest::Client,
    catalog: Mutex<Option<Arc<Catalog>>>,
    refreshed: AtomicBool,
    downloads: Mutex<HashMap<String, Progress>>,
    sources: Mutex<Vec<String>>,
}

impl Speech {
    pub fn new(root: impl Into<PathBuf>) -> Result<Speech> {
        Self::with_catalog_urls(
            root,
            catalog::CATALOG_URLS
                .iter()
                .map(|s| s.to_string())
                .collect(),
        )
    }

    pub fn with_catalog_urls(root: impl Into<PathBuf>, urls: Vec<String>) -> Result<Speech> {
        let root = root.into();
        std::fs::create_dir_all(root.join("models"))?;
        let http = reqwest::Client::builder()
            .user_agent(concat!("ShibaPix/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(15))
            .build()
            .map_err(|e| Error::Download(e.to_string()))?;
        Ok(Speech {
            root,
            builtin: catalog::BUILTIN,
            catalog_urls: urls,
            http,
            catalog: Mutex::new(None),
            refreshed: AtomicBool::new(false),
            downloads: Mutex::new(HashMap::new()),
            sources: Mutex::new(Vec::new()),
        })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    fn models_dir(&self) -> PathBuf {
        self.root.join("models")
    }

    fn model_dir(&self, id: &str) -> PathBuf {
        self.models_dir().join(id)
    }

    fn downloads(&self) -> MutexGuard<'_, HashMap<String, Progress>> {
        self.downloads.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn keep_catalog(&self, catalog: Catalog) -> Arc<Catalog> {
        let catalog = Arc::new(catalog);
        *self.catalog.lock().unwrap_or_else(|e| e.into_inner()) = Some(catalog.clone());
        catalog
    }

    pub fn catalog(&self) -> Arc<Catalog> {
        if let Some(catalog) = self
            .catalog
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone()
        {
            return catalog;
        }
        let builtin =
            Catalog::parse(self.builtin.as_bytes()).expect("built-in speech catalog is valid");
        let cached = std::fs::read(self.root.join(CATALOG_FILE))
            .ok()
            .and_then(|b| Catalog::parse(&b).ok())
            .filter(|c| c.updated >= builtin.updated);
        self.keep_catalog(cached.unwrap_or(builtin))
    }

    pub fn catalog_due(&self) -> bool {
        if self.catalog_urls.is_empty() || self.refreshed.load(Ordering::Relaxed) {
            return false;
        }
        std::fs::metadata(self.root.join(CATALOG_FILE))
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| SystemTime::now().duration_since(t).ok())
            .is_none_or(|age| age >= CATALOG_MAX_AGE)
    }

    pub async fn refresh_catalog(&self) -> bool {
        self.refreshed.store(true, Ordering::Relaxed);
        let current = self.catalog();
        for url in &self.catalog_urls {
            match self.fetch_catalog(url).await {
                Ok((bytes, catalog)) => {
                    if let Err(e) = write_atomic(&self.root.join(CATALOG_FILE), &bytes) {
                        tracing::warn!("cannot cache speech model catalog: {e}");
                    }
                    if catalog.updated < current.updated || catalog == *current {
                        return false;
                    }
                    self.keep_catalog(catalog);
                    return true;
                }
                Err(e) => tracing::info!(%url, "speech model catalog not updated: {e}"),
            }
        }
        false
    }

    async fn fetch_catalog(&self, url: &str) -> std::result::Result<(Vec<u8>, Catalog), String> {
        let response = self
            .http
            .get(url)
            .timeout(Duration::from_secs(10))
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(|e| e.to_string())?;
        let bytes = response.bytes().await.map_err(|e| e.to_string())?.to_vec();
        if bytes.len() > MAX_CATALOG {
            return Err("too large".into());
        }
        let catalog = Catalog::parse(&bytes)?;
        Ok((bytes, catalog))
    }

    pub fn installed(&self) -> Vec<Model> {
        let Ok(entries) = std::fs::read_dir(self.models_dir()) else {
            return Vec::new();
        };
        let mut list: Vec<Model> = entries
            .flatten()
            .filter_map(|e| {
                let name = e.file_name().to_string_lossy().into_owned();
                if !catalog::safe_id(&name) {
                    return None;
                }
                let bytes = std::fs::read(e.path().join(MODEL_FILE)).ok()?;
                let mut model: Model = serde_json::from_slice(&bytes).ok()?;
                model.id = name;
                Some(model)
            })
            .collect();
        list.sort_by(|a, b| a.id.cmp(&b.id));
        list
    }

    pub fn installed_model(&self, id: &str) -> Option<Model> {
        if !catalog::safe_id(id) {
            return None;
        }
        let bytes = std::fs::read(self.model_dir(id).join(MODEL_FILE)).ok()?;
        let mut model: Model = serde_json::from_slice(&bytes).ok()?;
        model.id = id.to_string();
        Some(model)
    }

    fn read_state(&self) -> State {
        std::fs::read(self.root.join(STATE_FILE))
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    pub fn selected(&self) -> Option<String> {
        let installed: Vec<Model> = self
            .installed()
            .into_iter()
            .filter(|m| m.task == TASK_ASR)
            .collect();
        self.read_state()
            .selected
            .filter(|id| installed.iter().any(|m| &m.id == id))
            .or_else(|| installed.first().map(|m| m.id.clone()))
    }

    pub fn select(&self, id: &str) -> Result<()> {
        if self.installed_model(id).is_none_or(|m| m.task != TASK_ASR) {
            return Err(Error::NotInstalled(id.to_string()));
        }
        let state = State {
            selected: Some(id.to_string()),
        };
        let json = serde_json::to_vec_pretty(&state).map_err(io::Error::other)?;
        write_atomic(&self.root.join(STATE_FILE), &json)?;
        Ok(())
    }

    pub fn overview(&self) -> Overview {
        let catalog = self.catalog();
        let installed = self.installed();
        let downloads = self.downloads().clone();
        let info = |model: &Model, retired: bool| ModelInfo {
            size: model.size(),
            installed: installed.iter().any(|m| m.id == model.id),
            supported: model.supported(),
            retired,
            received: downloads.get(&model.id).map(|p| p.received),
            model: model.clone(),
        };
        let mut models: Vec<ModelInfo> = catalog.models.iter().map(|m| info(m, false)).collect();
        for m in &installed {
            if catalog.get(&m.id).is_none() {
                models.push(info(m, true));
            }
        }
        Overview {
            models,
            selected: self.selected(),
            dir: std::fs::canonicalize(self.models_dir())
                .unwrap_or_else(|_| self.models_dir())
                .to_string_lossy()
                .into_owned(),
        }
    }

    pub fn begin_download(&self, id: &str) -> Result<bool> {
        let catalog = self.catalog();
        let model = catalog
            .get(id)
            .ok_or_else(|| Error::UnknownModel(id.to_string()))?;
        if !model.supported() {
            return Err(Error::Unsupported(model.kind.clone()));
        }
        let mut downloads = self.downloads();
        if downloads.contains_key(id) {
            return Ok(false);
        }
        downloads.insert(
            id.to_string(),
            Progress {
                id: id.to_string(),
                received: 0,
                total: model.size(),
            },
        );
        Ok(true)
    }

    pub async fn download(
        &self,
        id: &str,
        mut on_progress: impl FnMut(&Progress),
    ) -> Result<Model> {
        let result = self.download_inner(id, &mut on_progress).await;
        self.downloads().remove(id);
        result
    }

    async fn download_inner(
        &self,
        id: &str,
        on_progress: &mut impl FnMut(&Progress),
    ) -> Result<Model> {
        let catalog = self.catalog();
        let model = catalog
            .get(id)
            .ok_or_else(|| Error::UnknownModel(id.to_string()))?
            .clone();
        let mut progress = Progress {
            id: id.to_string(),
            received: 0,
            total: model.size(),
        };
        self.report(&progress, on_progress);
        let step = (progress.total / 200).max(256 * 1024);

        if let Some(largest) = model.files.iter().max_by_key(|f| f.size) {
            let urls: Vec<String> = largest.sources().iter().map(|s| s.0.to_string()).collect();
            self.rank_sources(&urls).await;
        }

        let partial = self.models_dir().join(format!(".{id}.partial"));
        std::fs::create_dir_all(&partial)?;
        for file in &model.files {
            self.fetch_file(
                file,
                &partial.join(&file.name),
                &mut progress,
                step,
                on_progress,
            )
            .await?;
        }
        self.finish_install(&model, &partial)?;
        Ok(model)
    }

    fn finish_install(&self, model: &Model, partial: &Path) -> Result<()> {
        let json = serde_json::to_vec_pretty(model).map_err(io::Error::other)?;
        std::fs::write(partial.join(MODEL_FILE), json)?;
        let target = self.model_dir(&model.id);
        if target.exists() {
            std::fs::remove_dir_all(&target)?;
        }
        std::fs::rename(partial, &target)?;
        let chosen = self.read_state().selected;
        if model.task == TASK_ASR && chosen.is_none_or(|id| self.installed_model(&id).is_none()) {
            self.select(&model.id)?;
        }
        Ok(())
    }

    fn report(&self, progress: &Progress, on_progress: &mut impl FnMut(&Progress)) {
        if let Some(slot) = self.downloads().get_mut(&progress.id) {
            *slot = progress.clone();
        }
        on_progress(progress);
    }

    async fn fetch_file(
        &self,
        file: &RemoteFile,
        to: &Path,
        progress: &mut Progress,
        step: u64,
        on_progress: &mut impl FnMut(&Progress),
    ) -> Result<()> {
        let before = progress.received;
        let sources = file.sources();
        if std::fs::metadata(to).is_ok_and(|m| sources.iter().any(|s| s.1 == m.len()))
            && file.accepts(&sha256_in_background(to).await?)
        {
            let _ = std::fs::remove_file(variant_path(to));
            progress.received = before + file.size;
            self.report(progress, on_progress);
            return Ok(());
        }
        let mut last = Error::Download("no download address".into());
        let urls: Vec<String> = sources.iter().map(|s| s.0.to_string()).collect();
        for url in &self.ordered(&urls) {
            let Some(&(_, size, sha256)) = sources.iter().find(|s| s.0 == url) else {
                continue;
            };
            match self
                .fetch_from(url, file, size, sha256, to, before, progress, step, on_progress)
                .await
            {
                Ok(()) => {
                    if sha256_in_background(to).await?.eq_ignore_ascii_case(sha256) {
                        let _ = std::fs::remove_file(variant_path(to));
                        progress.received = before + file.size;
                        self.report(progress, on_progress);
                        return Ok(());
                    }
                    let _ = std::fs::remove_file(to);
                    let _ = std::fs::remove_file(variant_path(to));
                    tracing::warn!(%url, file = %file.name, "downloaded file does not match checksum");
                    last = Error::Checksum(file.name.clone());
                }
                Err(e) => {
                    tracing::info!(%url, file = %file.name, "download failed: {e}");
                    last = e;
                }
            }
            progress.received =
                before + std::fs::metadata(to).map_or(0, |m| m.len()).min(file.size);
        }
        Err(last)
    }

    #[allow(clippy::too_many_arguments)]
    async fn fetch_from(
        &self,
        url: &str,
        file: &RemoteFile,
        size: u64,
        sha256: &str,
        to: &Path,
        before: u64,
        progress: &mut Progress,
        step: u64,
        on_progress: &mut impl FnMut(&Progress),
    ) -> Result<()> {
        let failed = |e: reqwest::Error| Error::Download(e.to_string());
        let mut have = std::fs::metadata(to).map_or(0, |m| m.len());
        let other_variant = std::fs::read_to_string(variant_path(to))
            .is_ok_and(|v| !v.trim().eq_ignore_ascii_case(sha256));
        if have >= size || (have > 0 && other_variant) {
            let _ = std::fs::remove_file(to);
            have = 0;
        }
        let mut request = self.http.get(url);
        if have > 0 {
            request = request.header(reqwest::header::RANGE, format!("bytes={have}-"));
        }
        let mut response = request
            .send()
            .await
            .and_then(|r| r.error_for_status())
            .map_err(failed)?;
        let resumed = match content_range_start(&response) {
            Some(start) if have > 0 && start == have => true,
            Some(start) if start != 0 => {
                return Err(Error::Download(format!(
                    "asked for bytes from {have} but got bytes from {start}"
                )));
            }
            Some(_) => false,
            None => have > 0 && response.status() == reqwest::StatusCode::PARTIAL_CONTENT,
        };
        if !resumed {
            have = 0;
            std::fs::write(variant_path(to), sha256)?;
        }
        let mut out = std::fs::OpenOptions::new()
            .create(true)
            .write(true)
            .append(resumed)
            .truncate(!resumed)
            .open(to)?;
        progress.received = before + have;
        let mut reported = progress.received;
        loop {
            let chunk = tokio::time::timeout(STALL, response.chunk())
                .await
                .map_err(|_| Error::Download("download stalled".into()))?
                .map_err(failed)?;
            let Some(chunk) = chunk else { break };
            have += chunk.len() as u64;
            if have > size {
                return Err(Error::Checksum(file.name.clone()));
            }
            out.write_all(&chunk)?;
            progress.received = before + have;
            if progress.received - reported >= step {
                reported = progress.received;
                self.report(progress, on_progress);
            }
        }
        out.flush()?;
        if have != size {
            return Err(Error::Download("the connection closed early".into()));
        }
        Ok(())
    }

    async fn rank_sources(&self, urls: &[String]) {
        let mut origins: Vec<String> = Vec::new();
        for url in urls {
            let host = origin(url);
            if !origins.contains(&host) {
                origins.push(host);
            }
        }
        if origins.len() < 2 {
            return;
        }
        let mut tasks = tokio::task::JoinSet::new();
        for host in &origins {
            let Some(url) = urls.iter().find(|u| origin(u) == *host) else {
                continue;
            };
            let (http, url, host) = (self.http.clone(), url.clone(), host.clone());
            tasks.spawn(async move { (host, probe(&http, &url).await) });
        }
        let mut speeds: Vec<(String, f64)> = Vec::new();
        while let Some(done) = tasks.join_next().await {
            if let Ok((host, speed)) = done {
                speeds.push((host, speed));
            }
        }
        let at = |h: &str| origins.iter().position(|o| o == h);
        speeds.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| at(&a.0).cmp(&at(&b.0))));
        *self.sources.lock().unwrap_or_else(|e| e.into_inner()) =
            speeds.into_iter().map(|(h, _)| h).collect();
    }

    fn ordered(&self, urls: &[String]) -> Vec<String> {
        let ranking = self
            .sources
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        let mut out = urls.to_vec();
        out.sort_by_key(|u| {
            let host = origin(u);
            ranking
                .iter()
                .position(|h| *h == host)
                .unwrap_or(ranking.len())
        });
        out
    }

    pub async fn import(&self, id: &str, folder: &Path) -> Result<Model> {
        let catalog = self.catalog();
        let model = catalog
            .get(id)
            .ok_or_else(|| Error::UnknownModel(id.to_string()))?
            .clone();
        if !model.supported() {
            return Err(Error::Unsupported(model.kind.clone()));
        }
        let folder = folder.to_path_buf();
        let partial = self.models_dir().join(format!(".{id}.import"));
        let copied = {
            let (model, partial) = (model.clone(), partial.clone());
            tokio::task::spawn_blocking(move || -> Result<()> {
                let find = |name: &str| -> Option<PathBuf> {
                    let direct = folder.join(name);
                    if direct.is_file() {
                        return Some(direct);
                    }
                    std::fs::read_dir(&folder)
                        .ok()?
                        .flatten()
                        .map(|e| e.path().join(name))
                        .find(|p| p.is_file())
                };
                if partial.exists() {
                    std::fs::remove_dir_all(&partial)?;
                }
                std::fs::create_dir_all(&partial)?;
                for file in &model.files {
                    let from =
                        find(&file.name).ok_or_else(|| Error::MissingFile(file.name.clone()))?;
                    if !file.accepts(&sha256_of(&from)?) {
                        return Err(Error::Checksum(file.name.clone()));
                    }
                    std::fs::copy(&from, partial.join(&file.name))?;
                }
                Ok(())
            })
            .await
            .map_err(|e| Error::Io(io::Error::other(e)))?
        };
        if let Err(e) = copied {
            let _ = std::fs::remove_dir_all(&partial);
            return Err(e);
        }
        self.finish_install(&model, &partial)?;
        Ok(model)
    }

    pub fn remove(&self, id: &str) -> Result<()> {
        if !catalog::safe_id(id) {
            return Err(Error::UnknownModel(id.to_string()));
        }
        for dir in [
            self.model_dir(id),
            self.models_dir().join(format!(".{id}.partial")),
        ] {
            if dir.exists() {
                std::fs::remove_dir_all(&dir)?;
            }
        }
        Ok(())
    }

    pub fn vad_path(&self) -> Result<PathBuf> {
        let path = self.root.join(VAD_FILE);
        if std::fs::metadata(&path).is_ok_and(|m| m.len() == VAD_MODEL.len() as u64) {
            return Ok(path);
        }
        write_atomic(&path, VAD_MODEL)?;
        Ok(path)
    }

    pub fn load(&self, id: &str) -> Result<Engine> {
        let model = self
            .installed_model(id)
            .ok_or_else(|| Error::NotInstalled(id.to_string()))?;
        Engine::load(&self.model_dir(id), &model, &self.vad_path()?, default_threads())
    }
}

fn origin(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or(("", url));
    let host = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    format!(
        "{}://{}",
        scheme.to_ascii_lowercase(),
        host.to_ascii_lowercase()
    )
}

fn content_range_start(response: &reqwest::Response) -> Option<u64> {
    let value = response
        .headers()
        .get(reqwest::header::CONTENT_RANGE)?
        .to_str()
        .ok()?;
    let range = value.trim().strip_prefix("bytes")?.trim_start();
    let (start, _) = range.split_once('-')?;
    start.trim().parse().ok()
}

async fn probe(http: &reqwest::Client, url: &str) -> f64 {
    let started = Instant::now();
    let mut got = 0u64;
    let read = async {
        let mut response = http
            .get(url)
            .header(
                reqwest::header::RANGE,
                format!("bytes=0-{}", PROBE_BYTES - 1),
            )
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?;
        while got < PROBE_BYTES {
            match response.chunk().await.ok()? {
                Some(chunk) => got += chunk.len() as u64,
                None => break,
            }
        }
        Some(())
    };
    let _ = tokio::time::timeout(PROBE_TIME, read).await;
    if got == 0 {
        return 0.0;
    }
    got as f64 / started.elapsed().as_secs_f64().max(0.001)
}

fn variant_path(to: &Path) -> PathBuf {
    let mut name = to.file_name().unwrap_or_default().to_os_string();
    name.push(".variant");
    to.with_file_name(name)
}

async fn sha256_in_background(path: &Path) -> Result<String> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || sha256_of(&path))
        .await
        .map_err(|e| Error::Io(io::Error::other(e.to_string())))?
}

fn sha256_of(path: &Path) -> Result<String> {
    let mut file = std::fs::File::open(path)?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    loop {
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

pub(crate) fn write_atomic(path: &Path, bytes: &[u8]) -> io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, bytes)?;
    if let Err(err) = std::fs::rename(&tmp, path) {
        if path.exists() {
            let _ = std::fs::remove_file(path);
            std::fs::rename(&tmp, path).map_err(|_| err)?;
        } else {
            let _ = std::fs::remove_file(&tmp);
            return Err(err);
        }
    }
    Ok(())
}

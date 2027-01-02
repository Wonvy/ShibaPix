//! Offline audio speech-to-text orchestration in `shibapix-core`.
//!
//! Uses a single dedicated worker thread to keep the active `shibapix_speech::Engine`
//! warm across consecutive audio transcriptions (releasing it automatically after idle
//! timeout, on model change/removal, or before data directory migration).

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use shibapix_media::video;
use shibapix_speech::{AudioReader, Engine, join_text};
use shibapix_store::{MediaTranscript, TranscriptCue};

use crate::{Core, CoreError, Event, Result};

const EMIT_EVERY: Duration = Duration::from_millis(260);
const ENGINE_IDLE_TIMEOUT: Duration = Duration::from_secs(300);

#[derive(Debug, Clone)]
pub(crate) struct ActiveRun {
    pub media_id: String,
    pub model: String,
    pub state: String,
    pub full_text: String,
    pub cues: Vec<TranscriptCue>,
    pub progress: f64,
    pub error: Option<String>,
    pub cancel: Arc<AtomicBool>,
}

#[derive(Default)]
pub(crate) struct SpeechRuntime {
    worker: Option<mpsc::Sender<WorkerCmd>>,
    active: Option<ActiveRun>,
    batch_cancel: Option<Arc<AtomicBool>>,
    batch_running: bool,
}

enum WorkerCmd {
    TranscribeOne {
        media_id: String,
        model_id: String,
        cancel: Arc<AtomicBool>,
    },
    TranscribeBatch {
        media_ids: Vec<String>,
        model_id: String,
        cancel: Arc<AtomicBool>,
    },
    UnloadEngine,
}

impl Core {
    fn ensure_speech_worker(self: &Arc<Self>) -> mpsc::Sender<WorkerCmd> {
        let mut rt = self.speech_runtime.lock().unwrap();
        if let Some(tx) = &rt.worker {
            return tx.clone();
        }
        let (tx, rx) = mpsc::channel::<WorkerCmd>();
        rt.worker = Some(tx.clone());
        let core = Arc::clone(self);
        std::thread::Builder::new()
            .name("shibapix-speech-worker".into())
            .spawn(move || speech_worker_loop(core, rx))
            .expect("spawn speech worker thread");
        tx
    }

    pub fn stop_speech_work(&self, media_id: Option<&str>) {
        let rt = self.speech_runtime.lock().unwrap();
        if let Some(active) = &rt.active {
            if media_id.is_none_or(|id| id == active.media_id) {
                active.cancel.store(true, Ordering::SeqCst);
            }
        }
        if media_id.is_none() {
            if let Some(cancel) = &rt.batch_cancel {
                cancel.store(true, Ordering::SeqCst);
            }
            if let Some(tx) = &rt.worker {
                let _ = tx.send(WorkerCmd::UnloadEngine);
            }
        }
    }

    pub fn is_speech_busy(&self) -> bool {
        let rt = self.speech_runtime.lock().unwrap();
        rt.active.is_some() || rt.batch_running
    }

    pub fn speech_overview(self: &Arc<Self>) -> shibapix_speech::Overview {
        if self.speech.catalog_due() {
            let speech = Arc::clone(&self.speech);
            tokio::spawn(async move {
                if speech.refresh_catalog().await {
                    tracing::info!("Speech model catalog updated");
                }
            });
        }
        self.speech.overview()
    }

    pub fn speech_download(self: &Arc<Self>, id: String) -> Result<()> {
        let started = self
            .speech
            .begin_download(&id)
            .map_err(|e| CoreError::BadRequest(e.to_string()))?;
        if started {
            let core = Arc::clone(self);
            tokio::spawn(async move {
                tracing::info!(model = %id, "Downloading speech model");
                let result = core
                    .speech
                    .download(&id, |p| {
                        core.emit(Event::SpeechModelProgress {
                            id: p.id.clone(),
                            received: p.received,
                            total: p.total,
                            state: "downloading".into(),
                            error: None,
                        });
                    })
                    .await;
                let (state, error) = match result {
                    Ok(_) => {
                        tracing::info!(model = %id, "Speech model installed");
                        ("installed".into(), None)
                    }
                    Err(e) => {
                        tracing::warn!(model = %id, "Speech model download failed: {e}");
                        ("failed".into(), Some(e.to_string()))
                    }
                };
                core.emit(Event::SpeechModelProgress {
                    id,
                    received: 0,
                    total: 0,
                    state,
                    error,
                });
            });
        }
        Ok(())
    }

    pub fn speech_select(&self, id: &str) -> Result<shibapix_speech::Overview> {
        self.speech
            .select(id)
            .map_err(|e| CoreError::BadRequest(e.to_string()))?;
        if let Some(tx) = &self.speech_runtime.lock().unwrap().worker {
            let _ = tx.send(WorkerCmd::UnloadEngine);
        }
        Ok(self.speech.overview())
    }

    pub async fn speech_remove(self: &Arc<Self>, id: String) -> Result<shibapix_speech::Overview> {
        self.stop_speech_work(None);
        let speech = Arc::clone(&self.speech);
        tokio::task::spawn_blocking(move || speech.remove(&id))
            .await
            .map_err(|e| CoreError::Internal(e.to_string()))?
            .map_err(|e| CoreError::BadRequest(e.to_string()))?;
        Ok(self.speech.overview())
    }

    pub async fn speech_import(
        self: &Arc<Self>,
        id: String,
        path: String,
    ) -> Result<shibapix_speech::Overview> {
        let folder = PathBuf::from(path.trim());
        if !folder.is_dir() {
            return Err(CoreError::BadRequest("Selected folder does not exist".into()));
        }
        self.speech
            .import(&id, &folder)
            .await
            .map_err(|e| CoreError::BadRequest(e.to_string()))?;
        Ok(self.speech.overview())
    }

    pub fn transcribe_audio(self: &Arc<Self>, media_id: String, force: bool) -> Result<Value> {
        let Some(model_id) = self.speech.selected() else {
            return Err(CoreError::BadRequest(
                "SPEECH_MODEL_MISSING: Please download a speech recognition model first.".into(),
            ));
        };
        // Verify item exists and is an audio file.
        let item = self.reader.lock().unwrap().get_media(&media_id)?;
        if item.media_type != "audio" {
            return Err(CoreError::BadRequest("Only audio items can be transcribed".into()));
        }
        if !force {
            if let Some(saved) = self.reader.lock().unwrap().get_transcript(&media_id)? {
                return Ok(transcript_snapshot(&saved, "done", 1.0, None));
            }
        }

        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut rt = self.speech_runtime.lock().unwrap();
            if let Some(prev) = &rt.active {
                if prev.media_id == media_id && !prev.cancel.load(Ordering::Relaxed) {
                    return Ok(active_snapshot(prev));
                }
                prev.cancel.store(true, Ordering::SeqCst);
            }
            if let Some(bc) = &rt.batch_cancel {
                bc.store(true, Ordering::SeqCst);
            }
            rt.active = Some(ActiveRun {
                media_id: media_id.clone(),
                model: model_id.clone(),
                state: "loading".into(),
                full_text: String::new(),
                cues: Vec::new(),
                progress: 0.0,
                error: None,
                cancel: Arc::clone(&cancel),
            });
        }

        let tx = self.ensure_speech_worker();
        let _ = tx.send(WorkerCmd::TranscribeOne {
            media_id: media_id.clone(),
            model_id: model_id.clone(),
            cancel,
        });

        self.emit(Event::AudioTranscriptUpdate {
            media_id: media_id.clone(),
            state: "loading".into(),
            model: model_id.clone(),
            full_text: String::new(),
            cues: Vec::new(),
            progress: 0.0,
            error: None,
        });

        Ok(json!({
            "media_id": media_id,
            "state": "loading",
            "model": model_id,
            "full_text": "",
            "cues": [],
            "progress": 0.0,
            "error": null,
        }))
    }

    pub fn transcribe_audio_batch(
        self: &Arc<Self>,
        ids: Option<Vec<String>>,
        force: bool,
    ) -> Result<Value> {
        let Some(model_id) = self.speech.selected() else {
            return Err(CoreError::BadRequest(
                "SPEECH_MODEL_MISSING: Please download a speech recognition model first.".into(),
            ));
        };
        let target_ids: Vec<String> = {
            let reader = self.reader.lock().unwrap();
            match ids {
                Some(list) if !list.is_empty() => {
                    let mut out = Vec::new();
                    for id in list {
                        if let Ok(item) = reader.get_media(&id) {
                            if item.media_type != "audio" {
                                continue;
                            }
                            if force || reader.get_transcript(&id)?.is_none() {
                                out.push(id);
                            }
                        }
                    }
                    out
                }
                _ => {
                    if force {
                        reader
                            .list_media(&shibapix_store::MediaFilter {
                                media_type: Some("audio".into()),
                                ..Default::default()
                            })?
                            .into_iter()
                            .map(|m| m.id)
                            .collect()
                    } else {
                        reader.list_untranscribed_audio_ids()?
                    }
                }
            }
        };

        let total = target_ids.len();
        if total == 0 {
            self.emit(Event::AudioBatchProgress {
                processed: 0,
                total: 0,
                current_media_id: None,
                done: true,
                error: None,
            });
            return Ok(json!({ "started": false, "total": 0 }));
        }

        let cancel = Arc::new(AtomicBool::new(false));
        {
            let mut rt = self.speech_runtime.lock().unwrap();
            if let Some(prev) = &rt.active {
                prev.cancel.store(true, Ordering::SeqCst);
            }
            if let Some(prev_batch) = &rt.batch_cancel {
                prev_batch.store(true, Ordering::SeqCst);
            }
            rt.batch_cancel = Some(Arc::clone(&cancel));
            rt.batch_running = true;
        }

        let tx = self.ensure_speech_worker();
        let _ = tx.send(WorkerCmd::TranscribeBatch {
            media_ids: target_ids,
            model_id,
            cancel,
        });

        Ok(json!({ "started": true, "total": total }))
    }

    pub fn get_transcript_state(&self, media_id: &str) -> Result<Value> {
        {
            let rt = self.speech_runtime.lock().unwrap();
            if let Some(active) = &rt.active {
                if active.media_id == media_id {
                    return Ok(active_snapshot(active));
                }
            }
        }
        if let Some(saved) = self.reader.lock().unwrap().get_transcript(media_id)? {
            return Ok(transcript_snapshot(&saved, "done", 1.0, None));
        }
        Ok(json!({
            "media_id": media_id,
            "state": "idle",
            "model": "",
            "full_text": "",
            "cues": [],
            "progress": 0.0,
            "error": null,
        }))
    }

    /// Return cached or freshly decoded real audio waveform peaks (`0.0..=1.0`, 180 bins).
    pub fn audio_waveform(&self, media_id: &str, buckets: usize) -> Result<Vec<f32>> {
        let buckets = buckets.clamp(32, 320);
        let (item, custom_ffmpeg) = {
            let reader = self.reader.lock().unwrap();
            let item = reader.get_media(media_id)?;
            let ff = self.custom_ffmpeg_locked(&reader);
            (item, ff)
        };
        if item.media_type != "audio" {
            return Err(CoreError::BadRequest("Waveform is only available for audio items".into()));
        }
        let cache_file = self
            .cache_dir()
            .join("audio")
            .join(format!("wf-{}-{}-{buckets}.json", item.id, item.modified_at));
        if let Ok(raw) = std::fs::read(&cache_file) {
            if let Ok(peaks) = serde_json::from_slice::<Vec<f32>>(&raw) {
                if peaks.len() == buckets {
                    return Ok(peaks);
                }
            }
        }
        let abs = Path::new(&item.abs_path);
        let peaks = match shibapix_speech::extract_waveform_peaks(abs, buckets) {
            Ok(p) => p,
            Err(_) => {
                let converted = self
                    .cache_dir()
                    .join("audio")
                    .join(format!("{}-{}.m4a", item.id, item.modified_at));
                if !converted.is_file() {
                    let _ = video::make_playable_audio(abs, &converted, custom_ffmpeg.as_deref());
                }
                if converted.is_file() {
                    shibapix_speech::extract_waveform_peaks(&converted, buckets)
                        .map_err(|e| CoreError::Internal(e.to_string()))?
                } else {
                    vec![0.04; buckets]
                }
            }
        };
        if let Some(parent) = cache_file.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(bytes) = serde_json::to_vec(&peaks) {
            let _ = std::fs::write(&cache_file, bytes);
        }
        Ok(peaks)
    }
}

fn active_snapshot(run: &ActiveRun) -> Value {
    json!({
        "media_id": run.media_id,
        "state": run.state,
        "model": run.model,
        "full_text": run.full_text,
        "cues": run.cues,
        "progress": run.progress,
        "error": run.error,
    })
}

fn transcript_snapshot(
    t: &MediaTranscript,
    state: &str,
    progress: f64,
    error: Option<String>,
) -> Value {
    json!({
        "media_id": t.media_id,
        "state": state,
        "model": t.model,
        "full_text": t.full_text,
        "cues": t.cues,
        "duration_secs": t.duration_secs,
        "updated_at": t.updated_at,
        "progress": progress,
        "error": error,
    })
}

fn speech_worker_loop(core: Arc<Core>, rx: mpsc::Receiver<WorkerCmd>) {
    crate::thumb_cache::lower_current_thread_priority();
    let mut cached: Option<(String, Engine)> = None;

    loop {
        let cmd = match rx.recv_timeout(ENGINE_IDLE_TIMEOUT) {
            Ok(cmd) => cmd,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if cached.take().is_some() {
                    tracing::debug!("Released idle speech recognition engine");
                }
                continue;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };

        match cmd {
            WorkerCmd::UnloadEngine => {
                cached = None;
            }
            WorkerCmd::TranscribeOne {
                media_id,
                model_id,
                cancel,
            } => {
                if cancel.load(Ordering::Relaxed) {
                    clear_active_if(&core, &cancel);
                    continue;
                }
                let _ = run_single_item(&core, &mut cached, &media_id, &model_id, &cancel);
                clear_active_if(&core, &cancel);
            }
            WorkerCmd::TranscribeBatch {
                media_ids,
                model_id,
                cancel,
            } => {
                let total = media_ids.len();
                let mut processed = 0usize;
                let mut batch_err: Option<String> = None;

                for media_id in media_ids {
                    if cancel.load(Ordering::Relaxed) {
                        break;
                    }
                    core.emit(Event::AudioBatchProgress {
                        processed,
                        total,
                        current_media_id: Some(media_id.clone()),
                        done: false,
                        error: None,
                    });
                    {
                        let mut rt = core.speech_runtime.lock().unwrap();
                        rt.active = Some(ActiveRun {
                            media_id: media_id.clone(),
                            model: model_id.clone(),
                            state: "loading".into(),
                            full_text: String::new(),
                            cues: Vec::new(),
                            progress: 0.0,
                            error: None,
                            cancel: Arc::clone(&cancel),
                        });
                    }
                    if let Err(err) = run_single_item(&core, &mut cached, &media_id, &model_id, &cancel) {
                        tracing::warn!(media_id = %media_id, "Batch transcribe item failed: {err}");
                        if err.contains("cannot load") || err.contains("not downloaded") {
                            batch_err = Some(err);
                            break;
                        }
                    }
                    processed += 1;
                }

                {
                    let mut rt = core.speech_runtime.lock().unwrap();
                    if rt.active.as_ref().is_some_and(|a| Arc::ptr_eq(&a.cancel, &cancel)) {
                        rt.active = None;
                    }
                    if rt.batch_cancel.as_ref().is_some_and(|b| Arc::ptr_eq(b, &cancel)) {
                        rt.batch_cancel = None;
                        rt.batch_running = false;
                    }
                }
                core.emit(Event::AudioBatchProgress {
                    processed,
                    total,
                    current_media_id: None,
                    done: true,
                    error: batch_err,
                });
            }
        }
    }
}

fn clear_active_if(core: &Core, cancel: &Arc<AtomicBool>) {
    let mut rt = core.speech_runtime.lock().unwrap();
    if rt.active.as_ref().is_some_and(|a| Arc::ptr_eq(&a.cancel, cancel)) {
        rt.active = None;
    }
}

fn ensure_engine<'a>(
    core: &Core,
    cached: &'a mut Option<(String, Engine)>,
    model_id: &str,
) -> std::result::Result<&'a Engine, String> {
    let reuse = cached.as_ref().is_some_and(|(id, _)| id == model_id);
    if !reuse {
        *cached = None;
        let engine = core
            .speech
            .load(model_id)
            .map_err(|e| e.to_string())?;
        *cached = Some((model_id.to_string(), engine));
    }
    Ok(&cached.as_ref().unwrap().1)
}

fn open_audio_reader(
    core: &Core,
    item: &shibapix_store::MediaItem,
    custom_ffmpeg: Option<&str>,
) -> std::result::Result<AudioReader, String> {
    let abs = Path::new(&item.abs_path);
    match AudioReader::open(abs) {
        Ok(reader) => Ok(reader),
        Err(native_err) => {
            // Fallback via FFmpeg for containers Symphonia doesn't support (AMR, WMA, 3GA, etc.).
            let out = core
                .cache_dir()
                .join("audio")
                .join(format!("{}-{}.m4a", item.id, item.modified_at));
            if !out.is_file() {
                video::make_playable_audio(abs, &out, custom_ffmpeg)
                    .map_err(|e| format!("{native_err} (ffmpeg fallback: {e})"))?;
            }
            AudioReader::open(&out).map_err(|e| e.to_string())
        }
    }
}

fn run_single_item(
    core: &Core,
    cached: &mut Option<(String, Engine)>,
    media_id: &str,
    model_id: &str,
    cancel: &Arc<AtomicBool>,
) -> std::result::Result<(), String> {
    let (item, custom_ffmpeg) = {
        let reader = core.reader.lock().unwrap();
        let item = reader.get_media(media_id).map_err(|e| e.to_string())?;
        let ff = core.custom_ffmpeg_locked(&reader);
        (item, ff)
    };

    let engine = match ensure_engine(core, cached, model_id) {
        Ok(e) => e,
        Err(err) => {
            emit_failed(core, media_id, model_id, &err, cancel);
            return Err(err);
        }
    };

    if cancel.load(Ordering::Relaxed) {
        return Ok(());
    }

    let mut reader = match open_audio_reader(core, &item, custom_ffmpeg.as_deref()) {
        Ok(r) => r,
        Err(err) => {
            emit_failed(core, media_id, model_id, &err, cancel);
            return Err(err);
        }
    };

    let est_duration = reader
        .duration()
        .or_else(|| item.duration_ms.map(|ms| ms as f64 / 1000.0))
        .unwrap_or(0.0);

    update_active(core, cancel, |a| {
        a.state = "running".into();
        a.progress = 0.02;
    });
    core.emit(Event::AudioTranscriptUpdate {
        media_id: media_id.to_string(),
        state: "running".into(),
        model: model_id.to_string(),
        full_text: String::new(),
        cues: Vec::new(),
        progress: 0.02,
        error: None,
    });

    let mut raw_cues: Vec<shibapix_speech::Cue> = Vec::new();
    let mut last_emit = Instant::now();

    let outcome = engine.transcribe(&mut reader, &mut |step| {
        if cancel.load(Ordering::Relaxed) {
            return false;
        }
        let added = !step.cues.is_empty();
        raw_cues.extend(step.cues);
        if added || last_emit.elapsed() >= EMIT_EVERY {
            last_emit = Instant::now();
            let progress = if est_duration > 0.1 {
                (step.reached / est_duration).clamp(0.02, 0.99)
            } else {
                0.5
            };
            let full_text = join_text(&raw_cues);
            let store_cues: Vec<TranscriptCue> = raw_cues
                .iter()
                .map(|c| TranscriptCue {
                    start: c.start,
                    end: c.end,
                    text: c.text.clone(),
                })
                .collect();
            update_active(core, cancel, |a| {
                a.full_text = full_text.clone();
                a.cues = store_cues.clone();
                a.progress = progress;
            });
            core.emit(Event::AudioTranscriptUpdate {
                media_id: media_id.to_string(),
                state: "running".into(),
                model: model_id.to_string(),
                full_text,
                cues: store_cues,
                progress,
                error: None,
            });
        }
        !cancel.load(Ordering::Relaxed)
    });

    if cancel.load(Ordering::Relaxed) {
        return Ok(());
    }

    match outcome {
        Ok(out) => {
            let full_text = join_text(&raw_cues);
            let store_cues: Vec<TranscriptCue> = raw_cues
                .into_iter()
                .map(|c| TranscriptCue {
                    start: c.start,
                    end: c.end,
                    text: c.text,
                })
                .collect();
            let duration_secs = reader.duration().or(Some(out.reached));
            core.store
                .lock()
                .unwrap()
                .save_transcript(media_id, model_id, &full_text, &store_cues, duration_secs)
                .map_err(|e| e.to_string())?;
            core.emit(Event::AudioTranscriptUpdate {
                media_id: media_id.to_string(),
                state: "done".into(),
                model: model_id.to_string(),
                full_text,
                cues: store_cues,
                progress: 1.0,
                error: None,
            });
            Ok(())
        }
        Err(e) => {
            let msg = e.to_string();
            emit_failed(core, media_id, model_id, &msg, cancel);
            Err(msg)
        }
    }
}

fn update_active(core: &Core, cancel: &Arc<AtomicBool>, f: impl FnOnce(&mut ActiveRun)) {
    let mut rt = core.speech_runtime.lock().unwrap();
    if let Some(active) = &mut rt.active {
        if Arc::ptr_eq(&active.cancel, cancel) {
            f(active);
        }
    }
}

fn emit_failed(
    core: &Core,
    media_id: &str,
    model_id: &str,
    err: &str,
    cancel: &Arc<AtomicBool>,
) {
    if cancel.load(Ordering::Relaxed) {
        return;
    }
    update_active(core, cancel, |a| {
        a.state = "failed".into();
        a.error = Some(err.to_string());
    });
    core.emit(Event::AudioTranscriptUpdate {
        media_id: media_id.to_string(),
        state: "failed".into(),
        model: model_id.to_string(),
        full_text: String::new(),
        cues: Vec::new(),
        progress: 0.0,
        error: Some(err.to_string()),
    });
}

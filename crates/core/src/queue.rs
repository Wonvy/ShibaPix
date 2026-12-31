use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use shibapix_media::compress::{ImageCompressOptions, VideoTranscodeOptions, compress_image, transcode_video};
use shibapix_store::{Job, Lane};
use tokio::sync::Notify;

use crate::{Core, Event};

/// What the user or an assistant can do about a job while it runs.
#[derive(Default)]
pub(crate) struct JobControl {
    stopped: AtomicBool,
    stop: Notify,
    reported: Mutex<Option<Instant>>,
}

impl JobControl {
    pub(crate) fn stop(&self) {
        self.stopped.store(true, Ordering::SeqCst);
        self.stop.notify_one();
    }

    pub(crate) fn is_stopped(&self) -> bool {
        self.stopped.load(Ordering::SeqCst)
    }

    async fn until_stopped(&self) {
        while !self.is_stopped() {
            self.stop.notified().await;
        }
    }

    /// Notes how far the job is, not too often. Answers whether to go on.
    pub(crate) fn report(&self, core: &Core, job_id: &str, progress: f32) -> bool {
        {
            let mut reported = self.reported.lock().unwrap();
            if reported.is_some_and(|t| t.elapsed() < REPORT_EVERY) {
                return !self.is_stopped();
            }
            *reported = Some(Instant::now());
        }
        let _ = core.store.lock().unwrap().set_job_progress(job_id, progress.clamp(0.0, 1.0));
        core.emit(Event::JobUpdated { job_id: job_id.into() });
        !self.is_stopped()
    }
}

const REPORT_EVERY: Duration = Duration::from_millis(500);

#[derive(Debug, Default)]
pub(crate) struct Finished {
    pub bytes: i64,
    pub path: Option<String>,
    /// What went wrong with a part of it.
    pub problem: Option<String>,
    pub result: Option<serde_json::Value>,
}

/// `None` if the job was stopped.
pub(crate) type Outcome = std::result::Result<Option<Finished>, String>;

/// Spawn the persistent background workers: one copies files in and out, one makes vlogs, one does
/// everything else.
pub fn spawn_worker(core: Arc<Core>) {
    for lane in [Lane::Files, Lane::Vlogs, Lane::Others] {
        let core = Arc::clone(&core);
        tokio::spawn(async move {
            let wake = Arc::clone(&core.lane_notify[lane as usize]);
            loop {
                if core.paused.load(Ordering::Relaxed) {
                    let _ = tokio::time::timeout(Duration::from_secs(2), wake.notified()).await;
                    continue;
                }
                let next_job = core.store.lock().unwrap().next_pending_job(lane).ok().flatten();
                let Some(job) = next_job else {
                    let _ = tokio::time::timeout(Duration::from_secs(5), wake.notified()).await;
                    continue;
                };
                process_job(&core, job).await;
            }
        });
    }
}

impl Core {
    pub fn wake_queue(&self) {
        self.lane_notify.iter().for_each(|lane| lane.notify_one());
    }

    /// Stops a job that waits or runs. False if it is already over.
    pub fn cancel_job(&self, id: &str) -> crate::Result<bool> {
        let cancelled = {
            // Held for both, so that a job cannot start in between.
            let store = self.store.lock().unwrap();
            let waiting = store.move_pending_job(id, "cancelled")?;
            let running = self.running_jobs.lock().unwrap().get(id).cloned();
            running.iter().for_each(|control| control.stop());
            waiting || running.is_some()
        };
        self.emit(Event::JobUpdated { job_id: id.into() });
        Ok(cancelled)
    }
}

async fn process_job(core: &Arc<Core>, job: Job) {
    let control = Arc::new(JobControl::default());
    {
        let store = core.store.lock().unwrap();
        if !store.move_pending_job(&job.id, "running").unwrap_or(false) {
            return; // cancelled just now
        }
        core.running_jobs.lock().unwrap().insert(job.id.clone(), Arc::clone(&control));
    }
    core.emit(Event::JobUpdated { job_id: job.id.clone() });

    let result = match job.kind.as_str() {
        "compress_image" => run_compress_image(core, &job, &control).await,
        "transcode_video" => run_transcode_video(core, &job, &control).await,
        "storage_copy" | "storage_migrate" | "storage_archive" => run_storage_transfer(core, &job, &control).await,
        "export" => crate::export::run(core, &job, &control).await,
        "import" => crate::import::run(core, &job, &control).await,
        "vlog" => crate::vlog::run(core, &job, &control).await,
        other => Err(format!("Unsupported job kind: {other}")),
    };

    let changed = !matches!(&result, Err(_)) && !matches!(job.kind.as_str(), "export" | "vlog");
    {
        let store = core.store.lock().unwrap();
        let _ = match result {
            Ok(Some(done)) => {
                if let Some(result) = &done.result {
                    let _ = store.set_job_result(&job.id, result);
                }
                store.update_job_status(
                    &job.id,
                    "completed",
                    1.0,
                    Some(done.bytes),
                    done.path.as_deref(),
                    done.problem.as_deref(),
                )
            }
            Ok(None) => store.update_job_status(&job.id, "cancelled", 0.0, None, None, None),
            Err(err) => {
                tracing::warn!(job_id = %job.id, kind = %job.kind, "Job failed: {err}");
                store.update_job_status(&job.id, "failed", 0.0, None, None, Some(&err))
            }
        };
        core.running_jobs.lock().unwrap().remove(&job.id);
    }
    core.emit(Event::JobUpdated { job_id: job.id });
    if changed {
        core.emit(Event::LibraryChanged);
    }
}

async fn run_compress_image(core: &Arc<Core>, job: &Job, control: &Arc<JobControl>) -> Outcome {
    let media_id = job
        .media_id
        .clone()
        .ok_or_else(|| "Missing media_id".to_string())?;
    let (item, custom_ffmpeg) = {
        let store = core.store.lock().unwrap();
        let item = store.get_media(&media_id).map_err(|e| e.to_string())?;
        let ffmpeg = core.custom_ffmpeg_locked(&store);
        (item, ffmpeg)
    };
    let opts: ImageCompressOptions =
        serde_json::from_value(job.params.clone()).unwrap_or_default();
    let out_dir = core.compressed_dir();
    let cache_dir = core.cache_dir();
    let src_path = std::path::PathBuf::from(&item.abs_path);
    let format = item.format.clone();
    let mid = media_id.clone();
    // Takes a second or two and cannot be stopped halfway, only before it starts.
    if control.is_stopped() {
        return Ok(None);
    }

    let outcome = tokio::task::spawn_blocking(move || {
        compress_image(
            &src_path,
            &format,
            &mid,
            &out_dir,
            &cache_dir,
            &opts,
            custom_ffmpeg.as_deref(),
        )
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    let out_str = outcome.output_path.to_string_lossy().to_string();
    {
        let store = core.store.lock().unwrap();
        let _ = store.mark_media_compressed(&media_id, &out_str, outcome.output_bytes);
    }
    Ok(Some(Finished { bytes: outcome.output_bytes, path: Some(out_str), ..Default::default() }))
}

async fn run_transcode_video(core: &Arc<Core>, job: &Job, control: &Arc<JobControl>) -> Outcome {
    let media_id = job
        .media_id
        .clone()
        .ok_or_else(|| "Missing media_id".to_string())?;
    let (item, custom_ffmpeg) = {
        let store = core.store.lock().unwrap();
        let item = store.get_media(&media_id).map_err(|e| e.to_string())?;
        let ffmpeg = core.custom_ffmpeg_locked(&store);
        (item, ffmpeg)
    };
    let opts: VideoTranscodeOptions =
        serde_json::from_value(job.params.clone()).unwrap_or_default();
    let out_dir = core.compressed_dir();
    let src_path = std::path::PathBuf::from(&item.abs_path);
    let mid = media_id.clone();
    let duration = item.duration_ms;
    let (own, control, id) = (Arc::clone(core), Arc::clone(control), job.id.clone());

    let outcome = tokio::task::spawn_blocking(move || {
        let keep_going = |progress: Option<f32>| match progress {
            Some(p) => control.report(&own, &id, p),
            None => !control.is_stopped(),
        };
        transcode_video(&src_path, &mid, &out_dir, &opts, custom_ffmpeg.as_deref(), duration, &keep_going)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;
    let Some(outcome) = outcome else { return Ok(None) };

    let out_str = outcome.output_path.to_string_lossy().to_string();
    {
        let store = core.store.lock().unwrap();
        let _ = store.mark_media_compressed(&media_id, &out_str, outcome.output_bytes);
    }
    Ok(Some(Finished { bytes: outcome.output_bytes, path: Some(out_str), ..Default::default() }))
}

async fn run_storage_transfer(core: &Arc<Core>, job: &Job, control: &Arc<JobControl>) -> Outcome {
    let media_id = job
        .media_id
        .clone()
        .ok_or_else(|| "Missing media_id".to_string())?;
    let target_storage_id = job
        .target_storage_id
        .clone()
        .ok_or_else(|| "Missing target_storage_id".to_string())?;

    let (item, src_storage, dst_storage) = {
        let store = core.store.lock().unwrap();
        let item = store.get_media(&media_id).map_err(|e| e.to_string())?;
        let src = store.get_storage(&item.storage_id).map_err(|e| e.to_string())?;
        let dst = store.get_storage(&target_storage_id).map_err(|e| e.to_string())?;
        (item, src, dst)
    };

    let progress = {
        let (core, control, id) = (Arc::clone(core), Arc::clone(control), job.id.clone());
        let (copied, whole) = (AtomicU64::new(0), item.size_bytes.max(1) as f32);
        Arc::new(move |bytes| {
            let done = copied.fetch_add(bytes, Ordering::Relaxed) + bytes;
            control.report(&core, &id, done as f32 / whole)
        })
    };
    let cache_dir = core.cache_dir();
    let transfer =
        shibapix_storage::transfer_media_item(&item, &src_storage, &dst_storage, &cache_dir, progress);
    let (dest_rel, dest_abs) = tokio::select! {
        done = transfer => match done {
            Err(shibapix_storage::StorageError::Stopped) => return Ok(None),
            other => other.map_err(|e| e.to_string())?,
        },
        () = control.until_stopped() => return Ok(None),
    };

    if job.kind == "storage_migrate" {
        // The original only goes once the library knows the copy.
        let name = dest_rel.rsplit('/').next().unwrap_or(&dest_rel);
        core.store
            .lock()
            .unwrap()
            .update_media_path(&item.id, &dst_storage.id, &dest_rel, &dest_abs, name)
            .map_err(|e| format!("copied, but the original was kept: {e}"))?;
        if matches!(src_storage.kind, shibapix_store::StorageKind::Local | shibapix_store::StorageKind::Nas) {
            let src_path = std::path::Path::new(&item.abs_path);
            if src_path.exists() {
                let _ = crate::file_ops::move_to_trash(src_path, Some(std::path::Path::new(&src_storage.root_path)));
            }
        }
    }

    Ok(Some(Finished { bytes: item.size_bytes, path: Some(dest_abs), ..Default::default() }))
}

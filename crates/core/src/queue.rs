use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use shibapix_media::compress::{ImageCompressOptions, VideoTranscodeOptions, compress_image, transcode_video};
use shibapix_store::Job;

use crate::{Core, Event};

/// Spawn the persistent background worker that processes compression, video transcoding, and storage sync jobs.
pub fn spawn_worker(core: Arc<Core>) {
    tokio::spawn(async move {
        loop {
            if core.paused.load(Ordering::Relaxed) {
                tokio::select! {
                    _ = core.queue_notify.notified() => continue,
                    _ = tokio::time::sleep(Duration::from_secs(2)) => continue,
                }
            }

            let next_job = {
                let store = core.store.lock().unwrap();
                store.next_pending_job().ok().flatten()
            };

            let Some(job) = next_job else {
                tokio::select! {
                    _ = core.queue_notify.notified() => continue,
                    _ = tokio::time::sleep(Duration::from_secs(5)) => continue,
                }
            };

            process_job(Arc::clone(&core), job).await;
        }
    });
}

async fn process_job(core: Arc<Core>, job: Job) {
    {
        let store = core.store.lock().unwrap();
        let _ = store.update_job_status(&job.id, "running", 0.1, None, None, None);
    }
    core.emit(Event::JobUpdated { job_id: job.id.clone() });

    let result = match job.kind.as_str() {
        "compress_image" => run_compress_image(&core, &job).await,
        "transcode_video" => run_transcode_video(&core, &job).await,
        "storage_copy" | "storage_migrate" | "storage_archive" => run_storage_transfer(&core, &job).await,
        other => Err(format!("Unsupported job kind: {other}")),
    };

    match result {
        Ok((out_bytes, out_path)) => {
            {
                let store = core.store.lock().unwrap();
                let _ = store.update_job_status(
                    &job.id,
                    "completed",
                    1.0,
                    Some(out_bytes),
                    out_path.as_deref(),
                    None,
                );
            }
            core.emit(Event::JobUpdated { job_id: job.id });
            core.emit(Event::LibraryChanged);
        }
        Err(err) => {
            tracing::warn!(job_id = %job.id, kind = %job.kind, "Job failed: {err}");
            {
                let store = core.store.lock().unwrap();
                let _ = store.update_job_status(&job.id, "failed", 0.0, None, None, Some(&err));
            }
            core.emit(Event::JobUpdated { job_id: job.id });
        }
    }
}

async fn run_compress_image(core: &Arc<Core>, job: &Job) -> Result<(i64, Option<String>), String> {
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
    Ok((outcome.output_bytes, Some(out_str)))
}

async fn run_transcode_video(core: &Arc<Core>, job: &Job) -> Result<(i64, Option<String>), String> {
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

    let outcome = tokio::task::spawn_blocking(move || {
        transcode_video(&src_path, &mid, &out_dir, &opts, custom_ffmpeg.as_deref())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())?;

    let out_str = outcome.output_path.to_string_lossy().to_string();
    {
        let store = core.store.lock().unwrap();
        let _ = store.mark_media_compressed(&media_id, &out_str, outcome.output_bytes);
    }
    Ok((outcome.output_bytes, Some(out_str)))
}

async fn run_storage_transfer(core: &Arc<Core>, job: &Job) -> Result<(i64, Option<String>), String> {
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

    let (dest_rel, dest_abs) = shibapix_storage::transfer_media_item(
        &item,
        &src_storage,
        &dst_storage,
        &core.cache_dir(),
    )
    .await
    .map_err(|e| e.to_string())?;

    if job.kind == "storage_migrate" {
        // Safely trash original only after verified copy to target storage
        if matches!(src_storage.kind, shibapix_store::StorageKind::Local | shibapix_store::StorageKind::Nas) {
            let src_path = std::path::Path::new(&item.abs_path);
            if src_path.exists() {
                let _ = crate::file_ops::move_to_trash(src_path, Some(std::path::Path::new(&src_storage.root_path)));
            }
        }
        let store = core.store.lock().unwrap();
        let _ = store.update_media_path(&item.id, &dst_storage.id, &dest_rel, &dest_abs, &item.file_name);
    }

    Ok((item.size_bytes, Some(dest_abs)))
}

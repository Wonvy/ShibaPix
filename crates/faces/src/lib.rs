pub mod cluster;
pub mod onnx;
pub mod pets;
pub mod semantic;

use std::path::{Path, PathBuf};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;
use tract_onnx::prelude::Framework;

pub use cluster::{
    ClusterAssignment, ReclusterPlan, Seen, cluster_unassigned_faces, consolidate_auto_clusters,
    cosine_similarity, keep_distinct, recluster_auto_faces,
};
pub use onnx::{DetectedFace, DetectorKind, OnnxFaceSession};

#[derive(Debug, Error)]
pub enum FaceError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("network error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("onnx runtime error: {0}")]
    Onnx(String),
    #[error("models not downloaded yet")]
    ModelsMissing,
}

pub type Result<T> = std::result::Result<T, FaceError>;

/// Official lightweight open-source InsightFace `buffalo_s` ONNX models:
/// - SCRFD-500M detector with 5-point facial landmarks (~2.5 MB) for ArcFace similarity alignment
/// - MobileFaceNet (WebFace600K) 512-d ArcFace embedder (~13.6 MB)
pub const DETECTOR_FILENAME: &str = "scrfd-500m-kps.onnx";
pub const LEGACY_DETECTOR_FILENAME: &str = "ultraface-rfb-320.onnx";
pub const EMBEDDER_FILENAME: &str = "mobilefacenet-w600k.onnx";

pub const DETECTOR_URLS: &[&str] = &[
    "https://huggingface.co/immich-app/buffalo_s/resolve/main/detection/model.onnx",
    "https://hf-mirror.com/immich-app/buffalo_s/resolve/main/detection/model.onnx",
    "https://huggingface.co/public-data/insightface/resolve/main/models/buffalo_s/det_500m.onnx",
    "https://hf-mirror.com/public-data/insightface/resolve/main/models/buffalo_s/det_500m.onnx",
];

pub const EMBEDDER_URLS: &[&str] = &[
    "https://huggingface.co/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
    "https://hf-mirror.com/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
    "https://huggingface.co/public-data/insightface/resolve/main/models/buffalo_s/w600k_mbf.onnx",
    "https://hf-mirror.com/public-data/insightface/resolve/main/models/buffalo_s/w600k_mbf.onnx",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FaceModelStatus {
    pub models_dir: String,
    pub detector_ready: bool,
    pub detector_bytes: u64,
    /// True when the 5-point landmark SCRFD detector is installed (false if only legacy UltraFace).
    #[serde(default)]
    pub landmarks_ready: bool,
    pub embedder_ready: bool,
    pub embedder_bytes: u64,
    pub ready: bool,
}

pub fn models_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("models").join("faces")
}

pub fn scrfd_detector_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(DETECTOR_FILENAME)
}

pub fn legacy_detector_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(LEGACY_DETECTOR_FILENAME)
}

/// Active detector file path: prefers SCRFD (5-point landmarks), falls back to legacy UltraFace.
pub fn detector_path(app_data_dir: &Path) -> PathBuf {
    let scrfd = scrfd_detector_path(app_data_dir);
    if std::fs::metadata(&scrfd).map(|m| m.len()).unwrap_or(0) > 100_000 {
        return scrfd;
    }
    let legacy = legacy_detector_path(app_data_dir);
    if std::fs::metadata(&legacy).map(|m| m.len()).unwrap_or(0) > 100_000 {
        return legacy;
    }
    scrfd
}

pub fn embedder_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(EMBEDDER_FILENAME)
}

pub fn model_status(app_data_dir: &Path) -> FaceModelStatus {
    let dir = models_dir(app_data_dir);
    let scrfd = scrfd_detector_path(app_data_dir);
    let legacy = legacy_detector_path(app_data_dir);
    let ep = embedder_path(app_data_dir);

    let scrfd_bytes = std::fs::metadata(&scrfd).map(|m| m.len()).unwrap_or(0);
    let legacy_bytes = std::fs::metadata(&legacy).map(|m| m.len()).unwrap_or(0);
    let landmarks_ready = scrfd_bytes > 100_000;
    let (d_ok, d_bytes) = if landmarks_ready {
        (true, scrfd_bytes)
    } else if legacy_bytes > 100_000 {
        (true, legacy_bytes)
    } else {
        (false, 0)
    };

    let e_bytes = std::fs::metadata(&ep).map(|m| m.len()).unwrap_or(0);
    let e_ok = e_bytes > 100_000;

    FaceModelStatus {
        models_dir: dir.to_string_lossy().to_string(),
        detector_ready: d_ok,
        detector_bytes: d_bytes,
        landmarks_ready,
        embedder_ready: e_ok,
        embedder_bytes: e_bytes,
        // Require BOTH detector and ArcFace embedder so we never fall back to low-accuracy pixel descriptors.
        ready: d_ok && e_ok,
    }
}

/// Import a user-supplied ONNX model file manually (offline friendly).
pub fn import_model_file(app_data_dir: &Path, kind: &str, src: &Path) -> Result<FaceModelStatus> {
    let dir = models_dir(app_data_dir);
    std::fs::create_dir_all(&dir)?;
    let dst = match kind {
        "embedder" => embedder_path(app_data_dir),
        _ => {
            // Route SCRFD models (>= 6 outputs) to scrfd-500m-kps.onnx and legacy 2-output models to ultraface.
            let is_scrfd = tract_onnx::onnx()
                .proto_model_for_path(src)
                .ok()
                .and_then(|p| p.graph)
                .map(|g| g.output.len() >= 6)
                .unwrap_or(true);
            if is_scrfd {
                scrfd_detector_path(app_data_dir)
            } else {
                legacy_detector_path(app_data_dir)
            }
        }
    };
    std::fs::copy(src, &dst)?;
    Ok(model_status(app_data_dir))
}

/// Download a file trying mirror URLs in order, writing atomically via a `.part` temp file.
async fn download_with_mirrors(
    urls: &[&str],
    dest: &Path,
    sha256: Option<&str>,
    on_progress: impl FnMut(u64, Option<u64>),
) -> Result<()> {
    download_with_mirrors_min(urls, dest, sha256, 100_000, on_progress).await
}

pub(crate) async fn download_with_mirrors_min(
    urls: &[&str],
    dest: &Path,
    sha256: Option<&str>,
    min_bytes: u64,
    mut on_progress: impl FnMut(u64, Option<u64>),
) -> Result<()> {
    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let client = reqwest::Client::builder()
        .user_agent("ShibaPix/0.1")
        .build()?;
    let part = dest.with_extension("onnx.part");

    let mut last_err: Option<FaceError> = None;
    for url in urls {
        tracing::info!("Downloading model from {url}");
        let resp = match client.get(*url).send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                last_err = Some(FaceError::Onnx(format!("HTTP {} from {url}", r.status())));
                continue;
            }
            Err(e) => {
                last_err = Some(FaceError::Http(e));
                continue;
            }
        };

        let total = resp.content_length();
        let mut downloaded = 0u64;
        let mut file = std::fs::File::create(&part)?;
        let mut stream = resp.bytes_stream();
        let mut hash = Sha256::new();
        let mut ok = true;
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(bytes) => {
                    use std::io::Write;
                    file.write_all(&bytes)?;
                    hash.update(&bytes);
                    downloaded += bytes.len() as u64;
                    on_progress(downloaded, total);
                }
                Err(e) => {
                    last_err = Some(FaceError::Http(e));
                    ok = false;
                    break;
                }
            }
        }
        if ok && sha256.is_some_and(|wanted| hex::encode(hash.finalize()) != wanted) {
            last_err = Some(FaceError::Onnx(format!("The file from {url} is not the expected one")));
            ok = false;
        }
        if ok && downloaded >= min_bytes {
            drop(file);
            std::fs::rename(&part, dest)?;
            return Ok(());
        }
    }

    let _ = std::fs::remove_file(&part);
    Err(last_err.unwrap_or_else(|| FaceError::Onnx("All model download mirrors failed".into())))
}

/// Download missing ONNX face models (SCRFD 5-point detector + MobileFaceNet ArcFace embedder)
/// with progress notifications.
pub async fn download_models<F>(app_data_dir: &Path, mut on_progress: F) -> Result<FaceModelStatus>
where
    F: FnMut(&str, u64, Option<u64>),
{
    let dp = scrfd_detector_path(app_data_dir);
    if !dp.is_file() || std::fs::metadata(&dp).map(|m| m.len()).unwrap_or(0) < 100_000 {
        download_with_mirrors(DETECTOR_URLS, &dp, None, |got, total| {
            on_progress("SCRFD detector", got, total);
        })
        .await?;
    }

    let ep = embedder_path(app_data_dir);
    if !ep.is_file() || std::fs::metadata(&ep).map(|m| m.len()).unwrap_or(0) < 100_000 {
        download_with_mirrors(EMBEDDER_URLS, &ep, None, |got, total| {
            on_progress("MobileFaceNet", got, total);
        })
        .await?;
    }

    Ok(model_status(app_data_dir))
}

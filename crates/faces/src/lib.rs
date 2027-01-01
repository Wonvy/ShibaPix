pub mod cluster;
pub mod onnx;
pub mod pets;
pub mod semantic;

use std::path::{Path, PathBuf};

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use thiserror::Error;

pub use cluster::{
    ClusterAssignment, Seen, cluster_unassigned_faces, consolidate_auto_clusters, cosine_similarity, keep_distinct,
};
pub use onnx::{DetectedFace, OnnxFaceSession};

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

/// Official lightweight open-source ONNX models (~1.2 MB detector + ~13 MB embedder).
pub const DETECTOR_FILENAME: &str = "ultraface-rfb-320.onnx";
pub const EMBEDDER_FILENAME: &str = "mobilefacenet-w600k.onnx";

pub const DETECTOR_URLS: &[&str] = &[
    "https://github.com/onnx/models/raw/main/validated/vision/body_analysis/ultraface/models/version-RFB-320.onnx",
    "https://huggingface.co/onnxmodelzoo/version-RFB-320/resolve/main/version-RFB-320.onnx",
];

pub const EMBEDDER_URLS: &[&str] = &[
    "https://huggingface.co/public-data/insightface/resolve/main/models/buffalo_s/w600k_mbf.onnx",
    "https://huggingface.co/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FaceModelStatus {
    pub models_dir: String,
    pub detector_ready: bool,
    pub detector_bytes: u64,
    pub embedder_ready: bool,
    pub embedder_bytes: u64,
    pub ready: bool,
}

pub fn models_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("models").join("faces")
}

pub fn detector_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(DETECTOR_FILENAME)
}

pub fn embedder_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(EMBEDDER_FILENAME)
}

pub fn model_status(app_data_dir: &Path) -> FaceModelStatus {
    let dir = models_dir(app_data_dir);
    let dp = detector_path(app_data_dir);
    let ep = embedder_path(app_data_dir);
    let d_bytes = std::fs::metadata(&dp).map(|m| m.len()).unwrap_or(0);
    let e_bytes = std::fs::metadata(&ep).map(|m| m.len()).unwrap_or(0);
    let d_ok = d_bytes > 100_000;
    let e_ok = e_bytes > 100_000;
    FaceModelStatus {
        models_dir: dir.to_string_lossy().to_string(),
        detector_ready: d_ok,
        detector_bytes: d_bytes,
        embedder_ready: e_ok,
        embedder_bytes: e_bytes,
        ready: d_ok,
    }
}

/// Import a user-supplied ONNX model file manually (offline friendly).
pub fn import_model_file(app_data_dir: &Path, kind: &str, src: &Path) -> Result<FaceModelStatus> {
    let dir = models_dir(app_data_dir);
    std::fs::create_dir_all(&dir)?;
    let dst = match kind {
        "embedder" => embedder_path(app_data_dir),
        _ => detector_path(app_data_dir),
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

/// Download missing ONNX face models (detector + embedder) with progress notifications.
pub async fn download_models<F>(app_data_dir: &Path, mut on_progress: F) -> Result<FaceModelStatus>
where
    F: FnMut(&str, u64, Option<u64>),
{
    let dp = detector_path(app_data_dir);
    if !dp.is_file() || std::fs::metadata(&dp).map(|m| m.len()).unwrap_or(0) < 100_000 {
        download_with_mirrors(DETECTOR_URLS, &dp, None, |got, total| {
            on_progress("detector", got, total);
        })
        .await?;
    }

    let ep = embedder_path(app_data_dir);
    if !ep.is_file() || std::fs::metadata(&ep).map(|m| m.len()).unwrap_or(0) < 100_000 {
        if let Err(e) = download_with_mirrors(EMBEDDER_URLS, &ep, None, |got, total| {
            on_progress("embedder", got, total);
        })
        .await
        {
            tracing::warn!("Optional embedder download failed (detector still usable): {e}");
        }
    }

    Ok(model_status(app_data_dir))
}

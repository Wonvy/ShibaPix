pub mod cluster;
pub mod onnx;
pub mod pets;
pub mod semantic;

use std::path::{Path, PathBuf};
use std::time::Duration;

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

/// Official lightweight InsightFace `buffalo_s` filenames (also kept for seamless upgrade).
pub const DETECTOR_FILENAME: &str = "scrfd-500m-kps.onnx";
pub const LEGACY_DETECTOR_FILENAME: &str = "ultraface-rfb-320.onnx";
pub const EMBEDDER_FILENAME: &str = "mobilefacenet-w600k.onnx";

/// High-accuracy `buffalo_l` & flagship `antelopev2` filenames (`scrfd-10g-kps.onnx` is shared).
pub const DETECTOR_10G_FILENAME: &str = "scrfd-10g-kps.onnx";
pub const EMBEDDER_R50_FILENAME: &str = "w600k-r50.onnx";
pub const EMBEDDER_GLINTR100_FILENAME: &str = "glintr100.onnx";
const ACTIVE_PRESET_FILE: &str = "active_preset.txt";

pub const DETECTOR_URLS: &[&str] = &[
    "https://hf-mirror.com/immich-app/buffalo_s/resolve/main/detection/model.onnx",
    "https://huggingface.co/immich-app/buffalo_s/resolve/main/detection/model.onnx",
    "https://hf-mirror.com/public-data/insightface/resolve/main/models/buffalo_s/det_500m.onnx",
    "https://huggingface.co/public-data/insightface/resolve/main/models/buffalo_s/det_500m.onnx",
];

pub const EMBEDDER_URLS: &[&str] = &[
    "https://hf-mirror.com/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
    "https://huggingface.co/immich-app/buffalo_s/resolve/main/recognition/model.onnx",
    "https://hf-mirror.com/public-data/insightface/resolve/main/models/buffalo_s/w600k_mbf.onnx",
    "https://huggingface.co/public-data/insightface/resolve/main/models/buffalo_s/w600k_mbf.onnx",
];

pub const DETECTOR_10G_URLS: &[&str] = &[
    "https://hf-mirror.com/immich-app/buffalo_l/resolve/main/detection/model.onnx",
    "https://huggingface.co/immich-app/buffalo_l/resolve/main/detection/model.onnx",
    "https://hf-mirror.com/immich-app/antelopev2/resolve/main/detection/model.onnx",
    "https://huggingface.co/immich-app/antelopev2/resolve/main/detection/model.onnx",
];

pub const EMBEDDER_R50_URLS: &[&str] = &[
    "https://hf-mirror.com/immich-app/buffalo_l/resolve/main/recognition/model.onnx",
    "https://huggingface.co/immich-app/buffalo_l/resolve/main/recognition/model.onnx",
    "https://hf-mirror.com/public-data/insightface/resolve/main/models/buffalo_l/w600k_r50.onnx",
    "https://huggingface.co/public-data/insightface/resolve/main/models/buffalo_l/w600k_r50.onnx",
];

pub const EMBEDDER_GLINTR100_URLS: &[&str] = &[
    "https://hf-mirror.com/immich-app/antelopev2/resolve/main/recognition/model.onnx",
    "https://huggingface.co/immich-app/antelopev2/resolve/main/recognition/model.onnx",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FaceModelPreset {
    /// Lightweight & fast: SCRFD-500M (2.5 MB) + MobileFaceNet (13.6 MB).
    BuffaloS,
    /// Recommended high-accuracy balance (Immich default): SCRFD-10G (16.9 MB) + ArcFace ResNet50 (174 MB).
    BuffaloL,
    /// Flagship accuracy: SCRFD-10G (16.9 MB) + Glint360K ResNet100 (261 MB).
    AntelopeV2,
}

impl FaceModelPreset {
    pub const ALL: [Self; 3] = [Self::BuffaloS, Self::BuffaloL, Self::AntelopeV2];

    pub fn from_str(s: &str) -> Option<Self> {
        match s.trim().to_ascii_lowercase().as_str() {
            "buffalo_s" => Some(Self::BuffaloS),
            "buffalo_l" => Some(Self::BuffaloL),
            "antelopev2" => Some(Self::AntelopeV2),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::BuffaloS => "buffalo_s",
            Self::BuffaloL => "buffalo_l",
            Self::AntelopeV2 => "antelopev2",
        }
    }

    pub fn detector_filename(self) -> &'static str {
        match self {
            Self::BuffaloS => DETECTOR_FILENAME,
            Self::BuffaloL | Self::AntelopeV2 => DETECTOR_10G_FILENAME,
        }
    }

    pub fn embedder_filename(self) -> &'static str {
        match self {
            Self::BuffaloS => EMBEDDER_FILENAME,
            Self::BuffaloL => EMBEDDER_R50_FILENAME,
            Self::AntelopeV2 => EMBEDDER_GLINTR100_FILENAME,
        }
    }

    pub fn detector_label(self) -> &'static str {
        match self {
            Self::BuffaloS => "SCRFD-500M 5-pt",
            Self::BuffaloL | Self::AntelopeV2 => "SCRFD-10G 5-pt",
        }
    }

    pub fn embedder_label(self) -> &'static str {
        match self {
            Self::BuffaloS => "MobileFaceNet",
            Self::BuffaloL => "ResNet50 ArcFace",
            Self::AntelopeV2 => "Glint360K R100",
        }
    }

    pub fn detector_urls(self) -> &'static [&'static str] {
        match self {
            Self::BuffaloS => DETECTOR_URLS,
            Self::BuffaloL | Self::AntelopeV2 => DETECTOR_10G_URLS,
        }
    }

    pub fn embedder_urls(self) -> &'static [&'static str] {
        match self {
            Self::BuffaloS => EMBEDDER_URLS,
            Self::BuffaloL => EMBEDDER_R50_URLS,
            Self::AntelopeV2 => EMBEDDER_GLINTR100_URLS,
        }
    }

    pub fn min_embedder_bytes(self) -> u64 {
        match self {
            Self::BuffaloS => 5_000_000,
            Self::BuffaloL => 100_000_000,
            Self::AntelopeV2 => 180_000_000,
        }
    }

    pub fn min_detector_bytes(self) -> u64 {
        match self {
            Self::BuffaloS => 1_000_000,
            Self::BuffaloL | Self::AntelopeV2 => 10_000_000,
        }
    }

    pub fn approx_mb(self) -> u32 {
        match self {
            Self::BuffaloS => 16,
            Self::BuffaloL => 191,
            Self::AntelopeV2 => 277,
        }
    }

    /// Calibrated cosine clustering threshold for this model family under `"loose" | "balanced" | "strict"`.
    pub fn cluster_threshold(self, mode: &str) -> f32 {
        let (loose, balanced, strict) = match self {
            Self::BuffaloS => (0.40, 0.45, 0.52),
            Self::BuffaloL => (0.37, 0.42, 0.49),
            Self::AntelopeV2 => (0.38, 0.43, 0.50),
        };
        match mode {
            "loose" => loose,
            "strict" => strict,
            _ => balanced,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FacePresetInfo {
    pub id: String,
    pub detector_label: String,
    pub embedder_label: String,
    pub approx_mb: u32,
    pub detector_ready: bool,
    pub embedder_ready: bool,
    pub detector_bytes: u64,
    pub embedder_bytes: u64,
    pub ready: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FaceModelStatus {
    pub models_dir: String,
    pub detector_ready: bool,
    pub detector_bytes: u64,
    /// True when a 5-point landmark SCRFD detector is installed (false if only legacy UltraFace).
    #[serde(default)]
    pub landmarks_ready: bool,
    pub embedder_ready: bool,
    pub embedder_bytes: u64,
    pub ready: bool,
    pub active_preset: String,
    pub detector_label: String,
    pub embedder_label: String,
    pub presets: Vec<FacePresetInfo>,
}

pub fn models_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("models").join("faces")
}

pub fn active_preset(app_data_dir: &Path) -> FaceModelPreset {
    let file = models_dir(app_data_dir).join(ACTIVE_PRESET_FILE);
    std::fs::read_to_string(&file)
        .ok()
        .and_then(|s| FaceModelPreset::from_str(&s))
        .unwrap_or(FaceModelPreset::BuffaloS)
}

pub fn set_active_preset(app_data_dir: &Path, preset: FaceModelPreset) -> Result<()> {
    let dir = models_dir(app_data_dir);
    std::fs::create_dir_all(&dir)?;
    std::fs::write(dir.join(ACTIVE_PRESET_FILE), preset.as_str())?;
    Ok(())
}

pub fn scrfd_detector_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(DETECTOR_FILENAME)
}

pub fn legacy_detector_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(LEGACY_DETECTOR_FILENAME)
}

pub fn preset_detector_path(app_data_dir: &Path, preset: FaceModelPreset) -> PathBuf {
    models_dir(app_data_dir).join(preset.detector_filename())
}

pub fn preset_embedder_path(app_data_dir: &Path, preset: FaceModelPreset) -> PathBuf {
    models_dir(app_data_dir).join(preset.embedder_filename())
}

fn file_size(p: &Path) -> u64 {
    std::fs::metadata(p).map(|m| m.len()).unwrap_or(0)
}

/// Active detector file path for the selected preset (falling back to SCRFD-500M or legacy UltraFace).
pub fn detector_path(app_data_dir: &Path) -> PathBuf {
    let preset = active_preset(app_data_dir);
    let primary = preset_detector_path(app_data_dir, preset);
    if file_size(&primary) >= preset.min_detector_bytes() {
        return primary;
    }
    if preset == FaceModelPreset::BuffaloS {
        let legacy = legacy_detector_path(app_data_dir);
        if file_size(&legacy) > 100_000 {
            return legacy;
        }
    }
    primary
}

/// Active embedder file path for the selected preset.
pub fn embedder_path(app_data_dir: &Path) -> PathBuf {
    let preset = active_preset(app_data_dir);
    preset_embedder_path(app_data_dir, preset)
}

pub fn preset_info(app_data_dir: &Path, preset: FaceModelPreset) -> FacePresetInfo {
    let d_bytes = file_size(&preset_detector_path(app_data_dir, preset));
    let e_bytes = file_size(&preset_embedder_path(app_data_dir, preset));
    let d_ok = d_bytes >= preset.min_detector_bytes();
    let e_ok = e_bytes >= preset.min_embedder_bytes();
    FacePresetInfo {
        id: preset.as_str().to_string(),
        detector_label: preset.detector_label().to_string(),
        embedder_label: preset.embedder_label().to_string(),
        approx_mb: preset.approx_mb(),
        detector_ready: d_ok,
        embedder_ready: e_ok,
        detector_bytes: d_bytes,
        embedder_bytes: e_bytes,
        ready: d_ok && e_ok,
    }
}

pub fn model_status(app_data_dir: &Path) -> FaceModelStatus {
    let dir = models_dir(app_data_dir);
    let preset = active_preset(app_data_dir);
    let presets: Vec<FacePresetInfo> = FaceModelPreset::ALL
        .iter()
        .map(|&p| preset_info(app_data_dir, p))
        .collect();
    let active_info = preset_info(app_data_dir, preset);
    let legacy_bytes = file_size(&legacy_detector_path(app_data_dir));

    let landmarks_ready = active_info.detector_ready;
    let (d_ok, d_bytes, detector_label) = if active_info.detector_ready {
        (true, active_info.detector_bytes, active_info.detector_label.clone())
    } else if preset == FaceModelPreset::BuffaloS && legacy_bytes > 100_000 {
        (true, legacy_bytes, "UltraFace (Legacy)".to_string())
    } else {
        (false, 0, active_info.detector_label.clone())
    };

    FaceModelStatus {
        models_dir: dir.to_string_lossy().to_string(),
        detector_ready: d_ok,
        detector_bytes: d_bytes,
        landmarks_ready,
        embedder_ready: active_info.embedder_ready,
        embedder_bytes: active_info.embedder_bytes,
        ready: d_ok && active_info.embedder_ready,
        active_preset: preset.as_str().to_string(),
        detector_label,
        embedder_label: active_info.embedder_label,
        presets,
    }
}

/// Switch active preset (must already be installed on disk).
pub fn select_preset(app_data_dir: &Path, preset: FaceModelPreset) -> Result<FaceModelStatus> {
    let info = preset_info(app_data_dir, preset);
    if !info.ready {
        return Err(FaceError::ModelsMissing);
    }
    set_active_preset(app_data_dir, preset)?;
    Ok(model_status(app_data_dir))
}

/// Import a user-supplied ONNX model file manually (offline friendly) into the active preset.
pub fn import_model_file(app_data_dir: &Path, kind: &str, src: &Path) -> Result<FaceModelStatus> {
    let dir = models_dir(app_data_dir);
    std::fs::create_dir_all(&dir)?;
    let preset = active_preset(app_data_dir);
    let dst = match kind {
        "embedder" => preset_embedder_path(app_data_dir, preset),
        _ => {
            // Route SCRFD models (>= 6 outputs) to active SCRFD path and legacy 2-output models to ultraface.
            let is_scrfd = tract_onnx::onnx()
                .proto_model_for_path(src)
                .ok()
                .and_then(|p| p.graph)
                .map(|g| g.output.len() >= 6)
                .unwrap_or(true);
            if is_scrfd {
                preset_detector_path(app_data_dir, preset)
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
        .user_agent(concat!("ShibaPix/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .timeout(Duration::from_secs(600))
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
        let mut last_emit = std::time::Instant::now();
        while let Some(chunk) = stream.next().await {
            match chunk {
                Ok(bytes) => {
                    use std::io::Write;
                    file.write_all(&bytes)?;
                    hash.update(&bytes);
                    downloaded += bytes.len() as u64;
                    if last_emit.elapsed() >= Duration::from_millis(120)
                        || total.is_some_and(|t| downloaded >= t)
                    {
                        on_progress(downloaded, total);
                        last_emit = std::time::Instant::now();
                    }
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

/// Download ONNX face models for the active preset (or the requested preset) and activate it.
pub async fn download_models_for_preset<F>(
    app_data_dir: &Path,
    preset: FaceModelPreset,
    mut on_progress: F,
) -> Result<FaceModelStatus>
where
    F: FnMut(&str, u64, Option<u64>),
{
    let dp = preset_detector_path(app_data_dir, preset);
    if !dp.is_file() || file_size(&dp) < preset.min_detector_bytes() {
        download_with_mirrors_min(
            preset.detector_urls(),
            &dp,
            None,
            preset.min_detector_bytes(),
            |got, total| on_progress(preset.detector_label(), got, total),
        )
        .await?;
    }

    let ep = preset_embedder_path(app_data_dir, preset);
    if !ep.is_file() || file_size(&ep) < preset.min_embedder_bytes() {
        download_with_mirrors_min(
            preset.embedder_urls(),
            &ep,
            None,
            preset.min_embedder_bytes(),
            |got, total| on_progress(preset.embedder_label(), got, total),
        )
        .await?;
    }

    set_active_preset(app_data_dir, preset)?;
    Ok(model_status(app_data_dir))
}

/// Download missing ONNX face models for the currently active preset.
pub async fn download_models<F>(app_data_dir: &Path, on_progress: F) -> Result<FaceModelStatus>
where
    F: FnMut(&str, u64, Option<u64>),
{
    download_models_for_preset(app_data_dir, active_preset(app_data_dir), on_progress).await
}

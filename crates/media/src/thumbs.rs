use std::fs::File;
use std::io::BufReader;
use std::path::{Path, PathBuf};

use exif::{In, Tag};
use fast_image_resize::{IntoImageView, Resizer, images::Image as FirImage};
use image::{DynamicImage, GenericImageView, ImageFormat};
use walkdir::WalkDir;

use crate::{MediaError, Result, resolve_binary};

#[derive(Debug, Clone, Copy)]
pub enum ThumbSize {
    Sm, // 360px long edge
    Md, // 720px long edge
    Lg, // 1600px preview (used for HEIC/RAW preview)
}

impl ThumbSize {
    pub fn max_dim(self) -> u32 {
        match self {
            Self::Sm => 360,
            Self::Md => 720,
            Self::Lg => 1600,
        }
    }

    pub fn dir_name(self) -> &'static str {
        match self {
            Self::Sm => "sm",
            Self::Md => "md",
            Self::Lg => "lg",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "md" => Self::Md,
            "lg" | "preview" => Self::Lg,
            _ => Self::Sm,
        }
    }
}

pub fn thumb_path(cache_dir: &Path, media_id: &str, size: ThumbSize) -> PathBuf {
    cache_dir
        .join("thumbs")
        .join(size.dir_name())
        .join(format!("{media_id}.jpg"))
}

pub fn read_orientation(path: &Path) -> u32 {
    let Ok(file) = File::open(path) else {
        return 1;
    };
    let mut reader = BufReader::new(file);
    let Ok(exif) = exif::Reader::new().read_from_container(&mut reader) else {
        return 1;
    };
    exif.get_field(Tag::Orientation, In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .unwrap_or(1)
}

pub fn apply_orientation(img: DynamicImage, orientation: u32) -> DynamicImage {
    match orientation {
        2 => img.fliph(),
        3 => img.rotate180(),
        4 => img.flipv(),
        5 => img.rotate90().fliph(),
        6 => img.rotate90(),
        7 => img.rotate270().fliph(),
        8 => img.rotate270(),
        _ => img,
    }
}

/// Decode an image file, supporting standard formats natively and HEIC/RAW via ImageMagick / FFmpeg / macOS sips.
pub fn decode_image_any(
    path: &Path,
    format: &str,
    cache_dir: &Path,
    custom_ffmpeg: Option<&str>,
) -> Result<DynamicImage> {
    if !matches!(format, "heic" | "raw") {
        let img = image::open(path)?;
        let orient = read_orientation(path);
        return Ok(apply_orientation(img, orient));
    }

    let tmp_dir = cache_dir.join("tmp");
    std::fs::create_dir_all(&tmp_dir)?;
    let tmp_out = tmp_dir.join(format!("decode-{}.jpg", uuid::Uuid::new_v4()));

    // Try ImageMagick -> macOS sips -> FFmpeg
    let decoded = if let Some(magick) = resolve_binary(None, "magick") {
        std::process::Command::new(magick)
            .arg(path)
            .args(["-auto-orient", "-quality", "95"])
            .arg(&tmp_out)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    } else {
        false
    };

    let decoded = if decoded {
        true
    } else if cfg!(target_os = "macos") {
        std::process::Command::new("sips")
            .args(["-s", "format", "jpeg"])
            .arg(path)
            .args(["--out"])
            .arg(&tmp_out)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    } else {
        false
    };

    let decoded = if decoded {
        true
    } else if let Some(ffmpeg) = resolve_binary(custom_ffmpeg, "ffmpeg") {
        std::process::Command::new(ffmpeg)
            .args(["-y", "-i"])
            .arg(path)
            .args(["-frames:v", "1", "-q:v", "2"])
            .arg(&tmp_out)
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    } else {
        false
    };

    if decoded && tmp_out.is_file() {
        let res = image::open(&tmp_out).map_err(MediaError::from);
        let _ = std::fs::remove_file(&tmp_out);
        return res;
    }

    let _ = std::fs::remove_file(&tmp_out);
    // Final attempt with native image decoder in case file is misnamed
    image::open(path).map_err(|_| {
        MediaError::Unsupported(format!(
            "Cannot decode {format}: install ImageMagick or FFmpeg for HEIC/RAW decoding"
        ))
    })
}

/// Fast SIMD-accelerated thumbnail resize preserving aspect ratio.
pub fn fast_resize_fit(img: &DynamicImage, max_dim: u32) -> DynamicImage {
    let (w, h) = img.dimensions();
    if w == 0 || h == 0 || (w <= max_dim && h <= max_dim) {
        return img.clone();
    }
    let scale = max_dim as f64 / w.max(h) as f64;
    let dst_w = ((w as f64 * scale).round() as u32).max(1);
    let dst_h = ((h as f64 * scale).round() as u32).max(1);

    let rgba = img.to_rgba8();
    let src_dyn = DynamicImage::ImageRgba8(rgba);
    if let Some(pixel_type) = src_dyn.pixel_type() {
        let mut dst = FirImage::new(dst_w, dst_h, pixel_type);
        let mut resizer = Resizer::new();
        if resizer.resize(&src_dyn, &mut dst, None).is_ok() {
            if let Some(buf) = image::RgbaImage::from_raw(dst_w, dst_h, dst.into_vec()) {
                return DynamicImage::ImageRgba8(buf);
            }
        }
    }
    img.resize(dst_w, dst_h, image::imageops::FilterType::Triangle)
}

/// Write a JPEG thumbnail atomically (temp file -> rename) from an already-decoded upright image.
/// Used during single-pass scanning so we never read the original HDD/NAS file a second time!
pub fn save_thumbnail_from_image(
    cache_dir: &Path,
    media_id: &str,
    img: &DynamicImage,
    size: ThumbSize,
) -> Result<PathBuf> {
    let out_path = thumb_path(cache_dir, media_id, size);
    if out_path.is_file() {
        return Ok(out_path);
    }
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let resized = fast_resize_fit(img, size.max_dim());
    let rgb = resized.to_rgb8();
    let tmp_path = out_path.with_extension(format!("jpg.tmp.{}", uuid::Uuid::new_v4()));
    {
        let mut out = File::create(&tmp_path)?;
        let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 84);
        enc.encode_image(&DynamicImage::ImageRgb8(rgb))?;
    }
    // Atomic swap (ignore rename race if another worker wrote it simultaneously)
    if let Err(e) = std::fs::rename(&tmp_path, &out_path) {
        let _ = std::fs::remove_file(&tmp_path);
        if !out_path.is_file() {
            return Err(MediaError::Io(e));
        }
    }
    Ok(out_path)
}

/// Generate (or return cached) JPEG thumbnail for a photo or video.
pub fn ensure_thumbnail(
    cache_dir: &Path,
    media_id: &str,
    src_path: &Path,
    media_type: &str,
    format: &str,
    size: ThumbSize,
    custom_ffmpeg: Option<&str>,
) -> Result<PathBuf> {
    let out_path = thumb_path(cache_dir, media_id, size);
    if out_path.is_file() {
        return Ok(out_path);
    }
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    if media_type == "video" {
        let ffmpeg = resolve_binary(custom_ffmpeg, "ffmpeg")
            .ok_or_else(|| MediaError::FfmpegMissing("ffmpeg is required for video thumbnails".into()))?;
        let scale_filter = format!(
            "scale='min({},iw)':'min({},ih)':force_original_aspect_ratio=decrease",
            size.max_dim(),
            size.max_dim()
        );
        let tmp_path = out_path.with_extension(format!("jpg.tmp.{}", uuid::Uuid::new_v4()));
        let status = std::process::Command::new(&ffmpeg)
            .args(["-y", "-ss", "00:00:00.500", "-i"])
            .arg(src_path)
            .args(["-frames:v", "1", "-vf", &scale_filter, "-q:v", "4", "-f", "image2"])
            .arg(&tmp_path)
            .status()?;
        if !status.success() || !tmp_path.is_file() {
            let status2 = std::process::Command::new(&ffmpeg)
                .args(["-y", "-i"])
                .arg(src_path)
                .args(["-frames:v", "1", "-vf", &scale_filter, "-q:v", "4", "-f", "image2"])
                .arg(&tmp_path)
                .status()?;
            if !status2.success() || !tmp_path.is_file() {
                let _ = std::fs::remove_file(&tmp_path);
                return Err(MediaError::Process("ffmpeg failed to extract video poster frame".into()));
            }
        }
        if let Err(e) = std::fs::rename(&tmp_path, &out_path) {
            let _ = std::fs::remove_file(&tmp_path);
            if !out_path.is_file() {
                return Err(MediaError::Io(e));
            }
        }
        return Ok(out_path);
    }

    let img = decode_image_any(src_path, format, cache_dir, custom_ffmpeg)?;
    save_thumbnail_from_image(cache_dir, media_id, &img, size)
}

/// Generate a high-res JPEG preview for HEIC/RAW images so WebView can display them seamlessly.
pub fn ensure_preview(
    cache_dir: &Path,
    media_id: &str,
    src_path: &Path,
    format: &str,
    custom_ffmpeg: Option<&str>,
) -> Result<PathBuf> {
    let out_path = thumb_path(cache_dir, media_id, ThumbSize::Lg);
    if out_path.is_file() {
        return Ok(out_path);
    }
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let img = decode_image_any(src_path, format, cache_dir, custom_ffmpeg)?;
    let resized = fast_resize_fit(&img, 2560);
    let rgb = resized.to_rgb8();
    let mut out = File::create(&out_path)?;
    let mut enc = image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 92);
    enc.encode_image(&DynamicImage::ImageRgb8(rgb))?;
    Ok(out_path)
}

pub fn save_face_crop(
    cache_dir: &Path,
    face_id: &str,
    img: &DynamicImage,
    bbox: [f32; 4],
) -> Result<PathBuf> {
    let dir = cache_dir.join("faces");
    std::fs::create_dir_all(&dir)?;
    let out_path = dir.join(format!("{face_id}.jpg"));
    let (w, h) = img.dimensions();
    // Expand crop by 25% padding for pleasing circular avatars
    let pad_x = bbox[2] * 0.25;
    let pad_y = bbox[3] * 0.25;
    let x0 = ((bbox[0] - pad_x).clamp(0.0, 1.0) * w as f32) as u32;
    let y0 = ((bbox[1] - pad_y).clamp(0.0, 1.0) * h as f32) as u32;
    let x1 = ((bbox[0] + bbox[2] + pad_x).clamp(0.0, 1.0) * w as f32) as u32;
    let y1 = ((bbox[1] + bbox[3] + pad_y).clamp(0.0, 1.0) * h as f32) as u32;
    let cw = x1.saturating_sub(x0).max(16).min(w.saturating_sub(x0));
    let ch = y1.saturating_sub(y0).max(16).min(h.saturating_sub(y0));
    let cropped = img.crop_imm(x0, y0, cw, ch);
    let thumb = fast_resize_fit(&cropped, 256);
    thumb.to_rgb8().save_with_format(&out_path, ImageFormat::Jpeg)?;
    Ok(out_path)
}

pub fn dir_size_bytes(dir: &Path) -> i64 {
    if !dir.exists() {
        return 0;
    }
    WalkDir::new(dir)
        .into_iter()
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter_map(|e| e.metadata().ok())
        .map(|m| m.len() as i64)
        .sum()
}

pub fn clear_thumb_cache(cache_dir: &Path) -> Result<i64> {
    let thumbs = cache_dir.join("thumbs");
    let freed = dir_size_bytes(&thumbs);
    if thumbs.exists() {
        std::fs::remove_dir_all(&thumbs)?;
    }
    std::fs::create_dir_all(&thumbs)?;
    Ok(freed)
}

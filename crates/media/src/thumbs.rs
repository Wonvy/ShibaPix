use std::fs::File;
use std::path::{Path, PathBuf};

use exif::{In, Tag};
use fast_image_resize::{IntoImageView, Resizer, images::Image as FirImage};
use image::{DynamicImage, GenericImageView, ImageFormat};
use walkdir::WalkDir;

use crate::raw::RawFile;
use crate::{MediaError, Result, resolve_binary};

/// Long edge of the picture shown for files the WebView cannot open itself.
const PREVIEW_DIM: u32 = 2560;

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

fn orientation_of(bytes: &[u8]) -> u32 {
    exif::Reader::new()
        .read_from_container(&mut std::io::Cursor::new(bytes))
        .ok()
        .and_then(|exif| exif.get_field(Tag::Orientation, In::PRIMARY)?.value.get_uint(0))
        .or_else(|| crate::edit::raw_orientation(bytes))
        .unwrap_or(1)
}

/// Decode a JPEG at 1/8 to 8/8 of its size, whichever is the smallest that still covers `min_dim`.
/// Skipping the unneeded detail makes thumbnails of camera photos several times cheaper.
fn decode_jpeg_scaled(bytes: &[u8], min_dim: u32) -> Option<DynamicImage> {
    // libjpeg reports errors by unwinding.
    std::panic::catch_unwind(|| {
        let mut dec = mozjpeg::Decompress::new_mem(bytes).ok()?;
        let long = dec.width().max(dec.height()) as u64;
        let eighths = (u64::from(min_dim) * 8).div_ceil(long.max(1)).clamp(1, 8) as u8;
        dec.scale(eighths);
        let mut rgb = dec.rgb().ok()?;
        let (w, h) = (rgb.width() as u32, rgb.height() as u32);
        let pixels = rgb.read_scanlines::<u8>().ok()?;
        rgb.finish().ok()?;
        image::RgbImage::from_raw(w, h, pixels).map(DynamicImage::ImageRgb8)
    })
    .ok()
    .flatten()
}

/// Decode an in-memory image upright. `min_dim` is the long edge the caller needs at least.
fn decode_bytes(bytes: &[u8], min_dim: u32) -> Result<DynamicImage> {
    let scaled = if min_dim < 8192 && bytes.starts_with(&[0xFF, 0xD8]) {
        decode_jpeg_scaled(bytes, min_dim)
    } else {
        None
    };
    let img = match scaled {
        Some(img) => img,
        None => image::load_from_memory(bytes)?,
    };
    Ok(apply_orientation(img, orientation_of(bytes)))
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

/// The preview a camera stored in its RAW file, and whether it is good enough for `min_dim`.
fn decode_raw_preview(path: &Path, min_dim: u32) -> Option<(DynamicImage, bool)> {
    let mut raw = RawFile::open(path)?;
    let full = raw.upright_size().map_or(u32::MAX, |(w, h)| w.max(h));
    raw.previews_for(min_dim).into_iter().find_map(|preview| {
        let bytes = raw.read_preview(&preview)?;
        let img = decode_jpeg_scaled(&bytes, min_dim).or_else(|| image::load_from_memory(&bytes).ok())?;
        let enough = u64::from(preview.long_edge()) * 10 >= u64::from(min_dim.min(full)) * 6;
        Some((apply_orientation(img, raw.orientation_for(preview.width, preview.height)), enough))
    })
}

/// Decode an image file at full size: standard formats and the previews in RAW files natively, HEIC
/// and RAW files without a good preview via ImageMagick / FFmpeg / macOS sips.
pub fn decode_image_any(
    path: &Path,
    format: &str,
    cache_dir: &Path,
    custom_ffmpeg: Option<&str>,
) -> Result<DynamicImage> {
    decode_image_for(path, format, cache_dir, custom_ffmpeg, u32::MAX)
}

/// Like `decode_image_any`, for a use that needs a long edge of `min_dim` at least.
pub fn decode_image_for(
    path: &Path,
    format: &str,
    cache_dir: &Path,
    custom_ffmpeg: Option<&str>,
    min_dim: u32,
) -> Result<DynamicImage> {
    if !matches!(format, "heic" | "raw") {
        return decode_bytes(&std::fs::read(path)?, min_dim);
    }
    let preview = if format == "raw" { decode_raw_preview(path, min_dim) } else { None };
    let preview = match preview {
        Some((img, true)) => return Ok(img),
        other => other.map(|(img, _)| img),
    };

    let tmp_dir = cache_dir.join("tmp");
    std::fs::create_dir_all(&tmp_dir)?;
    let tmp_out = tmp_dir.join(format!("decode-{}.jpg", uuid::Uuid::new_v4()));

    // Try ImageMagick -> macOS sips -> FFmpeg
    let decoded = if let Some(magick) = resolve_binary(None, "magick") {
        crate::tool_command(magick)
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
        crate::tool_command("sips")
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
        crate::tool_command(ffmpeg)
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
        return res.or_else(|e| preview.ok_or(e));
    }

    let _ = std::fs::remove_file(&tmp_out);
    if let Some(img) = preview {
        return Ok(img); // smaller than wished, but the right picture
    }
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

    if media_type == "audio" {
        return Err(MediaError::Unsupported("audio files do not have image thumbnails".into()));
    }
    if media_type == "video" {
        let img = crate::video::frame_at(src_path, custom_ffmpeg, size.max_dim(), 500)?;
        return save_thumbnail_from_image(cache_dir, media_id, &img, size);
    }

    let img = decode_image_for(src_path, format, cache_dir, custom_ffmpeg, size.max_dim())?;
    save_thumbnail_from_image(cache_dir, media_id, &img, size)
}

/// What a finished small thumbnail says about its picture. Reads only the local cache.
#[derive(Debug, Clone, Default)]
pub struct ThumbFacts {
    pub dhash: Option<String>,
    pub sha256: Option<String>,
    pub chat_confidence: crate::chat::ChatConfidence,
    pub text_score: u8,
    pub color_palette: Option<String>,
    pub color_buckets: Option<i32>,
}

/// Compute dHash, chat-screenshot confidence, text density, and color palette directly from an
/// in-memory image (zero disk re-read / zero second decode).
pub fn facts_from_image(img: &DynamicImage) -> ThumbFacts {
    let rgb = img.to_rgb8();
    let colors = crate::color::extract_color_facts(&rgb);
    ThumbFacts {
        dhash: Some(crate::scanner::compute_dhash_from_image(img)),
        sha256: None,
        chat_confidence: crate::chat::detect_chat_screenshot(&rgb),
        text_score: crate::text_density::detect_text_density(&rgb),
        color_palette: (!colors.palette.is_empty()).then_some(colors.palette),
        color_buckets: (colors.buckets != 0).then_some(colors.buckets),
    }
}

/// Extract only the color palette and bucket bitmask from an in-memory image (used for videos
/// and fast startup color backfills).
pub fn color_facts_from_image(img: &DynamicImage) -> (Option<String>, Option<i32>) {
    let rgb = img.to_rgb8();
    let colors = crate::color::extract_color_facts(&rgb);
    (
        (!colors.palette.is_empty()).then_some(colors.palette),
        (colors.buckets != 0).then_some(colors.buckets),
    )
}

/// Extract color palette and bucket bitmask from a cached thumbnail file on disk.
pub fn read_color_facts(thumb: &Path) -> Option<crate::color::ColorFacts> {
    let img = image::open(thumb).ok()?;
    let rgb = img.to_rgb8();
    let facts = crate::color::extract_color_facts(&rgb);
    (!facts.palette.is_empty() && facts.buckets != 0).then_some(facts)
}

/// Single-pass thumbnail creation + visual analysis: reads & decodes the original image ONCE,
/// hashes its raw bytes in memory (`sha256`, zero extra disk I/O when `need_sha256` is true),
/// saves the `Sm` JPEG thumbnail, and computes dHash, chat-screenshot confidence, text density,
/// and color swatches directly from the in-memory pixels (no second decode or disk re-read).
pub fn ensure_thumbnail_with_facts(
    cache_dir: &Path,
    media_id: &str,
    src_path: &Path,
    media_type: &str,
    format: &str,
    width: i32,
    height: i32,
    need_sha256: bool,
    custom_ffmpeg: Option<&str>,
) -> (bool, ThumbFacts) {
    let out_path = thumb_path(cache_dir, media_id, ThumbSize::Sm);
    if out_path.is_file() {
        let facts = if media_type == "image" {
            read_thumb_facts_with_tall_fallback(cache_dir, media_id, &out_path, Some(src_path), format, custom_ffmpeg)
        } else if media_type == "video" {
            read_color_facts(&out_path)
                .map(|c| ThumbFacts {
                    color_palette: Some(c.palette),
                    color_buckets: Some(c.buckets),
                    ..Default::default()
                })
                .unwrap_or_default()
        } else {
            ThumbFacts::default()
        };
        return (true, facts);
    }
    if media_type == "audio" {
        return (false, ThumbFacts::default());
    }
    if media_type == "video" {
        let Ok(img) = crate::video::frame_at(src_path, custom_ffmpeg, ThumbSize::Sm.max_dim(), 500) else {
            return (false, ThumbFacts::default());
        };
        let ok = save_thumbnail_from_image(cache_dir, media_id, &img, ThumbSize::Sm).is_ok();
        let (color_palette, color_buckets) = if ok {
            color_facts_from_image(&img)
        } else {
            (None, None)
        };
        return (
            ok,
            ThumbFacts {
                color_palette,
                color_buckets,
                ..Default::default()
            },
        );
    }
    // Tall scrolling screenshots shrink too narrow at 360px long edge; decode at 1400px once so
    // both chat-layout and text-density analysis have sharp glyph strokes.
    let tall = width > 0 && i64::from(height) * 100 >= i64::from(width) * 260;
    let min_dim = if tall { 1400 } else { ThumbSize::Sm.max_dim() };

    let (img, sha256) = if !matches!(format, "heic" | "raw") {
        let Ok(bytes) = std::fs::read(src_path) else {
            return (false, ThumbFacts::default());
        };
        let sha = (need_sha256 && !bytes.is_empty()).then(|| crate::scanner::sha256_hex(&bytes));
        let Ok(img) = decode_bytes(&bytes, min_dim) else {
            return (false, ThumbFacts::default());
        };
        (img, sha)
    } else {
        let Ok(img) = decode_image_for(src_path, format, cache_dir, custom_ffmpeg, min_dim) else {
            return (false, ThumbFacts::default());
        };
        (img, None)
    };

    let ok = save_thumbnail_from_image(cache_dir, media_id, &img, ThumbSize::Sm).is_ok();
    let analysis_img = if tall {
        img
    } else {
        fast_resize_fit(&img, ThumbSize::Sm.max_dim())
    };
    let mut facts = facts_from_image(&analysis_img);
    facts.sha256 = sha256;
    (ok, facts)
}

pub fn read_thumb_facts(thumb: &Path) -> ThumbFacts {
    let Ok(img) = image::open(thumb) else { return ThumbFacts::default() };
    facts_from_image(&img)
}

/// Inspect a cached thumbnail, falling back to `Md`/`Lg` or a scaled decode when an ultra-tall
/// scrolling screenshot (`height / width > 2.6`) was shrunk too narrow in `Sm` (`width < 100`).
pub fn read_thumb_facts_with_tall_fallback(
    cache_dir: &Path,
    media_id: &str,
    sm_thumb: &Path,
    src_path: Option<&Path>,
    format: &str,
    custom_ffmpeg: Option<&str>,
) -> ThumbFacts {
    let Ok(img) = image::open(sm_thumb) else { return ThumbFacts::default() };
    let dhash = Some(crate::scanner::compute_dhash_from_image(&img));
    let rgb = img.to_rgb8();
    let colors = crate::color::extract_color_facts(&rgb);
    let mut conf = crate::chat::detect_chat_screenshot(&rgb);
    let mut text_score = crate::text_density::detect_text_density(&rgb);
    if rgb.width() < 110 && rgb.height() >= 250 {
        let mut upgraded = false;
        for size in [ThumbSize::Md, ThumbSize::Lg] {
            let p = thumb_path(cache_dir, media_id, size);
            if p.is_file() {
                if let Ok(hi) = image::open(&p) {
                    let hi_rgb = hi.to_rgb8();
                    if hi_rgb.width() >= 110 {
                        conf = conf.max(crate::chat::detect_chat_screenshot(&hi_rgb));
                        text_score = text_score.max(crate::text_density::detect_text_density(&hi_rgb));
                        upgraded = true;
                        break;
                    }
                }
            }
        }
        if !upgraded {
            if let Some(src) = src_path.filter(|p| p.is_file()) {
                if let Ok(hi) = decode_image_for(src, format, cache_dir, custom_ffmpeg, 1400) {
                    let hi_rgb = hi.to_rgb8();
                    conf = conf.max(crate::chat::detect_chat_screenshot(&hi_rgb));
                    text_score = text_score.max(crate::text_density::detect_text_density(&hi_rgb));
                }
            }
        }
    }
    ThumbFacts {
        dhash,
        sha256: None,
        chat_confidence: conf,
        text_score,
        color_palette: (!colors.palette.is_empty()).then_some(colors.palette),
        color_buckets: (colors.buckets != 0).then_some(colors.buckets),
    }
}

/// Remove cached thumbnails of a file whose content changed.
pub fn forget_thumbs(cache_dir: &Path, media_id: &str) {
    for size in [ThumbSize::Sm, ThumbSize::Md, ThumbSize::Lg] {
        let _ = std::fs::remove_file(thumb_path(cache_dir, media_id, size));
    }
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
    let img = decode_image_for(src_path, format, cache_dir, custom_ffmpeg, PREVIEW_DIM)?;
    let resized = fast_resize_fit(&img, PREVIEW_DIM);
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

#[cfg(test)]
mod tests {
    use super::*;

    fn jpeg(w: u32, h: u32) -> Vec<u8> {
        let img = image::RgbImage::from_fn(w, h, |x, y| image::Rgb([(x / 8) as u8, (y / 8) as u8, ((x + y) / 16) as u8]));
        let mut out = std::io::Cursor::new(Vec::new());
        img.write_to(&mut out, ImageFormat::Jpeg).unwrap();
        out.into_inner()
    }

    #[test]
    fn scaled_jpeg_covers_the_thumbnail_and_matches_a_full_decode() {
        let bytes = jpeg(4000, 3000);
        let t = std::time::Instant::now();
        let small = decode_bytes(&bytes, 360).unwrap();
        let fast = t.elapsed();
        let t = std::time::Instant::now();
        let full = decode_bytes(&bytes, u32::MAX).unwrap();
        println!("12 MP JPEG: scaled {fast:?}, full {:?}", t.elapsed());
        assert!(small.width() >= 360 && small.width() < 1000, "{}", small.width());
        let (a, b) = (fast_resize_fit(&small, 360).to_rgb8(), fast_resize_fit(&full, 360).to_rgb8());
        assert_eq!(a.dimensions(), b.dimensions());
        let diff: u64 = a.as_raw().iter().zip(b.as_raw()).map(|(x, y)| u64::from(x.abs_diff(*y))).sum();
        assert!(diff / (a.as_raw().len() as u64) < 4);
    }

    #[test]
    fn broken_jpeg_is_an_error_not_a_crash() {
        let mut bytes = jpeg(200, 200);
        bytes.truncate(30);
        assert!(decode_bytes(&bytes, 360).is_err());
    }

    #[test]
    fn thumb_facts_uses_layout_chat_detector() {
        let blank = image::RgbImage::from_pixel(166, 360, image::Rgb([237, 237, 237]));
        assert_eq!(crate::chat::detect_chat_screenshot(&blank), crate::chat::ChatConfidence::None);
    }
}

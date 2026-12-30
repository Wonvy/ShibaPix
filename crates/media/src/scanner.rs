use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

use chrono::{NaiveDateTime, TimeZone, Utc};
use exif::{In, Tag, Value};
use sha2::{Digest, Sha256};
use shibapix_store::MediaItem;
use uuid::Uuid;
use walkdir::{DirEntry, WalkDir};

use crate::resolve_binary;
use crate::thumbs::{ThumbSize, apply_orientation, save_thumbnail_from_image};

const IGNORED_DIRS: &[&str] = &[
    "@eaDir",
    "#recycle",
    ".Trash",
    ".Trashes",
    "$RECYCLE.BIN",
    "System Volume Information",
    ".git",
    "node_modules",
    ".shibapix_compressed",
];

pub fn classify_extension(ext: &str) -> Option<(&'static str, &'static str, &'static str)> {
    match ext.to_ascii_lowercase().as_str() {
        "jpg" | "jpeg" => Some(("image", "jpeg", "image/jpeg")),
        "png" => Some(("image", "png", "image/png")),
        "heic" | "heif" => Some(("image", "heic", "image/heic")),
        "webp" => Some(("image", "webp", "image/webp")),
        "gif" => Some(("image", "gif", "image/gif")),
        "bmp" => Some(("image", "bmp", "image/bmp")),
        "tif" | "tiff" => Some(("image", "tiff", "image/tiff")),
        "avif" => Some(("image", "avif", "image/avif")),
        "dng" | "cr2" | "cr3" | "nef" | "arw" | "raf" | "orf" | "rw2" => {
            Some(("image", "raw", "image/x-raw"))
        }
        "mp4" | "m4v" => Some(("video", "mp4", "video/mp4")),
        "mov" => Some(("video", "mov", "video/quicktime")),
        "mkv" => Some(("video", "mkv", "video/x-matroska")),
        "webm" => Some(("video", "webm", "video/webm")),
        "avi" => Some(("video", "avi", "video/x-msvideo")),
        "3gp" => Some(("video", "3gp", "video/3gpp")),
        "mts" | "m2ts" => Some(("video", "mts", "video/mp2t")),
        _ => None,
    }
}

fn is_not_ignored(entry: &DirEntry) -> bool {
    if entry.depth() == 0 {
        return true;
    }
    let name = entry.file_name().to_string_lossy();
    if name.starts_with('.') {
        return false;
    }
    if entry.file_type().is_dir() && IGNORED_DIRS.iter().any(|d| d.eq_ignore_ascii_case(&name)) {
        return false;
    }
    true
}

/// Discover all media files under `root` in read-only reference mode.
pub fn discover_files(root: &Path) -> Vec<PathBuf> {
    WalkDir::new(root)
        .follow_links(false)
        .into_iter()
        .filter_entry(is_not_ignored)
        .filter_map(|e| e.ok())
        .filter(|e| e.file_type().is_file())
        .filter(|e| {
            e.path()
                .extension()
                .and_then(|s| s.to_str())
                .and_then(classify_extension)
                .is_some()
        })
        .map(|e| e.into_path())
        .collect()
}

#[derive(Default)]
struct ExifInfo {
    taken_at: Option<i64>,
    camera_make: Option<String>,
    camera_model: Option<String>,
    lens_model: Option<String>,
    iso: Option<i32>,
    aperture: Option<String>,
    shutter_speed: Option<String>,
    focal_length: Option<String>,
    gps_lat: Option<f64>,
    gps_lon: Option<f64>,
    orientation: u32,
}

fn parse_exif(path: &Path) -> ExifInfo {
    let mut info = ExifInfo::default();
    let Ok(file) = File::open(path) else {
        return info;
    };
    let mut reader = BufReader::new(file);
    let Ok(exif) = exif::Reader::new().read_from_container(&mut reader) else {
        return info;
    };

    let get_str = |tag: Tag| -> Option<String> {
        exif.get_field(tag, In::PRIMARY).map(|f| {
            f.display_value()
                .to_string()
                .trim_matches('"')
                .trim()
                .to_string()
        })
    };

    if let Some(dt_str) = get_str(Tag::DateTimeOriginal)
        .or_else(|| get_str(Tag::DateTimeDigitized))
        .or_else(|| get_str(Tag::DateTime))
    {
        if let Some(ts) = parse_exif_datetime(&dt_str) {
            info.taken_at = Some(ts);
        }
    }

    info.camera_make = get_str(Tag::Make).filter(|s| !s.is_empty());
    info.camera_model = get_str(Tag::Model).filter(|s| !s.is_empty());
    info.lens_model = get_str(Tag::LensModel).filter(|s| !s.is_empty());

    if let Some(field) = exif.get_field(Tag::PhotographicSensitivity, In::PRIMARY) {
        if let Some(v) = field.value.get_uint(0) {
            info.iso = Some(v as i32);
        }
    }

    if let Some(field) = exif.get_field(Tag::FNumber, In::PRIMARY) {
        if let Value::Rational(ref v) = field.value {
            if let Some(r) = v.first() {
                if r.denom > 0 {
                    let fval = r.num as f64 / r.denom as f64;
                    info.aperture = Some(format!("f/{fval:.1}"));
                }
            }
        }
    }

    if let Some(field) = exif.get_field(Tag::ExposureTime, In::PRIMARY) {
        if let Value::Rational(ref v) = field.value {
            if let Some(r) = v.first() {
                if r.denom > 0 && r.num > 0 {
                    if r.num < r.denom {
                        let inv = (r.denom as f64 / r.num as f64).round() as u64;
                        info.shutter_speed = Some(format!("1/{inv}s"));
                    } else {
                        let sec = r.num as f64 / r.denom as f64;
                        info.shutter_speed = Some(format!("{sec:.1}s"));
                    }
                }
            }
        }
    }

    if let Some(field) = exif.get_field(Tag::FocalLength, In::PRIMARY) {
        if let Value::Rational(ref v) = field.value {
            if let Some(r) = v.first() {
                if r.denom > 0 {
                    let mm = r.num as f64 / r.denom as f64;
                    info.focal_length = Some(format!("{mm:.0}mm"));
                }
            }
        }
    }

    if let Some(field) = exif.get_field(Tag::Orientation, In::PRIMARY) {
        if let Some(o) = field.value.get_uint(0) {
            info.orientation = o;
        }
    }

    info.gps_lat = parse_gps(&exif, Tag::GPSLatitude, Tag::GPSLatitudeRef);
    info.gps_lon = parse_gps(&exif, Tag::GPSLongitude, Tag::GPSLongitudeRef);

    info
}

fn parse_gps(exif: &exif::Exif, coord_tag: Tag, ref_tag: Tag) -> Option<f64> {
    let field = exif.get_field(coord_tag, In::PRIMARY)?;
    let Value::Rational(ref vals) = field.value else {
        return None;
    };
    if vals.len() < 3 {
        return None;
    }
    let to_f = |r: &exif::Rational| {
        if r.denom == 0 {
            0.0
        } else {
            r.num as f64 / r.denom as f64
        }
    };
    let mut deg = to_f(&vals[0]) + to_f(&vals[1]) / 60.0 + to_f(&vals[2]) / 3600.0;
    if let Some(r) = exif.get_field(ref_tag, In::PRIMARY) {
        let s = r.display_value().to_string();
        if s.contains('S') || s.contains('W') {
            deg = -deg;
        }
    }
    Some(deg)
}

fn parse_exif_datetime(raw: &str) -> Option<i64> {
    // Handles both "YYYY:MM:DD HH:MM:SS" and "YYYY-MM-DD HH:MM:SS"
    let normalized = raw.trim().replace('/', "-");
    let parts: Vec<&str> = normalized.split_whitespace().collect();
    if parts.len() < 2 {
        return None;
    }
    let date = parts[0].replace(':', "-");
    let time = parts[1];
    let combined = format!("{date} {time}");
    let naive = NaiveDateTime::parse_from_str(&combined, "%Y-%m-%d %H:%M:%S").ok()?;
    Some(
        chrono::Local
            .from_local_datetime(&naive)
            .single()
            .map(|dt| dt.timestamp())
            .unwrap_or_else(|| Utc.from_utc_datetime(&naive).timestamp()),
    )
}

#[derive(Default)]
struct VideoMeta {
    width: i32,
    height: i32,
    duration_ms: Option<i64>,
    video_codec: Option<String>,
    audio_codec: Option<String>,
    bitrate: Option<i64>,
    taken_at: Option<i64>,
}

fn probe_video(path: &Path, custom_ffmpeg: Option<&str>) -> VideoMeta {
    let mut meta = VideoMeta::default();
    let ffprobe = custom_ffmpeg
        .and_then(|p| Path::new(p).parent())
        .map(|d| d.join(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" }))
        .filter(|p| p.is_file())
        .or_else(|| resolve_binary(None, "ffprobe"));
    let Some(bin) = ffprobe else {
        return meta;
    };

    let Ok(out) = std::process::Command::new(bin)
        .args([
            "-v",
            "quiet",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
        ])
        .arg(path)
        .output()
    else {
        return meta;
    };
    if !out.status.success() {
        return meta;
    }
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return meta;
    };

    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
        for s in streams {
            match s.get("codec_type").and_then(|v| v.as_str()) {
                Some("video") if meta.width == 0 => {
                    meta.width = s.get("width").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                    meta.height = s.get("height").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
                    meta.video_codec = s
                        .get("codec_name")
                        .and_then(|v| v.as_str())
                        .map(|v| v.to_uppercase());
                }
                Some("audio") if meta.audio_codec.is_none() => {
                    meta.audio_codec = s
                        .get("codec_name")
                        .and_then(|v| v.as_str())
                        .map(|v| v.to_uppercase());
                }
                _ => {}
            }
        }
    }

    if let Some(fmt) = json.get("format") {
        if let Some(dur) = fmt
            .get("duration")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<f64>().ok())
        {
            meta.duration_ms = Some((dur * 1000.0) as i64);
        }
        if let Some(br) = fmt
            .get("bit_rate")
            .and_then(|v| v.as_str())
            .and_then(|s| s.parse::<i64>().ok())
        {
            meta.bitrate = Some(br);
        }
        if let Some(ct) = fmt
            .get("tags")
            .and_then(|t| t.get("creation_time"))
            .and_then(|v| v.as_str())
        {
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(ct) {
                meta.taken_at = Some(dt.timestamp());
            }
        }
    }

    meta
}

/// Compute SHA-256 hex digest of a file (streaming 64KB chunks).
pub fn compute_sha256(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65_536];
    loop {
        let n = file.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(hex::encode(hasher.finalize()))
}

/// Compute 64-bit difference hash (dHash) of a decoded image for visual similarity detection.
pub fn compute_dhash_from_image(img: &image::DynamicImage) -> String {
    let gray = img
        .resize_exact(9, 8, image::imageops::FilterType::Triangle)
        .to_luma8();
    let mut hash: u64 = 0;
    for y in 0..8 {
        for x in 0..8 {
            let left = gray.get_pixel(x, y)[0];
            let right = gray.get_pixel(x + 1, y)[0];
            if left > right {
                hash |= 1u64 << (y * 8 + x);
            }
        }
    }
    format!("{hash:016x}")
}

/// Inspect a single media file on disk and produce a `MediaItem` record.
/// If `thumb_cache_dir` is provided, generates the `sm` (360px) thumbnail in the exact same single read
/// to prevent reading the original HDD/NAS file a second time when browsing!
pub fn inspect_file(
    storage_id: &str,
    root: &Path,
    path: &Path,
    custom_ffmpeg: Option<&str>,
    compute_hashes: bool,
    thumb_cache_dir: Option<&Path>,
) -> Option<MediaItem> {
    let ext = path.extension()?.to_str()?;
    let (media_type, format, mime_type) = classify_extension(ext)?;
    let meta = std::fs::metadata(path).ok()?;
    let size_bytes = meta.len() as i64;
    let modified_at = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or_else(|| Utc::now().timestamp());

    let rel_path = path
        .strip_prefix(root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/");
    let abs_path = path.to_string_lossy().to_string();
    let file_name = path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| rel_path.clone());

    let id = Uuid::new_v4().to_string();
    let mut width = 0i32;
    let mut height = 0i32;
    let mut duration_ms = None;
    let mut taken_at = modified_at;
    let mut exif_info = ExifInfo::default();
    let mut video_codec = None;
    let mut audio_codec = None;
    let mut bitrate = None;
    let mut dhash = None;
    let mut thumb_ready = false;

    if media_type == "image" {
        exif_info = parse_exif(path);
        if let Some(ts) = exif_info.taken_at {
            taken_at = ts;
        }
        if let Ok(dim) = imagesize::size(path) {
            width = dim.width as i32;
            height = dim.height as i32;
            if matches!(exif_info.orientation, 5 | 6 | 7 | 8) {
                std::mem::swap(&mut width, &mut height);
            }
        }
        if compute_hashes && !matches!(format, "heic" | "raw") {
            if let Ok(img) = image::open(path) {
                let upright = apply_orientation(img, exif_info.orientation);
                if width == 0 || height == 0 {
                    width = upright.width() as i32;
                    height = upright.height() as i32;
                }
                dhash = Some(compute_dhash_from_image(&upright));
                // Single-pass thumbnail creation: avoids a 2nd read of the HDD / NAS!
                if let Some(cache_dir) = thumb_cache_dir {
                    if save_thumbnail_from_image(cache_dir, &id, &upright, ThumbSize::Sm).is_ok() {
                        thumb_ready = true;
                    }
                }
            }
        }
    } else {
        let vm = probe_video(path, custom_ffmpeg);
        width = vm.width;
        height = vm.height;
        duration_ms = vm.duration_ms;
        video_codec = vm.video_codec;
        audio_codec = vm.audio_codec;
        bitrate = vm.bitrate;
        if let Some(ts) = vm.taken_at {
            taken_at = ts;
        }
    }

    let sha256 = if compute_hashes && size_bytes < 512 * 1024 * 1024 {
        compute_sha256(path)
    } else {
        None
    };

    Some(MediaItem {
        id,
        storage_id: storage_id.to_string(),
        rel_path,
        abs_path,
        file_name,
        media_type: media_type.to_string(),
        format: format.to_string(),
        mime_type: mime_type.to_string(),
        size_bytes,
        width,
        height,
        duration_ms,
        taken_at,
        modified_at,
        created_at: Utc::now().timestamp(),
        camera_make: exif_info.camera_make,
        camera_model: exif_info.camera_model,
        lens_model: exif_info.lens_model,
        iso: exif_info.iso,
        aperture: exif_info.aperture,
        shutter_speed: exif_info.shutter_speed,
        focal_length: exif_info.focal_length,
        gps_lat: exif_info.gps_lat,
        gps_lon: exif_info.gps_lon,
        video_codec,
        audio_codec,
        bitrate,
        sha256,
        dhash,
        is_favorite: false,
        rating: 0,
        thumb_ready,
        faces_scanned: false,
        compressed_path: None,
        compressed_size: None,
        original_cleaned: false,
    })
}

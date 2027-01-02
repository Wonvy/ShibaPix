use std::fs::File;
use std::io::{BufReader, Cursor, Read};
use std::path::Path;
use std::time::UNIX_EPOCH;

use chrono::{NaiveDateTime, TimeZone, Utc};
use exif::{In, Tag, Value};
use sha2::{Digest, Sha256};
use shibapix_store::{FoundFile, MetaUpdate, PendingFile, classify_source};
use uuid::Uuid;
use walkdir::{DirEntry, WalkDir};

use crate::live::says_motion_photo;
use crate::raw::RawFile;
use crate::resolve_binary;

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
        "dng" | "cr2" | "cr3" | "nef" | "nrw" | "arw" | "sr2" | "srf" | "raf" | "orf" | "rw2" | "rwl" | "pef"
        | "srw" | "x3f" | "3fr" | "iiq" | "erf" | "gpr" => Some(("image", "raw", "image/x-raw")),
        "mp4" | "m4v" => Some(("video", "mp4", "video/mp4")),
        "mov" => Some(("video", "mov", "video/quicktime")),
        "mkv" => Some(("video", "mkv", "video/x-matroska")),
        "webm" => Some(("video", "webm", "video/webm")),
        "avi" => Some(("video", "avi", "video/x-msvideo")),
        "3gp" => Some(("video", "3gp", "video/3gpp")),
        "mts" | "m2ts" => Some(("video", "mts", "video/mp2t")),
        "mp3" => Some(("audio", "mp3", "audio/mpeg")),
        "m4a" | "m4b" => Some(("audio", "m4a", "audio/mp4")),
        "aac" => Some(("audio", "aac", "audio/aac")),
        "wav" => Some(("audio", "wav", "audio/wav")),
        "flac" => Some(("audio", "flac", "audio/flac")),
        "ogg" | "oga" => Some(("audio", "ogg", "audio/ogg")),
        "opus" => Some(("audio", "opus", "audio/ogg")),
        "amr" => Some(("audio", "amr", "audio/amr")),
        "wma" => Some(("audio", "wma", "audio/x-ms-wma")),
        "aif" | "aiff" => Some(("audio", "aiff", "audio/aiff")),
        "caf" => Some(("audio", "caf", "audio/x-caf")),
        "mka" => Some(("audio", "mka", "audio/x-matroska")),
        "3ga" => Some(("audio", "3ga", "audio/3gpp")),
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

/// What a directory walk found besides the files themselves.
#[derive(Debug, Default)]
pub struct WalkReport {
    /// Relative folders that could not be read (e.g. the NAS dropped out). Their contents are
    /// unknown, not gone.
    pub unreadable: Vec<String>,
}

fn rel_path_of(root: &Path, path: &Path) -> String {
    path.strip_prefix(root).unwrap_or(path).to_string_lossy().replace('\\', "/")
}

/// Walk `root` and hand over every media file. Only directory listings are read, never file contents,
/// so on Windows this needs no extra network round trip per file.
pub fn discover_files(root: &Path, mut on_file: impl FnMut(FoundFile)) -> std::io::Result<WalkReport> {
    // Fail loudly when the root is offline instead of reporting an empty library.
    std::fs::read_dir(root)?;
    let mut report = WalkReport::default();
    for entry in WalkDir::new(root).follow_links(false).into_iter().filter_entry(is_not_ignored) {
        let entry = match entry {
            Ok(e) => e,
            Err(e) => {
                report.unreadable.push(e.path().map_or(String::new(), |p| rel_path_of(root, p)));
                continue;
            }
        };
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        let Some((media_type, format, mime_type)) =
            path.extension().and_then(|s| s.to_str()).and_then(classify_extension)
        else {
            continue;
        };
        let rel_path = rel_path_of(root, path);
        let Ok(meta) = entry.metadata() else {
            report.unreadable.push(rel_path);
            continue;
        };
        on_file(found_file(rel_path, path, (media_type, format, mime_type), &meta));
    }
    Ok(report)
}

/// A single file of a storage, if it is one the library shows.
pub fn look_at_file(root: &Path, path: &Path) -> Option<FoundFile> {
    let class = path.extension().and_then(|s| s.to_str()).and_then(classify_extension)?;
    Some(found_file(rel_path_of(root, path), path, class, &path.metadata().ok()?))
}

fn found_file(
    rel_path: String,
    path: &Path,
    (media_type, format, mime_type): (&'static str, &'static str, &'static str),
    meta: &std::fs::Metadata,
) -> FoundFile {
    FoundFile {
        id: Uuid::new_v4().to_string(),
        abs_path: path.to_string_lossy().to_string(),
        file_name: path.file_name().unwrap_or_default().to_string_lossy().to_string(),
        rel_path,
        media_type,
        format,
        mime_type,
        size_bytes: meta.len() as i64,
        modified_at: meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_secs() as i64),
    }
}

/// Bytes read from the start of an image for its metadata; enough for nearly every camera file.
pub(crate) const HEAD_BYTES: u64 = 256 * 1024;
/// Prefix size hashed for every file during initial scan so exact-duplicate pre-filtering needs
/// zero disk reads later.
pub const HEAD_HASH_BYTES: usize = 64 * 1024;

/// Hex-encoded SHA-256 digest of an in-memory byte slice.
pub fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Read the first 64 KB of a file and return `(head_hash, full_sha256_if_complete)`.
/// When the file is `<= 64 KB`, both digests are identical and computed in a single read.
pub fn compute_head_hash(path: &Path) -> Option<(String, Option<String>)> {
    let file = File::open(path).ok()?;
    let mut buf = Vec::with_capacity((HEAD_HASH_BYTES + 1).min(65_537));
    file.take((HEAD_HASH_BYTES + 1) as u64).read_to_end(&mut buf).ok()?;
    if buf.is_empty() {
        return None;
    }
    let head = sha256_hex(&buf[..buf.len().min(HEAD_HASH_BYTES)]);
    let full = (buf.len() <= HEAD_HASH_BYTES).then(|| head.clone());
    Some((head, full))
}

fn read_head(path: &Path, max: u64) -> std::io::Result<Vec<u8>> {
    let file = File::open(path)?;
    let mut head = Vec::with_capacity(max as usize);
    file.take(max).read_to_end(&mut head)?;
    Ok(head)
}

/// Parse EXIF from the first part of the file, reading further only if it was cut off there.
pub(crate) fn read_exif(path: &Path, format: &str, head: &[u8]) -> Option<exif::Exif> {
    if format == "raw" {
        return RawFile::open(path)?.exif();
    }
    let parse = |bytes: &[u8]| exif::Reader::new().read_from_container(&mut Cursor::new(bytes));
    let cut_off = |e: &exif::Error| match e {
        exif::Error::Io(_) => true,
        exif::Error::InvalidFormat(m) => *m != "Unknown image format",
        _ => false,
    };
    match parse(head) {
        Ok(exif) => return Some(exif),
        Err(e) if (head.len() as u64) < HEAD_BYTES || !cut_off(&e) => return None,
        Err(_) => {}
    }
    exif::Reader::new().read_from_container(&mut BufReader::new(File::open(path).ok()?)).ok()
}

/// When a picture was taken, if the file says so.
pub fn picture_date(path: &Path, format: &str) -> Option<i64> {
    parse_exif(&read_exif(path, format, &read_head(path, HEAD_BYTES).ok()?)?).taken_at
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

fn parse_exif(exif: &exif::Exif) -> ExifInfo {
    let mut info = ExifInfo::default();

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

    let lat = parse_gps(exif, Tag::GPSLatitude, Tag::GPSLatitudeRef);
    let lon = parse_gps(exif, Tag::GPSLongitude, Tag::GPSLongitudeRef);
    // Reject out-of-range values and Null Island (0, 0) written by cameras/drones without GPS lock.
    if let (Some(lat), Some(lon)) = (lat, lon) {
        if lat.is_finite()
            && lon.is_finite()
            && (-90.0..=90.0).contains(&lat)
            && (-180.0..=180.0).contains(&lon)
            && !(lat.abs() < 1e-5 && lon.abs() < 1e-5)
        {
            info.gps_lat = Some(lat);
            info.gps_lon = Some(lon);
        }
    }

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
pub(crate) struct VideoMeta {
    width: i32,
    height: i32,
    pub(crate) duration_ms: Option<i64>,
    video_codec: Option<String>,
    audio_codec: Option<String>,
    bitrate: Option<i64>,
    taken_at: Option<i64>,
    gps_lat: Option<f64>,
    gps_lon: Option<f64>,
}

/// Parse QuickTime / MP4 ISO 6709 location strings like `"+24.4798+118.0894+012.3/"` or `"+35.6812-139.7671/"`.
pub(crate) fn parse_iso6709_full(raw: &str) -> Option<(f64, f64, Option<f64>)> {
    let s = raw.trim().trim_end_matches('/');
    if s.len() < 4 || !matches!(s.as_bytes()[0], b'+' | b'-') {
        return None;
    }
    let bytes = s.as_bytes();
    let second = (1..bytes.len()).find(|&i| matches!(bytes[i], b'+' | b'-'))?;
    let third = ((second + 1)..bytes.len())
        .find(|&i| matches!(bytes[i], b'+' | b'-'))
        .unwrap_or(bytes.len());
    let lat: f64 = s[..second].parse().ok()?;
    let lon: f64 = s[second..third].parse().ok()?;
    let alt = if third < bytes.len() {
        let rest = &s[third..];
        let end = rest
            .find(|c: char| c.is_ascii_alphabetic())
            .unwrap_or(rest.len());
        rest[..end]
            .parse::<f64>()
            .ok()
            .filter(|a| a.is_finite() && (-1500.0..=100_000.0).contains(a))
    } else {
        None
    };
    if lat.is_finite()
        && lon.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon)
        && !(lat.abs() < 1e-5 && lon.abs() < 1e-5)
    {
        Some((lat, lon, alt))
    } else {
        None
    }
}

fn parse_iso6709(raw: &str) -> Option<(f64, f64)> {
    parse_iso6709_full(raw).map(|(lat, lon, _)| (lat, lon))
}

pub(crate) fn probe_video(path: &Path, custom_ffmpeg: Option<&str>) -> VideoMeta {
    let mut meta = VideoMeta::default();
    let ffprobe = custom_ffmpeg
        .and_then(|p| Path::new(p).parent())
        .map(|d| d.join(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" }))
        .filter(|p| p.is_file())
        .or_else(|| resolve_binary(None, "ffprobe"));
    let Some(bin) = ffprobe else {
        return meta;
    };

    let Ok(out) = crate::tool_command(bin)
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
        if let Some(tags) = fmt.get("tags") {
            let ct = tags
                .get("creation_time")
                .or_else(|| tags.get("date"))
                .or_else(|| tags.get("DATE"))
                .and_then(|v| v.as_str());
            if let Some(ct) = ct {
                if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(ct) {
                    meta.taken_at = Some(dt.timestamp());
                } else if let Some(ts) = parse_exif_datetime(ct) {
                    meta.taken_at = Some(ts);
                }
            }
            let loc_str = tags
                .get("location")
                .or_else(|| tags.get("location-eng"))
                .or_else(|| tags.get("com.apple.quicktime.location.ISO6709"))
                .and_then(|v| v.as_str());
            if let Some((lat, lon)) = loc_str.and_then(parse_iso6709) {
                meta.gps_lat = Some(lat);
                meta.gps_lon = Some(lon);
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

/// Read duration (in ms) from an ISO-BMFF / QuickTime `.mov` / `.mp4` `moov -> mvhd` box
/// without requiring FFmpeg or OS video codecs.
pub fn probe_bmff_duration_ms(path: &Path) -> Option<i64> {
    use std::io::{Seek, SeekFrom};
    let mut f = File::open(path).ok()?;
    let file_len = f.metadata().ok()?.len();

    fn next_box(f: &mut File, limit: u64) -> Option<([u8; 4], u64, u64)> {
        let pos = f.stream_position().ok()?;
        if pos + 8 > limit {
            return None;
        }
        let mut hdr = [0u8; 8];
        f.read_exact(&mut hdr).ok()?;
        let size32 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]) as u64;
        let kind = [hdr[4], hdr[5], hdr[6], hdr[7]];
        let (header_len, total_size) = match size32 {
            0 => (8u64, limit.saturating_sub(pos)),
            1 => {
                if pos + 16 > limit {
                    return None;
                }
                let mut ext = [0u8; 8];
                f.read_exact(&mut ext).ok()?;
                (16u64, u64::from_be_bytes(ext))
            }
            n if n >= 8 => (8u64, n),
            _ => return None,
        };
        let end = pos.checked_add(total_size)?.min(limit);
        let payload_start = pos + header_len;
        if payload_start > end {
            return None;
        }
        Some((kind, payload_start, end))
    }

    for _ in 0..256 {
        let Some((kind, _payload_start, end)) = next_box(&mut f, file_len) else {
            break;
        };
        if &kind == b"moov" {
            for _ in 0..256 {
                let Some((child, child_payload, child_end)) = next_box(&mut f, end) else {
                    break;
                };
                if &child == b"mvhd" {
                    let avail = (child_end - child_payload).min(64) as usize;
                    if avail < 20 {
                        return None;
                    }
                    let mut buf = vec![0u8; avail];
                    f.read_exact(&mut buf).ok()?;
                    let version = buf[0];
                    let (timescale, duration) = if version == 0 && buf.len() >= 20 {
                        let ts = u32::from_be_bytes(buf[12..16].try_into().ok()?) as u64;
                        let dur = u32::from_be_bytes(buf[16..20].try_into().ok()?) as u64;
                        (ts, dur)
                    } else if version == 1 && buf.len() >= 32 {
                        let ts = u32::from_be_bytes(buf[20..24].try_into().ok()?) as u64;
                        let dur = u64::from_be_bytes(buf[24..32].try_into().ok()?);
                        (ts, dur)
                    } else {
                        return None;
                    };
                    if timescale == 0 || duration == 0 {
                        return None;
                    }
                    let ms = (u128::from(duration) * 1000) / u128::from(timescale);
                    return i64::try_from(ms).ok().filter(|&v| v > 0);
                }
                if f.seek(SeekFrom::Start(child_end)).is_err() {
                    break;
                }
            }
            return None;
        }
        if f.seek(SeekFrom::Start(end)).is_err() {
            break;
        }
    }
    None
}

/// Read duration and bitrate from a standard RIFF WAVE header without needing external tools.
fn probe_wav_header(path: &Path) -> Option<(i64, i64)> {
    use std::io::{Seek, SeekFrom};
    let mut f = File::open(path).ok()?;
    let mut riff = [0u8; 12];
    f.read_exact(&mut riff).ok()?;
    if &riff[0..4] != b"RIFF" || &riff[8..12] != b"WAVE" {
        return None;
    }
    let mut byte_rate: Option<u32> = None;
    let mut data_size: Option<u32> = None;
    let mut hdr = [0u8; 8];
    for _ in 0..64 {
        if f.read_exact(&mut hdr).is_err() {
            break;
        }
        let id = &hdr[0..4];
        let size = u32::from_le_bytes(hdr[4..8].try_into().ok()?);
        if id == b"fmt " && size >= 12 {
            let mut fmt_buf = [0u8; 12];
            f.read_exact(&mut fmt_buf).ok()?;
            byte_rate = Some(u32::from_le_bytes(fmt_buf[8..12].try_into().ok()?));
            let remain = i64::from(size - 12) + i64::from(size & 1);
            if remain > 0 {
                f.seek(SeekFrom::Current(remain)).ok()?;
            }
        } else if id == b"data" {
            data_size = Some(size);
            if byte_rate.is_some() {
                break;
            }
            let skip = i64::from(size) + i64::from(size & 1);
            f.seek(SeekFrom::Current(skip)).ok()?;
        } else {
            let skip = i64::from(size) + i64::from(size & 1);
            f.seek(SeekFrom::Current(skip)).ok()?;
        }
        if byte_rate.is_some() && data_size.is_some() {
            break;
        }
    }
    let br = byte_rate.filter(|&b| b > 0)?;
    let ds = data_size.filter(|&d| d > 0)?;
    let duration_ms = ((u64::from(ds) * 1000) / u64::from(br)) as i64;
    Some((duration_ms, i64::from(br) * 8))
}

/// Read what the library shows about a file: dimensions, date, camera, position.
/// Fails only if the file cannot be opened, so the caller can tell a broken file from an offline NAS.
pub fn read_metadata(file: &PendingFile, custom_ffmpeg: Option<&str>) -> std::io::Result<MetaUpdate> {
    let path = Path::new(&file.abs_path);
    let mut out = MetaUpdate { id: file.id.clone(), taken_at: file.modified_at, ..Default::default() };

    if file.media_type == "image" {
        let head = read_head(path, HEAD_BYTES)?;
        if !head.is_empty() {
            let prefix_len = head.len().min(HEAD_HASH_BYTES);
            let head_hash = sha256_hex(&head[..prefix_len]);
            // If `read_to_end` finished strictly before `HEAD_BYTES`, we hold 100% of the file in RAM:
            // record full `sha256` right now with zero extra disk I/O.
            if (head.len() as u64) < HEAD_BYTES {
                out.sha256 = Some(if head.len() <= HEAD_HASH_BYTES {
                    head_hash.clone()
                } else {
                    sha256_hex(&head)
                });
            }
            out.head_hash = Some(head_hash);
        }
        let mut raw = if file.format == "raw" { RawFile::open(path) } else { None };
        let exif = match &raw {
            Some(raw) => raw.exif(),
            None => read_exif(path, &file.format, &head),
        };
        out.exif_json = Some(crate::exif_info::serialize_photo_info_with_head(exif.as_ref(), &head));
        let info = exif.map(|e| parse_exif(&e)).unwrap_or_default();
        if let Some(raw) = &mut raw {
            if let Some((w, h)) = raw.upright_size() {
                (out.width, out.height) = (w as i32, h as i32);
            }
        } else if let Some(dim) = imagesize::blob_size(&head).ok().or_else(|| {
            // Large embedded previews or colour profiles can push the dimensions past the head.
            (head.len() as u64 == HEAD_BYTES).then(|| imagesize::size(path).ok()).flatten()
        }) {
            out.width = dim.width as i32;
            out.height = dim.height as i32;
            if matches!(info.orientation, 5..=8) {
                std::mem::swap(&mut out.width, &mut out.height);
            }
        }
        out.taken_at = info.taken_at.unwrap_or(file.modified_at);
        out.embedded_clip = file.format == "jpeg" && says_motion_photo(&head);
        out.camera_make = info.camera_make;
        out.camera_model = info.camera_model;
        out.lens_model = info.lens_model;
        out.iso = info.iso;
        out.aperture = info.aperture;
        out.shutter_speed = info.shutter_speed;
        out.focal_length = info.focal_length;
        out.gps_lat = info.gps_lat;
        out.gps_lon = info.gps_lon;
    } else if file.media_type == "audio" {
        let head = read_head(path, (HEAD_HASH_BYTES + 1) as u64)?;
        if !head.is_empty() {
            let h = sha256_hex(&head[..head.len().min(HEAD_HASH_BYTES)]);
            if head.len() <= HEAD_HASH_BYTES {
                out.sha256 = Some(h.clone());
            }
            out.head_hash = Some(h);
        }
        out.exif_json = Some(String::new());
        let vm = probe_video(path, custom_ffmpeg);
        out.duration_ms = vm.duration_ms;
        out.audio_codec = vm.audio_codec;
        out.bitrate = vm.bitrate;
        out.taken_at = vm.taken_at.unwrap_or(file.modified_at);
        out.gps_lat = vm.gps_lat;
        out.gps_lon = vm.gps_lon;
        if out.duration_ms.is_none() {
            if let Some(facts) = crate::video::system_audio_facts(path) {
                out.duration_ms = Some(facts.duration_ms);
                if out.bitrate.is_none() {
                    out.bitrate = facts.bitrate;
                }
            }
        }
        if out.duration_ms.is_none() && file.format == "wav" {
            if let Some((dur_ms, br)) = probe_wav_header(path) {
                out.duration_ms = Some(dur_ms);
                if out.bitrate.is_none() {
                    out.bitrate = Some(br);
                }
                if out.audio_codec.is_none() {
                    out.audio_codec = Some("PCM".into());
                }
            }
        }
        out.category = String::new();
        return Ok(out);
    } else {
        let head = read_head(path, (HEAD_HASH_BYTES + 1) as u64)?;
        if !head.is_empty() {
            let h = sha256_hex(&head[..head.len().min(HEAD_HASH_BYTES)]);
            if head.len() <= HEAD_HASH_BYTES {
                out.sha256 = Some(h.clone());
            }
            out.head_hash = Some(h);
        }
        out.exif_json = Some(String::new());
        let vm = probe_video(path, custom_ffmpeg);
        out.width = vm.width;
        out.height = vm.height;
        out.duration_ms = vm.duration_ms;
        out.video_codec = vm.video_codec;
        out.audio_codec = vm.audio_codec;
        out.bitrate = vm.bitrate;
        out.taken_at = vm.taken_at.unwrap_or(file.modified_at);
        out.gps_lat = vm.gps_lat;
        out.gps_lon = vm.gps_lon;
        if let Some(facts) = out.duration_ms.is_none().then(|| crate::video::system_facts(path)).flatten() {
            (out.width, out.height, out.duration_ms) = (facts.width, facts.height, Some(facts.duration_ms));
        }
        if out.duration_ms.is_none() && matches!(file.format.as_str(), "mov" | "mp4") {
            out.duration_ms = probe_bmff_duration_ms(path);
        }
    }
    let has_camera = out.camera_make.is_some() || out.camera_model.is_some();
    out.category = classify_source(&file.rel_path, &file.format, out.width, out.height, has_camera).into();
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn classifies_audio_extensions() {
        assert_eq!(classify_extension("mp3"), Some(("audio", "mp3", "audio/mpeg")));
        assert_eq!(classify_extension("M4A"), Some(("audio", "m4a", "audio/mp4")));
        assert_eq!(classify_extension("wav"), Some(("audio", "wav", "audio/wav")));
        assert_eq!(classify_extension("flac"), Some(("audio", "flac", "audio/flac")));
        assert_eq!(classify_extension("ogg"), Some(("audio", "ogg", "audio/ogg")));
        assert_eq!(classify_extension("opus"), Some(("audio", "opus", "audio/ogg")));
        assert_eq!(classify_extension("aac"), Some(("audio", "aac", "audio/aac")));
        assert_eq!(classify_extension("amr"), Some(("audio", "amr", "audio/amr")));
        assert_eq!(classify_extension("wma"), Some(("audio", "wma", "audio/x-ms-wma")));
        assert_eq!(classify_extension("aiff"), Some(("audio", "aiff", "audio/aiff")));
        assert_eq!(classify_extension("caf"), Some(("audio", "caf", "audio/x-caf")));
        assert_eq!(classify_extension("3ga"), Some(("audio", "3ga", "audio/3gpp")));
    }

    #[test]
    fn probes_wav_header_duration_without_ffmpeg() {
        let f = tempfile::NamedTempFile::with_suffix(".wav").unwrap();
        // 16-bit mono 16kHz PCM => 32,000 bytes/sec => 2.5 seconds = 80,000 bytes of data
        let byte_rate: u32 = 32_000;
        let data_size: u32 = 80_000;
        let mut wav = Vec::new();
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_size).to_le_bytes());
        wav.extend_from_slice(b"WAVE");
        wav.extend_from_slice(b"fmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes()); // PCM
        wav.extend_from_slice(&1u16.to_le_bytes()); // mono
        wav.extend_from_slice(&16_000u32.to_le_bytes()); // sample rate
        wav.extend_from_slice(&byte_rate.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes()); // block align
        wav.extend_from_slice(&16u16.to_le_bytes()); // bits/sample
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_size.to_le_bytes());
        std::fs::write(f.path(), &wav).unwrap();
        assert_eq!(probe_wav_header(f.path()), Some((2_500, 256_000)));
    }

    #[test]
    fn probes_quicktime_mov_duration_without_ffmpeg() {
        let f = tempfile::NamedTempFile::with_suffix(".mov").unwrap();
        let mut mov = Vec::new();
        // ftyp box
        mov.extend_from_slice(&20u32.to_be_bytes());
        mov.extend_from_slice(b"ftypqt  \0\0\0\0qt  ");
        // mdat box before moov (standard iPhone recording layout)
        mov.extend_from_slice(&16u32.to_be_bytes());
        mov.extend_from_slice(b"mdat12345678");
        // moov -> mvhd v0: timescale = 600, duration = 1500 => 2500 ms
        let mut mvhd = vec![0u8; 32];
        mvhd[12..16].copy_from_slice(&600u32.to_be_bytes());
        mvhd[16..20].copy_from_slice(&1500u32.to_be_bytes());
        let mvhd_size = (8 + mvhd.len()) as u32;
        let moov_size = 8 + mvhd_size;
        mov.extend_from_slice(&moov_size.to_be_bytes());
        mov.extend_from_slice(b"moov");
        mov.extend_from_slice(&mvhd_size.to_be_bytes());
        mov.extend_from_slice(b"mvhd");
        mov.extend_from_slice(&mvhd);
        std::fs::write(f.path(), &mov).unwrap();
        assert_eq!(probe_bmff_duration_ms(f.path()), Some(2_500));
    }
}

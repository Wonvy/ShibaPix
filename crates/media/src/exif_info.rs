//! Full shooting, GPS/altitude, colour-profile, XMP and stream metadata of a single photo or video
//! for the info panel. Cached in SQLite (`exif_json`) and upgraded on demand when `version` advances.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use exif::{Context, In, Tag, Value};
use serde::{Deserialize, Serialize};

use crate::resolve_binary;
use crate::scanner::{HEAD_BYTES, parse_iso6709_full, read_exif};

/// Bump whenever new structured fields are added to [`PhotoInfo`] so legacy SQLite `exif_json`
/// rows transparently re-read from disk once when inspected.
pub const PHOTO_INFO_VERSION: u32 = 2;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PhotoInfo {
    #[serde(default)]
    pub version: u32,

    // --- Core exposure ---
    pub iso: Option<u32>,
    pub f_number: Option<f64>,
    #[serde(default)]
    pub max_aperture: Option<f64>,
    /// Seconds.
    pub exposure_time: Option<f64>,
    pub exposure_bias: Option<f64>,
    pub focal_length: Option<f64>,
    pub focal_length_35mm: Option<u32>,
    /// Exposure value at ISO 100, from aperture, shutter and ISO.
    pub light_value: Option<f64>,
    #[serde(default)]
    pub brightness_value: Option<f64>,
    pub exposure_program: Option<u32>,
    #[serde(default)]
    pub exposure_mode: Option<u32>,
    pub metering_mode: Option<u32>,
    pub white_balance: Option<u32>,
    #[serde(default)]
    pub light_source: Option<u32>,
    pub flash_fired: Option<bool>,
    #[serde(default)]
    pub flash_code: Option<u32>,
    #[serde(default)]
    pub scene_capture_type: Option<u32>,
    #[serde(default)]
    pub custom_rendered: Option<u32>,
    #[serde(default)]
    pub digital_zoom_ratio: Option<f64>,
    #[serde(default)]
    pub subject_distance: Option<f64>,
    #[serde(default)]
    pub contrast: Option<u32>,
    #[serde(default)]
    pub saturation: Option<u32>,
    #[serde(default)]
    pub sharpness: Option<u32>,

    // --- Colour & geometry ---
    pub color_space: Option<u32>,
    #[serde(default)]
    pub color_profile: Option<String>,
    #[serde(default)]
    pub bits_per_sample: Option<u32>,
    #[serde(default)]
    pub orientation: Option<u32>,
    #[serde(default)]
    pub dpi: Option<f64>,

    // --- Device, lens, software & timestamps ---
    #[serde(default)]
    pub camera_make: Option<String>,
    #[serde(default)]
    pub camera_model: Option<String>,
    #[serde(default)]
    pub body_serial: Option<String>,
    #[serde(default)]
    pub lens_make: Option<String>,
    #[serde(default)]
    pub lens_model: Option<String>,
    #[serde(default)]
    pub lens_spec: Option<String>,
    #[serde(default)]
    pub lens_serial: Option<String>,
    #[serde(default)]
    pub software: Option<String>,
    #[serde(default)]
    pub artist: Option<String>,
    #[serde(default)]
    pub copyright: Option<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub date_time_original: Option<String>,
    #[serde(default)]
    pub subsec_time_original: Option<String>,
    #[serde(default)]
    pub offset_time_original: Option<String>,

    // --- GPS, altitude, compass & environmental sensors ---
    #[serde(default)]
    pub gps_lat: Option<f64>,
    #[serde(default)]
    pub gps_lon: Option<f64>,
    /// Altitude in meters relative to sea level (negative when below sea level).
    #[serde(default)]
    pub gps_altitude: Option<f64>,
    /// Relative altitude above takeoff point in meters (drones / XMP `RelativeAltitude`).
    #[serde(default)]
    pub relative_altitude: Option<f64>,
    /// Camera heading in degrees `[0, 360)`.
    #[serde(default)]
    pub gps_direction: Option<f64>,
    /// `"T"` for true north, `"M"` for magnetic north.
    #[serde(default)]
    pub gps_direction_ref: Option<String>,
    /// Receiver movement speed normalized to `km/h`.
    #[serde(default)]
    pub gps_speed_kmh: Option<f64>,
    /// Horizontal positioning accuracy error in meters (`GPSHPositioningError`).
    #[serde(default)]
    pub gps_h_error: Option<f64>,
    #[serde(default)]
    pub gps_dop: Option<f64>,
    #[serde(default)]
    pub gps_satellites: Option<String>,
    #[serde(default)]
    pub gps_datum: Option<String>,
    #[serde(default)]
    pub gps_timestamp: Option<String>,
    #[serde(default)]
    pub temperature_c: Option<f64>,
    #[serde(default)]
    pub humidity_pct: Option<f64>,
    #[serde(default)]
    pub pressure_hpa: Option<f64>,
    #[serde(default)]
    pub water_depth_m: Option<f64>,
    #[serde(default)]
    pub elevation_angle_deg: Option<f64>,

    // --- Video / audio stream details ---
    #[serde(default)]
    pub frame_rate: Option<f64>,
    #[serde(default)]
    pub pixel_format: Option<String>,
    #[serde(default)]
    pub video_profile: Option<String>,
    #[serde(default)]
    pub audio_sample_rate: Option<u32>,
    #[serde(default)]
    pub audio_channels: Option<u32>,

    /// Every readable tag for the advanced view.
    #[serde(default)]
    pub tags: Vec<TagEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagEntry {
    pub group: String,
    pub name: String,
    pub value: String,
}

const MAX_TAG_CHARS: usize = 180;

pub fn read_photo_info(path: &Path, format: &str) -> std::io::Result<PhotoInfo> {
    let mut head = Vec::new();
    File::open(path)?.take(HEAD_BYTES).read_to_end(&mut head)?;
    let mut info = read_exif(path, format, &head)
        .map(|e| describe_exif(&e))
        .unwrap_or_else(|| PhotoInfo {
            version: PHOTO_INFO_VERSION,
            ..Default::default()
        });
    enrich_from_head_bytes(&head, &mut info);
    Ok(info)
}

/// Probe rich container, GPS/altitude, HDR colour, frame-rate and device tags for video/audio items.
pub fn read_video_info(path: &Path, custom_ffmpeg: Option<&str>) -> PhotoInfo {
    let mut info = PhotoInfo {
        version: PHOTO_INFO_VERSION,
        ..Default::default()
    };
    let ffprobe = custom_ffmpeg
        .and_then(|p| Path::new(p).parent())
        .map(|d| d.join(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" }))
        .filter(|p| p.is_file())
        .or_else(|| resolve_binary(None, "ffprobe"));
    let Some(bin) = ffprobe else {
        return info;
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
        return info;
    };
    if !out.status.success() {
        return info;
    }
    let Ok(json) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else {
        return info;
    };

    if let Some(streams) = json.get("streams").and_then(|s| s.as_array()) {
        for s in streams {
            match s.get("codec_type").and_then(|v| v.as_str()) {
                Some("video") if info.frame_rate.is_none() && info.pixel_format.is_none() => {
                    info.video_profile = s
                        .get("profile")
                        .and_then(|v| v.as_str())
                        .filter(|v| !v.is_empty() && *v != "unknown")
                        .map(String::from);
                    info.pixel_format = s
                        .get("pix_fmt")
                        .and_then(|v| v.as_str())
                        .filter(|v| !v.is_empty())
                        .map(String::from);
                    if let Some(bpc) = s
                        .get("bits_per_raw_sample")
                        .and_then(|v| v.as_str().and_then(|x| x.parse::<u32>().ok()).or_else(|| v.as_u64().map(|x| x as u32)))
                        .filter(|&b| b > 0)
                    {
                        info.bits_per_sample = Some(bpc);
                    } else if let Some(pf) = info.pixel_format.as_deref() {
                        if pf.contains("12") {
                            info.bits_per_sample = Some(12);
                        } else if pf.contains("10") || pf.contains("p010") {
                            info.bits_per_sample = Some(10);
                        } else {
                            info.bits_per_sample = Some(8);
                        }
                    }
                    info.frame_rate = s
                        .get("avg_frame_rate")
                        .and_then(|v| v.as_str())
                        .and_then(parse_ffprobe_rate)
                        .or_else(|| {
                            s.get("r_frame_rate")
                                .and_then(|v| v.as_str())
                                .and_then(parse_ffprobe_rate)
                        });
                    let cs = s.get("color_space").and_then(|v| v.as_str()).unwrap_or("");
                    let trc = s.get("color_transfer").and_then(|v| v.as_str()).unwrap_or("");
                    let prim = s.get("color_primaries").and_then(|v| v.as_str()).unwrap_or("");
                    let hdr_label = describe_video_color(prim, trc, cs);
                    if !hdr_label.is_empty() {
                        info.color_profile = Some(hdr_label);
                    }
                }
                Some("audio") if info.audio_sample_rate.is_none() => {
                    info.audio_sample_rate = s
                        .get("sample_rate")
                        .and_then(|v| v.as_str().and_then(|x| x.parse::<u32>().ok()).or_else(|| v.as_u64().map(|x| x as u32)))
                        .filter(|&r| r > 0);
                    info.audio_channels = s
                        .get("channels")
                        .and_then(|v| v.as_u64().map(|x| x as u32))
                        .filter(|&c| c > 0);
                }
                _ => {}
            }
        }
    }

    if let Some(tags) = json
        .get("format")
        .and_then(|f| f.get("tags"))
        .and_then(|t| t.as_object())
    {
        let get_tag = |keys: &[&str]| -> Option<String> {
            for k in keys {
                if let Some(val) = tags
                    .iter()
                    .find(|(tk, _)| tk.eq_ignore_ascii_case(k))
                    .and_then(|(_, v)| v.as_str())
                {
                    let trimmed = val.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                }
            }
            None
        };

        info.camera_make = get_tag(&["com.apple.quicktime.make", "make", "manufacturer"]);
        info.camera_model = get_tag(&[
            "com.apple.quicktime.model",
            "model",
            "com.android.model",
            "device_name",
        ]);
        info.lens_model = get_tag(&["com.apple.quicktime.lens_model", "lens_model"]);
        info.software = get_tag(&[
            "com.apple.quicktime.software",
            "software",
            "com.android.version",
            "encoder",
        ]);
        info.artist = get_tag(&["artist", "author", "com.apple.quicktime.author"]);
        info.copyright = get_tag(&["copyright", "com.apple.quicktime.copyright"]);
        info.description = get_tag(&["comment", "description", "title"]);
        info.date_time_original = get_tag(&[
            "com.apple.quicktime.creationdate",
            "creation_time",
            "date",
        ]);

        if let Some(loc) = get_tag(&[
            "com.apple.quicktime.location.ISO6709",
            "location",
            "location-eng",
        ]) {
            if let Some((lat, lon, alt)) = parse_iso6709_full(&loc) {
                info.gps_lat = Some(lat);
                info.gps_lon = Some(lon);
                if alt.is_some() {
                    info.gps_altitude = alt;
                }
            }
        }
        if let Some(acc) = get_tag(&["com.apple.quicktime.location.accuracy.horizontal"])
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite() && *v > 0.0)
        {
            info.gps_h_error = Some(acc);
        }

        for (k, v) in tags {
            if let Some(s) = v.as_str() {
                let clean = s.trim();
                if !clean.is_empty() {
                    let group = if k.to_ascii_lowercase().contains("location") || k.to_ascii_lowercase().contains("gps") {
                        "gps"
                    } else {
                        "video"
                    };
                    info.tags.push(TagEntry {
                        group: group.into(),
                        name: k.clone(),
                        value: clean.chars().take(MAX_TAG_CHARS).collect(),
                    });
                }
            }
        }
    }

    info
}

fn parse_ffprobe_rate(raw: &str) -> Option<f64> {
    let (num_s, den_s) = raw.split_once('/')?;
    let num: f64 = num_s.parse().ok()?;
    let den: f64 = den_s.parse().ok()?;
    if den <= 0.0 || num <= 0.0 {
        return None;
    }
    let fps = num / den;
    (fps.is_finite() && fps > 0.1 && fps <= 1000.0).then_some(fps)
}

fn describe_video_color(primaries: &str, transfer: &str, space: &str) -> String {
    let trc = match transfer {
        "arib-std-b67" => Some("HLG HDR"),
        "smpte2084" => Some("PQ HDR10"),
        "bt709" => Some("Rec.709"),
        "iec61966-2-1" => Some("sRGB"),
        _ => None,
    };
    let prim = match primaries {
        "bt2020" => Some("BT.2020"),
        "smpte432" | "smpte431" => Some("Display P3"),
        "bt709" => Some("BT.709"),
        _ => match space {
            "bt2020nc" | "bt2020c" => Some("BT.2020"),
            "bt709" => Some("BT.709"),
            _ => None,
        },
    };
    match (prim, trc) {
        (Some(p), Some(t)) if p == "BT.709" && t == "Rec.709" => "Rec.709".into(),
        (Some(p), Some(t)) => format!("{p} · {t}"),
        (Some(p), None) => p.into(),
        (None, Some(t)) => t.into(),
        (None, None) => String::new(),
    }
}

/// Serialize shooting info from an already-parsed EXIF container for SQLite caching.
/// Returns `""` when the file carries no readable EXIF, ICC, or XMP fields.
pub fn serialize_photo_info(exif: Option<&exif::Exif>) -> String {
    serialize_photo_info_with_head(exif, &[])
}

pub fn serialize_photo_info_with_head(exif: Option<&exif::Exif>, head: &[u8]) -> String {
    let mut info = match exif {
        Some(e) => describe_exif(e),
        None => PhotoInfo {
            version: PHOTO_INFO_VERSION,
            ..Default::default()
        },
    };
    if !head.is_empty() {
        enrich_from_head_bytes(head, &mut info);
    }
    if !has_meaningful_photo_info(&info) {
        return String::new();
    }
    serde_json::to_string(&info).unwrap_or_default()
}

pub fn has_meaningful_photo_info(info: &PhotoInfo) -> bool {
    info.iso.is_some()
        || info.f_number.is_some()
        || info.exposure_time.is_some()
        || info.exposure_bias.is_some()
        || info.focal_length.is_some()
        || info.focal_length_35mm.is_some()
        || info.exposure_program.is_some()
        || info.metering_mode.is_some()
        || info.white_balance.is_some()
        || info.flash_fired.is_some()
        || info.color_space.is_some()
        || info.color_profile.is_some()
        || info.camera_make.is_some()
        || info.camera_model.is_some()
        || info.lens_model.is_some()
        || info.software.is_some()
        || info.gps_lat.is_some()
        || info.gps_altitude.is_some()
        || info.relative_altitude.is_some()
        || info.gps_direction.is_some()
        || info.frame_rate.is_some()
        || info.audio_sample_rate.is_some()
        || !info.tags.is_empty()
}

pub(crate) fn describe_exif(exif: &exif::Exif) -> PhotoInfo {
    let uint = |tag| exif.get_field(tag, In::PRIMARY).and_then(|f| f.value.get_uint(0));
    let real = |tag| {
        let value = match &exif.get_field(tag, In::PRIMARY)?.value {
            Value::Rational(v) => v.first()?.to_f64(),
            Value::SRational(v) => v.first()?.to_f64(),
            _ => return None,
        };
        value.is_finite().then_some(value)
    };
    let text = |tag| -> Option<String> {
        let f = exif.get_field(tag, In::PRIMARY)?;
        let raw = f.display_value().to_string();
        let clean = raw
            .trim_matches(|c: char| c == '"' || c.is_whitespace() || c == '\0')
            .to_string();
        (!clean.is_empty() && !clean.starts_with("unknown value")).then_some(clean)
    };

    let gps_lat = parse_exif_gps_coord(exif, Tag::GPSLatitude, Tag::GPSLatitudeRef);
    let gps_lon = parse_exif_gps_coord(exif, Tag::GPSLongitude, Tag::GPSLongitudeRef);
    let valid_coords = match (gps_lat, gps_lon) {
        (Some(lat), Some(lon))
            if lat.is_finite()
                && lon.is_finite()
                && (-90.0..=90.0).contains(&lat)
                && (-180.0..=180.0).contains(&lon)
                && !(lat.abs() < 1e-5 && lon.abs() < 1e-5) =>
        {
            Some((lat, lon))
        }
        _ => None,
    };

    // GPSAltitude + GPSAltitudeRef (0/2 = above sea level, 1/3 = below sea level).
    let gps_altitude = real(Tag::GPSAltitude).and_then(|alt| {
        if alt == 0.0 && valid_coords.is_none() {
            return None;
        }
        let alt_ref = uint(Tag::GPSAltitudeRef).unwrap_or(0);
        let signed = if matches!(alt_ref, 1 | 3) { -alt.abs() } else { alt };
        (-1500.0..=100_000.0).contains(&signed).then_some(signed)
    });

    let gps_direction = real(Tag::GPSImgDirection)
        .or_else(|| real(Tag::GPSTrack))
        .filter(|d| (0.0..=360.0).contains(d));
    let gps_direction_ref = exif
        .get_field(Tag::GPSImgDirectionRef, In::PRIMARY)
        .or_else(|| exif.get_field(Tag::GPSTrackRef, In::PRIMARY))
        .and_then(|f| match &f.value {
            Value::Ascii(v) => v.first().and_then(|b| std::str::from_utf8(b).ok()),
            _ => None,
        })
        .map(|s| s.trim_matches('\0').trim().to_uppercase())
        .filter(|s| s == "T" || s == "M");

    let gps_speed_kmh = real(Tag::GPSSpeed).and_then(|spd| {
        if spd < 0.0 || (spd == 0.0 && valid_coords.is_none()) {
            return None;
        }
        let unit = exif
            .get_field(Tag::GPSSpeedRef, In::PRIMARY)
            .and_then(|f| match &f.value {
                Value::Ascii(v) => v.first().and_then(|b| std::str::from_utf8(b).ok()),
                _ => None,
            })
            .map(|s| s.trim_matches('\0').trim().to_uppercase())
            .unwrap_or_else(|| "K".into());
        let kmh = match unit.as_str() {
            "M" => spd * 1.609_344,
            "N" => spd * 1.852,
            _ => spd,
        };
        (kmh > 0.0 && kmh < 50_000.0).then_some(kmh)
    });

    let gps_timestamp = match (text(Tag::GPSDateStamp), text(Tag::GPSTimeStamp)) {
        (Some(d), Some(t)) => Some(format!("{} {} UTC", d.replace(':', "-"), t)),
        (None, Some(t)) => Some(format!("{t} UTC")),
        _ => None,
    };

    let max_aperture = real(Tag::MaxApertureValue)
        .filter(|av| *av > -4.0 && *av < 20.0)
        .map(|av| 2.0_f64.powf(av / 2.0));

    let lens_spec = format_lens_spec(exif);
    let flash_code = uint(Tag::Flash);

    let mut info = PhotoInfo {
        version: PHOTO_INFO_VERSION,
        iso: uint(Tag::PhotographicSensitivity)
            .or_else(|| uint(Tag::RecommendedExposureIndex))
            .or_else(|| uint(Tag::StandardOutputSensitivity))
            .or_else(|| uint(Tag::ISOSpeed)),
        f_number: real(Tag::FNumber).filter(|v| *v > 0.0),
        max_aperture,
        exposure_time: real(Tag::ExposureTime).filter(|v| *v > 0.0),
        exposure_bias: real(Tag::ExposureBiasValue),
        focal_length: real(Tag::FocalLength).filter(|v| *v > 0.0),
        focal_length_35mm: uint(Tag::FocalLengthIn35mmFilm).filter(|v| *v > 0),
        light_value: None,
        brightness_value: real(Tag::BrightnessValue),
        exposure_program: uint(Tag::ExposureProgram),
        exposure_mode: uint(Tag::ExposureMode),
        metering_mode: uint(Tag::MeteringMode),
        white_balance: uint(Tag::WhiteBalance),
        light_source: uint(Tag::LightSource).filter(|&v| v > 0),
        flash_fired: flash_code.map(|v| v & 1 == 1),
        flash_code,
        scene_capture_type: uint(Tag::SceneCaptureType),
        custom_rendered: uint(Tag::CustomRendered).filter(|&v| v > 0),
        digital_zoom_ratio: real(Tag::DigitalZoomRatio).filter(|&v| v > 0.0 && (v - 1.0).abs() > 0.01),
        subject_distance: real(Tag::SubjectDistance).filter(|&v| v > 0.0 && v < 100_000.0),
        contrast: uint(Tag::Contrast),
        saturation: uint(Tag::Saturation),
        sharpness: uint(Tag::Sharpness),
        color_space: uint(Tag::ColorSpace),
        color_profile: None,
        bits_per_sample: uint(Tag::BitsPerSample).filter(|&v| v > 0),
        orientation: uint(Tag::Orientation),
        dpi: real(Tag::XResolution).filter(|&v| v > 0.0),
        camera_make: text(Tag::Make),
        camera_model: text(Tag::Model),
        body_serial: text(Tag::BodySerialNumber),
        lens_make: text(Tag::LensMake),
        lens_model: text(Tag::LensModel),
        lens_spec,
        lens_serial: text(Tag::LensSerialNumber),
        software: text(Tag::Software),
        artist: text(Tag::Artist).or_else(|| text(Tag::CameraOwnerName)),
        copyright: text(Tag::Copyright),
        description: text(Tag::ImageDescription).or_else(|| text(Tag::UserComment)),
        date_time_original: text(Tag::DateTimeOriginal).or_else(|| text(Tag::DateTime)),
        subsec_time_original: text(Tag::SubSecTimeOriginal).or_else(|| text(Tag::SubSecTime)),
        offset_time_original: text(Tag::OffsetTimeOriginal).or_else(|| text(Tag::OffsetTime)),
        gps_lat: valid_coords.map(|c| c.0),
        gps_lon: valid_coords.map(|c| c.1),
        gps_altitude,
        relative_altitude: None,
        gps_direction,
        gps_direction_ref,
        gps_speed_kmh,
        gps_h_error: real(Tag::GPSHPositioningError).filter(|&v| v > 0.0),
        gps_dop: real(Tag::GPSDOP).filter(|&v| v > 0.0),
        gps_satellites: text(Tag::GPSSatellites),
        gps_datum: text(Tag::GPSMapDatum),
        gps_timestamp,
        temperature_c: real(Tag::Temperature),
        humidity_pct: real(Tag::Humidity).filter(|&v| (0.0..=100.0).contains(&v)),
        pressure_hpa: real(Tag::Pressure).filter(|&v| v > 0.0),
        water_depth_m: real(Tag::WaterDepth),
        elevation_angle_deg: real(Tag::CameraElevationAngle),
        frame_rate: None,
        pixel_format: None,
        video_profile: None,
        audio_sample_rate: None,
        audio_channels: None,
        tags: Vec::new(),
    };
    if let (Some(n), Some(t), Some(iso)) = (info.f_number, info.exposure_time, info.iso.filter(|i| *i > 0)) {
        info.light_value = Some((n * n / t).log2() - (f64::from(iso) / 100.0).log2());
    }
    for field in exif.fields().filter(|f| f.ifd_num == In::PRIMARY) {
        // Maker notes and unknown tags are binary blobs without a printable meaning.
        if field.tag.description().is_none() || field.tag == Tag::MakerNote {
            continue;
        }
        let value = field.display_value().with_unit(exif).to_string();
        let value = value.trim_matches(|c: char| c == '"' || c.is_whitespace());
        if value.is_empty() || value.starts_with("0x") && value.len() > 40 {
            continue;
        }
        info.tags.push(TagEntry {
            group: match field.tag.context() {
                Context::Gps => "gps",
                Context::Exif => "exif",
                _ => "image",
            }
            .to_string(),
            name: field.tag.to_string(),
            value: value.chars().take(MAX_TAG_CHARS).collect(),
        });
    }
    info
}

fn parse_exif_gps_coord(exif: &exif::Exif, coord_tag: Tag, ref_tag: Tag) -> Option<f64> {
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

fn format_lens_spec(exif: &exif::Exif) -> Option<String> {
    let Value::Rational(ref v) = exif.get_field(Tag::LensSpecification, In::PRIMARY)?.value else {
        return None;
    };
    if v.len() < 4 {
        return None;
    }
    let f0 = v[0].to_f64();
    let f1 = v[1].to_f64();
    let a0 = v[2].to_f64();
    let a1 = v[3].to_f64();
    if !f0.is_finite() || f0 <= 0.0 {
        return None;
    }
    let focal = if f1.is_finite() && f1 > 0.0 && (f1 - f0).abs() > 0.05 {
        format!("{}-{}mm", trim_float(f0), trim_float(f1))
    } else {
        format!("{}mm", trim_float(f0))
    };
    if a0.is_finite() && a0 > 0.0 {
        let ap = if a1.is_finite() && a1 > 0.0 && (a1 - a0).abs() > 0.05 {
            format!("f/{}-{}", trim_float(a0), trim_float(a1))
        } else {
            format!("f/{}", trim_float(a0))
        };
        Some(format!("{focal} {ap}"))
    } else {
        Some(focal)
    }
}

fn trim_float(v: f64) -> String {
    let rounded = (v * 100.0).round() / 100.0;
    if (rounded - rounded.round()).abs() < 1e-3 {
        format!("{:.0}", rounded)
    } else if (rounded * 10.0 - (rounded * 10.0).round()).abs() < 1e-3 {
        format!("{:.1}", rounded)
    } else {
        format!("{:.2}", rounded)
    }
}

/// Inspect the leading header bytes of an image for ICC v2/v4 colour profile descriptions
/// (including UTF-16BE `mluc` strings such as iPhone Display P3) and embedded XMP drone/altitude metadata.
fn enrich_from_head_bytes(head: &[u8], info: &mut PhotoInfo) {
    if info.color_profile.is_none() {
        info.color_profile = detect_icc_profile_name(head);
    }
    extract_xmp_metadata(head, info);
}

fn detect_icc_profile_name(bytes: &[u8]) -> Option<String> {
    const PROFILES: &[(&str, &str)] = &[
        ("Display P3", "Display P3"),
        ("Apple Wide Color", "Display P3"),
        ("DCI-P3", "DCI-P3"),
        ("Adobe RGB (1998)", "Adobe RGB (1998)"),
        ("Adobe RGB", "Adobe RGB"),
        ("ProPhoto RGB", "ProPhoto RGB"),
        ("ROMM RGB", "ProPhoto RGB"),
        ("ITU-R BT.2020", "BT.2020"),
        ("Rec. 2020", "BT.2020"),
        ("BT.2020", "BT.2020"),
        ("sRGB IEC61966", "sRGB"),
    ];
    for &(needle, label) in PROFILES {
        if contains_ascii_or_utf16be(bytes, needle.as_bytes()) {
            return Some(label.to_string());
        }
    }
    None
}

fn contains_ascii_or_utf16be(haystack: &[u8], needle: &[u8]) -> bool {
    if needle.is_empty() || haystack.len() < needle.len() {
        return false;
    }
    if haystack.windows(needle.len()).any(|w| w.eq_ignore_ascii_case(needle)) {
        return true;
    }
    let u16_len = needle.len() * 2;
    if haystack.len() >= u16_len {
        'outer: for win in haystack.windows(u16_len) {
            for (i, &b) in needle.iter().enumerate() {
                if win[i * 2] != 0 || !win[i * 2 + 1].eq_ignore_ascii_case(&b) {
                    continue 'outer;
                }
            }
            return true;
        }
    }
    false
}

fn extract_xmp_metadata(head: &[u8], info: &mut PhotoInfo) {
    let Some(start) = find_subslice(head, b"<x:xmpmeta").or_else(|| find_subslice(head, b"<rdf:RDF")) else {
        return;
    };
    let tail = &head[start..];
    let end = find_subslice(tail, b"</x:xmpmeta>")
        .map(|i| i + b"</x:xmpmeta>".len())
        .or_else(|| find_subslice(tail, b"</rdf:RDF>").map(|i| i + b"</rdf:RDF>".len()))
        .unwrap_or_else(|| tail.len().min(64 * 1024));
    let xmp = String::from_utf8_lossy(&tail[..end]);

    if info.relative_altitude.is_none() {
        if let Some(rel) = find_xmp_number(&xmp, "drone-dji:RelativeAltitude")
            .or_else(|| find_xmp_number(&xmp, "RelativeAltitude"))
        {
            info.relative_altitude = Some(rel);
            info.tags.push(TagEntry {
                group: "gps".into(),
                name: "RelativeAltitude".into(),
                value: format!("{rel:+.1} m"),
            });
        }
    }
    if info.gps_altitude.is_none() {
        if let Some(abs_alt) = find_xmp_number(&xmp, "drone-dji:AbsoluteAltitude")
            .or_else(|| find_xmp_rational(&xmp, "exif:GPSAltitude"))
        {
            let neg = find_xmp_value(&xmp, "exif:GPSAltitudeRef")
                .is_some_and(|r| r.trim() == "1" || r.trim() == "3");
            info.gps_altitude = Some(if neg { -abs_alt.abs() } else { abs_alt });
        }
    }
    if info.gps_direction.is_none() {
        if let Some(yaw) = find_xmp_number(&xmp, "drone-dji:FlightYawDegree")
            .or_else(|| find_xmp_number(&xmp, "GPano:PoseHeadingDegrees"))
        {
            let norm = yaw.rem_euclid(360.0);
            info.gps_direction = Some(norm);
        }
    }
    if info.elevation_angle_deg.is_none() {
        if let Some(pitch) = find_xmp_number(&xmp, "drone-dji:GimbalPitchDegree")
            .or_else(|| find_xmp_number(&xmp, "GPano:PosePitchDegrees"))
        {
            info.elevation_angle_deg = Some(pitch);
        }
    }
}

fn find_subslice(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|w| w == needle)
}

fn find_xmp_value<'a>(xmp: &'a str, key: &str) -> Option<&'a str> {
    // Attribute style: key="value"
    let attr = format!("{key}=\"");
    if let Some(idx) = xmp.find(&attr) {
        let rest = &xmp[idx + attr.len()..];
        let end = rest.find('"')?;
        return Some(rest[..end].trim());
    }
    // Element style: <key>value</key>
    let open = format!("<{key}>");
    let close = format!("</{key}>");
    if let Some(idx) = xmp.find(&open) {
        let rest = &xmp[idx + open.len()..];
        let end = rest.find(&close)?;
        return Some(rest[..end].trim());
    }
    None
}

fn find_xmp_number(xmp: &str, key: &str) -> Option<f64> {
    let raw = find_xmp_value(xmp, key)?;
    raw.trim_start_matches('+').parse::<f64>().ok().filter(|v| v.is_finite())
}

fn find_xmp_rational(xmp: &str, key: &str) -> Option<f64> {
    let raw = find_xmp_value(xmp, key)?;
    if let Some((n, d)) = raw.split_once('/') {
        let num: f64 = n.trim().parse().ok()?;
        let den: f64 = d.trim().parse().ok()?;
        (den != 0.0).then(|| num / den).filter(|v| v.is_finite())
    } else {
        raw.trim_start_matches('+').parse::<f64>().ok().filter(|v| v.is_finite())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use exif::{Field, Rational, SRational, experimental::Writer};

    #[test]
    fn reads_shooting_data_altitude_direction_and_xmp() {
        let field = |tag, value| Field { tag, ifd_num: In::PRIMARY, value };
        let fields = [
            field(Tag::PhotographicSensitivity, Value::Short(vec![400])),
            field(Tag::FNumber, Value::Rational(vec![Rational { num: 28, denom: 10 }])),
            field(Tag::ExposureTime, Value::Rational(vec![Rational { num: 1, denom: 125 }])),
            field(Tag::ExposureBiasValue, Value::SRational(vec![SRational { num: -2, denom: 3 }])),
            field(Tag::Flash, Value::Short(vec![0x10])),
            field(Tag::Model, Value::Ascii(vec![b"X-T5".to_vec()])),
            field(Tag::Software, Value::Ascii(vec![b"Ver.4.00".to_vec()])),
            field(Tag::OffsetTimeOriginal, Value::Ascii(vec![b"+08:00".to_vec()])),
            field(Tag::GPSAltitudeRef, Value::Byte(vec![0])),
            field(Tag::GPSAltitude, Value::Rational(vec![Rational { num: 42805, denom: 10 }])),
            field(Tag::GPSImgDirectionRef, Value::Ascii(vec![b"T".to_vec()])),
            field(Tag::GPSImgDirection, Value::Rational(vec![Rational { num: 1425, denom: 10 }])),
            field(Tag::GPSSpeedRef, Value::Ascii(vec![b"K".to_vec()])),
            field(Tag::GPSSpeed, Value::Rational(vec![Rational { num: 365, denom: 10 }])),
            field(Tag::GPSHPositioningError, Value::Rational(vec![Rational { num: 45, denom: 10 }])),
            field(
                Tag::LensSpecification,
                Value::Rational(vec![
                    Rational { num: 24, denom: 1 },
                    Rational { num: 70, denom: 1 },
                    Rational { num: 28, denom: 10 },
                    Rational { num: 28, denom: 10 },
                ]),
            ),
        ];
        let mut writer = Writer::new();
        fields.iter().for_each(|f| writer.push_field(f));
        let mut tiff = std::io::Cursor::new(Vec::new());
        writer.write(&mut tiff, false).unwrap();

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.tif");
        let mut bytes = tiff.into_inner();
        // Append UTF-16BE ICC Display P3 marker and DJI XMP RelativeAltitude to test header enrichment.
        for b in b"Display P3" {
            bytes.push(0);
            bytes.push(*b);
        }
        bytes.extend_from_slice(
            br#"<x:xmpmeta><rdf:RDF><rdf:Description drone-dji:RelativeAltitude="+118.4" drone-dji:GimbalPitchDegree="-35.0"/></rdf:RDF></x:xmpmeta>"#,
        );
        std::fs::write(&path, bytes).unwrap();

        let info = read_photo_info(&path, "tiff").unwrap();
        assert_eq!(info.version, PHOTO_INFO_VERSION);
        assert_eq!(info.iso, Some(400));
        assert!((info.exposure_bias.unwrap() + 0.667).abs() < 0.01);
        assert!((info.light_value.unwrap() - 7.94).abs() < 0.05);
        assert_eq!(info.flash_fired, Some(false));
        assert_eq!(info.software.as_deref(), Some("Ver.4.00"));
        assert_eq!(info.offset_time_original.as_deref(), Some("+08:00"));
        assert_eq!(info.lens_spec.as_deref(), Some("24-70mm f/2.8"));
        assert!((info.gps_altitude.unwrap() - 4280.5).abs() < 0.01);
        assert!((info.relative_altitude.unwrap() - 118.4).abs() < 0.01);
        assert!((info.elevation_angle_deg.unwrap() + 35.0).abs() < 0.01);
        assert!((info.gps_direction.unwrap() - 142.5).abs() < 0.01);
        assert_eq!(info.gps_direction_ref.as_deref(), Some("T"));
        assert!((info.gps_speed_kmh.unwrap() - 36.5).abs() < 0.01);
        assert!((info.gps_h_error.unwrap() - 4.5).abs() < 0.01);
        assert_eq!(info.color_profile.as_deref(), Some("Display P3"));
        assert!(info.tags.iter().any(|t| t.name == "Model" && t.value == "X-T5"));
        assert!(read_photo_info(&dir.path().join("missing.jpg"), "jpeg").is_err());
    }
}

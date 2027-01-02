//! Full shooting data of a single photo for the info panel. Read on demand, not stored in the index.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use exif::{Context, In, Tag, Value};
use serde::{Deserialize, Serialize};

use crate::scanner::read_exif;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PhotoInfo {
    pub iso: Option<u32>,
    pub f_number: Option<f64>,
    /// Seconds.
    pub exposure_time: Option<f64>,
    pub exposure_bias: Option<f64>,
    pub focal_length: Option<f64>,
    pub focal_length_35mm: Option<u32>,
    /// Exposure value at ISO 100, from aperture, shutter and ISO.
    pub light_value: Option<f64>,
    pub exposure_program: Option<u32>,
    pub metering_mode: Option<u32>,
    pub white_balance: Option<u32>,
    pub flash_fired: Option<bool>,
    pub color_space: Option<u32>,
    /// Every readable tag for the advanced view.
    pub tags: Vec<TagEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TagEntry {
    pub group: String,
    pub name: String,
    pub value: String,
}

const MAX_TAG_CHARS: usize = 120;

pub fn read_photo_info(path: &Path, format: &str) -> std::io::Result<PhotoInfo> {
    let mut head = Vec::new();
    File::open(path)?.take(256 * 1024).read_to_end(&mut head)?;
    Ok(read_exif(path, format, &head).map(|e| describe_exif(&e)).unwrap_or_default())
}

/// Serialize shooting info from an already-parsed EXIF container for SQLite caching.
/// Returns `""` when the file carries no readable EXIF fields.
pub fn serialize_photo_info(exif: Option<&exif::Exif>) -> String {
    let Some(exif) = exif else {
        return String::new();
    };
    let info = describe_exif(exif);
    let has_any = info.iso.is_some()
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
        || !info.tags.is_empty();
    if !has_any {
        return String::new();
    }
    serde_json::to_string(&info).unwrap_or_default()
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
    let mut info = PhotoInfo {
        iso: uint(Tag::PhotographicSensitivity),
        f_number: real(Tag::FNumber).filter(|v| *v > 0.0),
        exposure_time: real(Tag::ExposureTime).filter(|v| *v > 0.0),
        exposure_bias: real(Tag::ExposureBiasValue),
        focal_length: real(Tag::FocalLength).filter(|v| *v > 0.0),
        focal_length_35mm: uint(Tag::FocalLengthIn35mmFilm).filter(|v| *v > 0),
        light_value: None,
        exposure_program: uint(Tag::ExposureProgram),
        metering_mode: uint(Tag::MeteringMode),
        white_balance: uint(Tag::WhiteBalance),
        flash_fired: uint(Tag::Flash).map(|v| v & 1 == 1),
        color_space: uint(Tag::ColorSpace),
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

#[cfg(test)]
mod tests {
    use super::*;
    use exif::{Field, Rational, SRational, experimental::Writer};

    #[test]
    fn reads_shooting_data() {
        let field = |tag, value| Field { tag, ifd_num: In::PRIMARY, value };
        let fields = [
            field(Tag::PhotographicSensitivity, Value::Short(vec![400])),
            field(Tag::FNumber, Value::Rational(vec![Rational { num: 28, denom: 10 }])),
            field(Tag::ExposureTime, Value::Rational(vec![Rational { num: 1, denom: 125 }])),
            field(Tag::ExposureBiasValue, Value::SRational(vec![SRational { num: -2, denom: 3 }])),
            field(Tag::Flash, Value::Short(vec![0x10])),
            field(Tag::Model, Value::Ascii(vec![b"X-T5".to_vec()])),
        ];
        let mut writer = Writer::new();
        fields.iter().for_each(|f| writer.push_field(f));
        let mut tiff = std::io::Cursor::new(Vec::new());
        writer.write(&mut tiff, false).unwrap();

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.tif");
        std::fs::write(&path, tiff.into_inner()).unwrap();
        let info = read_photo_info(&path, "tiff").unwrap();
        assert_eq!(info.iso, Some(400));
        assert!((info.exposure_bias.unwrap() + 0.667).abs() < 0.01);
        assert!((info.light_value.unwrap() - 7.94).abs() < 0.05);
        assert_eq!(info.flash_fired, Some(false));
        assert!(info.tags.iter().any(|t| t.name == "Model" && t.value == "X-T5"));
        assert!(read_photo_info(&dir.path().join("missing.jpg"), "jpeg").is_err());
    }
}

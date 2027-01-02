use image::RgbImage;
use shibapix_store::PendingFile;

use super::*;
use crate::scanner::read_metadata;
use crate::thumbs::{ThumbSize, decode_image_any, ensure_preview, ensure_thumbnail};

/// Red on the left, blue on the right.
fn jpeg(width: u32, height: u32) -> Vec<u8> {
    let img = RgbImage::from_fn(width, height, |x, _| image::Rgb(if x < width / 2 { [220, 20, 20] } else { [20, 20, 220] }));
    let mut out = Cursor::new(Vec::new());
    img.write_to(&mut out, image::ImageFormat::Jpeg).unwrap();
    out.into_inner()
}

fn with_exif(jpeg: &[u8], tiff: &[u8]) -> Vec<u8> {
    let len = (tiff.len() as u16 + 8).to_be_bytes();
    [&jpeg[..2], &[0xFF, 0xE1], &len, b"Exif\0\0", tiff, &jpeg[2..]].concat()
}

/// Lossless JPEG header, as used for sensor data.
fn sensor_data() -> Vec<u8> {
    let mut out = vec![0xFF, 0xD8, 0xFF, 0xC3, 0, 14, 14, 0x0F, 0xA0, 0x17, 0x70, 2, 0, 0x11, 0, 1, 0x11, 0];
    out.extend([0x5A; 4000]);
    out
}

struct Builder {
    out: Vec<u8>,
    little: bool,
}

impl Builder {
    fn new(magic: &[u8; 4]) -> Self {
        Self { out: [&magic[..], &[0; 4]].concat(), little: magic[0] == b'I' }
    }

    fn short(&self, v: u16) -> Vec<u8> {
        if self.little { v.to_le_bytes().into() } else { v.to_be_bytes().into() }
    }

    fn long(&self, v: u32) -> Vec<u8> {
        if self.little { v.to_le_bytes().into() } else { v.to_be_bytes().into() }
    }

    fn data(&mut self, bytes: &[u8]) -> u32 {
        self.out.extend(bytes);
        (self.out.len() - bytes.len()) as u32
    }

    /// Tag, type and value of each entry; returns the position of the directory.
    fn directory(&mut self, entries: &[(u16, u16, Vec<u8>)]) -> u32 {
        let mut dir = self.short(entries.len() as u16);
        for (tag, kind, value) in entries {
            let count = value.len() as u64 / size_of_kind(*kind).unwrap();
            dir.extend(self.short(*tag));
            dir.extend(self.short(*kind));
            dir.extend(self.long(count as u32));
            if value.len() <= 4 {
                dir.extend(value);
                dir.extend(vec![0; 4 - value.len()]);
            } else {
                let at = self.data(value);
                dir.extend(self.long(at));
            }
        }
        dir.extend([0; 4]);
        self.data(&dir)
    }

    fn finish(mut self, first: u32) -> Vec<u8> {
        let first = self.long(first);
        self.out[4..8].copy_from_slice(&first);
        self.out
    }

    fn exif(&mut self) -> Vec<(u16, u16, Vec<u8>)> {
        let ratio = |b: &Self, n, d| [b.long(n), b.long(d)].concat();
        vec![
            (0x829A, 5, ratio(self, 1, 250)),
            (0x829D, 5, ratio(self, 28, 10)),
            (0x8827, 3, self.short(800)),
            (0x9003, 2, b"2024:05:06 07:08:09\0".to_vec()),
            (0x927C, 7, vec![7; 9000]),
            (0x920A, 5, ratio(self, 35, 1)),
            (0xA434, 2, b"35mm F2\0".to_vec()),
        ]
    }
}

/// Like Nikon: a tiny picture first, preview and sensor data in directories of their own.
fn nef() -> Vec<u8> {
    let mut b = Builder::new(b"MM\0*");
    let (preview, sensor) = (jpeg(1500, 1000), sensor_data());
    let (preview_at, sensor_at) = (b.data(&preview), b.data(&sensor));
    let preview_dir = [(0x0201, 4, b.long(preview_at)), (0x0202, 4, b.long(preview.len() as u32))];
    let sensor_dir = [
        (0x0100, 4, b.long(6000)),
        (0x0101, 4, b.long(4000)),
        (0x0103, 3, b.short(7)),
        (0x0111, 4, b.long(sensor_at)),
        (0x0117, 4, b.long(sensor.len() as u32)),
    ];
    let subs = [b.directory(&preview_dir), b.directory(&sensor_dir)].map(|at| b.long(at)).concat();
    let exif = b.exif();
    let exif = b.directory(&exif);
    let first = [
        (0x0100, 4, b.long(160)),
        (0x0101, 4, b.long(120)),
        (0x010F, 2, b"NIKON\0".to_vec()),
        (0x0110, 2, b"Z 6\0".to_vec()),
        (0x0112, 3, b.short(8)),
        (0x014A, 4, subs),
        (0x8769, 4, b.long(exif)),
    ];
    let first = b.directory(&first);
    b.finish(first)
}

/// The shooting data as cameras put it into their previews.
fn small_tiff(orientation: u16) -> Vec<u8> {
    let mut b = Builder::new(b"II*\0");
    let exif = b.exif();
    let exif = b.directory(&exif);
    let first = [(0x0110, 2, b"X100V\0".to_vec()), (0x0112, 3, b.short(orientation)), (0x8769, 4, b.long(exif))];
    let first = b.directory(&first);
    b.finish(first)
}

fn rw2() -> Vec<u8> {
    let mut b = Builder::new(b"IIU\0");
    let borders = [(4, 8u16), (5, 16), (6, 3464), (7, 5200)];
    let mut first: Vec<_> = borders.iter().map(|(tag, v)| (*tag, 3, b.short(*v))).collect();
    first.push((0x002E, 7, with_exif(&jpeg(1920, 1280), &small_tiff(1))));
    first.push((0x010F, 2, b"Panasonic\0".to_vec()));
    let first = b.directory(&first);
    b.finish(first)
}

/// The preview is only mentioned in the maker notes.
fn orf() -> Vec<u8> {
    let mut b = Builder::new(b"IIRO");
    b.data(&[0xFF, 0xD8, 0xFF, 0x12, 0x34]); // looks like a beginning, but is not
    b.data(&jpeg(1600, 1200));
    let exif = b.exif();
    let exif = b.directory(&exif);
    let first = [
        (0x0100, 4, b.long(4640)),
        (0x0101, 4, b.long(3472)),
        (0x0110, 2, b"E-M5\0".to_vec()),
        (0x8769, 4, b.long(exif)),
    ];
    let first = b.directory(&first);
    b.finish(first)
}

fn raf() -> Vec<u8> {
    let picture = with_exif(&jpeg(1920, 1280), &small_tiff(6));
    let mut out = b"FUJIFILMCCD-RAW 0201FF".to_vec();
    out.resize(148, 0);
    out[84..88].copy_from_slice(&148u32.to_be_bytes());
    out[88..92].copy_from_slice(&(picture.len() as u32).to_be_bytes());
    out[92..96].copy_from_slice(&(148 + picture.len() as u32).to_be_bytes());
    out.extend(picture);
    out.extend([0, 0, 0, 2, 0x01, 0x00, 0, 4, 1, 1, 1, 1, 0x01, 0x11, 0, 4]);
    out.extend([4160u16.to_be_bytes(), 6240u16.to_be_bytes()].concat());
    out
}

fn mp4_box(kind: &[u8; 4], content: &[&[u8]]) -> Vec<u8> {
    let content = content.concat();
    [&(content.len() as u32 + 8).to_be_bytes()[..], kind, &content].concat()
}

fn cr3() -> Vec<u8> {
    let part = |entries: fn(&mut Builder) -> Vec<(u16, u16, Vec<u8>)>| {
        let mut b = Builder::new(b"II*\0");
        let entries = entries(&mut b);
        let first = b.directory(&entries);
        b.finish(first)
    };
    let image = part(|b| {
        vec![(0x0100, 3, b.short(6000)), (0x0101, 3, b.short(4000)), (0x0110, 2, b"EOS R6\0".to_vec()), (0x0112, 3, b.short(1))]
    });
    let shooting = part(Builder::exif);
    let place = part(|b| {
        let degrees = [31, 1, 12, 1, 0, 1].map(|v| b.long(v)).concat();
        vec![(1, 2, b"N\0".to_vec()), (2, 5, degrees.clone()), (3, 2, b"E\0".to_vec()), (4, 5, degrees)]
    });
    let full = jpeg(3000, 2000);
    let build = |full_at: u64| {
        let stsz = mp4_box(b"stsz", &[&[0; 8], &1u32.to_be_bytes(), &(full.len() as u32).to_be_bytes()]);
        let co64 = mp4_box(b"co64", &[&[0; 4], &1u32.to_be_bytes(), &full_at.to_be_bytes()]);
        let stbl = mp4_box(b"stbl", &[&stsz, &co64]);
        let trak = mp4_box(b"trak", &[&mp4_box(b"mdia", &[&mp4_box(b"minf", &[&stbl])])]);
        let canon = mp4_box(
            b"uuid",
            &[&[9; 16], &mp4_box(b"CMT1", &[&image]), &mp4_box(b"CMT2", &[&shooting]), &mp4_box(b"CMT4", &[&place])],
        );
        let medium = mp4_box(b"uuid", &[&[8; 16], &[0; 8], &mp4_box(b"PRVW", &[&[0; 16], &jpeg(1620, 1080)])]);
        [mp4_box(b"ftyp", &[b"crx \0\0\0\x01crx isom"]), mp4_box(b"moov", &[&canon, &trak]), medium].concat()
    };
    let start = build(0).len() as u64 + 16;
    let mdat = [&1u32.to_be_bytes()[..], b"mdat", &(16 + full.len() as u64 + 4000).to_be_bytes(), &full, &sensor_data()[..4000]];
    [build(start), mdat.concat()].concat()
}

fn sample(name: &str, bytes: &[u8]) -> (tempfile::TempDir, PendingFile) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join(name);
    std::fs::write(&path, bytes).unwrap();
    let file = PendingFile {
        rowid: 1,
        id: "a".into(),
        rel_path: name.into(),
        abs_path: path.to_string_lossy().into(),
        media_type: "image".into(),
        format: "raw".into(),
        size_bytes: bytes.len() as i64,
        width: 0,
        height: 0,
        modified_at: 5,
        category: String::new(),
        has_sha256: false,
    };
    (dir, file)
}

#[test]
fn every_format_gives_its_picture_and_shooting_data() {
    // Upright size, model, preview size.
    let cases = [
        ("a.nef", nef(), (4000, 6000), "Z 6", (1000, 1500)),
        ("a.rw2", rw2(), (5184, 3456), "X100V", (1920, 1280)),
        ("a.orf", orf(), (4640, 3472), "E-M5", (1600, 1200)),
        ("a.raf", raf(), (4160, 6240), "X100V", (1280, 1920)),
        ("a.cr3", cr3(), (6000, 4000), "EOS R6", (2560, 1707)),
    ];
    for (name, bytes, size, model, preview_size) in cases {
        let (dir, file) = sample(name, &bytes);
        let path = Path::new(&file.abs_path);
        let meta = read_metadata(&file, None).unwrap();
        assert_eq!((meta.width, meta.height), size, "{name}");
        let taken = chrono::DateTime::from_timestamp(meta.taken_at, 0).unwrap().with_timezone(&chrono::Local);
        assert_eq!(taken.naive_local().to_string(), "2024-05-06 07:08:09", "{name}");
        assert_eq!(meta.camera_model.as_deref(), Some(model), "{name}");
        assert_eq!(meta.lens_model.as_deref(), Some("35mm F2"), "{name}");
        assert_eq!((meta.iso, meta.aperture.as_deref()), (Some(800), Some("f/2.8")), "{name}");
        assert_eq!(meta.shutter_speed.as_deref(), Some("1/250s"), "{name}");
        assert_eq!(meta.gps_lat.map(|v| (v * 10.0).round()), (name == "a.cr3").then_some(312.0), "{name}");

        let thumb = ensure_thumbnail(dir.path(), "a", path, "image", "raw", ThumbSize::Sm, None).unwrap();
        let thumb = image::open(thumb).unwrap().into_rgb8();
        assert_eq!(thumb.width().max(thumb.height()), 360, "{name}");
        // Turned by a quarter to the left, the red half is at the bottom; to the right, at the top.
        let red = |x: u32, y: u32| thumb[(x, y)].0[0] > 150;
        let (w, h) = (thumb.width() - 9, thumb.height() - 9);
        let expected = match name {
            "a.nef" => [false, true, true],
            "a.raf" => [true, false, false],
            _ => [true, true, false],
        };
        assert_eq!([red(9, 9), red(9, h), red(w, h)], expected, "{name}");

        let preview = ensure_preview(dir.path(), "b", path, "raw", None).unwrap();
        // This preview is small, so a tool that can develop the photo itself is asked first, if installed.
        let tools = ["magick", "ffmpeg"].iter().any(|tool| crate::resolve_binary(None, tool).is_some());
        if name != "a.nef" || !tools {
            assert_eq!(image::image_dimensions(preview).unwrap(), preview_size, "{name}");
        }
    }
}

#[test]
fn full_size_uses_the_largest_preview_and_edits_keep_the_shooting_data() {
    let (dir, file) = sample("a.cr3", &cr3());
    let path = Path::new(&file.abs_path);
    let full = decode_image_any(path, "raw", dir.path(), None).unwrap();
    assert_eq!((full.width(), full.height()), (3000, 2000));
    let mut raw = RawFile::open(path).unwrap();
    assert_eq!(raw.previews_for(360)[0].width, 1620, "small uses read the smaller one");

    let edit = crate::edit::Edit { rotate: 90, ..Default::default() };
    let jpeg = crate::edit::edit_image(path, "raw", &edit, dir.path(), None).unwrap();
    let exif = exif::Reader::new().read_from_container(&mut Cursor::new(&jpeg)).unwrap();
    assert_eq!(exif.get_field(Tag::Model, In::PRIMARY).unwrap().display_value().to_string(), "\"EOS R6\"");
    assert!(exif.get_field(Tag::DateTimeOriginal, In::PRIMARY).is_some());
    assert!(exif.get_field(Tag::ImageWidth, In::PRIMARY).is_none());
}

#[test]
fn damaged_files_are_refused_quietly() {
    let mut seed = 7u32;
    let mut random = |below: usize| {
        seed = seed.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
        (seed >> 8) as usize % below
    };
    for good in [nef(), rw2(), orf(), raf(), cr3()] {
        for round in 0..60 {
            let mut bad = good.clone();
            if round % 2 == 0 {
                bad.truncate(random(good.len()));
            } else {
                // Mostly where the structure is, at both ends.
                for i in 0..12 {
                    let at = random(good.len().min(1500));
                    let at = if i % 2 == 0 { at } else { good.len() - 1 - at };
                    bad[at] = random(256) as u8;
                }
            }
            if let Some(mut raw) = RawFile::new(Cursor::new(bad)) {
                raw.exif();
                raw.upright_size();
                for preview in raw.previews_for(2560) {
                    raw.read_preview(&preview);
                }
            }
        }
    }
}

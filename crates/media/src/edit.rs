//! Basic editing: turn, mirror, crop, light and colour. `src/lib/edit.ts` does the same for the preview.

use std::path::Path;

use image::{DynamicImage, Rgb, RgbImage};
use serde::{Deserialize, Serialize};

use crate::Result;
use crate::compress::encode_mozjpeg;
use crate::thumbs::decode_image_any;

const QUALITY: u8 = 95;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Edit {
    /// Mirrored left to right, before turning.
    pub flip: bool,
    /// Clockwise: 0, 90, 180 or 270.
    pub rotate: u32,
    /// Fine free-angle straighten in degrees (-45.0..=45.0), clockwise, with automatic inscribed zoom.
    pub straighten: f64,
    /// Left, top, width, height of the turned picture, 0 to 1.
    pub crop: Option<[f64; 4]>,
    /// All from -100 to 100.
    pub brightness: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub saturation: f64,
    pub warmth: f64,
}

impl Edit {
    pub fn changes_geometry(&self) -> bool {
        self.flip || self.rotate % 360 != 0 || self.straighten.abs() > 0.01 || self.crop.is_some()
    }

    pub fn has_light_changes(&self) -> bool {
        [
            self.brightness,
            self.contrast,
            self.highlights,
            self.shadows,
            self.saturation,
            self.warmth,
        ]
        .iter()
        .any(|v| v.abs() > 0.01)
    }

    pub fn is_identity(&self) -> bool {
        !self.changes_geometry() && !self.has_light_changes()
    }

    /// Output for each input level of red, green and blue.
    fn tables(&self) -> [[u8; 256]; 3] {
        let part = |v: f64| v.clamp(-100.0, 100.0) / 100.0;
        let (brightness, contrast) = (part(self.brightness), part(self.contrast));
        let (highlights, shadows, warmth) = (part(self.highlights), part(self.shadows), part(self.warmth));
        [1.0 + 0.15 * warmth, 1.0, 1.0 - 0.15 * warmth].map(|gain| {
            std::array::from_fn(|i| {
                let mut v = (i as f64 / 255.0 * gain).min(1.0);
                v = v.powf(2f64.powf(-brightness));
                v += 0.9 * shadows * v * (1.0 - v) * (1.0 - v) + 0.9 * highlights * v * v * (1.0 - v);
                v = 0.5 + (v - 0.5) * (1.0 + if contrast > 0.0 { contrast } else { contrast / 2.0 });
                (v.clamp(0.0, 1.0) * 255.0).round() as u8
            })
        })
    }

    pub fn apply(&self, img: DynamicImage) -> RgbImage {
        let img = if self.flip { img.fliph() } else { img };
        let img = match self.rotate % 360 {
            90 => img.rotate90(),
            180 => img.rotate180(),
            270 => img.rotate270(),
            _ => img,
        };
        let img = if self.straighten.abs() > 0.01 {
            DynamicImage::ImageRgb8(straighten_autozoom(&img.to_rgb8(), self.straighten))
        } else {
            img
        };
        let img = match self.crop {
            Some([x, y, w, h]) => {
                let (iw, ih) = (f64::from(img.width()), f64::from(img.height()));
                let left = (x.clamp(0.0, 1.0) * iw).round().min(iw - 1.0) as u32;
                let top = (y.clamp(0.0, 1.0) * ih).round().min(ih - 1.0) as u32;
                let width = ((w * iw).round() as u32).clamp(1, img.width() - left);
                let height = ((h * ih).round() as u32).clamp(1, img.height() - top);
                img.crop_imm(left, top, width, height)
            }
            None => img,
        };
        let mut rgb = img.into_rgb8();
        let tables = self.tables();
        let saturation = 1.0 + self.saturation.clamp(-100.0, 100.0) / 100.0;
        let identity = tables.iter().all(|t| t.iter().enumerate().all(|(i, v)| i == usize::from(*v)));
        if identity && saturation == 1.0 {
            return rgb;
        }
        for pixel in rgb.pixels_mut() {
            let [r, g, b] = [0, 1, 2].map(|c| f64::from(tables[c][usize::from(pixel.0[c])]));
            let light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            pixel.0 = [r, g, b].map(|v| (light + (v - light) * saturation).round().clamp(0.0, 255.0) as u8);
        }
        rgb
    }
}

/// Rotate `src` clockwise by `deg` (-45..=45) while zooming into the exact inscribed rectangle
/// of the same aspect ratio so zero black corner triangles ever appear.
pub fn straighten_autozoom(src: &RgbImage, deg: f64) -> RgbImage {
    let w = src.width();
    let h = src.height();
    if w < 2 || h < 2 || deg.abs() <= 0.01 {
        return src.clone();
    }
    let clamped = deg.clamp(-45.0, 45.0);
    let rad = clamped.to_radians();
    let abs_rad = rad.abs();
    let (fw, fh) = (f64::from(w), f64::from(h));
    let c = abs_rad.cos();
    let s = abs_rad.sin();
    let zoom = (c + s * (fh / fw)).max(c + s * (fw / fh)).max(1.0);

    let cos_r = rad.cos();
    let sin_r = rad.sin();
    let cx = (fw - 1.0) * 0.5;
    let cy = (fh - 1.0) * 0.5;
    let inv_zoom = 1.0 / zoom;
    let max_x = (w - 1) as i32;
    let max_y = (h - 1) as i32;

    let mut out = RgbImage::new(w, h);
    for y in 0..h {
        let dy = (f64::from(y) - cy) * inv_zoom;
        for x in 0..w {
            let dx = (f64::from(x) - cx) * inv_zoom;
            // Inverse clockwise rotation maps output (dx, dy) back into source coordinates
            let sx = cx + dx * cos_r + dy * sin_r;
            let sy = cy - dx * sin_r + dy * cos_r;

            let x0 = sx.floor() as i32;
            let y0 = sy.floor() as i32;
            let fx = (sx - f64::from(x0)) as f32;
            let fy = (sy - f64::from(y0)) as f32;

            let sample = |px: i32, py: i32| -> [f32; 3] {
                let cx_i = px.clamp(0, max_x) as u32;
                let cy_i = py.clamp(0, max_y) as u32;
                let p = src.get_pixel(cx_i, cy_i).0;
                [f32::from(p[0]), f32::from(p[1]), f32::from(p[2])]
            };
            let p00 = sample(x0, y0);
            let p10 = sample(x0 + 1, y0);
            let p01 = sample(x0, y0 + 1);
            let p11 = sample(x0 + 1, y0 + 1);

            let w00 = (1.0 - fx) * (1.0 - fy);
            let w10 = fx * (1.0 - fy);
            let w01 = (1.0 - fx) * fy;
            let w11 = fx * fy;
            let mut rgb = [0u8; 3];
            for ch in 0..3 {
                let val = p00[ch] * w00 + p10[ch] * w10 + p01[ch] * w01 + p11[ch] * w11;
                rgb[ch] = val.round().clamp(0.0, 255.0) as u8;
            }
            out.put_pixel(x, y, Rgb(rgb));
        }
    }
    out
}

/// Splice original shooting EXIF (with Orientation reset to 1 upright) and ICC color profile
/// segments into an upright MozJPEG buffer so compressed/converted/edited JPEGs retain metadata.
pub fn preserve_jpeg_metadata(jpeg: Vec<u8>, path: &Path, format: &str) -> Vec<u8> {
    if jpeg.len() < 4 || &jpeg[..2] != b"\xFF\xD8" {
        return jpeg;
    }
    let Ok(source) = std::fs::read(path) else {
        return jpeg;
    };
    let mut segments = Vec::new();
    let header = if format == "jpeg" { header_segments(&source) } else { Vec::new() };
    // Taken as it is from a JPEG: a parser would refuse all of it for one odd entry.
    let tiff = match header
        .iter()
        .find_map(|(marker, data)| data.strip_prefix(b"Exif\0\0").filter(|_| *marker == 0xE1))
    {
        Some(tiff) => Some(tiff.to_vec()),
        None => crate::scanner::read_exif(path, format, &source).map(|exif| exif.buf().to_vec()),
    };
    if let Some(tiff) = tiff.as_deref().and_then(upright_exif) {
        push_segment(&mut segments, 0xE1, &[b"Exif\0\0", &tiff[..]].concat());
    }
    for (marker, data) in header {
        if marker == 0xE2 && data.starts_with(b"ICC_PROFILE\0") {
            push_segment(&mut segments, marker, data);
        }
    }
    if segments.is_empty() {
        return jpeg;
    }
    let mut out = Vec::with_capacity(jpeg.len() + segments.len());
    out.extend(&jpeg[..2]);
    out.extend(segments);
    out.extend(&jpeg[2..]);
    out
}

/// The edited picture as JPEG, with the shooting data and colour profile of the original.
pub fn edit_image(path: &Path, format: &str, edit: &Edit, cache_dir: &Path, custom_ffmpeg: Option<&str>) -> Result<Vec<u8>> {
    let img = decode_image_any(path, format, cache_dir, custom_ffmpeg)?;
    let jpeg = encode_mozjpeg(&edit.apply(img), QUALITY)?;
    Ok(preserve_jpeg_metadata(jpeg, path, format))
}

fn push_segment(out: &mut Vec<u8>, marker: u8, data: &[u8]) {
    if let Ok(len) = u16::try_from(data.len() + 2) {
        out.extend([0xFF, marker]);
        out.extend(len.to_be_bytes());
        out.extend(data);
    }
}

/// Marker and content of the segments before the picture data of a JPEG.
fn header_segments(jpeg: &[u8]) -> Vec<(u8, &[u8])> {
    let mut found = Vec::new();
    let mut at = 2;
    while let Some(&[0xFF, marker, hi, lo]) = jpeg.get(at..at + 4) {
        let len = usize::from(u16::from_be_bytes([hi, lo]));
        let Some(data) = jpeg.get(at + 4..at + 2 + len) else { break };
        if marker == 0xDA {
            break;
        }
        found.push((marker, data));
        at += 2 + len;
    }
    found
}

/// The first directory of shooting data: byte order, position of the orientation, end of the entries.
fn first_directory(tiff: &[u8]) -> Option<(bool, Option<usize>, usize)> {
    let little = match tiff.get(..2)? {
        b"II" => true,
        b"MM" => false,
        _ => return None,
    };
    let b: [u8; 4] = tiff.get(4..8)?.try_into().ok()?;
    let start = if little { u32::from_le_bytes(b) } else { u32::from_be_bytes(b) } as usize;
    let count = usize::from(read_u16(tiff, start, little)?);
    let entry = |i: usize| start + 2 + i * 12;
    let orientation = (0..count).map(entry).find(|at| read_u16(tiff, *at, little) == Some(0x0112)).map(|at| at + 8);
    Some((little, orientation, entry(count)))
}

fn read_u16(bytes: &[u8], at: usize, little: bool) -> Option<u16> {
    let b: [u8; 2] = bytes.get(at..at.checked_add(2)?)?.try_into().ok()?;
    Some(if little { u16::from_le_bytes(b) } else { u16::from_be_bytes(b) })
}

/// The orientation of a JPEG whose shooting data is damaged elsewhere.
pub(crate) fn raw_orientation(jpeg: &[u8]) -> Option<u32> {
    let header = header_segments(jpeg);
    let tiff = header.iter().find_map(|(marker, data)| data.strip_prefix(b"Exif\0\0").filter(|_| *marker == 0xE1))?;
    let (little, at, _) = first_directory(tiff)?;
    read_u16(tiff, at?, little).map(u32::from)
}

/// The pixels are saved upright, and the small preview inside the shooting data no longer fits.
fn upright_exif(tiff: &[u8]) -> Option<Vec<u8>> {
    let mut out = tiff.to_vec();
    let (little, orientation, end) = first_directory(tiff)?;
    if let Some(at) = orientation {
        out.get_mut(at..at + 2)?.copy_from_slice(if little { &[1, 0] } else { &[0, 1] });
    }
    out.get_mut(end..end + 4)?.fill(0);
    Some(out)
}

#[cfg(test)]
mod tests {
    use exif::{In, Tag};

    use super::*;

    fn quarters() -> DynamicImage {
        // red green / blue white
        let colours = [[[200, 0, 0], [0, 200, 0]], [[0, 0, 200], [200, 200, 200]]];
        DynamicImage::ImageRgb8(RgbImage::from_fn(8, 4, |x, y| image::Rgb(colours[(y / 2) as usize][(x / 4) as usize])))
    }

    #[test]
    fn turns_mirrors_and_crops_in_this_order() {
        let e = Edit { rotate: 90, ..Default::default() };
        let out = e.apply(quarters());
        assert_eq!(out.dimensions(), (4, 8));
        assert_eq!((out[(0, 0)].0, out[(3, 0)].0), ([0, 0, 200], [200, 0, 0]));
        let e = Edit { flip: true, crop: Some([0.0, 0.0, 0.5, 0.5]), ..Default::default() };
        let out = e.apply(quarters());
        assert_eq!((out.dimensions(), out[(0, 0)].0), ((4, 2), [0, 200, 0]));
        let e = Edit { crop: Some([0.99, 0.99, 5.0, 5.0]), ..Default::default() };
        assert_eq!(e.apply(quarters()).dimensions(), (1, 1), "stays inside the picture");
    }

    #[test]
    fn light_and_colour() {
        let grey = |v: u8| DynamicImage::ImageRgb8(RgbImage::from_pixel(1, 1, image::Rgb([v, v, v])));
        let one = |e: &Edit, v: u8| e.apply(grey(v))[(0, 0)].0;
        assert_eq!(one(&Edit::default(), 77), [77, 77, 77]);
        let bright = Edit { brightness: 100.0, ..Default::default() };
        assert!(one(&bright, 64)[0] > 120 && one(&bright, 0) == [0; 3] && one(&bright, 255) == [255; 3]);
        let warm = one(&Edit { warmth: 60.0, ..Default::default() }, 128);
        assert!(warm[0] > warm[1] && warm[1] > warm[2]);
        let flat = Edit { saturation: -100.0, ..Default::default() }.apply(quarters())[(0, 0)].0;
        assert!(flat[0] == flat[1] && flat[1] == flat[2]);
        // More light never makes a brighter spot darker than a dark one.
        for e in [
            Edit { shadows: 100.0, highlights: 100.0, ..Default::default() },
            Edit { shadows: -100.0, highlights: -100.0, contrast: 50.0, ..Default::default() },
        ] {
            assert!(e.tables()[1].windows(2).all(|w| w[0] <= w[1]));
        }
    }

    #[test]
    fn keeps_shooting_data_and_profile_but_not_the_old_orientation() {
        // One IFD with orientation 6 and a camera name, then a pointer to a preview that must go.
        let mut tiff = b"II*\0\x08\0\0\0\x02\0".to_vec();
        tiff.extend([0x10, 1, 2, 0, 4, 0, 0, 0, b'C', b'a', b'm', 0]);
        tiff.extend([0x12, 1, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0]);
        tiff.extend([99, 0, 0, 0]);
        let mut plain = std::io::Cursor::new(Vec::new());
        quarters().write_to(&mut plain, image::ImageFormat::Jpeg).unwrap();
        let plain = plain.into_inner();
        let mut source = plain[..2].to_vec();
        push_segment(&mut source, 0xE1, &[b"Exif\0\0", &tiff[..]].concat());
        push_segment(&mut source, 0xE2, b"ICC_PROFILE\0\x01\x01profile");
        source.extend(&plain[2..]);
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.jpg");
        std::fs::write(&path, source).unwrap();

        let out = edit_image(&path, "jpeg", &Edit::default(), dir.path(), None).unwrap();
        let exif = exif::Reader::new().read_from_container(&mut std::io::Cursor::new(&out)).unwrap();
        assert_eq!(exif.get_field(Tag::Orientation, In::PRIMARY).unwrap().value.get_uint(0), Some(1));
        assert!(exif.get_field(Tag::Model, In::PRIMARY).unwrap().display_value().to_string().contains("Cam"));
        assert!(header_segments(&out).iter().any(|(_, d)| d.ends_with(b"profile")));
        let img = image::load_from_memory(&out).unwrap();
        assert_eq!((img.width(), img.height()), (4, 8), "turned upright");
    }
}

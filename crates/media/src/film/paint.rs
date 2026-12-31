//! Fitting, zooming and mixing pictures, and turning them into what video encoders want.

use fast_image_resize::images::{Image, ImageRef};
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::RgbImage;
use rayon::prelude::*;

/// Photos are this much larger than the film, so that there is something to zoom into.
const ZOOM: f64 = 1.08;
/// Cutting off more than this part of a picture is worse than a blurred rim.
const MAX_LOSS: f64 = 0.35;

pub fn larger((w, h): (u32, u32)) -> (u32, u32) {
    let up = |v: u32| (f64::from(v) * ZOOM).round() as u32;
    (up(w), up(h))
}

/// Scales the given part of a picture to the size of `out`.
fn scale(img: &RgbImage, (x, y, w, h): (f64, f64, f64, f64), filter: FilterType, out: &mut RgbImage) {
    let (width, height) = out.dimensions();
    let source = ImageRef::new(img.width(), img.height(), img.as_raw(), PixelType::U8x3);
    let target = Image::from_slice_u8(width, height, out, PixelType::U8x3);
    let options = ResizeOptions::new().resize_alg(ResizeAlg::Convolution(filter)).crop(x, y, w, h);
    if let (Ok(source), Ok(mut target)) = (source, target) {
        let _ = Resizer::new().resize(&source, &mut target, &options);
    }
}

/// The largest part of a picture with the shape of `size`, as close around `focus` as possible.
fn cover((iw, ih): (f64, f64), (w, h): (f64, f64), focus: (f32, f32)) -> (f64, f64, f64, f64) {
    let factor = (iw / w).min(ih / h);
    // Never larger than the picture, whatever rounding does.
    let (cw, ch) = ((w * factor).min(iw), (h * factor).min(ih));
    let left = (f64::from(focus.0) * iw - cw / 2.0).clamp(0.0, iw - cw);
    let top = (f64::from(focus.1) * ih - ch / 2.0).clamp(0.0, ih - ch);
    (left, top, cw, ch)
}

/// Fills `size`: cut a little, or whole on a blurred copy of itself. Also where `focus` is then.
pub fn fit(img: &RgbImage, focus: (f32, f32), size: (u32, u32)) -> (RgbImage, (f32, f32)) {
    let mut out = RgbImage::new(size.0, size.1);
    let (iw, ih) = (f64::from(img.width()), f64::from(img.height()));
    let (w, h) = (f64::from(size.0), f64::from(size.1));
    if iw < 1.0 || ih < 1.0 {
        return (out, (0.5, 0.5));
    }
    if img.dimensions() == size {
        return (img.clone(), focus);
    }
    let shape = (iw / ih) / (w / h);
    let part = cover((iw, ih), (w, h), focus);
    if 1.0 - shape.min(1.0 / shape) <= MAX_LOSS {
        scale(img, part, FilterType::CatmullRom, &mut out);
        let inside = |v: f32, whole: f64, from: f64, len: f64| ((f64::from(v) * whole - from) / len).clamp(0.0, 1.0) as f32;
        return (out, (inside(focus.0, iw, part.0, part.2), inside(focus.1, ih, part.1, part.3)));
    }
    // Tiny and large again is a cheap and even blur.
    let mut tiny = RgbImage::new((size.0 / 48).max(2), (size.1 / 48).max(2));
    scale(img, part, FilterType::Box, &mut tiny);
    let whole = (0.0, 0.0, f64::from(tiny.width()), f64::from(tiny.height()));
    scale(&tiny, whole, FilterType::CatmullRom, &mut out);
    out.par_iter_mut().for_each(|v| *v = (u16::from(*v) * 5 / 9) as u8);
    let factor = (w / iw).min(h / ih);
    let (fw, fh) = (((iw * factor) as u32).clamp(1, size.0), ((ih * factor) as u32).clamp(1, size.1));
    let mut front = RgbImage::new(fw, fh);
    scale(img, (0.0, 0.0, iw, ih), FilterType::CatmullRom, &mut front);
    let (x, y) = ((size.0 - fw) / 2, (size.1 - fh) / 2);
    image::imageops::replace(&mut out, &front, x.into(), y.into());
    (out, (0.5, 0.5))
}

/// Shows a part of `canvas`: at 0 all of it, at 1 as close as it goes.
pub fn zoom(canvas: &RgbImage, focus: (f32, f32), part: f64, out: &mut RgbImage) {
    let (w, h) = (f64::from(canvas.width()), f64::from(canvas.height()));
    let close = 1.0 - (1.0 - 1.0 / ZOOM) * part.clamp(0.0, 1.0);
    let (cw, ch) = (w * close, h * close);
    // Towards the focus, and never past the rim.
    let left = (w - cw) * f64::from(focus.0);
    let top = (h - ch) * f64::from(focus.1);
    // Hardly any change of size, so mixing the four nearest pixels is enough. All rows at once.
    let (width, height) = (out.width() as usize, out.height() as usize);
    let steps = |from: f64, len: f64, count: usize, last: u32| -> Vec<(usize, usize, u32)> {
        let last = last as usize - 1;
        (0..count)
            .map(|i| {
                let at = (from + (i as f64 + 0.5) * len / count as f64 - 0.5).clamp(0.0, last as f64);
                (at as usize, (at as usize + 1).min(last), (at.fract() * 128.0) as u32)
            })
            .collect()
    };
    let columns = steps(left, cw, width, canvas.width());
    let rows = steps(top, ch, height, canvas.height());
    let line = canvas.width() as usize * 3;
    let pixels: &[u8] = canvas;
    out.par_chunks_mut(width * 3).zip(rows).for_each(|(out, (upper, lower, down))| {
        let (a, b) = (&pixels[upper * line..][..line], &pixels[lower * line..][..line]);
        for (rgb, (l, r, right)) in out.chunks_exact_mut(3).zip(&columns) {
            for (i, v) in rgb.iter_mut().enumerate() {
                let mix = |row: &[u8]| u32::from(row[l * 3 + i]) * (128 - right) + u32::from(row[r * 3 + i]) * right;
                *v = ((mix(a) * (128 - down) + mix(b) * down + (1 << 13)) >> 14) as u8;
            }
        }
    });
}

/// Lets `over` shine through: at 0 not at all, at 1 only it is left.
pub fn blend(under: &mut RgbImage, over: &RgbImage, part: f32) {
    let part = (part.clamp(0.0, 1.0) * 256.0) as i32;
    under.par_chunks_mut(4096).zip(over.par_chunks(4096)).for_each(|(a, b)| {
        for (a, b) in a.iter_mut().zip(b) {
            let (from, to) = (i32::from(*a), i32::from(*b));
            *a = (from + (((to - from) * part) >> 8)) as u8;
        }
    });
}

/// Brightness of every pixel, then colour of every four (16 to 235: BT.709 for HD, BT.601 for SD).
pub fn to_nv12(img: &RgbImage, out: &mut Vec<u8>) {
    let (w, h) = (img.width() as usize, img.height() as usize);
    out.resize(w * h * 3 / 2, 0);
    let (light, color) = out.split_at_mut(w * h);
    let row = w * 3;
    let hd = h >= 720;
    let (yr, yg, yb) = if hd { (47, 157, 16) } else { (66, 129, 25) };
    let (ur, ug, ub) = if hd { (-26, -86, 112) } else { (-38, -74, 112) };
    let (vr, vg, vb) = if hd { (112, -102, -10) } else { (112, -94, -18) };
    light.par_chunks_mut(w).zip(img.par_chunks(row)).for_each(|(line, rgb)| {
        for (y, p) in line.iter_mut().zip(rgb.chunks_exact(3)) {
            let (r, g, b) = (i32::from(p[0]), i32::from(p[1]), i32::from(p[2]));
            *y = (16 + ((yr * r + yg * g + yb * b + 128) >> 8)) as u8;
        }
    });
    color.par_chunks_mut(w).zip(img.par_chunks(row * 2)).for_each(|(line, rgb)| {
        let (upper, lower) = rgb.split_at(row);
        for ((uv, a), b) in line.chunks_exact_mut(2).zip(upper.chunks_exact(6)).zip(lower.chunks_exact(6)) {
            let sum = |i: usize| i32::from(a[i]) + i32::from(a[i + 3]) + i32::from(b[i]) + i32::from(b[i + 3]);
            let (r, g, b) = (sum(0), sum(1), sum(2));
            uv[0] = (128 + ((ur * r + ug * g + ub * b + 512) >> 10)) as u8;
            uv[1] = (128 + ((vr * r + vg * g + vb * b + 512) >> 10)) as u8;
        }
    });
}

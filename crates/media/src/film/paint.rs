//! Fitting, zooming and mixing pictures, and turning them into what video encoders want.

use fast_image_resize::images::{Image, ImageRef};
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::RgbImage;
use rayon::prelude::*;

use super::Transition;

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

fn smoothstep(t: f32) -> f32 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

fn center_zoom_steps(scale: f64, count: usize, dim: u32) -> Vec<(usize, usize, u32)> {
    let dim_f = f64::from(dim);
    let len = dim_f / scale.max(1.0);
    let from = (dim_f - len) * 0.5;
    let last = dim.saturating_sub(1) as usize;
    (0..count)
        .map(|i| {
            let at = (from + (i as f64 + 0.5) * len / count.max(1) as f64 - 0.5).clamp(0.0, last as f64);
            (at as usize, (at as usize + 1).min(last), (at.fract() * 128.0) as u32)
        })
        .collect()
}

/// Composites `over` onto `under` using `kind` at progress `part` in `[0, 1]`.
pub fn transition(under: &mut RgbImage, over: &RgbImage, kind: Transition, part: f32) {
    let t = part.clamp(0.0, 1.0);
    let (w, h) = (under.width() as usize, under.height() as usize);
    let row_bytes = w * 3;
    if w == 0 || h == 0 || under.dimensions() != over.dimensions() {
        return;
    }

    match kind {
        Transition::Cut => {
            under.copy_from_slice(over);
        }
        Transition::Fade => {
            blend(under, over, t);
        }
        Transition::FadeBlack => {
            if t < 0.5 {
                let scale = ((1.0 - 2.0 * t) * 256.0).round() as i32;
                under.par_chunks_mut(4096).for_each(|chunk| {
                    for v in chunk {
                        *v = ((i32::from(*v) * scale) >> 8) as u8;
                    }
                });
            } else {
                let scale = ((2.0 * t - 1.0) * 256.0).round() as i32;
                under.par_chunks_mut(4096).zip(over.par_chunks(4096)).for_each(|(a, b)| {
                    for (a, b) in a.iter_mut().zip(b) {
                        *a = ((i32::from(*b) * scale) >> 8) as u8;
                    }
                });
            }
        }
        Transition::SlideLeft => {
            let e = smoothstep(t);
            let shift = ((e * w as f32).round() as usize).min(w);
            let keep = w - shift;
            under.par_chunks_mut(row_bytes).zip(over.par_chunks(row_bytes)).for_each(|(u_row, o_row)| {
                if keep > 0 && shift > 0 {
                    u_row.copy_within(shift * 3..row_bytes, 0);
                }
                if shift > 0 {
                    u_row[keep * 3..row_bytes].copy_from_slice(&o_row[0..shift * 3]);
                }
            });
        }
        Transition::SlideRight => {
            let e = smoothstep(t);
            let shift = ((e * w as f32).round() as usize).min(w);
            let keep = w - shift;
            under.par_chunks_mut(row_bytes).zip(over.par_chunks(row_bytes)).for_each(|(u_row, o_row)| {
                if keep > 0 && shift > 0 {
                    u_row.copy_within(0..keep * 3, shift * 3);
                }
                if shift > 0 {
                    u_row[0..shift * 3].copy_from_slice(&o_row[keep * 3..row_bytes]);
                }
            });
        }
        Transition::SlideUp => {
            let e = smoothstep(t);
            let shift = ((e * h as f32).round() as usize).min(h);
            let keep = h - shift;
            if keep > 0 && shift > 0 {
                under.as_mut().copy_within(shift * row_bytes..h * row_bytes, 0);
            }
            if shift > 0 {
                under.as_mut()[keep * row_bytes..h * row_bytes]
                    .copy_from_slice(&over.as_raw()[0..shift * row_bytes]);
            }
        }
        Transition::WipeLeft => {
            let e = smoothstep(t);
            let fw = (w as f32 * 0.06).max(4.0);
            let edge = (1.0 - e) * (w as f32 + fw) - fw;
            let alphas: Vec<i32> = (0..w)
                .map(|x| (((x as f32 - edge) / fw).clamp(0.0, 1.0) * 256.0).round() as i32)
                .collect();
            under.par_chunks_mut(row_bytes).zip(over.par_chunks(row_bytes)).for_each(|(u_row, o_row)| {
                for ((up, op), &a) in u_row.chunks_exact_mut(3).zip(o_row.chunks_exact(3)).zip(&alphas) {
                    if a == 0 {
                        continue;
                    }
                    if a >= 256 {
                        up.copy_from_slice(op);
                    } else {
                        for i in 0..3 {
                            let (from, to) = (i32::from(up[i]), i32::from(op[i]));
                            up[i] = (from + (((to - from) * a) >> 8)) as u8;
                        }
                    }
                }
            });
        }
        Transition::Zoom => {
            let e = smoothstep(t);
            let alpha = (e * 256.0).round() as i32;
            let src_under = under.clone();
            let scale_out = 1.0 + 0.16 * f64::from(e);
            let scale_in = 1.16 - 0.16 * f64::from(e);
            let cols_u = center_zoom_steps(scale_out, w, under.width());
            let rows_u = center_zoom_steps(scale_out, h, under.height());
            let cols_o = center_zoom_steps(scale_in, w, over.width());
            let rows_o = center_zoom_steps(scale_in, h, over.height());
            let u_pix: &[u8] = &src_under;
            let o_pix: &[u8] = over;
            under
                .par_chunks_mut(row_bytes)
                .zip(rows_u.par_iter().zip(rows_o.par_iter()))
                .for_each(|(out_row, (&(uu, ul, ud), &(ou, ol, od)))| {
                    let (ua, ub) = (&u_pix[uu * row_bytes..][..row_bytes], &u_pix[ul * row_bytes..][..row_bytes]);
                    let (oa, ob) = (&o_pix[ou * row_bytes..][..row_bytes], &o_pix[ol * row_bytes..][..row_bytes]);
                    for (rgb, (&(ulx, urx, ur), &(olx, orx, or_))) in
                        out_row.chunks_exact_mut(3).zip(cols_u.iter().zip(cols_o.iter()))
                    {
                        for (i, v) in rgb.iter_mut().enumerate() {
                            let sample_u = {
                                let top = u32::from(ua[ulx * 3 + i]) * (128 - ur) + u32::from(ua[urx * 3 + i]) * ur;
                                let bot = u32::from(ub[ulx * 3 + i]) * (128 - ur) + u32::from(ub[urx * 3 + i]) * ur;
                                ((top * (128 - ud) + bot * ud + (1 << 13)) >> 14) as i32
                            };
                            let sample_o = {
                                let top = u32::from(oa[olx * 3 + i]) * (128 - or_) + u32::from(oa[orx * 3 + i]) * or_;
                                let bot = u32::from(ob[olx * 3 + i]) * (128 - or_) + u32::from(ob[orx * 3 + i]) * or_;
                                ((top * (128 - od) + bot * od + (1 << 13)) >> 14) as i32
                            };
                            *v = (sample_u + (((sample_o - sample_u) * alpha) >> 8)).clamp(0, 255) as u8;
                        }
                    }
                });
        }
    }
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

/// Convert packed RGBA8888 pixels (e.g. HTML5 Canvas ImageData) directly to NV12 without an RGB copy.
pub fn rgba_to_nv12(rgba: &[u8], width: u32, height: u32, out: &mut Vec<u8>) {
    let (w, h) = (width as usize, height as usize);
    out.resize(w * h * 3 / 2, 0);
    let (light, color) = out.split_at_mut(w * h);
    let row = w * 4;
    let hd = h >= 720;
    let (yr, yg, yb) = if hd { (47, 157, 16) } else { (66, 129, 25) };
    let (ur, ug, ub) = if hd { (-26, -86, 112) } else { (-38, -74, 112) };
    let (vr, vg, vb) = if hd { (112, -102, -10) } else { (112, -94, -18) };
    light.par_chunks_mut(w).zip(rgba.par_chunks(row)).for_each(|(line, px)| {
        for (y, p) in line.iter_mut().zip(px.chunks_exact(4)) {
            let (r, g, b) = (i32::from(p[0]), i32::from(p[1]), i32::from(p[2]));
            *y = (16 + ((yr * r + yg * g + yb * b + 128) >> 8)) as u8;
        }
    });
    color.par_chunks_mut(w).zip(rgba.par_chunks(row * 2)).for_each(|(line, px)| {
        let (upper, lower) = px.split_at(row);
        for ((uv, a), b) in line.chunks_exact_mut(2).zip(upper.chunks_exact(8)).zip(lower.chunks_exact(8)) {
            let sum = |i: usize| i32::from(a[i]) + i32::from(a[i + 4]) + i32::from(b[i]) + i32::from(b[i + 4]);
            let (r, g, b) = (sum(0), sum(1), sum(2));
            uv[0] = (128 + ((ur * r + ug * g + ub * b + 512) >> 10)) as u8;
            uv[1] = (128 + ((vr * r + vg * g + vb * b + 512) >> 10)) as u8;
        }
    });
}

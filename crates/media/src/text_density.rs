//! Fast, offline visual text-density estimator (`0..=100`) for separating text-heavy screenshots
//! (chat logs, articles, notices, receipts, documents) from photos — including photos captured
//! inside WeChat / mobile screenshots.
//!
//! Works directly on cached thumbnails (~160–360 px) or in-memory decoded images in ~1 ms per
//! image with zero external models. Relies on three properties that distinguish rendered text
//! from natural photography (foliage, brick, hair, crowds):
//! 1. Locally flat dominant background color with bimodal, single-polarity ink strokes.
//! 2. Linear-blend RGB segment fit: anti-aliased glyph pixels lie close to the RGB line segment
//!    between local background and ink, whereas colorful natural textures scatter in 3D RGB space.
//! 3. Narrow horizontal stroke rhythm grouped into coherent horizontal text runs / multi-line bands.

use std::collections::HashMap;

use image::imageops::FilterType;
use image::{DynamicImage, RgbImage};

/// Estimate text density in `[0, 100]` for an RGB image.
/// - `0..=12`: pure photo or photo-in-screenshot with negligible chrome text
/// - `18..=41`: moderate text (short captions, few bubbles, photo + text card)
/// - `42..=100`: text-heavy (dense chat screenshots, articles, notices, receipts, documents)
pub fn detect_text_density(img: &RgbImage) -> u8 {
    let (w, h) = img.dimensions();
    if w < 64 || h < 64 {
        return 0;
    }

    // Normalize width to ~260–320px so stroke widths and tile sizes stay scale-invariant.
    let owned: RgbImage;
    let work: &RgbImage = if w > 360 {
        let target_w = 320u32;
        let target_h = ((u64::from(h) * u64::from(target_w)) / u64::from(w)).max(64) as u32;
        owned = DynamicImage::ImageRgb8(img.clone())
            .resize_exact(target_w, target_h, FilterType::Triangle)
            .to_rgb8();
        &owned
    } else {
        img
    };

    let (ww, wh) = work.dimensions();
    // Ultra-tall scrolling screenshots: average across up to 4 viewport slices.
    if wh > ww * 3 {
        let slice_h = ((ww as f32) * 2.0).round().clamp(120.0, wh as f32) as u32;
        let margin = (wh / 30).min(wh.saturating_sub(slice_h) / 2);
        let usable = wh.saturating_sub(slice_h + margin * 2);
        let starts: Vec<u32> = if usable == 0 {
            vec![margin]
        } else {
            vec![
                margin,
                margin + usable / 3,
                margin + (usable * 2) / 3,
                margin + usable,
            ]
        };
        let mut sum = 0u32;
        for y0 in &starts {
            let sub = image::imageops::crop_imm(work, 0, *y0, ww, slice_h).to_image();
            sum += u32::from(score_viewport(&sub, true));
        }
        return (sum / starts.len() as u32).min(100) as u8;
    }

    score_viewport(work, false)
}

pub fn detect_text_density_dyn(img: &DynamicImage) -> u8 {
    detect_text_density(&img.to_rgb8())
}

#[inline]
fn luma(c: [u8; 3]) -> i32 {
    (299 * i32::from(c[0]) + 587 * i32::from(c[1]) + 114 * i32::from(c[2])) / 1000
}

#[inline]
fn max_diff(a: [u8; 3], b: [u8; 3]) -> u16 {
    u16::from(a[0].abs_diff(b[0]))
        .max(u16::from(a[1].abs_diff(b[1])))
        .max(u16::from(a[2].abs_diff(b[2])))
}

#[inline]
fn l1_diff(a: [u8; 3], b: [u8; 3]) -> u16 {
    u16::from(a[0].abs_diff(b[0])) + u16::from(a[1].abs_diff(b[1])) + u16::from(a[2].abs_diff(b[2]))
}

/// Evaluate whether a small local tile contains rendered text strokes on a flat background.
fn is_text_tile(img: &RgbImage, x0: u32, y0: u32, x1: u32, y1: u32, max_stroke_w: u32) -> bool {
    let tw = x1 - x0;
    let th = y1 - y0;
    let area = tw * th;
    if area < 64 {
        return false;
    }

    // 1. Dominant local background color (5-bit RGB quantization + refined mean).
    let mut bins: HashMap<u16, u32> = HashMap::with_capacity(32);
    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y).0;
            let key = ((u16::from(p[0] >> 3)) << 10)
                | ((u16::from(p[1] >> 3)) << 5)
                | u16::from(p[2] >> 3);
            *bins.entry(key).or_insert(0) += 1;
        }
    }
    let Some((&peak_key, &peak_cnt)) = bins.iter().max_by_key(|&(_, c)| c) else {
        return false;
    };
    // Quick reject: if even the peak bin is tiny, the tile is busy/gradient photography.
    if (peak_cnt as f32 / area as f32) < 0.22 {
        return false;
    }
    let approx = [
        (((peak_key >> 10) & 31) as u8) * 8 + 4,
        (((peak_key >> 5) & 31) as u8) * 8 + 4,
        ((peak_key & 31) as u8) * 8 + 4,
    ];

    let (mut br, mut bg_g, mut bb, mut bn) = (0u64, 0u64, 0u64, 0u32);
    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y).0;
            if max_diff(p, approx) <= 14 {
                br += u64::from(p[0]);
                bg_g += u64::from(p[1]);
                bb += u64::from(p[2]);
                bn += 1;
            }
        }
    }
    if bn == 0 {
        return false;
    }
    let bg = [
        (br / u64::from(bn)) as u8,
        (bg_g / u64::from(bn)) as u8,
        (bb / u64::from(bn)) as u8,
    ];
    let bg_l = luma(bg);

    // 2. Separate background vs. darker/lighter ink strokes.
    let mut bg_count = 0u32;
    let mut dark_count = 0u32;
    let mut light_count = 0u32;
    let (mut dr, mut dg, mut db) = (0u64, 0u64, 0u64);
    let (mut lr, mut lg, mut lb) = (0u64, 0u64, 0u64);

    for y in y0..y1 {
        for x in x0..x1 {
            let p = img.get_pixel(x, y).0;
            if l1_diff(p, bg) <= 28 && max_diff(p, bg) <= 14 {
                bg_count += 1;
                continue;
            }
            let dl = luma(p) - bg_l;
            if dl <= -28 {
                dark_count += 1;
                dr += u64::from(p[0]);
                dg += u64::from(p[1]);
                db += u64::from(p[2]);
            } else if dl >= 28 {
                light_count += 1;
                lr += u64::from(p[0]);
                lg += u64::from(p[1]);
                lb += u64::from(p[2]);
            }
        }
    }

    let bg_share = bg_count as f32 / area as f32;
    if !(0.36..=0.93).contains(&bg_share) {
        return false;
    }

    let total_ink = dark_count + light_count;
    if total_ink < 5 {
        return false;
    }
    let dark_is_dom = dark_count >= light_count;
    let dom_ink = if dark_is_dom { dark_count } else { light_count };
    // Rendered text on a flat background has consistent polarity (dark-on-light or light-on-dark).
    if (dom_ink as f32 / total_ink as f32) < 0.78 {
        return false;
    }
    let ink_share = dom_ink as f32 / area as f32;
    if !(0.04..=0.56).contains(&ink_share) {
        return false;
    }

    let ink = if dark_is_dom {
        [
            (dr / u64::from(dark_count)) as u8,
            (dg / u64::from(dark_count)) as u8,
            (db / u64::from(dark_count)) as u8,
        ]
    } else {
        [
            (lr / u64::from(light_count)) as u8,
            (lg / u64::from(light_count)) as u8,
            (lb / u64::from(light_count)) as u8,
        ]
    };

    // 3. Linear-blend RGB segment fit + horizontal narrow-stroke rhythm.
    let vx = i32::from(ink[0]) - i32::from(bg[0]);
    let vy = i32::from(ink[1]) - i32::from(bg[1]);
    let vz = i32::from(ink[2]) - i32::from(bg[2]);
    let len_sq = (vx * vx + vy * vy + vz * vz).max(1) as f32;

    let mut on_segment = 0u32;
    let mut active_rows = 0u32;
    let mut narrow_runs = 0u32;
    let mut wide_runs = 0u32;
    let mut transitions = 0u32;

    for y in y0..y1 {
        let mut in_stroke = false;
        let mut run_len = 0u32;
        let mut row_transitions = 0u32;
        let mut row_narrow = 0u32;

        for x in x0..x1 {
            let p = img.get_pixel(x, y).0;
            let px = i32::from(p[0]) - i32::from(bg[0]);
            let py = i32::from(p[1]) - i32::from(bg[1]);
            let pz = i32::from(p[2]) - i32::from(bg[2]);
            let t = ((px * vx + py * vy + pz * vz) as f32 / len_sq).clamp(0.0, 1.0);
            let proj = [
                (f32::from(bg[0]) + t * vx as f32).round().clamp(0.0, 255.0) as u8,
                (f32::from(bg[1]) + t * vy as f32).round().clamp(0.0, 255.0) as u8,
                (f32::from(bg[2]) + t * vz as f32).round().clamp(0.0, 255.0) as u8,
            ];
            if max_diff(p, proj) <= 26 {
                on_segment += 1;
            }

            let dl = luma(p) - bg_l;
            let is_stroke = if dark_is_dom { dl <= -22 } else { dl >= 22 };
            if is_stroke {
                if !in_stroke {
                    in_stroke = true;
                    run_len = 1;
                    row_transitions += 1;
                } else {
                    run_len += 1;
                }
            } else if in_stroke {
                in_stroke = false;
                row_transitions += 1;
                if run_len <= max_stroke_w {
                    narrow_runs += 1;
                    row_narrow += 1;
                } else {
                    wide_runs += 1;
                }
                run_len = 0;
            }
        }
        if in_stroke {
            if run_len <= max_stroke_w {
                narrow_runs += 1;
                row_narrow += 1;
            } else {
                wide_runs += 1;
            }
        }
        transitions += row_transitions;
        if row_narrow >= 1 && row_transitions >= 2 {
            active_rows += 1;
        }
    }

    // Anti-aliased text sits cleanly on the bg -> ink RGB line; natural photo texture does not.
    if (on_segment as f32 / area as f32) < 0.80 {
        return false;
    }
    // Must contain multiple narrow character strokes across >= 3 scanlines (rejects solid bars/boxes).
    active_rows >= 3 && narrow_runs >= 5 && transitions >= 8 && narrow_runs >= wide_runs * 2
}

fn score_viewport(img: &RgbImage, is_slice: bool) -> u8 {
    let (w, h) = img.dimensions();
    // Skip very top status bar / bottom home indicator on single-screen images so a full-screen
    // photo with only a tiny clock doesn't pick up status-bar text.
    let y_start = if is_slice { 0 } else { (h * 4) / 100 };
    let y_end = if is_slice { h } else { (h * 96) / 100 };
    if y_end <= y_start + 24 {
        return 0;
    }

    let tile_w = (w / 14).clamp(14, 24);
    let tile_h = (w / 24).clamp(10, 16);
    let max_stroke_w = (tile_w / 4).clamp(3, 6);

    let cols = (w / tile_w) as usize;
    let rows = ((y_end - y_start) / tile_h) as usize;
    if cols < 4 || rows < 4 {
        return 0;
    }

    let mut grid = vec![false; rows * cols];
    for r in 0..rows {
        let ty0 = y_start + (r as u32) * tile_h;
        let ty1 = (ty0 + tile_h).min(y_end);
        for c in 0..cols {
            let tx0 = (c as u32) * tile_w;
            let tx1 = (tx0 + tile_w).min(w);
            grid[r * cols + c] = is_text_tile(img, tx0, ty0, tx1, ty1, max_stroke_w);
        }
    }

    // Spatial coherence: keep tiles that belong to a horizontal text run (len >= 2) or stacked text block.
    let mut kept = vec![false; rows * cols];
    let mut kept_count = 0usize;
    let mut text_rows = 0usize;

    for r in 0..rows {
        let mut row_has_run = false;
        let mut run = 0usize;
        for c in 0..cols {
            let idx = r * cols + c;
            if grid[idx] {
                run += 1;
                let horiz = (c > 0 && grid[idx - 1]) || (c + 1 < cols && grid[idx + 1]);
                let vert = (r > 0 && grid[idx - cols]) || (r + 1 < rows && grid[idx + cols]);
                if horiz || vert {
                    kept[idx] = true;
                    kept_count += 1;
                }
                if run >= 2 {
                    row_has_run = true;
                }
            } else {
                run = 0;
            }
        }
        if row_has_run {
            text_rows += 1;
        }
    }

    if kept_count == 0 {
        return 0;
    }

    let total_tiles = (rows * cols) as f32;
    let coverage = kept_count as f32 / total_tiles;
    // Cap 1-row headers/captions so photos with a tiny title bar stay well below the text threshold.
    let line_factor = match text_rows {
        0 => 0.25,
        1 => 0.55,
        2 => 0.85,
        _ => 1.0,
    };
    let raw = (coverage / 0.52).min(1.0) * 100.0 * line_factor;
    raw.round().clamp(0.0, 100.0) as u8
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    fn fill_rect(img: &mut RgbImage, x0: u32, y0: u32, w: u32, h: u32, c: [u8; 3]) {
        for y in y0..(y0 + h).min(img.height()) {
            for x in x0..(x0 + w).min(img.width()) {
                img.put_pixel(x, y, Rgb(c));
            }
        }
    }

    /// Paint synthetic glyph-like narrow vertical/horizontal strokes on a flat surface.
    fn paint_text_block(img: &mut RgbImage, x0: u32, y0: u32, w: u32, h: u32, ink: [u8; 3]) {
        let mut y = y0 + 2;
        while y + 6 < y0 + h {
            let mut x = x0 + 2;
            while x + 5 < x0 + w {
                // Synthetic character box (4x6) with thin strokes.
                for dy in 0..6 {
                    img.put_pixel(x, y + dy, Rgb(ink));
                    if dy == 0 || dy == 3 || dy == 5 {
                        img.put_pixel(x + 1, y + dy, Rgb(ink));
                        img.put_pixel(x + 2, y + dy, Rgb(ink));
                    }
                    if dy <= 3 {
                        img.put_pixel(x + 3, y + dy, Rgb(ink));
                    }
                }
                x += 6;
            }
            y += 10;
        }
    }

    fn paint_natural_photo(img: &mut RgbImage, x0: u32, y0: u32, w: u32, h: u32) {
        for y in y0..(y0 + h).min(img.height()) {
            for x in x0..(x0 + w).min(img.width()) {
                // Rich multi-hue continuous gradient + organic foliage-like variation.
                let r = ((x * 3 + y * 2) % 200 + 30) as u8;
                let g = (((x * 5) ^ (y * 7)) % 180 + 40) as u8;
                let b = ((y * 4 + (x / 2) * 3) % 210 + 25) as u8;
                img.put_pixel(x, y, Rgb([r, g, b]));
            }
        }
    }

    #[test]
    fn separates_photos_from_text_heavy_screenshots() {
        // 1. Pure natural photo -> near 0
        let mut photo = RgbImage::new(240, 360);
        paint_natural_photo(&mut photo, 0, 0, 240, 360);
        let photo_score = detect_text_density(&photo);
        assert!(photo_score <= 8, "pure photo should score low, got {photo_score}");

        // 2. WeChat screenshot showing a big photo with only a tiny top header -> still low (< 18)
        let mut photo_in_wechat = RgbImage::from_pixel(240, 360, Rgb([237, 237, 237]));
        paint_text_block(&mut photo_in_wechat, 80, 14, 80, 12, [25, 25, 25]);
        paint_natural_photo(&mut photo_in_wechat, 0, 34, 240, 290);
        let mixed_score = detect_text_density(&photo_in_wechat);
        assert!(mixed_score < 18, "photo inside WeChat screenshot should score < 18, got {mixed_score}");

        // 3. Dense WeChat text chat screenshot (light mode, white + green bubbles) -> high (>= 42)
        let mut chat = RgbImage::from_pixel(240, 360, Rgb([237, 237, 237]));
        let bubbles = [
            (36, 36, 150, 44, [255, 255, 255]),
            (54, 92, 150, 44, [149, 236, 105]),
            (36, 148, 160, 56, [255, 255, 255]),
            (50, 216, 154, 48, [149, 236, 105]),
            (36, 276, 156, 52, [255, 255, 255]),
        ];
        for (x, y, w, h, fill) in bubbles {
            fill_rect(&mut chat, x, y, w, h, fill);
            paint_text_block(&mut chat, x + 6, y + 4, w - 12, h - 8, [25, 25, 25]);
        }
        let chat_score = detect_text_density(&chat);
        assert!(chat_score >= 42, "dense chat screenshot should score >= 42, got {chat_score}");

        // 4. Dense dark-mode article / notice screenshot -> high (>= 50)
        let mut dark_doc = RgbImage::from_pixel(240, 360, Rgb([22, 22, 24]));
        paint_text_block(&mut dark_doc, 16, 28, 208, 300, [235, 235, 238]);
        let dark_score = detect_text_density(&dark_doc);
        assert!(dark_score >= 50, "dense dark-mode text screenshot should score >= 50, got {dark_score}");

        assert!(chat_score > mixed_score && mixed_score >= photo_score);
    }

    #[test]
    fn rejects_blank_and_solid_ui_blocks() {
        let blank = RgbImage::from_pixel(240, 360, Rgb([255, 255, 255]));
        assert_eq!(detect_text_density(&blank), 0);

        let mut cards = RgbImage::from_pixel(240, 360, Rgb([237, 237, 237]));
        fill_rect(&mut cards, 16, 40, 208, 80, [255, 255, 255]);
        fill_rect(&mut cards, 16, 140, 208, 80, [149, 236, 105]);
        assert!(detect_text_density(&cards) <= 5);
    }
}

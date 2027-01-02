//! Offline perceptual color palette ("色卡") extraction and 12-bucket color classification.
//! Works accurately on both camera photos and UI / WeChat screenshots (where a neutral light/dark
//! background surrounds colorful bubbles, red packets, badges, or embedded photos).

use image::RgbImage;

/// 12 perceptual color buckets indexed `0..12` (bitmask `1 << bucket as u32`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
#[repr(u8)]
pub enum ColorBucket {
    Red = 0,
    Orange = 1,
    Yellow = 2,
    Green = 3,
    Cyan = 4,
    Blue = 5,
    Purple = 6,
    Pink = 7,
    Brown = 8,
    White = 9,
    Gray = 10,
    Black = 11,
}

impl ColorBucket {
    pub const COUNT: usize = 12;

    pub const fn bit(self) -> i32 {
        1 << (self as u32)
    }

    pub const fn is_chromatic(self) -> bool {
        (self as u8) <= (Self::Brown as u8)
    }

    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().as_str() {
            "red" => Some(Self::Red),
            "orange" => Some(Self::Orange),
            "yellow" => Some(Self::Yellow),
            "green" => Some(Self::Green),
            "cyan" => Some(Self::Cyan),
            "blue" => Some(Self::Blue),
            "purple" => Some(Self::Purple),
            "pink" => Some(Self::Pink),
            "brown" => Some(Self::Brown),
            "white" => Some(Self::White),
            "gray" | "grey" => Some(Self::Gray),
            "black" => Some(Self::Black),
            _ => None,
        }
    }
}

/// Extracted color card summary for one image or video thumbnail.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ColorFacts {
    /// Comma-separated top dominant hex swatches (up to 5, e.g. `"#2e7d32,#ededed,#1a1a1a"`).
    pub palette: String,
    /// Bitmask of prominent perceptual `ColorBucket`s (`1 << bucket`).
    pub buckets: i32,
}

/// Classify an sRGB pixel into one of the 12 perceptual color buckets.
pub fn classify_rgb(r: u8, g: u8, b: u8) -> ColorBucket {
    let rf = f32::from(r) / 255.0;
    let gf = f32::from(g) / 255.0;
    let bf = f32::from(b) / 255.0;

    let max = rf.max(gf).max(bf);
    let min = rf.min(gf).min(bf);
    let delta = max - min;
    let val = max;
    let lum = 0.5 * (max + min);
    let sat = if max > 1e-6 { delta / max } else { 0.0 };

    // Achromatic checks first
    if val < 0.14 || (lum < 0.10 && sat < 0.35) {
        return ColorBucket::Black;
    }
    if (val > 0.87 && sat < 0.12) || (lum > 0.90 && sat < 0.18) {
        return ColorBucket::White;
    }
    if sat < 0.14 || delta < 0.07 {
        if lum >= 0.82 {
            return ColorBucket::White;
        }
        if lum <= 0.18 {
            return ColorBucket::Black;
        }
        return ColorBucket::Gray;
    }

    let mut hue = if (max - rf).abs() < 1e-6 {
        60.0 * (((gf - bf) / delta) % 6.0)
    } else if (max - gf).abs() < 1e-6 {
        60.0 * ((bf - rf) / delta + 2.0)
    } else {
        60.0 * ((rf - gf) / delta + 4.0)
    };
    if hue < 0.0 {
        hue += 360.0;
    }

    // Warm dark tones read perceptually as brown (wood, earth, coffee, autumn foliage)
    if (10.0..48.0).contains(&hue) && val < 0.62 && lum < 0.48 && sat >= 0.18 {
        return ColorBucket::Brown;
    }

    // Pink: magenta-pink hues OR bright pastel reds (keep WeChat red #fa5151 at lum ~0.65 as Red)
    if (305.0..345.0).contains(&hue) {
        return ColorBucket::Pink;
    }
    if (hue >= 345.0 || hue < 12.0) && lum > 0.70 {
        return ColorBucket::Pink;
    }

    if hue >= 345.0 || hue < 15.0 {
        ColorBucket::Red
    } else if hue < 44.0 {
        ColorBucket::Orange
    } else if hue < 72.0 {
        ColorBucket::Yellow
    } else if hue < 162.0 {
        ColorBucket::Green
    } else if hue < 200.0 {
        ColorBucket::Cyan
    } else if hue < 258.0 {
        ColorBucket::Blue
    } else {
        ColorBucket::Purple
    }
}

fn rgb_sat(r: u8, g: u8, b: u8) -> f32 {
    let max = r.max(g).max(b);
    if max == 0 {
        return 0.0;
    }
    let min = r.min(g).min(b);
    f32::from(max - min) / f32::from(max)
}

/// Weighted perceptual RGB distance (redmean-style approximation, fast and smooth).
fn color_dist(a: [u8; 3], b: [u8; 3]) -> f32 {
    let dr = f32::from(a[0]) - f32::from(b[0]);
    let dg = f32::from(a[1]) - f32::from(b[1]);
    let db = f32::from(a[2]) - f32::from(b[2]);
    let rmean = 0.5 * (f32::from(a[0]) + f32::from(b[0]));
    let wr = 2.0 + rmean / 256.0;
    let wg = 4.0;
    let wb = 2.0 + (255.0 - rmean) / 256.0;
    (wr * dr * dr + wg * dg * dg + wb * db * db).sqrt()
}

/// Extract up to 5 dominant hex swatches and perceptual color bucket bitmask from an RGB image.
/// Samples up to `64 × 64` pixels uniformly so runtime stays under ~0.5 ms per thumbnail.
pub fn extract_color_facts(rgb: &RgbImage) -> ColorFacts {
    let (w, h) = rgb.dimensions();
    if w == 0 || h == 0 {
        return ColorFacts { palette: String::new(), buckets: 0 };
    }

    let cols = w.min(64);
    let rows = h.min(64);
    let total = u64::from(cols) * u64::from(rows);

    // 16 x 16 x 16 quantized color histogram (4096 bins)
    let mut bin_count = vec![0u32; 4096];
    let mut bin_r = vec![0u32; 4096];
    let mut bin_g = vec![0u32; 4096];
    let mut bin_b = vec![0u32; 4096];

    let mut bucket_counts = [0u32; ColorBucket::COUNT];
    let mut bucket_sat_sum = [0f32; ColorBucket::COUNT];

    for gy in 0..rows {
        let py = ((u64::from(gy) * u64::from(h)) / u64::from(rows)) as u32;
        for gx in 0..cols {
            let px = ((u64::from(gx) * u64::from(w)) / u64::from(cols)) as u32;
            let p = rgb.get_pixel(px, py).0;
            let (r, g, b) = (p[0], p[1], p[2]);

            let idx = ((usize::from(r >> 4)) << 8) | ((usize::from(g >> 4)) << 4) | usize::from(b >> 4);
            bin_count[idx] += 1;
            bin_r[idx] += u32::from(r);
            bin_g[idx] += u32::from(g);
            bin_b[idx] += u32::from(b);

            let bucket = classify_rgb(r, g, b);
            let bi = bucket as usize;
            bucket_counts[bi] += 1;
            bucket_sat_sum[bi] += rgb_sat(r, g, b);
        }
    }

    // 1. Build perceptual bucket bitmask
    let total_f = total as f32;
    let mut buckets = 0i32;

    let mut best_any = (0usize, 0u32);
    let mut best_chroma = (0usize, 0u32, 0f32);

    for bi in 0..ColorBucket::COUNT {
        let cnt = bucket_counts[bi];
        if cnt > best_any.1 {
            best_any = (bi, cnt);
        }
        let ratio = cnt as f32 / total_f;
        let is_chroma = bi <= ColorBucket::Brown as usize;
        if is_chroma {
            let avg_sat = if cnt > 0 { bucket_sat_sum[bi] / cnt as f32 } else { 0.0 };
            if cnt > best_chroma.1 {
                best_chroma = (bi, cnt, avg_sat);
            }
            // Chromatic colors qualify at >= 5.5% coverage (catches WeChat bubbles, red packets,
            // banners, or prominent objects even on neutral light/dark backgrounds).
            if ratio >= 0.055 {
                buckets |= 1 << bi;
            }
        }
    }

    // If no chromatic bucket hit 5.5%, promote a vivid focal accent (>= 3.2% and avg sat >= 0.36).
    let chromatic_mask = (1 << (ColorBucket::Brown as u32 + 1)) - 1;
    if (buckets & chromatic_mask) == 0 && best_chroma.1 > 0 {
        let ratio = best_chroma.1 as f32 / total_f;
        if ratio >= 0.032 && best_chroma.2 >= 0.36 {
            buckets |= 1 << best_chroma.0;
        }
    }

    // Neutral buckets require meaningful share so random shadows/margins don't flood white/black/gray.
    let white_ratio = bucket_counts[ColorBucket::White as usize] as f32 / total_f;
    let gray_ratio = bucket_counts[ColorBucket::Gray as usize] as f32 / total_f;
    let black_ratio = bucket_counts[ColorBucket::Black as usize] as f32 / total_f;
    let neutral_total = white_ratio + gray_ratio + black_ratio;

    if white_ratio >= 0.28 || (best_any.0 == ColorBucket::White as usize && white_ratio >= 0.22) {
        buckets |= ColorBucket::White.bit();
    }
    if black_ratio >= 0.28 || (best_any.0 == ColorBucket::Black as usize && black_ratio >= 0.22) {
        buckets |= ColorBucket::Black.bit();
    }
    if gray_ratio >= 0.32 || (neutral_total >= 0.78 && gray_ratio >= 0.20) {
        buckets |= ColorBucket::Gray.bit();
    }

    if buckets == 0 && best_any.1 > 0 {
        buckets |= 1 << best_any.0;
    }

    // 2. Extract up to 5 visually distinct representative swatches
    struct BinEntry {
        rgb: [u8; 3],
        count: u32,
        score: f32,
    }
    let mut entries: Vec<BinEntry> = Vec::with_capacity(128);
    for idx in 0..4096 {
        let cnt = bin_count[idx];
        if cnt == 0 {
            continue;
        }
        let r = (bin_r[idx] / cnt) as u8;
        let g = (bin_g[idx] / cnt) as u8;
        let b = (bin_b[idx] / cnt) as u8;
        let sat = rgb_sat(r, g, b);
        // Gentle chromatic boost so key subject colors appear alongside neutral backgrounds.
        let score = cnt as f32 * (1.0 + 0.75 * sat);
        entries.push(BinEntry { rgb: [r, g, b], count: cnt, score });
    }
    entries.sort_by(|a, b| b.score.total_cmp(&a.score));

    let mut picked: Vec<([u8; 3], u32)> = Vec::with_capacity(5);
    let min_support = (total as u32 / 180).max(2);
    for threshold in [85.0f32, 46.0f32] {
        for e in &entries {
            if picked.len() >= 5 {
                break;
            }
            if e.count < min_support && !picked.is_empty() {
                continue;
            }
            if picked.iter().all(|(p, _)| color_dist(*p, e.rgb) >= threshold) {
                picked.push((e.rgb, e.count));
            }
        }
    }
    if picked.is_empty() {
        if let Some(first) = entries.first() {
            picked.push((first.rgb, first.count));
        }
    }
    picked.sort_by(|a, b| b.1.cmp(&a.1));

    let palette = picked
        .into_iter()
        .map(|([r, g, b], _)| format!("#{r:02x}{g:02x}{b:02x}"))
        .collect::<Vec<_>>()
        .join(",");

    ColorFacts { palette, buckets }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgb;

    #[test]
    fn classifies_primary_and_wechat_colors_accurately() {
        assert_eq!(classify_rgb(229, 57, 53), ColorBucket::Red);
        assert_eq!(classify_rgb(250, 81, 81), ColorBucket::Red); // WeChat red packet
        assert_eq!(classify_rgb(251, 140, 0), ColorBucket::Orange);
        assert_eq!(classify_rgb(253, 216, 53), ColorBucket::Yellow);
        assert_eq!(classify_rgb(149, 236, 105), ColorBucket::Green); // WeChat green bubble
        assert_eq!(classify_rgb(62, 181, 117), ColorBucket::Green); // WeChat dark-mode green bubble
        assert_eq!(classify_rgb(0, 172, 193), ColorBucket::Cyan);
        assert_eq!(classify_rgb(22, 119, 255), ColorBucket::Blue);
        assert_eq!(classify_rgb(142, 36, 170), ColorBucket::Purple);
        assert_eq!(classify_rgb(236, 64, 122), ColorBucket::Pink);
        assert_eq!(classify_rgb(121, 85, 72), ColorBucket::Brown);
        assert_eq!(classify_rgb(237, 237, 237), ColorBucket::White);
        assert_eq!(classify_rgb(140, 140, 140), ColorBucket::Gray);
        assert_eq!(classify_rgb(18, 18, 18), ColorBucket::Black);
    }

    #[test]
    fn detects_wechat_green_and_red_packet_inside_light_screenshot() {
        // Simulate a 120x200 light WeChat screenshot (#ededed bg) with green bubbles (~12%) & red packet (~8%)
        let mut img = RgbImage::from_pixel(120, 200, Rgb([237, 237, 237]));
        for y in 20..50 {
            for x in 20..108 {
                img.put_pixel(x, y, Rgb([149, 236, 105])); // WeChat green bubble
            }
        }
        for y in 80..112 {
            for x in 30..92 {
                img.put_pixel(x, y, Rgb([250, 81, 81])); // Red packet
            }
        }
        let facts = extract_color_facts(&img);
        assert_ne!(facts.buckets & ColorBucket::White.bit(), 0);
        assert_ne!(facts.buckets & ColorBucket::Green.bit(), 0);
        assert_ne!(facts.buckets & ColorBucket::Red.bit(), 0);
        assert_eq!(facts.buckets & ColorBucket::Blue.bit(), 0);
        let swatches: Vec<&str> = facts.palette.split(',').collect();
        assert_eq!(swatches.len(), 3);
        assert!(swatches.iter().all(|s| s.starts_with('#') && s.len() == 7));
    }

    #[test]
    fn extracts_diverse_swatches_for_multi_color_photo() {
        let mut img = RgbImage::new(120, 120);
        for y in 0..120 {
            for x in 0..120 {
                let c = if y < 50 {
                    Rgb([30, 136, 229]) // Blue sky
                } else if y < 90 {
                    Rgb([56, 142, 60]) // Green trees
                } else {
                    Rgb([121, 85, 72]) // Brown earth
                };
                img.put_pixel(x, y, c);
            }
        }
        let facts = extract_color_facts(&img);
        assert_ne!(facts.buckets & ColorBucket::Blue.bit(), 0);
        assert_ne!(facts.buckets & ColorBucket::Green.bit(), 0);
        assert_ne!(facts.buckets & ColorBucket::Brown.bit(), 0);
        assert_eq!(facts.buckets & ColorBucket::White.bit(), 0);
        assert_eq!(facts.palette.split(',').count(), 3);
    }
}

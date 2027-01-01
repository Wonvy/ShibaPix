//! Offline visual detector for mobile chat-log screenshots (WeChat, QQ, iMessage, WhatsApp,
//! Telegram, DingTalk, Feishu, WeCom, etc.).
//!
//! Designed for precision-first cleanup workflows ("filter, review, then delete"): relies on
//! conversation UI geometry (uniform vertical outer gutters, aligned left/right avatar columns,
//! asymmetric non-full-width flat-fill bubbles with internal text contrast, and per-side color
//! consistency) rather than naive global green-pixel counts.

use std::collections::HashMap;

use image::imageops::FilterType;
use image::{DynamicImage, Rgb, RgbImage};

/// Confidence that an image is a mobile chat-conversation screenshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Default)]
#[repr(u8)]
pub enum ChatConfidence {
    #[default]
    None = 0,
    /// Clear chat-conversation cues when the file is already known to be a screenshot.
    Likely = 1,
    /// High-confidence conversation geometry (aligned avatar+bubble layout or clear two-sided
    /// staggered bubbles). Safe to apply even to uncategorized or chat-saved vertical images
    /// that have no camera EXIF.
    Strong = 2,
}

impl ChatConfidence {
    pub fn as_u8(self) -> u8 {
        self as u8
    }

    pub fn from_u8(v: u8) -> Self {
        match v {
            2.. => Self::Strong,
            1 => Self::Likely,
            _ => Self::None,
        }
    }
}

/// Inspect an RGB image (thumbnail or decoded photo) and rate whether it shows a mobile chat log.
/// Tall scrolling screenshots (`height / width > 2.65`) are evaluated across multiple viewport slices.
pub fn detect_chat_screenshot(img: &RgbImage) -> ChatConfidence {
    let (w, h) = img.dimensions();
    if w < 48 || h < 80 {
        return ChatConfidence::None;
    }
    // Require vertical / portrait mobile screen proportions.
    if u64::from(h) * 100 < u64::from(w) * 125 {
        return ChatConfidence::None;
    }

    // Downsample large images to a fast, consistent working width (~180px) before slicing.
    let owned: RgbImage;
    let work: &RgbImage = if w > 220 {
        let target_w = 180u32;
        let target_h = ((u64::from(h) * u64::from(target_w)) / u64::from(w)).max(80) as u32;
        owned = DynamicImage::ImageRgb8(img.clone())
            .resize_exact(target_w, target_h, FilterType::Triangle)
            .to_rgb8();
        &owned
    } else {
        img
    };

    let (ww, wh) = work.dimensions();
    if f32::from(wh as u16) / f32::from(ww as u16).max(1.0) > 2.65 || wh > ww * 3 {
        let slice_h = ((ww as f32) * 2.05).round().clamp(100.0, wh as f32) as u32;
        let margin = (wh / 25).min(wh.saturating_sub(slice_h) / 2);
        let usable = wh.saturating_sub(slice_h + margin * 2);
        let starts: Vec<u32> = if usable == 0 {
            vec![margin]
        } else {
            vec![margin, margin + usable / 2, margin + usable]
        };
        let mut best = ChatConfidence::None;
        for y0 in starts {
            let sub = image::imageops::crop_imm(work, 0, y0, ww, slice_h).to_image();
            let conf = analyse_viewport(&sub, true);
            if conf > best {
                best = conf;
                if best == ChatConfidence::Strong {
                    break;
                }
            }
        }
        return best;
    }

    analyse_viewport(work, false)
}

/// Convenience wrapper for `DynamicImage`.
pub fn detect_chat_screenshot_dyn(img: &DynamicImage) -> ChatConfidence {
    detect_chat_screenshot(&img.to_rgb8())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Side {
    Left,
    Right,
}

#[derive(Debug, Clone, Copy)]
struct DetectedBubble {
    avatar_x0: u32,
    avatar_w: u32,
    fill: [u8; 3],
    has_text: bool,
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

#[inline]
fn luma(c: [u8; 3]) -> i32 {
    (299 * i32::from(c[0]) + 587 * i32::from(c[1]) + 114 * i32::from(c[2])) / 1000
}

#[inline]
fn saturation(c: [u8; 3]) -> u8 {
    c[0].max(c[1]).max(c[2]) - c[0].min(c[1]).min(c[2])
}

#[inline]
fn is_bg_pixel(p: [u8; 3], bg: [u8; 3]) -> bool {
    // Absorbs JPEG quality-84 noise on flat backgrounds while keeping #F2F3F5 (Feishu/DingTalk)
    // and #F1F2F6 (QQ) cleanly separated from #FFFFFF bubbles.
    l1_diff(p, bg) <= 24 && max_diff(p, bg) <= 11
}

/// Estimate the canvas background color from the outer left/right gutter strips.
/// Returns `(bg_rgb, gutter_purity)`.
fn estimate_gutter_bg(img: &RgbImage, y_top: u32, y_bot: u32) -> Option<([u8; 3], f32)> {
    let w = img.width();
    let gutter_w = ((w * 3) / 100).max(2).min(w / 10);
    let mut bins: HashMap<u16, u32> = HashMap::new();
    let mut total = 0u32;

    let mut visit = |p: Rgb<u8>| {
        let key = ((u16::from(p[0] >> 3)) << 10) | ((u16::from(p[1] >> 3)) << 5) | u16::from(p[2] >> 3);
        *bins.entry(key).or_insert(0) += 1;
        total += 1;
    };

    for y in y_top..y_bot {
        for x in 0..gutter_w {
            visit(*img.get_pixel(x, y));
        }
        for x in (w - gutter_w)..w {
            visit(*img.get_pixel(x, y));
        }
    }
    if total == 0 {
        return None;
    }

    let (&peak_key, _) = bins.iter().max_by_key(|&(_, &c)| c)?;
    let approx = [
        (((peak_key >> 10) & 31) as u8) * 8 + 4,
        (((peak_key >> 5) & 31) as u8) * 8 + 4,
        ((peak_key & 31) as u8) * 8 + 4,
    ];

    let (mut sr, mut sg, mut sb, mut n) = (0u64, 0u64, 0u64, 0u32);
    for y in y_top..y_bot {
        for x in (0..gutter_w).chain((w - gutter_w)..w) {
            let p = img.get_pixel(x, y).0;
            if max_diff(p, approx) <= 14 {
                sr += u64::from(p[0]);
                sg += u64::from(p[1]);
                sb += u64::from(p[2]);
                n += 1;
            }
        }
    }
    if n == 0 {
        return None;
    }
    let bg = [(sr / u64::from(n)) as u8, (sg / u64::from(n)) as u8, (sb / u64::from(n)) as u8];

    let mut pure = 0u32;
    for y in y_top..y_bot {
        for x in (0..gutter_w).chain((w - gutter_w)..w) {
            if max_diff(img.get_pixel(x, y).0, bg) <= 14 {
                pure += 1;
            }
        }
    }
    Some((bg, pure as f32 / total as f32))
}

#[derive(Debug, Clone, Copy)]
struct BubbleInterior {
    fill: [u8; 3],
    has_text: bool,
}

/// Verify that a candidate rectangle looks like a flat-filled UI message bubble (not a photo,
/// sticker, or bare text directly on the canvas background).
fn analyse_bubble_box(
    img: &RgbImage,
    bg: [u8; 3],
    bx0: u32,
    by0: u32,
    bx1: u32,
    by1: u32,
    strict_solidity: f32,
) -> Option<BubbleInterior> {
    let w = img.width();
    let bw = bx1.saturating_sub(bx0);
    let bh = by1.saturating_sub(by0);
    if bw < ((w * 8) / 100).max(8) || bw > (w * 76) / 100 || bh < ((w * 5) / 100).max(6) {
        return None;
    }

    // Inset 1px to avoid anti-aliased rounded borders & JPEG ringing at the bubble edge.
    let ix0 = (bx0 + 1).min(bx1.saturating_sub(1));
    let ix1 = bx1.saturating_sub(1).max(ix0 + 1);
    let iy0 = (by0 + 1).min(by1.saturating_sub(1));
    let iy1 = by1.saturating_sub(1).max(iy0 + 1);
    let inner_area = (ix1 - ix0) * (iy1 - iy0);
    if inner_area < 20 {
        return None;
    }

    // Find the dominant non-background color inside the bubble (its flat fill).
    let mut bins: HashMap<u16, u32> = HashMap::new();
    let mut non_bg = 0u32;
    for y in iy0..iy1 {
        for x in ix0..ix1 {
            let p = img.get_pixel(x, y).0;
            if !is_bg_pixel(p, bg) {
                non_bg += 1;
                let key = ((u16::from(p[0] >> 3)) << 10)
                    | ((u16::from(p[1] >> 3)) << 5)
                    | u16::from(p[2] >> 3);
                *bins.entry(key).or_insert(0) += 1;
            }
        }
    }

    // A solid UI bubble fills almost all of its bounding rectangle (rounded corners lose <= ~15%).
    let solidity = non_bg as f32 / inner_area as f32;
    if solidity < strict_solidity {
        return None;
    }

    let (&peak_key, _) = bins.iter().max_by_key(|&(_, &c)| c)?;
    let approx = [
        (((peak_key >> 10) & 31) as u8) * 8 + 4,
        (((peak_key >> 5) & 31) as u8) * 8 + 4,
        ((peak_key & 31) as u8) * 8 + 4,
    ];
    let (mut sr, mut sg, mut sb, mut n) = (0u64, 0u64, 0u64, 0u32);
    for y in iy0..iy1 {
        for x in ix0..ix1 {
            let p = img.get_pixel(x, y).0;
            if !is_bg_pixel(p, bg) && max_diff(p, approx) <= 16 {
                sr += u64::from(p[0]);
                sg += u64::from(p[1]);
                sb += u64::from(p[2]);
                n += 1;
            }
        }
    }
    if n == 0 {
        return None;
    }
    let fill = [(sr / u64::from(n)) as u8, (sg / u64::from(n)) as u8, (sb / u64::from(n)) as u8];

    // Bubble fill must clearly separate from canvas bg (eliminates Moments / articles / chat lists).
    if l1_diff(fill, bg) < 24 && max_diff(fill, bg) < 12 {
        return None;
    }

    let fill_luma = luma(fill);
    let mut fill_count = 0u32;
    let mut text_count = 0u32;
    let mut h_transitions = 0u32;
    let mut rows_with_text = 0u32;

    for y in iy0..iy1 {
        let mut prev_text = false;
        let mut row_text = 0u32;
        for x in ix0..ix1 {
            let p = img.get_pixel(x, y).0;
            let is_fill = l1_diff(p, fill) <= 32 && max_diff(p, fill) <= 16;
            let is_text = !is_fill && (luma(p) - fill_luma).abs() >= 26;
            if is_fill {
                fill_count += 1;
            }
            if is_text {
                text_count += 1;
                row_text += 1;
            }
            if x > ix0 && is_text != prev_text {
                h_transitions += 1;
            }
            prev_text = is_text;
        }
        if row_text >= 2 {
            rows_with_text += 1;
        }
    }

    let fill_share = fill_count as f32 / inner_area as f32;
    let text_share = text_count as f32 / inner_area as f32;
    let clean_ui_share = (fill_count + text_count) as f32 / inner_area as f32;

    // Flat UI bubble interior: substantial uniform fill, not a busy photo/meme with 20 colors.
    if fill_share < 0.28 || clean_ui_share < 0.58 {
        return None;
    }

    let has_text = (0.015..=0.62).contains(&text_share) && h_transitions >= 4 && rows_with_text >= 2;
    Some(BubbleInterior { fill, has_text })
}

/// Detect whether `fill` is a recognizable chat-bubble accent or classic chat surface color.
fn is_known_accent_bubble(fill: [u8; 3]) -> bool {
    let [r, g, b] = fill;
    let (ri, gi, bi) = (i32::from(r), i32::from(g), i32::from(b));
    // WeChat light green (#95EC69) & WhatsApp light green (#DCF8C6 / #E7FFDB) & SMS green (#34C759)
    let light_green = gi >= 175 && gi > ri + 16 && gi > bi + 22;
    // WeChat dark green (#3EB575 / #2B9E5C) & WhatsApp dark green (#005C4B / #075E54)
    let dark_green = gi >= 75 && gi > ri + 25 && gi >= bi + 10;
    // iMessage / QQ / Telegram bright blue (#007AFF, #0099FF, #0A84FF, #389BFF)
    let bright_blue = bi >= 180 && bi > ri + 50 && bi >= gi;
    // DingTalk / Feishu / WeCom soft sky-blue (#CCE4FF, #D6E8FF, #C7E0FF)
    let soft_blue = bi >= 220 && gi >= 195 && bi > ri + 14;
    light_green || dark_green || bright_blue || soft_blue
}

fn is_known_chat_palette(fill: [u8; 3], bg: [u8; 3]) -> bool {
    if is_known_accent_bubble(fill) {
        return true;
    }
    let bg_sat = saturation(bg);
    let fill_sat = saturation(fill);
    let bg_l = luma(bg);
    let fill_l = luma(fill);
    // Classic light chat canvas (#EDEDED / #F1F2F6 / #F2F3F5) + pure white bubble (#FFFFFF)
    let white_on_light_gray = bg_sat <= 16 && fill_sat <= 14 && (220..=247).contains(&bg_l) && fill_l >= 248;
    // Classic dark chat canvas (#111111 / #191919 / #000000) + dark-gray bubble (#262626..#3A3A3A)
    let dark_gray_on_dark = bg_sat <= 16 && fill_sat <= 16 && bg_l <= 28 && (32..=68).contains(&fill_l);
    // Classic iMessage light canvas (#FFFFFF) + soft-gray bubble (#E5E5EA / #E9E9EB)
    let gray_on_white = bg_sat <= 14 && fill_sat <= 14 && bg_l >= 246 && (212..=240).contains(&fill_l);
    white_on_light_gray || dark_gray_on_dark || gray_on_white
}

/// Detect whether the image has a chat-style top navigation bar or bottom input bar.
fn detect_chrome_bars(img: &RgbImage, bg: [u8; 3]) -> bool {
    let (w, h) = img.dimensions();
    let check_horizontal_edge = |y_start: u32, y_end: u32| -> bool {
        let x0 = (w * 5) / 100;
        let x1 = (w * 95) / 100;
        let span = x1.saturating_sub(x0).max(1);
        for y in y_start.max(1)..y_end.min(h.saturating_sub(1)) {
            let mut uniform_step = 0u32;
            let mut sign_pos = 0u32;
            let mut sign_neg = 0u32;
            for x in x0..x1 {
                let dl = luma(img.get_pixel(x, y).0) - luma(img.get_pixel(x, y - 1).0);
                if dl.abs() >= 6 {
                    uniform_step += 1;
                    if dl > 0 {
                        sign_pos += 1;
                    } else {
                        sign_neg += 1;
                    }
                }
            }
            let consistent = sign_pos.max(sign_neg) as f32 / span as f32;
            if uniform_step as f32 / span as f32 >= 0.72 && consistent >= 0.68 {
                return true;
            }
        }
        false
    };

    let top_edge = check_horizontal_edge((h * 6) / 100, (h * 16) / 100);
    let bot_edge = check_horizontal_edge((h * 84) / 100, (h * 95) / 100);
    if top_edge || bot_edge {
        return true;
    }

    // Also check if top header strip (4%..10%) is mostly flat near `bg` (common in WeChat/QQ where
    // header matches canvas color with a subtle hairline divider lost in JPEG compression).
    let mut top_match = 0u32;
    let mut top_total = 0u32;
    for y in ((h * 4) / 100)..((h * 10) / 100) {
        for x in 0..w {
            if max_diff(img.get_pixel(x, y).0, bg) <= 22 {
                top_match += 1;
            }
            top_total += 1;
        }
    }
    let mut bot_flat = 0u32;
    let mut bot_total = 0u32;
    for y in ((h * 90) / 100)..((h * 97) / 100) {
        for x in 0..w {
            let dl = (luma(img.get_pixel(x, y).0) - luma(bg)).abs();
            if dl <= 28 {
                bot_flat += 1;
            }
            bot_total += 1;
        }
    }
    top_total > 0
        && bot_total > 0
        && (top_match as f32 / top_total as f32) >= 0.75
        && (bot_flat as f32 / bot_total as f32) >= 0.70
}

fn margin_bg_fraction(img: &RgbImage, bg: [u8; 3], x0: u32, x1: u32, y0: u32, y1: u32) -> f32 {
    if x1 <= x0 || y1 <= y0 {
        return 0.0;
    }
    let mut bg_n = 0u32;
    let total = (x1 - x0) * (y1 - y0);
    for y in y0..y1 {
        for x in x0..x1 {
            if is_bg_pixel(img.get_pixel(x, y).0, bg) {
                bg_n += 1;
            }
        }
    }
    bg_n as f32 / total as f32
}

/// Try to match a band `[y0..y1]` as a left or right avatar + message bubble.
fn match_avatar_bubble(
    img: &RgbImage,
    bg: [u8; 3],
    y0: u32,
    y1: u32,
    side: Side,
) -> Option<DetectedBubble> {
    let w = img.width();
    let opp_x0 = match side {
        Side::Left => (w * 85) / 100,
        Side::Right => (w * 3) / 100,
    };
    let opp_x1 = match side {
        Side::Left => (w * 97) / 100,
        Side::Right => (w * 15) / 100,
    };
    // Opposite margin must be clean background (kills full-width lists, bills, settings, articles).
    if margin_bg_fraction(img, bg, opp_x0, opp_x1, y0, y1) < 0.86 {
        return None;
    }

    // Avatars sit at the top of the message band, roughly square (~8%..14% of screen width).
    let max_av_h = ((w * 17) / 100).max(10);
    let av_search_y1 = (y0 + max_av_h).min(y1);

    // Locate the vertical background gap column separating avatar and bubble.
    let (gap_lo, gap_hi) = match side {
        Side::Left => ((w * 9) / 100, (w * 22) / 100),
        Side::Right => ((w * 78) / 100, (w * 91) / 100),
    };
    let mut best_gap: Option<(u32, f32)> = None;
    for x in gap_lo..=gap_hi {
        let mut bg_rows = 0u32;
        let rows = av_search_y1.saturating_sub(y0).max(1);
        for y in y0..av_search_y1 {
            if is_bg_pixel(img.get_pixel(x, y).0, bg) {
                bg_rows += 1;
            }
        }
        let frac = bg_rows as f32 / rows as f32;
        // Tolerates a small speech-bubble pointer triangle (~2–3 rows) crossing the gap.
        if frac >= 0.70 && best_gap.is_none_or(|(_, best)| frac > best) {
            best_gap = Some((x, frac));
        }
    }
    let (gap_x, _) = best_gap?;

    // Measure tight bounding box of the avatar on the outer side of `gap_x`.
    let (av_lo, av_hi) = match side {
        Side::Left => ((w * 1) / 100, gap_x),
        Side::Right => (gap_x + 1, ((w * 99) / 100).min(w)),
    };
    let (mut ax0, mut ax1, mut ay0, mut ay1) = (u32::MAX, 0u32, u32::MAX, 0u32);
    let mut av_fg = 0u32;
    let mut empty_run = 0u32;
    for y in y0..av_search_y1 {
        let mut row_fg = 0u32;
        for x in av_lo..av_hi {
            if !is_bg_pixel(img.get_pixel(x, y).0, bg) {
                row_fg += 1;
                av_fg += 1;
                ax0 = ax0.min(x);
                ax1 = ax1.max(x + 1);
                ay0 = ay0.min(y);
                ay1 = ay1.max(y + 1);
            }
        }
        if ay0 != u32::MAX {
            if row_fg == 0 {
                empty_run += 1;
                if empty_run >= 2 {
                    break;
                }
            } else {
                empty_run = 0;
            }
        }
    }
    if ax0 >= ax1 || ay0 >= ay1 {
        return None;
    }

    let aw = ax1 - ax0;
    let ah = ay1 - ay0;
    let min_av = ((w * 6) / 100).max(5);
    let max_av = ((w * 15) / 100).max(min_av + 4);
    if aw < min_av || aw > max_av || ah < min_av || ah > max_av + 2 {
        return None;
    }
    let av_aspect = aw as f32 / ah as f32;
    if !(0.62..=1.60).contains(&av_aspect) {
        return None;
    }
    let av_density = av_fg as f32 / (aw * ah) as f32;
    if av_density < 0.40 {
        return None;
    }

    // Locate the bubble bounding box on the inner side of `gap_x`.
    let (bub_lo, bub_hi) = match side {
        Side::Left => (gap_x + 1, (w * 86) / 100),
        Side::Right => ((w * 14) / 100, gap_x),
    };
    let min_span = ((w * 7) / 100).max(7);
    let (mut bx0, mut bx1, mut by0, mut by1) = (u32::MAX, 0u32, u32::MAX, 0u32);
    for y in y0..y1 {
        let (mut rx0, mut rx1, mut fg_n) = (u32::MAX, 0u32, 0u32);
        for x in bub_lo..bub_hi {
            if !is_bg_pixel(img.get_pixel(x, y).0, bg) {
                rx0 = rx0.min(x);
                rx1 = rx1.max(x + 1);
                fg_n += 1;
            }
        }
        // Filter out sparse group-chat nickname rows sitting above the solid bubble box.
        if rx0 < rx1 && (rx1 - rx0) >= min_span && (fg_n as f32 / (rx1 - rx0) as f32) >= 0.55 {
            bx0 = bx0.min(rx0);
            bx1 = bx1.max(rx1);
            by0 = by0.min(y);
            by1 = by1.max(y + 1);
        }
    }
    if bx0 >= bx1 || by0 >= by1 {
        return None;
    }

    // Bubble must start/end reasonably close to the avatar (rejects unrelated far-away UI blocks).
    let gap_to_bubble = match side {
        Side::Left => bx0.saturating_sub(ax1),
        Side::Right => ax0.saturating_sub(bx1),
    };
    if gap_to_bubble > ((w * 12) / 100).max(10) {
        return None;
    }

    let interior = analyse_bubble_box(img, bg, bx0, by0, bx1, by1, 0.72)?;
    Some(DetectedBubble {
        avatar_x0: ax0,
        avatar_w: aw,
        fill: interior.fill,
        has_text: interior.has_text,
    })
}

/// Try to match a band `[y0..y1]` as an avatar-less left or right bubble (iMessage / SMS / WhatsApp / Telegram).
fn match_staggered_bubble(
    img: &RgbImage,
    bg: [u8; 3],
    y0: u32,
    y1: u32,
    side: Side,
) -> Option<DetectedBubble> {
    let w = img.width();
    let (opp_x0, opp_x1) = match side {
        Side::Left => ((w * 83) / 100, (w * 97) / 100),
        Side::Right => ((w * 3) / 100, (w * 17) / 100),
    };
    if margin_bg_fraction(img, bg, opp_x0, opp_x1, y0, y1) < 0.90 {
        return None;
    }

    let (scan_lo, scan_hi) = match side {
        Side::Left => ((w * 2) / 100, (w * 84) / 100),
        Side::Right => ((w * 16) / 100, (w * 98) / 100),
    };
    let min_span = ((w * 8) / 100).max(8);
    let (mut bx0, mut bx1, mut by0, mut by1) = (u32::MAX, 0u32, u32::MAX, 0u32);
    for y in y0..y1 {
        let (mut rx0, mut rx1, mut fg_n) = (u32::MAX, 0u32, 0u32);
        for x in scan_lo..scan_hi {
            if !is_bg_pixel(img.get_pixel(x, y).0, bg) {
                rx0 = rx0.min(x);
                rx1 = rx1.max(x + 1);
                fg_n += 1;
            }
        }
        if rx0 < rx1 && (rx1 - rx0) >= min_span && (fg_n as f32 / (rx1 - rx0) as f32) >= 0.60 {
            bx0 = bx0.min(rx0);
            bx1 = bx1.max(rx1);
            by0 = by0.min(y);
            by1 = by1.max(y + 1);
        }
    }
    if bx0 >= bx1 || by0 >= by1 {
        return None;
    }

    // Must hug its own side edge (not a centered modal, button, or timestamp pill).
    match side {
        Side::Left if bx0 > (w * 13) / 100 => return None,
        Side::Right if bx1 < (w * 87) / 100 => return None,
        _ => {}
    }

    let interior = analyse_bubble_box(img, bg, bx0, by0, bx1, by1, 0.76)?;
    if !interior.has_text {
        return None;
    }
    Some(DetectedBubble {
        avatar_x0: 0,
        avatar_w: 0,
        fill: interior.fill,
        has_text: true,
    })
}

/// Keep only bubbles on one side that agree on a consistent dominant fill color.
fn dominant_side_cluster(bubbles: &[DetectedBubble]) -> (Vec<DetectedBubble>, Option<[u8; 3]>) {
    if bubbles.is_empty() {
        return (Vec::new(), None);
    }
    let mut best_group: Vec<DetectedBubble> = Vec::new();
    let mut best_color = bubbles[0].fill;
    for anchor in bubbles {
        let group: Vec<DetectedBubble> = bubbles
            .iter()
            .copied()
            .filter(|b| max_diff(b.fill, anchor.fill) <= 24)
            .collect();
        if group.len() > best_group.len() {
            best_group = group;
            best_color = anchor.fill;
        }
    }
    (best_group, Some(best_color))
}

fn avatars_aligned(bubbles: &[DetectedBubble], w: u32) -> bool {
    if bubbles.len() < 2 {
        return true;
    }
    let tol = ((w * 4) / 100).max(3);
    let min_x = bubbles.iter().map(|b| b.avatar_x0).min().unwrap_or(0);
    let max_x = bubbles.iter().map(|b| b.avatar_x0).max().unwrap_or(0);
    let min_w = bubbles.iter().map(|b| b.avatar_w).min().unwrap_or(0);
    let max_w = bubbles.iter().map(|b| b.avatar_w).max().unwrap_or(0);
    max_x - min_x <= tol && max_w - min_w <= tol + 1
}

fn analyse_viewport(img: &RgbImage, is_slice: bool) -> ChatConfidence {
    let (w, h) = img.dimensions();
    let y_top = if is_slice { (h * 3) / 100 } else { (h * 10) / 100 };
    let y_bot = if is_slice { (h * 97) / 100 } else { (h * 90) / 100 };
    if y_bot <= y_top + 20 {
        return ChatConfidence::None;
    }

    let Some((bg, gutter_purity)) = estimate_gutter_bg(img, y_top, y_bot) else {
        return ChatConfidence::None;
    };
    if gutter_purity < 0.72 || saturation(bg) > 65 {
        return ChatConfidence::None;
    }

    // Check overall background presence in the conversation area.
    let content_h = y_bot - y_top;
    let mut bg_pixels = 0u32;
    let total_pixels = w * content_h;
    for y in y_top..y_bot {
        for x in 0..w {
            if is_bg_pixel(img.get_pixel(x, y).0, bg) {
                bg_pixels += 1;
            }
        }
    }
    if (bg_pixels as f32 / total_pixels.max(1) as f32) < 0.14 {
        return ChatConfidence::None;
    }

    // Segment content area into vertically separated bands on pure-background rows.
    let x_scan_lo = (w * 2) / 100;
    let x_scan_hi = (w * 98) / 100;
    let scan_w = x_scan_hi.saturating_sub(x_scan_lo).max(1);
    let mut bands: Vec<(u32, u32)> = Vec::new();
    let mut in_band: Option<u32> = None;

    for y in y_top..y_bot {
        let mut fg = 0u32;
        for x in x_scan_lo..x_scan_hi {
            if !is_bg_pixel(img.get_pixel(x, y).0, bg) {
                fg += 1;
            }
        }
        let active = (fg as f32 / scan_w as f32) >= 0.025;
        match (in_band, active) {
            (None, true) => in_band = Some(y),
            (Some(start), false) => {
                bands.push((start, y));
                in_band = None;
            }
            _ => {}
        }
    }
    if let Some(start) = in_band {
        bands.push((start, y_bot));
    }

    let min_band_h = ((w * 5) / 100).max(5);
    let max_band_h = (h * 65) / 100;
    let mut avatar_left = Vec::new();
    let mut avatar_right = Vec::new();
    let mut staggered_left = Vec::new();
    let mut staggered_right = Vec::new();
    let mut full_width_rows = 0u32;

    for (by0, by1) in bands {
        let bh = by1 - by0;
        if bh < min_band_h {
            continue;
        }
        if bh > max_band_h {
            full_width_rows += bh;
            continue;
        }

        // First try avatar + bubble detection (WeChat, QQ, DingTalk, Feishu, WeCom, DM apps).
        if let Some(b) = match_avatar_bubble(img, bg, by0, by1, Side::Left) {
            avatar_left.push(b);
            continue;
        }
        if let Some(b) = match_avatar_bubble(img, bg, by0, by1, Side::Right) {
            avatar_right.push(b);
            continue;
        }

        // Next try avatar-less staggered bubbles (iMessage, SMS, WhatsApp, Telegram).
        if let Some(b) = match_staggered_bubble(img, bg, by0, by1, Side::Left) {
            staggered_left.push(b);
            continue;
        }
        if let Some(b) = match_staggered_bubble(img, bg, by0, by1, Side::Right) {
            staggered_right.push(b);
            continue;
        }

        // Track full-width non-chat bands (settings rows, articles, receipts, chat list rows).
        let left_busy = margin_bg_fraction(img, bg, (w * 3) / 100, (w * 15) / 100, by0, by1) < 0.78;
        let right_busy = margin_bg_fraction(img, bg, (w * 85) / 100, (w * 97) / 100, by0, by1) < 0.78;
        if left_busy && right_busy {
            full_width_rows += bh;
        }
    }

    // Veto screens dominated by full-width rows/cards/forms (receipts, settings, articles, chat lists).
    if full_width_rows as f32 / content_h as f32 > 0.42 {
        return ChatConfidence::None;
    }

    let has_chrome = !is_slice && detect_chrome_bars(img, bg);

    // Evaluate Avatar + Bubble evidence.
    let (av_l, av_l_fill) = dominant_side_cluster(&avatar_left);
    let (av_r, av_r_fill) = dominant_side_cluster(&avatar_right);
    let av_total = av_l.len() + av_r.len();
    let av_text = av_l.iter().chain(av_r.iter()).filter(|b| b.has_text).count();
    let av_aligned = avatars_aligned(&av_l, w) && avatars_aligned(&av_r, w);
    let av_known_palette = av_l_fill.is_some_and(|c| is_known_chat_palette(c, bg))
        || av_r_fill.is_some_and(|c| is_known_chat_palette(c, bg));
    let av_known_accent = av_l_fill.is_some_and(is_known_accent_bubble)
        || av_r_fill.is_some_and(is_known_accent_bubble);

    let avatar_conf = if !av_l.is_empty() && !av_r.is_empty() && av_text >= 2 && av_aligned {
        ChatConfidence::Strong
    } else if av_total >= 3 && av_text >= 2 && av_aligned {
        ChatConfidence::Strong
    } else if av_total >= 2 && av_text >= 2 && av_aligned && (av_known_palette || has_chrome) {
        ChatConfidence::Strong
    } else if av_total >= 2 && av_text >= 1 && av_aligned {
        ChatConfidence::Likely
    } else if av_total >= 1 && av_text >= 1 && av_known_accent && (has_chrome || is_slice) {
        ChatConfidence::Likely
    } else {
        ChatConfidence::None
    };

    // Evaluate Avatar-less Staggered Bubble evidence (iMessage / SMS / WhatsApp / Telegram).
    let (st_l, st_l_fill) = dominant_side_cluster(&staggered_left);
    let (st_r, st_r_fill) = dominant_side_cluster(&staggered_right);
    let staggered_conf = match (st_l_fill, st_r_fill) {
        (Some(lf), Some(rf)) if !st_l.is_empty() && !st_r.is_empty() && l1_diff(lf, rf) >= 35 => {
            let total = st_l.len() + st_r.len();
            let has_accent = is_known_accent_bubble(lf) || is_known_accent_bubble(rf);
            let known_both = is_known_chat_palette(lf, bg) && is_known_chat_palette(rf, bg);
            if total >= 3 && (has_accent || known_both || has_chrome) {
                ChatConfidence::Strong
            } else if total >= 4 {
                ChatConfidence::Strong
            } else if total >= 2 && (has_accent || (known_both && has_chrome)) {
                ChatConfidence::Likely
            } else {
                ChatConfidence::None
            }
        }
        _ => ChatConfidence::None,
    };

    avatar_conf.max(staggered_conf)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fill_rect(img: &mut RgbImage, x0: u32, y0: u32, w: u32, h: u32, c: [u8; 3]) {
        for y in y0..(y0 + h).min(img.height()) {
            for x in x0..(x0 + w).min(img.width()) {
                img.put_pixel(x, y, Rgb(c));
            }
        }
    }

    fn draw_text_lines(img: &mut RgbImage, x0: u32, y0: u32, w: u32, h: u32, ink: [u8; 3]) {
        let mut y = y0 + 3;
        while y + 2 < y0 + h.saturating_sub(2) {
            for x in (x0 + 4)..(x0 + w.saturating_sub(4)) {
                if (x - x0) % 4 != 0 {
                    img.put_pixel(x, y, Rgb(ink));
                    img.put_pixel(x, y + 1, Rgb(ink));
                }
            }
            y += 6;
        }
    }

    fn draw_chrome(img: &mut RgbImage, bg: [u8; 3], bar: [u8; 3], divider: [u8; 3]) {
        let (w, h) = img.dimensions();
        fill_rect(img, 0, 0, w, (h * 9) / 100, bar);
        fill_rect(img, 0, (h * 9) / 100, w, 1, divider);
        fill_rect(img, 0, (h * 91) / 100, w, 1, divider);
        fill_rect(img, 0, (h * 91) / 100 + 1, w, h, bar);
        // Subtle title in header & input box in footer
        fill_rect(img, w / 3, (h * 4) / 100, w / 3, 4, divider);
        fill_rect(img, (w * 14) / 100, (h * 93) / 100, (w * 60) / 100, (h * 5) / 100, bg);
    }

    fn draw_avatar(img: &mut RgbImage, x0: u32, y0: u32, sz: u32, seed: u8) {
        for y in 0..sz {
            for x in 0..sz {
                let c = if x < sz / 2 {
                    [seed.wrapping_mul(37), 120, 190]
                } else {
                    [210, seed.wrapping_mul(53), 110]
                };
                img.put_pixel(x0 + x, y0 + y, Rgb(c));
            }
        }
    }

    fn make_avatar_chat(
        w: u32,
        h: u32,
        bg: [u8; 3],
        bar: [u8; 3],
        divider: [u8; 3],
        left_fill: [u8; 3],
        left_ink: [u8; 3],
        right_fill: [u8; 3],
        right_ink: [u8; 3],
        msgs: &[(bool, u32, u32)], // (is_left, bubble_w_pct, bubble_h)
    ) -> RgbImage {
        let mut img = RgbImage::from_pixel(w, h, Rgb(bg));
        draw_chrome(&mut img, bg, bar, divider);
        let av = (w * 10) / 100;
        let margin = (w * 3) / 100;
        let gap = (w * 3) / 100;
        let mut y = (h * 13) / 100;
        for (idx, &(is_left, bw_pct, bh)) in msgs.iter().enumerate() {
            let bw = (w * bw_pct) / 100;
            if is_left {
                draw_avatar(&mut img, margin, y, av, idx as u8 + 1);
                let bx = margin + av + gap;
                fill_rect(&mut img, bx, y, bw, bh, left_fill);
                draw_text_lines(&mut img, bx, y, bw, bh, left_ink);
            } else {
                let ax = w - margin - av;
                draw_avatar(&mut img, ax, y, av, idx as u8 + 10);
                let bx = ax - gap - bw;
                fill_rect(&mut img, bx, y, bw, bh, right_fill);
                draw_text_lines(&mut img, bx, y, bw, bh, right_ink);
            }
            y += bh.max(av) + 12;
        }
        img
    }

    #[test]
    fn detects_wechat_light_both_sides_and_left_only() {
        let both = make_avatar_chat(
            166, 360,
            [237, 237, 237], [237, 237, 237], [220, 220, 220],
            [255, 255, 255], [25, 25, 25],
            [149, 236, 105], [20, 20, 20],
            &[(true, 55, 28), (false, 48, 24), (true, 60, 34), (false, 40, 22)],
        );
        assert_eq!(detect_chat_screenshot(&both), ChatConfidence::Strong);

        // Only the other person sent messages (zero green bubbles!).
        let left_only = make_avatar_chat(
            166, 360,
            [237, 237, 237], [237, 237, 237], [220, 220, 220],
            [255, 255, 255], [25, 25, 25],
            [149, 236, 105], [20, 20, 20],
            &[(true, 52, 26), (true, 60, 32), (true, 44, 24)],
        );
        assert_eq!(detect_chat_screenshot(&left_only), ChatConfidence::Strong);
    }

    #[test]
    fn detects_wechat_dark_and_qq_and_feishu() {
        let dark = make_avatar_chat(
            166, 360,
            [17, 17, 17], [17, 17, 17], [34, 34, 34],
            [44, 44, 44], [220, 220, 220],
            [62, 181, 117], [15, 20, 15],
            &[(true, 54, 28), (false, 46, 26), (true, 48, 26)],
        );
        assert_eq!(detect_chat_screenshot(&dark), ChatConfidence::Strong);

        // QQ light: #F1F2F6 canvas + white left + blue right
        let qq = make_avatar_chat(
            166, 360,
            [241, 242, 246], [245, 246, 250], [225, 226, 230],
            [255, 255, 255], [30, 30, 30],
            [0, 153, 255], [255, 255, 255],
            &[(true, 50, 26), (false, 52, 28), (true, 42, 24)],
        );
        assert_eq!(detect_chat_screenshot(&qq), ChatConfidence::Strong);

        // Feishu / DingTalk: #F2F3F5 canvas + white left + soft sky-blue right
        let feishu = make_avatar_chat(
            166, 360,
            [242, 243, 245], [255, 255, 255], [226, 228, 232],
            [255, 255, 255], [30, 30, 30],
            [204, 228, 255], [25, 35, 50],
            &[(true, 55, 28), (false, 50, 26), (true, 45, 24)],
        );
        assert_eq!(detect_chat_screenshot(&feishu), ChatConfidence::Strong);
    }

    #[test]
    fn detects_imessage_without_avatars() {
        let mut img = RgbImage::from_pixel(166, 360, Rgb([255, 255, 255]));
        draw_chrome(&mut img, [255, 255, 255], [247, 247, 247], [220, 220, 220]);
        // Left gray bubble
        fill_rect(&mut img, 8, 52, 92, 28, [233, 233, 235]);
        draw_text_lines(&mut img, 8, 52, 92, 28, [20, 20, 20]);
        // Right iOS blue bubble
        fill_rect(&mut img, 74, 94, 84, 26, [0, 122, 255]);
        draw_text_lines(&mut img, 74, 94, 84, 26, [255, 255, 255]);
        // Left gray bubble
        fill_rect(&mut img, 8, 134, 100, 32, [233, 233, 235]);
        draw_text_lines(&mut img, 8, 134, 100, 32, [20, 20, 20]);
        assert_eq!(detect_chat_screenshot(&img), ChatConfidence::Strong);
    }

    #[test]
    fn detects_tall_scrolling_chat_screenshot() {
        let img = make_avatar_chat(
            180, 960,
            [237, 237, 237], [237, 237, 237], [220, 220, 220],
            [255, 255, 255], [25, 25, 25],
            [149, 236, 105], [20, 20, 20],
            &[
                (true, 54, 30), (false, 48, 28), (true, 60, 34), (false, 42, 26),
                (true, 50, 30), (false, 56, 32), (true, 46, 28), (false, 52, 30),
                (true, 58, 34), (false, 44, 26), (true, 52, 30), (false, 48, 28),
            ],
        );
        assert_eq!(detect_chat_screenshot(&img), ChatConfidence::Strong);
    }

    #[test]
    fn rejects_non_chat_pages_that_fooled_color_only_heuristic() {
        // 1. Gray page with green buttons / stock / map blocks (old looks_like_wechat false positive!)
        let mut green_app = RgbImage::from_pixel(166, 360, Rgb([237, 237, 237]));
        fill_rect(&mut green_app, 12, 60, 142, 80, [255, 255, 255]);
        fill_rect(&mut green_app, 20, 160, 126, 30, [149, 236, 105]);
        fill_rect(&mut green_app, 20, 210, 126, 30, [149, 236, 105]);
        assert_eq!(detect_chat_screenshot(&green_app), ChatConfidence::None);

        // 2. WeChat Pay receipt / Alipay bill (full-width card + centered amount + key-value rows)
        let mut bill = RgbImage::from_pixel(166, 360, Rgb([237, 237, 237]));
        draw_chrome(&mut bill, [237, 237, 237], [237, 237, 237], [220, 220, 220]);
        fill_rect(&mut bill, 10, 48, 146, 240, [255, 255, 255]);
        draw_text_lines(&mut bill, 16, 80, 134, 180, [40, 40, 40]);
        assert_eq!(detect_chat_screenshot(&bill), ChatConfidence::None);

        // 3. WeChat chat list (left avatars + full-width rows on white bg + right-edge timestamps)
        let mut chat_list = RgbImage::from_pixel(166, 360, Rgb([255, 255, 255]));
        draw_chrome(&mut chat_list, [255, 255, 255], [237, 237, 237], [220, 220, 220]);
        for i in 0..6 {
            let y = 44 + i * 44;
            draw_avatar(&mut chat_list, 6, y, 22, i as u8 + 2);
            draw_text_lines(&mut chat_list, 34, y, 90, 20, [30, 30, 30]);
            fill_rect(&mut chat_list, 136, y + 3, 22, 6, [170, 170, 170]); // right timestamp
        }
        assert_eq!(detect_chat_screenshot(&chat_list), ChatConfidence::None);

        // 4. Natural photo gradient (no uniform UI gutters)
        let photo = RgbImage::from_fn(166, 360, |x, y| {
            Rgb([(x * 255 / 166) as u8, (y * 255 / 360) as u8, ((x + y) % 255) as u8])
        });
        assert_eq!(detect_chat_screenshot(&photo), ChatConfidence::None);

        // 5. Flat uniform image
        let blank = RgbImage::from_pixel(166, 360, Rgb([237, 237, 237]));
        assert_eq!(detect_chat_screenshot(&blank), ChatConfidence::None);
    }
}

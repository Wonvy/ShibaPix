//! White letters with a soft shadow, in a font this computer has.

use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};

use ab_glyph::{Font, FontVec, Glyph, PxScale, ScaleFont, point};
use image::RgbImage;

/// Bold first, and those with Chinese before those without.
#[cfg(windows)]
const FONTS: &[&str] = &["msyhbd.ttc", "msyh.ttc", "DENGB.TTF", "simhei.ttf", "seguisb.ttf", "segoeui.ttf", "arial.ttf"];
#[cfg(target_os = "macos")]
const FONTS: &[&str] = &[
    "/System/Library/Fonts/STHeiti Medium.ttc",
    "/System/Library/Fonts/Hiragino Sans GB.ttc",
    "/System/Library/Fonts/PingFang.ttc",
    "/System/Library/Fonts/Supplemental/Arial Unicode.ttf",
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
];
#[cfg(not(any(windows, target_os = "macos")))]
const FONTS: &[&str] = &[
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/noto-cjk/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/google-noto-sans-cjk-fonts/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/wqy/wqy-microhei.ttc",
    "/usr/share/fonts/wenquanyi/wqy-microhei/wqy-microhei.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/TTF/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf",
];

fn fonts() -> &'static [FontVec] {
    static LOADED: OnceLock<Vec<FontVec>> = OnceLock::new();
    LOADED.get_or_init(|| {
        #[cfg(windows)]
        let dir = std::path::PathBuf::from(std::env::var_os("WINDIR").unwrap_or("C:\\Windows".into())).join("Fonts");
        #[cfg(not(windows))]
        let dir = std::path::PathBuf::from("/");
        FONTS
            .iter()
            .filter_map(|name| FontVec::try_from_vec_and_index(std::fs::read(dir.join(name)).ok()?, 0).ok())
            .collect()
    })
}

/// The first font that can draw this letter. Pictures like emoji are left out. Some fonts, like
/// PingFang on newer Macs, have letters in a form that cannot be read here; they would be invisible.
fn font_for(c: char) -> Option<&'static FontVec> {
    static KNOWN: Mutex<Option<HashMap<char, Option<usize>>>> = Mutex::new(None);
    let find = || {
        fonts().iter().position(|f| {
            let id = f.glyph_id(c);
            id.0 != 0 && (c.is_whitespace() || f.outline(id).is_some())
        })
    };
    let mut known = KNOWN.lock().unwrap();
    known.get_or_insert_default().entry(c).or_insert_with(find).map(|i| &fonts()[i])
}

fn width_of(text: &str, px: f32) -> f32 {
    text.chars().filter_map(|c| font_for(c).map(|f| f.as_scaled(px).h_advance(f.glyph_id(c)))).sum()
}

/// Whether a line may end before this letter. Chinese and Japanese need no spaces.
fn breaks(before: char, c: char) -> bool {
    let wide = |c: char| ('\u{2e80}'..='\u{9fff}').contains(&c) || ('\u{ac00}'..='\u{d7a3}').contains(&c);
    let closing = "，。！？、；：）》」』”’,.!?;:)".contains(c);
    before == ' ' || (!closing && (wide(before) || wide(c)))
}

fn lines(text: &str, px: f32, max_width: f32, max_lines: usize) -> Vec<String> {
    let text: String = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let text: String = text.chars().filter(|c| *c == ' ' || font_for(*c).is_some()).collect();
    let (mut out, mut line, mut good) = (Vec::new(), String::new(), 0);
    for c in text.trim().chars() {
        if line.chars().next_back().is_some_and(|last| breaks(last, c)) {
            good = line.len();
        }
        line.push(c);
        if width_of(line.trim_end(), px) > max_width && line.chars().count() > 1 {
            // A word longer than a line is cut.
            let at = if good > 0 { good } else { line.len() - c.len_utf8() };
            let rest = line.split_off(at);
            out.push(std::mem::replace(&mut line, rest.trim_start().into()));
            good = 0;
        }
    }
    out.push(line);
    let mut out: Vec<String> = out.into_iter().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect();
    if out.len() > max_lines {
        out.truncate(max_lines);
        if let Some(last) = out.last_mut() {
            while width_of(&format!("{last}…"), px) > max_width && last.pop().is_some() {}
            last.push('…');
        }
    }
    out
}

/// Text ready to be put on a picture.
pub struct Label {
    x: usize,
    y: usize,
    w: usize,
    h: usize,
    letters: Vec<f32>,
    shadow: Vec<f32>,
}

/// Evens out rows, then columns.
fn blur(mask: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    let pass = |src: &[f32], n: usize, len: usize, at: &dyn Fn(usize, usize) -> usize| {
        let mut out = vec![0.0; src.len()];
        for line in 0..n {
            let mut sum: f32 = (0..r.min(len)).map(|i| src[at(line, i)]).sum();
            for i in 0..len {
                sum += if i + r < len { src[at(line, i + r)] } else { 0.0 };
                sum -= if i > r { src[at(line, i - r - 1)] } else { 0.0 };
                out[at(line, i)] = (sum / (2 * r + 1) as f32).max(0.0);
            }
        }
        out
    };
    let mut out = mask.to_vec();
    for _ in 0..2 {
        out = pass(&out, h, w, &|line, i| line * w + i);
        out = pass(&out, w, h, &|line, i| i * w + line);
    }
    out
}

/// Lines below each other, each with its size; `bottom` is where the last one ends.
fn label(rows: &[(String, f32)], size: (u32, u32), bottom: impl Fn(f32) -> f32) -> Option<Label> {
    const LINE: f32 = 1.35;
    let height: f32 = rows.iter().map(|(_, px)| px * LINE).sum();
    let widest = rows.iter().map(|(text, px)| width_of(text, *px)).fold(0.0, f32::max);
    if widest < 1.0 {
        return None;
    }
    let pad = (rows.iter().map(|r| r.1).fold(0.0, f32::max) * 0.5).ceil();
    let (w, h) = (((widest + 2.0 * pad) as usize).min(size.0 as usize), ((height + 2.0 * pad) as usize).min(size.1 as usize));
    let mut letters = vec![0.0f32; w * h];
    let mut top = pad;
    for (text, px) in rows {
        let mut x = (w as f32 - width_of(text, *px)) / 2.0;
        for c in text.chars() {
            let Some(font) = font_for(c) else { continue };
            let scaled = font.as_scaled(*px);
            let base = top + (px * LINE - scaled.height()) / 2.0 + scaled.ascent();
            let glyph = Glyph { id: font.glyph_id(c), scale: PxScale::from(*px), position: point(x, base) };
            if let Some(outline) = font.outline_glyph(glyph) {
                let area = outline.px_bounds();
                outline.draw(|gx, gy, cover| {
                    let (px, py) = (area.min.x as i32 + gx as i32, area.min.y as i32 + gy as i32);
                    if px >= 0 && py >= 0 && (px as usize) < w && (py as usize) < h {
                        let dot = &mut letters[py as usize * w + px as usize];
                        *dot = dot.max(cover.min(1.0));
                    }
                });
            }
            x += scaled.h_advance(font.glyph_id(c));
        }
        top += px * LINE;
    }
    let shadow = blur(&letters, w, h, (pad / 4.0).max(1.0) as usize);
    let y = (bottom(height) - height - pad).clamp(0.0, (size.1 as usize - h) as f32) as usize;
    Some(Label { x: (size.0 as usize - w) / 2, y, w, h, letters, shadow })
}

impl Label {
    pub fn draw(&self, img: &mut RgbImage, strength: f32) {
        let width = img.width() as usize;
        let pixels: &mut [u8] = img;
        for row in 0..self.h {
            let line = &mut pixels[((self.y + row) * width + self.x) * 3..][..self.w * 3];
            for (col, rgb) in line.chunks_exact_mut(3).enumerate() {
                let i = row * self.w + col;
                let (dark, light) = ((self.shadow[i] * 1.3).min(0.75) * strength, self.letters[i] * strength);
                if dark + light > 0.0 {
                    for v in rgb {
                        *v = (f32::from(*v) * (1.0 - dark) * (1.0 - light) + 255.0 * light) as u8;
                    }
                }
            }
        }
    }
}

/// In the middle, with a smaller line below it.
pub fn title(title: &str, subtitle: &str, size: (u32, u32)) -> Option<Label> {
    let side = size.0.min(size.1) as f32;
    let max = size.0 as f32 * 0.84;
    let rows = |text: &str, px: f32, most: usize| lines(text, px, max, most).into_iter().map(move |l| (l, px));
    let all: Vec<_> = rows(title, side * 0.1, 3).chain(rows(subtitle, side * 0.045, 2)).collect();
    label(&all, size, |height| (size.1 as f32 + height) / 2.0)
}

pub fn caption(text: &str, size: (u32, u32)) -> Option<Label> {
    let px = size.0.min(size.1) as f32 * 0.048;
    let rows: Vec<_> = lines(text, px, size.0 as f32 * 0.84, 2).into_iter().map(|l| (l, px)).collect();
    label(&rows, size, |_| size.1 as f32 * 0.93)
}

/// Small, at the top, where no caption is.
pub fn credit(text: &str, size: (u32, u32)) -> Option<Label> {
    let px = size.0.min(size.1) as f32 * 0.028;
    let rows: Vec<_> = text.lines().flat_map(|l| lines(l, px, size.0 as f32 * 0.84, 2)).take(4).map(|l| (l, px)).collect();
    label(&rows, size, |height| size.1 as f32 * 0.05 + height)
}

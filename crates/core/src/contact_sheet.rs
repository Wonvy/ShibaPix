//! Several pictures on one page, each with a number or a time in its corner.

use image::{DynamicImage, Rgb, RgbImage, imageops};
use shibapix_media::compress::encode_mozjpeg;
use shibapix_media::thumbs::fast_resize_fit;

use crate::{CoreError, Result};

const GAP: u32 = 8;
/// Assistants scale larger pictures down, so more would be wasted.
const PAGE: u32 = 1560;
const QUALITY: u8 = 80;

/// Rows of three dots each, for `0` to `9` and `:`.
const GLYPHS: [[u8; 5]; 11] = [
    [7, 5, 5, 5, 7],
    [2, 6, 2, 2, 7],
    [7, 1, 7, 4, 7],
    [7, 1, 7, 1, 7],
    [5, 5, 7, 1, 1],
    [7, 4, 7, 1, 7],
    [7, 4, 7, 5, 7],
    [7, 1, 1, 1, 1],
    [7, 5, 7, 5, 7],
    [7, 5, 7, 1, 7],
    [0, 2, 0, 2, 0],
];

fn fill(page: &mut RgbImage, x: u32, y: u32, w: u32, h: u32, color: Rgb<u8>) {
    for py in y..(y + h).min(page.height()) {
        for px in x..(x + w).min(page.width()) {
            page.put_pixel(px, py, color);
        }
    }
}

fn write_label(page: &mut RgbImage, x: u32, y: u32, text: &str) {
    const DOT: u32 = 5;
    let glyphs: Vec<_> = text
        .chars()
        .filter_map(|c| if c == ':' { Some(10) } else { c.to_digit(10) })
        .map(|i| GLYPHS[i as usize])
        .collect();
    fill(page, x, y, (glyphs.len() as u32 * 4 + 1) * DOT, 7 * DOT, Rgb([0, 0, 0]));
    for (i, glyph) in glyphs.iter().enumerate() {
        for (row, bits) in glyph.iter().enumerate() {
            for col in (0..3).filter(|col| bits & (4 >> col) != 0) {
                let left = x + (i as u32 * 4 + 1 + col) * DOT;
                fill(page, left, y + (row as u32 + 1) * DOT, DOT, DOT, Rgb([255, 255, 255]));
            }
        }
    }
}

/// `None` leaves a dark cell, so that the numbers still fit.
pub(crate) fn contact_sheet(cells: &[(String, Option<DynamicImage>)]) -> Result<Vec<u8>> {
    let count = cells.len().max(1) as u32;
    let columns = (f64::from(count).sqrt().ceil() as u32).clamp(1, 5);
    let side = ((PAGE - GAP * (columns + 1)) / columns).min(480);
    let rows: Vec<Vec<Option<RgbImage>>> = cells
        .chunks(columns as usize)
        .map(|row| row.iter().map(|(_, img)| img.as_ref().map(|i| fast_resize_fit(i, side).into_rgb8())).collect())
        .collect();
    // Rows are only as high as they need to be.
    let heights: Vec<u32> = rows
        .iter()
        .map(|row| row.iter().flatten().map(|i| i.height()).max().unwrap_or(side / 2))
        .collect();
    let page_height = heights.iter().sum::<u32>() + GAP * (heights.len() as u32 + 1);
    let mut page = RgbImage::from_pixel(columns * (side + GAP) + GAP, page_height, Rgb([238, 238, 238]));
    let mut labels = cells.iter().map(|(label, _)| label);
    let mut y = GAP;
    for (row, height) in rows.iter().zip(heights) {
        for (col, picture) in row.iter().enumerate() {
            let x = GAP + col as u32 * (side + GAP);
            match picture {
                Some(img) => imageops::replace(&mut page, img, x.into(), y.into()),
                None => fill(&mut page, x, y, side, height, Rgb([90, 90, 90])),
            }
            write_label(&mut page, x, y, labels.next().map_or("", |l| l));
        }
        y += height + GAP;
    }
    to_jpeg(&page)
}

pub(crate) fn to_jpeg(img: &RgbImage) -> Result<Vec<u8>> {
    encode_mozjpeg(img, QUALITY).map_err(|e| CoreError::Internal(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fits_any_number_and_shape() {
        let picture = |w, h| Some(DynamicImage::ImageRgb8(RgbImage::from_pixel(w, h, Rgb([200, 40, 40]))));
        for n in [1usize, 2, 7, 20] {
            let cells: Vec<_> = (0..n)
                .map(|i| ((i + 1).to_string(), if i == 1 { None } else if i % 2 == 0 { picture(720, 540) } else { picture(300, 720) }))
                .collect();
            let page = image::load_from_memory(&contact_sheet(&cells).unwrap()).unwrap();
            assert!(page.width() <= PAGE && page.height() <= PAGE * 5 / 4, "{n}: {} x {}", page.width(), page.height());
        }
    }
}

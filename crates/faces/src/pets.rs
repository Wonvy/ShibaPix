//! Finds cats and dogs in photos and describes how each one looks, so that the same animal can be
//! recognised again. YOLOX-tiny finds them, DINOv2-small describes them; both run on this computer.

use std::path::{Path, PathBuf};

use image::{DynamicImage, GenericImageView, Rgb, RgbImage, imageops};
use serde::Serialize;
use tract_onnx::prelude::*;

use crate::cluster::l2_normalize;
use crate::onnx::{RunnableModel, nms};
use crate::{FaceError, Result};

/// A model file that is fetched when the user asks for it, always the very same one.
struct ModelFile {
    name: &'static str,
    file: &'static str,
    bytes: u64,
    sha256: &'static str,
    urls: &'static [&'static str],
}

const MODELS: [ModelFile; 2] = [
    // YOLOX-tiny, Apache-2.0, Megvii
    ModelFile {
        name: "YOLOX",
        file: "yolox-tiny.onnx",
        bytes: 20_219_662,
        sha256: "427cc366d34e27ff7a03e2899b5e3671425c262ea2291f88bb942bc1cc70b0f7",
        urls: &["https://github.com/Megvii-BaseDetection/YOLOX/releases/download/0.1.1rc0/yolox_tiny.onnx"],
    },
    // DINOv2-small, Apache-2.0, Meta
    ModelFile {
        name: "DINOv2",
        file: "dinov2-small.onnx",
        bytes: 88_532_934,
        sha256: "f22797eabf810a75e41de68d378541ebea372122b25c4ce3ef25ff618250c20a",
        urls: &[
            "https://huggingface.co/onnx-community/dinov2-small/resolve/8b1f705a3a7f6f062f6bdd21986c1583d3ef105d/onnx/model.onnx",
            "https://hf-mirror.com/onnx-community/dinov2-small/resolve/8b1f705a3a7f6f062f6bdd21986c1583d3ef105d/onnx/model.onnx",
        ],
    },
];

#[derive(Debug, Clone, Serialize)]
pub struct PetModelStatus {
    pub ready: bool,
    /// Still to download.
    pub missing_bytes: u64,
}

fn model_path(app_data_dir: &Path, model: &ModelFile) -> PathBuf {
    app_data_dir.join("models").join("pets").join(model.file)
}

fn is_present(app_data_dir: &Path, model: &ModelFile) -> bool {
    std::fs::metadata(model_path(app_data_dir, model)).is_ok_and(|m| m.len() == model.bytes)
}

pub fn model_status(app_data_dir: &Path) -> PetModelStatus {
    let missing_bytes = MODELS.iter().filter(|m| !is_present(app_data_dir, m)).map(|m| m.bytes).sum();
    PetModelStatus { ready: missing_bytes == 0, missing_bytes }
}

pub async fn download_models(
    app_data_dir: &Path,
    mut on_progress: impl FnMut(&str, u64, Option<u64>),
) -> Result<PetModelStatus> {
    for model in MODELS.iter().filter(|m| !is_present(app_data_dir, m)) {
        let dest = model_path(app_data_dir, model);
        crate::download_with_mirrors(model.urls, &dest, Some(model.sha256), |got, _| {
            on_progress(model.name, got, Some(model.bytes));
        })
        .await?;
    }
    Ok(model_status(app_data_dir))
}

const DETECT_SIZE: u32 = 416;
const LOOK_SIZE: u32 = 224;
/// Position in the list of 80 things the detector knows.
const CLASSES: [(usize, &str); 2] = [(15, "cat"), (16, "dog")];

#[derive(Debug, Clone)]
pub struct DetectedPet {
    pub species: &'static str,
    /// Left, top, width, height, from 0 to 1.
    pub bbox: [f32; 4],
    pub confidence: f32,
    pub embedding: Vec<f32>,
}

pub struct PetSession {
    detector: RunnableModel,
    describer: RunnableModel,
}

fn load(path: &Path, size: u32) -> Result<RunnableModel> {
    let size = size as usize;
    let onnx = tract_onnx::onnx();
    onnx.proto_model_for_path(path)
        .and_then(|mut proto| {
            fix_positions(&mut proto);
            onnx.model_for_proto_model(&proto)
        })
        .and_then(|m| m.with_input_fact(0, InferenceFact::dt_shape(f32::datum_type(), tvec!(1, 3, size, size))))
        .and_then(|m| m.into_optimized())
        .and_then(|m| m.into_runnable())
        .map_err(|e| FaceError::Onnx(format!("{}: {e:#}", path.display())))
}

/// The describer was trained on larger pictures and shrinks its table of 37 x 37 positions to 16 x 16
/// each time. The runtime lacks that kind of shrinking (cubic), but the result is always the same.
fn fix_positions(proto: &mut tract_onnx::pb::ModelProto) -> Option<()> {
    const PARTS: usize = 384;
    let graph = proto.graph.as_mut()?;
    // Notes about sizes, some as formulas that cannot be read. The runtime works them out itself.
    graph.value_info.clear();
    graph.output.iter_mut().for_each(|o| o.r#type = None);
    let at = graph.node.iter().position(|n| n.op_type == "Resize")?;
    let table = graph.initializer.iter().find(|t| t.name == graph.node[at].input[0])?;
    if table.dims != [1, PARTS as i64, 37, 37] || table.raw_data.len() != PARTS * 37 * 37 * 4 {
        return None;
    }
    let values: Vec<f32> = table.raw_data.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).collect();
    let small: Vec<u8> = values.chunks_exact(37 * 37).flat_map(|t| shrink(t, 37, 16)).flat_map(f32::to_le_bytes).collect();
    let mut result = table.clone();
    result.dims = vec![1, PARTS as i64, 16, 16];
    result.raw_data = small;
    result.name = graph.node.remove(at).output.remove(0);
    graph.initializer.push(result);
    Some(())
}

/// Cubic, as ONNX defines it for "half_pixel" with a factor of -0.75.
fn shrink(table: &[f32], from: usize, to: usize) -> Vec<f32> {
    const A: f32 = -0.75;
    let weight = |d: f32| match d.abs() {
        d if d <= 1.0 => ((A + 2.0) * d - (A + 3.0)) * d * d + 1.0,
        d if d < 2.0 => ((A * d - 5.0 * A) * d + 8.0 * A) * d - 4.0 * A,
        _ => 0.0,
    };
    let near: Vec<[(usize, f32); 4]> = (0..to)
        .map(|i| {
            let at = (i as f32 + 0.5) * from as f32 / to as f32 - 0.5;
            [-1.0, 0.0, 1.0, 2.0].map(|k| {
                let cell = at.floor() + k;
                (cell.clamp(0.0, from as f32 - 1.0) as usize, weight(at - cell))
            })
        })
        .collect();
    let sum = |row: &[(usize, f32); 4], value: &dyn Fn(usize) -> f32| row.iter().map(|(i, w)| w * value(*i)).sum::<f32>();
    near.iter().flat_map(|y| near.iter().map(|x| sum(y, &|r| sum(x, &|c| table[r * from + c])))).collect()
}

fn run(model: &RunnableModel, size: u32, pixels: Vec<f32>) -> Result<Vec<f32>> {
    let size = size as usize;
    let failed = |e: String| FaceError::Onnx(e);
    let input: Tensor = tract_ndarray::Array4::from_shape_vec((1, 3, size, size), pixels)
        .map_err(|e| failed(e.to_string()))?
        .into();
    let out = model.run(tvec!(input.into())).map_err(|e| failed(format!("{e:#}")))?;
    Ok(out[0].to_array_view::<f32>().map_err(|e| failed(e.to_string()))?.iter().copied().collect())
}

/// Colour planes one after the other, each value through `f(value, plane)`.
fn planes(img: &RgbImage, order: [usize; 3], f: impl Fn(f32, usize) -> f32) -> Vec<f32> {
    order.iter().flat_map(|&c| img.pixels().map(move |p| (p.0[c], c))).map(|(v, c)| f(f32::from(v), c)).collect()
}

impl PetSession {
    pub fn open(app_data_dir: &Path) -> Result<Self> {
        if !model_status(app_data_dir).ready {
            return Err(FaceError::ModelsMissing);
        }
        Self::load(&model_path(app_data_dir, &MODELS[0]), &model_path(app_data_dir, &MODELS[1]))
    }

    pub fn load(detector: &Path, describer: &Path) -> Result<Self> {
        Ok(Self { detector: load(detector, DETECT_SIZE)?, describer: load(describer, LOOK_SIZE)? })
    }

    pub fn find(&self, img: &DynamicImage, min_confidence: f32) -> Result<Vec<DetectedPet>> {
        self.detect(img, min_confidence)?
            .into_iter()
            .map(|(species, bbox, confidence)| {
                Ok(DetectedPet { species, bbox, confidence, embedding: self.describe(img, bbox)? })
            })
            .collect()
    }

    pub fn detect(&self, img: &DynamicImage, min_confidence: f32) -> Result<Vec<(&'static str, [f32; 4], f32)>> {
        let (canvas, (iw, ih)) = canvas_for(img);
        // Trained on blue-green-red, without scaling.
        let out = run(&self.detector, DETECT_SIZE, planes(&canvas, [2, 1, 0], |v, _| v))?;
        let mut found = decode(&out, DETECT_SIZE, min_confidence);
        for (_, b, _) in &mut found {
            // From pixels of the canvas to parts of the photo.
            let (x0, y0) = ((b[0] / iw).clamp(0.0, 1.0), (b[1] / ih).clamp(0.0, 1.0));
            let (x1, y1) = (((b[0] + b[2]) / iw).clamp(0.0, 1.0), ((b[1] + b[3]) / ih).clamp(0.0, 1.0));
            *b = [x0, y0, x1 - x0, y1 - y0];
        }
        found.retain(|(_, b, _)| b[2] > 0.03 && b[3] > 0.03);
        Ok(found)
    }

    /// Any kind of thing the detector knows, by its number, to check that its answers are read right.
    #[cfg(test)]
    fn likeliest(&self, img: &DynamicImage) -> Vec<(usize, f32)> {
        let rows = run(&self.detector, DETECT_SIZE, planes(&canvas_for(img).0, [2, 1, 0], |v, _| v)).unwrap();
        let mut best = vec![0.0f32; 80];
        for row in rows.chunks_exact(85) {
            (0..80).for_each(|c| best[c] = best[c].max(row[4] * row[5 + c]));
        }
        let mut best: Vec<_> = best.into_iter().enumerate().collect();
        best.sort_by(|a, b| b.1.total_cmp(&a.1));
        best.truncate(4);
        best
    }

    fn describe(&self, img: &DynamicImage, bbox: [f32; 4]) -> Result<Vec<f32>> {
        let (w, h) = (img.width() as f32, img.height() as f32);
        let x = (bbox[0] * w) as u32;
        let y = (bbox[1] * h) as u32;
        let cw = ((bbox[2] * w) as u32).clamp(1, img.width().saturating_sub(x).max(1));
        let ch = ((bbox[3] * h) as u32).clamp(1, img.height().saturating_sub(y).max(1));
        // The whole animal, undistorted, on neutral grey.
        let side = cw.max(ch) as f32;
        let fit = |v: u32| ((v as f32 / side * LOOK_SIZE as f32).round() as u32).clamp(1, LOOK_SIZE);
        let small = img.crop_imm(x, y, cw, ch).resize_exact(fit(cw), fit(ch), imageops::FilterType::CatmullRom).into_rgb8();
        let mut canvas = RgbImage::from_pixel(LOOK_SIZE, LOOK_SIZE, Rgb([124, 116, 104]));
        let (dx, dy) = ((LOOK_SIZE - small.width()) / 2, (LOOK_SIZE - small.height()) / 2);
        imageops::replace(&mut canvas, &small, dx.into(), dy.into());
        let (mean, spread) = ([0.485, 0.456, 0.406], [0.229, 0.224, 0.225]);
        let out = run(&self.describer, LOOK_SIZE, planes(&canvas, [0, 1, 2], |v, c| (v / 255.0 - mean[c]) / spread[c]))?;
        // The first row sums up the picture.
        const ROWS: usize = 1 + 16 * 16;
        let mut look = out.get(..out.len() / ROWS).filter(|v| !v.is_empty()).map(<[f32]>::to_vec).unwrap_or_default();
        l2_normalize(&mut look);
        Ok(look)
    }
}

/// The photo in the top left corner of a grey square, and how much of it the photo takes.
fn canvas_for(img: &DynamicImage) -> (RgbImage, (f32, f32)) {
    let (w, h) = img.dimensions();
    let scale = DETECT_SIZE as f32 / w.max(h).max(1) as f32;
    let fit = |v: u32| ((v as f32 * scale).round() as u32).clamp(1, DETECT_SIZE);
    let small = img.resize_exact(fit(w), fit(h), imageops::FilterType::Triangle).into_rgb8();
    let mut canvas = RgbImage::from_pixel(DETECT_SIZE, DETECT_SIZE, Rgb([114; 3]));
    imageops::replace(&mut canvas, &small, 0, 0);
    (canvas, (small.width() as f32, small.height() as f32))
}

/// The detector looks at three grids of different fineness. Each row: centre and size relative to
/// its cell, certainty that something is there, and one value per kind of thing.
fn decode(rows: &[f32], size: u32, min_confidence: f32) -> Vec<(&'static str, [f32; 4], f32)> {
    const VALUES: usize = 85;
    let cells = [8u32, 16, 32].into_iter().flat_map(|stride| {
        let n = size / stride;
        (0..n).flat_map(move |y| (0..n).map(move |x| (x as f32, y as f32, stride as f32)))
    });
    let mut found = Vec::new();
    for (row, (x, y, stride)) in rows.chunks_exact(VALUES).zip(cells) {
        let (class, species) = if row[5 + CLASSES[0].0] >= row[5 + CLASSES[1].0] { CLASSES[0] } else { CLASSES[1] };
        let confidence = row[4] * row[5 + class];
        // Something else, such as a sheep or a teddy bear, must not be likelier.
        if confidence >= min_confidence && row[5..].iter().all(|v| *v <= row[5 + class]) {
            let (w, h) = (row[2].exp() * stride, row[3].exp() * stride);
            found.push((species, [(row[0] + x) * stride - w / 2.0, (row[1] + y) * stride - h / 2.0, w, h], confidence));
        }
    }
    // One animal can look like both: keep the likelier.
    let kept = nms(found.iter().map(|(_, b, c)| (*b, *c)).collect(), 0.5);
    kept.into_iter()
        .filter_map(|(b, c)| found.iter().find(|f| f.1 == b && f.2 == c).copied())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// With the real models: PET_MODELS=folder PET_PHOTOS=folder cargo test -p shibapix-faces -- --ignored --nocapture
    #[test]
    #[ignore]
    fn try_on_photos() {
        let models = std::path::PathBuf::from(std::env::var("PET_MODELS").unwrap());
        let start = std::time::Instant::now();
        let session = PetSession::load(&models.join("yolox_tiny.onnx"), &models.join("dinov2_small.onnx")).unwrap();
        println!("loaded in {:?}", start.elapsed());
        let mut seen: Vec<(String, DetectedPet)> = Vec::new();
        let mut photos: Vec<_> = std::fs::read_dir(std::env::var("PET_PHOTOS").unwrap()).unwrap().map(|e| e.unwrap().path()).collect();
        photos.sort();
        for path in photos {
            let Ok(img) = image::open(&path) else { continue };
            let name = path.file_stem().unwrap().to_string_lossy().to_string();
            println!("{name}: likeliest things {:?}", session.likeliest(&img));
            let start = std::time::Instant::now();
            let detected = session.detect(&img, 0.25).unwrap();
            let detect = start.elapsed();
            let start = std::time::Instant::now();
            session.describe(&img, [0.0, 0.0, 1.0, 1.0]).unwrap();
            println!("{name}: {detected:?} detect {detect:?} describe {:?}", start.elapsed());
            seen.extend(session.find(&img, 0.4).unwrap().into_iter().map(|p| (name.clone(), p)));
        }
        for (a, pa) in &seen {
            let row: Vec<_> = seen.iter().map(|(_, pb)| format!("{:.2}", crate::cosine_similarity(&pa.embedding, &pb.embedding))).collect();
            println!("{a:>16} {} {}", pa.species, row.join(" "));
        }
    }

    #[test]
    fn shrinks_smoothly() {
        // A slope stays nearly the same slope (this kind of cubic is not exact), a flat table stays flat.
        let slope: Vec<f32> = (0..37 * 37).map(|i| (i % 37) as f32).collect();
        let small = shrink(&slope, 37, 16);
        assert_eq!(small.len(), 256);
        for x in 1..15 {
            assert!((small[5 * 16 + x] - ((x as f32 + 0.5) * 37.0 / 16.0 - 0.5)).abs() < 0.1);
        }
        assert!(shrink(&[2.0; 37 * 37], 37, 16).iter().all(|v| (v - 2.0).abs() < 1e-4));
    }

    #[test]
    fn reads_the_detector_grid() {
        let mut rows = vec![0.0f32; 3549 * 85];
        let mut put = |cell: usize, certainty: f32, class: usize, score: f32| {
            let row = &mut rows[cell * 85..][..85];
            (row[0], row[1], row[2], row[3]) = (0.5, 0.5, 2f32.ln(), 4f32.ln());
            (row[4], row[5 + class]) = (certainty, score);
        };
        let coarse = 52 * 52 + 26 * 26;
        put(coarse + 13 * 2 + 3, 0.9, 16, 0.9); // dog in column 3, row 2 of the coarse grid
        put(coarse + 13 * 2 + 4, 0.5, 15, 0.9); // the same animal, less sure, as a cat
        put(100, 0.9, 18, 0.9); // a sheep
        put(200, 0.3, 15, 0.9); // too unsure
        let found = decode(&rows, 416, 0.4);
        assert_eq!(found.len(), 2, "{found:?}");
        assert_eq!(found[0].0, "dog");
        let [x, y, w, h] = found[0].1;
        assert!((x - 80.0).abs() < 0.01 && (y - 16.0).abs() < 0.01 && (w - 64.0).abs() < 0.01 && (h - 128.0).abs() < 0.01);
    }
}

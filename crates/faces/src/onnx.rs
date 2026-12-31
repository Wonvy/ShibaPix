use std::path::Path;

use image::{DynamicImage, GenericImageView, imageops::FilterType};
use tract_onnx::prelude::*;

use crate::cluster::l2_normalize;
use crate::{FaceError, Result};

pub(crate) type RunnableModel = SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>;

#[derive(Debug, Clone)]
pub struct DetectedFace {
    /// Normalized [x, y, w, h] in [0.0, 1.0]
    pub bbox: [f32; 4],
    pub confidence: f32,
    pub embedding: Vec<f32>,
}

pub struct OnnxFaceSession {
    detector: RunnableModel,
    embedder: Option<RunnableModel>,
}

impl OnnxFaceSession {
    /// Load UltraFace-RFB-320 detector and optional MobileFaceNet/ArcFace embedder via pure-Rust tract-onnx.
    pub fn load(detector_path: &Path, embedder_path: Option<&Path>) -> Result<Self> {
        let detector = tract_onnx::onnx()
            .model_for_path(detector_path)
            .map_err(|e| FaceError::Onnx(format!("load detector: {e}")))?
            .with_input_fact(0, InferenceFact::dt_shape(f32::datum_type(), tvec!(1, 3, 240, 320)))
            .map_err(|e| FaceError::Onnx(format!("detector input shape: {e}")))?
            .into_optimized()
            .map_err(|e| FaceError::Onnx(format!("optimize detector: {e}")))?
            .into_runnable()
            .map_err(|e| FaceError::Onnx(format!("runnable detector: {e}")))?;

        let embedder = if let Some(ep) = embedder_path.filter(|p| p.is_file()) {
            match tract_onnx::onnx()
                .model_for_path(ep)
                .and_then(|m| {
                    m.with_input_fact(
                        0,
                        InferenceFact::dt_shape(f32::datum_type(), tvec!(1, 3, 112, 112)),
                    )
                })
                .and_then(|m| m.into_optimized())
                .and_then(|m| m.into_runnable())
            {
                Ok(plan) => Some(plan),
                Err(e) => {
                    tracing::warn!("Failed to load face embedder model, falling back to descriptor: {e}");
                    None
                }
            }
        } else {
            None
        };

        Ok(Self { detector, embedder })
    }

    pub fn has_embedder(&self) -> bool {
        self.embedder.is_some()
    }

    /// Detect faces in an upright image and compute L2-normalized embedding for each detected face.
    pub fn detect_and_embed(
        &self,
        img: &DynamicImage,
        score_threshold: f32,
        iou_threshold: f32,
    ) -> Result<Vec<DetectedFace>> {
        let resized = img.resize_exact(320, 240, FilterType::Triangle).to_rgb8();
        // NCHW float32 normalized: (pixel - 127.0) / 128.0 (UltraFace-RFB-320 convention)
        let mut input_data = vec![0.0f32; 3 * 240 * 320];
        let plane = 240 * 320;
        for y in 0..240usize {
            for x in 0..320usize {
                let px = resized.get_pixel(x as u32, y as u32);
                let idx = y * 320 + x;
                input_data[idx] = (px[0] as f32 - 127.0) / 128.0;
                input_data[plane + idx] = (px[1] as f32 - 127.0) / 128.0;
                input_data[2 * plane + idx] = (px[2] as f32 - 127.0) / 128.0;
            }
        }
        let tensor: Tensor = tract_ndarray::Array4::from_shape_vec((1, 3, 240, 320), input_data)
            .map_err(|e| FaceError::Onnx(e.to_string()))?
            .into();

        let outputs = self
            .detector
            .run(tvec!(tensor.into()))
            .map_err(|e| FaceError::Onnx(format!("detector run: {e}")))?;

        if outputs.len() < 2 {
            return Err(FaceError::Onnx(
                "Detector model did not return expected [scores, boxes] outputs".into(),
            ));
        }

        // UltraFace outputs: scores [1, N, 2] and boxes [1, N, 4] (order may vary by export)
        let t0 = outputs[0]
            .to_array_view::<f32>()
            .map_err(|e| FaceError::Onnx(e.to_string()))?;
        let t1 = outputs[1]
            .to_array_view::<f32>()
            .map_err(|e| FaceError::Onnx(e.to_string()))?;

        let (scores_view, boxes_view) = if t0.shape().last() == Some(&2) {
            (t0, t1)
        } else {
            (t1, t0)
        };

        let scores_slice = scores_view.as_slice().unwrap_or(&[]);
        let boxes_slice = boxes_view.as_slice().unwrap_or(&[]);
        let n = (scores_slice.len() / 2).min(boxes_slice.len() / 4);

        let mut raw_boxes: Vec<([f32; 4], f32)> = Vec::new();
        for i in 0..n {
            let face_score = scores_slice[i * 2 + 1];
            if face_score < score_threshold {
                continue;
            }
            let x1 = boxes_slice[i * 4].clamp(0.0, 1.0);
            let y1 = boxes_slice[i * 4 + 1].clamp(0.0, 1.0);
            let x2 = boxes_slice[i * 4 + 2].clamp(0.0, 1.0);
            let y2 = boxes_slice[i * 4 + 3].clamp(0.0, 1.0);
            let w = x2 - x1;
            let h = y2 - y1;
            if w > 0.015 && h > 0.015 {
                raw_boxes.push(([x1, y1, w, h], face_score));
            }
        }

        let kept = nms(raw_boxes, iou_threshold);
        let (img_w, img_h) = img.dimensions();
        let mut results = Vec::with_capacity(kept.len());

        for (bbox, confidence) in kept {
            let x0 = (bbox[0] * img_w as f32).floor().max(0.0) as u32;
            let y0 = (bbox[1] * img_h as f32).floor().max(0.0) as u32;
            let cw = ((bbox[2] * img_w as f32).round() as u32)
                .max(8)
                .min(img_w.saturating_sub(x0));
            let ch = ((bbox[3] * img_h as f32).round() as u32)
                .max(8)
                .min(img_h.saturating_sub(y0));
            let crop = img.crop_imm(x0, y0, cw, ch);
            let embedding = self.embed_crop(&crop)?;
            results.push(DetectedFace {
                bbox,
                confidence,
                embedding,
            });
        }

        Ok(results)
    }

    fn embed_crop(&self, crop: &DynamicImage) -> Result<Vec<f32>> {
        if let Some(embedder) = &self.embedder {
            let resized = crop.resize_exact(112, 112, FilterType::Triangle).to_rgb8();
            let mut input_data = vec![0.0f32; 3 * 112 * 112];
            let plane = 112 * 112;
            for y in 0..112usize {
                for x in 0..112usize {
                    let px = resized.get_pixel(x as u32, y as u32);
                    let idx = y * 112 + x;
                    input_data[idx] = (px[0] as f32 - 127.5) / 128.0;
                    input_data[plane + idx] = (px[1] as f32 - 127.5) / 128.0;
                    input_data[2 * plane + idx] = (px[2] as f32 - 127.5) / 128.0;
                }
            }
            let tensor: Tensor =
                tract_ndarray::Array4::from_shape_vec((1, 3, 112, 112), input_data)
                    .map_err(|e| FaceError::Onnx(e.to_string()))?
                    .into();
            if let Ok(outputs) = embedder.run(tvec!(tensor.into())) {
                if let Some(first) = outputs.first() {
                    if let Ok(arr) = first.to_array_view::<f32>() {
                        let mut vec: Vec<f32> = arr.iter().copied().collect();
                        if !vec.is_empty() {
                            l2_normalize(&mut vec);
                            return Ok(vec);
                        }
                    }
                }
            }
        }
        // Lightweight fallback descriptor (128-d normalized spatial appearance vector) when embedder ONNX isn't loaded
        Ok(fallback_face_descriptor(crop))
    }
}

fn fallback_face_descriptor(crop: &DynamicImage) -> Vec<f32> {
    let small = crop.resize_exact(8, 8, FilterType::Triangle).to_rgb8();
    let mut vec = Vec::with_capacity(128);
    for y in 0..8 {
        for x in 0..8 {
            let p = small.get_pixel(x, y);
            let luma = (0.299 * p[0] as f32 + 0.587 * p[1] as f32 + 0.114 * p[2] as f32) / 255.0;
            let rg = (p[0] as f32 - p[1] as f32) / 255.0;
            vec.push(luma - 0.5);
            vec.push(rg);
        }
    }
    l2_normalize(&mut vec);
    vec
}

fn iou(a: [f32; 4], b: [f32; 4]) -> f32 {
    let ax2 = a[0] + a[2];
    let ay2 = a[1] + a[3];
    let bx2 = b[0] + b[2];
    let by2 = b[1] + b[3];

    let ix1 = a[0].max(b[0]);
    let iy1 = a[1].max(b[1]);
    let ix2 = ax2.min(bx2);
    let iy2 = ay2.min(by2);

    let iw = (ix2 - ix1).max(0.0);
    let ih = (iy2 - iy1).max(0.0);
    let inter = iw * ih;
    let union = a[2] * a[3] + b[2] * b[3] - inter;
    if union > 1e-6 { inter / union } else { 0.0 }
}

pub(crate) fn nms(mut boxes: Vec<([f32; 4], f32)>, iou_thresh: f32) -> Vec<([f32; 4], f32)> {
    boxes.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
    let mut kept = Vec::new();
    while let Some(current) = boxes.first().cloned() {
        kept.push(current);
        boxes.remove(0);
        boxes.retain(|cand| iou(current.0, cand.0) < iou_thresh);
    }
    kept
}

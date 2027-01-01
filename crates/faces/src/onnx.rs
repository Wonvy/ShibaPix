use std::path::Path;

use image::{DynamicImage, GenericImageView, Rgb, RgbImage, imageops};
use tract_onnx::prelude::*;

use crate::cluster::l2_normalize;
use crate::{FaceError, Result};

pub(crate) type RunnableModel =
    SimplePlan<TypedFact, Box<dyn TypedOp>, Graph<TypedFact, Box<dyn TypedOp>>>;

/// Standard InsightFace 5-point canonical landmark template for 112x112 ArcFace alignment:
/// [left_eye, right_eye, nose_tip, left_mouth_corner, right_mouth_corner] (viewer's perspective).
pub const ARCFACE_DST_112: [[f32; 2]; 5] = [
    [38.2946, 51.6963],
    [73.5318, 51.5014],
    [56.0252, 71.7366],
    [41.5493, 92.3655],
    [70.7299, 92.2041],
];

const SCRFD_INPUT_SIZE: u32 = 640;
const SCRFD_STRIDES: [usize; 3] = [8, 16, 32];
const SCRFD_NUM_ANCHORS: usize = 2;

/// Minimum face pixel size (shortest bbox edge) to avoid noisy micro-faces in crowds/backgrounds.
const MIN_FACE_PX: f32 = 28.0;
/// Minimum distance in pixels between the two eyes for reliable ArcFace identity extraction.
const MIN_EYE_DIST_PX: f32 = 10.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DetectorKind {
    Scrfd,
    UltraFace,
}

#[derive(Debug, Clone)]
pub struct DetectedFace {
    /// Normalized [x, y, w, h] in [0.0, 1.0]
    pub bbox: [f32; 4],
    pub confidence: f32,
    /// Optional 5-point facial landmarks in normalized [0.0, 1.0] coordinates.
    pub landmarks: Option<[[f32; 2]; 5]>,
    pub embedding: Vec<f32>,
}

struct RawDetection {
    /// Pixel coordinates [x1, y1, x2, y2] in the original image.
    box_px: [f32; 4],
    score: f32,
    landmarks_px: Option<[[f32; 2]; 5]>,
}

pub struct OnnxFaceSession {
    detector: RunnableModel,
    detector_kind: DetectorKind,
    embedder: Option<RunnableModel>,
}

impl OnnxFaceSession {
    /// Load face detector (InsightFace SCRFD with 5-point landmarks, or legacy UltraFace-RFB-320)
    /// and ArcFace/MobileFaceNet embedder via pure-Rust `tract-onnx`.
    pub fn load(detector_path: &Path, embedder_path: Option<&Path>) -> Result<Self> {
        let (detector, detector_kind) = load_detector(detector_path)?;

        let embedder = if let Some(ep) = embedder_path.filter(|p| p.is_file()) {
            let onnx = tract_onnx::onnx();
            let plan = onnx
                .proto_model_for_path(ep)
                .and_then(|mut proto| {
                    clear_dynamic_shapes(&mut proto);
                    onnx.model_for_proto_model(&proto)
                })
                .and_then(|m| {
                    m.with_input_fact(
                        0,
                        InferenceFact::dt_shape(f32::datum_type(), tvec!(1, 3, 112, 112)),
                    )
                })
                .and_then(|m| m.into_optimized())
                .and_then(|m| m.into_runnable())
                .map_err(|e| FaceError::Onnx(format!("load embedder {}: {e:#}", ep.display())))?;
            Some(plan)
        } else {
            None
        };

        Ok(Self { detector, detector_kind, embedder })
    }

    pub fn detector_kind(&self) -> DetectorKind {
        self.detector_kind
    }

    pub fn has_embedder(&self) -> bool {
        self.embedder.is_some()
    }

    /// Detect faces in an upright image, align each face to canonical 112x112 ArcFace coordinates,
    /// and compute its L2-normalized identity embedding.
    pub fn detect_and_embed(
        &self,
        img: &DynamicImage,
        score_threshold: f32,
        iou_threshold: f32,
    ) -> Result<Vec<DetectedFace>> {
        let (img_w, img_h) = img.dimensions();
        if img_w < 16 || img_h < 16 {
            return Ok(Vec::new());
        }

        let raw_dets = match self.detector_kind {
            DetectorKind::Scrfd => self.detect_scrfd(img, score_threshold, iou_threshold)?,
            DetectorKind::UltraFace => self.detect_ultraface(img, score_threshold, iou_threshold)?,
        };

        let rgb = img.to_rgb8();
        let fw = img_w as f32;
        let fh = img_h as f32;
        let mut results = Vec::with_capacity(raw_dets.len());

        for det in raw_dets {
            let x1 = det.box_px[0].clamp(0.0, fw);
            let y1 = det.box_px[1].clamp(0.0, fh);
            let x2 = det.box_px[2].clamp(0.0, fw);
            let y2 = det.box_px[3].clamp(0.0, fh);
            let bw_px = x2 - x1;
            let bh_px = y2 - y1;
            let w_norm = bw_px / fw;
            let h_norm = bh_px / fh;

            if bw_px.min(bh_px) < MIN_FACE_PX || w_norm < 0.012 || h_norm < 0.012 {
                continue;
            }

            let aligned = if let Some(kps) = det.landmarks_px {
                let eye_dx = kps[1][0] - kps[0][0];
                let eye_dy = kps[1][1] - kps[0][1];
                let eye_dist = (eye_dx * eye_dx + eye_dy * eye_dy).sqrt();
                if eye_dist < MIN_EYE_DIST_PX {
                    continue;
                }
                align_face_112(&rgb, &kps)
            } else {
                crop_square_arcface_112(&rgb, [x1, y1, x2, y2])
            };

            let embedding = self.embed_aligned(&aligned, true)?;
            let landmarks = det.landmarks_px.map(|kps| {
                kps.map(|[lx, ly]| [(lx / fw).clamp(0.0, 1.0), (ly / fh).clamp(0.0, 1.0)])
            });

            results.push(DetectedFace {
                bbox: [x1 / fw, y1 / fh, w_norm, h_norm],
                confidence: det.score,
                landmarks,
                embedding,
            });
        }

        Ok(results)
    }

    fn detect_scrfd(
        &self,
        img: &DynamicImage,
        score_threshold: f32,
        iou_threshold: f32,
    ) -> Result<Vec<RawDetection>> {
        let (img_w, img_h) = img.dimensions();
        let sz = SCRFD_INPUT_SIZE;
        // Aspect-preserving letterbox anchored at (0, 0) on black canvas (exact InsightFace convention).
        let scale = sz as f32 / img_w.max(img_h).max(1) as f32;
        let new_w = ((img_w as f32 * scale).round() as u32).clamp(1, sz);
        let new_h = ((img_h as f32 * scale).round() as u32).clamp(1, sz);
        let resized = img
            .resize_exact(new_w, new_h, imageops::FilterType::Triangle)
            .to_rgb8();

        let sz_u = sz as usize;
        let plane = sz_u * sz_u;
        // Pre-fill canvas with normalized zero pixel: (0.0 - 127.5) / 128.0
        let pad_val = -127.5f32 / 128.0;
        let mut input_data = vec![pad_val; 3 * plane];
        for y in 0..new_h as usize {
            for x in 0..new_w as usize {
                let px = resized.get_pixel(x as u32, y as u32);
                let idx = y * sz_u + x;
                input_data[idx] = (px[0] as f32 - 127.5) / 128.0;
                input_data[plane + idx] = (px[1] as f32 - 127.5) / 128.0;
                input_data[2 * plane + idx] = (px[2] as f32 - 127.5) / 128.0;
            }
        }

        let tensor: Tensor =
            tract_ndarray::Array4::from_shape_vec((1, 3, sz_u, sz_u), input_data)
                .map_err(|e| FaceError::Onnx(e.to_string()))?
                .into();

        let outputs = self
            .detector
            .run(tvec!(tensor.into()))
            .map_err(|e| FaceError::Onnx(format!("scrfd run: {e:#}")))?;

        // Group outputs by stride using anchor count and trailing channel count (1=score, 4=bbox, 10=kps).
        let mut scores_by_stride: [Option<Vec<f32>>; 3] = [None, None, None];
        let mut boxes_by_stride: [Option<Vec<f32>>; 3] = [None, None, None];
        let mut kps_by_stride: [Option<Vec<f32>>; 3] = [None, None, None];

        for out in &outputs {
            let arr = out
                .to_array_view::<f32>()
                .map_err(|e| FaceError::Onnx(e.to_string()))?;
            let shape = arr.shape();
            let cols = *shape.last().unwrap_or(&0);
            if cols == 0 {
                continue;
            }
            let total = arr.len();
            let rows = total / cols;
            let stride_idx = SCRFD_STRIDES.iter().position(|&s| {
                let g = sz_u / s;
                rows == g * g * SCRFD_NUM_ANCHORS
            });
            let Some(si) = stride_idx else { continue };
            let flat: Vec<f32> = arr.iter().copied().collect();
            match cols {
                1 => scores_by_stride[si] = Some(flat),
                4 => boxes_by_stride[si] = Some(flat),
                10 => kps_by_stride[si] = Some(flat),
                _ => {}
            }
        }

        let inv_scale_x = img_w as f32 / new_w as f32;
        let inv_scale_y = img_h as f32 / new_h as f32;
        let mut raw = Vec::new();

        for (si, &stride) in SCRFD_STRIDES.iter().enumerate() {
            let (Some(scores), Some(boxes)) = (&scores_by_stride[si], &boxes_by_stride[si]) else {
                continue;
            };
            let kps_opt = kps_by_stride[si].as_deref();
            let grid = sz_u / stride;
            let stride_f = stride as f32;

            for (i, &score) in scores.iter().enumerate() {
                if score < score_threshold {
                    continue;
                }
                let cell = i / SCRFD_NUM_ANCHORS;
                let cy = (cell / grid) as f32 * stride_f;
                let cx = (cell % grid) as f32 * stride_f;

                let b = &boxes[i * 4..i * 4 + 4];
                let x1 = (cx - b[0] * stride_f) * inv_scale_x;
                let y1 = (cy - b[1] * stride_f) * inv_scale_y;
                let x2 = (cx + b[2] * stride_f) * inv_scale_x;
                let y2 = (cy + b[3] * stride_f) * inv_scale_y;

                if x2 <= x1 || y2 <= y1 {
                    continue;
                }

                let landmarks_px = kps_opt.map(|kps| {
                    let base = i * 10;
                    let mut pts = [[0.0f32; 2]; 5];
                    for p in 0..5 {
                        pts[p][0] = (cx + kps[base + p * 2] * stride_f) * inv_scale_x;
                        pts[p][1] = (cy + kps[base + p * 2 + 1] * stride_f) * inv_scale_y;
                    }
                    pts
                });

                raw.push(RawDetection {
                    box_px: [x1, y1, x2, y2],
                    score,
                    landmarks_px,
                });
            }
        }

        Ok(nms_raw(raw, iou_threshold))
    }

    fn detect_ultraface(
        &self,
        img: &DynamicImage,
        score_threshold: f32,
        iou_threshold: f32,
    ) -> Result<Vec<RawDetection>> {
        let (img_w, img_h) = img.dimensions();
        // Letterbox onto 320x240 canvas instead of squashing portrait photos.
        let scale = (320.0f32 / img_w.max(1) as f32).min(240.0f32 / img_h.max(1) as f32);
        let new_w = ((img_w as f32 * scale).round() as u32).clamp(1, 320);
        let new_h = ((img_h as f32 * scale).round() as u32).clamp(1, 240);
        let resized = img
            .resize_exact(new_w, new_h, imageops::FilterType::Triangle)
            .to_rgb8();

        let plane = 240 * 320;
        let mut input_data = vec![0.0f32; 3 * plane];
        for y in 0..new_h as usize {
            for x in 0..new_w as usize {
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

        let sx = 320.0 * img_w as f32 / new_w as f32;
        let sy = 240.0 * img_h as f32 / new_h as f32;
        let mut raw = Vec::new();
        for i in 0..n {
            let face_score = scores_slice[i * 2 + 1];
            if face_score < score_threshold {
                continue;
            }
            let x1 = (boxes_slice[i * 4] * sx).clamp(0.0, img_w as f32);
            let y1 = (boxes_slice[i * 4 + 1] * sy).clamp(0.0, img_h as f32);
            let x2 = (boxes_slice[i * 4 + 2] * sx).clamp(0.0, img_w as f32);
            let y2 = (boxes_slice[i * 4 + 3] * sy).clamp(0.0, img_h as f32);
            if x2 > x1 && y2 > y1 {
                raw.push(RawDetection {
                    box_px: [x1, y1, x2, y2],
                    score: face_score,
                    landmarks_px: None,
                });
            }
        }

        Ok(nms_raw(raw, iou_threshold))
    }

    /// Run ArcFace/MobileFaceNet on a canonical 112x112 RGB aligned face image.
    /// When `flip_tta` is enabled, averages the original and horizontally mirrored embeddings
    /// (standard InsightFace evaluation trick that stabilizes asymmetric lighting & slight yaw).
    pub(crate) fn embed_aligned(&self, aligned: &RgbImage, flip_tta: bool) -> Result<Vec<f32>> {
        if let Some(embedder) = &self.embedder {
            let mut v1 = run_arcface(embedder, aligned)?;
            if flip_tta {
                let flipped = imageops::flip_horizontal(aligned);
                let v2 = run_arcface(embedder, &flipped)?;
                if v1.len() == v2.len() {
                    for (a, b) in v1.iter_mut().zip(v2.iter()) {
                        *a += *b;
                    }
                    l2_normalize(&mut v1);
                }
            }
            return Ok(v1);
        }
        Ok(fallback_face_descriptor(aligned))
    }
}

fn clear_dynamic_shapes(proto: &mut tract_onnx::pb::ModelProto) {
    if let Some(graph) = proto.graph.as_mut() {
        graph.value_info.clear();
        for out in &mut graph.output {
            out.r#type = None;
        }
    }
}

/// SCRFD FPN neck (opset 11) exports `Resize(X, empty_roi, empty_roi, sizes)` where both `roi`
/// and `scales` point to a 0-element float tensor. `tract-onnx 0.21`'s `Resize::eval` prioritizes
/// `scales` even when empty, turning the 2x FPN nearest-neighbor upsample into a 1x no-op.
/// Replacing `scales` with an explicit `[1.0, 1.0, 2.0, 2.0]` initializer and dropping `sizes`
/// gives exact 2x FPN upsampling for any input divisible by 32.
fn fix_scrfd_resize(proto: &mut tract_onnx::pb::ModelProto) {
    let Some(graph) = proto.graph.as_mut() else {
        return;
    };
    const SCALES_NAME: &str = "__shibapix_scrfd_scales_2x";
    let mut patched = false;
    for node in &mut graph.node {
        if node.op_type == "Resize"
            && node.input.len() == 4
            && !node.input[2].is_empty()
            && !node.input[3].is_empty()
            && node.input[1] == node.input[2]
        {
            node.input[2] = SCALES_NAME.to_string();
            node.input.truncate(3);
            patched = true;
        }
    }
    if patched {
        let mut t = tract_onnx::pb::TensorProto::default();
        t.name = SCALES_NAME.to_string();
        t.dims = vec![4];
        t.data_type = tract_onnx::pb::tensor_proto::DataType::Float as i32;
        t.float_data = vec![1.0, 1.0, 2.0, 2.0];
        graph.initializer.push(t);
    }
}

fn load_detector(path: &Path) -> Result<(RunnableModel, DetectorKind)> {
    let onnx = tract_onnx::onnx();
    let mut proto = onnx
        .proto_model_for_path(path)
        .map_err(|e| FaceError::Onnx(format!("read detector {}: {e:#}", path.display())))?;
    let output_count = proto.graph.as_ref().map(|g| g.output.len()).unwrap_or(0);
    let kind = if output_count >= 6 {
        DetectorKind::Scrfd
    } else {
        DetectorKind::UltraFace
    };
    let (h, w) = match kind {
        DetectorKind::Scrfd => (SCRFD_INPUT_SIZE as usize, SCRFD_INPUT_SIZE as usize),
        DetectorKind::UltraFace => (240usize, 320usize),
    };
    if kind == DetectorKind::Scrfd {
        clear_dynamic_shapes(&mut proto);
        fix_scrfd_resize(&mut proto);
    }
    let plan = onnx
        .model_for_proto_model(&proto)
        .map_err(|e| FaceError::Onnx(format!("parse detector: {e:#}")))?
        .with_input_fact(0, InferenceFact::dt_shape(f32::datum_type(), tvec!(1, 3, h, w)))
        .map_err(|e| FaceError::Onnx(format!("detector input shape: {e:#}")))?
        .into_optimized()
        .map_err(|e| FaceError::Onnx(format!("optimize detector: {e:#}")))?
        .into_runnable()
        .map_err(|e| FaceError::Onnx(format!("runnable detector: {e:#}")))?;
    Ok((plan, kind))
}

fn run_arcface(embedder: &RunnableModel, aligned: &RgbImage) -> Result<Vec<f32>> {
    let plane = 112 * 112;
    let mut input_data = vec![0.0f32; 3 * plane];
    for y in 0..112usize {
        for x in 0..112usize {
            let px = aligned.get_pixel(x as u32, y as u32);
            let idx = y * 112 + x;
            // Exact InsightFace arcface_onnx.py preprocessing: RGB, (pixel - 127.5) / 127.5
            input_data[idx] = (px[0] as f32 - 127.5) / 127.5;
            input_data[plane + idx] = (px[1] as f32 - 127.5) / 127.5;
            input_data[2 * plane + idx] = (px[2] as f32 - 127.5) / 127.5;
        }
    }
    let tensor: Tensor = tract_ndarray::Array4::from_shape_vec((1, 3, 112, 112), input_data)
        .map_err(|e| FaceError::Onnx(e.to_string()))?
        .into();
    let outputs = embedder
        .run(tvec!(tensor.into()))
        .map_err(|e| FaceError::Onnx(format!("embedder run: {e:#}")))?;
    let first = outputs
        .first()
        .ok_or_else(|| FaceError::Onnx("embedder returned no outputs".into()))?;
    let arr = first
        .to_array_view::<f32>()
        .map_err(|e| FaceError::Onnx(e.to_string()))?;
    let mut vec: Vec<f32> = arr.iter().copied().collect();
    if vec.is_empty() {
        return Err(FaceError::Onnx("embedder returned empty embedding".into()));
    }
    l2_normalize(&mut vec);
    Ok(vec)
}

/// Estimate the 2D similarity transform (scale + rotation + translation, no reflection/shear)
/// mapping `src` 5-point landmarks to `dst` (`ARCFACE_DST_112`).
/// Returns `[a, b, tx, ty]` such that:
///   u = a * x - b * y + tx
///   v = b * x + a * y + ty
/// Equivalent to `skimage.transform.SimilarityTransform` / Umeyama algorithm in 2D.
pub fn estimate_similarity_transform(src: &[[f32; 2]; 5], dst: &[[f32; 2]; 5]) -> Option<[f32; 4]> {
    let mut mx = 0.0f64;
    let mut my = 0.0f64;
    let mut mu = 0.0f64;
    let mut mv = 0.0f64;
    for i in 0..5 {
        mx += src[i][0] as f64;
        my += src[i][1] as f64;
        mu += dst[i][0] as f64;
        mv += dst[i][1] as f64;
    }
    mx /= 5.0;
    my /= 5.0;
    mu /= 5.0;
    mv /= 5.0;

    let mut denom = 0.0f64;
    let mut num_a = 0.0f64;
    let mut num_b = 0.0f64;
    for i in 0..5 {
        let dx = src[i][0] as f64 - mx;
        let dy = src[i][1] as f64 - my;
        let du = dst[i][0] as f64 - mu;
        let dv = dst[i][1] as f64 - mv;
        denom += dx * dx + dy * dy;
        num_a += dx * du + dy * dv;
        num_b += dx * dv - dy * du;
    }
    if denom < 1e-6 {
        return None;
    }
    let a = num_a / denom;
    let b = num_b / denom;
    if a * a + b * b < 1e-8 {
        return None;
    }
    let tx = mu - (a * mx - b * my);
    let ty = mv - (b * mx + a * my);
    Some([a as f32, b as f32, tx as f32, ty as f32])
}

/// Align and warp a face into a canonical 112x112 RGB image via bilinear interpolation
/// using the 5-point similarity transform to `ARCFACE_DST_112`.
pub fn align_face_112(src: &RgbImage, landmarks_px: &[[f32; 2]; 5]) -> RgbImage {
    let Some([a, b, tx, ty]) = estimate_similarity_transform(landmarks_px, &ARCFACE_DST_112) else {
        // Fallback to square crop around landmark bounds
        let min_x = landmarks_px.iter().map(|p| p[0]).fold(f32::INFINITY, f32::min);
        let max_x = landmarks_px.iter().map(|p| p[0]).fold(f32::NEG_INFINITY, f32::max);
        let min_y = landmarks_px.iter().map(|p| p[1]).fold(f32::INFINITY, f32::min);
        let max_y = landmarks_px.iter().map(|p| p[1]).fold(f32::NEG_INFINITY, f32::max);
        let pad = (max_x - min_x).max(max_y - min_y).max(16.0) * 0.6;
        return crop_square_arcface_112(src, [min_x - pad, min_y - pad, max_x + pad, max_y + pad]);
    };

    let det = a * a + b * b;
    let inv_a = a / det;
    let inv_b = b / det;

    let sw = src.width() as i32;
    let sh = src.height() as i32;
    let mut out = RgbImage::new(112, 112);

    for v in 0..112u32 {
        let dv = v as f32 - ty;
        for u in 0..112u32 {
            let du = u as f32 - tx;
            let sx = inv_a * du + inv_b * dv;
            let sy = -inv_b * du + inv_a * dv;

            let x0 = sx.floor() as i32;
            let y0 = sy.floor() as i32;
            let fx = sx - x0 as f32;
            let fy = sy - y0 as f32;

            let sample = |x: i32, y: i32| -> [f32; 3] {
                if x < 0 || y < 0 || x >= sw || y >= sh {
                    [0.0, 0.0, 0.0]
                } else {
                    let p = src.get_pixel(x as u32, y as u32).0;
                    [p[0] as f32, p[1] as f32, p[2] as f32]
                }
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
            for c in 0..3 {
                let val = p00[c] * w00 + p10[c] * w10 + p01[c] * w01 + p11[c] * w11;
                rgb[c] = val.round().clamp(0.0, 255.0) as u8;
            }
            out.put_pixel(u, v, Rgb(rgb));
        }
    }
    out
}

/// Fallback aspect-preserving square crop (used only with legacy detectors lacking 5-point landmarks).
fn crop_square_arcface_112(src: &RgbImage, box_px: [f32; 4]) -> RgbImage {
    let bw = (box_px[2] - box_px[0]).max(1.0);
    let bh = (box_px[3] - box_px[1]).max(1.0);
    let cx = 0.5 * (box_px[0] + box_px[2]);
    // Shift slightly down so forehead-to-chin boxes align closer to ArcFace eye/mouth heights.
    let cy = 0.5 * (box_px[1] + box_px[3]) + 0.04 * bh;
    let side = bw.max(bh) * 1.08;
    let half = side * 0.5;
    let sw = src.width() as i32;
    let sh = src.height() as i32;
    let mut out = RgbImage::new(112, 112);

    for v in 0..112u32 {
        let sy = (cy - half) + (v as f32 + 0.5) * side / 112.0 - 0.5;
        let y0 = sy.floor() as i32;
        let fy = sy - y0 as f32;
        for u in 0..112u32 {
            let sx = (cx - half) + (u as f32 + 0.5) * side / 112.0 - 0.5;
            let x0 = sx.floor() as i32;
            let fx = sx - x0 as f32;
            let sample = |x: i32, y: i32| -> [f32; 3] {
                if x < 0 || y < 0 || x >= sw || y >= sh {
                    [0.0, 0.0, 0.0]
                } else {
                    let p = src.get_pixel(x as u32, y as u32).0;
                    [p[0] as f32, p[1] as f32, p[2] as f32]
                }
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
            for c in 0..3 {
                let val = p00[c] * w00 + p10[c] * w10 + p01[c] * w01 + p11[c] * w11;
                rgb[c] = val.round().clamp(0.0, 255.0) as u8;
            }
            out.put_pixel(u, v, Rgb(rgb));
        }
    }
    out
}

fn fallback_face_descriptor(aligned: &RgbImage) -> Vec<f32> {
    let small = imageops::resize(aligned, 8, 8, imageops::FilterType::Triangle);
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

fn iou_xyxy(a: [f32; 4], b: [f32; 4]) -> f32 {
    let ix1 = a[0].max(b[0]);
    let iy1 = a[1].max(b[1]);
    let ix2 = a[2].min(b[2]);
    let iy2 = a[3].min(b[3]);
    let iw = (ix2 - ix1).max(0.0);
    let ih = (iy2 - iy1).max(0.0);
    let inter = iw * ih;
    let area_a = (a[2] - a[0]).max(0.0) * (a[3] - a[1]).max(0.0);
    let area_b = (b[2] - b[0]).max(0.0) * (b[3] - b[1]).max(0.0);
    let union = area_a + area_b - inter;
    if union > 1e-6 { inter / union } else { 0.0 }
}

fn nms_raw(mut dets: Vec<RawDetection>, iou_thresh: f32) -> Vec<RawDetection> {
    dets.sort_by(|a, b| b.score.total_cmp(&a.score));
    let mut kept = Vec::new();
    while !dets.is_empty() {
        let current = dets.remove(0);
        let cur_box = current.box_px;
        kept.push(current);
        dets.retain(|cand| iou_xyxy(cur_box, cand.box_px) < iou_thresh);
    }
    kept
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn similarity_transform_recovers_exact_rotation_scale_translation() {
        // Transform canonical ARCFACE_DST_112 by known scale=2.5, angle=30deg, offset=(100, 80)
        let angle = 30.0f32.to_radians();
        let scale = 2.5f32;
        let cos = angle.cos() * scale;
        let sin = angle.sin() * scale;
        let ox = 100.0f32;
        let oy = 80.0f32;

        let mut src = [[0.0f32; 2]; 5];
        for i in 0..5 {
            let [u, v] = ARCFACE_DST_112[i];
            src[i][0] = cos * u - sin * v + ox;
            src[i][1] = sin * u + cos * v + oy;
        }

        let [a, b, tx, ty] = estimate_similarity_transform(&src, &ARCFACE_DST_112).unwrap();
        for i in 0..5 {
            let u = a * src[i][0] - b * src[i][1] + tx;
            let v = b * src[i][0] + a * src[i][1] + ty;
            assert!((u - ARCFACE_DST_112[i][0]).abs() < 1e-3, "u mismatch: {u}");
            assert!((v - ARCFACE_DST_112[i][1]).abs() < 1e-3, "v mismatch: {v}");
        }
    }

    #[test]
    fn align_face_112_inverts_rotated_synthetic_image() {
        // Create a 300x300 image with bright white dots at known transformed landmark positions
        let mut img = RgbImage::from_pixel(300, 300, Rgb([20, 20, 20]));
        let angle = -20.0f32.to_radians();
        let scale = 1.6f32;
        let cos = angle.cos() * scale;
        let sin = angle.sin() * scale;
        let ox = 80.0f32;
        let oy = 70.0f32;

        let mut src = [[0.0f32; 2]; 5];
        for i in 0..5 {
            let [u, v] = ARCFACE_DST_112[i];
            let sx = cos * u - sin * v + ox;
            let sy = sin * u + cos * v + oy;
            src[i] = [sx, sy];
            for dy in -2..=2 {
                for dx in -2..=2 {
                    let px = (sx.round() as i32 + dx).clamp(0, 299) as u32;
                    let py = (sy.round() as i32 + dy).clamp(0, 299) as u32;
                    img.put_pixel(px, py, Rgb([250, 250, 250]));
                }
            }
        }

        let aligned = align_face_112(&img, &src);
        for [u, v] in ARCFACE_DST_112 {
            let px = aligned.get_pixel(u.round() as u32, v.round() as u32);
            assert!(px[0] > 200, "landmark ({u}, {v}) not aligned onto bright marker: {:?}", px);
        }
    }

    /// Manual benchmark against real ONNX models and photo paths passed via env vars:
    /// FACE_DET=... FACE_EMB=... FACE_TEST_PHOTOS="a.jpg;b.jpg;..." cargo test -p shibapix-faces --release bench_models -- --ignored --nocapture
    #[test]
    #[ignore]
    fn bench_models() {
        let det_path = std::path::PathBuf::from(std::env::var("FACE_DET").unwrap());
        let emb_path = std::path::PathBuf::from(std::env::var("FACE_EMB").unwrap());
        let t0 = std::time::Instant::now();
        let session = OnnxFaceSession::load(&det_path, Some(&emb_path)).unwrap();
        println!(
            "Loaded {:?} + embedder in {:?}",
            session.detector_kind(),
            t0.elapsed()
        );

        let photos_env = std::env::var("FACE_TEST_PHOTOS").unwrap_or_default();
        let mut all_faces: Vec<(usize, DetectedFace)> = Vec::new();
        for (idx, p) in photos_env.split(';').filter(|s| !s.is_empty()).enumerate() {
            let Ok(img) = image::open(p) else { continue };
            let t = std::time::Instant::now();
            let faces = session.detect_and_embed(&img, 0.55, 0.4).unwrap();
            println!("photo[{idx}]: {} faces in {:?}", faces.len(), t.elapsed());
            for f in faces {
                all_faces.push((idx, f));
            }
        }

        // Print same-photo different-person similarities
        let mut same_photo_sims = Vec::new();
        for i in 0..all_faces.len() {
            for j in (i + 1)..all_faces.len() {
                if all_faces[i].0 == all_faces[j].0 {
                    let s = crate::cosine_similarity(&all_faces[i].1.embedding, &all_faces[j].1.embedding);
                    same_photo_sims.push(s);
                }
            }
        }
        same_photo_sims.sort_by(|a, b| a.total_cmp(b));
        if !same_photo_sims.is_empty() {
            let n = same_photo_sims.len();
            println!(
                "Same-photo impostor sims (n={n}): p50={:.3} p90={:.3} p95={:.3} max={:.3}",
                same_photo_sims[n / 2],
                same_photo_sims[(n * 9) / 10],
                same_photo_sims[(n * 95) / 100],
                same_photo_sims[n - 1],
            );
        }

        // Print cross-photo max similarity per face (to see same-person matches)
        let mut cross_top = Vec::new();
        for i in 0..all_faces.len() {
            let mut best = -1.0f32;
            for j in 0..all_faces.len() {
                if all_faces[i].0 != all_faces[j].0 {
                    let s = crate::cosine_similarity(&all_faces[i].1.embedding, &all_faces[j].1.embedding);
                    best = best.max(s);
                }
            }
            if best > -0.5 {
                cross_top.push(best);
            }
        }
        cross_top.sort_by(|a, b| a.total_cmp(b));
        if !cross_top.is_empty() {
            let n = cross_top.len();
            println!(
                "Cross-photo best-match sims (n={n}): p10={:.3} p25={:.3} p50={:.3} p75={:.3} p90={:.3}",
                cross_top[n / 10],
                cross_top[n / 4],
                cross_top[n / 2],
                cross_top[(n * 3) / 4],
                cross_top[(n * 9) / 10],
            );
        }
    }
}

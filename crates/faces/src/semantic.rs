//! Local offline Chinese + English semantic image search powered by Chinese-CLIP (ViT-B/16)
//! running in pure-Rust `tract-onnx`. Image and text encoders load independently so indexing
//! and querying stay lean on memory.

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use image::{DynamicImage, imageops::FilterType};
use serde::{Deserialize, Serialize};
use tract_onnx::prelude::*;

use crate::cluster::l2_normalize;
use crate::onnx::RunnableModel;
use crate::{FaceError, Result};

pub const SEMANTIC_MODEL_ID: &str = "chinese-clip-vit-b16";
pub const IMAGE_SIZE: u32 = 224;
pub const CONTEXT_LENGTH: usize = 52;

const CLIP_MEAN: [f32; 3] = [0.48145466, 0.4578275, 0.40821073];
const CLIP_STD: [f32; 3] = [0.26862954, 0.26130258, 0.27577711];

struct ModelSpec {
    name: &'static str,
    file: &'static str,
    min_bytes: u64,
    urls: &'static [&'static str],
}

const VISUAL_MODEL: ModelSpec = ModelSpec {
    name: "Chinese-CLIP Vision",
    file: "visual.onnx",
    min_bytes: 50_000_000,
    urls: &[
        "https://huggingface.co/zihuv/chinese-clip-vit-base-patch16-onnx/resolve/main/visual.onnx",
        "https://hf-mirror.com/zihuv/chinese-clip-vit-base-patch16-onnx/resolve/main/visual.onnx",
        "https://hf-mirror.com/i-dj/chinese-clip-onnx/resolve/main/chinese-clip-vit-b-16/visual.onnx",
    ],
};

const TEXT_MODEL: ModelSpec = ModelSpec {
    name: "Chinese-CLIP Text",
    file: "text.onnx",
    min_bytes: 50_000_000,
    urls: &[
        "https://huggingface.co/zihuv/chinese-clip-vit-base-patch16-onnx/resolve/main/text.onnx",
        "https://hf-mirror.com/zihuv/chinese-clip-vit-base-patch16-onnx/resolve/main/text.onnx",
        "https://hf-mirror.com/i-dj/chinese-clip-onnx/resolve/main/chinese-clip-vit-b-16/text.onnx",
    ],
};

const VOCAB_FILE: ModelSpec = ModelSpec {
    name: "Chinese-CLIP Vocab",
    file: "vocab.txt",
    min_bytes: 10_000,
    urls: &[
        "https://huggingface.co/zihuv/chinese-clip-vit-base-patch16-onnx/resolve/main/vocab.txt",
        "https://hf-mirror.com/zihuv/chinese-clip-vit-base-patch16-onnx/resolve/main/vocab.txt",
        "https://hf-mirror.com/i-dj/chinese-clip-onnx/resolve/main/chinese-clip-vit-b-16/vocab.txt",
    ],
};

const ALL_FILES: [&ModelSpec; 3] = [&VOCAB_FILE, &VISUAL_MODEL, &TEXT_MODEL];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SemanticModelStatus {
    pub models_dir: String,
    pub visual_ready: bool,
    pub visual_bytes: u64,
    pub text_ready: bool,
    pub text_bytes: u64,
    pub vocab_ready: bool,
    pub ready: bool,
}

pub fn models_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("models").join("semantic")
}

pub fn visual_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(VISUAL_MODEL.file)
}

pub fn text_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(TEXT_MODEL.file)
}

pub fn vocab_path(app_data_dir: &Path) -> PathBuf {
    models_dir(app_data_dir).join(VOCAB_FILE.file)
}

pub fn model_status(app_data_dir: &Path) -> SemanticModelStatus {
    let dir = models_dir(app_data_dir);
    let v_bytes = std::fs::metadata(visual_path(app_data_dir)).map(|m| m.len()).unwrap_or(0);
    let t_bytes = std::fs::metadata(text_path(app_data_dir)).map(|m| m.len()).unwrap_or(0);
    let voc_bytes = std::fs::metadata(vocab_path(app_data_dir)).map(|m| m.len()).unwrap_or(0);
    let visual_ready = v_bytes >= VISUAL_MODEL.min_bytes;
    let text_ready = t_bytes >= TEXT_MODEL.min_bytes;
    let vocab_ready = voc_bytes >= VOCAB_FILE.min_bytes;
    SemanticModelStatus {
        models_dir: dir.to_string_lossy().to_string(),
        visual_ready,
        visual_bytes: v_bytes,
        text_ready,
        text_bytes: t_bytes,
        vocab_ready,
        ready: visual_ready && text_ready && vocab_ready,
    }
}

pub fn import_model_file(app_data_dir: &Path, kind: &str, src: &Path) -> Result<SemanticModelStatus> {
    let dir = models_dir(app_data_dir);
    std::fs::create_dir_all(&dir)?;
    let dst = match kind {
        "text" => text_path(app_data_dir),
        "vocab" => vocab_path(app_data_dir),
        _ => visual_path(app_data_dir),
    };
    std::fs::copy(src, &dst)?;
    Ok(model_status(app_data_dir))
}

pub async fn download_models(
    app_data_dir: &Path,
    mut on_progress: impl FnMut(&str, u64, Option<u64>),
) -> Result<SemanticModelStatus> {
    for spec in ALL_FILES {
        let dest = models_dir(app_data_dir).join(spec.file);
        let present = std::fs::metadata(&dest).is_ok_and(|m| m.len() >= spec.min_bytes);
        if present {
            continue;
        }
        crate::download_with_mirrors_min(spec.urls, &dest, None, spec.min_bytes, |got, total| {
            on_progress(spec.name, got, total);
        })
        .await?;
    }
    Ok(model_status(app_data_dir))
}

// ---------------------------------------------------------------------------
// Vision Encoder (ViT-B/16 -> 512-dim L2-normalized embedding)
// ---------------------------------------------------------------------------

pub struct SemanticVisionSession {
    model: RunnableModel,
}

impl SemanticVisionSession {
    pub fn open(app_data_dir: &Path) -> Result<Self> {
        let path = visual_path(app_data_dir);
        if std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0) < VISUAL_MODEL.min_bytes {
            return Err(FaceError::ModelsMissing);
        }
        Self::load(&path)
    }

    pub fn load(path: &Path) -> Result<Self> {
        let sz = IMAGE_SIZE as usize;
        let model = tract_onnx::onnx()
            .model_for_path(path)
            .and_then(|m| {
                m.with_input_fact(0, InferenceFact::dt_shape(f32::datum_type(), tvec!(1, 3, sz, sz)))
            })
            .and_then(|m| m.into_optimized())
            .and_then(|m| m.into_runnable())
            .map_err(|e| FaceError::Onnx(format!("{}: {e:#}", path.display())))?;
        Ok(Self { model })
    }

    pub fn encode_image(&self, img: &DynamicImage) -> Result<Vec<f32>> {
        let resized = img.resize_exact(IMAGE_SIZE, IMAGE_SIZE, FilterType::Triangle).to_rgb8();
        let sz = IMAGE_SIZE as usize;
        let mut data = vec![0f32; 3 * sz * sz];
        let plane = sz * sz;
        for (idx, p) in resized.pixels().enumerate() {
            for c in 0..3 {
                let v = f32::from(p.0[c]) / 255.0;
                data[c * plane + idx] = (v - CLIP_MEAN[c]) / CLIP_STD[c];
            }
        }
        let input: Tensor = tract_ndarray::Array4::from_shape_vec((1, 3, sz, sz), data)
            .map_err(|e| FaceError::Onnx(e.to_string()))?
            .into();
        let out = self
            .model
            .run(tvec!(input.into()))
            .map_err(|e| FaceError::Onnx(format!("{e:#}")))?;
        let mut vec: Vec<f32> = out[0]
            .to_array_view::<f32>()
            .map_err(|e| FaceError::Onnx(e.to_string()))?
            .iter()
            .copied()
            .collect();
        l2_normalize(&mut vec);
        Ok(vec)
    }
}

// ---------------------------------------------------------------------------
// Pure-Rust Chinese/English BERT WordPiece Tokenizer + Text Encoder
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
enum TextInputKind {
    InputIds,
    AttentionMask,
    TokenTypeIds,
}

pub struct WordPieceTokenizer {
    vocab: HashMap<String, i64>,
    cls_id: i64,
    sep_id: i64,
    unk_id: i64,
    pad_id: i64,
}

impl WordPieceTokenizer {
    pub fn from_file(path: &Path) -> Result<Self> {
        let text = std::fs::read_to_string(path)?;
        Ok(Self::from_str(&text))
    }

    pub fn from_str(content: &str) -> Self {
        let mut vocab = HashMap::new();
        for (i, line) in content.lines().enumerate() {
            let tok = line.trim_end_matches('\r');
            if !tok.is_empty() {
                vocab.insert(tok.to_string(), i as i64);
            }
        }
        let cls_id = *vocab.get("[CLS]").unwrap_or(&101);
        let sep_id = *vocab.get("[SEP]").unwrap_or(&102);
        let unk_id = *vocab.get("[UNK]").unwrap_or(&100);
        let pad_id = *vocab.get("[PAD]").unwrap_or(&0);
        Self { vocab, cls_id, sep_id, unk_id, pad_id }
    }

    /// Encode text into fixed-length `(input_ids, attention_mask, token_type_ids)` of length `max_len`.
    pub fn encode(&self, text: &str, max_len: usize) -> (Vec<i64>, Vec<i64>, Vec<i64>) {
        let mut ids = Vec::with_capacity(max_len);
        ids.push(self.cls_id);

        let limit = max_len.saturating_sub(2);
        'outer: for piece in basic_tokenize(text) {
            if let Some(&id) = self.vocab.get(&piece) {
                if ids.len() - 1 >= limit {
                    break;
                }
                ids.push(id);
                continue;
            }
            for sub_id in self.wordpiece(&piece) {
                if ids.len() - 1 >= limit {
                    break 'outer;
                }
                ids.push(sub_id);
            }
        }
        ids.push(self.sep_id);

        let valid = ids.len();
        ids.resize(max_len, self.pad_id);
        let mut mask = vec![0i64; max_len];
        for m in mask.iter_mut().take(valid) {
            *m = 1;
        }
        let token_types = vec![0i64; max_len];
        (ids, mask, token_types)
    }

    fn wordpiece(&self, word: &str) -> Vec<i64> {
        let chars: Vec<char> = word.chars().collect();
        if chars.is_empty() || chars.len() > 64 {
            return vec![self.unk_id];
        }
        let mut out = Vec::new();
        let mut start = 0;
        while start < chars.len() {
            let mut end = chars.len();
            let mut found: Option<i64> = None;
            while start < end {
                let slice: String = chars[start..end].iter().collect();
                let candidate = if start == 0 { slice } else { format!("##{slice}") };
                if let Some(&id) = self.vocab.get(&candidate) {
                    found = Some(id);
                    break;
                }
                end -= 1;
            }
            match found {
                Some(id) => {
                    out.push(id);
                    start = end;
                }
                None => return vec![self.unk_id],
            }
        }
        out
    }
}

fn is_cjk(c: char) -> bool {
    let cp = c as u32;
    matches!(
        cp,
        0x4E00..=0x9FFF
            | 0x3400..=0x4DBF
            | 0x20000..=0x2A6DF
            | 0x2A700..=0x2B73F
            | 0x2B740..=0x2B81F
            | 0x2B820..=0x2CEAF
            | 0xF900..=0xFAFF
            | 0x2F800..=0x2FA1F
            | 0x3040..=0x30FF
            | 0xAC00..=0xD7AF
    )
}

fn is_punct(c: char) -> bool {
    c.is_ascii_punctuation() || matches!(c as u32, 0x3000..=0x303F | 0xFF00..=0xFFEF)
}

fn basic_tokenize(text: &str) -> Vec<String> {
    let mut tokens = Vec::new();
    let mut buf = String::new();
    let flush = |buf: &mut String, out: &mut Vec<String>| {
        if !buf.is_empty() {
            out.push(std::mem::take(buf));
        }
    };
    for ch in text.chars() {
        if ch.is_whitespace() || ch.is_control() {
            flush(&mut buf, &mut tokens);
        } else if is_cjk(ch) || is_punct(ch) {
            flush(&mut buf, &mut tokens);
            tokens.push(ch.to_string());
        } else {
            for lc in ch.to_lowercase() {
                buf.push(lc);
            }
        }
    }
    flush(&mut buf, &mut tokens);
    tokens
}

pub struct SemanticTextSession {
    model: RunnableModel,
    tokenizer: WordPieceTokenizer,
    inputs: Vec<TextInputKind>,
}

impl SemanticTextSession {
    pub fn open(app_data_dir: &Path) -> Result<Self> {
        let tp = text_path(app_data_dir);
        let vp = vocab_path(app_data_dir);
        if std::fs::metadata(&tp).map(|m| m.len()).unwrap_or(0) < TEXT_MODEL.min_bytes
            || std::fs::metadata(&vp).map(|m| m.len()).unwrap_or(0) < VOCAB_FILE.min_bytes
        {
            return Err(FaceError::ModelsMissing);
        }
        Self::load(&tp, &vp)
    }

    pub fn load(text_onnx: &Path, vocab: &Path) -> Result<Self> {
        let tokenizer = WordPieceTokenizer::from_file(vocab)?;
        let mut model = tract_onnx::onnx()
            .model_for_path(text_onnx)
            .map_err(|e| FaceError::Onnx(format!("{}: {e:#}", text_onnx.display())))?;
        let outlets = model
            .input_outlets()
            .map_err(|e| FaceError::Onnx(format!("{e:#}")))?
            .to_vec();
        let mut inputs = Vec::with_capacity(outlets.len());
        for (idx, outlet) in outlets.iter().enumerate() {
            let name = model.node(outlet.node).name.to_ascii_lowercase();
            let kind = if name.contains("mask") {
                TextInputKind::AttentionMask
            } else if name.contains("type") || name.contains("segment") {
                TextInputKind::TokenTypeIds
            } else {
                TextInputKind::InputIds
            };
            inputs.push(kind);
            model = model
                .with_input_fact(idx, InferenceFact::dt_shape(i64::datum_type(), tvec!(1, CONTEXT_LENGTH)))
                .map_err(|e| FaceError::Onnx(format!("{e:#}")))?;
        }
        let runnable = model
            .into_optimized()
            .and_then(|m| m.into_runnable())
            .map_err(|e| FaceError::Onnx(format!("{}: {e:#}", text_onnx.display())))?;
        Ok(Self { model: runnable, tokenizer, inputs })
    }

    pub fn encode_text(&self, query: &str) -> Result<Vec<f32>> {
        let (ids, mask, types) = self.tokenizer.encode(query, CONTEXT_LENGTH);
        let mut feeds: TVec<TValue> = tvec!();
        for kind in &self.inputs {
            let vec = match kind {
                TextInputKind::InputIds => ids.clone(),
                TextInputKind::AttentionMask => mask.clone(),
                TextInputKind::TokenTypeIds => types.clone(),
            };
            let t: Tensor = tract_ndarray::Array2::from_shape_vec((1, CONTEXT_LENGTH), vec)
                .map_err(|e| FaceError::Onnx(e.to_string()))?
                .into();
            feeds.push(t.into());
        }
        let out = self
            .model
            .run(feeds)
            .map_err(|e| FaceError::Onnx(format!("{e:#}")))?;
        let mut vec: Vec<f32> = out[0]
            .to_array_view::<f32>()
            .map_err(|e| FaceError::Onnx(e.to_string()))?
            .iter()
            .copied()
            .collect();
        l2_normalize(&mut vec);
        Ok(vec)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wordpiece_tokenizes_chinese_english_and_mixed_queries() {
        let vocab = "[PAD]\n[UNK]\n[CLS]\n[SEP]\n海\n边\n日\n落\n柴\n犬\nsun\n##set\nbeach\n2026\n";
        let tok = WordPieceTokenizer::from_str(vocab);
        let (ids, mask, types) = tok.encode("海边日落 Sunset beach 2026", 16);
        assert_eq!(ids.len(), 16);
        assert_eq!(ids[0], 2); // [CLS]
        // 海(4) 边(5) 日(6) 落(7) sun(10) ##set(11) beach(12) 2026(13) [SEP](3)
        assert_eq!(&ids[1..10], &[4, 5, 6, 7, 10, 11, 12, 13, 3]);
        assert_eq!(&mask[..10], &[1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
        assert_eq!(&mask[10..], &[0, 0, 0, 0, 0, 0]);
        assert!(types.iter().all(|&x| x == 0));
    }

    #[test]
    fn wordpiece_truncates_safely_with_sep() {
        let vocab = "[PAD]\n[UNK]\n[CLS]\n[SEP]\n猫\n";
        let tok = WordPieceTokenizer::from_str(vocab);
        let (ids, mask, _) = tok.encode("猫猫猫猫猫猫猫猫", 6);
        assert_eq!(ids, vec![2, 4, 4, 4, 4, 3]);
        assert_eq!(mask, vec![1, 1, 1, 1, 1, 1]);
    }
}

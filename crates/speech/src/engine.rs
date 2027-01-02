//! Offline speech recognition engine built on sherpa-onnx + Silero VAD.

use std::path::Path;

use sherpa_onnx::{
    OfflineDolphinModelConfig, OfflineFireRedAsrCtcModelConfig, OfflineMoonshineModelConfig,
    OfflineNemoEncDecCtcModelConfig, OfflineParaformerModelConfig, OfflineRecognizer,
    OfflineRecognizerConfig, OfflineSenseVoiceModelConfig, OfflineTransducerModelConfig,
    OfflineWenetCtcModelConfig, OfflineWhisperModelConfig, OfflineZipformerCtcModelConfig,
    SileroVadModelConfig, VadModelConfig, VoiceActivityDetector,
};

use crate::audio::{AudioReader, SAMPLE_RATE};
use crate::catalog::Model;
use crate::cues::{self, Cue};
use crate::{Error, Result};

const WINDOW: usize = 512;
const MAX_SPEECH: f32 = 12.0;
const REPORT_EVERY: f64 = 2.0;

pub fn default_threads() -> i32 {
    let cores = std::thread::available_parallelism().map_or(2, |n| n.get());
    (cores / 2).clamp(1, 4) as i32
}

pub struct Engine {
    recognizer: OfflineRecognizer,
    vad_model: String,
}

pub struct Step {
    pub cues: Vec<Cue>,
    pub reached: f64,
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Outcome {
    pub reached: f64,
    pub eof: bool,
}

fn path_str(path: &Path) -> Result<String> {
    path.to_str()
        .map(str::to_string)
        .ok_or_else(|| Error::Load("the model path is not valid UTF-8".into()))
}

fn recognizer_config(dir: &Path, model: &Model, threads: i32) -> Result<OfflineRecognizerConfig> {
    let file = |role: &str| -> Result<Option<String>> {
        match model.file(role) {
            Some(f) => {
                let path = dir.join(&f.name);
                if !path.is_file() {
                    return Err(Error::Load(format!("{} is missing", f.name)));
                }
                Ok(Some(path_str(&path)?))
            }
            None => Ok(None),
        }
    };
    let need = |role: &str| -> Result<Option<String>> {
        file(role)?
            .map(Some)
            .ok_or_else(|| Error::Load(format!("the model has no {role} file")))
    };
    let option = |key: &str| model.options.get(key).cloned().filter(|v| !v.is_empty());

    let mut config = OfflineRecognizerConfig::default();
    let m = &mut config.model_config;
    m.tokens = need("tokens")?;
    m.num_threads = threads;
    m.model_type = option("model_type");
    match model.kind.as_str() {
        "sense_voice" => {
            m.sense_voice = OfflineSenseVoiceModelConfig {
                model: need("model")?,
                language: option("language"),
                use_itn: option("use_itn").is_none_or(|v| v != "false"),
            };
        }
        "whisper" => {
            m.whisper = OfflineWhisperModelConfig {
                encoder: need("encoder")?,
                decoder: need("decoder")?,
                language: option("language"),
                task: Some("transcribe".into()),
                ..Default::default()
            };
            m.model_type.get_or_insert_with(|| "whisper".into());
        }
        "paraformer" => {
            m.paraformer = OfflineParaformerModelConfig {
                model: need("model")?,
            };
            m.model_type.get_or_insert_with(|| "paraformer".into());
        }
        "transducer" => {
            m.transducer = OfflineTransducerModelConfig {
                encoder: need("encoder")?,
                decoder: need("decoder")?,
                joiner: need("joiner")?,
            };
            m.model_type.get_or_insert_with(|| "transducer".into());
        }
        "nemo_ctc" => {
            m.nemo_ctc = OfflineNemoEncDecCtcModelConfig {
                model: need("model")?,
            };
        }
        "moonshine" => {
            m.moonshine = OfflineMoonshineModelConfig {
                preprocessor: file("preprocessor")?,
                encoder: need("encoder")?,
                uncached_decoder: file("uncached_decoder")?,
                cached_decoder: file("cached_decoder")?,
                merged_decoder: file("merged_decoder")?,
            };
        }
        "dolphin" => {
            m.dolphin = OfflineDolphinModelConfig {
                model: need("model")?,
            };
        }
        "zipformer_ctc" => {
            m.zipformer_ctc = OfflineZipformerCtcModelConfig {
                model: need("model")?,
            };
        }
        "wenet_ctc" => {
            m.wenet_ctc = OfflineWenetCtcModelConfig {
                model: need("model")?,
            };
        }
        "fire_red_asr_ctc" => {
            m.fire_red_asr_ctc = OfflineFireRedAsrCtcModelConfig {
                model: need("model")?,
            };
        }
        other => return Err(Error::Unsupported(other.to_string())),
    }
    Ok(config)
}

impl Engine {
    pub fn load(dir: &Path, model: &Model, vad: &Path, threads: i32) -> Result<Engine> {
        if !model.supported() {
            return Err(Error::Unsupported(model.kind.clone()));
        }
        if !vad.is_file() {
            return Err(Error::Load("the voice detection model is missing".into()));
        }
        let config = recognizer_config(dir, model, threads.max(1))?;
        let recognizer = OfflineRecognizer::create(&config)
            .ok_or_else(|| Error::Load(format!("cannot load {}", model.id)))?;
        Ok(Engine {
            recognizer,
            vad_model: path_str(vad)?,
        })
    }

    fn detector(&self) -> Result<VoiceActivityDetector> {
        let config = VadModelConfig {
            silero_vad: SileroVadModelConfig {
                model: Some(self.vad_model.clone()),
                threshold: 0.5,
                min_silence_duration: 0.5,
                min_speech_duration: 0.25,
                window_size: WINDOW as i32,
                max_speech_duration: MAX_SPEECH,
            },
            sample_rate: SAMPLE_RATE as i32,
            num_threads: 1,
            ..Default::default()
        };
        VoiceActivityDetector::create(&config, 60.0)
            .ok_or_else(|| Error::Load("cannot load the voice detection model".into()))
    }

    fn drain(&self, vad: &VoiceActivityDetector, base: f64, out: &mut Vec<Cue>) {
        let rate = f64::from(SAMPLE_RATE);
        while let Some(segment) = vad.front() {
            let start = base + segment.start() as f64 / rate;
            let samples = segment.samples();
            let duration = samples.len() as f64 / rate;
            let stream = self.recognizer.create_stream();
            stream.accept_waveform(SAMPLE_RATE as i32, samples);
            self.recognizer.decode(&stream);
            if let Some(result) = stream.get_result() {
                let new = cues::split(
                    start,
                    duration,
                    &result.text,
                    &result.tokens,
                    result.timestamps.as_deref(),
                );
                out.extend(new);
            }
            drop(segment);
            vad.pop();
        }
    }

    /// Transcribe an audio stream from its current position to EOF.
    /// Return `false` from `sink` to cancel early.
    pub fn transcribe(
        &self,
        reader: &mut AudioReader,
        sink: &mut dyn FnMut(Step) -> bool,
    ) -> Result<Outcome> {
        let vad = self.detector()?;
        let rate = f64::from(SAMPLE_RATE);
        let base = reader.position();
        let mut pending: Vec<f32> = Vec::with_capacity(WINDOW * 4);
        let mut fed = 0usize;
        let mut reached = base;
        let mut reported = base;
        let mut cues: Vec<Cue> = Vec::new();

        loop {
            let Some(chunk) = reader.read()? else {
                break;
            };
            pending.extend_from_slice(chunk.samples);
            let mut offset = 0;
            while pending.len() - offset >= WINDOW {
                vad.accept_waveform(&pending[offset..offset + WINDOW]);
                offset += WINDOW;
                fed += WINDOW;
            }
            pending.drain(..offset);

            let had = !vad.is_empty();
            if had {
                self.drain(&vad, base, &mut cues);
            }
            let now = base + fed as f64 / rate;
            if !vad.detected() {
                reached = now;
            } else if let Some(last) = cues.last() {
                reached = reached.max(last.end.min(now));
            }
            if had || reached - reported >= REPORT_EVERY {
                reported = reached;
                if !sink(Step {
                    cues: std::mem::take(&mut cues),
                    reached,
                }) {
                    return Ok(Outcome {
                        reached,
                        eof: false,
                    });
                }
            }
        }

        if !pending.is_empty() {
            pending.resize(WINDOW, 0.0);
            vad.accept_waveform(&pending);
        }
        vad.flush();
        self.drain(&vad, base, &mut cues);
        let reached = reader.position();
        sink(Step { cues, reached });
        Ok(Outcome { reached, eof: true })
    }
}

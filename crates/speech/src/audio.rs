//! Streaming audio decoder producing 16 kHz mono f32 samples for speech recognition.
//!
//! Uses pure-Rust Symphonia (MP3, AAC/M4A, Vorbis, FLAC, WAV, CAF, MKV) plus `opus-decoder`
//! for Opus streams in Ogg/WebM/CAF.

use std::fs::File;
use std::path::Path;

use opus_decoder::OpusDecoder;
use sherpa_onnx::LinearResampler;
use symphonia::core::codecs::audio::well_known::CODEC_ID_OPUS;
use symphonia::core::codecs::audio::{AudioDecoder, AudioDecoderOptions};
use symphonia::core::errors::Error as SymError;
use symphonia::core::formats::probe::Hint;
use symphonia::core::formats::{FormatOptions, FormatReader, TrackType};
use symphonia::core::io::{MediaSource, MediaSourceStream};
use symphonia::core::meta::MetadataOptions;
use symphonia::core::packet::Packet;

use crate::{Error, Result};

pub const SAMPLE_RATE: u32 = 16_000;
const MAX_BAD_PACKETS: usize = 200;
const OPUS_RATE: u32 = 48_000;

enum Decoder {
    Symphonia(Box<dyn AudioDecoder>),
    Opus {
        decoder: Box<OpusDecoder>,
        skip: usize,
    },
}

impl Decoder {
    fn reset(&mut self) {
        match self {
            Decoder::Symphonia(d) => d.reset(),
            Decoder::Opus { decoder, skip } => {
                decoder.reset();
                *skip = 0;
            }
        }
    }
}

enum Decoded {
    Samples { rate: u32, channels: usize },
    Bad,
    Reset,
}

pub struct AudioReader {
    format: Box<dyn FormatReader>,
    decoder: Decoder,
    track_id: u32,
    duration: Option<f64>,
    resampler: Option<LinearResampler>,
    rate: u32,
    out: u32,
    interleaved: Vec<f32>,
    mono: Vec<f32>,
    position: f64,
}

pub struct Chunk<'a> {
    pub start: f64,
    pub samples: &'a [f32],
}

fn unsupported(err: SymError) -> Error {
    Error::Audio(err.to_string())
}

impl AudioReader {
    pub fn open(path: &Path) -> Result<AudioReader> {
        let file = File::open(path)?;
        let ext = path.extension().and_then(|e| e.to_str());
        Self::from_source(Box::new(file), ext)
    }

    pub fn from_source(source: Box<dyn MediaSource>, ext: Option<&str>) -> Result<AudioReader> {
        let stream = MediaSourceStream::new(source, Default::default());
        let mut hint = Hint::new();
        if let Some(ext) = ext {
            hint.with_extension(ext);
        }
        let format = symphonia::default::get_probe()
            .probe(
                &hint,
                stream,
                FormatOptions::default(),
                MetadataOptions::default(),
            )
            .map_err(unsupported)?;
        let track = format
            .default_track(TrackType::Audio)
            .ok_or_else(|| Error::Audio("no audio track".into()))?;
        let params = track
            .codec_params
            .as_ref()
            .and_then(|p| p.audio())
            .ok_or_else(|| Error::Audio("unknown audio codec".into()))?;
        let decoder = if params.codec == CODEC_ID_OPUS {
            let decoder =
                OpusDecoder::new(SAMPLE_RATE, 1).map_err(|e| Error::Audio(format!("opus: {e}")))?;
            let pre_skip = track.delay.unwrap_or(0) as usize;
            Decoder::Opus {
                decoder: Box::new(decoder),
                skip: pre_skip * SAMPLE_RATE as usize / OPUS_RATE as usize,
            }
        } else {
            Decoder::Symphonia(
                symphonia::default::get_codecs()
                    .make_audio_decoder(params, &AudioDecoderOptions::default())
                    .map_err(unsupported)?,
            )
        };
        let duration = match (track.time_base, track.duration) {
            (Some(base), Some(d)) => base.calc_duration(d).map(|t| t.as_secs_f64()),
            _ => None,
        };
        Ok(AudioReader {
            track_id: track.id,
            duration,
            format,
            decoder,
            resampler: None,
            rate: 0,
            out: SAMPLE_RATE,
            interleaved: Vec::new(),
            mono: Vec::new(),
            position: 0.0,
        })
    }

    pub fn duration(&self) -> Option<f64> {
        self.duration
    }

    pub fn position(&self) -> f64 {
        self.position
    }

    fn decode(&mut self, packet: &Packet) -> Result<Decoded> {
        match &mut self.decoder {
            Decoder::Symphonia(decoder) => match decoder.decode(packet) {
                Ok(buf) => {
                    let spec = buf.spec();
                    let (rate, channels) = (spec.rate(), spec.channels().count());
                    buf.copy_to_vec_interleaved(&mut self.interleaved);
                    Ok(Decoded::Samples { rate, channels })
                }
                Err(SymError::DecodeError(_) | SymError::IoError(_)) => Ok(Decoded::Bad),
                Err(SymError::ResetRequired) => Ok(Decoded::Reset),
                Err(e) => Err(unsupported(e)),
            },
            Decoder::Opus { decoder, skip } => {
                self.interleaved
                    .resize(decoder.max_frame_size_per_channel(), 0.0);
                let out = &mut self.interleaved;
                let decoded = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    decoder.decode_float(&packet.data, out, false)
                }));
                let decoded = match decoded {
                    Ok(result) => result,
                    Err(_) => {
                        decoder.reset();
                        return Ok(Decoded::Bad);
                    }
                };
                match decoded {
                    Ok(n) => {
                        self.interleaved.truncate(n);
                        let dropped = (*skip).min(n);
                        self.interleaved.drain(..dropped);
                        *skip -= dropped;
                        Ok(Decoded::Samples {
                            rate: SAMPLE_RATE,
                            channels: 1,
                        })
                    }
                    Err(_) => Ok(Decoded::Bad),
                }
            }
        }
    }

    pub fn read(&mut self) -> Result<Option<Chunk<'_>>> {
        let mut bad = 0usize;
        loop {
            let packet = match self.format.next_packet() {
                Ok(Some(p)) => p,
                Ok(None) => return self.finish(),
                Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                    return self.finish();
                }
                Err(SymError::IoError(e)) => return Err(Error::Io(e)),
                Err(SymError::ResetRequired) => {
                    self.decoder.reset();
                    continue;
                }
                Err(e) => return Err(unsupported(e)),
            };
            if packet.track_id != self.track_id {
                continue;
            }
            let (rate, channels) = match self.decode(&packet)? {
                Decoded::Samples { rate, channels } => (rate, channels),
                Decoded::Bad => {
                    bad += 1;
                    if bad > MAX_BAD_PACKETS {
                        return Err(Error::Audio("too many undecodable packets".into()));
                    }
                    continue;
                }
                Decoded::Reset => {
                    self.decoder.reset();
                    continue;
                }
            };
            if channels == 0 || rate == 0 || self.interleaved.is_empty() {
                continue;
            }
            self.mono.clear();
            if channels == 1 {
                self.mono.extend_from_slice(&self.interleaved);
            } else {
                let scale = 1.0 / channels as f32;
                self.mono.extend(
                    self.interleaved
                        .chunks_exact(channels)
                        .map(|frame| frame.iter().sum::<f32>() * scale),
                );
            }
            if rate != self.out {
                if self.rate != rate {
                    self.resampler = Some(
                        LinearResampler::create(rate as i32, self.out as i32)
                            .ok_or_else(|| Error::Audio(format!("cannot resample {rate} Hz")))?,
                    );
                    self.rate = rate;
                }
                if let Some(r) = &self.resampler {
                    self.mono = r.resample(&self.mono, false);
                }
            }
            if self.mono.is_empty() {
                continue;
            }
            let start = self.position;
            self.position += self.mono.len() as f64 / f64::from(self.out);
            return Ok(Some(Chunk {
                start,
                samples: &self.mono,
            }));
        }
    }

    fn finish(&mut self) -> Result<Option<Chunk<'_>>> {
        if self.duration.is_none_or(|d| d < self.position) {
            self.duration = Some(self.position);
        }
        Ok(None)
    }
}

/// Extract normalized real audio waveform peaks (`0.0..=1.0`) across `buckets` evenly spaced slices.
///
/// Decodes packets directly without resampling so peak extraction stays fast and streaming-friendly.
pub fn extract_waveform_peaks(path: &Path, buckets: usize) -> Result<Vec<f32>> {
    let buckets = buckets.clamp(16, 512);
    let file = File::open(path)?;
    let ext = path.extension().and_then(|e| e.to_str());
    let stream = MediaSourceStream::new(Box::new(file), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = ext {
        hint.with_extension(ext);
    }
    let mut format = symphonia::default::get_probe()
        .probe(
            &hint,
            stream,
            FormatOptions::default(),
            MetadataOptions::default(),
        )
        .map_err(unsupported)?;
    let track = format
        .default_track(TrackType::Audio)
        .ok_or_else(|| Error::Audio("no audio track".into()))?;
    let track_id = track.id;
    let params = track
        .codec_params
        .as_ref()
        .and_then(|p| p.audio())
        .ok_or_else(|| Error::Audio("unknown audio codec".into()))?;
    let mut decoder = if params.codec == CODEC_ID_OPUS {
        let dec =
            OpusDecoder::new(SAMPLE_RATE, 1).map_err(|e| Error::Audio(format!("opus: {e}")))?;
        let pre_skip = track.delay.unwrap_or(0) as usize;
        Decoder::Opus {
            decoder: Box::new(dec),
            skip: pre_skip * SAMPLE_RATE as usize / OPUS_RATE as usize,
        }
    } else {
        Decoder::Symphonia(
            symphonia::default::get_codecs()
                .make_audio_decoder(params, &AudioDecoderOptions::default())
                .map_err(unsupported)?,
        )
    };

    // Collect compact per-frame peak/RMS points (~1000-4000 floats for typical recordings,
    // downsampled dynamically if a very long file exceeds budget).
    let mut chunk_levels: Vec<f32> = Vec::with_capacity(2048);
    let mut interleaved: Vec<f32> = Vec::new();
    let mut bad = 0usize;

    loop {
        let packet = match format.next_packet() {
            Ok(Some(p)) => p,
            Ok(None) => break,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(SymError::IoError(e)) => return Err(Error::Io(e)),
            Err(SymError::ResetRequired) => {
                decoder.reset();
                continue;
            }
            Err(e) => return Err(unsupported(e)),
        };
        if packet.track_id != track_id {
            continue;
        }
        let channels = match &mut decoder {
            Decoder::Symphonia(dec) => match dec.decode(&packet) {
                Ok(buf) => {
                    let ch = buf.spec().channels().count().max(1);
                    buf.copy_to_vec_interleaved(&mut interleaved);
                    ch
                }
                Err(SymError::DecodeError(_) | SymError::IoError(_)) => {
                    bad += 1;
                    if bad > MAX_BAD_PACKETS {
                        return Err(Error::Audio("too many undecodable packets".into()));
                    }
                    continue;
                }
                Err(SymError::ResetRequired) => {
                    dec.reset();
                    continue;
                }
                Err(e) => return Err(unsupported(e)),
            },
            Decoder::Opus { decoder: dec, skip } => {
                interleaved.resize(dec.max_frame_size_per_channel(), 0.0);
                let decoded = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    dec.decode_float(&packet.data, &mut interleaved, false)
                }));
                match decoded {
                    Ok(Ok(n)) => {
                        interleaved.truncate(n);
                        let dropped = (*skip).min(n);
                        interleaved.drain(..dropped);
                        *skip -= dropped;
                        1
                    }
                    _ => {
                        dec.reset();
                        bad += 1;
                        if bad > MAX_BAD_PACKETS {
                            return Err(Error::Audio("too many undecodable packets".into()));
                        }
                        continue;
                    }
                }
            }
        };

        if interleaved.is_empty() {
            continue;
        }

        // Split large packets into ~256-frame sub-slices so short audio files retain crisp detail.
        let frames = interleaved.len() / channels;
        let sub_frames = 256usize;
        let mut f = 0usize;
        while f < frames {
            let end = (f + sub_frames).min(frames);
            let mut sum_sq = 0.0f64;
            let mut peak = 0.0f32;
            let count = (end - f).max(1);
            for frame_idx in f..end {
                let base = frame_idx * channels;
                let mut v = 0.0f32;
                for c in 0..channels {
                    v += interleaved[base + c];
                }
                v /= channels as f32;
                let a = v.abs();
                if a > peak {
                    peak = a;
                }
                sum_sq += f64::from(v) * f64::from(v);
            }
            let rms = (sum_sq / count as f64).sqrt() as f32;
            // Blend RMS + transient peak for an authentic, readable studio waveform.
            chunk_levels.push(rms * 0.65 + peak * 0.35);
            f = end;
        }

        // Keep memory strictly bounded on multi-hour recordings by halving resolution in-place.
        if chunk_levels.len() >= 131_072 {
            let mut folded = Vec::with_capacity(chunk_levels.len() / 2);
            for pair in chunk_levels.chunks(2) {
                folded.push(pair.iter().copied().fold(0.0f32, f32::max));
            }
            chunk_levels = folded;
        }
    }

    if chunk_levels.is_empty() {
        return Ok(vec![0.04; buckets]);
    }

    let n = chunk_levels.len();
    let mut out = vec![0.0f32; buckets];
    for (b, slot) in out.iter_mut().enumerate() {
        let start = b * n / buckets;
        let end = ((b + 1) * n / buckets).max(start + 1).min(n);
        let mut peak = 0.0f32;
        for &v in &chunk_levels[start..end] {
            if v > peak {
                peak = v;
            }
        }
        *slot = peak;
    }

    // Normalize relative to the 98th percentile so one sharp click doesn't squash the entire file.
    let mut sorted = out.clone();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let ref_peak = sorted[(sorted.len() * 98 / 100).min(sorted.len() - 1)].max(0.001);
    for v in &mut out {
        let norm = (*v / ref_peak).clamp(0.0, 1.0);
        // Gentle perceptual compression: silence stays flat near 0.03, speech spans 0.15..1.0 naturally.
        *v = if norm < 0.015 {
            0.03
        } else {
            (0.04 + norm.powf(0.68) * 0.96).clamp(0.03, 1.0)
        };
    }
    Ok(out)
}

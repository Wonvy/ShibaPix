//! Music and the sound of the clips in one track. While a clip is heard, the music steps back.

use std::path::Path;

use super::{FPS, Film, Place, RATE, Source, Tools, name};
use crate::{MediaError, Result};

const MUSIC: f32 = 0.75;
const MUSIC_BEHIND: f32 = 0.2;
/// Quieter than this is silence.
const HEARD: f32 = 0.004;
/// Maximum duration decoded for an audio preview track (15 minutes).
const MAX_PREVIEW_MS: i64 = 15 * 60 * 1000;

/// Decodes any audio file readable by Windows Media Foundation or FFmpeg into a 16-bit 48kHz stereo WAV file.
pub fn decode_to_wav(src: &Path, dst: &Path, tools: &Tools) -> Result<()> {
    let samples = read(src, 0, MAX_PREVIEW_MS, tools)?;
    if samples.is_empty() {
        return Err(MediaError::Unsupported("there is no sound in it".into()));
    }
    if let Some(parent) = dst.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let pcm: Vec<i16> = samples.iter().flatten().map(|v| (limit(*v) * 32_767.0) as i16).collect();
    let wav = encode_wav_pcm16(&pcm, RATE, 2);
    let part = dst.with_extension(format!("{}.part", uuid::Uuid::new_v4().simple()));
    std::fs::write(&part, wav)?;
    if let Err(e) = std::fs::rename(&part, dst) {
        let _ = std::fs::remove_file(&part);
        if !dst.is_file() {
            return Err(e.into());
        }
    }
    Ok(())
}

fn encode_wav_pcm16(pcm: &[i16], rate: u32, channels: u16) -> Vec<u8> {
    let data_bytes = (pcm.len() * 2) as u32;
    let byte_rate = rate * u32::from(channels) * 2;
    let block_align = channels * 2;
    let mut out = Vec::with_capacity(44 + data_bytes as usize);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&(36 + data_bytes).to_le_bytes());
    out.extend_from_slice(b"WAVE");
    out.extend_from_slice(b"fmt ");
    out.extend_from_slice(&16u32.to_le_bytes());
    out.extend_from_slice(&1u16.to_le_bytes());
    out.extend_from_slice(&channels.to_le_bytes());
    out.extend_from_slice(&rate.to_le_bytes());
    out.extend_from_slice(&byte_rate.to_le_bytes());
    out.extend_from_slice(&block_align.to_le_bytes());
    out.extend_from_slice(&16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend_from_slice(&data_bytes.to_le_bytes());
    for s in pcm {
        out.extend_from_slice(&s.to_le_bytes());
    }
    out
}

/// Left and right at `RATE`.
fn read(path: &Path, from_ms: i64, length_ms: i64, tools: &Tools) -> Result<Vec<[f32; 2]>> {
    std::fs::File::open(path)?;
    #[cfg(windows)]
    match crate::windows_media::sound(path, from_ms, length_ms) {
        Ok(sound) => return Ok(resample(&sound.samples, sound.rate)),
        Err(e) if crate::resolve_binary(tools.ffmpeg.as_deref(), "ffmpeg").is_none() => {
            return Err(MediaError::Unsupported(e.to_string()));
        }
        Err(_) => {}
    }
    super::ffmpeg::sound(path, from_ms, length_ms, tools)
}

#[cfg_attr(not(windows), allow(dead_code))]
fn resample(from: &[[f32; 2]], rate: u32) -> Vec<[f32; 2]> {
    if rate == RATE || from.is_empty() {
        return from.to_vec();
    }
    let at = |i: i64| from[i.clamp(0, from.len() as i64 - 1) as usize];
    let count = from.len() as u64 * u64::from(RATE) / u64::from(rate);
    let curve = |a: f32, b: f32, c: f32, d: f32, t: f32| {
        b + 0.5 * t * (c - a + t * (2.0 * a - 5.0 * b + 4.0 * c - d + t * (3.0 * (b - c) + d - a)))
    };
    (0..count)
        .map(|n| {
            let place = n as f64 * f64::from(rate) / f64::from(RATE);
            let (i, t) = (place as i64, place.fract() as f32);
            let (a, b, c, d) = (at(i - 1), at(i), at(i + 1), at(i + 2));
            [0, 1].map(|s| curve(a[s], b[s], c[s], d[s], t))
        })
        .collect()
}

fn samples(frames: u32) -> usize {
    frames as usize * (RATE / FPS) as usize
}

/// Left and right in turns, exactly as long as the film.
pub fn mix(film: &Film, places: &[Place], frames: u32, tools: &Tools, problems: &mut Vec<String>) -> Vec<i16> {
    let mut out = vec![[0.0f32; 2]; samples(frames)];
    let mut heard = vec![false; frames as usize + 1];
    for (scene, place) in film.scenes.iter().zip(places) {
        let Source::Clip { path, from_ms } = &scene.source else { continue };
        if !scene.sound {
            continue;
        }
        let length = i64::from(place.length) * 1000 / i64::from(FPS);
        // Many clips have no sound at all; that is no problem.
        let Ok(clip) = read(path, *from_ms, length, tools) else { continue };
        let loud = clip.iter().map(|s| s[0] * s[0]).sum::<f32>() / clip.len().max(1) as f32;
        if loud.sqrt() < HEARD {
            continue;
        }
        let count = samples(place.length).min(clip.len());
        // At least a moment, or the cut would click.
        let soft = |frames: u32| samples(frames).max(RATE as usize / 100) as f32;
        let (rise, fall) = (soft(place.fade_in), soft(place.fade_out));
        for (i, s) in clip[..count].iter().enumerate() {
            let gain = (i as f32 / rise).min((count - i) as f32 / fall).min(1.0);
            let mixed = &mut out[samples(place.start) + i];
            *mixed = [mixed[0] + s[0] * gain, mixed[1] + s[1] * gain];
        }
        heard[place.start as usize..(place.start + place.length) as usize].fill(true);
    }
    if let Some(path) = &film.music {
        match read(path, 0, i64::from(frames) * 1000 / i64::from(FPS) + 1000, tools) {
            Ok(music) if !music.is_empty() => add_music(&mut out, &music, &heard),
            Ok(_) => problems.push(format!("{}: there is no sound in it", name(path))),
            Err(e) => problems.push(format!("{}: {e}", name(path))),
        }
    }
    out.iter().flatten().map(|v| (limit(*v) * 32_767.0) as i16).collect()
}

fn add_music(out: &mut [[f32; 2]], music: &[[f32; 2]], heard: &[bool]) {
    let whole = out.len();
    let mut gain = if heard[0] { MUSIC_BEHIND } else { MUSIC };
    // From loud to quiet in about half a second.
    let step = (MUSIC - MUSIC_BEHIND) / (RATE as f32 * 0.5);
    let (rise, fall) = (RATE as f32 * 0.5, RATE as f32 * 2.0);
    for (i, mixed) in out.iter_mut().enumerate() {
        let wanted = if heard[i / samples(1)] { MUSIC_BEHIND } else { MUSIC };
        gain += (wanted - gain).clamp(-step, step);
        let ends = (i as f32 / rise).min((whole - i) as f32 / fall).min(1.0);
        let s = music[i % music.len()];
        *mixed = [mixed[0] + s[0] * gain * ends, mixed[1] + s[1] * gain * ends];
    }
}

/// Loud passages are rounded off instead of cut.
fn limit(v: f32) -> f32 {
    const FROM: f32 = 0.8;
    let over = v.abs() - FROM;
    if over <= 0.0 { v } else { (FROM + (1.0 - FROM) * (over / (over + 1.0 - FROM))) * v.signum() }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resampling_keeps_length_and_tone() {
        let tone: Vec<[f32; 2]> = (0..44_100).map(|i| [(i as f32 * 0.05).sin(); 2]).collect();
        let out = resample(&tone, 44_100);
        assert_eq!(out.len(), 48_000);
        let expected = (24_000.0f32 * 44_100.0 / 48_000.0 * 0.05).sin();
        assert!((out[24_000][0] - expected).abs() < 0.01);
    }

    #[test]
    fn music_steps_back_repeats_and_ends_softly() {
        let mut out = vec![[0.0; 2]; samples(FPS * 10)];
        let mut heard = vec![false; FPS as usize * 10 + 1];
        heard[90..180].fill(true);
        add_music(&mut out, &vec![[1.0; 2]; 5_000], &heard);
        let at = |s: f32| out[(s * RATE as f32) as usize][0];
        assert!((at(2.0) - MUSIC).abs() < 0.01 && (at(5.0) - MUSIC_BEHIND).abs() < 0.01, "{} {}", at(2.0), at(5.0));
        assert!(at(0.01) < 0.05 && at(9.99) < 0.05 && (at(7.5) - MUSIC).abs() < 0.01);
        assert!(limit(5.0) <= 1.0 && limit(-5.0) >= -1.0 && limit(0.5) == 0.5);
    }

    #[test]
    fn wav_header_matches_pcm_payload() {
        let pcm = [0i16, 1000, -1000, 32767];
        let wav = encode_wav_pcm16(&pcm, 48_000, 2);
        assert_eq!(&wav[0..4], b"RIFF");
        assert_eq!(&wav[8..12], b"WAVE");
        assert_eq!(&wav[36..40], b"data");
        assert_eq!(wav.len(), 44 + pcm.len() * 2);
    }
}

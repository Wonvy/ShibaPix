//! Makes one video out of photos and clips: slow zooms, soft cuts, a title, captions, music and the
//! sound of the clips. Windows writes it by itself; elsewhere FFmpeg is needed.

mod ffmpeg;
pub(crate) mod paint;
mod sound;
mod text;

use std::path::{Path, PathBuf};

use image::{DynamicImage, RgbImage};

use crate::thumbs::decode_image_any;
use crate::{MediaError, Result};

pub const FPS: u32 = 30;
const RATE: u32 = 48_000;
/// How long two scenes overlap.
const FADE: u32 = FPS / 2;
const MIN_FRAMES: u32 = FPS / 2;
const TITLE_MS: u32 = 3_500;
/// The credit for the music is seen for so long, at the end.
const CREDIT_MS: u32 = 4_000;

#[derive(Debug, Clone)]
pub enum Source {
    /// `focus`: what must stay visible, as parts of width and height.
    Photo { path: PathBuf, format: String, focus: Option<(f32, f32)> },
    Clip { path: PathBuf, from_ms: i64 },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum Transition {
    #[default]
    Fade,
    Cut,
    FadeBlack,
    SlideLeft,
    SlideRight,
    SlideUp,
    WipeLeft,
    Zoom,
}

impl Transition {
    /// Whether two adjacent scenes overlap in time during this transition.
    pub fn overlaps(self) -> bool {
        !matches!(self, Self::Cut)
    }
}

#[derive(Debug, Clone)]
pub struct Scene {
    pub source: Source,
    pub length_ms: i64,
    pub caption: String,
    /// Whether the sound of a clip is heard.
    pub sound: bool,
    /// Transition entering this scene from the previous one (ignored for the first scene).
    pub transition: Transition,
}

#[derive(Debug, Clone)]
pub struct Film {
    pub width: u32,
    pub height: u32,
    pub scenes: Vec<Scene>,
    pub title: String,
    pub subtitle: String,
    pub music: Option<PathBuf>,
    /// Small, at the top of the last seconds. Line breaks count.
    pub credit: String,
}

/// Decodes any supported audio file into a standard 48kHz stereo WAV for browser preview fallback.
pub fn decode_audio_to_wav(src: &Path, dst: &Path, tools: &Tools) -> Result<()> {
    sound::decode_to_wav(src, dst, tools)
}

/// What decoding may need.
#[derive(Debug, Clone)]
pub struct Tools {
    pub cache_dir: PathBuf,
    pub ffmpeg: Option<String>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Rendered {
    pub duration_ms: i64,
    /// What could not be used.
    pub problems: Vec<String>,
}

/// Where a scene is in the film, in frames. The next one starts `fade` before the end.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Place {
    start: u32,
    length: u32,
    fade_in: u32,
    fade_out: u32,
    transition_in: Transition,
}

fn places_for(scenes: &[(i64, Transition)]) -> Vec<Place> {
    let frames: Vec<u32> = scenes
        .iter()
        .map(|(ms, _)| ((ms * i64::from(FPS) + 500) / 1000).clamp(i64::from(MIN_FRAMES), 1 << 20) as u32)
        .collect();
    let overlap = |i: usize| match (frames.get(i), frames.get(i + 1), scenes.get(i + 1)) {
        (Some(a), Some(b), Some((_, tr))) if tr.overlaps() => FADE.min(a / 3).min(b / 3),
        _ => 0,
    };
    let (mut start, mut fade_in) = (0, 0);
    let mut out = Vec::with_capacity(frames.len());
    for (i, length) in frames.iter().copied().enumerate() {
        let fade_out = overlap(i);
        let transition_in = if i == 0 || fade_in == 0 { Transition::Cut } else { scenes[i].1 };
        out.push(Place { start, length, fade_in, fade_out, transition_in });
        start += length - fade_out;
        fade_in = fade_out;
    }
    out
}

#[cfg(test)]
fn places(lengths_ms: &[i64], fade: bool) -> Vec<Place> {
    let tr = if fade { Transition::Fade } else { Transition::Cut };
    let spec: Vec<_> = lengths_ms.iter().map(|&ms| (ms, tr)).collect();
    places_for(&spec)
}

/// How long a film of these scenes (with per-scene incoming transitions) is.
pub fn duration_ms_for(scenes: &[(i64, Transition)]) -> i64 {
    places_for(scenes).last().map_or(0, |p| i64::from(p.start + p.length) * 1000 / i64::from(FPS))
}

/// How long a film of these scenes is.
pub fn duration_ms(lengths_ms: &[i64], fade: bool) -> i64 {
    let tr = if fade { Transition::Fade } else { Transition::Cut };
    let spec: Vec<_> = lengths_ms.iter().map(|&ms| (ms, tr)).collect();
    duration_ms_for(&spec)
}

fn name(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

enum Clip {
    #[cfg(windows)]
    System(crate::windows_media::Clip),
    Ffmpeg(ffmpeg::Clip),
}

impl Clip {
    /// Fails if there is no picture from `from_ms` on.
    fn open(path: &Path, from_ms: i64, fill: (u32, u32), tools: &Tools) -> Result<Self> {
        std::fs::File::open(path)?;
        #[cfg(windows)]
        match crate::windows_media::Clip::open(path, from_ms, fill) {
            Ok(clip) => return Ok(Self::System(clip)),
            Err(e) => tracing::info!("Windows cannot read {}: {e}", path.display()),
        }
        Ok(Self::Ffmpeg(ffmpeg::Clip::open(path, from_ms, fill, tools)?))
    }

    /// The picture that is shown at this time. `None` if it is still the one before.
    fn at(&mut self, ms: i64, first: bool) -> Option<DynamicImage> {
        match self {
            #[cfg(windows)]
            Self::System(clip) => clip.at(ms, first).ok().flatten(),
            Self::Ffmpeg(clip) => clip.at(ms, first),
        }
    }
}

/// Draws one scene.
enum Painter {
    Still { canvas: RgbImage, focus: (f32, f32), closer: bool },
    Moving { clip: Clip, from_ms: i64, shown: Option<RgbImage> },
    /// It could not be read.
    Dark,
}

impl Painter {
    /// `skip` frames of it are not needed.
    fn open(scene: &Scene, index: usize, skip: u32, size: (u32, u32), tools: &Tools) -> Result<Self> {
        match &scene.source {
            Source::Photo { path, format, focus } => {
                let img = decode_image_any(path, format, &tools.cache_dir, tools.ffmpeg.as_deref())?;
                let focus = focus.unwrap_or((0.5, 0.5));
                let (canvas, focus) = paint::fit(&img.into_rgb8(), focus, paint::larger(size));
                Ok(Self::Still { canvas, focus, closer: index.is_multiple_of(2) })
            }
            Source::Clip { path, from_ms } => {
                let from = from_ms + i64::from(skip) * 1000 / i64::from(FPS);
                Ok(Self::Moving { clip: Clip::open(path, from, size, tools)?, from_ms: *from_ms, shown: None })
            }
        }
    }

    fn draw(&mut self, frame: u32, length: u32, size: (u32, u32), out: &mut RgbImage) {
        match self {
            Self::Still { canvas, focus, closer } => {
                let part = f64::from(frame) / f64::from(length.max(1));
                paint::zoom(canvas, *focus, if *closer { part } else { 1.0 - part }, out);
            }
            Self::Moving { clip, from_ms, shown } => {
                let now = *from_ms + i64::from(frame) * 1000 / i64::from(FPS);
                if let Some(img) = clip.at(now, shown.is_none()) {
                    *shown = Some(paint::fit(&img.into_rgb8(), (0.5, 0.5), size).0);
                }
                if let Some(img) = shown {
                    out.copy_from_slice(img);
                }
            }
            Self::Dark => out.fill(16),
        }
    }
}

/// The film as pictures, from the first to the last.
struct Reel<'a> {
    film: &'a Film,
    tools: &'a Tools,
    places: Vec<Place>,
    titles: Option<text::Label>,
    credit: Option<text::Label>,
    /// The scenes that are visible now.
    open: Vec<(usize, Painter, Option<text::Label>)>,
    problems: Vec<String>,
    under: RgbImage,
    over: RgbImage,
}

impl<'a> Reel<'a> {
    fn new(film: &'a Film, tools: &'a Tools) -> Self {
        let spec: Vec<(i64, Transition)> = film.scenes.iter().map(|s| (s.length_ms, s.transition)).collect();
        let places = places_for(&spec);
        let mut problems = Vec::new();
        let titles = text::title(&film.title, &film.subtitle, (film.width, film.height));
        if titles.is_none() && !film.title.trim().is_empty() {
            problems.push("no font on this computer has the letters of the title".into());
        }
        let empty = RgbImage::new(film.width, film.height);
        let credit = text::credit(&film.credit, (film.width, film.height));
        Self { film, tools, places, titles, credit, open: Vec::new(), problems, under: empty.clone(), over: empty }
    }

    fn frames(&self) -> u32 {
        self.places.last().map_or(0, |p| p.start + p.length)
    }

    fn size(&self) -> (u32, u32) {
        (self.film.width, self.film.height)
    }

    /// Frames have to be asked for in order, but may start anywhere.
    fn draw(&mut self, frame: u32) -> &RgbImage {
        let visible = |p: &Place| frame >= p.start && frame < p.start + p.length;
        self.open.retain(|(i, ..)| visible(&self.places[*i]));
        for i in 0..self.places.len() {
            if !visible(&self.places[i]) || self.open.iter().any(|(open, ..)| *open == i) {
                continue;
            }
            let (scene, size) = (&self.film.scenes[i], self.size());
            let painter = Painter::open(scene, i, frame - self.places[i].start, size, self.tools).unwrap_or_else(|e| {
                let (Source::Photo { path, .. } | Source::Clip { path, .. }) = &scene.source;
                self.problems.push(format!("{}: {e}", name(path)));
                Painter::Dark
            });
            self.open.push((i, painter, text::caption(&scene.caption, size)));
        }
        self.open.sort_by_key(|(i, ..)| *i);
        let size = self.size();
        for (nth, (i, painter, caption)) in self.open.iter_mut().enumerate() {
            let place = self.places[*i];
            let (at, layer) = (frame - place.start, if nth == 0 { &mut self.under } else { &mut self.over });
            painter.draw(at, place.length, size, layer);
            if let Some(caption) = caption {
                caption.draw(layer, envelope(at, place.length, FPS / 3));
            }
            if nth > 0 {
                paint::transition(
                    &mut self.under,
                    &self.over,
                    place.transition_in,
                    (at + 1) as f32 / (place.fade_in + 1) as f32,
                );
            }
        }
        if let Some(titles) = &self.titles {
            let length = (TITLE_MS * FPS / 1000).min(self.frames());
            if frame < length {
                titles.draw(&mut self.under, envelope(frame, length, FPS / 2));
            }
        }
        if let Some(credit) = &self.credit {
            let length = (CREDIT_MS * FPS / 1000).min(self.frames());
            let start = self.frames() - length;
            if frame >= start {
                credit.draw(&mut self.under, envelope(frame - start, length, FPS / 2));
            }
        }
        &self.under
    }
}

/// Fades in, stays, fades out.
fn envelope(at: u32, length: u32, soft: u32) -> f32 {
    let edge = at.min(length.saturating_sub(at + 1)) as f32;
    ((edge + 1.0) / (soft + 1) as f32).min(1.0)
}

/// One picture of the film, for a look before it is made.
pub fn still(film: &Film, at_ms: i64, tools: &Tools) -> Result<RgbImage> {
    check(film)?;
    let mut reel = Reel::new(film, tools);
    let last = reel.frames().saturating_sub(1);
    let frame = (at_ms.max(0) * i64::from(FPS) / 1000).min(i64::from(last)) as u32;
    let img = reel.draw(frame).clone();
    match reel.open.iter().all(|(_, painter, _)| matches!(painter, Painter::Dark)) {
        true => Err(MediaError::Unsupported(reel.problems.pop().unwrap_or_default())),
        false => Ok(img),
    }
}

fn check(film: &Film) -> Result<()> {
    let wrong = |v: u32| !(64..=4096).contains(&v) || v % 2 == 1;
    if film.scenes.is_empty() || wrong(film.width) || wrong(film.height) {
        return Err(MediaError::Unsupported("a film needs scenes and an even size".into()));
    }
    Ok(())
}

enum Writer {
    #[cfg(windows)]
    System(crate::windows_media::Writer),
    Ffmpeg(ffmpeg::Writer),
}

impl Writer {
    fn create(film: &Film, out: &Path, sound: &[i16], tools: &Tools) -> Result<Self> {
        let size = (film.width, film.height);
        #[cfg(windows)]
        {
            // About 12 Mbit/s for 1920 x 1080.
            let bits = film.width * film.height * 6;
            match crate::windows_media::Writer::create(out, size, FPS, RATE, bits) {
                Ok(writer) => return Ok(Self::System(writer)),
                Err(e) => tracing::warn!("Windows cannot write the video: {e}"),
            }
        }
        Ok(Self::Ffmpeg(ffmpeg::Writer::create(out, size, sound, tools)?))
    }

    fn picture(&mut self, nv12: &[u8]) -> Result<()> {
        match self {
            #[cfg(windows)]
            Self::System(w) => w.picture(nv12).map_err(|e| MediaError::Process(e.to_string())),
            Self::Ffmpeg(w) => w.picture(nv12),
        }
    }

    /// The sound that belongs to the last picture.
    fn sound(&mut self, #[allow(unused)] pcm: &[i16]) -> Result<()> {
        match self {
            #[cfg(windows)]
            Self::System(w) => w.sound(pcm).map_err(|e| MediaError::Process(e.to_string())),
            Self::Ffmpeg(_) => Ok(()), // has it as a whole
        }
    }

    fn finish(self) -> Result<()> {
        match self {
            #[cfg(windows)]
            Self::System(w) => w.finish().map_err(|e| MediaError::Process(e.to_string())),
            Self::Ffmpeg(w) => w.finish(),
        }
    }

    fn create_video_only(out: &Path, (w, h): (u32, u32), fps: u32, tools: &Tools) -> Result<Self> {
        #[cfg(windows)]
        {
            let scale = if fps >= 50 { 8u64 } else { 6u64 };
            let bits = (u64::from(w) * u64::from(h) * scale).clamp(2_000_000, 28_000_000) as u32;
            match crate::windows_media::Writer::create_video_only(out, (w, h), fps, bits) {
                Ok(writer) => return Ok(Self::System(writer)),
                Err(e) => tracing::warn!("Windows cannot write video-only MP4: {e}"),
            }
        }
        Ok(Self::Ffmpeg(ffmpeg::Writer::create_video_only(out, (w, h), fps, tools)?))
    }
}

/// Streaming video-only H.264 MP4 encoder accepting packed RGBA8888 frames (e.g. from Canvas).
/// Writes to a temporary sibling file and atomically renames into `out` on `finish()`.
pub struct VideoStreamWriter {
    writer: Option<Writer>,
    out: PathBuf,
    temp: PathBuf,
    width: u32,
    height: u32,
    nv12: Vec<u8>,
}

impl VideoStreamWriter {
    pub fn create(out: &Path, width: u32, height: u32, fps: u32, tools: &Tools) -> Result<Self> {
        let bad_dim = |v: u32| !(64..=4096).contains(&v) || v % 2 == 1;
        if bad_dim(width) || bad_dim(height) || !(10..=60).contains(&fps) {
            return Err(MediaError::Unsupported(
                "video export needs even dimensions (64–4096) and 10–60 fps".into(),
            ));
        }
        if let Some(parent) = out.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let temp = out.with_extension(format!("{}.part.mp4", uuid::Uuid::new_v4().simple()));
        let writer = Writer::create_video_only(&temp, (width, height), fps, tools)?;
        Ok(Self {
            writer: Some(writer),
            out: out.to_path_buf(),
            temp,
            width,
            height,
            nv12: Vec::new(),
        })
    }

    pub fn write_rgba(&mut self, rgba: &[u8]) -> Result<()> {
        let expected = self.width as usize * self.height as usize * 4;
        if rgba.len() != expected {
            return Err(MediaError::Unsupported(format!(
                "frame size mismatch: got {} bytes, expected {expected}",
                rgba.len()
            )));
        }
        paint::rgba_to_nv12(rgba, self.width, self.height, &mut self.nv12);
        let Some(writer) = self.writer.as_mut() else {
            return Err(MediaError::Process("video writer already finalized".into()));
        };
        writer.picture(&self.nv12)
    }

    pub fn finish(mut self) -> Result<()> {
        if let Some(writer) = self.writer.take() {
            writer.finish()?;
        }
        if self.out.exists() {
            let _ = std::fs::remove_file(&self.out);
        }
        std::fs::rename(&self.temp, &self.out)?;
        Ok(())
    }
}

impl Drop for VideoStreamWriter {
    fn drop(&mut self) {
        drop(self.writer.take());
        if self.temp.exists() {
            let _ = std::fs::remove_file(&self.temp);
        }
    }
}

/// Writes the film to `out`, an MP4. `None` if `keep_going`, which hears how far it is, says no.
pub fn render(film: &Film, out: &Path, tools: &Tools, keep_going: &dyn Fn(f32) -> bool) -> Result<Option<Rendered>> {
    check(film)?;
    let (mut film, mut problems) = (film.clone(), Vec::new());
    // Found out now, so that they leave no hole.
    film.scenes.retain(|scene| {
        let readable = match &scene.source {
            Source::Photo { path, .. } => std::fs::File::open(path).map(|_| ()).map_err(MediaError::from),
            Source::Clip { path, from_ms } => Clip::open(path, *from_ms, (64, 64), tools).map(|_| ()),
        };
        let (Source::Photo { path, .. } | Source::Clip { path, .. }) = &scene.source;
        if let Err(e) = &readable {
            problems.push(format!("{}: {e}", name(path)));
        }
        readable.is_ok() && keep_going(0.0)
    });
    if !keep_going(0.0) {
        return Ok(None);
    }
    if film.scenes.is_empty() {
        return Err(MediaError::Unsupported(problems.into_iter().next().unwrap_or_default()));
    }
    let mut reel = Reel::new(&film, tools);
    let frames = reel.frames();
    let pcm = sound::mix(&film, &reel.places, frames, tools, &mut problems);
    let mut writer = Writer::create(&film, out, &pcm, tools)?;
    let mut nv12 = Vec::new();
    let sample = |frame: u32| (u64::from(frame) * u64::from(RATE) / u64::from(FPS)) as usize * 2;
    for frame in 0..frames {
        if !keep_going(frame as f32 / frames as f32) {
            return Ok(None);
        }
        paint::to_nv12(reel.draw(frame), &mut nv12);
        writer.picture(&nv12)?;
        writer.sound(&pcm[sample(frame).min(pcm.len())..sample(frame + 1).min(pcm.len())])?;
    }
    writer.finish()?;
    problems.append(&mut reel.problems);
    Ok(Some(Rendered { duration_ms: i64::from(frames) * 1000 / i64::from(FPS), problems }))
}

#[cfg(test)]
mod tests;

//! The same with FFmpeg, for other systems and for files that Windows cannot read.

use std::io::{BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, ChildStdout, Stdio};

use super::{FPS, RATE, Tools};
use image::DynamicImage;

use crate::video::Frame;
use crate::{MediaError, Result, resolve_binary, tool_command};

fn binary(tools: &Tools) -> Result<PathBuf> {
    resolve_binary(tools.ffmpeg.as_deref(), "ffmpeg")
        .ok_or_else(|| MediaError::FfmpegMissing("FFmpeg is needed for this. Set it up under Settings > Media".into()))
}

fn seconds(ms: i64) -> String {
    format!("{:.3}", ms as f64 / 1000.0)
}

/// Pictures come as BMP files, one after the other: they say how long they are.
pub struct Clip {
    child: Child,
    out: BufReader<ChildStdout>,
    from_ms: i64,
    count: i64,
    next: Option<Frame>,
}

impl Clip {
    pub fn open(path: &Path, from_ms: i64, (w, h): (u32, u32), tools: &Tools) -> Result<Self> {
        let mut child = tool_command(binary(tools)?)
            .args(["-v", "error", "-ss", &seconds(from_ms), "-i"])
            .arg(path)
            .args(["-an", "-vf"])
            .arg(format!("fps={FPS},scale='min({w},iw)':'min({h},ih)':force_original_aspect_ratio=increase"))
            .args(["-f", "image2pipe", "-c:v", "bmp", "-pix_fmt", "bgr24", "-"])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()?;
        let out = child.stdout.take().map(|o| BufReader::with_capacity(1 << 20, o));
        let out = out.ok_or_else(|| MediaError::Process("no output from FFmpeg".into()))?;
        let mut clip = Self { child, out, from_ms, count: 0, next: None };
        clip.next = clip.read()?;
        match clip.next {
            Some(_) => Ok(clip),
            None => Err(MediaError::Unsupported("there is no picture at this time".into())),
        }
    }

    pub fn at(&mut self, ms: i64, first: bool) -> Option<DynamicImage> {
        let mut latest = None;
        while self.next.as_ref().is_some_and(|(at, _)| *at <= ms + 8 || (first && latest.is_none())) {
            latest = self.next.take().map(|(_, img)| img);
            self.next = self.read().ok().flatten();
        }
        latest
    }

    fn read(&mut self) -> Result<Option<Frame>> {
        let mut head = [0u8; 6];
        if self.out.read_exact(&mut head).is_err() {
            return Ok(None);
        }
        let length = u32::from_le_bytes([head[2], head[3], head[4], head[5]]) as usize;
        if &head[..2] != b"BM" || !(54..=64 << 20).contains(&length) {
            return Err(MediaError::Process("unexpected output from FFmpeg".into()));
        }
        let mut file = head.to_vec();
        file.resize(length, 0);
        self.out.read_exact(&mut file[6..])?;
        let at = self.from_ms + self.count * 1000 / i64::from(FPS);
        self.count += 1;
        Ok(Some((at, image::load_from_memory_with_format(&file, image::ImageFormat::Bmp)?)))
    }
}

impl Drop for Clip {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub fn sound(path: &Path, from_ms: i64, length_ms: i64, tools: &Tools) -> Result<Vec<[f32; 2]>> {
    let out = tool_command(binary(tools)?)
        .args(["-v", "error", "-ss", &seconds(from_ms), "-t", &seconds(length_ms), "-i"])
        .arg(path)
        .args(["-vn", "-ac", "2", "-ar", &RATE.to_string(), "-f", "f32le", "-"])
        .stdin(Stdio::null())
        .output()?;
    if out.stdout.is_empty() {
        return Err(MediaError::Unsupported("there is no sound that can be read".into()));
    }
    let value = |b: &[u8]| f32::from_le_bytes(b.try_into().unwrap_or_default());
    Ok(out.stdout.chunks_exact(8).map(|s| [value(&s[..4]), value(&s[4..])]).collect())
}

pub struct Writer {
    child: Child,
    to: Option<ChildStdin>,
    errors: Option<std::thread::JoinHandle<String>>,
    // Deleted when the film is done.
    _sound: Option<Sound>,
}

struct Sound(PathBuf);

impl Drop for Sound {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

impl Writer {
    pub fn create(out: &Path, (w, h): (u32, u32), pcm: &[i16], tools: &Tools) -> Result<Self> {
        let ffmpeg = binary(tools)?;
        let sound = Sound(out.with_extension("sound"));
        std::fs::write(&sound.0, pcm.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>())?;
        let cs = if h >= 720 { "bt709" } else { "smpte170m" };
        let encoder = crate::detect_hw_encoder(&ffmpeg, false).unwrap_or("libx264");
        let mut cmd = tool_command(ffmpeg);
        cmd.args(["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "nv12", "-color_range", "tv", "-colorspace", cs])
            .args(["-s", &format!("{w}x{h}"), "-r", &FPS.to_string(), "-i", "pipe:0"])
            .args(["-f", "s16le", "-ar", &RATE.to_string(), "-ac", "2", "-i"])
            .arg(&sound.0)
            .args(crate::video_encoder_args(encoder, false, 19, true))
            .args(["-pix_fmt", "yuv420p"])
            .args(["-colorspace", cs, "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"])
            .args(["-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", "-f", "mp4"])
            .arg(out)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn()?;
        let (to, err) = (child.stdin.take(), child.stderr.take());
        let errors = std::thread::spawn(move || {
            let mut text = String::new();
            let _ = err.map(|mut e| e.read_to_string(&mut text));
            text
        });
        Ok(Self { child, to, errors: Some(errors), _sound: Some(sound) })
    }

    pub fn create_video_only(out: &Path, (w, h): (u32, u32), fps: u32, tools: &Tools) -> Result<Self> {
        let ffmpeg = binary(tools)?;
        let cs = if h >= 720 { "bt709" } else { "smpte170m" };
        let encoder = crate::detect_hw_encoder(&ffmpeg, false).unwrap_or("libx264");
        let mut cmd = tool_command(ffmpeg);
        cmd.args(["-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "nv12", "-color_range", "tv", "-colorspace", cs])
            .args(["-s", &format!("{w}x{h}"), "-r", &fps.to_string(), "-i", "pipe:0"])
            .arg("-an")
            .args(crate::video_encoder_args(encoder, false, 19, true))
            .args(["-pix_fmt", "yuv420p"])
            .args(["-colorspace", cs, "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv"])
            .args(["-movflags", "+faststart", "-f", "mp4"])
            .arg(out)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped());
        let mut child = cmd.spawn()?;
        let (to, err) = (child.stdin.take(), child.stderr.take());
        let errors = std::thread::spawn(move || {
            let mut text = String::new();
            let _ = err.map(|mut e| e.read_to_string(&mut text));
            text
        });
        Ok(Self { child, to, errors: Some(errors), _sound: None })
    }

    fn reason(&mut self) -> MediaError {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let text = self.errors.take().and_then(|e| e.join().ok()).unwrap_or_default();
        MediaError::Process(format!("FFmpeg: {}", text.lines().last().unwrap_or("stopped")))
    }

    pub fn picture(&mut self, nv12: &[u8]) -> Result<()> {
        let written = self.to.as_mut().map(|to| to.write_all(nv12));
        match written {
            Some(Ok(())) => Ok(()),
            _ => Err(self.reason()),
        }
    }

    pub fn finish(mut self) -> Result<()> {
        drop(self.to.take());
        if self.child.wait()?.success() { Ok(()) } else { Err(self.reason()) }
    }
}

impl Drop for Writer {
    fn drop(&mut self) {
        drop(self.to.take());
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

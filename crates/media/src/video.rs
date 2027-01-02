//! Still pictures out of a video: with FFmpeg if there is one, otherwise with what Windows has built in.

use std::path::Path;

use image::DynamicImage;

use crate::scanner::probe_video;
#[cfg(windows)]
use crate::windows_media;
use crate::{MediaError, Result, resolve_binary};

/// A picture and where in the video it is, in milliseconds.
pub type Frame = (i64, DynamicImage);

/// Pictures spread over the whole video, upright, none larger than `max_dim`.
pub fn sample_frames(path: &Path, custom_ffmpeg: Option<&str>, max_dim: u32) -> Result<Vec<Frame>> {
    // Up to a second early will do: whole pictures are far apart, and those between take long to work out.
    frames(path, custom_ffmpeg, max_dim, 1_000, &spread)
}

/// The picture at exactly this time. Avoids spawning `ffprobe` since the timestamp is known.
pub fn frame_at(path: &Path, custom_ffmpeg: Option<&str>, max_dim: u32, at_ms: i64) -> Result<DynamicImage> {
    std::fs::File::open(path)?;
    if let Some(bin) = resolve_binary(custom_ffmpeg, "ffmpeg") {
        if let Some(img) = ffmpeg_frame(&bin, path, at_ms, max_dim) {
            return Ok(img);
        }
        if at_ms > 0 {
            if let Some(img) = ffmpeg_frame(&bin, path, 0, max_dim) {
                return Ok(img);
            }
        }
    }
    #[cfg(windows)]
    {
        if let Ok(list) = windows_media::frames(path, max_dim, 0, &|_| vec![at_ms]) {
            if let Some((_, img)) = list.into_iter().next() {
                return Ok(img);
            }
        }
        if at_ms > 0 {
            if let Ok(list) = windows_media::frames(path, max_dim, 0, &|_| vec![0]) {
                if let Some((_, img)) = list.into_iter().next() {
                    return Ok(img);
                }
            }
        }
    }
    if resolve_binary(custom_ffmpeg, "ffmpeg").is_none() {
        Err(MediaError::FfmpegMissing(
            "FFmpeg is needed to decode H.265/HEVC or non-native videos".into(),
        ))
    } else {
        Err(unreadable())
    }
}

/// One picture every five seconds, but at least three and at most 16.
fn spread(duration_ms: i64) -> Vec<i64> {
    if duration_ms <= 0 {
        return vec![0];
    }
    let duration = duration_ms;
    let count = (duration / 5_000).clamp(3, 16);
    (0..count).map(|i| duration * (2 * i + 1) / (2 * count)).collect()
}

/// Size as shown and length of a video.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoFacts {
    pub width: i32,
    pub height: i32,
    pub duration_ms: i64,
}

/// Length and bitrate of an audio file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct AudioFacts {
    pub duration_ms: i64,
    pub bitrate: Option<i64>,
}

/// For computers without FFmpeg. `None` if the system cannot read the video either.
pub fn system_facts(path: &Path) -> Option<VideoFacts> {
    #[cfg(windows)]
    return windows_media::facts(path).ok().filter(|f| f.duration_ms > 0);
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// For computers without FFmpeg. `None` if the system cannot read the audio file either.
pub fn system_audio_facts(path: &Path) -> Option<AudioFacts> {
    #[cfg(windows)]
    return windows_media::audio_facts(path).ok().filter(|f| f.duration_ms > 0);
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

/// Transcode a video (including 8-bit/10-bit HDR H.265/HEVC, Dolby Vision, MKV, AVI, MTS)
/// into a universally WebView-playable 8-bit H.264 + AAC `.mp4` with `+faststart` atomically.
pub fn make_playable_video(src: &Path, out: &Path, custom_ffmpeg: Option<&str>) -> Result<()> {
    let ffmpeg = resolve_binary(custom_ffmpeg, "ffmpeg")
        .ok_or_else(|| MediaError::FfmpegMissing("FFmpeg not found".into()))?;
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let part = out.with_extension(format!("{}.part.mp4", uuid::Uuid::new_v4().simple()));
    let run_encode = |encoder: &str| -> std::io::Result<std::process::Output> {
        let mut cmd = crate::tool_command(&ffmpeg);
        cmd.args(["-y", "-v", "error", "-i"])
            .arg(src)
            .args([
                "-map",
                "0:v:0",
                "-map",
                "0:a:0?",
                "-dn",
                "-sn",
                "-vf",
                "scale='min(1920,iw)':'min(1920,ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
            ]);
        cmd.args(crate::video_encoder_args(encoder, false, 23, true));
        if encoder == "libx264" {
            cmd.args(["-profile:v", "high", "-level:v", "4.1"]);
        }
        cmd.args([
            "-pix_fmt",
            "yuv420p",
            "-colorspace",
            "bt709",
            "-color_primaries",
            "bt709",
            "-color_trc",
            "bt709",
            "-c:a",
            "aac",
            "-b:a",
            "160k",
            "-movflags",
            "+faststart",
        ])
        .arg(&part)
        .stdin(std::process::Stdio::null())
        .output()
    };
    let primary = crate::detect_hw_encoder(&ffmpeg, false).unwrap_or("libx264");
    let mut result = run_encode(primary)?;
    if !result.status.success() && primary != "libx264" {
        let _ = std::fs::remove_file(&part);
        result = run_encode("libx264")?;
    }
    if !result.status.success() {
        let _ = std::fs::remove_file(&part);
        let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
        return Err(MediaError::Process(if stderr.is_empty() {
            "FFmpeg failed to transcode video for playback".into()
        } else {
            stderr
        }));
    }
    let len = std::fs::metadata(&part).map(|m| m.len()).unwrap_or(0);
    if len == 0 {
        let _ = std::fs::remove_file(&part);
        return Err(MediaError::Process("Transcoded video is empty".into()));
    }
    if let Err(e) = std::fs::rename(&part, out) {
        let _ = std::fs::remove_file(&part);
        if !out.metadata().is_ok_and(|m| m.len() > 0) {
            return Err(MediaError::Io(e));
        }
    }
    Ok(())
}

/// Trim a video clip `[start_ms, end_ms]` into `out`. Tries instant lossless stream copy (`-c copy`)
/// first, falling back to GPU/CPU H.264 + AAC transcode if the container/codec rejects stream copy.
pub fn trim_video(
    src: &Path,
    out: &Path,
    start_ms: i64,
    end_ms: i64,
    custom_ffmpeg: Option<&str>,
) -> Result<()> {
    if end_ms <= start_ms + 100 {
        return Err(MediaError::Process("Trim range must be at least 0.1 seconds".into()));
    }
    let ffmpeg = resolve_binary(custom_ffmpeg, "ffmpeg").ok_or_else(|| {
        MediaError::FfmpegMissing(
            "FFmpeg is required for video trimming. Download built-in FFmpeg in Settings → Media.".into(),
        )
    })?;
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let start_s = format!("{:.3}", start_ms.max(0) as f64 / 1000.0);
    let dur_s = format!("{:.3}", (end_ms - start_ms.max(0)) as f64 / 1000.0);
    let ext = out.extension().and_then(|s| s.to_str()).unwrap_or("mp4");
    let part = out.with_extension(format!("{}.part.{ext}", uuid::Uuid::new_v4().simple()));

    // 1. Fast lossless stream copy
    let copy_res = crate::tool_command(&ffmpeg)
        .args(["-y", "-v", "error", "-ss", &start_s, "-i"])
        .arg(src)
        .args([
            "-t",
            &dur_s,
            "-map",
            "0:v:0",
            "-map",
            "0:a:0?",
            "-map_metadata",
            "0",
            "-c",
            "copy",
            "-avoid_negative_ts",
            "make_zero",
        ])
        .args(if ext.eq_ignore_ascii_case("mp4") || ext.eq_ignore_ascii_case("mov") {
            &["-movflags", "+faststart"][..]
        } else {
            &[][..]
        })
        .arg(&part)
        .stdin(std::process::Stdio::null())
        .output()?;

    let copy_ok = copy_res.status.success()
        && std::fs::metadata(&part).map(|m| m.len() > 1024).unwrap_or(false);

    if !copy_ok {
        let _ = std::fs::remove_file(&part);
        let encoder = crate::detect_hw_encoder(&ffmpeg, false).unwrap_or("libx264");
        let run_reencode = |enc: &str| -> std::io::Result<std::process::Output> {
            let mut cmd = crate::tool_command(&ffmpeg);
            cmd.args(["-y", "-v", "error", "-ss", &start_s, "-i"])
                .arg(src)
                .args(["-t", &dur_s, "-map", "0:v:0", "-map", "0:a:0?", "-map_metadata", "0"]);
            cmd.args(crate::video_encoder_args(enc, false, 20, true));
            cmd.args(["-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])
                .arg(&part)
                .stdin(std::process::Stdio::null())
                .output()
        };
        let mut res = run_reencode(encoder)?;
        if !res.status.success() && encoder != "libx264" {
            let _ = std::fs::remove_file(&part);
            res = run_reencode("libx264")?;
        }
        if !res.status.success() {
            let _ = std::fs::remove_file(&part);
            let err = String::from_utf8_lossy(&res.stderr).trim().to_string();
            return Err(MediaError::Process(if err.is_empty() {
                "FFmpeg failed to trim video".into()
            } else {
                err
            }));
        }
    }

    std::fs::rename(&part, out)?;
    Ok(())
}

/// Transcode an audio file into a browser-playable AAC `.m4a` file atomically.
pub fn make_playable_audio(src: &Path, out: &Path, custom_ffmpeg: Option<&str>) -> Result<()> {
    let ffmpeg = resolve_binary(custom_ffmpeg, "ffmpeg")
        .ok_or_else(|| MediaError::FfmpegMissing("FFmpeg not found".into()))?;
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let part = out.with_extension(format!("{}.part.m4a", uuid::Uuid::new_v4().simple()));
    let result = crate::tool_command(ffmpeg)
        .args(["-y", "-v", "error", "-i"])
        .arg(src)
        .args(["-vn", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"])
        .arg(&part)
        .stdin(std::process::Stdio::null())
        .output()?;
    if !result.status.success() {
        let _ = std::fs::remove_file(&part);
        return Err(MediaError::Process(String::from_utf8_lossy(&result.stderr).trim().to_string()));
    }
    if let Err(e) = std::fs::rename(&part, out) {
        let _ = std::fs::remove_file(&part);
        if !out.is_file() {
            return Err(MediaError::Io(e));
        }
    }
    Ok(())
}

fn unreadable() -> MediaError {
    MediaError::Unsupported("no picture could be read from this video".into())
}

fn frames(
    path: &Path,
    custom_ffmpeg: Option<&str>,
    max_dim: u32,
    early_ms: i64,
    times: &dyn Fn(i64) -> Vec<i64>,
) -> Result<Vec<Frame>> {
    // A drive that went away is not a broken video.
    std::fs::File::open(path)?;
    let with_ffmpeg = match resolve_binary(custom_ffmpeg, "ffmpeg") {
        Some(bin) => {
            let duration = probe_video(path, custom_ffmpeg).duration_ms.unwrap_or(0);
            let list: Vec<Frame> = times(duration)
                .into_iter()
                .filter_map(|at| Some((at, ffmpeg_frame(&bin, path, at, max_dim)?)))
                .collect();
            if list.is_empty() { Err(unreadable()) } else { Ok(list) }
        }
        None => Err(MediaError::FfmpegMissing("FFmpeg is needed to look into this video".into())),
    };
    #[cfg(windows)]
    let with_ffmpeg = with_ffmpeg.or_else(|e| match windows_media::frames(path, max_dim, early_ms, times) {
        Ok(list) if !list.is_empty() => Ok(list),
        Ok(_) => Err(e),
        Err(reason) => {
            tracing::info!("Windows cannot read {}: {reason}", path.display());
            Err(e)
        }
    });
    #[cfg(not(windows))]
    let _ = early_ms;
    with_ffmpeg
}

fn ffmpeg_frame(bin: &Path, path: &Path, at_ms: i64, max_dim: u32) -> Option<DynamicImage> {
    let vf = format!(
        "scale='min({max_dim},iw)':'min({max_dim},ih)':force_original_aspect_ratio=decrease,format=yuvj420p"
    );
    let mut cmd = crate::tool_command(bin);
    cmd.args(["-v", "error"]);
    if at_ms > 0 {
        cmd.args(["-ss", &format!("{:.3}", at_ms as f64 / 1000.0)]);
    }
    let out = cmd
        .arg("-i")
        .arg(path)
        .args(["-map", "0:v:0", "-frames:v", "1", "-vf"])
        .arg(&vf)
        .args(["-strict", "-1", "-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "-"])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    image::load_from_memory(&out.stdout).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spreads_over_the_video() {
        assert_eq!(spread(6_000), [1_000, 3_000, 5_000]);
        assert_eq!(spread(0), [0], "unknown length");
        assert_eq!(spread(50_000).len(), 10);
        let long = spread(3_600_000);
        assert_eq!(long.len(), 16);
        assert!(long[15] < 3_600_000);
    }

    #[test]
    fn a_missing_file_is_told_apart_from_a_broken_one() {
        assert!(matches!(sample_frames(Path::new("/gone/x.mp4"), None, 100), Err(MediaError::Io(_))));
        let file = tempfile::NamedTempFile::with_suffix(".mp4").unwrap();
        std::fs::write(file.path(), b"not a video").unwrap();
        assert!(!matches!(sample_frames(file.path(), None, 100), Ok(_) | Err(MediaError::Io(_))));
    }

    /// VIDEO=file OUT=folder cargo test -p shibapix-media video -- --ignored --nocapture
    #[test]
    #[ignore]
    fn try_on_a_video() {
        let start = std::time::Instant::now();
        let list = sample_frames(Path::new(&std::env::var("VIDEO").unwrap()), None, 720).unwrap();
        println!("{} pictures in {:?}", list.len(), start.elapsed());
        for (at, img) in list {
            println!("{at} ms: {} x {}", img.width(), img.height());
            img.save(Path::new(&std::env::var("OUT").unwrap()).join(format!("{at}.jpg"))).unwrap();
        }
    }
}

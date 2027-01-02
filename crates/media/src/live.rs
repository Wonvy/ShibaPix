//! Clips inside of pictures ("motion photos" of Android phones), and making clips playable.

use std::path::Path;

use crate::{MediaError, Result, resolve_binary, tool_command};

/// Whether the start of a JPEG says that a clip follows the picture.
pub fn says_motion_photo(head: &[u8]) -> bool {
    [&b"MotionPhoto=\"1\""[..], b"MicroVideo=\"1\"", b"MotionPhoto>1<", b"MicroVideo>1<"]
        .iter()
        .any(|mark| contains(head, mark))
}

fn contains(bytes: &[u8], needle: &[u8]) -> bool {
    bytes.windows(needle.len()).any(|w| w == needle)
}

/// The MP4 at the end of a picture file.
pub fn embedded_clip(file: &[u8]) -> Option<&[u8]> {
    let mut from = 2;
    while let Some(at) = file.get(from..)?.windows(4).position(|w| w == b"ftyp").map(|i| i + from) {
        let start = at.checked_sub(4)?;
        let size = u32::from_be_bytes(file[start..at].try_into().ok()?) as usize;
        let brand = file.get(at + 4..at + 8)?;
        let known = [&b"mp4"[..], b"iso", b"avc", b"hvc", b"qt "].iter().any(|b| brand.starts_with(b));
        // A real one is followed by the next box.
        if known && (16..=256).contains(&size) && file.len() > start + size + 8 {
            return Some(&file[start..]);
        }
        from = at + 4;
    }
    None
}

/// Atomically move a freshly transcoded clip into `out`, tolerating a concurrent winner.
fn finalize_part(part: &Path, out: &Path) -> Result<()> {
    let len = std::fs::metadata(part).map(|m| m.len()).unwrap_or(0);
    if len == 0 {
        let _ = std::fs::remove_file(part);
        return Err(MediaError::Process("Transcoded clip is empty".into()));
    }
    if let Err(e) = std::fs::rename(part, out) {
        let _ = std::fs::remove_file(part);
        if out.metadata().is_ok_and(|m| m.len() > 0) {
            return Ok(());
        }
        return Err(MediaError::Io(e));
    }
    Ok(())
}

/// Rewrites a clip (including Apple HEVC / 10-bit HDR / odd-dimension / metadata-rich `.MOV`)
/// as standard 8-bit H.264 + AAC MP4 with `faststart`, which every WebView can play.
pub fn make_playable(clip: &Path, out: &Path, custom_ffmpeg: Option<&str>) -> Result<()> {
    if let Some(parent) = out.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let part = out.with_extension(format!("{}.part.mp4", uuid::Uuid::new_v4().simple()));

    if let Some(ffmpeg) = resolve_binary(custom_ffmpeg, "ffmpeg") {
        let result = tool_command(&ffmpeg)
            .args(["-y", "-v", "error", "-i"])
            .arg(clip)
            .args([
                "-map", "0:v:0",
                "-map", "0:a:0?",
                "-dn", "-sn",
                "-vf", "scale=trunc(iw/2)*2:trunc(ih/2)*2,format=yuv420p",
                "-c:v", "libx264",
                "-pix_fmt", "yuv420p",
                "-profile:v", "high",
                "-level:v", "4.1",
                "-preset", "veryfast",
                "-crf", "22",
                "-colorspace", "bt709",
                "-color_primaries", "bt709",
                "-color_trc", "bt709",
                "-c:a", "aac",
                "-b:a", "128k",
                "-movflags", "+faststart",
            ])
            .arg(&part)
            .stdin(std::process::Stdio::null())
            .output()?;
        if result.status.success() {
            return finalize_part(&part, out);
        }
        let _ = std::fs::remove_file(&part);
        let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
        tracing::warn!(clip = %clip.display(), "FFmpeg live photo transcode failed: {stderr}");

        #[cfg(windows)]
        {
            if crate::windows_media::transcode_to_mp4(clip, &part).is_ok() {
                return finalize_part(&part, out);
            }
            let _ = std::fs::remove_file(&part);
        }
        return Err(MediaError::Process(if stderr.is_empty() {
            "FFmpeg failed to convert Live Photo clip".into()
        } else {
            stderr
        }));
    }

    #[cfg(windows)]
    {
        match crate::windows_media::transcode_to_mp4(clip, &part) {
            Ok(()) => return finalize_part(&part, out),
            Err(e) => {
                let _ = std::fs::remove_file(&part);
                tracing::info!(
                    clip = %clip.display(),
                    "Windows Media Foundation could not decode Live Photo clip (likely HEVC without OS extension): {e}"
                );
            }
        }
    }

    Err(MediaError::FfmpegMissing(
        "FFmpeg is needed to decode Apple HEVC Live Photos on this device".into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finds_the_clip_behind_the_picture() {
        let mut clip = vec![0, 0, 0, 24];
        clip.extend(b"ftypmp42\0\0\0\0isommp42");
        clip.extend([0, 0, 0, 8]);
        clip.extend(b"mdat and more");
        let mut file = b"\xFF\xD8 <x GCamera:MotionPhoto=\"1\"/> the word ftyp alone is nothing \xFF\xD9".to_vec();
        assert!(says_motion_photo(&file) && embedded_clip(&file).is_none());
        file.extend(&clip);
        assert_eq!(embedded_clip(&file), Some(&clip[..]));
        assert!(embedded_clip(b"").is_none() && !says_motion_photo(b"MotionPhoto=\"0\""));
    }

    #[cfg(windows)]
    #[test]
    fn windows_media_transcodes_clip_without_ffmpeg() {
        let dir = tempfile::tempdir().unwrap();
        let src = dir.path().join("IMG_0001.mp4");
        let dst = dir.path().join("IMG_0001-h264.mp4");
        // Write a tiny 0.5s synthetic H.264 + AAC clip via Windows Media Foundation
        let (w, h) = (320u32, 240u32);
        let mut writer = crate::windows_media::Writer::create(&src, (w, h), 30, 48_000, 800_000).unwrap();
        let img = image::RgbImage::from_pixel(w, h, image::Rgb([80, 140, 200]));
        let mut nv12 = Vec::new();
        crate::film::paint::to_nv12(&img, &mut nv12);
        let silence = vec![0i16; 48_000 / 30 * 2];
        for _ in 0..15 {
            writer.picture(&nv12).unwrap();
            writer.sound(&silence).unwrap();
        }
        writer.finish().unwrap();

        // Transcode via native Media Foundation directly and verify non-empty MP4 with valid duration
        crate::windows_media::transcode_to_mp4(&src, &dst).unwrap();
        assert!(dst.metadata().unwrap().len() > 1000);
        let dur = crate::scanner::probe_bmff_duration_ms(&dst);
        assert!(dur.is_some_and(|ms| ms >= 300), "unexpected duration: {dur:?}");
    }
}

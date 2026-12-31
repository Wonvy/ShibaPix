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

/// Rewrites a clip as H.264, which every web view can play.
pub fn make_playable(clip: &Path, out: &Path, custom_ffmpeg: Option<&str>) -> Result<()> {
    let ffmpeg = resolve_binary(custom_ffmpeg, "ffmpeg").ok_or_else(|| MediaError::Process("FFmpeg not found".into()))?;
    let part = out.with_extension("part.mp4");
    let result = tool_command(ffmpeg)
        .args(["-y", "-v", "error", "-i"])
        .arg(clip)
        .args(["-c:v", "libx264", "-pix_fmt", "yuv420p", "-preset", "veryfast", "-crf", "22", "-c:a", "aac", "-movflags", "+faststart"])
        .arg(&part)
        .output()?;
    if !result.status.success() {
        let _ = std::fs::remove_file(&part);
        return Err(MediaError::Process(String::from_utf8_lossy(&result.stderr).trim().to_string()));
    }
    std::fs::rename(&part, out)?;
    Ok(())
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
}

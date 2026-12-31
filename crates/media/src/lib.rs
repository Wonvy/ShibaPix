pub mod compress;
pub mod dedup;
pub mod edit;
pub mod exif_info;
pub mod live;
mod raw;
pub mod scanner;
pub mod thumbs;
pub mod video;

use std::path::{Path, PathBuf};
use thiserror::Error;

#[derive(Debug, Error)]
pub enum MediaError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("image error: {0}")]
    Image(#[from] image::ImageError),
    #[error("ffmpeg not found: {0}")]
    FfmpegMissing(String),
    #[error("process error: {0}")]
    Process(String),
    #[error("unsupported format: {0}")]
    Unsupported(String),
}

pub type Result<T> = std::result::Result<T, MediaError>;

/// Run an external tool without flashing a console window on Windows.
pub fn tool_command(bin: impl AsRef<std::ffi::OsStr>) -> std::process::Command {
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(bin);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

/// Detect installed external media tools (ffmpeg, ffprobe, magick).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ToolStatus {
    pub ffmpeg_path: Option<String>,
    pub ffmpeg_version: Option<String>,
    pub ffprobe_path: Option<String>,
    pub magick_path: Option<String>,
    pub mozjpeg_builtin: bool,
    pub oxipng_builtin: bool,
}

pub fn resolve_binary(custom: Option<&str>, name: &str) -> Option<PathBuf> {
    if let Some(c) = custom {
        let trimmed = c.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
        }
    }
    let candidate = if cfg!(windows) && !name.ends_with(".exe") {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let full = dir.join(&candidate);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    // Common macOS Homebrew / Windows locations
    let fallbacks: &[&str] = if cfg!(target_os = "macos") {
        &["/opt/homebrew/bin", "/usr/local/bin"]
    } else if cfg!(windows) {
        &["C:\\ffmpeg\\bin", "C:\\Program Files\\ffmpeg\\bin"]
    } else {
        &["/usr/bin", "/usr/local/bin"]
    };
    for dir in fallbacks {
        let full = Path::new(dir).join(&candidate);
        if full.is_file() {
            return Some(full);
        }
    }
    None
}

pub fn probe_tools(custom_ffmpeg: Option<&str>) -> ToolStatus {
    let ffmpeg = resolve_binary(custom_ffmpeg, "ffmpeg");
    let ffprobe = ffmpeg
        .as_ref()
        .and_then(|p| p.parent().map(|d| d.join(if cfg!(windows) { "ffprobe.exe" } else { "ffprobe" })))
        .filter(|p| p.is_file())
        .or_else(|| resolve_binary(None, "ffprobe"));
    let magick = resolve_binary(None, "magick");

    let ffmpeg_version = ffmpeg.as_ref().and_then(|bin| {
        let out = tool_command(bin).arg("-version").output().ok()?;
        let s = String::from_utf8_lossy(&out.stdout);
        s.lines().next().map(|l| l.trim().to_string())
    });

    ToolStatus {
        ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().to_string()),
        ffmpeg_version,
        ffprobe_path: ffprobe.map(|p| p.to_string_lossy().to_string()),
        magick_path: magick.map(|p| p.to_string_lossy().to_string()),
        mozjpeg_builtin: true,
        oxipng_builtin: true,
    }
}

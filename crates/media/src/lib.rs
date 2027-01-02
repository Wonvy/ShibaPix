pub mod chat;
pub mod color;
pub mod compress;
pub mod dedup;
pub mod edit;
pub mod exif_info;
pub mod film;
pub mod live;
mod raw;
pub mod scanner;
pub mod text_density;
pub mod thumbs;
pub mod video;
#[cfg(windows)]
mod windows_media;

use std::path::PathBuf;
use std::sync::RwLock;
use thiserror::Error;

static MANAGED_BIN_DIR: RwLock<Option<PathBuf>> = RwLock::new(None);

/// Register ShibaPix's managed binary directory (`<data_dir>/bin`) so built-in downloaded tools
/// like FFmpeg are automatically discovered across all media operations.
pub fn set_managed_bin_dir(dir: PathBuf) {
    *MANAGED_BIN_DIR.write().unwrap() = Some(dir);
}

pub fn managed_bin_dir() -> Option<PathBuf> {
    MANAGED_BIN_DIR.read().unwrap().clone()
}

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

/// Runs a tool to its end, or until `keep_going` says no; then it is killed and `None` returned.
/// `keep_going` gets every line of the standard output, and `None` several times a second.
pub fn run_stoppable(
    mut cmd: std::process::Command,
    keep_going: &dyn Fn(Option<&str>) -> bool,
) -> std::io::Result<Option<std::process::Output>> {
    use std::io::{BufRead, BufReader, Read};
    use std::process::Stdio;
    use std::sync::mpsc::{RecvTimeoutError, channel};
    let mut child = cmd.stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped()).spawn()?;
    let (out, mut err) = (child.stdout.take(), child.stderr.take());
    // Both are read all the time: a tool with a full pipe would wait forever.
    let errors = std::thread::spawn(move || {
        let mut text = Vec::new();
        let _ = err.as_mut().map(|e| e.read_to_end(&mut text));
        text
    });
    let (send, lines) = channel::<String>();
    std::thread::spawn(move || {
        let Some(out) = out else { return };
        let mut reader = BufReader::new(out);
        let mut buf = Vec::new();
        loop {
            buf.clear();
            match reader.read_until(b'\n', &mut buf) {
                Ok(0) | Err(_) => break,
                Ok(_) => {
                    let line = String::from_utf8_lossy(&buf)
                        .trim_end_matches(&['\r', '\n'][..])
                        .to_string();
                    if send.send(line).is_err() {
                        break;
                    }
                }
            }
        }
    });
    loop {
        let go_on = match lines.recv_timeout(std::time::Duration::from_millis(200)) {
            Ok(line) => keep_going(Some(&line)),
            Err(RecvTimeoutError::Timeout) => keep_going(None),
            Err(RecvTimeoutError::Disconnected) => break,
        };
        if !go_on {
            let _ = child.kill();
            let _ = child.wait();
            return Ok(None);
        }
    }
    let status = child.wait()?;
    Ok(Some(std::process::Output { status, stdout: Vec::new(), stderr: errors.join().unwrap_or_default() }))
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
    let candidate = if cfg!(windows) && !name.ends_with(".exe") {
        format!("{name}.exe")
    } else {
        name.to_string()
    };
    if let Some(c) = custom {
        let trimmed = c.trim();
        if !trimmed.is_empty() {
            let p = PathBuf::from(trimmed);
            if p.is_file() {
                return Some(p);
            }
            if p.is_dir() {
                let inside = p.join(&candidate);
                if inside.is_file() {
                    return Some(inside);
                }
            }
        }
    }
    if let Some(dir) = managed_bin_dir() {
        let full = dir.join(&candidate);
        if full.is_file() {
            return Some(full);
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        if let Some(exe_dir) = exe.parent() {
            for dir in [exe_dir.to_path_buf(), exe_dir.join("bin")] {
                let full = dir.join(&candidate);
                if full.is_file() {
                    return Some(full);
                }
            }
        }
    }
    if let Some(paths) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&paths) {
            let full = dir.join(&candidate);
            if full.is_file() {
                return Some(full);
            }
        }
    }
    // Common OS package manager / installation locations
    let mut fallbacks: Vec<PathBuf> = if cfg!(target_os = "macos") {
        vec![PathBuf::from("/opt/homebrew/bin"), PathBuf::from("/usr/local/bin")]
    } else if cfg!(windows) {
        let mut dirs = vec![
            PathBuf::from("C:\\ffmpeg\\bin"),
            PathBuf::from("D:\\ffmpeg\\bin"),
            PathBuf::from("C:\\Program Files\\ffmpeg\\bin"),
            PathBuf::from("C:\\Program Files (x86)\\ffmpeg\\bin"),
            PathBuf::from("C:\\ProgramData\\chocolatey\\bin"),
        ];
        if let Some(local) = std::env::var_os("LOCALAPPDATA") {
            let base = PathBuf::from(local);
            dirs.push(base.join("Microsoft").join("WinGet").join("Links"));
            dirs.push(base.join("Programs").join("ffmpeg").join("bin"));
        }
        if let Some(profile) = std::env::var_os("USERPROFILE") {
            dirs.push(PathBuf::from(profile).join("scoop").join("shims"));
        }
        dirs
    } else {
        vec![PathBuf::from("/usr/bin"), PathBuf::from("/usr/local/bin")]
    };
    for dir in fallbacks.drain(..) {
        let full = dir.join(&candidate);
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

#[cfg(test)]
mod stoppable_tests {
    use super::*;

    /// Runs for about ten seconds and writes a line every second.
    fn slow() -> std::process::Command {
        let (tool, count) = if cfg!(windows) { ("ping", "-n") } else { ("ping", "-c") };
        let mut cmd = tool_command(tool);
        cmd.args([count, "10", "127.0.0.1"]);
        cmd
    }

    #[test]
    fn a_tool_can_be_stopped_and_heard() {
        let start = std::time::Instant::now();
        let lines = std::cell::Cell::new(0);
        let stopped = run_stoppable(slow(), &|line| {
            lines.set(lines.get() + usize::from(line.is_some()));
            lines.get() < 3
        });
        assert!(stopped.unwrap().is_none());
        assert!(start.elapsed().as_secs() < 8, "{:?}", start.elapsed());

        let mut quick = tool_command(if cfg!(windows) { "cmd" } else { "sh" });
        quick.args([if cfg!(windows) { "/c" } else { "-c" }, "echo problem 1>&2 && exit 3"]);
        let done = run_stoppable(quick, &|_| true).unwrap().unwrap();
        assert_eq!(done.status.code(), Some(3));
        assert!(String::from_utf8_lossy(&done.stderr).contains("problem"));
    }
}

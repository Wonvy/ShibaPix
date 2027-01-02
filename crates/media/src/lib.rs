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

/// Detect installed external media tools (ffmpeg, ffprobe, magick) and usable GPU video encoders.
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ToolStatus {
    pub ffmpeg_path: Option<String>,
    pub ffmpeg_version: Option<String>,
    pub ffprobe_path: Option<String>,
    pub magick_path: Option<String>,
    pub mozjpeg_builtin: bool,
    pub oxipng_builtin: bool,
    #[serde(default)]
    pub hw_h264_encoder: Option<String>,
    #[serde(default)]
    pub hw_h265_encoder: Option<String>,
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

/// Probe and cache whether a real hardware video encoder (NVENC / VideoToolbox / QSV / AMF) works
/// on this machine for the given FFmpeg binary. Tested with a 1-frame 256x256 encode so drivers
/// without matching GPU hardware are cleanly skipped.
pub fn detect_hw_encoder(ffmpeg: & std::path::Path, is_hevc: bool) -> Option<&'static str> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};

    static CACHE: OnceLock<Mutex<HashMap<(PathBuf, bool), Option<&'static str>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let key = (ffmpeg.to_path_buf(), is_hevc);
    if let Some(&cached) = cache.lock().unwrap().get(&key) {
        return cached;
    }

    let listed = tool_command(ffmpeg)
        .args(["-hide_banner", "-encoders"])
        .output()
        .ok()
        .map(|o| String::from_utf8_lossy(&o.stdout).into_owned())
        .unwrap_or_default();

    let candidates: &[&'static str] = if cfg!(target_os = "macos") {
        if is_hevc { &["hevc_videotoolbox"] } else { &["h264_videotoolbox"] }
    } else if is_hevc {
        &["hevc_nvenc", "hevc_qsv", "hevc_amf"]
    } else {
        &["h264_nvenc", "h264_qsv", "h264_amf"]
    };

    let mut found = None;
    for &enc in candidates {
        if !listed.contains(enc) {
            continue;
        }
        // 256x256 satisfies NVENC's >=146x146 minimum frame dimension requirement.
        let ok = tool_command(ffmpeg)
            .args([
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=256x256:d=0.04",
                "-frames:v",
                "1",
                "-c:v",
                enc,
                "-pix_fmt",
                "yuv420p",
                "-f",
                "null",
                "-",
            ])
            .stdin(std::process::Stdio::null())
            .output()
            .is_ok_and(|o| o.status.success());
        if ok {
            found = Some(enc);
            break;
        }
    }

    cache.lock().unwrap().insert(key, found);
    found
}

/// Build FFmpeg `-c:v ...` encoder arguments for either a probed GPU encoder or CPU `libx264`/`libx265`.
pub fn video_encoder_args(encoder: &str, is_hevc: bool, crf: u8, fast: bool) -> Vec<String> {
    let crf_clamped = crf.clamp(14, 35);
    let crf_s = crf_clamped.to_string();
    let mut args = vec!["-c:v".to_string(), encoder.to_string()];
    if encoder.contains("nvenc") {
        args.extend([
            "-preset".into(),
            (if fast { "p2" } else { "p4" }).into(),
            "-rc".into(),
            "vbr".into(),
            "-cq".into(),
            crf_s,
        ]);
    } else if encoder.contains("qsv") {
        args.extend([
            "-preset".into(),
            (if fast { "veryfast" } else { "medium" }).into(),
            "-global_quality".into(),
            crf_s,
        ]);
    } else if encoder.contains("amf") {
        args.extend([
            "-rc".into(),
            "cqp".into(),
            "-qp_i".into(),
            crf_s.clone(),
            "-qp_p".into(),
            crf_s,
        ]);
    } else if encoder.contains("videotoolbox") {
        // VideoToolbox `-q:v` uses 1..100 where higher = better quality (CRF 21 -> ~68).
        let vt_q = (100i32 - (i32::from(crf_clamped) - 14) * 3).clamp(38, 86);
        args.extend(["-q:v".into(), vt_q.to_string()]);
    } else {
        args.extend([
            "-preset".into(),
            (if fast { "veryfast" } else { "medium" }).into(),
            "-crf".into(),
            crf_s,
        ]);
    }
    if is_hevc {
        args.extend(["-tag:v".into(), "hvc1".into()]);
    }
    args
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
    let hw_h264_encoder = ffmpeg
        .as_ref()
        .and_then(|bin| detect_hw_encoder(bin, false))
        .map(String::from);
    let hw_h265_encoder = ffmpeg
        .as_ref()
        .and_then(|bin| detect_hw_encoder(bin, true))
        .map(String::from);

    ToolStatus {
        ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().to_string()),
        ffmpeg_version,
        ffprobe_path: ffprobe.map(|p| p.to_string_lossy().to_string()),
        magick_path: magick.map(|p| p.to_string_lossy().to_string()),
        mozjpeg_builtin: true,
        oxipng_builtin: true,
        hw_h264_encoder,
        hw_h265_encoder,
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

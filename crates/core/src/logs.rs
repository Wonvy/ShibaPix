//! Persistent application logging & crash capture (`<data_dir>/logs/shibapix-YYYY-MM-DD.log` and `crash.log`).

use std::fs::{self, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use chrono::Local;
use serde::Serialize;
use tracing_subscriber::EnvFilter;
use tracing_subscriber::fmt::MakeWriter;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

const MAX_LOG_DAYS: usize = 7;

static LOG_DIR: OnceLock<PathBuf> = OnceLock::new();
static FILE_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn file_lock() -> &'static Mutex<()> {
    FILE_LOCK.get_or_init(|| Mutex::new(()))
}

pub fn logs_dir(data_dir: &Path) -> PathBuf {
    data_dir.join("logs")
}

pub fn today_log_path(data_dir: &Path) -> PathBuf {
    let day = Local::now().format("%Y-%m-%d");
    logs_dir(data_dir).join(format!("shibapix-{day}.log"))
}

pub fn crash_log_path(data_dir: &Path) -> PathBuf {
    logs_dir(data_dir).join("crash.log")
}

#[derive(Debug, Clone, Serialize)]
pub struct LogSnapshot {
    pub dir: String,
    pub current_file: String,
    pub crash_file: Option<String>,
    pub has_crash: bool,
    pub total_bytes: u64,
    pub lines: Vec<String>,
}

/// Remove older daily logs beyond [`MAX_LOG_DAYS`] so disk usage stays tiny.
fn prune_old_logs(dir: &Path) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut daily: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("shibapix-") && n.ends_with(".log"))
        })
        .collect();
    daily.sort();
    while daily.len() > MAX_LOG_DAYS {
        let old = daily.remove(0);
        let _ = fs::remove_file(old);
    }
}

fn append_line(path: &Path, line: &str) {
    let _guard = file_lock().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(f, "{line}");
        let _ = f.flush();
    }
}

struct DailyLogWriter {
    dir: PathBuf,
}

struct DailyLogGuard<'a> {
    dir: &'a Path,
    buf: Vec<u8>,
}

impl Write for DailyLogGuard<'_> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(data);
        Ok(data.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        if self.buf.is_empty() {
            return Ok(());
        }
        let day = Local::now().format("%Y-%m-%d");
        let path = self.dir.join(format!("shibapix-{day}.log"));
        let _guard = file_lock().lock().unwrap_or_else(|e| e.into_inner());
        let _ = fs::create_dir_all(self.dir);
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = f.write_all(&self.buf);
            let _ = f.flush();
        }
        self.buf.clear();
        Ok(())
    }
}

impl Drop for DailyLogGuard<'_> {
    fn drop(&mut self) {
        let _ = self.flush();
    }
}

impl<'a> MakeWriter<'a> for DailyLogWriter {
    type Writer = DailyLogGuard<'a>;

    fn make_writer(&'a self) -> Self::Writer {
        DailyLogGuard { dir: &self.dir, buf: Vec::with_capacity(256) }
    }
}

/// Initialize tracing to stderr + daily rotating file and install a crash-logging panic hook.
pub fn init_logging(data_dir: &Path) {
    let dir = logs_dir(data_dir);
    let _ = fs::create_dir_all(&dir);
    prune_old_logs(&dir);

    if LOG_DIR.set(dir.clone()).is_err() {
        return;
    }

    let env_filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,tract_core=warn,tract_hir=warn,tract_onnx=warn"));

    let stderr_layer = tracing_subscriber::fmt::layer()
        .with_target(true)
        .with_ansi(true);
    let file_layer = tracing_subscriber::fmt::layer()
        .with_writer(DailyLogWriter { dir: dir.clone() })
        .with_target(true)
        .with_ansi(false);

    let _ = tracing_subscriber::registry()
        .with(env_filter)
        .with(stderr_layer)
        .with(file_layer)
        .try_init();

    // Capture any Rust panic with location + backtrace directly to crash.log and the daily log.
    let prev = std::panic::take_hook();
    let crash_dir = dir.clone();
    std::panic::set_hook(Box::new(move |info| {
        let ts = Local::now().format("%Y-%m-%d %H:%M:%S%.3f");
        let thread = std::thread::current();
        let thread_name = thread.name().unwrap_or("unnamed");
        let location = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "unknown".into());
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "non-string panic payload".into()
        };
        let bt = std::backtrace::Backtrace::force_capture();
        let record = format!(
            "=== CRASH {ts} ===\nThread: {thread_name}\nLocation: {location}\nMessage: {payload}\nBacktrace:\n{bt}\n"
        );
        let crash_path = crash_dir.join("crash.log");
        let daily_path = crash_dir.join(format!("shibapix-{}.log", Local::now().format("%Y-%m-%d")));
        {
            let _guard = file_lock().lock().unwrap_or_else(|e| e.into_inner());
            let _ = fs::create_dir_all(&crash_dir);
            for path in [&crash_path, &daily_path] {
                if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(path) {
                    let _ = f.write_all(record.as_bytes());
                    let _ = f.sync_all();
                }
            }
        }
        prev(info);
    }));
}

/// Append a frontend error / warning / info entry directly to the active daily log file.
pub fn append_client_log(data_dir: &Path, level: &str, source: &str, message: &str) {
    let ts = Local::now().format("%Y-%m-%dT%H:%M:%S%.3f");
    let lvl = match level.to_ascii_uppercase().as_str() {
        "ERROR" => "ERROR",
        "WARN" | "WARNING" => "WARN",
        "DEBUG" => "DEBUG",
        _ => "INFO",
    };
    let clean_src: String = source.chars().take(64).collect();
    let clean_msg: String = message.replace('\r', "").chars().take(4000).collect();
    let line = format!("{ts}  {lvl} frontend::{clean_src}: {clean_msg}");
    append_line(&today_log_path(data_dir), &line);
}

/// Read recent log lines from the latest daily log (plus crash.log notice if present).
pub fn read_recent_logs(data_dir: &Path, max_lines: usize, level_filter: Option<&str>) -> LogSnapshot {
    let dir = logs_dir(data_dir);
    let _ = fs::create_dir_all(&dir);
    let crash = crash_log_path(data_dir);
    let has_crash = crash.is_file() && fs::metadata(&crash).map(|m| m.len()).unwrap_or(0) > 0;

    // Pick today's log if present, otherwise the most recent daily log file.
    let today = today_log_path(data_dir);
    let mut total_bytes = 0u64;
    let mut daily_files: Vec<PathBuf> = Vec::new();
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                total_bytes += entry.metadata().map(|m| m.len()).unwrap_or(0);
                if p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("shibapix-") && n.ends_with(".log"))
                {
                    daily_files.push(p);
                }
            }
        }
    }
    daily_files.sort();
    let active_file = if today.is_file() {
        today
    } else {
        daily_files.pop().unwrap_or(today)
    };

    let filter = level_filter.map(|s| s.to_ascii_uppercase());
    let matches_level = |line: &str| -> bool {
        match filter.as_deref() {
            None | Some("" | "ALL") => true,
            Some("ERROR") => line.contains(" ERROR ") || line.contains("=== CRASH"),
            Some("WARN") => {
                line.contains(" WARN ") || line.contains(" ERROR ") || line.contains("=== CRASH")
            }
            _ => true,
        }
    };

    let mut lines: Vec<String> = Vec::new();
    if let Ok(content) = fs::read_to_string(&active_file) {
        for line in content.lines() {
            if matches_level(line) {
                lines.push(line.to_string());
            }
        }
    }
    if lines.len() > max_lines {
        let drop_count = lines.len() - max_lines;
        lines.drain(0..drop_count);
    }

    LogSnapshot {
        dir: dir.to_string_lossy().into_owned(),
        current_file: active_file.to_string_lossy().into_owned(),
        crash_file: has_crash.then(|| crash.to_string_lossy().into_owned()),
        has_crash,
        total_bytes,
        lines,
    }
}

/// Clear all saved log and crash files and return how many bytes were freed.
pub fn clear_logs(data_dir: &Path) -> io::Result<u64> {
    let dir = logs_dir(data_dir);
    let _guard = file_lock().lock().unwrap_or_else(|e| e.into_inner());
    let mut freed = 0u64;
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                freed += entry.metadata().map(|m| m.len()).unwrap_or(0);
                let _ = fs::remove_file(&p);
            }
        }
    }
    Ok(freed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_reads_filters_and_clears_logs() {
        let dir = tempfile::tempdir().unwrap();
        append_client_log(dir.path(), "info", "app", "started ok");
        append_client_log(dir.path(), "warn", "delete", "file busy");
        append_client_log(dir.path(), "error", "react", "boom");

        let all = read_recent_logs(dir.path(), 50, None);
        assert_eq!(all.lines.len(), 3);
        assert!(all.total_bytes > 0);
        assert!(!all.has_crash);

        let errs = read_recent_logs(dir.path(), 50, Some("ERROR"));
        assert_eq!(errs.lines.len(), 1);
        assert!(errs.lines[0].contains("boom"));

        let warns = read_recent_logs(dir.path(), 50, Some("WARN"));
        assert_eq!(warns.lines.len(), 2);

        let freed = clear_logs(dir.path()).unwrap();
        assert!(freed > 0);
        assert!(read_recent_logs(dir.path(), 50, None).lines.is_empty());
    }
}

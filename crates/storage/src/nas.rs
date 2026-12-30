use std::path::Path;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NasConfig {
    pub host: Option<String>,
    pub share: Option<String>,
    pub username: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageCheckResult {
    pub ok: bool,
    pub message: String,
    pub writable: bool,
}

/// Check if a local folder or NAS (SMB UNC / mounted network share) path is reachable.
pub fn check_path_storage(root_path: &str, is_nas: bool) -> StorageCheckResult {
    let p = Path::new(root_path);
    if root_path.trim().is_empty() {
        return StorageCheckResult {
            ok: false,
            message: "Path cannot be empty".into(),
            writable: false,
        };
    }
    if !p.exists() {
        let hint = if is_nas {
            if cfg!(windows) {
                "NAS share not reachable. Mount the SMB share or enter UNC path like \\\\192.168.1.10\\photos."
            } else if cfg!(target_os = "macos") {
                "NAS share not mounted. Connect via Finder (Cmd+K → smb://...) and select /Volumes/<share>."
            } else {
                "NAS share not mounted. Mount the SMB share first (e.g. /mnt/nas/photos)."
            }
        } else {
            "Folder does not exist."
        };
        return StorageCheckResult {
            ok: false,
            message: hint.into(),
            writable: false,
        };
    }
    if !p.is_dir() {
        return StorageCheckResult {
            ok: false,
            message: "Target path is not a directory.".into(),
            writable: false,
        };
    }
    let readable = std::fs::read_dir(p).is_ok();
    if !readable {
        return StorageCheckResult {
            ok: false,
            message: "Directory exists but cannot be read (check permissions).".into(),
            writable: false,
        };
    }
    // Check writability safely without leaving artifacts
    let probe = p.join(format!(".shibapix_probe_{}", std::process::id()));
    let writable = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&probe)
        .is_ok();
    if writable {
        let _ = std::fs::remove_file(&probe);
    }

    StorageCheckResult {
        ok: true,
        message: if writable {
            "Connected (read & write)".into()
        } else {
            "Connected (read-only)".into()
        },
        writable,
    }
}

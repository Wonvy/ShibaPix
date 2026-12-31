pub mod files;
pub mod nas;
pub mod r2;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use shibapix_store::{MediaItem, StorageKind, StorageLocation};
use thiserror::Error;

pub use nas::{StorageCheckResult, check_path_storage};
pub use r2::{R2Client, R2Config, R2Object};

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("http error: {0}")]
    Http(#[from] reqwest::Error),
    #[error("invalid storage config: {0}")]
    InvalidConfig(String),
    #[error("remote storage error: {0}")]
    Remote(String),
    #[error("stopped")]
    Stopped,
}

pub type Result<T> = std::result::Result<T, StorageError>;

pub async fn test_storage(storage: &StorageLocation) -> StorageCheckResult {
    match storage.kind {
        StorageKind::Local => check_path_storage(&storage.root_path, false),
        StorageKind::Nas => check_path_storage(&storage.root_path, true),
        StorageKind::R2 => match R2Client::from_json(&storage.config) {
            Ok(client) => match client.test_connection().await {
                Ok(msg) => StorageCheckResult {
                    ok: true,
                    message: msg,
                    writable: true,
                },
                Err(e) => StorageCheckResult {
                    ok: false,
                    message: e.to_string(),
                    writable: false,
                },
            },
            Err(e) => StorageCheckResult {
                ok: false,
                message: e.to_string(),
                writable: false,
            },
        },
    }
}

/// Transfer a single media file across storages (Local/NAS -> Local/NAS or Local/NAS -> Cloudflare R2).
/// Never removes the source, and never replaces a file in a folder: another file of the same name makes
/// the copy "name (2)". Answers with the path inside the storage and the full one.
pub async fn transfer_media_item(
    item: &MediaItem,
    src_storage: &StorageLocation,
    dst_storage: &StorageLocation,
    cache_dir: &Path,
    progress: Arc<dyn Fn(u64) -> bool + Send + Sync>,
) -> Result<(String, String)> {
    // 1. Resolve readable local bytes/path for source
    let local_src: PathBuf = match src_storage.kind {
        StorageKind::Local | StorageKind::Nas => PathBuf::from(&item.abs_path),
        StorageKind::R2 => {
            let client = R2Client::from_json(&src_storage.config)?;
            let bytes = client.get_object(&item.rel_path).await?;
            let tmp = cache_dir.join("r2_tmp").join(&item.file_name);
            if let Some(parent) = tmp.parent() {
                std::fs::create_dir_all(parent)?;
            }
            std::fs::write(&tmp, bytes)?;
            tmp
        }
    };

    // 2. Write into destination storage preserving relative folder structure
    let dest_rel = item.rel_path.trim_start_matches('/').to_string();
    match dst_storage.kind {
        StorageKind::Local | StorageKind::Nas => {
            let (rel_dir, name) = dest_rel.rsplit_once('/').unwrap_or(("", &dest_rel));
            let (dir, name) = (Path::new(&dst_storage.root_path).join(rel_dir), name.to_string());
            let part = format!(".shibapix-{}.part", item.id);
            let copied = tokio::task::spawn_blocking(move || {
                files::copy_into(&local_src, &dir, &part, &name, &*progress)
            })
            .await
            .map_err(std::io::Error::other)??
            .ok_or(StorageError::Stopped)?;
            let name = copied.path().file_name().unwrap_or_default().to_string_lossy();
            let rel = if rel_dir.is_empty() { name.into_owned() } else { format!("{rel_dir}/{name}") };
            Ok((rel, copied.path().to_string_lossy().into_owned()))
        }
        StorageKind::R2 => {
            let client = R2Client::from_json(&dst_storage.config)?;
            let data = std::fs::read(&local_src)?;
            client.put_object(&dest_rel, data, &item.mime_type).await?;
            let abs = format!("r2://{}/{}", dst_storage.root_path, client.prefixed_key(&dest_rel));
            Ok((dest_rel, abs))
        }
    }
}

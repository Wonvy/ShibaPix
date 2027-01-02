pub mod files;
pub mod nas;

use std::path::{Path, PathBuf};
use std::sync::Arc;

use shibapix_store::{MediaItem, StorageKind, StorageLocation};
use thiserror::Error;

pub use nas::{StorageCheckResult, check_path_storage};

#[derive(Debug, Error)]
pub enum StorageError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid storage config: {0}")]
    InvalidConfig(String),
    #[error("stopped")]
    Stopped,
}

pub type Result<T> = std::result::Result<T, StorageError>;

pub async fn test_storage(storage: &StorageLocation) -> StorageCheckResult {
    match storage.kind {
        StorageKind::Local => check_path_storage(&storage.root_path, false),
        StorageKind::Nas => check_path_storage(&storage.root_path, true),
    }
}

/// Transfer a single media file across storages (Local/NAS -> Local/NAS).
/// Never removes the source, and never replaces a file in a folder: another file of the same name makes
/// the copy "name (2)". Answers with the path inside the storage and the full one.
pub async fn transfer_media_item(
    item: &MediaItem,
    _src_storage: &StorageLocation,
    dst_storage: &StorageLocation,
    progress: Arc<dyn Fn(u64) -> bool + Send + Sync>,
) -> Result<(String, String)> {
    let local_src = PathBuf::from(&item.abs_path);
    let dest_rel = item.rel_path.trim_start_matches('/').to_string();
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

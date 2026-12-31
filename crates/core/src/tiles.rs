//! Map pictures from OpenStreetMap. Fetched here rather than by the WebView, because its tile
//! servers want to know which app is asking, and pictures seen before should not be loaded again.
//! https://operations.osmfoundation.org/policies/tiles/

use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use tokio::sync::Semaphore;

use crate::{Core, CoreError, Result};

const SERVER: &str = "https://tile.openstreetmap.org";
const MAX_ZOOM: u8 = 19;
/// At least a week is asked for.
const FRESH: Duration = Duration::from_secs(14 * 24 * 3600);
static SLOTS: Semaphore = Semaphore::const_new(6);

impl Core {
    /// One square of the map as PNG. An old copy is better than none while offline.
    pub async fn map_tile(&self, z: u8, x: u32, y: u32) -> Result<Vec<u8>> {
        tile(SERVER, &map_dir(&self.cache_dir()), z, x, y).await
    }
}

pub(crate) fn map_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join("map")
}

async fn tile(server: &str, dir: &Path, z: u8, x: u32, y: u32) -> Result<Vec<u8>> {
    if z > MAX_ZOOM || x >= 1 << z || y >= 1 << z {
        return Err(CoreError::BadRequest("No such map square".into()));
    }
    let path = dir.join(format!("{z}/{x}/{y}.png"));
    let age = std::fs::metadata(&path).ok().and_then(|m| m.modified().ok()?.elapsed().ok());
    if age.is_some_and(|age| age < FRESH) {
        if let Ok(bytes) = std::fs::read(&path) {
            return Ok(bytes);
        }
    }
    match fetch(&format!("{server}/{z}/{x}/{y}.png")).await {
        Ok(bytes) => {
            // Written aside first, so that a half-written picture is never shown.
            let part = path.with_extension(format!("{}.part", uuid::Uuid::new_v4().simple()));
            let folder = path.parent().expect("inside the cache");
            let saved = std::fs::create_dir_all(folder)
                .and_then(|()| std::fs::write(&part, &bytes))
                .and_then(|()| std::fs::rename(&part, &path));
            if saved.is_err() {
                let _ = std::fs::remove_file(&part);
            }
            Ok(bytes)
        }
        Err(e) => std::fs::read(&path).map_err(|_| CoreError::Internal(format!("Map not reachable: {e}"))),
    }
}

async fn fetch(url: &str) -> std::result::Result<Vec<u8>, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("ShibaPix/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(8))
            .timeout(Duration::from_secs(20))
            .build()
            .unwrap_or_default()
    });
    let _slot = SLOTS.acquire().await.map_err(|e| e.to_string())?;
    let reply = client.get(url).send().await.and_then(reqwest::Response::error_for_status).map_err(|e| e.to_string())?;
    let bytes = reply.bytes().await.map_err(|e| e.to_string())?;
    if !bytes.starts_with(b"\x89PNG") {
        return Err("not a picture".into());
    }
    Ok(bytes.to_vec())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::http::{HeaderMap, StatusCode, header};

    use super::*;

    #[tokio::test]
    async fn keeps_map_squares_and_says_who_is_asking() {
        let asked = Arc::new(AtomicUsize::new(0));
        let counter = Arc::clone(&asked);
        let app = axum::Router::new().fallback(move |headers: HeaderMap| {
            let n = counter.fetch_add(1, Ordering::SeqCst);
            async move {
                let agent = headers[header::USER_AGENT].to_str().unwrap();
                assert!(agent.starts_with("ShibaPix/") && !headers.contains_key(header::REFERER));
                if n == 0 { (StatusCode::OK, &b"\x89PNG map"[..]) } else { (StatusCode::FORBIDDEN, &b"no"[..]) }
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await });
        let dir = tempfile::tempdir().unwrap();

        for _ in 0..2 {
            assert_eq!(tile(&server, dir.path(), 3, 6, 3).await.unwrap(), b"\x89PNG map");
        }
        assert_eq!(asked.load(Ordering::SeqCst), 1, "the second one comes from the cache");

        // Too old, but the server refuses: still shown.
        let file = std::fs::File::options().write(true).open(dir.path().join("3/6/3.png")).unwrap();
        file.set_modified(std::time::SystemTime::now() - 2 * FRESH).unwrap();
        assert_eq!(tile(&server, dir.path(), 3, 6, 3).await.unwrap(), b"\x89PNG map");
        assert_eq!(asked.load(Ordering::SeqCst), 2);

        assert!(tile(&server, dir.path(), 3, 1, 1).await.is_err(), "an error page is not a map");
        assert!(tile(&server, dir.path(), 3, 8, 0).await.is_err());
        assert_eq!(asked.load(Ordering::SeqCst), 3);
    }
}

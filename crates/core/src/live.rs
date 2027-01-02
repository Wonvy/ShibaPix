//! Serving the clips of Live Photos.

use std::path::{Path, PathBuf};

use shibapix_media::live::{embedded_clip, make_playable, says_motion_photo};
use shibapix_store::{LIVE_CLIP, LIVE_EMBEDDED, MediaItem};

use crate::{Core, CoreError, Event, Result};

/// The mark of an embedded clip is at the start of the file.
const HEAD: u64 = 256 * 1024;

impl Core {
    /// Items and, after them, the clips that belong to them.
    pub(crate) fn fetch_with_clips(&self, ids: &[String]) -> Result<(Vec<MediaItem>, usize)> {
        let store = self.reader.lock().unwrap();
        let mut items: Vec<MediaItem> = ids.iter().filter_map(|id| store.get_media(id).ok()).collect();
        let clips = store.live_clips(ids)?;
        let count = clips.len();
        items.extend(clips.into_iter().map(|(_, clip)| clip));
        Ok((items, count))
    }

    /// Whether a photo has a clip. Files already scanned during initial indexing answer directly
    /// from SQLite with zero disk I/O; legacy pre-upgrade JPEGs are checked at most once and cached.
    pub fn check_live(&self, id: &str) -> Result<bool> {
        let (live, live_checked, item) = {
            let store = self.reader.lock().unwrap();
            let (live, checked) = store.live_status(id)?;
            if live != 0 {
                return Ok(true);
            }
            if checked {
                return Ok(false);
            }
            (live, checked, store.get_media(id)?)
        };
        let _ = (live, live_checked);
        let found = if item.format == "jpeg" {
            use std::io::Read;
            let mut head = Vec::new();
            std::fs::File::open(&item.abs_path)?.take(HEAD).read_to_end(&mut head)?;
            says_motion_photo(&head)
        } else {
            false
        };
        self.store.lock().unwrap().mark_live_checked(id, found)?;
        if found {
            self.emit(Event::LibraryChanged);
        }
        Ok(found)
    }

    /// The clip of a photo as a file. `converted` asks for one that plays everywhere.
    pub fn resolve_live_clip(&self, id: &str, converted: bool) -> Result<PathBuf> {
        let none = || CoreError::BadRequest("This photo has no clip".into());
        let (live, item, clip, ffmpeg) = {
            let store = self.reader.lock().unwrap();
            let clip = store.live_clips(&[id.to_string()])?.pop().map(|(_, clip)| clip);
            (store.live_kind(id)?, store.get_media(id)?, clip, self.custom_ffmpeg_locked(&store))
        };
        let dir = self.cache_dir().join("live");
        std::fs::create_dir_all(&dir)?;
        // A changed file gets a new name in the cache.
        let source_time = clip.as_ref().map_or(item.modified_at, |c| c.modified_at);
        let cached = |kind: &str| dir.join(format!("{}-{source_time}{kind}.mp4", item.id));
        let non_empty = |p: &Path| p.metadata().is_ok_and(|m| m.len() > 0);

        // If an H.264 converted copy was already produced earlier, serve it immediately on repeat plays.
        let h264_out = cached("-h264");
        if non_empty(&h264_out) {
            return Ok(h264_out);
        }

        let key_lock = self.thumb_cache.lock_key(&format!("live:{}:{source_time}", item.id));
        let _key_guard = key_lock.lock().unwrap();
        if non_empty(&h264_out) {
            return Ok(h264_out);
        }

        let file = match (live, clip) {
            (LIVE_CLIP, Some(clip)) => PathBuf::from(clip.abs_path),
            (LIVE_EMBEDDED, _) => {
                let out = cached("");
                if !non_empty(&out) {
                    let picture = std::fs::read(&item.abs_path)?;
                    write_whole(&out, embedded_clip(&picture).ok_or_else(none)?)?;
                }
                out
            }
            _ => return Err(none()),
        };
        if !converted {
            return Ok(file);
        }
        let _slot = self.thumb_cache.acquire_decode_slot();
        if !non_empty(&h264_out) {
            make_playable(&file, &h264_out, ffmpeg.as_deref()).map_err(|e| {
                tracing::warn!(media_id = %id, clip = %file.display(), "Failed to prepare playable live clip: {e}");
                CoreError::Internal(e.to_string())
            })?;
        }
        Ok(h264_out)
    }

    /// Best Content-Type for serving a Live Photo clip to the active WebView.
    pub fn live_clip_mime(path: &Path) -> &'static str {
        if cfg!(target_os = "macos")
            && path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("mov"))
        {
            "video/quicktime"
        } else {
            "video/mp4"
        }
    }

    /// Download a prebuilt static FFmpeg binary into `<data_dir>/bin/` (with China CDN mirror +
    /// GitHub fallback) so Apple HEVC Live Photos, HEIC decoding, and video/audio transcoding work
    /// out of the box without manual PATH setup.
    pub async fn download_ffmpeg(&self) -> Result<shibapix_media::ToolStatus> {
        use futures_util::StreamExt;
        use std::io::Write;

        let asset = ffmpeg_static_asset().ok_or_else(|| {
            CoreError::BadRequest("Automatic FFmpeg download is not available for this CPU/OS".into())
        })?;
        let bin_dir = self.data_dir.join("bin");
        std::fs::create_dir_all(&bin_dir)?;
        let bin_name = if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" };
        let final_path = bin_dir.join(bin_name);

        let urls = [
            format!("https://cdn.npmmirror.com/binaries/ffmpeg-static/b6.1.1/{asset}"),
            format!("https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/{asset}"),
        ];
        let client = reqwest::Client::builder()
            .connect_timeout(std::time::Duration::from_secs(20))
            .timeout(std::time::Duration::from_secs(600))
            .user_agent("ShibaPix/1.0")
            .build()
            .map_err(|e| CoreError::Internal(e.to_string()))?;

        let gz_part = bin_dir.join(format!(".ffmpeg-{}.gz.part", uuid::Uuid::new_v4().simple()));
        let mut last_err = String::new();
        let mut downloaded_ok = false;

        for url in &urls {
            let _ = std::fs::remove_file(&gz_part);
            tracing::info!(url = %url, "Downloading built-in FFmpeg");
            let resp = match client.get(url).send().await {
                Ok(r) if r.status().is_success() => r,
                Ok(r) => {
                    last_err = format!("HTTP {} from {url}", r.status());
                    continue;
                }
                Err(e) => {
                    last_err = format!("{e}");
                    continue;
                }
            };
            let total = resp.content_length();
            let mut file = std::fs::File::create(&gz_part)?;
            let mut stream = resp.bytes_stream();
            let mut got: u64 = 0;
            let mut last_emit: u64 = 0;
            let mut failed = false;

            while let Some(chunk) = stream.next().await {
                match chunk {
                    Ok(bytes) => {
                        if let Err(e) = file.write_all(&bytes) {
                            last_err = e.to_string();
                            failed = true;
                            break;
                        }
                        got += bytes.len() as u64;
                        if got - last_emit >= 131_072 || total.is_some_and(|t| got >= t) {
                            last_emit = got;
                            self.emit(Event::ModelDownloadProgress {
                                model: "ffmpeg".into(),
                                downloaded: got,
                                total,
                            });
                        }
                    }
                    Err(e) => {
                        last_err = e.to_string();
                        failed = true;
                        break;
                    }
                }
            }
            drop(file);
            if !failed && got > 1_000_000 {
                downloaded_ok = true;
                break;
            }
        }

        if !downloaded_ok {
            let _ = std::fs::remove_file(&gz_part);
            return Err(CoreError::Internal(format!("FFmpeg download failed: {last_err}")));
        }

        let gz_for_extract = gz_part.clone();
        let final_for_extract = final_path.clone();
        let bin_dir_for_extract = bin_dir.clone();
        let extract_res = tokio::task::spawn_blocking(move || -> Result<()> {
            let bin_part = bin_dir_for_extract.join(format!(
                ".ffmpeg-{}.{}",
                uuid::Uuid::new_v4().simple(),
                if cfg!(windows) { "exe" } else { "bin" }
            ));
            let gz_file = std::fs::File::open(&gz_for_extract)?;
            let mut decoder = flate2::read::GzDecoder::new(gz_file);
            let mut out = std::fs::File::create(&bin_part)?;
            std::io::copy(&mut decoder, &mut out)?;
            drop(out);
            let _ = std::fs::remove_file(&gz_for_extract);

            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                std::fs::set_permissions(&bin_part, std::fs::Permissions::from_mode(0o755))?;
            }

            let check = shibapix_media::tool_command(&bin_part).arg("-version").output();
            match check {
                Ok(o) if o.status.success() => {}
                Ok(o) => {
                    let _ = std::fs::remove_file(&bin_part);
                    return Err(CoreError::Internal(format!(
                        "Downloaded FFmpeg failed verification: {}",
                        String::from_utf8_lossy(&o.stderr).trim()
                    )));
                }
                Err(e) => {
                    let _ = std::fs::remove_file(&bin_part);
                    return Err(CoreError::Internal(format!("Could not run downloaded FFmpeg: {e}")));
                }
            }

            if final_for_extract.exists() {
                let _ = std::fs::remove_file(&final_for_extract);
            }
            std::fs::rename(&bin_part, &final_for_extract)?;
            shibapix_media::set_managed_bin_dir(bin_dir_for_extract);
            Ok(())
        })
        .await
        .map_err(|e| CoreError::Internal(e.to_string()))?;

        extract_res?;
        let custom = self.custom_ffmpeg_locked(&self.reader.lock().unwrap());
        let tools = tokio::task::spawn_blocking(move || shibapix_media::probe_tools(custom.as_deref()))
            .await
            .map_err(|e| CoreError::Internal(e.to_string()))?;
        Ok(tools)
    }
}

fn ffmpeg_static_asset() -> Option<&'static str> {
    if cfg!(target_os = "windows") {
        Some("ffmpeg-win32-x64.gz")
    } else if cfg!(target_os = "macos") {
        if cfg!(target_arch = "aarch64") {
            Some("ffmpeg-darwin-arm64.gz")
        } else {
            Some("ffmpeg-darwin-x64.gz")
        }
    } else if cfg!(target_os = "linux") {
        if cfg!(target_arch = "aarch64") {
            Some("ffmpeg-linux-arm64.gz")
        } else {
            Some("ffmpeg-linux-x64.gz")
        }
    } else {
        None
    }
}

fn write_whole(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let part = path.with_extension(format!("{}.part", uuid::Uuid::new_v4().simple()));
    std::fs::write(&part, bytes)?;
    std::fs::rename(&part, path)
}

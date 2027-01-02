use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::Arc;

use shibapix_core::Core;
use tauri::http::{HeaderValue, Request, Response, StatusCode, header};

/// Serve thumbnails, original images/videos (with HTTP 206 byte-range streaming),
/// compressed before/after previews, and face crops via `shibapix://localhost/...`.
pub fn handle_media_request(core: &Arc<Core>, request: Request<Vec<u8>>) -> Response<Vec<u8>> {
    let uri = request.uri();
    let path = uri.path();
    let query = uri.query().unwrap_or("");
    let segments: Vec<&str> = path.trim_start_matches('/').split('/').collect();

    if segments.len() < 2 {
        return text_response(StatusCode::NOT_FOUND, "Not found");
    }

    let kind = segments[0];
    let id = segments[1];

    // Zero-DB, L1 RAM LRU + L2 SSD cache fast path for thumbnails with immutable browser caching!
    if kind == "thumb" {
        let size = query
            .split('&')
            .find_map(|kv| kv.strip_prefix("size="))
            .unwrap_or("sm");
        let ver = query
            .split('&')
            .find_map(|kv| kv.strip_prefix("v="))
            .unwrap_or("0");
        let etag = format!("\"thumb-{size}-{id}-{ver}\"");
        if request
            .headers()
            .get(header::IF_NONE_MATCH)
            .and_then(|v| v.to_str().ok())
            == Some(etag.as_str())
        {
            return Response::builder()
                .status(StatusCode::NOT_MODIFIED)
                .header(header::ETAG, &etag)
                .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(Vec::new())
                .unwrap();
        }
        return match core.resolve_thumbnail_bytes(id, size) {
            Ok(bytes) => Response::builder()
                .status(StatusCode::OK)
                .header(header::CONTENT_TYPE, "image/jpeg")
                .header(header::CONTENT_LENGTH, bytes.len().to_string())
                .header(header::ETAG, etag)
                .header(header::CACHE_CONTROL, "public, max-age=31536000, immutable")
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body((*bytes).clone())
                .unwrap(),
            Err(msg) => text_response(StatusCode::NOT_FOUND, &msg.to_string()),
        };
    }

    if kind == "map" {
        return text_response(StatusCode::NOT_FOUND, "Map route must use async handler");
    }

    let resolved: Result<(std::path::PathBuf, String), String> = match kind {
        "media" => {
            let converted = query.split('&').any(|kv| kv == "converted");
            let original = query.split('&').any(|kv| kv == "original" || kv == "original=1");
            core.resolve_media_file_opts(id, converted, original)
                .map_err(|e| e.to_string())
        }
        "live" => {
            let converted = query.split('&').any(|kv| kv == "converted" || kv.starts_with("converted="));
            core.resolve_live_clip(id, converted)
                .map(|p| {
                    let mime = Core::live_clip_mime(&p).to_string();
                    (p, mime)
                })
                .map_err(|e| e.to_string())
        }
        "compressed" => core.resolve_compressed_file(id).map_err(|e| e.to_string()),
        "vlog" => core.vlog_file(id).map(|p| (p, "video/mp4".to_string())).map_err(|e| e.to_string()),
        "vlog-music" => {
            let force_wav = query.split('&').any(|kv| kv == "wav=1");
            core.vlog_music_file(id, force_wav).map_err(|e| e.to_string())
        }
        "face" => core
            .resolve_face_crop(id)
            .map(|p| (p, "image/jpeg".to_string()))
            .map_err(|e| e.to_string()),
        "pet" => core
            .resolve_pet_crop(id)
            .map(|p| (p, "image/jpeg".to_string()))
            .map_err(|e| e.to_string()),
        _ => Err("Unknown media route".into()),
    };

    let no_cache = matches!(kind, "vlog" | "vlog-music");
    match resolved {
        Ok((file_path, mime)) => serve_file_with_range(&file_path, &mime, &request, no_cache),
        Err(msg) => text_response(StatusCode::NOT_FOUND, &msg),
    }
}

fn serve_file_with_range(
    path: &Path,
    mime: &str,
    request: &Request<Vec<u8>>,
    no_cache: bool,
) -> Response<Vec<u8>> {
    let Ok(mut file) = File::open(path) else {
        return text_response(StatusCode::NOT_FOUND, "File not accessible");
    };
    let Ok(meta) = file.metadata() else {
        return text_response(StatusCode::INTERNAL_SERVER_ERROR, "Cannot read metadata");
    };
    let total_len = meta.len();
    let cache_ctrl = if no_cache { "no-store" } else { "private, max-age=3600" };

    if request.method() == tauri::http::Method::HEAD {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCEPT_RANGES, "bytes")
            .header(header::CONTENT_LENGTH, total_len.to_string())
            .header(header::CACHE_CONTROL, cache_ctrl)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(Vec::new())
            .unwrap();
    }

    if let Some(range_val) = request.headers().get(header::RANGE).and_then(|v| v.to_str().ok()) {
        if let Some((start, end)) = parse_range(range_val, total_len) {
            let chunk_len = (end - start + 1).min(4 * 1024 * 1024); // Cap single range chunk at 4MB for smooth video streaming
            let actual_end = start + chunk_len - 1;
            let mut buf = vec![0u8; chunk_len as usize];
            if file.seek(SeekFrom::Start(start)).is_ok() && file.read_exact(&mut buf).is_ok() {
                let mut resp = Response::builder()
                    .status(StatusCode::PARTIAL_CONTENT)
                    .header(header::CONTENT_TYPE, mime)
                    .header(header::ACCEPT_RANGES, "bytes")
                    .header(
                        header::CONTENT_RANGE,
                        format!("bytes {start}-{actual_end}/{total_len}"),
                    )
                    .header(header::CONTENT_LENGTH, chunk_len.to_string())
                    .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                    .body(buf)
                    .unwrap();
                resp.headers_mut().insert(
                    header::CACHE_CONTROL,
                    HeaderValue::from_static(cache_ctrl),
                );
                return resp;
            }
        }
    }

    // For very large video files without Range header, stream initial 2MB partial or read whole file for images
    let mut data = Vec::with_capacity(total_len.min(64 * 1024 * 1024) as usize);
    if file.read_to_end(&mut data).is_err() {
        return text_response(StatusCode::INTERNAL_SERVER_ERROR, "Failed to read file");
    }

    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, data.len().to_string())
        .header(header::CACHE_CONTROL, cache_ctrl)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(data)
        .unwrap()
}

fn parse_range(header_val: &str, total: u64) -> Option<(u64, u64)> {
    let spec = header_val.strip_prefix("bytes=")?;
    let first = spec.split(',').next()?.trim();
    let (s, e) = first.split_once('-')?;
    if total == 0 {
        return None;
    }
    if s.is_empty() {
        let suffix: u64 = e.parse().ok()?;
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: u64 = s.parse().ok()?;
    let end: u64 = if e.is_empty() {
        total - 1
    } else {
        e.parse::<u64>().ok()?.min(total - 1)
    };
    if start <= end && start < total {
        Some((start, end))
    } else {
        None
    }
}

/// Fully async map tile handler (`/map/{provider}/{z}/{x}/{y}` or legacy `/map/{z}/{x}/{y}`).
/// Runs directly on Tokio async tasks without tying up blocking threads during network fetches.
pub async fn handle_map_request(core: &Arc<Core>, request: &Request<Vec<u8>>) -> Response<Vec<u8>> {
    let segments: Vec<&str> = request.uri().path().trim_start_matches('/').split('/').collect();
    let parsed = if segments.len() >= 5 {
        let provider = segments[1];
        let z = segments[2].parse::<u8>().ok();
        let x = segments[3].parse::<u32>().ok();
        let y = segments[4].parse::<u32>().ok();
        z.zip(x).zip(y).map(|((z, x), y)| (provider, z, x, y))
    } else if segments.len() >= 4 {
        let z = segments[1].parse::<u8>().ok();
        let x = segments[2].parse::<u32>().ok();
        let y = segments[3].parse::<u32>().ok();
        z.zip(x).zip(y).map(|((z, x), y)| ("osm", z, x, y))
    } else {
        None
    };

    let Some((provider, z, x, y)) = parsed else {
        return text_response(StatusCode::NOT_FOUND, "Not found");
    };

    match core.map_tile_provider(provider, z, x, y).await {
        Ok((bytes, mime)) => Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, mime)
            .header(header::CONTENT_LENGTH, bytes.len().to_string())
            .header(header::CACHE_CONTROL, "public, max-age=604800, immutable")
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .body(bytes)
            .unwrap(),
        Err(e) => text_response(StatusCode::BAD_GATEWAY, &e.to_string()),
    }
}

fn text_response(status: StatusCode, msg: &str) -> Response<Vec<u8>> {
    Response::builder()
        .status(status)
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(msg.as_bytes().to_vec())
        .unwrap()
}

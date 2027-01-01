//! Map tiles with disk + L1 RAM caching and zero-CSS-filter pre-tinted themes.
//! Supports fast China AutoNavi (AMap, GCJ-02) tiles as well as global OpenStreetMap and
//! Esri World Imagery (WGS-84) tiles, fetched in Rust with proper User-Agent and caching.

use std::collections::{HashMap, VecDeque};
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use image::{ImageFormat, RgbImage};
use tokio::sync::Semaphore;

use crate::{Core, CoreError, Result};

const FRESH: Duration = Duration::from_secs(14 * 24 * 3600);
const RAM_TILE_CAP: usize = 512;
static SLOTS: Semaphore = Semaphore::const_new(16);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum TileProvider {
    Amap,
    AmapDark,
    AmapLight,
    AmapSat,
    AmapLabel,
    Osm,
    OsmDark,
    OsmLight,
    EsriSat,
}

impl TileProvider {
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "amap" => Some(Self::Amap),
            "amap_dark" => Some(Self::AmapDark),
            "amap_light" => Some(Self::AmapLight),
            "amap_sat" => Some(Self::AmapSat),
            "amap_label" => Some(Self::AmapLabel),
            "osm" => Some(Self::Osm),
            "osm_dark" => Some(Self::OsmDark),
            "osm_light" => Some(Self::OsmLight),
            "esri_sat" => Some(Self::EsriSat),
            _ => None,
        }
    }

    pub fn dir_name(self) -> &'static str {
        match self {
            Self::Amap => "amap",
            Self::AmapDark => "amap_dark",
            Self::AmapLight => "amap_light",
            Self::AmapSat => "amap_sat",
            Self::AmapLabel => "amap_label",
            Self::Osm => "osm",
            Self::OsmDark => "osm_dark",
            Self::OsmLight => "osm_light",
            Self::EsriSat => "esri_sat",
        }
    }

    pub fn max_zoom(self) -> u8 {
        match self {
            Self::Osm | Self::OsmDark | Self::OsmLight => 19,
            Self::Amap | Self::AmapDark | Self::AmapLight | Self::AmapSat | Self::AmapLabel | Self::EsriSat => 18,
        }
    }

    pub fn is_jpeg(self) -> bool {
        matches!(self, Self::AmapSat | Self::EsriSat)
    }

    pub fn content_type(self) -> &'static str {
        if self.is_jpeg() { "image/jpeg" } else { "image/png" }
    }

    fn ext(self) -> &'static str {
        if self.is_jpeg() { "jpg" } else { "png" }
    }

    fn base_provider(self) -> Option<(Self, Tone)> {
        match self {
            Self::AmapDark => Some((Self::Amap, Tone::Dark)),
            Self::AmapLight => Some((Self::Amap, Tone::Light)),
            Self::OsmDark => Some((Self::Osm, Tone::Dark)),
            Self::OsmLight => Some((Self::Osm, Tone::Light)),
            _ => None,
        }
    }

    fn upstream_url(self, z: u8, x: u32, y: u32) -> String {
        let shard = ((x.wrapping_add(y)) & 3) + 1;
        match self {
            Self::Amap | Self::AmapDark | Self::AmapLight => format!(
                "https://webrd0{shard}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}"
            ),
            Self::AmapSat => format!(
                "https://webst0{shard}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}"
            ),
            Self::AmapLabel => format!(
                "https://webst0{shard}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}"
            ),
            Self::Osm | Self::OsmDark | Self::OsmLight => {
                format!("https://tile.openstreetmap.org/{z}/{x}/{y}.png")
            }
            Self::EsriSat => format!(
                "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"
            ),
        }
    }
}

#[derive(Clone, Copy)]
enum Tone {
    Dark,
    Light,
}

#[derive(Default)]
struct TileRamCache {
    map: HashMap<(TileProvider, u8, u32, u32), Arc<Vec<u8>>>,
    order: VecDeque<(TileProvider, u8, u32, u32)>,
}

impl TileRamCache {
    fn get(&self, key: &(TileProvider, u8, u32, u32)) -> Option<Arc<Vec<u8>>> {
        self.map.get(key).cloned()
    }

    fn put(&mut self, key: (TileProvider, u8, u32, u32), bytes: Arc<Vec<u8>>) {
        if self.map.contains_key(&key) {
            return;
        }
        while self.order.len() >= RAM_TILE_CAP {
            if let Some(old) = self.order.pop_front() {
                self.map.remove(&old);
            }
        }
        self.order.push_back(key);
        self.map.insert(key, bytes);
    }
}

fn ram_cache() -> &'static Mutex<TileRamCache> {
    static CACHE: OnceLock<Mutex<TileRamCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(TileRamCache::default()))
}

impl Core {
    /// Legacy OpenStreetMap tile route (`/map/{z}/{x}/{y}`).
    pub async fn map_tile(&self, z: u8, x: u32, y: u32) -> Result<Vec<u8>> {
        let (bytes, _) = self.map_tile_provider("osm", z, x, y).await?;
        Ok(bytes)
    }

    /// Fetch (or serve from RAM / SSD cache) one tile for the named provider.
    /// Returns `(image_bytes, mime_type)`.
    pub async fn map_tile_provider(
        &self,
        provider_name: &str,
        z: u8,
        x: u32,
        y: u32,
    ) -> Result<(Vec<u8>, &'static str)> {
        let provider = TileProvider::from_str(provider_name)
            .ok_or_else(|| CoreError::BadRequest(format!("Unknown map provider: {provider_name}")))?;
        if z > provider.max_zoom() || x >= 1 << z || y >= 1 << z {
            return Err(CoreError::BadRequest("No such map square".into()));
        }

        let key = (provider, z, x, y);
        if let Some(hit) = ram_cache().lock().unwrap().get(&key) {
            return Ok(((*hit).clone(), provider.content_type()));
        }

        let root = map_dir(&self.cache_dir());
        let bytes = fetch_or_render(&root, provider, z, x, y).await?;
        ram_cache().lock().unwrap().put(key, Arc::new(bytes.clone()));
        Ok((bytes, provider.content_type()))
    }
}

pub(crate) fn map_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join("map")
}

fn tile_path(root: &Path, provider: TileProvider, z: u8, x: u32, y: u32) -> PathBuf {
    // Keep legacy OSM layout (`map/{z}/{x}/{y}.png`) readable while scoping new providers.
    let ext = provider.ext();
    if provider == TileProvider::Osm {
        let scoped = root.join(format!("osm/{z}/{x}/{y}.{ext}"));
        if scoped.is_file() {
            return scoped;
        }
        let legacy = root.join(format!("{z}/{x}/{y}.{ext}"));
        if legacy.is_file() {
            return legacy;
        }
        return scoped;
    }
    root.join(format!("{}/{z}/{x}/{y}.{ext}", provider.dir_name()))
}

fn write_atomic(path: &Path, bytes: &[u8]) {
    let part = path.with_extension(format!("{}.part", uuid::Uuid::new_v4().simple()));
    if let Some(folder) = path.parent() {
        let saved = std::fs::create_dir_all(folder)
            .and_then(|()| std::fs::write(&part, bytes))
            .and_then(|()| std::fs::rename(&part, path));
        if saved.is_err() {
            let _ = std::fs::remove_file(&part);
        }
    }
}

fn read_fresh_disk(path: &Path) -> Option<Vec<u8>> {
    let age = std::fs::metadata(path).ok()?.modified().ok()?.elapsed().ok()?;
    if age < FRESH {
        std::fs::read(path).ok()
    } else {
        None
    }
}

async fn fetch_or_render(
    root: &Path,
    provider: TileProvider,
    z: u8,
    x: u32,
    y: u32,
) -> Result<Vec<u8>> {
    let path = tile_path(root, provider, z, x, y);
    if let Some(bytes) = read_fresh_disk(&path) {
        return Ok(bytes);
    }

    // Pre-tinted dark/light variants are rendered ONCE from the cached base tile so WebView2
    // blits pure rasters at 60/120fps with zero per-frame CSS filter re-rasterization!
    if let Some((base, tone)) = provider.base_provider() {
        let base_bytes = fetch_raw(root, base, z, x, y).await?;
        let tinted = tokio::task::spawn_blocking(move || tint_tile_png(&base_bytes, tone))
            .await
            .map_err(|e| CoreError::Internal(e.to_string()))?
            .unwrap_or_else(|_| Vec::new());
        if !tinted.is_empty() {
            write_atomic(&path, &tinted);
            return Ok(tinted);
        }
        return Err(CoreError::Internal("Could not tint map tile".into()));
    }

    fetch_raw(root, provider, z, x, y).await
}

async fn fetch_raw(
    root: &Path,
    provider: TileProvider,
    z: u8,
    x: u32,
    y: u32,
) -> Result<Vec<u8>> {
    let path = tile_path(root, provider, z, x, y);
    if let Some(bytes) = read_fresh_disk(&path) {
        return Ok(bytes);
    }
    let url = provider.upstream_url(z, x, y);
    fetch_with_fallback(&url, &path, provider.is_jpeg()).await
}

async fn fetch_with_fallback(url: &str, path: &Path, expect_jpeg: bool) -> Result<Vec<u8>> {
    match fetch(url, expect_jpeg).await {
        Ok(bytes) => {
            write_atomic(path, &bytes);
            Ok(bytes)
        }
        Err(e) => std::fs::read(path).map_err(|_| CoreError::Internal(format!("Map not reachable: {e}"))),
    }
}

async fn fetch(url: &str, expect_jpeg: bool) -> std::result::Result<Vec<u8>, String> {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    let client = CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("ShibaPix/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(6))
            .timeout(Duration::from_secs(15))
            .pool_max_idle_per_host(8)
            .build()
            .unwrap_or_default()
    });
    let _slot = SLOTS.acquire().await.map_err(|e| e.to_string())?;
    let reply = client
        .get(url)
        .send()
        .await
        .and_then(reqwest::Response::error_for_status)
        .map_err(|e| e.to_string())?;
    let bytes = reply.bytes().await.map_err(|e| e.to_string())?;
    let valid_magic = if expect_jpeg {
        bytes.starts_with(b"\xff\xd8\xff") || bytes.starts_with(b"\x89PNG")
    } else {
        bytes.starts_with(b"\x89PNG")
    };
    if !valid_magic {
        return Err("not a picture".into());
    }
    Ok(bytes.to_vec())
}

/// Apply ShibaPix dark or muted-light map palette ONCE in Rust (matching CSS
/// `invert(1) hue-rotate(180deg) saturate(0.38) brightness(0.84) contrast(0.92)` for dark,
/// and subtle desaturation for light) so WebView2 renders zero-filter native raster tiles.
fn tint_tile_png(raw: &[u8], tone: Tone) -> std::result::Result<Vec<u8>, String> {
    let img = image::load_from_memory(raw).map_err(|e| e.to_string())?;
    let mut rgb: RgbImage = img.to_rgb8();
    match tone {
        Tone::Dark => {
            for px in rgb.pixels_mut() {
                // 1. Invert
                let r = 1.0 - px[0] as f32 / 255.0;
                let g = 1.0 - px[1] as f32 / 255.0;
                let b = 1.0 - px[2] as f32 / 255.0;
                // 2. Hue-rotate 180deg (standard W3C SVG feColorMatrix for 180°)
                let hr = -0.574 * r + 1.430 * g + 0.144 * b;
                let hg = 0.426 * r + 0.430 * g + 0.144 * b;
                let hb = 0.426 * r + 1.430 * g - 0.856 * b;
                // 3. Saturate(0.40)
                let luma = 0.2126 * hr + 0.7152 * hg + 0.0722 * hb;
                let s = 0.40;
                let sr = luma + (hr - luma) * s;
                let sg = luma + (hg - luma) * s;
                let sb = luma + (hb - luma) * s;
                // 4. Brightness(0.84) + Contrast(0.94) with dark charcoal floor
                let adj = |v: f32| -> u8 {
                    let b_v = v.clamp(0.0, 1.0) * 0.84;
                    let c_v = (b_v - 0.5) * 0.94 + 0.5;
                    (c_v.clamp(0.0, 1.0) * 255.0).round() as u8
                };
                px[0] = adj(sr);
                px[1] = adj(sg);
                px[2] = adj(sb);
            }
        }
        Tone::Light => {
            for px in rgb.pixels_mut() {
                let r = px[0] as f32 / 255.0;
                let g = px[1] as f32 / 255.0;
                let b = px[2] as f32 / 255.0;
                let luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
                let s = 0.48;
                let adj = |v: f32| -> u8 {
                    let sv = luma + (v - luma) * s;
                    let bv = (sv * 1.03 - 0.5) * 0.94 + 0.5;
                    (bv.clamp(0.0, 1.0) * 255.0).round() as u8
                };
                px[0] = adj(r);
                px[1] = adj(g);
                px[2] = adj(b);
            }
        }
    }
    let mut out = Cursor::new(Vec::with_capacity(raw.len()));
    rgb.write_to(&mut out, ImageFormat::Png).map_err(|e| e.to_string())?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    use axum::http::{HeaderMap, StatusCode, header};

    use super::*;

    async fn tile_from_server(server: &str, dir: &Path, z: u8, x: u32, y: u32) -> Result<Vec<u8>> {
        if z > TileProvider::Osm.max_zoom() || x >= 1 << z || y >= 1 << z {
            return Err(CoreError::BadRequest("No such map square".into()));
        }
        let path = dir.join(format!("{z}/{x}/{y}.png"));
        if let Some(bytes) = read_fresh_disk(&path) {
            return Ok(bytes);
        }
        fetch_with_fallback(&format!("{server}/{z}/{x}/{y}.png"), &path, false).await
    }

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
            assert_eq!(tile_from_server(&server, dir.path(), 3, 6, 3).await.unwrap(), b"\x89PNG map");
        }
        assert_eq!(asked.load(Ordering::SeqCst), 1, "the second one comes from the cache");

        // Too old, but the server refuses: still shown.
        let file = std::fs::File::options().write(true).open(dir.path().join("3/6/3.png")).unwrap();
        file.set_modified(std::time::SystemTime::now() - 2 * FRESH).unwrap();
        assert_eq!(tile_from_server(&server, dir.path(), 3, 6, 3).await.unwrap(), b"\x89PNG map");
        assert_eq!(asked.load(Ordering::SeqCst), 2);

        assert!(tile_from_server(&server, dir.path(), 3, 1, 1).await.is_err(), "an error page is not a map");
        assert!(tile_from_server(&server, dir.path(), 3, 8, 0).await.is_err());
        assert_eq!(asked.load(Ordering::SeqCst), 3);
    }

    #[test]
    fn tints_tile_without_css_filter() {
        let mut img = RgbImage::from_pixel(4, 4, image::Rgb([240, 240, 240]));
        img.put_pixel(0, 0, image::Rgb([150, 200, 240])); // water blue
        let mut raw = Cursor::new(Vec::new());
        img.write_to(&mut raw, ImageFormat::Png).unwrap();
        let dark = tint_tile_png(raw.get_ref(), Tone::Dark).unwrap();
        assert!(dark.starts_with(b"\x89PNG"));
        let decoded = image::load_from_memory(&dark).unwrap().to_rgb8();
        // Bright white land becomes dark charcoal
        assert!(decoded.get_pixel(2, 2)[0] < 60);
        // Blue water stays bluish (B > R) after invert + 180deg hue rotate
        let water = decoded.get_pixel(0, 0);
        assert!(water[2] >= water[0], "water pixel should remain cool blue: {water:?}");
    }
}

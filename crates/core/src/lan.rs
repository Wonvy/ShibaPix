//! Access for phones on the same network. Off until the user turns it on; every start makes a new random
//! key, handed out as a QR code or in exchange for the optional password, and stopping cuts off all
//! devices. Phones can read the library and, if the user allows it, add files to one folder.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::path::Path as FsPath;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use axum::body::Body;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString, rand_core::OsRng};
use argon2::Argon2;
use axum::extract::{ConnectInfo, DefaultBodyLimit, Path, Query, Request, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use serde::{Deserialize, Serialize};
use shibapix_store::MediaFilter;
use tokio::net::TcpListener;
use tokio::sync::oneshot;
use tower::ServiceExt;
use tower_http::compression::CompressionLayer;
use tower_http::services::ServeFile;

use crate::lan_upload::{self, UploadStatus, Uploads};
use crate::{Core, CoreError, Event, Result};

const PREFERRED_PORT: u16 = 8688;
const COOKIE: &str = "shibapix";
const PAGE: &str = include_str!("lan.html");
const MAP_JS: &str = include_str!("lan_map.js");
const LOCKED: &str = include_str!("lan_locked.html");
const CSP: &str = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; \
                   img-src 'self' data:; frame-ancestors 'none'; form-action 'none'; base-uri 'none'";
/// A device counts as connected this long after its last request.
const RECENT: Duration = Duration::from_secs(120);
const PASSWORD_KEY: &str = "lan_password";
const MIN_PASSWORD_CHARS: usize = 6;
/// Wrong passwords a device may enter before it has to wait, longer each time.
const FREE_TRIES: u32 = 5;

type Clients = Arc<Mutex<HashMap<IpAddr, Instant>>>;

pub(crate) struct LanServer {
    port: u16,
    key: Arc<Mutex<String>>,
    active: Arc<AtomicBool>,
    clients: Clients,
    _stop: oneshot::Sender<()>,
}

impl Drop for LanServer {
    fn drop(&mut self) {
        // Connections that are still open must be refused as well, not only new ones.
        self.active.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Serialize)]
pub struct LanAddress {
    pub interface: String,
    pub ip: String,
    pub url: String,
    /// The address without the key, for signing in with the password.
    pub login_url: String,
    /// One string of `0` and `1` per row of the QR code.
    pub qr: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct LanStatus {
    pub running: bool,
    /// Most likely reachable address first.
    pub addresses: Vec<LanAddress>,
    pub devices: usize,
    /// Set when devices can also sign in with a password at `login_url`.
    pub password_set: bool,
    pub upload: UploadStatus,
}

pub(crate) struct Shared {
    pub(crate) core: Arc<Core>,
    key: Arc<Mutex<String>>,
    active: Arc<AtomicBool>,
    clients: Clients,
    /// Failed sign-ins per device, and until when it is locked out. Also makes guesses wait in line.
    guesses: tokio::sync::Mutex<HashMap<IpAddr, (u32, Instant)>>,
    pub(crate) uploads: Uploads,
}

pub(crate) type App = State<Arc<Shared>>;

impl Core {
    pub async fn lan_start(self: &Arc<Self>) -> Result<LanStatus> {
        self.lan_start_on(Ipv4Addr::UNSPECIFIED).await
    }

    /// Tests listen on loopback only, which keeps firewalls out of the picture.
    pub async fn lan_start_on(self: &Arc<Self>, listen: Ipv4Addr) -> Result<LanStatus> {
        if self.lan.lock().unwrap().is_none() {
            let listener = bind(listen).await?;
            let port = listener.local_addr()?.port();
            let (stop, stopped) = oneshot::channel::<()>();
            let server = LanServer {
                port,
                key: Arc::new(Mutex::new(new_key())),
                active: Arc::new(AtomicBool::new(true)),
                clients: Clients::default(),
                _stop: stop,
            };
            let app = router(Arc::new(Shared {
                core: Arc::clone(self),
                key: Arc::clone(&server.key),
                active: Arc::clone(&server.active),
                clients: Arc::clone(&server.clients),
                guesses: Default::default(),
                uploads: Uploads::default(),
            }));
            self.clean_up_uploads();
            tokio::spawn(async move {
                let service = app.into_make_service_with_connect_info::<SocketAddr>();
                let shutdown = async move {
                    let _ = stopped.await;
                };
                if let Err(e) = axum::serve(listener, service).with_graceful_shutdown(shutdown).await {
                    tracing::warn!("phone access stopped: {e}");
                }
            });
            // A second start that raced this one drops the older server, which stops it.
            *self.lan.lock().unwrap() = Some(server);
        }
        self.lan_status()
    }

    pub fn lan_stop(&self) {
        self.lan.lock().unwrap().take();
    }

    fn lan_password_hash(&self) -> Option<String> {
        let settings = self.reader.lock().unwrap().get_settings().ok()?;
        settings.get(PASSWORD_KEY)?.as_str().filter(|h| !h.is_empty()).map(String::from)
    }

    /// Only a salted hash is stored. An empty password turns password sign-in off.
    pub fn lan_set_password(&self, password: &str) -> Result<()> {
        let hash = if password.is_empty() {
            String::new()
        } else if password.chars().count() < MIN_PASSWORD_CHARS {
            return Err(CoreError::BadRequest(format!("The password needs at least {MIN_PASSWORD_CHARS} characters")));
        } else {
            Argon2::default()
                .hash_password(password.as_bytes(), &SaltString::generate(&mut OsRng))
                .map_err(|e| CoreError::Internal(e.to_string()))?
                .to_string()
        };
        self.store.lock().unwrap().set_setting(PASSWORD_KEY, &hash.into())?;
        // Whoever signed in with the old password has to sign in again.
        if let Some(server) = self.lan.lock().unwrap().as_ref() {
            *server.key.lock().unwrap() = new_key();
            server.clients.lock().unwrap().clear();
        }
        Ok(())
    }

    pub fn lan_status(&self) -> Result<LanStatus> {
        let password_set = self.lan_password_hash().is_some();
        let upload = self.lan_upload_status();
        let guard = self.lan.lock().unwrap();
        let Some(server) = guard.as_ref() else {
            return Ok(LanStatus { running: false, addresses: Vec::new(), devices: 0, password_set, upload });
        };
        let key = server.key.lock().unwrap().clone();
        let addresses = local_addresses()?
            .into_iter()
            .map(|(interface, ip)| {
                let login_url = format!("http://{ip}:{}", server.port);
                let url = format!("{login_url}/?k={key}");
                let qr = qr_rows(&url)?;
                Ok(LanAddress { interface, ip: ip.to_string(), url, login_url, qr })
            })
            .collect::<Result<Vec<_>>>()?;
        let mut clients = server.clients.lock().unwrap();
        clients.retain(|_, seen| seen.elapsed() < RECENT);
        Ok(LanStatus { running: true, addresses, devices: clients.len(), password_set, upload })
    }
}

fn new_key() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// The usual port, so that a bookmarked address keeps working; any free one if another program has it.
async fn bind(listen: Ipv4Addr) -> Result<TcpListener> {
    for _ in 0..5 {
        if let Ok(listener) = TcpListener::bind((listen, PREFERRED_PORT)).await {
            return Ok(listener);
        }
        // Just turned off and on again: the old listener may need a moment to let go.
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    Ok(TcpListener::bind((listen, 0)).await?)
}

fn qr_rows(text: &str) -> Result<Vec<String>> {
    let code = qrcode::QrCode::new(text).map_err(|e| CoreError::Internal(e.to_string()))?;
    let dots = code.to_colors();
    Ok(dots
        .chunks(code.width())
        .map(|row| row.iter().map(|c| if *c == qrcode::Color::Dark { '1' } else { '0' }).collect())
        .collect())
}

/// Home networks first; VPN tunnels and virtual machine adapters, which phones cannot reach, last.
fn address_rank(interface: &str, ip: Ipv4Addr) -> u8 {
    const VIRTUAL: [&str; 14] = [
        "vethernet", "virtualbox", "vmware", "vmnet", "docker", "br-", "veth", "wsl", "tun", "tap", "utun",
        "wintun", "zerotier", "tailscale",
    ];
    let name = interface.to_lowercase();
    if VIRTUAL.iter().any(|v| name.starts_with(v) || (v.len() > 4 && name.contains(v))) {
        return 9;
    }
    match ip.octets() {
        [192, 168, ..] => 0,
        [10, ..] => 1,
        [172, 16..=31, ..] => 2,
        _ => 5,
    }
}

fn local_addresses() -> Result<Vec<(String, Ipv4Addr)>> {
    let mut found: Vec<(String, Ipv4Addr)> = if_addrs::get_if_addrs()?
        .into_iter()
        .filter_map(|i| match i.addr.ip() {
            IpAddr::V4(ip) if !ip.is_loopback() && !ip.is_link_local() => Some((i.name, ip)),
            _ => None,
        })
        .collect();
    found.sort_by_key(|(name, ip)| (address_rank(name, *ip), *ip));
    Ok(found)
}

fn router(shared: Arc<Shared>) -> axum::Router {
    axum::Router::new()
        .route("/api/library", get(library))
        .route("/api/albums", get(albums))
        .route("/api/geo", get(geo))
        .route(
            "/lan_map.js",
            get(|| async { ([(header::CONTENT_TYPE, "application/javascript; charset=utf-8")], MAP_JS) }),
        )
        .layer(CompressionLayer::new())
        .route("/", get(|| async { ([(header::CONTENT_TYPE, "text/html; charset=utf-8")], PAGE) }))
        .route("/api/info", get(info))
        .route("/login", post(login).layer(DefaultBodyLimit::max(1024)))
        .route("/mark", post(mark))
        .route("/live/{id}", get(live))
        .route("/upload", post(lan_upload::upload))
        .route("/thumb/{id}", get(thumb))
        .route("/media/{id}", get(media))
        .route("/download/{id}", get(download))
        .route("/map/{provider}/{z}/{x}/{y}", get(map_tile))
        .layer(middleware::from_fn_with_state(Arc::clone(&shared), guard))
        .with_state(shared)
}

pub(crate) fn same_key(given: &str, key: &str) -> bool {
    given.len() == key.len() && given.bytes().zip(key.bytes()).fold(0, |diff, (a, b)| diff | (a ^ b)) == 0
}

/// Every request needs the key: first from the QR code's address, then from the cookie it is swapped for.
async fn guard(
    State(app): App,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    request: Request,
    next: Next,
) -> Response {
    let active = app.active.load(Ordering::SeqCst);
    let key = app.key.lock().unwrap().clone();
    let from_link = (request.uri().path() == "/")
        .then(|| request.uri().query()?.split('&').find_map(|kv| kv.strip_prefix("k=")))
        .flatten();
    let mut response = if active && from_link.is_some_and(|k| same_key(k, &key)) {
        // Not kept in the address bar, the history or a shared link.
        let headers = [(header::LOCATION, "/".to_string()), (header::SET_COOKIE, session_cookie(&key))];
        (StatusCode::SEE_OTHER, headers).into_response()
    } else if active && request.uri().path() == "/login" {
        next.run(request).await
    } else if active && cookie_key(request.headers()).is_some_and(|k| same_key(k, &key)) {
        app.clients.lock().unwrap().insert(peer.ip(), Instant::now());
        next.run(request).await
    } else {
        let mode = if active && app.core.lan_password_hash().is_some() { "login" } else { "scan" };
        let page = LOCKED.replace("{{mode}}", mode);
        (StatusCode::UNAUTHORIZED, [(header::CONTENT_TYPE, "text/html; charset=utf-8")], page).into_response()
    };
    let headers = response.headers_mut();
    headers.insert(header::X_CONTENT_TYPE_OPTIONS, HeaderValue::from_static("nosniff"));
    headers.insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(CSP));
    headers.entry(header::CACHE_CONTROL).or_insert(HeaderValue::from_static("no-store"));
    response
}

fn session_cookie(key: &str) -> String {
    format!("{COOKIE}={key}; HttpOnly; SameSite=Lax; Path=/")
}

/// Other websites cannot send this header, so they cannot act in the name of a signed-in phone.
pub(crate) fn from_own_page(headers: &HeaderMap) -> bool {
    headers.contains_key("x-shibapix")
}

/// How long a device has to wait after its `failed`th wrong password in a row.
fn lockout(failed: u32) -> Duration {
    match failed.checked_sub(FREE_TRIES) {
        None => Duration::ZERO,
        Some(n) => Duration::from_secs((30 << n.min(5)).min(900)),
    }
}

async fn login(
    State(app): App,
    ConnectInfo(peer): ConnectInfo<SocketAddr>,
    headers: HeaderMap,
    password: String,
) -> Response {
    let Some(hash) = app.core.lan_password_hash() else {
        return StatusCode::NOT_FOUND.into_response();
    };
    if !from_own_page(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    // Held while checking: one guess at a time, however many are sent at once.
    let mut guesses = app.guesses.lock().await;
    let (failed, until) = guesses.get(&peer.ip()).copied().unwrap_or((0, Instant::now()));
    let wait = until.saturating_duration_since(Instant::now());
    if !wait.is_zero() {
        let seconds = (wait.as_secs() + 1).to_string();
        return (StatusCode::TOO_MANY_REQUESTS, [(header::RETRY_AFTER, seconds)]).into_response();
    }
    let correct = tokio::task::spawn_blocking(move || {
        PasswordHash::new(&hash).is_ok_and(|h| Argon2::default().verify_password(password.as_bytes(), &h).is_ok())
    })
    .await
    .unwrap_or(false);
    if correct {
        guesses.remove(&peer.ip());
        let key = app.key.lock().unwrap().clone();
        (StatusCode::NO_CONTENT, [(header::SET_COOKIE, session_cookie(&key))]).into_response()
    } else {
        guesses.insert(peer.ip(), (failed + 1, Instant::now() + lockout(failed + 1)));
        StatusCode::UNAUTHORIZED.into_response()
    }
}

async fn info(State(app): App) -> Response {
    axum::Json(serde_json::json!({ "upload": app.core.lan_upload_dir().is_some() })).into_response()
}

fn cookie_key(headers: &HeaderMap) -> Option<&str> {
    headers
        .get_all(header::COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .flat_map(|v| v.split(';'))
        .find_map(|kv| kv.trim().strip_prefix(COOKIE)?.strip_prefix('='))
}

#[derive(Deserialize)]
struct LibraryQuery {
    #[serde(default)]
    show: String,
    album: Option<String>,
}

pub(crate) fn failed(e: impl std::fmt::Display) -> Response {
    tracing::debug!("phone access: {e}");
    StatusCode::NOT_FOUND.into_response()
}

pub(crate) async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(f).await.map_err(|e| CoreError::Internal(e.to_string()))?
}

async fn library(State(app): App, Query(q): Query<LibraryQuery>) -> Response {
    let filter = MediaFilter {
        media_type: matches!(q.show.as_str(), "image" | "video" | "audio").then(|| q.show.clone()),
        favorites_only: (q.show == "favorite").then_some(true),
        album_id: q.album.filter(|a| !a.is_empty()),
        ..Default::default()
    };
    let reader = Arc::clone(&app.core.reader);
    match blocking(move || Ok(reader.lock().unwrap().list_media_compact(&filter)?)).await {
        Ok(rows) => ([(header::CONTENT_TYPE, "application/json")], rows).into_response(),
        Err(e) => failed(e),
    }
}

async fn albums(State(app): App) -> Response {
    let reader = Arc::clone(&app.core.reader);
    let list = blocking(move || {
        let albums = reader.lock().unwrap().list_albums()?;
        let slim: Vec<_> = albums.iter().map(|a| serde_json::json!([a.id, a.name, a.item_count])).collect();
        Ok(serde_json::to_string(&slim)?)
    });
    match list.await {
        Ok(json) => ([(header::CONTENT_TYPE, "application/json")], json).into_response(),
        Err(e) => failed(e),
    }
}

async fn geo(State(app): App) -> Response {
    let reader = Arc::clone(&app.core.reader);
    let list = blocking(move || {
        let pts = reader.lock().unwrap().list_geo_points(None)?;
        let slim: Vec<_> = pts
            .iter()
            .map(|p| {
                let kind: u8 = match p.media_type.as_str() {
                    "video" => 1,
                    "audio" => 2,
                    _ => 0,
                };
                serde_json::json!([
                    p.id,
                    p.file_name,
                    kind,
                    p.taken_at,
                    p.gps_lat,
                    p.gps_lon,
                    p.location_name,
                    p.width,
                    p.height,
                    if p.is_favorite { 1 } else { 0 }
                ])
            })
            .collect();
        Ok(serde_json::to_string(&slim)?)
    });
    match list.await {
        Ok(json) => ([(header::CONTENT_TYPE, "application/json")], json).into_response(),
        Err(e) => failed(e),
    }
}

async fn map_tile(
    State(app): App,
    Path((provider, z, x, y)): Path<(String, u8, u32, u32)>,
) -> Response {
    match app.core.map_tile_provider(&provider, z, x, y).await {
        Ok((bytes, mime)) => {
            let headers = [
                (header::CONTENT_TYPE, mime),
                (header::CACHE_CONTROL, "private, max-age=604800, immutable"),
            ];
            (headers, bytes).into_response()
        }
        Err(CoreError::BadRequest(msg)) => failed(msg),
        Err(e) => {
            tracing::debug!("phone access map tile: {e}");
            StatusCode::BAD_GATEWAY.into_response()
        }
    }
}

/// Ids become part of cache file names, so nothing that could leave the folder may pass.
fn valid_id(id: &str) -> bool {
    !id.is_empty() && id.len() <= 128 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

#[derive(Deserialize)]
struct ThumbQuery {
    #[serde(default)]
    size: String,
}

async fn thumb(State(app): App, Path(id): Path<String>, Query(q): Query<ThumbQuery>) -> Response {
    if !valid_id(&id) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let core = Arc::clone(&app.core);
    match blocking(move || core.resolve_thumbnail_bytes(&id, &q.size)).await {
        Ok(bytes) => {
            let headers = [(header::CONTENT_TYPE, "image/jpeg"), (header::CACHE_CONTROL, "private, max-age=86400")];
            (headers, bytes.as_ref().clone()).into_response()
        }
        Err(e) => failed(e),
    }
}

async fn media(State(app): App, Path(id): Path<String>, request: Request) -> Response {
    let core = Arc::clone(&app.core);
    let converted = request.uri().query().is_some_and(|q| q.split('&').any(|kv| kv == "converted"));
    match blocking(move || core.resolve_media_file_with(&id, converted)).await {
        Ok((path, mime)) => serve(&path, &mime, request).await,
        Err(e) => failed(e),
    }
}

/// The clip of a Live Photo.
async fn live(State(app): App, Path(id): Path<String>, request: Request) -> Response {
    let core = Arc::clone(&app.core);
    let converted = request
        .uri()
        .query()
        .is_some_and(|q| q.split('&').any(|kv| kv == "converted" || kv.starts_with("converted=")));
    match blocking(move || core.resolve_live_clip(&id, converted)).await {
        Ok(path) => serve(&path, Core::live_clip_mime(&path), request).await,
        Err(e) => failed(e),
    }
}

#[derive(Deserialize)]
struct Mark {
    id: String,
    favorite: Option<bool>,
    rating: Option<i64>,
}

/// The heart and the stars are all a phone can change in the library.
async fn mark(State(app): App, Query(q): Query<Mark>, headers: HeaderMap) -> Response {
    if !from_own_page(&headers) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let core = Arc::clone(&app.core);
    let done = blocking(move || {
        let ids = [q.id];
        let store = core.store.lock().unwrap();
        let mut changed = 0;
        if let Some(favorite) = q.favorite {
            changed += store.set_favorite(&ids, favorite)?;
        }
        if let Some(rating) = q.rating {
            changed += store.set_rating(&ids, rating)?;
        }
        drop(store);
        core.emit(Event::LibraryChanged);
        Ok(changed)
    });
    match done.await {
        Ok(0) => StatusCode::NOT_FOUND.into_response(),
        Ok(_) => StatusCode::NO_CONTENT.into_response(),
        Err(e) => failed(e),
    }
}

/// The untouched original, also for formats that are shown as a converted preview.
async fn download(State(app): App, Path(id): Path<String>, request: Request) -> Response {
    let reader = Arc::clone(&app.core.reader);
    match blocking(move || Ok(reader.lock().unwrap().get_media(&id)?)).await {
        Ok(item) => {
            let mut response = serve(FsPath::new(&item.abs_path), &item.mime_type, request).await;
            let name = format!("attachment; filename*=UTF-8''{}", percent_encode(&item.file_name));
            if let Ok(value) = HeaderValue::from_str(&name) {
                response.headers_mut().insert(header::CONTENT_DISPOSITION, value);
            }
            response
        }
        Err(e) => failed(e),
    }
}

/// Streams from disk and answers range requests, which phones need to play and seek videos.
async fn serve(path: &FsPath, mime: &str, request: Request) -> Response {
    let mut response = match ServeFile::new(path).oneshot(request).await {
        Ok(r) => r.map(Body::new),
        Err(never) => match never {},
    };
    if response.status().is_success() {
        let mime = HeaderValue::from_str(mime).unwrap_or(HeaderValue::from_static("application/octet-stream"));
        response.headers_mut().insert(header::CONTENT_TYPE, mime);
    }
    response.headers_mut().insert(header::CACHE_CONTROL, HeaderValue::from_static("private, max-age=3600"));
    response
}

fn percent_encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' => (b as char).to_string(),
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn prefers_addresses_a_phone_can_reach() {
        let rank = |name: &str, ip: [u8; 4]| address_rank(name, ip.into());
        let wifi = rank("WLAN", [192, 168, 1, 5]);
        assert!(wifi < rank("vEthernet (WSL)", [192, 168, 1, 5]));
        assert!(wifi < rank("VMware Network Adapter VMnet8", [192, 168, 80, 1]));
        assert!(wifi < rank("Clash", [198, 18, 0, 1]));
        assert!(wifi < rank("以太网", [10, 0, 0, 5]));
        assert!(rank("以太网", [10, 0, 0, 5]) < rank("tun0", [10, 8, 0, 2]));
    }

    #[test]
    fn guessing_gets_slower() {
        assert_eq!(lockout(4), Duration::ZERO);
        assert_eq!(lockout(5), Duration::from_secs(30));
        assert_eq!(lockout(6), Duration::from_secs(60));
        assert_eq!(lockout(4_000), Duration::from_secs(900));
    }

    #[test]
    fn qr_code_is_square() {
        let rows = qr_rows("http://192.168.1.5:8688/?k=0123456789abcdef0123456789abcdef").unwrap();
        assert!(rows.len() >= 21 && rows.iter().all(|r| r.len() == rows.len()));
    }

    #[test]
    fn ids_cannot_leave_the_cache() {
        assert!(valid_id("3f2a-9b_C"));
        for bad in ["", "..", "../x", "a/b", "a\\b", "a.b"] {
            assert!(!valid_id(bad), "{bad}");
        }
    }
}

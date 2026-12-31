//! Lets other programs on this computer ask about the library, over HTTP on 127.0.0.1. Off until the user
//! turns it on. Every start makes a new token and writes it, with the address, to a file only this user
//! can read; `mcp.rs` and scripts find both there.

use std::net::Ipv4Addr;
use std::path::{Path as FsPath, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicI64, Ordering};

use axum::extract::{DefaultBodyLimit, Path, Request, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

use crate::lan::same_key;
use crate::{Core, CoreError, Result, ai};

const PREFERRED_PORT: u16 = 8689;
const ENABLED_KEY: &str = "ai_access";
const DETAILS_KEY: &str = "ai_share_details";
const CHANGES_KEY: &str = "ai_allow_changes";
const EXPORT_DIR_KEY: &str = "ai_export_dir";
const ACCESS_FILE: &str = "ai-access.json";

pub(crate) struct LocalServer {
    url: String,
    active: Arc<AtomicBool>,
    last_used: Arc<AtomicI64>,
    file: PathBuf,
    _stop: oneshot::Sender<()>,
}

impl Drop for LocalServer {
    fn drop(&mut self) {
        // Connections that are still open must be refused as well, not only new ones.
        self.active.store(false, Ordering::SeqCst);
        let _ = std::fs::remove_file(&self.file);
    }
}

/// What the file says.
#[derive(Debug, Serialize, Deserialize)]
pub struct Access {
    pub url: String,
    pub token: String,
}

pub fn access_file(data_dir: &FsPath) -> PathBuf {
    data_dir.join(ACCESS_FILE)
}

#[derive(Debug, Serialize)]
pub struct AiStatus {
    pub enabled: bool,
    pub running: bool,
    pub share_details: bool,
    /// Whether they may export, import and add to albums.
    pub allow_changes: bool,
    pub export_dir: Option<String>,
    pub import_dir: Option<String>,
    pub url: Option<String>,
    pub access_file: String,
    /// The program an assistant has to start, with the argument `mcp`.
    pub command: String,
    /// Unix seconds, since the last start of the app.
    pub last_used: Option<i64>,
}

/// What the user changes; everything left out stays.
#[derive(Debug, Default, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct AiChange {
    pub enabled: Option<bool>,
    pub share_details: Option<bool>,
    pub allow_changes: Option<bool>,
    pub export_dir: Option<String>,
    pub import_dir: Option<String>,
}

struct Shared {
    core: Arc<Core>,
    token: String,
    /// What a browser would send for this address, and not for a name that only points here.
    hosts: [String; 2],
    active: Arc<AtomicBool>,
    last_used: Arc<AtomicI64>,
}

type App = State<Arc<Shared>>;

fn write_private(path: &FsPath, text: &str) -> std::io::Result<()> {
    use std::io::Write;
    // Anew, since an existing file would keep its permissions.
    let _ = std::fs::remove_file(path);
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    options.open(path)?.write_all(text.as_bytes())
}

/// An installed AppImage runs from a folder that is gone afterwards.
fn own_program() -> String {
    let appimage = std::env::var_os("APPIMAGE").map(PathBuf::from);
    appimage.or_else(|| std::env::current_exe().ok()).unwrap_or_default().to_string_lossy().into_owned()
}

impl Core {
    fn ai_setting(&self, key: &str) -> bool {
        let settings = self.reader.lock().unwrap().get_settings().unwrap_or_default();
        settings.get(key).and_then(|v| v.as_bool()).unwrap_or(false)
    }

    /// Whether names of people and places may be told.
    pub(crate) fn shares_details(&self) -> bool {
        self.ai_setting(DETAILS_KEY)
    }

    pub(crate) fn ai_may_change(&self) -> bool {
        self.ai_setting(CHANGES_KEY)
    }

    /// Every export of an assistant gets a new folder in here.
    pub(crate) fn ai_export_dir(&self) -> Result<PathBuf> {
        let settings = self.reader.lock().unwrap().get_settings()?;
        if let Some(dir) = settings.get(EXPORT_DIR_KEY).and_then(|v| v.as_str()) {
            return Ok(dir.into());
        }
        let home = std::env::home_dir().filter(|h| h.is_absolute());
        let home = home.ok_or_else(|| CoreError::BadRequest("choose an export folder under Settings > AI access".into()))?;
        let videos = ["Videos", "Movies"].map(|name| home.join(name)).into_iter().find(|dir| dir.is_dir());
        Ok(videos.unwrap_or(home).join("ShibaPix"))
    }

    pub fn ai_status(&self) -> Result<AiStatus> {
        let (enabled, share_details) = (self.ai_setting(ENABLED_KEY), self.shares_details());
        let allow_changes = self.ai_may_change();
        let export_dir = self.ai_export_dir().ok().map(|d| d.to_string_lossy().into_owned());
        let import_dir = self.import_dir();
        let guard = self.local_api.lock().unwrap();
        let server = guard.as_ref();
        Ok(AiStatus {
            enabled,
            running: server.is_some(),
            share_details,
            allow_changes,
            export_dir,
            import_dir,
            url: server.map(|s| s.url.clone()),
            access_file: access_file(&self.data_dir).to_string_lossy().into_owned(),
            command: own_program(),
            last_used: server.map(|s| s.last_used.load(Ordering::Relaxed)).filter(|t| *t > 0),
        })
    }

    pub async fn ai_set(self: &Arc<Self>, change: AiChange) -> Result<AiStatus> {
        if let Some(dir) = &change.export_dir {
            if !FsPath::new(dir).is_dir() || !FsPath::new(dir).is_absolute() {
                return Err(CoreError::BadRequest(format!("Folder not found: {dir}")));
            }
            self.store.lock().unwrap().set_setting(EXPORT_DIR_KEY, &json!(dir))?;
        }
        if let Some(dir) = &change.import_dir {
            self.set_import_dir(dir)?;
        }
        for (key, on) in [(DETAILS_KEY, change.share_details), (CHANGES_KEY, change.allow_changes)] {
            if let Some(on) = on {
                self.store.lock().unwrap().set_setting(key, &json!(on))?;
            }
        }
        if let Some(on) = change.enabled {
            if on {
                self.start_local_api().await?;
            } else {
                self.local_api.lock().unwrap().take();
            }
            self.store.lock().unwrap().set_setting(ENABLED_KEY, &json!(on))?;
        }
        self.ai_status()
    }

    /// Starts again if it was on when the app was closed.
    pub(crate) fn resume_local_api(self: &Arc<Self>) {
        // Left behind if the app was killed.
        let _ = std::fs::remove_file(access_file(&self.data_dir));
        if !self.ai_setting(ENABLED_KEY) {
            return;
        }
        let core = Arc::clone(self);
        tokio::spawn(async move {
            if let Err(e) = core.start_local_api().await {
                tracing::warn!("access for AI assistants could not start: {e}");
            }
        });
    }

    async fn start_local_api(self: &Arc<Self>) -> Result<()> {
        if self.local_api.lock().unwrap().is_some() {
            return Ok(());
        }
        let listener = match TcpListener::bind((Ipv4Addr::LOCALHOST, PREFERRED_PORT)).await {
            Ok(listener) => listener,
            Err(_) => TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await?,
        };
        let port = listener.local_addr()?.port();
        let token = uuid::Uuid::new_v4().simple().to_string();
        let url = format!("http://127.0.0.1:{port}");
        let (stop, stopped) = oneshot::channel::<()>();
        let (active, last_used) = (Arc::new(AtomicBool::new(true)), Arc::new(AtomicI64::new(0)));
        let app = router(Arc::new(Shared {
            core: Arc::clone(self),
            token: token.clone(),
            hosts: [format!("127.0.0.1:{port}"), format!("localhost:{port}")],
            active: Arc::clone(&active),
            last_used: Arc::clone(&last_used),
        }));
        let file = access_file(&self.data_dir);
        {
            let mut current = self.local_api.lock().unwrap();
            if current.is_some() {
                return Ok(()); // another start was faster
            }
            write_private(&file, &serde_json::to_string_pretty(&Access { url: url.clone(), token })?)?;
            *current = Some(LocalServer { url, active, last_used, file, _stop: stop });
        }
        tokio::spawn(async move {
            let shutdown = async move {
                let _ = stopped.await;
            };
            if let Err(e) = axum::serve(listener, app).with_graceful_shutdown(shutdown).await {
                tracing::warn!("access for AI assistants stopped: {e}");
            }
        });
        Ok(())
    }
}

fn router(shared: Arc<Shared>) -> axum::Router {
    axum::Router::new()
        .route("/v1/tools", get(list_tools))
        .route("/v1/tools/{name}", post(call_tool).layer(DefaultBodyLimit::max(1024 * 1024)))
        .layer(middleware::from_fn_with_state(Arc::clone(&shared), guard))
        .with_state(shared)
}

fn problem(status: StatusCode, message: &str) -> Response {
    (status, axum::Json(json!({ "error": message }))).into_response()
}

fn has_token(headers: &HeaderMap, token: &str) -> bool {
    let given = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok());
    given.and_then(|v| v.strip_prefix("Bearer ")).is_some_and(|k| same_key(k, token))
}

async fn guard(State(app): App, request: Request, next: Next) -> Response {
    let host = request.headers().get(header::HOST).and_then(|v| v.to_str().ok());
    if !app.active.load(Ordering::SeqCst) || !host.is_some_and(|h| app.hosts.iter().any(|own| own == h)) {
        return problem(StatusCode::FORBIDDEN, "not available");
    }
    if !has_token(request.headers(), &app.token) {
        return problem(StatusCode::UNAUTHORIZED, "send the token from ai-access.json as 'Authorization: Bearer ...'");
    }
    app.last_used.store(chrono::Utc::now().timestamp(), Ordering::Relaxed);
    next.run(request).await
}

async fn list_tools() -> Response {
    let list: Vec<_> = ai::tools()
        .into_iter()
        .map(|t| json!({ "name": t.name, "description": t.description, "arguments": t.schema }))
        .collect();
    axum::Json(json!({ "tools": list })).into_response()
}

async fn call_tool(State(app): App, Path(name): Path<String>, body: String) -> Response {
    let args: Value = match body.trim() {
        "" => json!({}),
        text => match serde_json::from_str(text) {
            Ok(args) => args,
            Err(e) => return problem(StatusCode::BAD_REQUEST, &format!("the body is not JSON: {e}")),
        },
    };
    match app.core.ask(&name, args).await {
        Ok(answer) => {
            let images: Vec<_> = answer
                .images
                .iter()
                .map(|jpeg| json!({ "mime_type": "image/jpeg", "base64": BASE64_STANDARD.encode(jpeg) }))
                .collect();
            axum::Json(json!({ "data": answer.data, "images": images })).into_response()
        }
        Err(CoreError::BadRequest(message)) => problem(StatusCode::BAD_REQUEST, &message),
        Err(e) => {
            tracing::warn!(tool = %name, "AI access: {e}");
            problem(StatusCode::INTERNAL_SERVER_ERROR, &e.to_string())
        }
    }
}

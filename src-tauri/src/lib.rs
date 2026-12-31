mod media_protocol;

use std::sync::Arc;

use serde_json::Value;
use shibapix_core::{Core, CoreError, Event};
use tauri::utils::config::BundleType;
use tauri::{Emitter, Manager};
use tokio::sync::broadcast::error::RecvError;

const EVENT_NAME: &str = "shibapix:event";
const SCREEN_SHARE: f64 = 0.94;

struct AppState {
    core: Arc<Core>,
}

fn center_on_screen<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    if let (Ok(Some(monitor)), Ok(size)) = (window.current_monitor(), window.outer_size()) {
        let area = monitor.work_area().size;
        let max_w = (f64::from(area.width) * SCREEN_SHARE) as u32;
        let max_h = (f64::from(area.height) * SCREEN_SHARE) as u32;
        if max_w > 0 && max_h > 0 && (size.width > max_w || size.height > max_h) {
            let _ = window.set_size(tauri::PhysicalSize::new(
                size.width.min(max_w),
                size.height.min(max_h),
            ));
        }
    }
    let _ = window.center();
}

#[tauri::command]
async fn rpc(
    state: tauri::State<'_, AppState>,
    method: String,
    params: Option<Value>,
) -> Result<Value, CoreError> {
    tracing::debug!(%method, "rpc");
    let res = state
        .core
        .rpc(&method, params.unwrap_or(Value::Null))
        .await;
    if let Err(e) = &res {
        tracing::warn!(%method, "rpc error: {e}");
    }
    res
}

#[tauri::command]
async fn save_text_file(path: String, contents: String) -> Result<(), String> {
    std::fs::write(&path, contents).map_err(|e| e.to_string())
}

/// Save an exported picture. The bytes arrive as the raw request body, the target path (chosen in the
/// save dialog) percent-encoded in the `path` header.
#[tauri::command]
async fn save_image_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected binary data".into());
    };
    let header = request.headers().get("path").and_then(|v| v.to_str().ok()).ok_or("missing path")?;
    let path = percent_decode(header).ok_or("invalid path")?;
    let is_image = std::path::Path::new(&path)
        .extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| matches!(e.to_ascii_lowercase().as_str(), "jpg" | "jpeg" | "png"));
    if !is_image {
        return Err("only .jpg and .png can be saved".into());
    }
    std::fs::write(&path, bytes).map_err(|e| e.to_string())
}

fn percent_decode(s: &str) -> Option<String> {
    let mut out = Vec::with_capacity(s.len());
    let mut bytes = s.bytes();
    while let Some(b) = bytes.next() {
        if b == b'%' {
            let hex = [bytes.next()?, bytes.next()?];
            out.push(u8::from_str_radix(std::str::from_utf8(&hex).ok()?, 16).ok()?);
        } else {
            out.push(b);
        }
    }
    String::from_utf8(out).ok()
}

fn linux_package() -> Option<BundleType> {
    if cfg!(target_os = "linux") {
        tauri::utils::platform::bundle_type()
    } else {
        None
    }
}

#[tauri::command]
fn updater_supported() -> bool {
    if cfg!(target_os = "linux") {
        std::env::var_os("APPIMAGE").is_some()
            || matches!(
                linux_package(),
                Some(BundleType::AppImage | BundleType::Deb | BundleType::Rpm)
            )
    } else {
        true
    }
}

#[tauri::command]
fn update_needs_password() -> bool {
    matches!(linux_package(), Some(BundleType::Deb | BundleType::Rpm))
}

/// The data folder, or another one to try things out without touching the real library.
fn data_dir_override() -> Option<std::path::PathBuf> {
    std::env::var_os("SHIBAPIX_DATA_DIR").filter(|v| !v.is_empty()).map(Into::into)
}

fn context() -> tauri::Context {
    tauri::generate_context!()
}

/// Connects an AI assistant, which starts this program in the background, with the app. No window.
pub fn run_mcp() -> i32 {
    let app_id = context().config().identifier.clone();
    let Some(dir) = data_dir_override().or_else(|| shibapix_core::mcp::default_data_dir(&app_id)) else {
        eprintln!("no data folder");
        return 1;
    };
    // Standard output belongs to the protocol, so nothing is logged there.
    let served = tokio::runtime::Runtime::new()
        .map_err(Into::into)
        .and_then(|rt| {
            let result = rt.block_on(shibapix_core::mcp::serve_stdio(&dir));
            // A read from standard input that is still waiting must not keep the program alive.
            rt.shutdown_background();
            result
        });
    match served {
        Ok(()) => 0,
        Err(e) => {
            eprintln!("{e}");
            1
        }
    }
}

/// More than that no editor takes at once, and the system would need long to look them all up.
const MAX_DRAGGED: usize = 1000;

/// False once the user has let go. A drag that starts then would drop the files at the next move of the mouse.
fn mouse_is_down() -> bool {
    #[cfg(windows)]
    {
        #[link(name = "user32")]
        unsafe extern "system" {
            fn GetAsyncKeyState(key: i32) -> i16;
        }
        // Left and right, because the two can be swapped.
        [1, 2].into_iter().any(|button| unsafe { GetAsyncKeyState(button) } < 0)
    }
    #[cfg(not(windows))]
    true
}

/// Hands the original files over to whatever program the user drops them on, always as copies.
/// Returns when the mouse button is released.
#[tauri::command]
async fn drag_media(window: tauri::WebviewWindow, state: tauri::State<'_, AppState>, ids: Vec<String>) -> Result<(), String> {
    if ids.len() > MAX_DRAGGED {
        return Err(format!("At most {MAX_DRAGGED} files can be dragged at once"));
    }
    let core = Arc::clone(&state.core);
    let (files, picture) = tauri::async_runtime::spawn_blocking(move || {
        let files: Vec<_> = {
            let store = core.reader.lock().unwrap();
            let paths = ids.iter().filter_map(|id| store.get_media(id).ok()).map(|m| std::path::PathBuf::from(m.abs_path));
            paths.collect()
        };
        let files: Vec<_> = files.into_iter().filter(|p| p.is_file()).collect();
        let small = ids.first().and_then(|id| core.resolve_thumbnail_bytes(id, "sm").ok());
        let picture = small.and_then(|bytes| {
            let mut png = std::io::Cursor::new(Vec::new());
            let img = image::load_from_memory(&bytes).ok()?.thumbnail(128, 128);
            img.write_to(&mut png, image::ImageFormat::Png).ok()?;
            Some(png.into_inner())
        });
        (files, picture.unwrap_or_default())
    })
    .await
    .map_err(|e| e.to_string())?;
    if files.is_empty() {
        return Err("These files are not on this computer, or the drive is not connected".into());
    }
    let (done, dropped) = tokio::sync::oneshot::channel();
    let source = window.clone();
    window
        .run_on_main_thread(move || {
            if !mouse_is_down() {
                let _ = done.send(Ok(()));
                return;
            }
            // A path the system cannot look up makes the library panic, which would end the app.
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                #[cfg(target_os = "linux")]
                let source = source.gtk_window().map_err(|e| e.to_string())?;
                let options = drag::Options { mode: drag::DragMode::Copy, ..Default::default() };
                drag::start_drag(&source, drag::DragItem::Files(files), drag::Image::Raw(picture), |_, _| {}, options)
                    .map_err(|e| e.to_string())
            }));
            let _ = done.send(result.unwrap_or_else(|_| Err("These files cannot be dragged".into())));
        })
        .map_err(|e| e.to_string())?;
    dropped.await.map_err(|e| e.to_string())?
}

fn bring_to_front(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn run() {
    let _ = tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("info")),
        )
        .try_init();

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            bring_to_front(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .register_asynchronous_uri_scheme_protocol("shibapix", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || {
                let resp = if let Some(state) = app.try_state::<AppState>() {
                    media_protocol::handle_media_request(&state.core, request)
                } else {
                    tauri::http::Response::builder()
                        .status(tauri::http::StatusCode::SERVICE_UNAVAILABLE)
                        .body(b"Core initializing".to_vec())
                        .unwrap()
                };
                responder.respond(resp);
            });
        })
        .setup(|app| {
            // Frameless custom titlebar on Windows (matching ShibaPost WindowControls)
            #[cfg(target_os = "windows")]
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.set_decorations(false);
            }
            if let Some(window) = app.get_webview_window("main") {
                center_on_screen(&window);
            }

            let local_dir = match data_dir_override() {
                Some(dir) => dir,
                None => app.path().app_local_data_dir()?,
            };
            // Enter Tauri's Tokio runtime so background task queue worker can spawn cleanly
            let core = tauri::async_runtime::block_on(async { Core::open(local_dir) })
                .map_err(|e| e.to_string())?;
            tracing::info!("ShibaPix core initialized");

            let handle = app.handle().clone();
            let mut events = core.subscribe();
            tauri::async_runtime::spawn(async move {
                loop {
                    let event = match events.recv().await {
                        Ok(ev) => ev,
                        Err(RecvError::Lagged(_)) => Event::LibraryChanged,
                        Err(RecvError::Closed) => break,
                    };
                    let _ = handle.emit(EVENT_NAME, &event);
                    if matches!(event, Event::ShowPhotos { .. }) {
                        bring_to_front(&handle);
                    }
                }
            });

            app.manage(AppState { core });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            rpc,
            drag_media,
            save_text_file,
            save_image_file,
            updater_supported,
            update_needs_password
        ])
        .run(context())
        .expect("error while running ShibaPix");
}

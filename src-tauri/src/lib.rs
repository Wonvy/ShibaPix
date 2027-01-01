mod media_protocol;

use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::Arc;

use serde_json::Value;
use shibapix_core::{Core, CoreError, Event};
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::utils::config::BundleType;
use tauri::{Emitter, Manager};
use tokio::sync::broadcast::error::RecvError;

const EVENT_NAME: &str = "shibapix:event";
const CLOSE_REQUESTED_EVENT: &str = "shibapix:close-requested";
const SCREEN_SHARE: f64 = 0.94;

#[derive(Clone, Copy, PartialEq, Eq)]
#[repr(u8)]
enum ClosePolicy {
    Ask = 0,
    Tray = 1,
    Quit = 2,
}

impl ClosePolicy {
    fn from_u8(v: u8) -> Self {
        match v {
            1 => Self::Tray,
            2 => Self::Quit,
            _ => Self::Ask,
        }
    }

    fn from_str(s: &str) -> Self {
        match s {
            "tray" => Self::Tray,
            "quit" => Self::Quit,
            _ => Self::Ask,
        }
    }
}

struct TrayState {
    policy: AtomicU8,
    quitting: AtomicBool,
    tray: TrayIcon,
    show_item: MenuItem<tauri::Wry>,
    quit_item: MenuItem<tauri::Wry>,
}

impl TrayState {
    fn policy(&self) -> ClosePolicy {
        ClosePolicy::from_u8(self.policy.load(Ordering::SeqCst))
    }
}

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
    let Some(dir) = data_dir_override().or_else(|| {
        shibapix_core::mcp::default_data_dir(&app_id)
            .map(|base| shibapix_core::dirs::resolve_data_dir_readonly(&base))
    }) else {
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

#[cfg(windows)]
fn is_chinese_windows() -> bool {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetUserDefaultUILanguage() -> u16;
    }
    // Primary language ID 0x04 = LANG_CHINESE (zh-CN, zh-TW, zh-HK, zh-SG)
    (unsafe { GetUserDefaultUILanguage() } & 0x03ff) == 0x04
}

#[cfg(windows)]
fn shortcut_targets_our_exe(lnk: &std::path::Path, exe_name: &str) -> bool {
    let Ok(bytes) = std::fs::read(lnk) else {
        return false;
    };
    let lower_ascii: Vec<u8> = exe_name.to_ascii_lowercase().into_bytes();
    let lower_bytes: Vec<u8> = bytes.iter().map(|b| b.to_ascii_lowercase()).collect();
    if lower_bytes.windows(lower_ascii.len()).any(|w| w == lower_ascii.as_slice()) {
        return true;
    }
    // Also check UTF-16LE encoding inside Windows Shell Link binary
    let utf16_le: Vec<u8> = exe_name
        .to_ascii_lowercase()
        .encode_utf16()
        .flat_map(|u| u.to_le_bytes())
        .collect();
    let mut lowered_u16 = bytes.clone();
    for pair in lowered_u16.chunks_exact_mut(2) {
        if pair[1] == 0 && pair[0].is_ascii_uppercase() {
            pair[0] = pair[0].to_ascii_lowercase();
        }
    }
    lowered_u16.windows(utf16_le.len()).any(|w| w == utf16_le.as_slice())
}

/// Rename existing Desktop / Start Menu shortcuts targeting our executable so Chinese mode uses
/// `小柴相册.lnk` and English mode uses `ShibaPix.lnk`.
#[cfg(windows)]
fn sync_windows_shortcuts(chinese: bool) {
    let Ok(exe) = std::env::current_exe() else { return };
    let Some(exe_name) = exe.file_name().and_then(|n| n.to_str()) else { return };
    let (from_name, to_name) = if chinese {
        ("ShibaPix.lnk", "小柴相册.lnk")
    } else {
        ("小柴相册.lnk", "ShibaPix.lnk")
    };
    let mut dirs: Vec<std::path::PathBuf> = Vec::new();
    if let Some(profile) = std::env::var_os("USERPROFILE") {
        let base = std::path::PathBuf::from(profile);
        dirs.push(base.join("Desktop"));
        dirs.push(base.join("OneDrive").join("Desktop"));
    }
    if let Some(appdata) = std::env::var_os("APPDATA") {
        let programs = std::path::PathBuf::from(appdata)
            .join("Microsoft")
            .join("Windows")
            .join("Start Menu")
            .join("Programs");
        dirs.push(programs.join("ShibaPix"));
        dirs.push(programs);
    }
    for dir in dirs {
        let src = dir.join(from_name);
        let dst = dir.join(to_name);
        if src.is_file() && !dst.exists() && shortcut_targets_our_exe(&src, exe_name) {
            let _ = std::fs::rename(&src, &dst);
        }
    }
}

fn tray_labels(chinese: bool) -> (&'static str, &'static str, &'static str) {
    if chinese {
        ("小柴相册", "显示小柴相册", "退出")
    } else {
        ("ShibaPix", "Open ShibaPix", "Quit")
    }
}

fn quit_application(app: &tauri::AppHandle) {
    if let Some(tray) = app.try_state::<TrayState>() {
        tray.quitting.store(true, Ordering::SeqCst);
    }
    app.exit(0);
}

fn setup_tray(app: &tauri::App) -> tauri::Result<TrayState> {
    #[cfg(windows)]
    let chinese = is_chinese_windows();
    #[cfg(not(windows))]
    let chinese = false;

    let (tooltip, show_label, quit_label) = tray_labels(chinese);
    let show_item = MenuItem::with_id(app, "tray_show", show_label, true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", quit_label, true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show_item, &sep, &quit_item])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .menu(&menu)
        .tooltip(tooltip)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_show" => bring_to_front(app),
            "tray_quit" => quit_application(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| match event {
            TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            }
            | TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } => {
                bring_to_front(tray.app_handle());
            }
            _ => {}
        });

    if let Some(icon) = app.default_window_icon().cloned() {
        builder = builder.icon(icon);
    }

    let tray = builder.build(app)?;
    Ok(TrayState {
        policy: AtomicU8::new(ClosePolicy::Ask as u8),
        quitting: AtomicBool::new(false),
        tray,
        show_item,
        quit_item,
    })
}

#[tauri::command]
fn sync_app_identity(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    chinese: bool,
    title: String,
) -> Result<(), String> {
    let _ = window.set_title(&title);
    if let Some(tray) = app.try_state::<TrayState>() {
        let (_, show_label, quit_label) = tray_labels(chinese);
        let _ = tray.tray.set_tooltip(Some(&title));
        let _ = tray.show_item.set_text(show_label);
        let _ = tray.quit_item.set_text(quit_label);
    }
    #[cfg(windows)]
    {
        std::thread::spawn(move || sync_windows_shortcuts(chinese));
    }
    Ok(())
}

#[tauri::command]
fn sync_close_policy(state: tauri::State<'_, TrayState>, policy: String) {
    state
        .policy
        .store(ClosePolicy::from_str(&policy) as u8, Ordering::SeqCst);
}

#[tauri::command]
fn hide_to_tray(window: tauri::WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    quit_application(&app);
}

#[tauri::command]
fn set_quitting(state: tauri::State<'_, TrayState>, quitting: bool) {
    state.quitting.store(quitting, Ordering::SeqCst);
}

fn bring_to_front(app: &tauri::AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

pub fn run() {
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
            if request.uri().path().starts_with("/map/") {
                tauri::async_runtime::spawn(async move {
                    let resp = if let Some(state) = app.try_state::<AppState>() {
                        media_protocol::handle_map_request(&state.core, &request).await
                    } else {
                        tauri::http::Response::builder()
                            .status(tauri::http::StatusCode::SERVICE_UNAVAILABLE)
                            .body(b"Core initializing".to_vec())
                            .unwrap()
                    };
                    responder.respond(resp);
                });
                return;
            }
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
                if is_chinese_windows() {
                    let _ = window.set_title("小柴相册");
                }
            }
            if let Some(window) = app.get_webview_window("main") {
                center_on_screen(&window);
            }

            match setup_tray(app) {
                Ok(tray_state) => {
                    app.manage(tray_state);
                }
                Err(e) => {
                    tracing::warn!("Failed to initialize system tray: {e}");
                }
            }

            let default_dir = app.path().app_local_data_dir()?;
            let (bootstrap_dir, local_dir, cache_dir, env_override) = match data_dir_override() {
                Some(dir) => {
                    let cache = dir.join("cache");
                    (None, dir, cache, true)
                }
                None => {
                    let (data, cache) = shibapix_core::dirs::resolve_startup_dirs(&default_dir);
                    (Some(default_dir), data, cache, false)
                }
            };
            shibapix_core::logs::init_logging(&local_dir);
            tracing::info!(
                data_dir = %local_dir.display(),
                cache_dir = %cache_dir.display(),
                "ShibaPix starting"
            );
            // Enter Tauri's Tokio runtime so background task queue worker can spawn cleanly
            let core = tauri::async_runtime::block_on(async {
                Core::open_with_dirs(bootstrap_dir, local_dir, cache_dir, env_override)
            })
                .map_err(|e| {
                    tracing::error!("ShibaPix core failed to initialize: {e}");
                    e.to_string()
                })?;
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
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let Some(tray) = window.app_handle().try_state::<TrayState>() else {
                    return;
                };
                if tray.quitting.load(Ordering::SeqCst) {
                    return;
                }
                match tray.policy() {
                    ClosePolicy::Quit => {
                        tray.quitting.store(true, Ordering::SeqCst);
                        window.app_handle().exit(0);
                    }
                    ClosePolicy::Tray => {
                        api.prevent_close();
                        let _ = window.hide();
                    }
                    ClosePolicy::Ask => {
                        api.prevent_close();
                        bring_to_front(window.app_handle());
                        let _ = window.app_handle().emit(CLOSE_REQUESTED_EVENT, ());
                    }
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            rpc,
            drag_media,
            save_text_file,
            save_image_file,
            sync_app_identity,
            sync_close_policy,
            hide_to_tray,
            quit_app,
            set_quitting,
            updater_supported,
            update_needs_password
        ])
        .build(context())
        .expect("error while building ShibaPix")
        .run(|_app, _event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = _event {
                bring_to_front(_app);
            }
        });
}

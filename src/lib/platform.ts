import { useUi } from "./store";

export const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/i.test(navigator.userAgent);
export const isWindows = typeof navigator !== "undefined" && /Windows/i.test(navigator.userAgent);

export const hasInsetTitlebar = isTauri && isMac;
export const hasWindowControls =
  (isTauri && isWindows) || (import.meta.env.DEV && typeof location !== "undefined" && new URLSearchParams(location.search).has("wincontrols"));
export const WINDOW_CONTROLS_WIDTH = 138;

export async function openExternal(url: string): Promise<void> {
  if (!/^(https?:\/\/|mailto:)/i.test(url)) return;
  if (isTauri) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export async function revealInDir(path: string): Promise<boolean> {
  const trimmed = path.trim();
  if (!trimmed) return false;
  if (/^(r2|https?):\/\//i.test(trimmed)) {
    throw new Error("CLOUD_STORAGE_UNSUPPORTED");
  }
  if (!isTauri) return false;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("reveal_in_dir", { path: trimmed });
  return true;
}

export async function pickDirectory(defaultPath?: string): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: true, multiple: false, defaultPath, canCreateDirectories: true });
  return typeof picked === "string" ? picked : null;
}

export async function pickFile(filters?: { name: string; extensions: string[] }[]): Promise<string | null> {
  if (!isTauri) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: false, multiple: false, filters });
  return typeof picked === "string" ? picked : null;
}

const MEDIA_EXTENSIONS =
  "jpg jpeg png heic heif webp gif bmp tif tiff avif dng cr2 cr3 nef nrw arw sr2 srf raf orf rw2 rwl pef srw x3f 3fr iiq erf gpr mp4 m4v mov mkv webm avi 3gp mts m2ts mp3 m4a m4b aac wav flac ogg oga opus amr wma aif aiff caf mka 3ga".split(
    " ",
  );

export async function pickMediaFiles(name: string): Promise<string[]> {
  if (!isTauri) return [];
  const { open } = await import("@tauri-apps/plugin-dialog");
  const picked = await open({ directory: false, multiple: true, filters: [{ name, extensions: MEDIA_EXTENSIONS }] });
  return picked ?? [];
}

/** Files on their way out of this window, which must not count as files coming in. */
let draggingOut = false;

/** Hands the original files to the program they are dropped on. Call while the mouse button is down. */
export async function dragOut(ids: string[]): Promise<boolean> {
  if (ids.length === 0) return false;
  if (!isTauri) return false;
  if (draggingOut) return true;
  const { invoke } = await import("@tauri-apps/api/core");
  draggingOut = true;
  try {
    await invoke("drag_media", { ids });
    return true;
  } finally {
    // Brief guard so the drop release cannot echo back as a dropped-in import.
    setTimeout(() => (draggingOut = false), 140);
  }
}

export interface FileDrop {
  over: (over: boolean) => void;
  drop: (paths: string[]) => void;
}

/** Files dragged into the window from other programs. Returns how to stop listening. */
export function listenForFiles({ over, drop }: FileDrop): () => void {
  if (!isTauri) return () => {};
  let stop: (() => void) | undefined;
  let alive = true;
  void import("@tauri-apps/api/webview")
    .then(({ getCurrentWebview }) =>
      getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (draggingOut) return;
        if (payload.type === "enter") over(payload.paths.length > 0);
        else if (payload.type === "leave") over(false);
        else if (payload.type === "drop") {
          over(false);
          if (payload.paths.length > 0) drop(payload.paths);
        }
      }),
    )
    .then((unlisten) => {
      if (alive) stop = unlisten;
      else unlisten();
    })
    .catch(console.error);
  return () => {
    alive = false;
    stop?.();
  };
}

export async function saveTextFile(
  filename: string,
  contents: string,
  filter?: { name: string; extensions: string[] },
): Promise<boolean> {
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const { invoke } = await import("@tauri-apps/api/core");
    const path = await save({
      defaultPath: filename,
      filters: filter ? [filter] : undefined,
    });
    if (!path) return false;
    await invoke("save_text_file", { path, contents });
    return true;
  }
  const blob = new Blob([contents], { type: "application/json;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(href);
  return true;
}

/** Write a picture to an exact path (desktop app only). */
export async function writeImage(path: string, blob: Blob): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("save_image_file", new Uint8Array(await blob.arrayBuffer()), {
    headers: { path: encodeURIComponent(path) },
  });
}

/** Ask where to save, then create and write the picture. Resolves to false if cancelled. */
export async function saveImage(filename: string, create: () => Promise<Blob>): Promise<boolean> {
  if (isTauri) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const path = await save({ defaultPath: filename, filters: [{ name: "JPEG", extensions: ["jpg"] }] });
    if (!path) return false;
    await writeImage(/\.jpe?g$/i.test(path) ? path : `${path}.jpg`, await create());
    return true;
  }
  const href = URL.createObjectURL(await create());
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(href);
  return true;
}

/** `create` must produce a PNG; it runs inside the clipboard call to stay within the user's click. */
export async function copyImage(create: () => Promise<Blob>): Promise<void> {
  await navigator.clipboard.write([new ClipboardItem({ "image/png": create() })]);
}

export async function setFullscreen(on: boolean): Promise<void> {
  useUi.setState({ fullscreen: on });
  try {
    if (isTauri) {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setFullscreen(on);
    } else if (on) await document.documentElement.requestFullscreen();
    else if (document.fullscreenElement) await document.exitFullscreen();
  } catch (err) {
    console.warn(err);
    useUi.setState({ fullscreen: false });
  }
}

export async function syncAppIdentity(chinese: boolean, title: string): Promise<void> {
  document.title = title;
  document.documentElement.lang = chinese ? "zh-CN" : "en";
  if (!isTauri) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("sync_app_identity", { chinese, title });
  } catch {
    // Fallback to window title API if command unavailable
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await getCurrentWindow().setTitle(title);
    } catch {
      // ignore
    }
  }
}

export async function syncClosePolicy(policy: "tray" | "quit" | "ask"): Promise<void> {
  if (!isTauri) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("sync_close_policy", { policy });
  } catch {
    // ignore
  }
}

export async function hideToTray(): Promise<void> {
  if (!isTauri) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("hide_to_tray");
}

export async function quitApp(): Promise<void> {
  if (!isTauri) return;
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("quit_app");
}

export async function setQuitting(quitting: boolean): Promise<void> {
  if (!isTauri) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("set_quitting", { quitting });
  } catch {
    // ignore
  }
}

export function listenCloseRequested(onAsk: () => void): () => void {
  if (!isTauri) return () => {};
  let stop: (() => void) | undefined;
  let alive = true;
  void import("@tauri-apps/api/event")
    .then(({ listen }) => listen("shibapix:close-requested", () => onAsk()))
    .then((unlisten) => {
      if (alive) stop = unlisten;
      else unlisten();
    })
    .catch(console.error);
  return () => {
    alive = false;
    stop?.();
  };
}

export function formatSize(bytes: number | null | undefined): string {
  const n = Math.max(0, bytes ?? 0);
  if (n < 1024) return `${n} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let v = n / 1024;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[u]}`;
}

export function formatDuration(ms: number | null | undefined): string {
  if (!ms || ms <= 0) return "";
  const totalSec = Math.round(ms / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  const pad = (x: number) => String(x).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

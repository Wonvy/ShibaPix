import type { Update } from "@tauri-apps/plugin-updater";
import { create } from "zustand";
import { isTauri, setQuitting } from "./platform";

const FIRST_CHECK_DELAY = 5_000;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;
const SEEN_KEY = "shibapix.updateSeen";
const SKIPPED_KEY = "shibapix.updateSkipped";

export const RELEASES_URL = "https://github.com/Wonvy/ShibaPix/releases";

export type UpdatePhase =
  | "idle"
  | "checking"
  | "latest"
  | "available"
  | "downloading"
  | "installing"
  | "error";

export type UpdateCheckResult = "available" | "latest" | "error" | "busy";

interface UpdaterState {
  supported: boolean;
  needsPassword: boolean;
  phase: UpdatePhase;
  version: string | null;
  notes: string | null;
  publishedAt: string | null;
  downloaded: number;
  total: number | null;
  error: string | null;
  dialogOpen: boolean;
  seen: string | null;
  skippedVersion: string | null;
  setDialogOpen: (open: boolean) => void;
  markSeen: () => void;
  skipVersion: () => void;
  clearSkippedVersion: () => void;
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

export const useUpdater = create<UpdaterState>()((set) => ({
  supported: false,
  needsPassword: false,
  phase: "idle",
  version: null,
  notes: null,
  publishedAt: null,
  downloaded: 0,
  total: null,
  error: null,
  dialogOpen: false,
  seen: readStorage(SEEN_KEY),
  skippedVersion: readStorage(SKIPPED_KEY),
  setDialogOpen: (dialogOpen) => {
    set({ dialogOpen });
    if (dialogOpen) useUpdater.getState().markSeen();
  },
  markSeen: () => {
    const { version } = useUpdater.getState();
    if (!version) return;
    writeStorage(SEEN_KEY, version);
    set({ seen: version });
  },
  skipVersion: () => {
    const { version } = useUpdater.getState();
    if (!version) return;
    writeStorage(SKIPPED_KEY, version);
    writeStorage(SEEN_KEY, version);
    set({ skippedVersion: version, seen: version, dialogOpen: false });
  },
  clearSkippedVersion: () => {
    writeStorage(SKIPPED_KEY, null);
    set({ skippedVersion: null });
  },
}));

let pending: Update | null = null;
let started = false;

export async function initUpdater(): Promise<void> {
  if (!isTauri || started) return;
  started = true;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const [supported, needsPassword] = await Promise.all([
      invoke<boolean>("updater_supported").catch(() => false),
      invoke<boolean>("update_needs_password").catch(() => false),
    ]);
    useUpdater.setState({ supported, needsPassword });
  } catch {}

  setTimeout(() => void checkForUpdate(false), FIRST_CHECK_DELAY);
  setInterval(() => void checkForUpdate(false), CHECK_INTERVAL);
}

export async function checkForUpdate(manual = false): Promise<UpdateCheckResult> {
  if (!isTauri) {
    if (manual) useUpdater.setState({ phase: "latest", error: null });
    return "latest";
  }
  const { phase } = useUpdater.getState();
  if (phase === "checking" || phase === "downloading" || phase === "installing") return "busy";
  useUpdater.setState({ phase: "checking", error: null });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    const update = await check({ timeout: 25_000 });
    if (update) {
      pending = update;
      if (manual) {
        writeStorage(SEEN_KEY, update.version);
      }
      useUpdater.setState({
        phase: "available",
        version: update.version,
        notes: update.body?.trim() || null,
        publishedAt: update.date ?? null,
        error: null,
        ...(manual ? { dialogOpen: true, seen: update.version } : {}),
      });
      return "available";
    } else {
      pending = null;
      useUpdater.setState({ phase: "latest", error: null });
      return "latest";
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    useUpdater.setState(
      manual ? { phase: "error", error: msg } : { phase: pending ? "available" : "idle" },
    );
    return "error";
  }
}

export async function installUpdate(): Promise<void> {
  if (!pending) return;
  useUpdater.setState({ phase: "downloading", downloaded: 0, total: null, error: null });
  try {
    await setQuitting(true);
    let downloaded = 0;
    await pending.downloadAndInstall((event) => {
      if (event.event === "Started") {
        useUpdater.setState({ total: event.data.contentLength ?? null });
      } else if (event.event === "Progress") {
        downloaded += event.data.chunkLength;
        useUpdater.setState({ downloaded });
      } else if (event.event === "Finished") {
        useUpdater.setState({ phase: "installing" });
      }
    });
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (err) {
    await setQuitting(false);
    useUpdater.setState({
      phase: "error",
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

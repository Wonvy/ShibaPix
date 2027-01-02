import { toast } from "../components/Toast";
import { api } from "./api";
import type { MessageKey } from "./i18n";
import { revealInDir } from "./platform";

type TFn = (key: MessageKey, params?: Record<string, string | number>) => string;

/** Reveal an absolute local/NAS path in the OS file manager with user-friendly toast feedback. */
export async function revealPathWithFeedback(path: string, t: TFn): Promise<void> {
  try {
    const opened = await revealInDir(path);
    if (!opened && path.trim()) {
      toast(t("batch.revealPreview", { path: path.trim() }));
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("CLOUD_STORAGE_UNSUPPORTED")) {
      toast(t("batch.revealCloud"), "error");
    } else {
      toast(msg, "error");
    }
  }
}

/** Resolve a media item's file path if needed and reveal/select it in the OS file manager. */
export async function revealMediaWithFeedback(
  mediaId: string,
  t: TFn,
  knownPath?: string | null,
): Promise<void> {
  try {
    const path = knownPath?.trim() || (await api.getMediaDetail(mediaId)).item.abs_path;
    await revealPathWithFeedback(path, t);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), "error");
  }
}

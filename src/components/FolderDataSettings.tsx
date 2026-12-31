import { FolderOpen } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type FolderDataStatus } from "../lib/api";
import { useLang, useT } from "../lib/i18n";
import { revealInDir } from "../lib/platform";
import { toast } from "./Toast";
import { Button, SettingRow, Switch } from "./ui";

/** Stars, albums and names kept next to the photos, for other computers and for later. */
export function FolderDataSettings() {
  const t = useT();
  const lang = useLang();
  const [status, setStatus] = useState<FolderDataStatus | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.folderDataStatus().then(setStatus).catch((err) => toast(String(err), "error")), []);
  useEffect(() => void load(), [load]);

  const sync = async () => {
    setBusy(true);
    try {
      await api.syncFolderData();
    } catch (err) {
      toast(String(err), "error");
    }
    await load();
    setBusy(false);
  };

  const toggle = async (on: boolean) => {
    setStatus((s) => s && { ...s, on });
    try {
      await api.setSetting("folder_data", on);
      if (on) await sync();
    } catch (err) {
      toast(String(err), "error");
      await load();
    }
  };

  const when = (seconds: number) =>
    new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(seconds * 1000),
    );

  if (!status) return null;
  return (
    <div className="mb-5">
      <SettingRow label={t("folderData.title")} hint={t("folderData.hint")}>
        <Switch label={t("folderData.title")} checked={status.on} onChange={(on) => void toggle(on)} />
      </SettingRow>
      {status.on && status.folders.length > 0 && (
        <>
          <ul className="max-h-40 overflow-y-auto">
            {status.folders.map((f) => (
              <li key={f.storage_id} className="flex min-h-9 items-center gap-2 rounded-lg px-2 text-[12.5px] hover:bg-hover">
                <span className="max-w-[40%] shrink-0 truncate text-fg">{f.name}</span>
                {f.offline ? (
                  <span className="min-w-0 flex-1 truncate text-warning">{t("folderData.offline")}</span>
                ) : f.error ? (
                  <span role="alert" title={f.error} className="min-w-0 flex-1 truncate text-danger">
                    {t("folderData.error", { error: f.error })}
                  </span>
                ) : (
                  <span className="tabular min-w-0 flex-1 truncate text-fg-3">
                    {f.saved_at ? t("folderData.saved", { time: when(f.saved_at) }) : t("folderData.nothing")}
                    {f.others > 0 && ` · ${t("folderData.others", { n: f.others })}`}
                  </span>
                )}
                {f.saved_at && (
                  <Button size="sm" variant="ghost" aria-label={t("settings.openDir")} onClick={() => void revealInDir(f.path)}>
                    <FolderOpen size={13} />
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <div className="mt-1 flex justify-end">
            <Button size="sm" busy={busy} onClick={() => void sync()}>
              {t("folderData.now")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

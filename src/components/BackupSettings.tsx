import { FolderOpen, RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type BackupContents, type BackupStatus } from "../lib/api";
import { useLang, useT } from "../lib/i18n";
import { formatSize, pickDirectory, pickFile, revealInDir } from "../lib/platform";
import { FolderDataSettings } from "./FolderDataSettings";
import { toast } from "./Toast";
import { Button, Modal, SettingRow } from "./ui";

export function BackupSettings() {
  const t = useT();
  const lang = useLang();
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState<"backup" | "restore" | null>(null);
  const [chosen, setChosen] = useState<{ path: string; backup: BackupContents; current: BackupContents } | null>(null);

  const load = useCallback(() => api.backupStatus().then(setStatus).catch((err) => toast(String(err), "error")), []);
  useEffect(() => void load(), [load]);

  const when = (seconds: number) =>
    new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(seconds * 1000),
    );

  const run = async (kind: "backup" | "restore", work: () => Promise<unknown>, done: string) => {
    setBusy(kind);
    try {
      await work();
      toast(done);
    } catch (err) {
      toast(String(err), "error");
    }
    setBusy(null);
    setChosen(null);
    await load();
  };

  const inspect = async (path: string) => {
    setBusy("restore");
    try {
      setChosen({ path, ...(await api.inspectBackup(path)) });
    } catch (err) {
      toast(t("backup.unusable", { error: String(err) }), "error");
    }
    setBusy(null);
  };

  const newest = status?.files.find((f) => f.own);

  return (
    <div>
      <FolderDataSettings />
      <p className="mb-2 text-[12.5px] leading-relaxed text-fg-3">{t("backup.intro")}</p>
      <SettingRow
        label={t("backup.auto")}
        hint={newest ? t("backup.last", { time: when(newest.created_at) }) : t("backup.never")}
      >
        <Button
          size="sm"
          busy={busy === "backup"}
          onClick={() => void run("backup", api.backupNow, t("backup.done"))}
        >
          {t("backup.now")}
        </Button>
      </SettingRow>
      <SettingRow label={t("backup.folder")} hint={status?.dir ?? t("backup.folderHint")}>
        <div className="flex gap-2">
          {status?.dir && (
            <Button size="sm" variant="ghost" onClick={() => void run("backup", () => api.setBackupDir(null), t("common.done"))}>
              {t("backup.folderOff")}
            </Button>
          )}
          <Button
            size="sm"
            variant={status?.dir ? undefined : "primary"}
            onClick={async () => {
              const dir = await pickDirectory(status?.dir ?? undefined);
              if (dir) await run("backup", () => api.setBackupDir(dir), t("backup.done"));
            }}
          >
            {status?.dir ? t("phone.changeFolder") : t("backup.choose")}
          </Button>
        </div>
      </SettingRow>
      {status?.error && (
        <p role="alert" className="pb-2 text-[12px] text-danger">
          {t("backup.folderError", { error: status.error })}
        </p>
      )}

      <div className="mb-1 mt-5 flex items-center justify-between">
        <span className="text-[13px] font-medium text-fg">{t("backup.restore")}</span>
        <Button
          size="sm"
          variant="ghost"
          onClick={async () => {
            const path = await pickFile([{ name: "ShibaPix", extensions: ["db"] }]);
            if (path) await inspect(path);
          }}
        >
          {t("backup.fromFile")}
        </Button>
      </div>
      <ul className="max-h-52 overflow-y-auto">
        {status?.files.map((f) => (
          <li key={f.path} className="group flex h-9 items-center gap-2 rounded-lg px-2 text-[12.5px] hover:bg-hover">
            <span className="tabular text-fg">{when(f.created_at)}</span>
            <span className="tabular min-w-0 flex-1 truncate text-fg-3">
              {formatSize(f.size_bytes)}
              {!f.own && ` · ${t("backup.otherComputer")}`}
              {!f.external && status.dir && ` · ${t("backup.localOnly")}`}
            </span>
            <Button size="sm" variant="ghost" aria-label={t("settings.openDir")} onClick={() => void revealInDir(f.path)}>
              <FolderOpen size={13} />
            </Button>
            <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => void inspect(f.path)}>
              <RotateCcw size={13} /> {t("backup.use")}
            </Button>
          </li>
        ))}
        {status?.files.length === 0 && <li className="px-2 py-2 text-[12.5px] text-fg-3">{t("backup.none")}</li>}
      </ul>

      <Modal
        open={chosen !== null}
        onClose={() => setChosen(null)}
        title={t("backup.confirmTitle")}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" onClick={() => setChosen(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="danger"
              busy={busy === "restore"}
              onClick={() => chosen && void run("restore", () => api.restoreBackup(chosen.path), t("backup.restored"))}
            >
              {t("backup.use")}
            </Button>
          </>
        }
      >
        {chosen && (
          <div className="space-y-3 text-[13px] text-fg-2">
            <table className="tabular w-full text-left">
              <thead className="text-[12px] text-fg-3">
                <tr>
                  <th />
                  <th className="pb-1 font-normal">{t("backup.current")}</th>
                  <th className="pb-1 font-normal">
                    {chosen.backup.created_at ? when(chosen.backup.created_at) : t("backup.thisBackup")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {(["photos", "marked", "albums", "people"] as const).map((key) => (
                  <tr key={key}>
                    <th className="py-1 font-normal">{t(`backup.${key}`)}</th>
                    <td>{chosen.current[key]}</td>
                    <td className="text-fg">{chosen.backup[key]}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="leading-relaxed text-fg-3">{t("backup.confirmBody")}</p>
          </div>
        )}
      </Modal>
    </div>
  );
}

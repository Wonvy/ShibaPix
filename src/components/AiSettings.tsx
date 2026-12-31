import { Copy, FolderOpen } from "lucide-react";
import { useEffect, useState } from "react";
import { claudeCodeCommand, mcpConfig } from "../lib/aiConfig";
import { type AiStatus, api } from "../lib/api";
import { useLang, useT } from "../lib/i18n";
import { isWindows, revealInDir } from "../lib/platform";
import { toast } from "./Toast";
import { Button, SettingRow, Switch } from "./ui";

export function AiSettings() {
  const t = useT();
  const lang = useLang();
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [busy, setBusy] = useState(false);

  // Keeps the time of the last visit current.
  useEffect(() => {
    const load = () => void api.aiStatus().then(setStatus).catch(console.error);
    load();
    const timer = setInterval(load, 3000);
    return () => clearInterval(timer);
  }, []);

  const change = async (what: Parameters<typeof api.aiSet>[0]) => {
    setBusy(true);
    try {
      setStatus(await api.aiSet(what));
    } catch (err) {
      toast(String(err), "error");
    }
    setBusy(false);
  };

  const copy = (text: string) =>
    void navigator.clipboard.writeText(text).then(
      () => toast(t("ai.copied")),
      (err) => toast(String(err), "error"),
    );

  if (!status) return null;
  const time =
    status.last_used &&
    new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" }).format(
      new Date(status.last_used * 1000),
    );

  return (
    <div>
      <p className="mb-2 text-[12.5px] leading-relaxed text-fg-3">{t("ai.intro")}</p>
      <SettingRow label={t("ai.enable")} hint={t("ai.enableHint")}>
        <Switch
          label={t("ai.enable")}
          checked={status.running}
          disabled={busy}
          onChange={(enabled) => void change({ enabled })}
        />
      </SettingRow>
      <p className="border-b border-line py-3 text-[12px] leading-relaxed text-fg-2">{t("ai.privacy")}</p>
      <SettingRow label={t("ai.details")} hint={t("ai.detailsHint")}>
        <Switch
          label={t("ai.details")}
          checked={status.share_details}
          disabled={busy}
          onChange={(share_details) => void change({ share_details })}
        />
      </SettingRow>
      {status.running && (
        <>
          <SettingRow
            label={t("ai.connect")}
            hint={
              <>
                {t("ai.connectHint")}
                <br />
                <span className="tabular">{time ? t("ai.lastUsed", { time }) : t("ai.unused")}</span>
              </>
            }
          >
            <div className="flex flex-col items-stretch gap-1.5">
              <Button size="sm" variant="primary" onClick={() => copy(mcpConfig(status.command))}>
                <Copy size={13} /> {t("ai.copyConfig")}
              </Button>
              <Button size="sm" onClick={() => copy(claudeCodeCommand(status.command, isWindows))}>
                <Copy size={13} /> {t("ai.copyClaudeCode")}
              </Button>
            </div>
          </SettingRow>
          <SettingRow label={t("ai.scripts")} hint={t("ai.scriptsHint", { url: status.url ?? "" })}>
            <Button size="sm" onClick={() => void revealInDir(status.access_file)}>
              <FolderOpen size={13} /> {t("ai.showFile")}
            </Button>
          </SettingRow>
        </>
      )}
    </div>
  );
}

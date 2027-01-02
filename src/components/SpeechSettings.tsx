import { AudioLines, Check, Download, FolderOpen, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { api, type SpeechModel, type SpeechOverview } from "../lib/api";
import { useLang, useT } from "../lib/i18n";
import { formatSize, isTauri, openExternal, pickDirectory, revealInDir } from "../lib/platform";
import { useActivityStore } from "../lib/store";
import { toast } from "./Toast";
import { Badge, Button, Spinner } from "./ui";

const LANG_NAMES: Record<string, { zh: string; en: string }> = {
  zh: { zh: "中文", en: "Chinese" },
  yue: { zh: "粤语", en: "Cantonese" },
  en: { zh: "英语", en: "English" },
  ja: { zh: "日语", en: "Japanese" },
  ko: { zh: "韩语", en: "Korean" },
  es: { zh: "西班牙语", en: "Spanish" },
  fr: { zh: "法语", en: "French" },
  de: { zh: "德语", en: "German" },
  it: { zh: "意大利语", en: "Italian" },
  pt: { zh: "葡萄牙语", en: "Portuguese" },
  ru: { zh: "俄语", en: "Russian" },
  nl: { zh: "荷兰语", en: "Dutch" },
  pl: { zh: "波兰语", en: "Polish" },
};

function formatLanguages(codes: string[], lang: string, manyLabel: string, moreLabel: (n: number) => string): string {
  if (codes.includes("multi")) return manyLabel;
  const shown = codes
    .slice(0, 6)
    .map((c) => {
      const entry = LANG_NAMES[c];
      if (!entry) return c.toUpperCase();
      return lang === "zh" ? entry.zh : entry.en;
    })
    .join(lang === "zh" ? "、" : ", ");
  return codes.length > 6 ? `${shown}${moreLabel(codes.length - 6)}` : shown;
}

interface SpeechSettingsProps {
  onChanged?: () => void;
}

export function SpeechSettings({ onChanged }: SpeechSettingsProps) {
  const t = useT();
  const lang = useLang();
  const downloads = useActivityStore((s) => s.speechDownloads);
  const [overview, setOverview] = useState<SpeechOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await api.speechOverview();
      setOverview(data);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Reload overview whenever a download transitions to installed/failed.
  const downloadStatesKey = Object.entries(downloads)
    .map(([id, d]) => `${id}:${d.state}`)
    .join("|");
  useEffect(() => {
    if (!downloadStatesKey) return;
    if (downloadStatesKey.includes(":installed") || downloadStatesKey.includes(":failed")) {
      void load();
    }
  }, [downloadStatesKey, load]);

  const runAction = async (key: string, fn: () => Promise<SpeechOverview>) => {
    setBusy(key);
    try {
      const next = await fn();
      setOverview(next);
      onChanged?.();
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(null);
    }
  };

  const startDownload = (m: SpeechModel) => {
    useActivityStore.setState((s) => ({
      speechDownloads: {
        ...s.speechDownloads,
        [m.id]: { received: 0, total: m.size, state: "downloading", error: null },
      },
    }));
    void api.speechDownload(m.id).catch((err) => {
      useActivityStore.setState((s) => ({
        speechDownloads: {
          ...s.speechDownloads,
          [m.id]: { received: 0, total: m.size, state: "failed", error: String(err) },
        },
      }));
      toast(String(err), "error");
    });
  };

  const importFolder = async (m: SpeechModel) => {
    const picked = await pickDirectory();
    if (!picked) return;
    await runAction(`import:${m.id}`, async () => {
      const next = await api.speechImport(m.id, picked);
      toast(t("speech.installedToast", { name: m.name }));
      return next;
    });
  };

  if (loading && !overview) {
    return (
      <div className="flex justify-center py-12 text-fg-3">
        <Spinner size={18} />
      </div>
    );
  }

  const models = overview?.models ?? [];
  const installedCount = models.filter((m) => m.installed).length;
  const activeModel = models.find((m) => m.id === overview?.selected);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-line bg-panel/60 px-4 py-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-fg">
            <AudioLines size={15} className="text-accent" />
            <span>{t("speech.title")}</span>
          </div>
          <p className="mt-0.5 text-[11.5px] leading-relaxed text-fg-3">{t("speech.hint")}</p>
        </div>
        <Badge tone={activeModel ? "success" : "warning"}>
          {activeModel ? activeModel.name : t("speech.noModelBadge")}
        </Badge>
      </div>

      <ul className="space-y-2">
        {models.map((m) => {
          const dl = downloads[m.id];
          const downloading = !m.installed && (dl?.state === "downloading" || m.received !== null);
          const received = dl?.state === "downloading" ? dl.received : (m.received ?? 0);
          const percent = m.size > 0 ? Math.min(100, Math.floor((received / m.size) * 100)) : 0;
          const inUse = overview?.selected === m.id;
          const recommended = installedCount === 0 && !m.installed && m.recommended.includes(lang);

          return (
            <li
              key={m.id}
              className="rounded-xl border border-line bg-panel/60 px-3.5 py-3 transition-colors"
            >
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[13px] font-semibold text-fg">{m.name}</span>
                    <span className="tabular text-[11.5px] text-fg-3">{formatSize(m.size)}</span>
                    {recommended && (
                      <span className="rounded bg-accent-soft px-1.5 py-px text-[10.5px] font-medium text-accent">
                        {t("speech.recommended")}
                      </span>
                    )}
                    {inUse && (
                      <span className="inline-flex items-center gap-0.5 rounded bg-accent-soft px-1.5 py-px text-[10.5px] font-medium text-accent">
                        <Check size={11} strokeWidth={2.5} />
                        {t("speech.inUse")}
                      </span>
                    )}
                  </div>
                  <p className="mt-1 text-[12px] leading-relaxed text-fg-2">
                    {m.desc[lang] ?? m.desc.en ?? ""}
                  </p>
                  <p className="mt-1 text-[11px] text-fg-3">
                    {formatLanguages(m.languages, lang, t("speech.manyLanguages"), (n) =>
                      t("speech.andMore", { n }),
                    )}
                    {m.license && (
                      <>
                        {" · "}
                        <button
                          type="button"
                          className="underline decoration-dotted underline-offset-2 hover:text-accent"
                          onClick={() => void openExternal(m.license_url || m.homepage)}
                        >
                          {m.license}
                        </button>
                      </>
                    )}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                  {!m.supported ? (
                    <span className="text-[11.5px] text-fg-3">{t("speech.needsUpdate")}</span>
                  ) : m.installed ? (
                    <>
                      {!inUse && (
                        <Button
                          size="sm"
                          variant="secondary"
                          busy={busy === `select:${m.id}`}
                          onClick={() => void runAction(`select:${m.id}`, () => api.speechSelect(m.id))}
                        >
                          {t("speech.use")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="ghost"
                        busy={busy === `remove:${m.id}`}
                        onClick={() => void runAction(`remove:${m.id}`, () => api.speechRemove(m.id))}
                      >
                        <Trash2 size={12.5} />
                        {t("common.delete")}
                      </Button>
                    </>
                  ) : downloading ? (
                    <span className="tabular inline-flex items-center gap-1.5 rounded-lg bg-hover px-2.5 py-1 text-[12px] text-fg-2">
                      <Spinner size={12} />
                      {percent}%
                    </span>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant={recommended ? "primary" : "secondary"}
                        onClick={() => startDownload(m)}
                      >
                        <Download size={12.5} />
                        {dl?.state === "failed" ? t("speech.retry") : t("speech.download")}
                      </Button>
                      {isTauri && (
                        <Button
                          size="sm"
                          variant="ghost"
                          busy={busy === `import:${m.id}`}
                          onClick={() => void importFolder(m)}
                        >
                          {t("speech.import")}
                        </Button>
                      )}
                    </>
                  )}
                </div>
              </div>

              {downloading && (
                <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-hover">
                  <div
                    className="h-full rounded-full bg-accent transition-[width] duration-200"
                    style={{ width: `${Math.max(2, percent)}%` }}
                  />
                </div>
              )}

              {dl?.state === "failed" && !m.installed && (
                <p className="mt-2 text-[11.5px] text-danger">
                  {t("speech.downloadFailed")}
                  {dl.error ? ` (${dl.error})` : ""}
                </p>
              )}
            </li>
          );
        })}
      </ul>

      {overview?.dir && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line pt-3">
          <span
            className="min-w-0 flex-1 select-text truncate font-mono text-[11px] text-fg-4"
            title={overview.dir}
          >
            {overview.dir}
          </span>
          {isTauri && (
            <Button size="sm" variant="secondary" onClick={() => void revealInDir(overview.dir)}>
              <FolderOpen size={13} />
              {t("speech.openFolder")}
            </Button>
          )}
        </div>
      )}

      <p className="text-[11px] leading-relaxed text-fg-3">{t("speech.privacy")}</p>
    </div>
  );
}

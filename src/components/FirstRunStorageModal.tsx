import { CheckCircle2, FolderOpen, HardDrive, RefreshCw, ShieldCheck, Sparkles } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { api, type DirsInfo, type TargetPreview } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatSize, isTauri, pickDirectory, setQuitting } from "../lib/platform";
import { toast } from "./Toast";
import { Button, cx, Field, Modal, Switch, TextInput } from "./ui";

export const STORAGE_ONBOARDING_KEY = "shibapix.onboarding.storageDone";
export const STORAGE_ONBOARDING_SETTING = "onboarding.storage_done";

export interface FirstRunCheckInput {
  localDone: boolean;
  settingDone: boolean;
  storageCount: number;
  itemCount: number;
  dirsInfo: DirsInfo;
}

/**
 * Show the first-run storage location prompt only for brand-new installs so existing users
 * upgrading from earlier versions are never interrupted.
 */
export function shouldPromptFirstRunStorage({
  localDone,
  settingDone,
  storageCount,
  itemCount,
  dirsInfo,
}: FirstRunCheckInput): boolean {
  if (localDone || settingDone) return false;
  if (storageCount > 0 || itemCount > 0) return false;
  if (dirsInfo.env_override || dirsInfo.custom_data_dir || dirsInfo.custom_cache_dir) return false;
  return true;
}

function sameDirText(a: string, b: string): boolean {
  const norm = (s: string) => s.trim().replace(/[\\/]+/g, "\\").replace(/\\$/, "").toLowerCase();
  return norm(a) === norm(b);
}

function joinCachePreview(dataPath: string): string {
  const trimmed = dataPath.trim().replace(/[\\/]+$/, "");
  if (!trimmed) return "";
  const sep = trimmed.includes("\\") ? "\\" : "/";
  return `${trimmed}${sep}cache`;
}

interface FirstRunStorageModalProps {
  open: boolean;
  dirsInfo: DirsInfo | null;
  onDone: () => void;
}

export function FirstRunStorageModal({ open, dirsInfo, onDone }: FirstRunStorageModalProps) {
  const t = useT();

  const volumes = useMemo(() => dirsInfo?.volumes ?? [], [dirsInfo?.volumes]);
  const recommendedVolume = useMemo(
    () => volumes.find((v) => !v.is_system && v.free_bytes >= 2 * 1024 * 1024 * 1024) ?? null,
    [volumes],
  );

  const [dataTarget, setDataTarget] = useState("");
  const [separateCache, setSeparateCache] = useState(false);
  const [cacheTarget, setCacheTarget] = useState("");
  const [dataPreview, setDataPreview] = useState<TargetPreview | null>(null);
  const [cachePreview, setCachePreview] = useState<TargetPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsRestart, setNeedsRestart] = useState(false);
  const [appliedPath, setAppliedPath] = useState("");

  useEffect(() => {
    if (!open || !dirsInfo) return;
    // Pre-select the largest non-system drive (e.g. D:\ShibaPixData) so Windows users can apply in one click.
    setDataTarget(recommendedVolume ? recommendedVolume.suggested_dir : dirsInfo.default_data_dir);
    setSeparateCache(false);
    setCacheTarget("");
    setDataPreview(null);
    setCachePreview(null);
    setBusy(false);
    setNeedsRestart(false);
    setAppliedPath("");
  }, [open, dirsInfo, recommendedVolume]);

  const isUsingDefaultData = Boolean(
    dirsInfo && dataTarget.trim() && sameDirText(dataTarget, dirsInfo.default_data_dir),
  );

  useEffect(() => {
    if (!open || !dirsInfo) return;
    const trimmed = dataTarget.trim();
    if (!trimmed || isUsingDefaultData) {
      setDataPreview(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void api
        .previewTargetDir("data", trimmed)
        .then((res) => alive && setDataPreview(res))
        .catch(() => alive && setDataPreview(null));
    }, 100);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, dirsInfo, dataTarget, isUsingDefaultData]);

  useEffect(() => {
    if (!open || !separateCache) {
      setCachePreview(null);
      return;
    }
    const trimmed = cacheTarget.trim();
    if (!trimmed) {
      setCachePreview(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void api
        .previewTargetDir("cache", trimmed)
        .then((res) => alive && setCachePreview(res))
        .catch(() => alive && setCachePreview(null));
    }, 100);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [open, separateCache, cacheTarget]);

  const persistOnboardingDone = async () => {
    localStorage.setItem(STORAGE_ONBOARDING_KEY, "1");
    await api.setSetting(STORAGE_ONBOARDING_SETTING, "1").catch(() => {});
  };

  const keepDefault = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await persistOnboardingDone();
      toast(t("onboarding.storageKeptDefault"));
      onDone();
    } finally {
      setBusy(false);
    }
  };

  const restartApp = async () => {
    if (!isTauri) {
      onDone();
      return;
    }
    try {
      await setQuitting(true);
      const { relaunch } = await import("@tauri-apps/plugin-process");
      await relaunch();
    } catch (err) {
      await setQuitting(false);
      toast(String(err), "error");
    }
  };

  const applySelection = async () => {
    if (!dirsInfo || busy) return;
    const wantCustomCache = separateCache && Boolean(cacheTarget.trim());
    const wantCustomData = Boolean(dataTarget.trim()) && !isUsingDefaultData;

    if (!wantCustomData && !wantCustomCache) {
      await keepDefault();
      return;
    }
    if (wantCustomData && dataPreview && !dataPreview.valid) return;
    if (wantCustomCache && cachePreview && !cachePreview.valid) return;

    setBusy(true);
    try {
      // Persist completion flag BEFORE snapshot so the relocated SQLite database already has it set.
      await persistOnboardingDone();

      let finalDataPath = dirsInfo.data_dir;
      let restartNeeded = false;

      if (wantCustomCache) {
        await api.migrateCacheDir(cacheTarget.trim(), false);
      }
      if (wantCustomData) {
        const res = await api.migrateDataDir(dataTarget.trim(), false);
        finalDataPath = res.new_path;
        restartNeeded = res.restart_required;
      }

      if (restartNeeded && isTauri) {
        setAppliedPath(finalDataPath);
        setNeedsRestart(true);
        // Trigger clean automatic restart right away; button remains visible as fallback.
        void restartApp();
      } else {
        toast(t("onboarding.storageApplied", { path: finalDataPath }));
        onDone();
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  if (!open || !dirsInfo) return null;

  const effectiveDataPath = isUsingDefaultData
    ? dirsInfo.default_data_dir
    : dataPreview?.resolved_path || dataTarget.trim() || dirsInfo.default_data_dir;
  const effectiveCachePath =
    separateCache && cacheTarget.trim()
      ? cachePreview?.resolved_path || cacheTarget.trim()
      : joinCachePreview(effectiveDataPath);

  const canApply =
    !busy &&
    Boolean(dataTarget.trim()) &&
    (isUsingDefaultData || !dataPreview || dataPreview.valid) &&
    (!separateCache || !cacheTarget.trim() || !cachePreview || cachePreview.valid);

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!busy && !needsRestart) void keepDefault();
      }}
      title={t("onboarding.storageTitle")}
      width="max-w-xl"
      footer={
        needsRestart ? (
          <Button variant="primary" onClick={() => void restartApp()}>
            <RefreshCw size={14} /> {t("settings.migrateRestartNow")}
          </Button>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={() => void keepDefault()}>
              {t("onboarding.storageUseDefault")}
            </Button>
            <Button
              variant="primary"
              busy={busy}
              disabled={!canApply}
              onClick={() => void applySelection()}
            >
              <CheckCircle2 size={14} />
              {isUsingDefaultData && !separateCache
                ? t("onboarding.storageStartNow")
                : t("onboarding.storageApply")}
            </Button>
          </>
        )
      }
    >
      {needsRestart ? (
        <div className="space-y-3 py-2 text-center">
          <div className="mx-auto flex size-12 items-center justify-center rounded-2xl bg-success/15 text-success">
            <CheckCircle2 size={24} />
          </div>
          <div className="text-[15px] font-semibold text-fg">{t("onboarding.storageRestartTitle")}</div>
          <p className="text-[12.5px] leading-relaxed text-fg-2">
            {t("onboarding.storageRestartHint")}
          </p>
          {appliedPath && (
            <div className="rounded-lg border border-line bg-hover/60 px-3 py-2 font-mono text-[11.5px] text-fg">
              {appliedPath}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {/* Intro banner explaining why choosing a non-system drive keeps Drive C clean */}
          <div className="flex items-start gap-3 rounded-xl border border-line bg-hover/45 p-3.5">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <HardDrive size={20} />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="text-[13.5px] font-semibold text-fg">{t("onboarding.storageHeadline")}</div>
              <p className="text-[12px] leading-relaxed text-fg-2">
                {t("onboarding.storageDesc")}
              </p>
            </div>
          </div>

          {/* 1-Click Local Drive Quick-Pick Cards (Windows fixed volumes with free space) */}
          {volumes.length > 0 && (
            <Field label={t("onboarding.storageQuickDrives")}>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {volumes.map((v) => {
                  const isRecommended = recommendedVolume?.root === v.root;
                  const targetForCard = v.is_system ? dirsInfo.default_data_dir : v.suggested_dir;
                  const active = sameDirText(dataTarget, targetForCard);
                  const usedPct = Math.min(
                    100,
                    Math.max(4, Math.round(((v.total_bytes - v.free_bytes) / Math.max(1, v.total_bytes)) * 100)),
                  );
                  return (
                    <button
                      key={v.root}
                      type="button"
                      disabled={busy}
                      onClick={() => setDataTarget(targetForCard)}
                      className={cx(
                        "flex flex-col rounded-xl border p-2.5 text-left transition-colors disabled:opacity-50",
                        active
                          ? "border-accent bg-accent-soft/35 ring-1 ring-accent/35"
                          : "border-line bg-hover/40 hover:bg-hover",
                      )}
                    >
                      <div className="flex items-center justify-between gap-1.5">
                        <span className="tabular text-[13.5px] font-bold text-fg">{v.root}</span>
                        {isRecommended ? (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-accent-strong px-1.5 py-0.5 text-[10px] font-semibold text-white">
                            <Sparkles size={9} /> {t("onboarding.storageRecommended")}
                          </span>
                        ) : v.is_system ? (
                          <span className="rounded-full bg-active px-1.5 py-0.5 text-[10px] font-medium text-fg-3">
                            {t("onboarding.storageSystemDrive")}
                          </span>
                        ) : null}
                      </div>
                      <div className="tabular mt-1.5 text-[11.5px] font-medium text-fg-2">
                        {t("onboarding.storageFree", { free: formatSize(v.free_bytes) })}
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-active">
                        <div
                          className={cx(
                            "h-full rounded-full",
                            v.is_system && usedPct > 78 ? "bg-warning" : active ? "bg-accent" : "bg-fg-3/50",
                          )}
                          style={{ width: `${usedPct}%` }}
                        />
                      </div>
                      <div className="tabular mt-1 text-[10px] text-fg-3">
                        {t("onboarding.storageTotal", { total: formatSize(v.total_bytes) })}
                      </div>
                    </button>
                  );
                })}
              </div>
            </Field>
          )}

          {/* Primary Data Directory Picker */}
          <Field label={t("onboarding.storageDataPath")}>
            <div className="flex gap-2">
              <TextInput
                className="flex-1 font-mono text-[12px]"
                value={dataTarget}
                disabled={busy}
                onChange={(e) => setDataTarget(e.target.value)}
                placeholder={recommendedVolume?.suggested_dir ?? dirsInfo.default_data_dir}
              />
              <Button
                disabled={busy}
                onClick={async () => {
                  const picked = await pickDirectory(dataTarget.trim() || undefined);
                  if (picked) setDataTarget(picked);
                }}
              >
                <FolderOpen size={14} /> {t("storage.pickFolder")}
              </Button>
            </div>
            {dataPreview && !dataPreview.valid && dataPreview.error && (
              <p className="mt-1.5 text-[11.5px] text-danger">{dataPreview.error}</p>
            )}
            {dataPreview?.valid && dataPreview.appended_subfolder && (
              <p className="mt-1.5 text-[11.5px] text-fg-3">
                {t("onboarding.storageAutoSubfolder", { path: dataPreview.resolved_path })}
              </p>
            )}
          </Field>

          {/* Optional Separate Cache Directory Toggle */}
          <div className="space-y-2.5 rounded-xl border border-line bg-hover/35 px-3.5 py-2.5">
            <div className="flex items-center justify-between gap-3">
              <div>
                <div className="text-[12.5px] font-medium text-fg">{t("onboarding.storageSeparateCache")}</div>
                <div className="text-[11px] text-fg-3">{t("onboarding.storageSeparateCacheHint")}</div>
              </div>
              <Switch
                checked={separateCache}
                disabled={busy}
                onChange={setSeparateCache}
                label={t("onboarding.storageSeparateCache")}
              />
            </div>

            {separateCache && (
              <div className="border-t border-line pt-2.5">
                <div className="flex gap-2">
                  <TextInput
                    className="flex-1 font-mono text-[12px]"
                    value={cacheTarget}
                    disabled={busy}
                    onChange={(e) => setCacheTarget(e.target.value)}
                    placeholder={
                      recommendedVolume ? `${recommendedVolume.root}ShibaPixCache` : dirsInfo.default_cache_dir
                    }
                  />
                  <Button
                    disabled={busy}
                    onClick={async () => {
                      const picked = await pickDirectory(cacheTarget.trim() || undefined);
                      if (picked) setCacheTarget(picked);
                    }}
                  >
                    <FolderOpen size={14} /> {t("storage.pickFolder")}
                  </Button>
                </div>
                {cachePreview && !cachePreview.valid && cachePreview.error && (
                  <p className="mt-1.5 text-[11.5px] text-danger">{cachePreview.error}</p>
                )}
              </div>
            )}
          </div>

          {/* Resolved Storage Preview Summary */}
          <div className="space-y-1 rounded-xl border border-line bg-surface/60 px-3.5 py-2.5 text-[11.5px]">
            <div className="flex items-center gap-1.5 font-medium text-fg-2">
              <ShieldCheck size={13} className="text-accent" />
              <span>{t("onboarding.storageSummaryTitle")}</span>
            </div>
            <div className="flex items-baseline gap-2 text-fg-3">
              <span className="shrink-0">{t("onboarding.storageSummaryData")}:</span>
              <span className="truncate font-mono text-fg">{effectiveDataPath}</span>
            </div>
            <div className="flex items-baseline gap-2 text-fg-3">
              <span className="shrink-0">{t("onboarding.storageSummaryCache")}:</span>
              <span className="truncate font-mono text-fg">{effectiveCachePath}</span>
            </div>
            <p className="pt-0.5 text-[11px] text-fg-3">{t("onboarding.storageChangeLater")}</p>
          </div>
        </div>
      )}
    </Modal>
  );
}

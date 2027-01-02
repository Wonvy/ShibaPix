import {
  AlertTriangle,
  ArrowUpCircle,
  AudioLines,
  Bot,
  Check,
  CloudSun,
  Copy,
  DatabaseBackup,
  Download,
  Film,
  FolderOpen,
  FolderSync,
  HardDrive,
  Info,
  Languages,
  Palette,
  RefreshCw,
  RotateCcw,
  ScanFace,
  ScrollText,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from "lucide-react";
import { type ChangeEvent, useEffect, useMemo, useRef, useState } from "react";
import CHANGELOG from "../../CHANGELOG.md?raw";
import pkg from "../../package.json";
import { ACCENT_PRESETS, accentKind, parseHex } from "../lib/accent";
import {
  api,
  type AppStatus,
  type CacheStats,
  type DirsInfo,
  type FaceClusterMode,
  type FaceModelPresetId,
  type LogSnapshot,
  type SemanticStatus,
  type TargetPreview,
} from "../lib/api";
import { builtinMessages, type MessageKey, useLang, useT } from "../lib/i18n";
import { exportFile, importFile, LangFileError, type LangPack, packCodeOf, packPref } from "../lib/langPack";
import { useLangPacks } from "../lib/langPacks";
import { formatSize, isTauri, pickDirectory, pickFile, revealInDir, saveTextFile, setQuitting } from "../lib/platform";
import { extractLocalizedChangelog } from "../lib/releaseNotes";
import { bumpThumbEpoch, type CloseBehavior, type LangPref, type SettingsTab, type ThemePref, useActivityStore, useUi } from "../lib/store";
import { checkForUpdate, useUpdater } from "../lib/updater";
import { AiSettings } from "./AiSettings";
import { BackupSettings } from "./BackupSettings";
import { SpeechSettings } from "./SpeechSettings";
import { WeatherSettings } from "./WeatherSettings";
import { toast } from "./Toast";
import { ReleaseNotesView } from "./UpdateDialog";
import {
  Badge,
  Button,
  cx,
  Field,
  Menu,
  MenuItem,
  MenuSeparator,
  Modal,
  Segmented,
  Select,
  SettingRow,
  Switch,
  TextInput,
} from "./ui";

const TOTAL_STRINGS = Object.keys(builtinMessages("en")).length;

interface SettingsDialogProps {
  status: AppStatus | null;
  onRefreshStatus: () => void;
}

export function SettingsDialog({ status, onRefreshStatus }: SettingsDialogProps) {
  const t = useT();
  const baseLang = useLang();
  const appVersion = status?.version ?? pkg.version;
  const localizedChangelog = useMemo(() => extractLocalizedChangelog(CHANGELOG, baseLang), [baseLang]);
  const modelDownload = useActivityStore((s) => s.modelDownload);
  const open = useUi((s) => s.settingsOpen);
  const tab = useUi((s) => s.settingsTab);
  const openSettings = useUi((s) => s.openSettings);

  const theme = useUi((s) => s.theme);
  const setTheme = useUi((s) => s.setTheme);
  const paperGrain = useUi((s) => s.paperGrain);
  const setPaperGrain = useUi((s) => s.setPaperGrain);
  const accent = useUi((s) => s.accent);
  const setAccent = useUi((s) => s.setAccent);
  const closeBehavior = useUi((s) => s.closeBehavior);
  const setCloseBehavior = useUi((s) => s.setCloseBehavior);
  const lang = useUi((s) => s.lang);
  const setLang = useUi((s) => s.setLang);
  const timeRuler = useUi((s) => s.timeRuler);
  const setTimeRuler = useUi((s) => s.setTimeRuler);

  const packs = useLangPacks((s) => s.packs);
  const addPack = useLangPacks((s) => s.add);
  const removePack = useLangPacks((s) => s.remove);
  const updater = useUpdater();

  const [customHex, setCustomHex] = useState(accentKind(accent) === "custom" ? accent : "#e4304d");
  const [ffmpegPath, setFfmpegPath] = useState("");
  const [ffmpegDownloading, setFfmpegDownloading] = useState(false);
  const [autoRecognise, setAutoRecognise] = useState(true);
  const [watchLocalFolders, setWatchLocalFolders] = useState(true);
  const [faceClusterMode, setFaceClusterMode] = useState<FaceClusterMode>("balanced");
  const [facePresetBusy, setFacePresetBusy] = useState<FaceModelPresetId | null>(null);
  const [cacheStats, setCacheStats] = useState<CacheStats | null>(null);
  const [dirsInfo, setDirsInfo] = useState<DirsInfo | null>(null);
  const [migrateKind, setMigrateKind] = useState<"data" | "cache" | null>(null);
  const [migrateReset, setMigrateReset] = useState(false);
  const [prewarming, setPrewarming] = useState(false);
  const [logSnap, setLogSnap] = useState<LogSnapshot | null>(null);
  const [logLevel, setLogLevel] = useState<"ALL" | "WARN" | "ERROR">("ALL");
  const [logsLoading, setLogsLoading] = useState(false);
  const [semanticStatus, setSemanticStatus] = useState<SemanticStatus | null>(null);
  const [semanticBusy, setSemanticBusy] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const loadSemantic = async () => {
    try {
      setSemanticStatus(await api.semanticStatus());
    } catch {
      /* ignore */
    }
  };

  const loadLogs = async (lvl: "ALL" | "WARN" | "ERROR" = logLevel) => {
    setLogsLoading(true);
    try {
      setLogSnap(await api.readLogs(500, lvl));
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setLogsLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    void api
      .getSettings()
      .then((s) => {
        if (typeof s.ffmpeg_path === "string") setFfmpegPath(s.ffmpeg_path);
        setAutoRecognise(s.auto_recognise !== false);
        setWatchLocalFolders(s.watch_local_folders !== false);
        if (
          s.face_cluster_mode === "loose" ||
          s.face_cluster_mode === "balanced" ||
          s.face_cluster_mode === "strict"
        ) {
          setFaceClusterMode(s.face_cluster_mode);
        }
      })
      .catch(() => {});
    void api.cacheStats().then(setCacheStats).catch(() => {});
    if (tab === "cache") {
      void api.dirsInfo().then(setDirsInfo).catch(() => {});
    }
    if (tab === "faces") {
      void loadSemantic();
    }
    if (tab === "logs") {
      void loadLogs(logLevel);
    }
  }, [open, tab, logLevel]);

  const navItems: { id: SettingsTab; label: string; icon: typeof Palette }[] = [
    { id: "appearance", label: t("settings.appearance"), icon: Palette },
    { id: "language", label: t("settings.language"), icon: Languages },
    { id: "media", label: t("settings.media"), icon: Film },
    { id: "weather", label: t("settings.weather"), icon: CloudSun },
    { id: "faces", label: t("settings.faces"), icon: ScanFace },
    { id: "speech", label: t("settings.speech"), icon: AudioLines },
    { id: "ai", label: t("ai.title"), icon: Bot },
    { id: "backup", label: t("backup.title"), icon: DatabaseBackup },
    { id: "cache", label: t("settings.cache"), icon: HardDrive },
    { id: "logs", label: t("settings.logs"), icon: ScrollText },
    { id: "about", label: t("settings.about"), icon: Info },
  ];

  const selectedLang: LangPref =
    packCodeOf(lang) && !packs.some((p) => packPref(p.code) === lang) ? "system" : lang;

  const exportLang = async (meta: Omit<LangPack, "messages">, messages: Record<string, string>) => {
    const saved = await saveTextFile(
      `shibapix-language-${meta.code}.json`,
      exportFile(meta, messages, status?.version),
      { name: "JSON", extensions: ["json"] },
    );
    if (saved) toast(t("langFile.exported"));
  };

  const onImportLangFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.currentTarget.files?.[0];
    e.currentTarget.value = "";
    if (!file) return;
    try {
      const report = importFile(await file.text(), builtinMessages("en"));
      addPack(report.pack);
      setLang(packPref(report.pack.code));
      toast(
        t("langFile.imported", {
          name: report.pack.name,
          used: report.used,
          total: report.total,
        }),
      );
    } catch (err) {
      const reason = err instanceof LangFileError ? err.reason : "format";
      toast(t(`langFile.error.${reason}` as MessageKey), "error");
    }
  };

  const saveFfmpeg = async (val: string) => {
    setFfmpegPath(val);
    await api.setSetting("ffmpeg_path", val.trim());
    bumpThumbEpoch();
    onRefreshStatus();
    toast(t("common.done"));
  };

  return (
    <Modal
      open={open}
      onClose={() => openSettings(false)}
      title={t("settings.title")}
      width="max-w-3xl"
    >
      <div className="flex min-h-[420px] gap-8">
        {/* Left tabs */}
        <nav className="flex -ml-2 w-40 shrink-0 flex-col gap-0.5">
          {navItems.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              onClick={() => openSettings(true, id)}
              className={cx(
                "flex h-8 items-center gap-2.5 rounded-lg px-2 text-[13px] font-medium transition-colors",
                tab === id
                  ? "bg-active text-fg"
                  : "text-fg-2 hover:bg-hover hover:text-fg",
              )}
            >
              <Icon size={15} className={cx("shrink-0", tab === id && "text-accent")} />
              <span className="truncate">{label}</span>
            </button>
          ))}
        </nav>

        {/* Right content */}
        <div className="min-w-0 flex-1">
          {tab === "appearance" && (
            <div>
              <SettingRow label={t("settings.theme")}>
                <Segmented<ThemePref>
                  value={theme}
                  onChange={setTheme}
                  options={[
                    { value: "system", label: t("settings.themeSystem") },
                    { value: "dark", label: t("settings.themeDark") },
                    { value: "light", label: t("settings.themeLight") },
                    { value: "paper", label: t("settings.themePaper") },
                  ]}
                />
              </SettingRow>

              {theme === "paper" && (
                <SettingRow label={t("settings.paperGrain")} hint={t("settings.paperGrainHint")}>
                  <Switch
                    label={t("settings.paperGrain")}
                    checked={paperGrain}
                    onChange={setPaperGrain}
                  />
                </SettingRow>
              )}

              <SettingRow label={t("settings.accent")} hint={t("settings.accentCustom")}>
                <div className="flex flex-col items-end gap-2.5">
                  <div className="flex flex-wrap justify-end gap-2.5">
                    {ACCENT_PRESETS.map((p) => {
                      const active = accentKind(accent) === p.id;
                      return (
                        <button
                          key={p.id}
                          type="button"
                          title={p.id}
                          onClick={() => setAccent(p.id)}
                          style={{ background: p.light }}
                          className={cx(
                            "flex size-5 items-center justify-center rounded-full text-white transition-opacity hover:opacity-80",
                            active && "ring-1 ring-fg-3 ring-offset-2 ring-offset-surface",
                          )}
                        >
                          {active && <Check size={11} strokeWidth={3} />}
                        </button>
                      );
                    })}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="color"
                      value={parseHex(customHex) ? customHex : "#e4304d"}
                      onChange={(e) => {
                        setCustomHex(e.target.value);
                        setAccent(e.target.value);
                      }}
                      className="size-7 cursor-pointer rounded border border-line-strong bg-transparent p-0.5"
                    />
                    <TextInput
                      className="h-7 w-24 font-mono text-[12px]"
                      value={customHex}
                      onChange={(e) => {
                        setCustomHex(e.target.value);
                        if (parseHex(e.target.value)) setAccent(e.target.value);
                      }}
                    />
                  </div>
                </div>
              </SettingRow>

              {isTauri && (
                <SettingRow label={t("settings.closeBehavior")} hint={t("settings.closeBehaviorHint")}>
                  <Segmented<CloseBehavior>
                    value={closeBehavior}
                    onChange={setCloseBehavior}
                    options={[
                      { value: "tray", label: t("settings.closeTray") },
                      { value: "quit", label: t("settings.closeQuit") },
                      { value: "ask", label: t("settings.closeAsk") },
                    ]}
                  />
                </SettingRow>
              )}

              <SettingRow label={t("timeRuler.setting")} hint={t("timeRuler.settingHint")}>
                <Switch
                  label={t("timeRuler.setting")}
                  checked={timeRuler}
                  onChange={setTimeRuler}
                />
              </SettingRow>
            </div>
          )}

          {tab === "language" && (
            <div>
              <SettingRow label={t("settings.lang")}>
                <Select
                  className="w-44"
                  value={selectedLang}
                  onChange={(e) => setLang(e.target.value as LangPref)}
                >
                  <option value="system">{t("settings.langSystem")}</option>
                  <option value="zh">中文</option>
                  <option value="en">English</option>
                  {packs.map((p) => (
                    <option key={p.code} value={packPref(p.code)}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              </SettingRow>

              <SettingRow label={t("langFile.title")} hint={t("langFile.hint")}>
                <div className="flex gap-2">
                  <Menu
                    align="end"
                    trigger={
                      <Button>
                        <Download size={14} /> {t("langFile.export")}
                      </Button>
                    }
                  >
                    <MenuItem
                      onSelect={() =>
                        void exportLang({ code: "xx", name: t("langFile.newName"), base: "zh" }, builtinMessages("zh"))
                      }
                    >
                      {t("langFile.exportFrom", { name: "中文" })}
                    </MenuItem>
                    <MenuItem
                      onSelect={() =>
                        void exportLang({ code: "xx", name: t("langFile.newName"), base: "en" }, builtinMessages("en"))
                      }
                    >
                      {t("langFile.exportFrom", { name: "English" })}
                    </MenuItem>
                    {packs.length > 0 && <MenuSeparator />}
                    {packs.map((p) => (
                      <MenuItem
                        key={p.code}
                        onSelect={() =>
                          void exportLang(p, { ...builtinMessages(p.base), ...p.messages })
                        }
                      >
                        {t("langFile.exportFrom", { name: p.name })}
                      </MenuItem>
                    ))}
                  </Menu>
                  <Button onClick={() => fileInput.current?.click()}>
                    <Upload size={14} /> {t("langFile.import")}
                  </Button>
                  <input
                    ref={fileInput}
                    type="file"
                    accept=".json,application/json"
                    className="hidden"
                    onChange={(e) => void onImportLangFile(e)}
                  />
                </div>
              </SettingRow>

              {packs.length > 0 && (
                <ul className="mt-2 space-y-1">
                  {packs.map((p) => {
                    const used = Object.keys(p.messages).length;
                    return (
                      <li
                        key={p.code}
                        className="flex items-center justify-between rounded-md px-2.5 py-1.5 text-[12.5px] hover:bg-hover"
                      >
                        <span>
                          {p.name} <span className="text-fg-3">· {p.code}</span>
                        </span>
                        <div className="flex items-center gap-3">
                          <span className="tabular text-[11.5px] text-fg-3">
                            {t("langFile.coverage", {
                              used,
                              total: TOTAL_STRINGS,
                              percent: Math.round((used / TOTAL_STRINGS) * 100),
                            })}
                          </span>
                          <button
                            type="button"
                            onClick={() => removePack(p.code)}
                            className="text-fg-3 hover:text-danger"
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          )}

          {tab === "media" && (
            <div className="space-y-2">
              <SettingRow label={t("settings.watchLocal")} hint={t("settings.watchLocalHint")}>
                <Switch
                  label={t("settings.watchLocal")}
                  checked={watchLocalFolders}
                  onChange={(on) => {
                    setWatchLocalFolders(on);
                    void api.setSetting("watch_local_folders", on).catch((err) => toast(String(err), "error"));
                  }}
                />
              </SettingRow>
              <SettingRow label="MozJPEG & oxipng">
                <Badge tone="success">{t("settings.toolBuiltin")}</Badge>
              </SettingRow>
              <SettingRow label="ImageMagick (HEIC / RAW)">
                <Badge tone={status?.tools.magick_path ? "success" : "neutral"}>
                  {status?.tools.magick_path ? t("settings.toolDetected") : t("settings.toolOptional")}
                </Badge>
              </SettingRow>
              {status?.tools.ffmpeg_path && (
                <SettingRow label={t("settings.hwEncoder")} hint={t("settings.hwEncoderHint")}>
                  <Badge
                    tone={
                      status.tools.hw_h265_encoder || status.tools.hw_h264_encoder
                        ? "success"
                        : "neutral"
                    }
                  >
                    {[status.tools.hw_h265_encoder, status.tools.hw_h264_encoder]
                      .filter(Boolean)
                      .join(" · ") || t("settings.hwEncoderNone")}
                  </Badge>
                </SettingRow>
              )}
              <div className="space-y-2.5 border-b border-line py-3 last:border-b-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="text-[13px] font-medium text-fg">
                      {t("settings.ffmpegPath")}
                    </span>
                    <Badge tone={status?.tools.ffmpeg_path ? "success" : "warning"}>
                      {status?.tools.ffmpeg_path ? t("settings.ffmpegReady") : t("settings.ffmpegMissing")}
                    </Badge>
                  </div>
                  {!status?.tools.ffmpeg_path && (
                    <Button
                      size="sm"
                      variant="primary"
                      busy={ffmpegDownloading}
                      onClick={async () => {
                        setFfmpegDownloading(true);
                        try {
                          await api.downloadFfmpeg();
                          bumpThumbEpoch();
                          onRefreshStatus();
                          toast(t("video.ffmpegBannerDone"));
                        } catch (err) {
                          toast(String(err), "error");
                        } finally {
                          setFfmpegDownloading(false);
                          useActivityStore.setState({ modelDownload: { active: false, model: "", percent: 0 } });
                        }
                      }}
                    >
                      {!ffmpegDownloading && <Download size={13} />}
                      {ffmpegDownloading
                        ? t("settings.ffmpegDownloading", {
                            percent: modelDownload.active && modelDownload.model === "ffmpeg" ? modelDownload.percent : 0,
                          })
                        : t("settings.ffmpegDownload")}
                    </Button>
                  )}
                </div>
                <div className="text-[12px] leading-relaxed text-fg-3">
                  {status?.tools.ffmpeg_version || t("settings.ffmpegHint")}
                </div>
                <div className="flex items-center gap-1.5">
                  <TextInput
                    className="min-w-0 flex-1 font-mono text-[12px]"
                    value={ffmpegPath}
                    onChange={(e) => setFfmpegPath(e.target.value)}
                    placeholder="ffmpeg"
                  />
                  <Button
                    size="sm"
                    onClick={async () => {
                      const picked = await pickFile();
                      if (picked) void saveFfmpeg(picked);
                    }}
                  >
                    <FolderOpen size={13} />
                  </Button>
                  <Button size="sm" variant="primary" onClick={() => void saveFfmpeg(ffmpegPath)}>
                    {t("common.save")}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {tab === "faces" && (() => {
            const fm = status?.face_models;
            const faceFullyReady = Boolean(fm?.landmarks_ready && fm?.embedder_ready);
            const faceNeedsUpgrade = Boolean(fm?.detector_ready && !fm?.landmarks_ready);
            const faceTotalBytes = (fm?.detector_bytes ?? 0) + (fm?.embedder_bytes ?? 0);
            const faceDownloading = facePresetBusy !== null || (modelDownload?.active && !semanticBusy && !ffmpegDownloading);

            const sm = semanticStatus?.models;
            const semanticReady = Boolean(sm?.visual_ready && sm?.text_ready && sm?.vocab_ready);
            const semanticTotalBytes = (sm?.visual_bytes ?? 0) + (sm?.text_bytes ?? 0);

            const triggerFaceDownload = async () => {
              const active = fm?.active_preset ?? "buffalo_s";
              setFacePresetBusy(active);
              try {
                await api.downloadFaceModels(active);
                onRefreshStatus();
                toast(t("people.modelsReady"));
              } catch (err) {
                toast(String(err), "error");
              } finally {
                setFacePresetBusy(null);
                useActivityStore.setState({ modelDownload: { active: false, model: "", percent: 0 } });
              }
            };

            const triggerSemanticDownload = async () => {
              setSemanticBusy(true);
              try {
                await api.downloadSemanticModels();
                await loadSemantic();
                onRefreshStatus();
                toast(t("semantic.modelsReady"));
              } catch (err) {
                toast(String(err), "error");
              } finally {
                setSemanticBusy(false);
              }
            };

            return (
              <div className="space-y-4">
                {/* Global Auto Background Recognition Toggle */}
                <div className="flex items-center justify-between gap-4 rounded-xl border border-line bg-panel/60 px-4 py-3">
                  <div className="min-w-0">
                    <div className="text-[13px] font-medium text-fg">{t("recognise.auto")}</div>
                    <div className="mt-0.5 text-[11.5px] leading-relaxed text-fg-3">
                      {t("recognise.autoHint")}
                    </div>
                  </div>
                  <Switch
                    label={t("recognise.auto")}
                    checked={autoRecognise}
                    onChange={(on) => {
                      setAutoRecognise(on);
                      void api.setSetting("auto_recognise", on).catch((err) => toast(String(err), "error"));
                    }}
                  />
                </div>

                {/* Card 1: Offline Face Recognition ONNX Models */}
                <section className="rounded-xl border border-line bg-panel/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ScanFace size={15} className="text-accent" />
                      <h3 className="text-[13px] font-semibold text-fg">
                        {t("settings.faceModelsTitle")}
                      </h3>
                    </div>
                    <Badge tone={faceFullyReady ? "success" : "warning"}>
                      {faceFullyReady ? (
                        <span className="inline-flex items-center gap-1">
                          <Check size={11} />
                          {t("settings.modelInstalled")}
                          {faceTotalBytes > 0 ? ` · ${formatSize(faceTotalBytes)}` : ""}
                        </span>
                      ) : faceNeedsUpgrade ? (
                        t("people.upgradeModels")
                      ) : (
                        t("semantic.notInstalled")
                      )}
                    </Badge>
                  </div>

                  <div className="mt-3 divide-y divide-line/60">
                    <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-fg">{t("people.presetLabel")}</div>
                        <div className="mt-0.5 text-[11.5px] text-fg-3">{t("people.presetHint")}</div>
                      </div>
                      <Segmented<FaceModelPresetId>
                        value={fm?.active_preset ?? "buffalo_s"}
                        onChange={async (preset) => {
                          const info = fm?.presets?.find((p) => p.id === preset);
                          setFacePresetBusy(preset);
                          try {
                            if (info?.ready) {
                              await api.selectFacePreset(preset);
                            } else {
                              await api.downloadFaceModels(preset);
                            }
                            onRefreshStatus();
                            toast(t("people.modelsReady"));
                          } catch (err) {
                            toast(String(err), "error");
                          } finally {
                            setFacePresetBusy(null);
                            useActivityStore.setState({ modelDownload: { active: false, model: "", percent: 0 } });
                          }
                        }}
                        options={[
                          { value: "buffalo_s", label: t("people.preset.buffalo_s.name") },
                          { value: "buffalo_l", label: t("people.preset.buffalo_l.name") },
                          { value: "antelopev2", label: t("people.preset.antelopev2.name") },
                        ]}
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3 py-2.5">
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-fg">{t("people.clusterModeLabel")}</div>
                        <div className="mt-0.5 text-[11.5px] text-fg-3">{t("people.clusterModeHint")}</div>
                      </div>
                      <Segmented<FaceClusterMode>
                        value={faceClusterMode}
                        onChange={(mode) => {
                          setFaceClusterMode(mode);
                          void api
                            .setSetting("face_cluster_mode", mode)
                            .then(() => toast(t("common.done")))
                            .catch((err) => toast(String(err), "error"));
                        }}
                        options={[
                          { value: "loose", label: t("people.clusterLoose") },
                          { value: "balanced", label: t("people.clusterBalanced") },
                          { value: "strict", label: t("people.clusterStrict") },
                        ]}
                      />
                    </div>
                  </div>

                  {/* Compact Model Component Status Pills */}
                  <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-surface/75 px-3 py-2 text-[12px]">
                      <span className="truncate text-fg-2">
                        {fm?.detector_label ?? "SCRFD-500M 5-pt"}
                      </span>
                      <Badge tone={fm?.landmarks_ready ? "success" : "warning"}>
                        {fm?.landmarks_ready
                          ? formatSize(fm.detector_bytes)
                          : fm?.detector_ready
                            ? `UltraFace ${formatSize(fm.detector_bytes)}`
                            : t("semantic.notInstalled")}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-surface/75 px-3 py-2 text-[12px]">
                      <span className="truncate text-fg-2">
                        {fm?.embedder_label ?? "MobileFaceNet"}
                      </span>
                      <Badge tone={fm?.embedder_ready ? "success" : "warning"}>
                        {fm?.embedder_ready
                          ? formatSize(fm.embedder_bytes)
                          : t("semantic.notInstalled")}
                      </Badge>
                    </div>
                  </div>

                  {/* Footer Actions: Primary CTA only when missing/upgradeable; calm secondary controls when installed */}
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-3">
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg-4" title={fm?.models_dir}>
                      {fm?.models_dir ?? ""}
                    </span>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {fm?.models_dir && (
                        <Button
                          size="sm"
                          variant={faceFullyReady ? "secondary" : "ghost"}
                          onClick={() => void revealInDir(fm.models_dir)}
                        >
                          <FolderOpen size={13} /> {t("settings.openDir")}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant={faceFullyReady ? "ghost" : "primary"}
                        busy={faceDownloading}
                        onClick={() => void triggerFaceDownload()}
                      >
                        {faceFullyReady ? <RefreshCw size={13} /> : <Download size={13} />}
                        {faceDownloading && modelDownload?.active
                          ? t("people.downloading", {
                              model: modelDownload.model,
                              percent: modelDownload.percent,
                            })
                          : faceFullyReady
                            ? t("settings.redownloadModel")
                            : faceNeedsUpgrade
                              ? t("people.upgradeModels")
                              : t("people.downloadModels")}
                      </Button>
                    </div>
                  </div>
                </section>

                {/* Card 2: Offline Semantic Image Search (Chinese-CLIP ONNX) */}
                <section className="rounded-xl border border-line bg-panel/60 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles size={15} className="text-accent" />
                      <h3 className="text-[13px] font-semibold text-fg">{t("semantic.title")}</h3>
                    </div>
                    <Badge tone={semanticReady ? "success" : "warning"}>
                      {semanticReady ? (
                        <span className="inline-flex items-center gap-1">
                          <Check size={11} />
                          {t("settings.modelInstalled")}
                          {semanticTotalBytes > 0 ? ` · ${formatSize(semanticTotalBytes)}` : ""}
                        </span>
                      ) : (
                        t("semantic.notInstalled")
                      )}
                    </Badge>
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-fg-3">{t("semantic.hint")}</p>

                  <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-surface/75 px-3 py-2 text-[12px]">
                      <span className="truncate text-fg-2">Chinese-CLIP Vision (ViT-B/16)</span>
                      <Badge tone={sm?.visual_ready ? "success" : "warning"}>
                        {sm?.visual_ready ? formatSize(sm.visual_bytes) : t("semantic.notInstalled")}
                      </Badge>
                    </div>
                    <div className="flex items-center justify-between gap-2 rounded-lg bg-surface/75 px-3 py-2 text-[12px]">
                      <span className="truncate text-fg-2">Chinese-CLIP Text + Vocab</span>
                      <Badge tone={sm?.text_ready && sm?.vocab_ready ? "success" : "warning"}>
                        {sm?.text_ready && sm?.vocab_ready
                          ? formatSize(sm.text_bytes)
                          : t("semantic.notInstalled")}
                      </Badge>
                    </div>
                  </div>

                  {semanticStatus && (
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-surface/55 px-3 py-2">
                      <div className="min-w-0">
                        <div className="text-[12px] font-medium text-fg">{t("semantic.indexProgress")}</div>
                        <div className="tabular text-[11px] text-fg-3">
                          {t("semantic.indexStats", {
                            indexed: semanticStatus.indexed,
                            waiting: semanticStatus.waiting,
                          })}
                        </div>
                      </div>
                      {semanticStatus.scanning ? (
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            await api.stopSemanticScan();
                            void loadSemantic();
                          }}
                        >
                          <Square size={12} /> {t("semantic.stopIndex")}
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant={semanticReady && semanticStatus.waiting > 0 ? "primary" : "secondary"}
                          disabled={!sm?.visual_ready || semanticStatus.waiting === 0}
                          onClick={async () => {
                            try {
                              await api.scanSemantic(false);
                              toast(t("semantic.indexStarted"));
                              void loadSemantic();
                            } catch (err) {
                              toast(String(err), "error");
                            }
                          }}
                        >
                          <RefreshCw size={12} /> {t("semantic.startIndex")}
                        </Button>
                      )}
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-line/60 pt-3">
                    <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-fg-4" title={sm?.models_dir}>
                      {sm?.models_dir ?? ""}
                    </span>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {sm?.models_dir && (
                        <Button
                          size="sm"
                          variant={semanticReady ? "secondary" : "ghost"}
                          onClick={() => void revealInDir(sm.models_dir)}
                        >
                          <FolderOpen size={13} /> {t("settings.openDir")}
                        </Button>
                      )}
                      <Menu
                        align="end"
                        trigger={
                          <Button size="sm" variant="ghost">
                            <Upload size={13} /> {t("semantic.importModel")}
                          </Button>
                        }
                      >
                        {(
                          [
                            ["visual", "visual.onnx"],
                            ["text", "text.onnx"],
                            ["vocab", "vocab.txt"],
                          ] as const
                        ).map(([kind, label]) => (
                          <MenuItem
                            key={kind}
                            onSelect={async () => {
                              const p = await pickFile();
                              if (!p) return;
                              try {
                                await api.importSemanticModel(kind, p);
                                await loadSemantic();
                                onRefreshStatus();
                                toast(t("common.done"));
                              } catch (err) {
                                toast(String(err), "error");
                              }
                            }}
                          >
                            {label}
                          </MenuItem>
                        ))}
                      </Menu>
                      <Button
                        size="sm"
                        variant={semanticReady ? "ghost" : "primary"}
                        busy={semanticBusy}
                        onClick={() => void triggerSemanticDownload()}
                      >
                        {semanticReady ? <RefreshCw size={13} /> : <Download size={13} />}
                        {semanticBusy && modelDownload?.active
                          ? t("people.downloading", {
                              model: modelDownload.model,
                              percent: modelDownload.percent,
                            })
                          : semanticReady
                            ? t("settings.redownloadModel")
                            : t("semantic.downloadModels")}
                      </Button>
                    </div>
                  </div>
                </section>
              </div>
            );
          })()}

          {tab === "speech" && <SpeechSettings onChanged={onRefreshStatus} />}

          {tab === "weather" && <WeatherSettings />}

          {tab === "ai" && <AiSettings />}

          {tab === "backup" && <BackupSettings />}

          {tab === "cache" && (
            <div>
              <SettingRow
                label={t("settings.ramCache")}
                hint={
                  cacheStats
                    ? t("settings.ramCacheHint", {
                        used: formatSize(cacheStats.ram_bytes),
                        budget: formatSize(cacheStats.ram_budget_bytes),
                        entries: cacheStats.ram_entries,
                        ramHits: cacheStats.ram_hits,
                        diskHits: cacheStats.disk_hits,
                        misses: cacheStats.misses,
                      })
                    : undefined
                }
              >
                <Badge tone="success">L1 RAM + L2 SSD</Badge>
              </SettingRow>
              <SettingRow
                label={t("settings.prewarm")}
                hint={t("settings.prewarmHint", { pending: cacheStats?.unthumbed_count ?? 0 })}
              >
                <Button
                  size="sm"
                  busy={prewarming}
                  onClick={async () => {
                    setPrewarming(true);
                    try {
                      await api.prewarmThumbs();
                      toast(t("settings.prewarming"));
                      setTimeout(() => void api.cacheStats().then(setCacheStats), 1500);
                    } finally {
                      setPrewarming(false);
                    }
                  }}
                >
                  {t("settings.prewarm")}
                </Button>
              </SettingRow>
              <SettingRow
                label={t("settings.dataDir")}
                hint={
                  <>
                    <span className="block break-all font-mono text-[11.5px]">
                      {dirsInfo?.data_dir ?? status?.data_dir ?? ""}
                      {dirsInfo ? ` (${formatSize(dirsInfo.data_bytes)})` : ""}
                    </span>
                    {dirsInfo?.env_override && (
                      <span className="mt-0.5 block text-[11.5px] text-warning">{t("settings.dirEnvLocked")}</span>
                    )}
                  </>
                }
              >
                <div className="flex flex-wrap justify-end gap-1.5">
                  {(dirsInfo?.data_dir ?? status?.data_dir) && (
                    <Button size="sm" onClick={() => void revealInDir((dirsInfo?.data_dir ?? status?.data_dir)!)}>
                      <FolderOpen size={13} /> {t("settings.openDir")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    disabled={Boolean(dirsInfo?.env_override)}
                    onClick={() => {
                      setMigrateReset(false);
                      setMigrateKind("data");
                    }}
                  >
                    <FolderSync size={13} /> {t("settings.changeDir")}
                  </Button>
                  {dirsInfo?.custom_data_dir && !dirsInfo.env_override && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setMigrateReset(true);
                        setMigrateKind("data");
                      }}
                    >
                      <RotateCcw size={13} /> {t("settings.resetDir")}
                    </Button>
                  )}
                </div>
              </SettingRow>
              <SettingRow
                label={t("settings.cacheDir")}
                hint={
                  <span className="block break-all font-mono text-[11.5px]">
                    {dirsInfo?.cache_dir ?? status?.cache_dir ?? ""} (
                    {formatSize(dirsInfo?.cache_bytes ?? cacheStats?.disk_cache_bytes ?? status?.cache_bytes ?? 0)})
                  </span>
                }
              >
                <div className="flex flex-wrap justify-end gap-1.5">
                  {(dirsInfo?.cache_dir ?? status?.cache_dir) && (
                    <Button size="sm" onClick={() => void revealInDir((dirsInfo?.cache_dir ?? status?.cache_dir)!)}>
                      <FolderOpen size={13} /> {t("settings.openDir")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    onClick={() => {
                      setMigrateReset(false);
                      setMigrateKind("cache");
                    }}
                  >
                    <FolderSync size={13} /> {t("settings.changeDir")}
                  </Button>
                  {dirsInfo?.custom_cache_dir && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setMigrateReset(true);
                        setMigrateKind("cache");
                      }}
                    >
                      <RotateCcw size={13} /> {t("settings.resetDir")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      const r = await api.clearThumbCache();
                      toast(`Freed ${formatSize(r.freed_bytes)}`);
                      onRefreshStatus();
                      void api.cacheStats().then(setCacheStats);
                      void api.dirsInfo().then(setDirsInfo);
                    }}
                  >
                    {t("storage.clearCache")}
                  </Button>
                </div>
              </SettingRow>
              <MigrateDirModal
                kind={migrateKind}
                reset={migrateReset}
                info={dirsInfo}
                onClose={() => setMigrateKind(null)}
                onDone={() => {
                  onRefreshStatus();
                  void api.cacheStats().then(setCacheStats);
                  void api.dirsInfo().then(setDirsInfo);
                }}
              />
            </div>
          )}

          {tab === "logs" && (
            <div className="flex flex-col gap-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-[12px] text-fg-3">{t("logs.hint")}</p>
                <span className="tabular text-[11.5px] text-fg-3">
                  {logSnap ? formatSize(logSnap.total_bytes) : ""}
                </span>
              </div>

              {logSnap?.has_crash && (
                <div className="flex items-center justify-between gap-2 rounded-xl bg-danger/10 px-3 py-2 text-[12px] text-danger">
                  <span>{t("logs.crashFound")}</span>
                  {logSnap.crash_file && (
                    <Button size="sm" variant="danger" onClick={() => void revealInDir(logSnap.crash_file!)}>
                      <FolderOpen size={12} /> crash.log
                    </Button>
                  )}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <Segmented
                  value={logLevel}
                  onChange={setLogLevel}
                  options={[
                    { value: "ALL", label: t("logs.all") },
                    { value: "WARN", label: t("logs.warn") },
                    { value: "ERROR", label: t("logs.error") },
                  ]}
                />
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button size="sm" busy={logsLoading} onClick={() => void loadLogs(logLevel)}>
                    <RefreshCw size={12.5} /> {t("common.refresh")}
                  </Button>
                  <Button
                    size="sm"
                    disabled={!logSnap || logSnap.lines.length === 0}
                    onClick={() =>
                      void navigator.clipboard
                        .writeText(logSnap?.lines.join("\n") ?? "")
                        .then(() => toast(t("logs.copied")), (e) => toast(String(e), "error"))
                    }
                  >
                    <Copy size={12.5} /> {t("logs.copy")}
                  </Button>
                  {logSnap?.dir && (
                    <Button size="sm" onClick={() => void revealInDir(logSnap.current_file || logSnap.dir)}>
                      <FolderOpen size={12.5} /> {t("logs.openDir")}
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="danger"
                    onClick={async () => {
                      const res = await api.clearLogs();
                      toast(t("logs.cleared", { size: formatSize(res.freed_bytes) }));
                      await loadLogs(logLevel);
                    }}
                  >
                    <Trash2 size={12.5} /> {t("logs.clear")}
                  </Button>
                </div>
              </div>

              {logSnap?.current_file && (
                <div className="truncate font-mono text-[11px] text-fg-3" title={logSnap.current_file}>
                  {logSnap.current_file}
                </div>
              )}

              <div className="h-[270px] overflow-auto rounded-xl bg-hover p-3 font-mono text-[11px] leading-relaxed">
                {!logSnap || logSnap.lines.length === 0 ? (
                  <div className="flex h-full items-center justify-center font-sans text-[12.5px] text-fg-3">
                    {t("logs.empty")}
                  </div>
                ) : (
                  logSnap.lines.map((line, i) => (
                    <div
                      key={i}
                      className={cx(
                        "whitespace-pre-wrap break-all",
                        (line.includes(" ERROR ") || line.includes("=== CRASH")) && "text-danger",
                        line.includes(" WARN ") && "text-amber-500",
                        !line.includes(" ERROR ") && !line.includes(" WARN ") && !line.includes("=== CRASH") && "text-fg-2",
                      )}
                    >
                      {line}
                    </div>
                  ))
                )}
              </div>
            </div>
          )}

          {tab === "about" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[15px] font-semibold text-fg">
                    {t("app.name")}{" "}
                    <span className="tabular font-mono text-[12px] font-normal text-fg-3">
                      v{appVersion}
                    </span>
                  </div>
                  <div className="mt-0.5 text-[12.5px] text-fg-3">{t("app.slogan")}</div>
                </div>
                <div className="flex items-center gap-2">
                  {updater.phase === "available" && updater.version && (
                    <Button variant="primary" onClick={() => updater.setDialogOpen(true)}>
                      <ArrowUpCircle size={14} /> {t("update.view")} (v{updater.version})
                    </Button>
                  )}
                  <Button
                    variant={updater.phase === "available" && updater.version ? "secondary" : "primary"}
                    busy={updater.phase === "checking"}
                    onClick={() => void checkForUpdate(true)}
                  >
                    <RefreshCw size={14} /> {t("update.check")}
                  </Button>
                </div>
              </div>
              {updater.skippedVersion && (
                <div className="flex items-center justify-between gap-2 rounded-xl border border-line bg-hover/60 px-3.5 py-2 text-[12px]">
                  <span className="text-fg-2">
                    {t("update.skippedBanner", { ver: updater.skippedVersion })}
                  </span>
                  <Button size="sm" variant="ghost" onClick={updater.clearSkippedVersion}>
                    {t("update.clearSkipped")}
                  </Button>
                </div>
              )}
              {updater.phase === "latest" && (
                <p className="text-[12px] text-success">{t("update.latest")}</p>
              )}
              {updater.phase === "error" && updater.error && (
                <p className="text-[12px] text-danger">
                  {t("update.error", { error: updater.error })}
                </p>
              )}
              <div className="max-h-[250px] overflow-y-auto rounded-xl border border-line bg-hover/70 p-4">
                <ReleaseNotesView text={localizedChangelog} />
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

function MigrateDirModal({
  kind,
  reset,
  info,
  onClose,
  onDone,
}: {
  kind: "data" | "cache" | null;
  reset: boolean;
  info: DirsInfo | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [target, setTarget] = useState("");
  const [preview, setPreview] = useState<TargetPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [needsRestart, setNeedsRestart] = useState(false);

  const isData = kind === "data";
  const currentPath = isData ? (info?.data_dir ?? "") : (info?.cache_dir ?? "");
  const defaultPath = isData ? (info?.default_data_dir ?? "") : (info?.default_cache_dir ?? "");
  const currentBytes = isData ? (info?.data_bytes ?? 0) : (info?.cache_bytes ?? 0);

  useEffect(() => {
    if (!kind) return;
    setTarget(reset ? defaultPath : "");
    setPreview(null);
    setBusy(false);
    setNeedsRestart(false);
  }, [kind, reset, defaultPath]);

  useEffect(() => {
    if (!kind) return;
    const trimmed = target.trim();
    if (!trimmed) {
      setPreview(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      void api
        .previewTargetDir(kind, trimmed)
        .then((res) => alive && setPreview(res))
        .catch(() => alive && setPreview(null));
    }, 120);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [kind, target]);

  const browse = async () => {
    const picked = await pickDirectory(target.trim() || currentPath || undefined);
    if (picked) setTarget(picked);
  };

  const restartApp = async () => {
    if (!isTauri) {
      onClose();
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

  const runMigration = async () => {
    if (!kind) return;
    setBusy(true);
    try {
      const res = isData
        ? await api.migrateDataDir(reset ? undefined : target.trim(), reset)
        : await api.migrateCacheDir(reset ? undefined : target.trim(), reset);
      const freed = formatSize(res.freed_bytes);
      if (res.restart_required) {
        setNeedsRestart(true);
        toast(t("settings.migrateDataDone", { path: res.new_path, freed }));
        onDone();
        setTimeout(() => void restartApp(), 650);
      } else {
        toast(t("settings.migrateCacheDone", { path: res.new_path, freed }));
        onDone();
        onClose();
      }
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setBusy(false);
    }
  };

  const canSubmit = !busy && !needsRestart && (reset || Boolean(target.trim() && (!preview || preview.valid)));

  return (
    <Modal
      open={Boolean(kind)}
      onClose={() => !busy && onClose()}
      title={t(isData ? "settings.migrateDataTitle" : "settings.migrateCacheTitle")}
      width="max-w-lg"
      footer={
        needsRestart ? (
          <Button variant="primary" onClick={() => void restartApp()}>
            <RefreshCw size={14} /> {t("settings.migrateRestartNow")}
          </Button>
        ) : (
          <>
            <Button variant="ghost" disabled={busy} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" busy={busy} disabled={!canSubmit} onClick={() => void runMigration()}>
              {busy ? t("settings.migrating") : t("settings.migrateStart")}
            </Button>
          </>
        )
      }
    >
      {kind && (
        <div className="space-y-4">
          <div className="rounded-xl bg-hover px-3.5 py-2.5 text-[12px]">
            <div className="text-fg-3">{t("settings.migrateCurrent")}</div>
            <div className="mt-0.5 break-all font-mono text-[11.5px] text-fg">
              {currentPath}
              <span className="ml-2 font-sans text-fg-3">({formatSize(currentBytes)})</span>
            </div>
          </div>

          {reset ? (
            <div className="space-y-2">
              <div className="rounded-xl border border-line px-3.5 py-2.5 text-[12px]">
                <div className="text-fg-3">{t("settings.migrateTarget")}</div>
                <div className="mt-0.5 break-all font-mono text-[11.5px] text-fg">{defaultPath}</div>
              </div>
              <p className="text-[12.5px] leading-relaxed text-fg-2">{t("settings.migrateResetConfirm")}</p>
            </div>
          ) : (
            <Field label={t("settings.migrateTarget")}>
              <div className="flex gap-2">
                <TextInput
                  autoFocus
                  disabled={busy}
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                  placeholder={isData ? "D:\\ShibaPixData" : "D:\\ShibaPixCache"}
                />
                <Button disabled={busy} onClick={() => void browse()}>
                  <FolderOpen size={14} /> {t("storage.pickFolder")}
                </Button>
              </div>
            </Field>
          )}

          {preview && !preview.valid && preview.error && (
            <div className="flex items-start gap-2 rounded-lg bg-danger/10 px-3 py-2 text-[12px] text-danger">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span>{preview.error}</span>
            </div>
          )}

          {!reset && preview && preview.valid && preview.appended_subfolder && (
            <div className="space-y-1 rounded-lg bg-hover px-3 py-2 text-[12px]">
              <div className="text-fg-3">{t("settings.migrateResolved")}</div>
              <div className="break-all font-mono text-[11.5px] text-fg">{preview.resolved_path}</div>
              <div className="text-[11.5px] text-fg-3">{t("settings.migrateSubfolderNote")}</div>
            </div>
          )}

          <div className="flex items-start gap-2 rounded-lg bg-accent-soft/20 px-3 py-2.5 text-[12px] leading-relaxed text-fg-2">
            <ShieldCheck size={15} className="mt-0.5 shrink-0 text-accent" />
            <span>{t(isData ? "settings.migrateDataSafeHint" : "settings.migrateCacheSafeHint")}</span>
          </div>
        </div>
      )}
    </Modal>
  );
}

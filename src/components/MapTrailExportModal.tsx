import { CheckCircle2, Clapperboard, Download, Film, FolderOpen, Sparkles, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, type MapTileProvider } from "../lib/api";
import {
  computeTrajectorySummary,
  EXPORT_ASPECT_SPECS,
  type ExportAspectId,
  type ExportQualityId,
  type GeoTrajectory,
  resolveExportDimensions,
  type TrajectoryOverlapMode,
} from "../lib/geoTrajectory";
import {
  buildOutroLabels,
  type CurrentMapView,
  exportTrajectoryVideo,
  formatDistanceKm,
  type Rgb,
} from "../lib/geoTrajectoryRender";
import { useLang, useT } from "../lib/i18n";
import { isTauri, revealInDir } from "../lib/platform";
import { useActivityStore } from "../lib/store";
import { toast } from "./Toast";
import { Button, cx, Field, Modal, Segmented, Slider, Switch } from "./ui";

const ASPECT_KEY_MAP: Record<ExportAspectId, string> = {
  "16:9": "map.exportAspect16_9",
  "9:16": "map.exportAspect9_16",
  "3:4": "map.exportAspect3_4",
  "4:3": "map.exportAspect4_3",
  "1:1": "map.exportAspect1_1",
  "21:9": "map.exportAspect21_9",
};

const DURATION_PRESETS = [6, 10, 15, 30, 60] as const;
const MIN_DURATION_SEC = 3;
const MAX_DURATION_SEC = 180;

interface MapTrailExportModalProps {
  open: boolean;
  onClose: () => void;
  trajectory: GeoTrajectory;
  initialOverlapMode: TrajectoryOverlapMode;
  initialAspect?: ExportAspectId;
  initialCinematic?: boolean;
  provider: MapTileProvider;
  overlayProvider?: MapTileProvider;
  maxZoom: number;
  browserTone?: string;
  attributionText: string;
  isDarkTile: boolean;
  baseRgb: Rgb;
  getCurrentView: () => CurrentMapView | undefined;
}

export function MapTrailExportModal({
  open,
  onClose,
  trajectory,
  initialOverlapMode,
  initialAspect = "16:9",
  initialCinematic = true,
  provider,
  overlayProvider,
  maxZoom,
  browserTone,
  attributionText,
  isDarkTile,
  baseRgb,
  getCurrentView,
}: MapTrailExportModalProps) {
  const t = useT();
  const lang = useLang();
  const modelDownload = useActivityStore((s) => s.modelDownload);

  const suggestedDuration = Math.max(
    10,
    Math.min(30, Math.round(trajectory.stops.length * 0.55) + 3),
  );
  const [durationSec, setDurationSec] = useState<number>(suggestedDuration);
  const [aspect, setAspect] = useState<ExportAspectId>(initialAspect);
  const [quality, setQuality] = useState<ExportQualityId>("1080p");
  const [fps, setFps] = useState<30 | 60>(30);
  const [overlapMode, setOverlapMode] = useState<TrajectoryOverlapMode>(initialOverlapMode);
  const [scope, setScope] = useState<"fit" | "view">("fit");
  const [cinematicCamera, setCinematicCamera] = useState<boolean>(initialCinematic);
  const [showDateClock, setShowDateClock] = useState(true);
  const [showArrivalCard, setShowArrivalCard] = useState(true);
  const [showHud, setShowHud] = useState(true);
  const [showOutro, setShowOutro] = useState(true);

  const [exporting, setExporting] = useState(false);
  const [progress, setProgress] = useState<{
    phase: "tiles" | "thumbs" | "encoding" | "finalizing";
    percent: number;
    frame?: number;
    totalFrames?: number;
  } | null>(null);
  const [donePath, setDonePath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [needsFfmpeg, setNeedsFfmpeg] = useState(false);
  const [installingFfmpeg, setInstallingFfmpeg] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    setOverlapMode(initialOverlapMode);
    setAspect(initialAspect);
    setCinematicCamera(initialCinematic);
    setDonePath(null);
    setError(null);
    setNeedsFfmpeg(false);
    setProgress(null);
  }, [open, initialOverlapMode, initialAspect, initialCinematic]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const dims = resolveExportDimensions(aspect, quality);
  const safeDuration = Math.max(MIN_DURATION_SEC, Math.min(MAX_DURATION_SEC, Math.round(durationSec) || 15));
  const totalFrames = safeDuration * fps;
  const estOutroSec = showOutro ? Math.min(3.4, Math.max(1.8, safeDuration * 0.24)) : 0;
  const estAnimSec = Math.max(1, safeDuration - estOutroSec);
  const secPerStop = trajectory.stops.length > 0 ? estAnimSec / trajectory.stops.length : estAnimSec;

  const summary = useMemo(
    () => computeTrajectorySummary(trajectory, lang),
    [trajectory, lang],
  );

  const startExport = async () => {
    if (exporting) return;
    setError(null);
    setNeedsFfmpeg(false);
    setDonePath(null);
    const ac = new AbortController();
    abortRef.current = ac;
    setExporting(true);
    setProgress({ phase: "tiles", percent: 0 });

    const outroLabels = buildOutroLabels(summary, lang, {
      eyebrow: t("map.summaryEyebrow"),
      title: t("map.summaryTitle"),
      spanDays: (days) => t("map.summarySpanDays", { days }),
      photos: t("map.summaryPhotos"),
      includingVideos: (n) => t("map.summaryIncludingVideos", { n }),
      cities: t("map.summaryCities"),
      places: t("map.summaryPlaces"),
      countriesSub: (n) => t("map.summaryCountries", { n }),
      stopsSub: (n) => t("map.summaryStopsSub", { n }),
      distance: t("map.summaryDistance"),
      legsSub: (n) => t("map.summaryLegsSub", { n }),
      peakRoute: t("map.summaryPeakRoute"),
      stopsLabel: t("map.summaryStops"),
      yearsSub: (n) => t("map.summaryYears", { n }),
      topCities: t("map.summaryTopCities"),
      mostRepeated: t("map.summaryMostRepeated"),
      passes: (n) => t("map.trailRoutePasses", { n }),
      unknownPlace: t("map.trailUnknownPlace"),
    });

    try {
      const res = await exportTrajectoryVideo({
        trajectory,
        durationSec: safeDuration,
        fps,
        width: dims.width,
        height: dims.height,
        overlapMode,
        scope,
        currentView: scope === "view" ? getCurrentView() : undefined,
        cinematicCamera,
        showArrivalCard,
        showDateClock,
        showHud,
        showOutro,
        provider,
        overlayProvider,
        maxZoom,
        browserTone,
        attributionText,
        isDarkTile,
        baseRgb,
        lang,
        labels: {
          unknownPlace: t("map.trailUnknownPlace"),
          stopProgress: (cur, total) => t("map.trailStopProgress", { cur, total }),
          visitCount: (n) => t("map.trailVisitCount", { n }),
          maxOverlap: (n) => t("map.trailMaxOverlap", { n }),
          outro: outroLabels,
        },
        onProgress: setProgress,
        signal: ac.signal,
      });
      if (res.saved) {
        setDonePath(res.path ?? "");
        toast(t("map.exportDone"));
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        // User cancelled cleanly
      } else {
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes("FFMPEG_MISSING")) {
          setNeedsFfmpeg(true);
        }
        setError(msg.replace(/^FFMPEG_MISSING:\s*/, ""));
      }
    } finally {
      abortRef.current = null;
      setExporting(false);
    }
  };

  const installFfmpeg = async () => {
    setInstallingFfmpeg(true);
    setError(null);
    try {
      await api.downloadFfmpeg();
      setNeedsFfmpeg(false);
      toast(t("settings.ffmpegDownloaded"));
    } catch (err) {
      setError(String(err));
    } finally {
      setInstallingFfmpeg(false);
      useActivityStore.setState({ modelDownload: { active: false, model: "", percent: 0 } });
    }
  };

  const phaseLabel =
    progress?.phase === "tiles"
      ? t("map.exportPhaseTiles")
      : progress?.phase === "thumbs"
        ? t("map.exportPhaseThumbs")
        : progress?.phase === "encoding"
          ? t("map.exportPhaseEncoding", {
              frame: progress.frame ?? 0,
              total: progress.totalFrames ?? totalFrames,
            })
          : progress?.phase === "finalizing"
            ? t("map.exportPhaseFinalizing")
            : "";

  const dlPercent =
    modelDownload.active && modelDownload.model === "ffmpeg" ? modelDownload.percent : 0;

  // Miniature framing preview dimensions inside an 88px tall preview strip
  const aspectSpec = EXPORT_ASPECT_SPECS.find((s) => s.id === aspect) ?? EXPORT_ASPECT_SPECS[0]!;
  const ratio = aspectSpec.wRatio / aspectSpec.hRatio;
  const prevH = ratio >= 1 ? Math.min(68, Math.round(118 / ratio)) : 74;
  const prevW = Math.round(prevH * ratio);

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!exporting) onClose();
      }}
      title={t("map.exportTitle")}
      width="max-w-xl"
      footer={
        exporting ? (
          <Button variant="danger" onClick={() => abortRef.current?.abort()}>
            {t("map.exportCancel")}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("common.close")}
            </Button>
            {donePath && isTauri && (
              <Button variant="secondary" onClick={() => void revealInDir(donePath)}>
                <FolderOpen size={14} /> {t("batch.reveal")}
              </Button>
            )}
            <Button variant="primary" onClick={() => void startExport()}>
              <Film size={14} /> {t("map.exportStart")}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        {/* Aspect Ratio Selector + Live Composition Framing Preview */}
        <Field label={t("map.exportAspect")}>
          <div className="space-y-2.5">
            <div className="grid grid-cols-3 gap-1.5 sm:grid-cols-6">
              {EXPORT_ASPECT_SPECS.map((spec) => {
                const active = aspect === spec.id;
                const r = spec.wRatio / spec.hRatio;
                const iconH = r >= 1 ? Math.max(10, Math.round(20 / r)) : 20;
                const iconW = Math.max(10, Math.round(iconH * r));
                return (
                  <button
                    key={spec.id}
                    type="button"
                    disabled={exporting}
                    onClick={() => setAspect(spec.id)}
                    className={cx(
                      "flex flex-col items-center justify-center gap-1 rounded-xl px-2 py-2 text-center transition-colors disabled:opacity-50",
                      active
                        ? "bg-active text-accent ring-1 ring-accent/45"
                        : "bg-hover text-fg-2 hover:text-fg",
                    )}
                  >
                    <div className="flex h-6 items-center justify-center">
                      <span
                        className={cx(
                          "block rounded-[3px] border-[1.5px]",
                          active ? "border-accent bg-accent/15" : "border-fg-3/60",
                        )}
                        style={{ width: iconW, height: iconH }}
                      />
                    </div>
                    <div className="tabular text-[12px] font-semibold leading-none">{spec.id}</div>
                    <div className="truncate text-[10px] leading-none text-fg-3">
                      {t(ASPECT_KEY_MAP[spec.id] as Parameters<typeof t>[0])}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Compact Live Framing + Summary Glance Strip */}
            <div className="flex items-center gap-3.5 rounded-xl border border-line bg-hover/40 px-3.5 py-2.5">
              <div className="flex h-[78px] w-[126px] shrink-0 items-center justify-center">
                <div
                  className={cx(
                    "relative overflow-hidden rounded-md border shadow-xs transition-all duration-200",
                    isDarkTile
                      ? "border-white/15 bg-[#14171f]"
                      : "border-black/15 bg-[#ece8df]",
                  )}
                  style={{ width: prevW, height: prevH }}
                >
                  {/* Simulated curved route */}
                  <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    className="absolute inset-0 size-full"
                  >
                    <path
                      d="M 18 76 Q 48 34 82 28"
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth="3.5"
                      strokeLinecap="round"
                      opacity="0.9"
                    />
                    <circle cx="18" cy="76" r="4" fill="#fff" stroke="var(--accent)" strokeWidth="2" />
                    <circle cx="82" cy="28" r="4.5" fill="#fff" stroke="var(--accent)" strokeWidth="2.2" />
                  </svg>
                  {/* Fixed top-left rolling Year/Date preview */}
                  {showDateClock && (
                    <div
                      className={cx(
                        "absolute left-1.5 top-1.5 rounded px-1 py-0.5 leading-none",
                        isDarkTile ? "bg-black/75 text-white" : "bg-white/85 text-black",
                      )}
                    >
                      <div className="tabular text-[8px] font-bold">
                        {new Date(trajectory.endTime * 1000).getFullYear()}
                      </div>
                      <div className="tabular mt-px text-[5.5px] opacity-75">
                        {lang === "zh" ? "08月15日" : "08·15"}
                      </div>
                    </div>
                  )}
                  {/* Mini arrival card indicator */}
                  {showArrivalCard && (
                    <div
                      className={cx(
                        "absolute bottom-2.5 right-1.5 h-3 w-8 rounded-[3px]",
                        isDarkTile ? "bg-white/25" : "bg-black/20",
                      )}
                    />
                  )}
                  {/* Bottom progress bar */}
                  {showHud && (
                    <div className="absolute inset-x-0 bottom-0 h-[2px] bg-accent/85" />
                  )}
                </div>
              </div>

              <div className="min-w-0 flex-1 space-y-1 text-[11.5px]">
                <div className="flex flex-wrap items-center gap-1.5 font-medium text-fg">
                  <span>{t("map.exportPreviewTitle")}</span>
                  <span className="tabular rounded bg-active px-1.5 py-0.5 text-[10.5px] font-semibold text-accent">
                    {dims.width}×{dims.height}
                  </span>
                  {cinematicCamera && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-accent">
                      <Clapperboard size={10} /> {t("map.cinematicShort")}
                    </span>
                  )}
                  {showOutro && (
                    <span className="inline-flex items-center gap-1 rounded-full bg-accent-soft px-2 py-0.5 text-[10px] font-semibold text-accent">
                      <Sparkles size={10} /> {t("map.exportPreviewOutro")}
                    </span>
                  )}
                </div>
                <div className="tabular text-[11px] text-fg-3">
                  {t("map.summaryPhotos")} {summary.totalItems.toLocaleString()} ·{" "}
                  {summary.hasNamedCities ? t("map.summaryCities") : t("map.summaryPlaces")}{" "}
                  {summary.hasNamedCities ? summary.cityCount : summary.placeCount} ·{" "}
                  {formatDistanceKm(summary.totalDistanceKm)}
                </div>
              </div>
            </div>
          </div>
        </Field>

        {/* Duration selector: presets + slider + custom number input */}
        <Field
          label={t("map.exportDuration")}
          hint={
            showOutro
              ? t("map.exportPaceHintOutro", {
                  stops: trajectory.stops.length,
                  animSec: estAnimSec.toFixed(1),
                  outroSec: estOutroSec.toFixed(1),
                  frames: totalFrames,
                })
              : t("map.exportPaceHint", {
                  stops: trajectory.stops.length,
                  sec: secPerStop < 1 ? secPerStop.toFixed(2) : secPerStop.toFixed(1),
                  frames: totalFrames,
                })
          }
        >
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {DURATION_PRESETS.map((sec) => {
                const active = safeDuration === sec;
                return (
                  <button
                    key={sec}
                    type="button"
                    disabled={exporting}
                    onClick={() => setDurationSec(sec)}
                    className={cx(
                      "tabular rounded-lg px-2.5 py-1 text-[12px] font-medium transition-colors disabled:opacity-50",
                      active
                        ? "bg-accent-strong text-white"
                        : "bg-hover text-fg-2 hover:bg-active hover:text-fg",
                    )}
                  >
                    {t("map.exportSec", { n: sec })}
                  </button>
                );
              })}
              <div className="ml-auto flex items-center gap-1.5">
                <input
                  type="number"
                  min={MIN_DURATION_SEC}
                  max={MAX_DURATION_SEC}
                  value={durationSec}
                  disabled={exporting}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    if (Number.isFinite(v)) setDurationSec(v);
                  }}
                  onBlur={() => setDurationSec(safeDuration)}
                  className="tabular h-7 w-16 rounded-lg border border-line bg-bg px-2 text-right text-[12.5px] font-medium text-fg outline-none focus:border-accent disabled:opacity-50"
                />
                <span className="text-[12px] text-fg-3">{t("map.exportSecUnit")}</span>
              </div>
            </div>
            <Slider
              value={safeDuration}
              min={MIN_DURATION_SEC}
              max={MAX_DURATION_SEC}
              step={1}
              onChange={(v) => {
                if (!exporting) setDurationSec(v);
              }}
              label={t("map.exportDuration")}
            />
          </div>
        </Field>

        {/* Quality, FPS, Framing Scope & Overlap Style */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <Field label={t("map.exportQuality")}>
            <Segmented
              value={quality}
              options={[
                { value: "720p", label: "720P" },
                { value: "1080p", label: "1080P" },
              ]}
              onChange={(v) => {
                if (!exporting) setQuality(v === "720p" ? "720p" : "1080p");
              }}
            />
          </Field>
          <Field label={t("map.exportFps")}>
            <Segmented
              value={String(fps)}
              options={[
                { value: "30", label: "30 fps" },
                { value: "60", label: "60 fps" },
              ]}
              onChange={(v) => {
                if (!exporting) setFps(v === "60" ? 60 : 30);
              }}
            />
          </Field>
          <Field label={t("map.exportScope")}>
            <Segmented
              value={scope}
              options={[
                { value: "fit", label: t("map.exportScopeFit") },
                { value: "view", label: t("map.exportScopeView") },
              ]}
              onChange={(v) => {
                if (!exporting) setScope(v);
              }}
            />
          </Field>
        </div>

        {/* Overlap mode */}
        <Field label={t("map.trailOverlapHint")}>
          <Segmented
            value={overlapMode}
            options={[
              { value: "depth", label: t("map.trailOverlapDepth") },
              { value: "width", label: t("map.trailOverlapWidth") },
              { value: "both", label: t("map.trailOverlapBoth") },
            ]}
            onChange={(v) => {
              if (!exporting) setOverlapMode(v);
            }}
          />
        </Field>

        {/* Overlay & Outro toggles */}
        <div className="space-y-2 rounded-xl border border-line bg-hover/40 px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-[12.5px] font-medium text-fg">{t("map.exportCinematic")}</div>
              <div className="text-[11px] text-fg-3">{t("map.exportCinematicHint")}</div>
            </div>
            <Switch
              checked={cinematicCamera}
              disabled={exporting}
              onChange={setCinematicCamera}
              label={t("map.exportCinematic")}
            />
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line pt-2">
            <span className="text-[12.5px] text-fg">{t("map.exportShowClock")}</span>
            <Switch
              checked={showDateClock}
              disabled={exporting}
              onChange={setShowDateClock}
              label={t("map.exportShowClock")}
            />
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line pt-2">
            <span className="text-[12.5px] text-fg">{t("map.exportShowCard")}</span>
            <Switch
              checked={showArrivalCard}
              disabled={exporting}
              onChange={setShowArrivalCard}
              label={t("map.exportShowCard")}
            />
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line pt-2">
            <span className="text-[12.5px] text-fg">{t("map.exportShowHud")}</span>
            <Switch
              checked={showHud}
              disabled={exporting}
              onChange={setShowHud}
              label={t("map.exportShowHud")}
            />
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-line pt-2">
            <span className="text-[12.5px] font-medium text-fg">{t("map.exportShowOutro")}</span>
            <Switch
              checked={showOutro}
              disabled={exporting}
              onChange={setShowOutro}
              label={t("map.exportShowOutro")}
            />
          </div>
        </div>

        {/* Live Export Progress */}
        {exporting && progress && (
          <div className="space-y-1.5 rounded-xl border border-line bg-surface p-3">
            <div className="flex items-center justify-between text-[12px]">
              <span className="text-fg-2">{phaseLabel}</span>
              <span className="tabular font-semibold text-accent">{progress.percent}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-active">
              <div
                className="h-full bg-accent transition-[width] duration-150"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}

        {/* Done banner */}
        {!exporting && donePath !== null && (
          <div className="flex items-start gap-2.5 rounded-xl border border-success/35 bg-success/10 px-3.5 py-2.5 text-[12.5px] text-fg">
            <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-success" />
            <div className="min-w-0 flex-1">
              <div className="font-medium text-success">{t("map.exportDone")}</div>
              {donePath && (
                <div className="mt-0.5 truncate font-mono text-[11px] text-fg-2">{donePath}</div>
              )}
            </div>
          </div>
        )}

        {/* Error & Optional One-Click FFmpeg Install */}
        {!exporting && error && (
          <div className="space-y-2 rounded-xl border border-danger/35 bg-danger/10 px-3.5 py-2.5 text-[12.5px] text-fg">
            <div className="flex items-start gap-2">
              <TriangleAlert size={15} className="mt-0.5 shrink-0 text-danger" />
              <span className="min-w-0 flex-1 break-words text-fg-2">{error}</span>
            </div>
            {needsFfmpeg && (
              <div className="flex items-center gap-2 pl-5">
                <Button
                  size="sm"
                  variant="primary"
                  disabled={installingFfmpeg}
                  onClick={() => void installFfmpeg()}
                >
                  <Download size={13} />{" "}
                  {installingFfmpeg
                    ? `${t("settings.ffmpegDownloading")} ${dlPercent > 0 ? `${dlPercent}%` : ""}`
                    : t("settings.ffmpegDownload")}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

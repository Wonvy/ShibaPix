import { CheckCircle2, Download, Film, FolderOpen, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type MapTileProvider } from "../lib/api";
import type { GeoTrajectory, TrajectoryOverlapMode } from "../lib/geoTrajectory";
import {
  type CurrentMapView,
  exportTrajectoryVideo,
  type Rgb,
} from "../lib/geoTrajectoryRender";
import { useLang, useT } from "../lib/i18n";
import { isTauri, revealInDir } from "../lib/platform";
import { useActivityStore } from "../lib/store";
import { toast } from "./Toast";
import { Button, cx, Field, Modal, Segmented, Slider, Switch } from "./ui";

type ExportPresetId = "1080p_land" | "720p_land" | "1080p_port" | "1080p_sq";

const EXPORT_PRESETS: Record<ExportPresetId, { width: number; height: number; key: string }> = {
  "1080p_land": { width: 1920, height: 1080, key: "map.exportRes1080Land" },
  "720p_land": { width: 1280, height: 720, key: "map.exportRes720Land" },
  "1080p_port": { width: 1080, height: 1920, key: "map.exportRes1080Port" },
  "1080p_sq": { width: 1080, height: 1080, key: "map.exportRes1080Sq" },
};

const DURATION_PRESETS = [5, 10, 15, 30, 60] as const;
const MIN_DURATION_SEC = 3;
const MAX_DURATION_SEC = 180;

interface MapTrailExportModalProps {
  open: boolean;
  onClose: () => void;
  trajectory: GeoTrajectory;
  initialOverlapMode: TrajectoryOverlapMode;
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
    8,
    Math.min(30, Math.round(trajectory.stops.length * 0.45)),
  );
  const [durationSec, setDurationSec] = useState<number>(suggestedDuration);
  const [preset, setPreset] = useState<ExportPresetId>("1080p_land");
  const [fps, setFps] = useState<30 | 60>(30);
  const [overlapMode, setOverlapMode] = useState<TrajectoryOverlapMode>(initialOverlapMode);
  const [scope, setScope] = useState<"fit" | "view">("fit");
  const [showArrivalCard, setShowArrivalCard] = useState(true);
  const [showHud, setShowHud] = useState(true);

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
    setDonePath(null);
    setError(null);
    setNeedsFfmpeg(false);
    setProgress(null);
  }, [open, initialOverlapMode]);

  useEffect(() => () => abortRef.current?.abort(), []);

  const dims = EXPORT_PRESETS[preset];
  const safeDuration = Math.max(MIN_DURATION_SEC, Math.min(MAX_DURATION_SEC, Math.round(durationSec) || 15));
  const totalFrames = safeDuration * fps;
  const secPerStop = trajectory.stops.length > 0 ? safeDuration / trajectory.stops.length : safeDuration;

  const startExport = async () => {
    if (exporting) return;
    setError(null);
    setNeedsFfmpeg(false);
    setDonePath(null);
    const ac = new AbortController();
    abortRef.current = ac;
    setExporting(true);
    setProgress({ phase: "tiles", percent: 0 });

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
        showArrivalCard,
        showHud,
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

  return (
    <Modal
      open={open}
      onClose={() => {
        if (!exporting) onClose();
      }}
      title={t("map.exportTitle")}
      width="max-w-lg"
      footer={
        exporting ? (
          <Button
            variant="danger"
            onClick={() => abortRef.current?.abort()}
          >
            {t("map.exportCancel")}
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              {t("common.close")}
            </Button>
            {donePath && isTauri && (
              <Button
                variant="secondary"
                onClick={() => void revealInDir(donePath)}
              >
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
        {/* Duration selector: presets + slider + custom number input */}
        <Field
          label={t("map.exportDuration")}
          hint={t("map.exportPaceHint", {
            stops: trajectory.stops.length,
            sec: secPerStop < 1 ? secPerStop.toFixed(2) : secPerStop.toFixed(1),
            frames: totalFrames,
          })}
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

        {/* Resolution / Aspect & FPS */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <Field label={t("map.exportResolution")}>
            <div className="grid grid-cols-2 gap-1.5">
              {(Object.entries(EXPORT_PRESETS) as [ExportPresetId, { width: number; height: number; key: string }][]).map(
                ([id, item]) => (
                  <button
                    key={id}
                    type="button"
                    disabled={exporting}
                    onClick={() => setPreset(id)}
                    className={cx(
                      "rounded-lg px-2 py-1.5 text-left text-[11.5px] font-medium transition-colors disabled:opacity-50",
                      preset === id
                        ? "bg-active text-accent ring-1 ring-accent/40"
                        : "bg-hover text-fg-2 hover:text-fg",
                    )}
                  >
                    <div>{t(item.key as Parameters<typeof t>[0])}</div>
                    <div className="tabular text-[10px] text-fg-3">
                      {item.width}×{item.height}
                    </div>
                  </button>
                ),
              )}
            </div>
          </Field>

          <div className="space-y-3">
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

        {/* Overlay toggles */}
        <div className="space-y-2 rounded-xl border border-line bg-hover/40 px-3.5 py-2.5">
          <div className="flex items-center justify-between gap-3">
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
        {donePath !== null && !exporting && (
          <div className="flex items-center gap-2 rounded-xl bg-success/12 px-3.5 py-2.5 text-[12.5px] text-success">
            <CheckCircle2 size={15} className="shrink-0" />
            <span className="min-w-0 flex-1 truncate">
              {donePath ? t("map.exportDoneAt", { path: donePath }) : t("map.exportDone")}
            </span>
          </div>
        )}

        {/* Error / FFmpeg missing helper */}
        {error && !exporting && (
          <div className="space-y-2 rounded-xl bg-danger/10 p-3 text-[12px] text-danger">
            <div className="flex items-start gap-2">
              <TriangleAlert size={14} className="mt-0.5 shrink-0" />
              <span className="min-w-0 flex-1">{error}</span>
            </div>
            {needsFfmpeg && (
              <Button
                size="sm"
                variant="primary"
                busy={installingFfmpeg}
                onClick={() => void installFfmpeg()}
              >
                {!installingFfmpeg && <Download size={13} />}
                {installingFfmpeg
                  ? t("settings.ffmpegDownloading", { percent: dlPercent })
                  : t("settings.ffmpegDownload")}
              </Button>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

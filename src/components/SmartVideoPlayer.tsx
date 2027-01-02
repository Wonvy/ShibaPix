import { Download, Film, FolderOpen, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, mediaUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatDuration } from "../lib/platform";
import { revealMediaWithFeedback } from "../lib/reveal";
import { bumpThumbEpoch, useActivityStore } from "../lib/store";
import { toast } from "./Toast";
import { Button, cx, Spinner } from "./ui";

const ALWAYS_TRANSCODED_FORMATS = new Set(["mkv", "avi", "mts", "3gp"]);
const HEVC_CODEC_RE = /(hevc|h265|h\.265|hvc1|hev1)/i;

export interface SmartVideoPlayerProps {
  id: string;
  fileName: string;
  format?: string;
  videoCodec?: string | null;
  audioCodec?: string | null;
  durationMs?: number | null;
  bitrate?: number | null;
  absPath?: string | null;
  videoRef?: React.RefObject<HTMLVideoElement | null>;
  autoPlay?: boolean;
  showMetaBar?: boolean;
  className?: string;
  videoClassName?: string;
  onFfmpegInstalled?: () => void;
}

/**
 * Smart video player with seamless H.265 / HEVC / 10-bit HDR / MKV / AVI / MTS fallback:
 * 1. Tries native WebView playback first (instant zero-CPU playback when hardware/OS HEVC exists).
 * 2. Detects BOTH decode `error` AND Chromium/WebView2's silent HEVC black-screen (`videoWidth === 0`
 *    while audio plays or metadata stalls), automatically switching to cached H.264 (`?converted`).
 * 3. When FFmpeg is not installed yet, presents a clean inline one-click built-in FFmpeg installer
 *    that installs FFmpeg, plays the video automatically, and regenerates missing video thumbnails.
 */
export function SmartVideoPlayer({
  id,
  fileName,
  format,
  videoCodec,
  audioCodec,
  durationMs,
  bitrate,
  absPath,
  videoRef,
  autoPlay = true,
  showMetaBar = false,
  className,
  videoClassName,
  onFfmpegInstalled,
}: SmartVideoPlayerProps) {
  const t = useT();
  const modelDownload = useActivityStore((s) => s.modelDownload);
  const internalRef = useRef<HTMLVideoElement>(null);
  const elRef = videoRef ?? internalRef;

  const autoConverted = Boolean(format && ALWAYS_TRANSCODED_FORMATS.has(format.toLowerCase()));
  const likelyHevc = Boolean(videoCodec && HEVC_CODEC_RE.test(videoCodec));

  const [converted, setConverted] = useState(autoConverted);
  const [attempt, setAttempt] = useState(0);
  const [ready, setReady] = useState(false);
  const [errorKind, setErrorKind] = useState<"none" | "ffmpeg_missing" | "unplayable">("none");
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    setConverted(autoConverted);
    setAttempt(0);
    setReady(false);
    setErrorKind("none");
    setInstalling(false);
  }, [id, autoConverted]);

  const escalateToConverted = useCallback(
    (v?: HTMLVideoElement | null) => {
      if (converted) return;
      if (v) {
        try {
          v.pause();
        } catch {
          // ignore
        }
      }
      setReady(false);
      setConverted(true);
    },
    [converted],
  );

  // Watchdog: Chromium/WebView2 sometimes parses an HEVC container header (`readyState >= 1`)
  // without firing `error` while leaving `videoWidth === 0`. Escalate to H.264 cache cleanly.
  useEffect(() => {
    if (converted || ready || errorKind !== "none") return;
    const delay = likelyHevc ? 2200 : 3600;
    const timer = setTimeout(() => {
      const v = elRef.current;
      if (!v) return;
      if (v.videoWidth === 0 && (v.readyState >= 1 || likelyHevc)) {
        escalateToConverted(v);
      }
    }, delay);
    return () => clearTimeout(timer);
  }, [converted, ready, errorKind, likelyHevc, id, attempt, elRef, escalateToConverted]);

  const checkVideoTrack = useCallback(
    (v: HTMLVideoElement, tryAutoPlay: boolean) => {
      if (v.videoWidth === 0 || v.videoHeight === 0) {
        if (!converted) {
          escalateToConverted(v);
        }
        return;
      }
      setReady(true);
      if (tryAutoPlay && autoPlay && v.paused) {
        const p = v.play();
        if (p) {
          p.catch((err) => {
            if (err && typeof err === "object" && "name" in err && err.name === "NotAllowedError" && !v.muted) {
              v.muted = true;
              void v.play().catch(() => {});
            }
          });
        }
      }
    },
    [converted, autoPlay, escalateToConverted],
  );

  const handleError = useCallback(() => {
    if (!converted) {
      escalateToConverted(elRef.current);
      return;
    }
    void api
      .status()
      .then((st) => {
        if (!st.tools.ffmpeg_path) {
          setErrorKind("ffmpeg_missing");
        } else {
          setErrorKind("unplayable");
        }
      })
      .catch(() => setErrorKind("unplayable"));
  }, [converted, elRef, escalateToConverted]);

  const handleInstallFfmpeg = async () => {
    setInstalling(true);
    try {
      await api.downloadFfmpeg();
      toast(t("video.ffmpegBannerDone"));
      bumpThumbEpoch();
      onFfmpegInstalled?.();
      setErrorKind("none");
      setReady(false);
      setConverted(true);
      setAttempt((a) => a + 1);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setInstalling(false);
      useActivityStore.setState({ modelDownload: { active: false, model: "", percent: 0 } });
    }
  };

  const handleRetryTranscode = () => {
    setErrorKind("none");
    setReady(false);
    setConverted(true);
    setAttempt((a) => a + 1);
  };

  const dlPercent = modelDownload.active && modelDownload.model === "ffmpeg" ? modelDownload.percent : 0;

  return (
    <div className={cx("flex max-h-full max-w-full flex-col items-center gap-2", className)}>
      {errorKind !== "none" ? (
        <div
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="flex w-[min(460px,86vw)] flex-col items-center gap-4 rounded-2xl border border-white/12 bg-white/[0.06] px-6 py-7 text-center text-white shadow-pop backdrop-blur-md"
        >
          <div className="flex size-14 items-center justify-center rounded-2xl bg-accent/20 text-accent ring-1 ring-inset ring-accent/30">
            <Film size={26} strokeWidth={1.75} />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-center gap-2">
              <h3 className="text-[15px] font-semibold text-white">
                {errorKind === "ffmpeg_missing" ? t("video.needFfmpegTitle") : t("video.unplayableTitle")}
              </h3>
              {(format || videoCodec) && (
                <span className="rounded-md bg-white/10 px-1.5 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-white/80">
                  {(videoCodec || format || "").toUpperCase()}
                </span>
              )}
            </div>
            <p className="text-[12.5px] leading-relaxed text-white/70">
              {errorKind === "ffmpeg_missing" ? t("video.needFfmpegDesc") : t("video.unplayableDesc")}
            </p>
            <p className="truncate pt-0.5 font-mono text-[11px] text-white/45">{fileName}</p>
          </div>

          {installing && (
            <div className="w-full space-y-1.5">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/15">
                <div
                  className="h-full bg-accent transition-all duration-200"
                  style={{ width: `${Math.max(5, dlPercent)}%` }}
                />
              </div>
              <div className="tabular text-[11.5px] text-white/70">
                {t("settings.ffmpegDownloading", { percent: dlPercent })}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
            {errorKind === "ffmpeg_missing" ? (
              <Button variant="primary" busy={installing} onClick={() => void handleInstallFfmpeg()}>
                {!installing && <Download size={14} />}
                {installing
                  ? t("settings.ffmpegDownloading", { percent: dlPercent })
                  : t("video.installFfmpegAndPlay")}
              </Button>
            ) : (
              <Button variant="primary" onClick={handleRetryTranscode}>
                <RefreshCw size={14} /> {t("video.retryTranscode")}
              </Button>
            )}
            <Button
              variant="ghost"
              disabled={installing}
              onClick={() => void revealMediaWithFeedback(id, t, absPath ?? undefined)}
              className="border border-white/15 bg-white/[0.06] text-white/90 hover:bg-white/[0.14] hover:text-white"
            >
              <FolderOpen size={14} /> {t("batch.reveal")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="relative flex max-h-full max-w-full items-center justify-center">
          <video
            ref={elRef}
            key={`${id}-${converted ? "h264" : "raw"}-${attempt}`}
            src={mediaUrl(id, converted, attempt)}
            controls
            autoPlay={autoPlay}
            playsInline
            onLoadedMetadata={(e) => checkVideoTrack(e.currentTarget, false)}
            onLoadedData={(e) => checkVideoTrack(e.currentTarget, converted)}
            onCanPlay={(e) => checkVideoTrack(e.currentTarget, converted)}
            onPlaying={(e) => checkVideoTrack(e.currentTarget, false)}
            onError={handleError}
            className={cx(
              "max-h-[75vh] max-w-[88vw] rounded-lg bg-black",
              converted && !ready && "min-h-[260px] min-w-[min(460px,80vw)]",
              videoClassName,
            )}
          />

          {converted && !ready && (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2.5 rounded-lg bg-black/75 px-6 text-center text-white backdrop-blur-sm">
              <Spinner size={22} />
              <div className="text-[13.5px] font-medium text-white">{t("video.transcoding")}</div>
              <div className="max-w-xs text-[12px] text-white/65">{t("video.transcodingHint")}</div>
            </div>
          )}
        </div>
      )}

      {showMetaBar && (
        <div className="flex flex-wrap items-center justify-center gap-3 text-[12px] text-white/65">
          {videoCodec && <span>{videoCodec}</span>}
          {audioCodec && <span>{audioCodec}</span>}
          {durationMs ? <span className="tabular">{formatDuration(durationMs)}</span> : null}
          {bitrate ? <span className="tabular">{Math.round(bitrate / 1000)} kbps</span> : null}
          {converted && ready && (
            <span className="rounded-full bg-white/10 px-2 py-0.5 text-[11px] text-white/80">
              {t("video.convertedBadge")}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

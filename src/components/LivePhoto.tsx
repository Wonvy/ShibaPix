import { Download, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, type GridItem, liveUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { useActivityStore } from "../lib/store";
import { toast } from "./Toast";
import { Button, Spinner } from "./ui";

/**
 * Plays the short motion clip of a Live Photo on top of the still image, once.
 * Automatically handles:
 * - HEVC / QuickTime `.MOV` video tracks that WebView2 cannot decode (including audio-only decode
 *   with `videoWidth === 0` or silent decode stalls) by falling back to `?converted` H.264 MP4;
 * - Autoplay policy rejections after async conversion by gracefully retrying muted;
 * - Missing FFmpeg on Windows PCs without Microsoft's HEVC extension via an inline one-click installer.
 */
export function LiveClip({ item, onEnd }: { item: GridItem; onEnd: () => void }) {
  const t = useT();
  const modelDownload = useActivityStore((s) => s.modelDownload);
  const videoRef = useRef<HTMLVideoElement>(null);

  const [converted, setConverted] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [needsFfmpeg, setNeedsFfmpeg] = useState(false);
  const [installing, setInstalling] = useState(false);

  useEffect(() => {
    setConverted(false);
    setAttempt(0);
    setPlaying(false);
    setNeedsFfmpeg(false);
    setInstalling(false);
  }, [item.id]);

  // Watchdog: Chromium/WebView2 sometimes parses an Apple HEVC `.MOV` header without firing `error`
  // yet stalls indefinitely before decoding any frame. Escalate to `?converted` automatically.
  useEffect(() => {
    if (converted || playing || needsFfmpeg) return;
    const timer = setTimeout(() => {
      setConverted(true);
    }, 2500);
    return () => clearTimeout(timer);
  }, [converted, playing, needsFfmpeg, item.id, attempt]);

  const startPlayback = useCallback(
    (v: HTMLVideoElement) => {
      if (v.videoWidth === 0 || v.videoHeight === 0) {
        if (!converted) {
          v.pause();
          setConverted(true);
        }
        return;
      }
      const p = v.play();
      if (p) {
        p.catch((err) => {
          // If unmuted autoplay was blocked after async transcoding, retry muted so the motion still plays.
          if (err && typeof err === "object" && "name" in err && err.name === "NotAllowedError" && !v.muted) {
            v.muted = true;
            void v.play().catch(() => {});
          }
        });
      }
    },
    [converted],
  );

  const handleError = useCallback(() => {
    if (!converted) {
      setConverted(true);
      return;
    }
    void api
      .status()
      .then((st) => {
        if (!st.tools.ffmpeg_path) {
          setNeedsFfmpeg(true);
        } else {
          toast(t("live.failed"), "error");
          onEnd();
        }
      })
      .catch(() => {
        toast(t("live.failed"), "error");
        onEnd();
      });
  }, [converted, onEnd, t]);

  const handleInstallFfmpeg = async () => {
    setInstalling(true);
    try {
      await api.downloadFfmpeg();
      toast(t("settings.ffmpegDownloaded"));
      setNeedsFfmpeg(false);
      setPlaying(false);
      setConverted(true);
      setAttempt((a) => a + 1);
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setInstalling(false);
      useActivityStore.setState({ modelDownload: { active: false, model: "", percent: 0 } });
    }
  };

  const dlPercent = modelDownload.active && modelDownload.model === "ffmpeg" ? modelDownload.percent : 0;

  return (
    <>
      {!needsFfmpeg && (
        <video
          ref={videoRef}
          key={`${item.id}-${converted ? "c" : "r"}-${attempt}`}
          src={liveUrl(item.id, converted, attempt)}
          autoPlay
          playsInline
          onLoadedMetadata={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth === 0 || v.videoHeight === 0) {
              if (!converted) {
                v.pause();
                setConverted(true);
              }
            }
          }}
          onLoadedData={(e) => startPlayback(e.currentTarget)}
          onCanPlay={(e) => startPlayback(e.currentTarget)}
          onPlaying={(e) => {
            const v = e.currentTarget;
            if (v.videoWidth === 0 || v.videoHeight === 0) {
              if (!converted) {
                v.pause();
                setConverted(true);
              }
              return;
            }
            setPlaying(true);
          }}
          onEnded={onEnd}
          onError={handleError}
          className="pointer-events-none absolute inset-0 size-full rounded-sm object-cover transition-opacity duration-200"
          style={{ opacity: playing ? 1 : 0 }}
        />
      )}

      {!playing && !needsFfmpeg && (
        <span className="pointer-events-none absolute left-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/65 px-2.5 py-1 text-[11.5px] text-white backdrop-blur-sm">
          <Spinner size={12} />
          {t(converted ? "live.converting" : "live.loading")}
        </span>
      )}

      {needsFfmpeg && (
        <div
          onClick={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="anim-pop pointer-events-auto absolute bottom-4 left-1/2 z-30 flex w-[min(360px,calc(100%-24px))] -translate-x-1/2 flex-col gap-2.5 rounded-xl border border-white/15 bg-black/80 p-3.5 text-white shadow-pop backdrop-blur-md"
        >
          <div className="flex items-start justify-between gap-2">
            <p className="text-[12px] leading-relaxed text-white/90">{t("live.needFfmpeg")}</p>
            <button
              type="button"
              disabled={installing}
              onClick={onEnd}
              className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-white/60 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
            >
              <X size={14} />
            </button>
          </div>
          {installing && (
            <div className="h-1.5 overflow-hidden rounded-full bg-white/15">
              <div
                className="h-full bg-accent transition-all"
                style={{ width: `${Math.max(4, dlPercent)}%` }}
              />
            </div>
          )}
          <div className="flex items-center justify-end gap-2">
            <Button
              size="sm"
              variant="ghost"
              disabled={installing}
              onClick={onEnd}
              className="text-white/75 hover:bg-white/10 hover:text-white"
            >
              {t("common.cancel")}
            </Button>
            <Button size="sm" variant="primary" busy={installing} onClick={() => void handleInstallFfmpeg()}>
              {!installing && <Download size={13} />}
              {installing
                ? t("live.installingFfmpeg", { percent: dlPercent })
                : t("live.installFfmpeg")}
            </Button>
          </div>
        </div>
      )}
    </>
  );
}

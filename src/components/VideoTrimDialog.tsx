import { Pause, Play, Scissors } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, type GridItem, mediaUrl, renewPhoto } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatDuration } from "../lib/platform";
import { useUi } from "../lib/store";
import { toast } from "./Toast";
import { Button, Modal } from "./ui";

function formatPreciseTime(ms: number): string {
  const clamped = Math.max(0, Math.round(ms));
  const totalSec = Math.floor(clamped / 1000);
  const tenths = Math.floor((clamped % 1000) / 100);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.${tenths}`;
}

export function VideoTrimDialog({
  item,
  onSaved,
}: {
  item: GridItem;
  onSaved: (id: string) => void;
}) {
  const t = useT();
  const close = useUi((s) => s.openVideoTrimmer);
  const videoRef = useRef<HTMLVideoElement>(null);

  const initialDuration = Math.max(1000, item.duration_ms ?? 10_000);
  const [durationMs, setDurationMs] = useState(initialDuration);
  const [startMs, setStartMs] = useState(0);
  const [endMs, setEndMs] = useState(initialDuration);
  const [currentMs, setCurrentMs] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    const onLoaded = () => {
      if (Number.isFinite(v.duration) && v.duration > 0) {
        const ms = Math.round(v.duration * 1000);
        setDurationMs(ms);
        setEndMs(ms);
      }
    };
    const onTime = () => {
      const ms = Math.round(v.currentTime * 1000);
      setCurrentMs(ms);
      if (ms >= endMs && !v.paused) {
        v.currentTime = startMs / 1000;
      }
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    v.addEventListener("loadedmetadata", onLoaded);
    v.addEventListener("timeupdate", onTime);
    v.addEventListener("play", onPlay);
    v.addEventListener("pause", onPause);
    return () => {
      v.removeEventListener("loadedmetadata", onLoaded);
      v.removeEventListener("timeupdate", onTime);
      v.removeEventListener("play", onPlay);
      v.removeEventListener("pause", onPause);
    };
  }, [startMs, endMs]);

  const seekTo = (ms: number) => {
    const v = videoRef.current;
    const target = Math.max(0, Math.min(durationMs, ms));
    setCurrentMs(target);
    if (v) v.currentTime = target / 1000;
  };

  const togglePlay = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      if (v.currentTime * 1000 < startMs || v.currentTime * 1000 >= endMs - 100) {
        v.currentTime = startMs / 1000;
      }
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  };

  const clipLen = Math.max(0, endMs - startMs);
  const canTrim = clipLen >= 200 && (startMs > 0 || endMs < durationMs);

  const submit = async (replace: boolean) => {
    setBusy(true);
    try {
      const res = await api.trimVideo(item.id, startMs, endMs, replace);
      if (replace) renewPhoto(item.id);
      toast(t(replace ? "videoTrim.replaced" : "videoTrim.saved"));
      close(null);
      onSaved(res.id);
    } catch (err) {
      toast(String(err), "error");
      setBusy(false);
      setConfirmReplace(false);
    }
  };

  return (
    <Modal
      open
      onClose={() => !busy && close(null)}
      title={t("videoTrim.title")}
      width="max-w-2xl"
      footer={
        confirmReplace ? (
          <>
            <span className="flex-1 text-[12px] text-fg-2">{t("videoTrim.replaceConfirm")}</span>
            <Button variant="ghost" disabled={busy} onClick={() => setConfirmReplace(false)}>
              {t("common.cancel")}
            </Button>
            <Button variant="danger" busy={busy} onClick={() => void submit(true)}>
              {t("edit.replace")}
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="ghost"
              disabled={busy || !canTrim}
              onClick={() => setConfirmReplace(true)}
            >
              {t("edit.replace")}
            </Button>
            <div className="flex-1" />
            <Button variant="ghost" disabled={busy} onClick={() => close(null)}>
              {t("common.cancel")}
            </Button>
            <Button
              variant="primary"
              busy={busy}
              disabled={!canTrim}
              onClick={() => void submit(false)}
            >
              <Scissors size={14} /> {t("videoTrim.saveClip")}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4">
        <div className="relative flex aspect-video w-full items-center justify-center overflow-hidden rounded-xl bg-black">
          <video
            ref={videoRef}
            src={mediaUrl(item.id)}
            className="max-h-full max-w-full"
            playsInline
            onClick={togglePlay}
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={togglePlay}>
              {playing ? <Pause size={13} /> : <Play size={13} />}
              {playing ? t("vlog.pause") : t("vlog.play")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                const next = Math.min(currentMs, endMs - 200);
                setStartMs(Math.max(0, next));
              }}
            >
              {t("videoTrim.setIn")}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                const next = Math.max(currentMs, startMs + 200);
                setEndMs(Math.min(durationMs, next));
              }}
            >
              {t("videoTrim.setOut")}
            </Button>
          </div>
          <div className="tabular text-fg-2">
            {formatPreciseTime(startMs)} – {formatPreciseTime(endMs)} ·{" "}
            <span className="font-semibold text-accent">{formatDuration(clipLen)}</span>
          </div>
        </div>

        <div className="space-y-2.5 rounded-xl bg-hover p-3.5">
          <div>
            <div className="mb-1 flex justify-between text-[11.5px] text-fg-2">
              <span>{t("videoTrim.start")}</span>
              <span className="tabular font-mono">{formatPreciseTime(startMs)}</span>
            </div>
            <input
              type="range"
              min={0}
              max={Math.max(0, endMs - 200)}
              step={100}
              value={startMs}
              onChange={(e) => {
                const v = Number(e.target.value);
                setStartMs(v);
                seekTo(v);
              }}
              className="w-full accent-[var(--accent)]"
            />
          </div>
          <div>
            <div className="mb-1 flex justify-between text-[11.5px] text-fg-2">
              <span>{t("videoTrim.end")}</span>
              <span className="tabular font-mono">{formatPreciseTime(endMs)}</span>
            </div>
            <input
              type="range"
              min={Math.min(durationMs, startMs + 200)}
              max={durationMs}
              step={100}
              value={endMs}
              onChange={(e) => {
                const v = Number(e.target.value);
                setEndMs(v);
                seekTo(v);
              }}
              className="w-full accent-[var(--accent)]"
            />
          </div>
        </div>
        <p className="text-[11.5px] text-fg-3">{t("videoTrim.losslessHint")}</p>
      </div>
    </Modal>
  );
}

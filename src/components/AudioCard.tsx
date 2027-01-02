import {
  AudioLines,
  Check,
  Copy,
  FileText,
  FolderOpen,
  Mic,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { api, type GridItem, type MediaItem, mediaUrl } from "../lib/api";
import { useAudioPlayback } from "../lib/audioPlayback";
import { useT } from "../lib/i18n";
import { formatDuration, formatSize, revealInDir } from "../lib/platform";
import { useActivityStore, useUi } from "../lib/store";
import {
  activeCueIndex,
  formatCueClock,
  stripFileExt,
} from "../lib/transcriptFormat";
import { AudioWaveform } from "./AudioWaveform";
import { toast } from "./Toast";
import { Button, cx, IconButton, Spinner } from "./ui";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

/**
 * Theme-aware visual tile for audio / voice recording files (used in Duplicates, Trash, and strips).
 * Includes a direct Play/Pause button on non-micro cards so audio can be played immediately
 * without opening a preview or pressing Space.
 */
export function AudioTile({
  id,
  fileName,
  format,
  compact = false,
  micro = false,
  className,
}: {
  id: string;
  fileName: string;
  format?: string;
  compact?: boolean;
  micro?: boolean;
  className?: string;
}) {
  const t = useT();
  const isPlaying = useAudioPlayback((s) => s.activeId === id && s.playing);
  const isLoading = useAudioPlayback((s) => s.activeId === id && s.loading);
  const togglePlay = useAudioPlayback((s) => s.toggle);
  const title = stripFileExt(fileName);

  if (micro) {
    return (
      <div
        title={fileName}
        className={cx(
          "relative flex size-full items-center justify-center overflow-hidden bg-gradient-to-br from-accent/15 via-surface to-panel text-accent ring-1 ring-inset ring-line",
          className,
        )}
      >
        <AudioLines size={15} strokeWidth={1.9} />
      </div>
    );
  }

  if (compact) {
    return (
      <div
        className={cx(
          "relative flex size-full flex-col items-center justify-center gap-1.5 overflow-hidden bg-gradient-to-br from-accent/12 via-surface to-panel px-2 text-center ring-1 ring-inset ring-line",
          className,
        )}
      >
        <button
          type="button"
          aria-label={t(isPlaying ? "slideshow.pause" : "slideshow.play")}
          onClick={(e) => {
            e.stopPropagation();
            togglePlay({ id, file_name: fileName });
          }}
          className={cx(
            "flex size-8 items-center justify-center rounded-full transition",
            isPlaying
              ? "bg-accent text-white shadow-sm"
              : "bg-accent-soft text-accent hover:bg-accent hover:text-white",
          )}
        >
          {isLoading ? (
            <Spinner size={14} />
          ) : isPlaying ? (
            <Pause size={14} fill="currentColor" />
          ) : (
            <Play size={14} fill="currentColor" className="translate-x-[1px]" />
          )}
        </button>
        <div className="w-full truncate text-[10.5px] font-medium text-fg-2">{title}</div>
      </div>
    );
  }

  return (
    <div
      className={cx(
        "relative flex size-full flex-col items-center justify-center gap-2 overflow-hidden bg-gradient-to-br from-accent/10 via-surface to-panel px-3 pb-7 pt-5 text-center ring-1 ring-inset ring-line",
        className,
      )}
    >
      <button
        type="button"
        aria-label={t(isPlaying ? "slideshow.pause" : "slideshow.play")}
        onClick={(e) => {
          e.stopPropagation();
          togglePlay({ id, file_name: fileName });
        }}
        className={cx(
          "flex size-10 shrink-0 items-center justify-center rounded-full transition",
          isPlaying
            ? "bg-accent text-white shadow-sm"
            : "bg-accent-soft text-accent hover:bg-accent hover:text-white",
        )}
      >
        {isLoading ? (
          <Spinner size={16} />
        ) : isPlaying ? (
          <Pause size={17} fill="currentColor" />
        ) : (
          <Play size={17} fill="currentColor" className="translate-x-[1px]" />
        )}
      </button>

      <div
        title={fileName}
        className="line-clamp-2 w-full break-words text-[12px] font-medium leading-snug text-fg"
      >
        {title}
      </div>

      {format && <span className="sr-only">{format.toUpperCase()}</span>}
    </div>
  );
}

/** Mini icon placeholder for Lightbox bottom filmstrip. */
export function AudioFilmstripThumb() {
  return (
    <div className="flex size-full items-center justify-center bg-white/10 text-accent">
      <AudioLines size={16} strokeWidth={1.9} />
    </div>
  );
}

/** Focused audio / voice recording player for Lightbox and Slideshow, with synced speech transcript. */
export function AudioPlayer({
  item,
  detail,
  audioRef,
  autoPlay = true,
  onEnded,
}: {
  item: GridItem;
  detail?: MediaItem | null;
  audioRef: React.RefObject<HTMLAudioElement | null>;
  autoPlay?: boolean;
  onEnded?: () => void;
}) {
  const t = useT();
  const openSettings = useUi((s) => s.openSettings);
  const openLightbox = useUi((s) => s.openLightbox);
  const transcript = useActivityStore((s) => s.audioTranscripts[item.id]);

  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(() => (item.duration_ms ? item.duration_ms / 1000 : 0));
  const [speedIdx, setSpeedIdx] = useState(1); // 1x
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [useConverted, setUseConverted] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [failed, setFailed] = useState(false);
  const [copied, setCopied] = useState(false);

  const speed = SPEEDS[speedIdx] ?? 1;

  // Pause any inline card audio when the focused player opens.
  useEffect(() => {
    useAudioPlayback.getState().pause();
  }, [item.id]);

  // Fetch saved transcript if not already in store.
  useEffect(() => {
    let alive = true;
    void api
      .getAudioTranscript(item.id)
      .then((res) => {
        if (!alive) return;
        if (res.state !== "idle") {
          useActivityStore.setState((s) => ({
            audioTranscripts: { ...s.audioTranscripts, [item.id]: res },
          }));
        }
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [item.id]);

  useEffect(() => {
    setPlaying(false);
    setCurrentTime(0);
    setDuration(item.duration_ms ? item.duration_ms / 1000 : 0);
    setUseConverted(false);
    setLoadingAudio(false);
    setFailed(false);
  }, [item.id, item.duration_ms]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.playbackRate = speed;
  }, [speed, audioRef, item.id, useConverted]);

  useEffect(() => {
    const el = audioRef.current;
    if (!el) return;
    el.volume = volume;
    el.muted = muted;
  }, [volume, muted, audioRef]);

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el || failed) return;
    if (el.paused) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  };

  const seekTo = (nextSec: number) => {
    const el = audioRef.current;
    if (!el) return;
    const max = duration || el.duration || 0;
    const clamped = Math.max(0, max > 0 ? Math.min(max, nextSec) : nextSec);
    el.currentTime = clamped;
    setCurrentTime(clamped);
  };

  const seekBy = (delta: number) => {
    const el = audioRef.current;
    if (!el) return;
    seekTo(el.currentTime + delta);
  };

  const startTranscribe = async (force: boolean) => {
    try {
      const res = await api.transcribeAudio(item.id, force);
      useActivityStore.setState((s) => ({
        audioTranscripts: { ...s.audioTranscripts, [item.id]: res },
      }));
    } catch (err) {
      const msg = String(err);
      if (msg.includes("SPEECH_MODEL_MISSING")) {
        toast(t("speech.needModelToast"));
        openLightbox(null);
        openSettings(true, "speech");
      } else {
        toast(msg, "error");
      }
    }
  };

  const stopTranscribe = async () => {
    try {
      await api.stopTranscribeAudio(item.id);
      const fresh = await api.getAudioTranscript(item.id);
      useActivityStore.setState((s) => ({
        audioTranscripts: { ...s.audioTranscripts, [item.id]: fresh },
      }));
    } catch (err) {
      toast(String(err), "error");
    }
  };

  const progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
  const src = mediaUrl(item.id, useConverted);

  const isRecognizing = transcript?.state === "loading" || transcript?.state === "running";
  const hasTranscript = transcript?.state === "done";
  const textContent = transcript?.full_text?.trim() ?? "";
  const activeIdx = transcript?.cues ? activeCueIndex(transcript.cues, currentTime) : -1;

  return (
    <div
      className="flex max-h-[78vh] w-full max-w-[540px] flex-col items-center overflow-hidden rounded-2xl border border-white/10 bg-white/[0.06] p-6 text-white shadow-2xl backdrop-blur-xl"
      onClick={(e) => e.stopPropagation()}
    >
      <audio
        ref={audioRef}
        key={`${item.id}-${useConverted ? "c" : "o"}`}
        src={src}
        preload="metadata"
        autoPlay={autoPlay}
        onLoadStart={() => setLoadingAudio(true)}
        onCanPlay={() => {
          setLoadingAudio(false);
          setFailed(false);
        }}
        onLoadedMetadata={(e) => {
          const d = e.currentTarget.duration;
          if (Number.isFinite(d) && d > 0) setDuration(d);
          e.currentTarget.playbackRate = speed;
          e.currentTarget.volume = volume;
          e.currentTarget.muted = muted;
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => {
          setPlaying(false);
          onEnded?.();
        }}
        onError={() => {
          if (!useConverted) {
            setUseConverted(true);
            setLoadingAudio(true);
          } else {
            setLoadingAudio(false);
            setPlaying(false);
            setFailed(true);
          }
        }}
      />

      {/* Emblem */}
      <div className="mb-3 flex size-14 shrink-0 items-center justify-center rounded-2xl bg-accent/20 text-accent ring-1 ring-accent/30">
        <AudioLines size={28} strokeWidth={1.8} className={cx(playing && "animate-pulse")} />
      </div>

      {/* File Name & Metadata */}
      <div className="w-full text-center">
        <div className="break-words text-[15px] font-semibold leading-snug text-white">
          {item.file_name}
        </div>
        <div className="tabular mt-1.5 flex flex-wrap items-center justify-center gap-2 text-[11.5px] text-white/60">
          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10.5px] font-medium uppercase text-white/80">
            {item.format}
          </span>
          {detail?.audio_codec && <span>{detail.audio_codec}</span>}
          {detail?.bitrate ? <span>{Math.round(detail.bitrate / 1000)} kbps</span> : null}
          <span>{formatSize(item.size_bytes)}</span>
          {item.duration_ms ? <span>{formatDuration(item.duration_ms)}</span> : null}
        </div>
      </div>

      {/* Real Studio Audio Waveform Scrubber */}
      <div className="mt-5 w-full shrink-0">
        <AudioWaveform
          id={item.id}
          progress={progress}
          duration={duration}
          active
          dark
          height={48}
          disabled={failed || duration <= 0}
          ariaLabel={t("audio.seek")}
          onSeek={(ratio) => {
            if (duration > 0) seekTo(ratio * duration);
          }}
        />
        <div className="tabular mt-1.5 flex items-center justify-between text-[11.5px] text-white/60">
          <span>{formatCueClock(currentTime)}</span>
          <span>{duration > 0 ? formatCueClock(duration) : "--:--"}</span>
        </div>
      </div>

      {/* Status / Error Fallback */}
      {loadingAudio && useConverted && !failed && (
        <div className="mt-2.5 flex items-center gap-2 text-[12px] text-white/70">
          <Spinner size={13} />
          <span>{t("audio.converting")}</span>
        </div>
      )}
      {failed && (
        <div className="mt-2.5 flex flex-col items-center gap-2 rounded-xl bg-white/[0.06] px-4 py-3 text-center text-[12px] text-white/75">
          <span>{t("audio.cannotPlay")}</span>
          {detail?.abs_path && (
            <Button size="sm" onClick={() => void revealInDir(detail.abs_path)}>
              <FolderOpen size={13} /> {t("batch.reveal")}
            </Button>
          )}
        </div>
      )}

      {/* Transport Controls */}
      <div className="mt-4 flex w-full shrink-0 items-center justify-between gap-2">
        <button
          type="button"
          title={t("audio.speed")}
          onClick={() => setSpeedIdx((idx) => (idx + 1) % SPEEDS.length)}
          className="tabular flex h-8 min-w-[46px] items-center justify-center rounded-lg bg-white/10 px-2 text-[12px] font-medium text-white/85 transition hover:bg-white/20 hover:text-white"
        >
          {speed}×
        </button>

        <div className="flex items-center gap-2.5">
          <IconButton
            label={t("audio.back10")}
            onClick={() => seekBy(-10)}
            disabled={failed}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <RotateCcw size={17} />
          </IconButton>

          <button
            type="button"
            aria-label={t(playing ? "slideshow.pause" : "slideshow.play")}
            disabled={failed}
            onClick={togglePlay}
            className="flex size-12 items-center justify-center rounded-full bg-accent text-white shadow-lg transition hover:bg-accent-strong disabled:opacity-40"
          >
            {playing ? (
              <Pause size={20} fill="currentColor" />
            ) : (
              <Play size={20} fill="currentColor" className="translate-x-[1px]" />
            )}
          </button>

          <IconButton
            label={t("audio.forward10")}
            onClick={() => seekBy(10)}
            disabled={failed}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            <RotateCw size={17} />
          </IconButton>
        </div>

        <div className="flex items-center gap-1.5">
          <IconButton
            label={t(muted ? "audio.unmute" : "audio.mute")}
            onClick={() => setMuted((m) => !m)}
            className="text-white/80 hover:bg-white/10 hover:text-white"
          >
            {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
          </IconButton>
          <input
            type="range"
            min={0}
            max={1}
            step={0.05}
            value={muted ? 0 : volume}
            onChange={(e) => {
              const v = Number(e.target.value);
              setVolume(v);
              setMuted(v === 0);
            }}
            onPointerUp={(e) => e.currentTarget.blur()}
            style={{ "--fill": `${(muted ? 0 : volume) * 100}%` } as React.CSSProperties}
            className="slider w-16"
            aria-label={t("audio.volume")}
          />
        </div>
      </div>

      {/* Synced Speech Recognition Transcript Section */}
      <div className="mt-5 flex min-h-0 w-full flex-1 flex-col rounded-xl border border-white/10 bg-black/25 p-3">
        <div className="mb-2 flex shrink-0 items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-white/80">
            <FileText size={12.5} className="text-accent" />
            <span>{t("audio.transcriptTitle")}</span>
          </div>
          <div className="flex items-center gap-1.5">
            {textContent && (
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard.writeText(textContent).then(
                    () => {
                      setCopied(true);
                      toast(t("audio.textCopied"));
                      setTimeout(() => setCopied(false), 1600);
                    },
                    (err) => toast(String(err), "error"),
                  );
                }}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-white/10 px-2 text-[11px] text-white/80 transition hover:bg-white/20 hover:text-white"
              >
                {copied ? <Check size={11} /> : <Copy size={11} />}
                <span>{copied ? t("audio.copiedShort") : t("audio.copyText")}</span>
              </button>
            )}
            {isRecognizing ? (
              <div className="inline-flex h-6 items-center gap-1.5 rounded-md bg-accent/25 px-2 text-[11px] text-white">
                <Spinner size={10} />
                <span className="tabular">
                  {transcript?.state === "loading"
                    ? t("audio.loadingModel")
                    : `${Math.round((transcript?.progress ?? 0) * 100)}%`}
                </span>
                <button
                  type="button"
                  onClick={() => void stopTranscribe()}
                  className="ml-0.5 text-white/75 hover:text-white"
                >
                  <X size={11} />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => void startTranscribe(Boolean(hasTranscript))}
                className="inline-flex h-6 items-center gap-1 rounded-md bg-white/10 px-2 text-[11px] font-medium text-white/90 transition hover:bg-white/20"
              >
                {hasTranscript ? <RefreshCw size={11} /> : <Mic size={11} />}
                <span>{hasTranscript ? t("audio.retranscribeShort") : t("audio.transcribe")}</span>
              </button>
            )}
          </div>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1 text-[12.5px] leading-relaxed">
          {transcript?.state === "failed" ? (
            <p className="text-[12px] text-red-300">
              {t("audio.transcribeFailed")}
              {transcript.error ? `: ${transcript.error}` : ""}
            </p>
          ) : transcript?.cues && transcript.cues.length > 0 ? (
            <div className="space-y-1">
              {transcript.cues.map((cue, idx) => (
                <div
                  key={`${cue.start}-${idx}`}
                  onClick={() => {
                    seekTo(cue.start);
                    const el = audioRef.current;
                    if (el?.paused) void el.play().catch(() => {});
                  }}
                  className={cx(
                    "flex cursor-pointer items-baseline gap-2 rounded-lg px-2 py-1 transition-colors",
                    idx === activeIdx
                      ? "bg-accent/30 text-white"
                      : "text-white/75 hover:bg-white/10 hover:text-white",
                  )}
                >
                  <span className="tabular shrink-0 font-mono text-[10.5px] text-white/45">
                    {formatCueClock(cue.start)}
                  </span>
                  <span className="select-text cursor-text">{cue.text}</span>
                </div>
              ))}
            </div>
          ) : textContent ? (
            <p className="select-text cursor-text whitespace-pre-wrap text-white/85">
              {textContent}
            </p>
          ) : isRecognizing ? (
            <p className="text-white/55">
              {transcript?.state === "loading"
                ? t("audio.loadingModelHint")
                : t("audio.recognizingHint")}
            </p>
          ) : hasTranscript ? (
            <p className="italic text-white/50">{t("audio.noSpeech")}</p>
          ) : (
            <p className="text-white/45">{t("audio.transcribeEmptyHint")}</p>
          )}
        </div>
      </div>
    </div>
  );
}

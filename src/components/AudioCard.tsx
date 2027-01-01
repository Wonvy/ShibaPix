import {
  AudioLines,
  FolderOpen,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { type GridItem, type MediaItem, mediaUrl } from "../lib/api";
import { useT } from "../lib/i18n";
import { formatDuration, formatSize, revealInDir } from "../lib/platform";
import { Button, cx, IconButton, Spinner } from "./ui";

const SPEEDS = [0.75, 1, 1.25, 1.5, 2] as const;

/** Deterministic pseudo-random bar heights in [0.18, 1.0] seeded from the media ID. */
function makeBars(seed: string, count: number): number[] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const out: number[] = [];
  for (let i = 0; i < count; i++) {
    h ^= h << 13;
    h ^= h >>> 17;
    h ^= h << 5;
    const raw = ((h >>> 0) % 1000) / 1000;
    // Gentle bell envelope so waveform looks organic rather than flat noise.
    const pos = count > 1 ? i / (count - 1) : 0.5;
    const env = 0.55 + 0.45 * Math.sin(pos * Math.PI);
    out.push(Math.max(0.18, Math.min(1, (0.24 + raw * 0.76) * env)));
  }
  return out;
}

function stripExt(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function formatClock(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return "0:00";
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

/** Theme-aware visual tile for audio / voice recording files in galleries, trash, duplicates, and map strips. */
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
  const bars = useMemo(() => makeBars(id, compact ? 9 : 15), [id, compact]);
  const title = stripExt(fileName);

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
        <div className="flex size-8 items-center justify-center rounded-full bg-accent-soft text-accent">
          <AudioLines size={16} strokeWidth={1.9} />
        </div>
        <div className="w-full truncate text-[10.5px] font-medium text-fg-2">{title}</div>
      </div>
    );
  }

  return (
    <div
      className={cx(
        "relative flex size-full flex-col items-center justify-center overflow-hidden bg-gradient-to-br from-accent/12 via-surface to-panel px-3 pb-7 pt-5 text-center ring-1 ring-inset ring-line",
        className,
      )}
    >
      {/* Subtle decorative waveform silhouette */}
      <div
        aria-hidden
        className="pointer-events-none mb-2.5 flex h-7 items-center justify-center gap-[3px]"
      >
        {bars.map((v, i) => (
          <span
            key={i}
            className="w-[3px] rounded-full bg-accent/35 transition-colors group-hover:bg-accent/55"
            style={{ height: `${Math.round(v * 26)}px` }}
          />
        ))}
      </div>

      <div className="mb-1.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-accent-soft text-accent">
        <AudioLines size={18} strokeWidth={1.9} />
      </div>

      <div
        title={fileName}
        className="line-clamp-2 w-full break-words text-[12px] font-medium leading-snug text-fg"
      >
        {title}
      </div>

      {format && (
        <span className="sr-only">{format.toUpperCase()}</span>
      )}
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

/** Focused audio / voice recording player for Lightbox and Slideshow. */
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
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(() => (item.duration_ms ? item.duration_ms / 1000 : 0));
  const [speedIdx, setSpeedIdx] = useState(1); // 1x
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [useConverted, setUseConverted] = useState(false);
  const [loadingAudio, setLoadingAudio] = useState(false);
  const [failed, setFailed] = useState(false);

  const bars = useMemo(() => makeBars(item.id, 36), [item.id]);
  const speed = SPEEDS[speedIdx] ?? 1;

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

  const progress = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
  const src = mediaUrl(item.id, useConverted);

  return (
    <div
      className="flex w-full max-w-[480px] flex-col items-center rounded-2xl border border-white/10 bg-white/[0.06] p-7 text-white shadow-2xl backdrop-blur-xl"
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
      <div className="mb-4 flex size-16 items-center justify-center rounded-2xl bg-accent/20 text-accent ring-1 ring-accent/30">
        <AudioLines size={30} strokeWidth={1.8} className={cx(playing && "animate-pulse")} />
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

      {/* Interactive Waveform Scrubber */}
      <div
        role="slider"
        tabIndex={0}
        aria-label={t("audio.seek")}
        aria-valuemin={0}
        aria-valuemax={Math.round(duration)}
        aria-valuenow={Math.round(currentTime)}
        onClick={(e) => {
          if (duration <= 0) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
          seekTo(ratio * duration);
        }}
        className="mt-6 flex h-14 w-full cursor-pointer items-center gap-[3px] px-1"
      >
        {bars.map((v, i) => {
          const barPos = (i + 0.5) / bars.length;
          const active = barPos <= progress;
          return (
            <span
              key={i}
              className={cx(
                "flex-1 rounded-full transition-colors duration-150",
                active ? "bg-accent" : "bg-white/20 hover:bg-white/35",
              )}
              style={{ height: `${Math.round(v * 48)}px` }}
            />
          );
        })}
      </div>

      {/* Fine Scrubber + Timestamps */}
      <div className="mt-2 w-full">
        <input
          type="range"
          min={0}
          max={Math.max(duration, 0.01)}
          step={0.1}
          value={Math.min(currentTime, Math.max(duration, 0.01))}
          disabled={failed || duration <= 0}
          onChange={(e) => seekTo(Number(e.target.value))}
          onPointerUp={(e) => e.currentTarget.blur()}
          style={{ "--fill": `${progress * 100}%` } as React.CSSProperties}
          className="slider"
          aria-label={t("audio.seek")}
        />
        <div className="tabular mt-0.5 flex items-center justify-between text-[11.5px] text-white/60">
          <span>{formatClock(currentTime)}</span>
          <span>{duration > 0 ? formatClock(duration) : "--:--"}</span>
        </div>
      </div>

      {/* Status / Error Fallback */}
      {loadingAudio && useConverted && !failed && (
        <div className="mt-3 flex items-center gap-2 text-[12px] text-white/70">
          <Spinner size={13} />
          <span>{t("audio.converting")}</span>
        </div>
      )}
      {failed && (
        <div className="mt-3 flex flex-col items-center gap-2 rounded-xl bg-white/[0.06] px-4 py-3 text-center text-[12px] text-white/75">
          <span>{t("audio.cannotPlay")}</span>
          {detail?.abs_path && (
            <Button size="sm" onClick={() => void revealInDir(detail.abs_path)}>
              <FolderOpen size={13} /> {t("batch.reveal")}
            </Button>
          )}
        </div>
      )}

      {/* Transport Controls */}
      <div className="mt-5 flex w-full items-center justify-between gap-2">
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
    </div>
  );
}

import { memo, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import { useUi } from "../lib/store";
import { formatCueClock } from "../lib/transcriptFormat";
import { cx } from "./ui";

const WAVEFORM_BUCKETS = 180;
const peakCache = new Map<string, number[]>();
const peakInFlight = new Map<string, Promise<number[] | null>>();

function loadWaveformPeaks(id: string): Promise<number[] | null> {
  const hit = peakCache.get(id);
  if (hit) return Promise.resolve(hit);
  const pending = peakInFlight.get(id);
  if (pending) return pending;
  const p = api
    .audioWaveform(id, WAVEFORM_BUCKETS)
    .then((peaks) => {
      if (Array.isArray(peaks) && peaks.length > 0) {
        peakCache.set(id, peaks);
        return peaks;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      peakInFlight.delete(id);
    });
  peakInFlight.set(id, p);
  return p;
}

/** Resample real peak array to target bar count via local peak pooling / linear interpolation. */
function resamplePeaks(src: number[], target: number): number[] {
  if (target <= 0) return [];
  if (src.length === 0) return new Array(target).fill(0.03);
  if (src.length === target) return src;
  const out = new Array<number>(target);
  if (src.length > target) {
    for (let i = 0; i < target; i++) {
      const a = Math.floor((i * src.length) / target);
      const b = Math.max(a + 1, Math.floor(((i + 1) * src.length) / target));
      let m = 0;
      for (let j = a; j < b && j < src.length; j++) {
        if (src[j]! > m) m = src[j]!;
      }
      out[i] = m;
    }
  } else {
    for (let i = 0; i < target; i++) {
      const pos = (i * (src.length - 1)) / Math.max(1, target - 1);
      const lo = Math.floor(pos);
      const hi = Math.min(src.length - 1, lo + 1);
      const frac = pos - lo;
      out[i] = src[lo]! * (1 - frac) + src[hi]! * frac;
    }
  }
  return out;
}

interface AudioWaveformProps {
  id: string;
  /** Playback progress ratio in [0, 1], or 0 when inactive. */
  progress: number;
  /** Total duration in seconds (used for hover timestamp preview & seek). */
  duration: number;
  /** True when this track is currently loaded/playing. */
  active?: boolean;
  /** True when rendered on a dark overlay (e.g. Lightbox). */
  dark?: boolean;
  /** Pixel height of the waveform canvas. */
  height?: number;
  disabled?: boolean;
  ariaLabel?: string;
  onSeek: (ratio: number) => void;
  className?: string;
}

/**
 * Studio-grade HiDPI canvas audio waveform rendered from real decoded audio amplitude peaks.
 * Uses fine hairline vertical ticks (1.5px wide) around a 1px center axis — never fat cartoon bars.
 */
export const AudioWaveform = memo(function AudioWaveform({
  id,
  progress,
  duration,
  active = false,
  dark = false,
  height = 32,
  disabled = false,
  ariaLabel,
  onSeek,
  className,
}: AudioWaveformProps) {
  const theme = useUi((s) => s.theme);
  const accent = useUi((s) => s.accent);

  const wrapRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [peaks, setPeaks] = useState<number[] | null>(() => peakCache.get(id) ?? null);
  const [hoverRatio, setHoverRatio] = useState<number | null>(null);
  const draggingRef = useRef(false);

  // Lazy-load real audio peaks when scrolled into (or near) the viewport.
  useEffect(() => {
    const cached = peakCache.get(id);
    if (cached) {
      setPeaks(cached);
      return;
    }
    setPeaks(null);
    const el = wrapRef.current;
    if (!el) return;
    let alive = true;
    const fetchNow = () => {
      void loadWaveformPeaks(id).then((res) => {
        if (alive && res) setPeaks(res);
      });
    };
    if (typeof IntersectionObserver === "undefined") {
      fetchNow();
      return () => {
        alive = false;
      };
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          io.disconnect();
          fetchNow();
        }
      },
      { rootMargin: "240px 0px" },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
    };
  }, [id]);

  // Track exact pixel width for retina-crisp canvas rendering.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const update = () => {
      const w = Math.floor(el.getBoundingClientRect().width);
      if (w > 0) setWidth(w);
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Draw razor-sharp studio waveform hairlines on canvas.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || width <= 0) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const rootStyle = getComputedStyle(document.documentElement);
    const accentColor = rootStyle.getPropertyValue("--accent").trim() || "#e4304d";
    const isLight = !dark && (rootStyle.getPropertyValue("color-scheme").includes("light") || document.documentElement.dataset.theme === "light" || document.documentElement.dataset.theme === "paper");

    const baseAxisColor = dark
      ? "rgba(255, 255, 255, 0.14)"
      : isLight
        ? "rgba(15, 23, 42, 0.12)"
        : "rgba(255, 255, 255, 0.11)";
    const unplayedColor = dark
      ? "rgba(255, 255, 255, 0.24)"
      : isLight
        ? "rgba(15, 23, 42, 0.24)"
        : "rgba(255, 255, 255, 0.22)";
    const hoverTintColor = dark
      ? "rgba(255, 255, 255, 0.44)"
      : isLight
        ? "rgba(15, 23, 42, 0.42)"
        : "rgba(255, 255, 255, 0.42)";
    const playheadColor = dark
      ? "rgba(255, 255, 255, 0.85)"
      : isLight
        ? "rgba(15, 23, 42, 0.65)"
        : "rgba(255, 255, 255, 0.78)";

    const midY = height / 2;
    const clampedProgress = Math.max(0, Math.min(1, progress));
    const playedX = clampedProgress * width;

    // Subtle 1px studio baseline axis across entire width
    ctx.fillStyle = baseAxisColor;
    ctx.fillRect(0, Math.round(midY) - 0.5, width, 1);

    if (!peaks || peaks.length === 0) {
      // Calm minimal hairline track while decoding real peaks (never cartoon bars)
      if (playedX > 0) {
        ctx.fillStyle = accentColor;
        ctx.fillRect(0, Math.round(midY) - 1, playedX, 2);
      }
      if (hoverRatio !== null) {
        const hx = Math.round(hoverRatio * width) + 0.5;
        ctx.fillStyle = playheadColor;
        ctx.fillRect(hx - 0.5, 4, 1, height - 8);
      }
      return;
    }

    // Crisp hairline ticks: fixed 1.5px bar + 2px gap (3.5px pitch) — never stretched wide!
    const barW = height >= 42 ? 2 : 1.5;
    const gap = 2;
    const step = barW + gap;
    const count = Math.max(12, Math.floor((width + gap) / step));
    const bars = resamplePeaks(peaks, count);
    const maxHalf = (height - 4) / 2;

    for (let i = 0; i < count; i++) {
      const x = i * step;
      const center = x + barW / 2;
      const ratio = center / width;
      const amp = bars[i] ?? 0.03;
      const halfH = Math.max(1, amp * maxHalf);

      if (active && ratio <= clampedProgress) {
        ctx.fillStyle = accentColor;
      } else if (hoverRatio !== null && ratio <= hoverRatio) {
        ctx.fillStyle = active && ratio <= clampedProgress ? accentColor : hoverTintColor;
      } else {
        ctx.fillStyle = unplayedColor;
      }

      // Snap to crisp pixel coordinates; flat studio ends (no cartoon pills)
      const y = midY - halfH;
      ctx.fillRect(Math.round(x * dpr) / dpr, y, barW, halfH * 2);
    }

    // Active vertical playhead hairline
    if (active && playedX > 0 && playedX < width) {
      ctx.fillStyle = accentColor;
      ctx.fillRect(Math.round(playedX) - 0.5, 1, 1.5, height - 2);
    }

    // Hover cursor hairline
    if (hoverRatio !== null) {
      const hx = Math.max(0.5, Math.min(width - 0.5, Math.round(hoverRatio * width) + 0.5));
      ctx.fillStyle = playheadColor;
      ctx.fillRect(hx - 0.5, 2, 1, height - 4);
    }
  }, [width, height, peaks, progress, active, hoverRatio, dark, theme, accent]);

  const ratioFromClientX = (clientX: number): number => {
    const el = wrapRef.current;
    if (!el) return 0;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  };

  return (
    <div
      ref={wrapRef}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={ariaLabel}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(progress * duration)}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        e.stopPropagation();
        draggingRef.current = true;
        e.currentTarget.setPointerCapture(e.pointerId);
        const r = ratioFromClientX(e.clientX);
        setHoverRatio(r);
        onSeek(r);
      }}
      onPointerMove={(e) => {
        if (disabled) return;
        const r = ratioFromClientX(e.clientX);
        setHoverRatio(r);
        if (draggingRef.current) {
          onSeek(r);
        }
      }}
      onPointerUp={(e) => {
        if (draggingRef.current) {
          draggingRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }
      }}
      onPointerCancel={() => {
        draggingRef.current = false;
        setHoverRatio(null);
      }}
      onPointerLeave={() => {
        if (!draggingRef.current) setHoverRatio(null);
      }}
      style={{ height }}
      className={cx(
        "relative w-full select-none",
        disabled ? "cursor-default opacity-50" : "cursor-pointer",
        className,
      )}
    >
      <canvas ref={canvasRef} className="block size-full" />
      {hoverRatio !== null && duration > 0 && !disabled && (
        <span
          style={{ left: `${Math.max(4, Math.min(96, hoverRatio * 100))}%` }}
          className={cx(
            "tabular pointer-events-none absolute -top-5 -translate-x-1/2 rounded px-1.5 py-px font-mono text-[10px] leading-tight shadow-xs",
            dark
              ? "bg-white/15 text-white backdrop-blur-sm"
              : "border border-line bg-surface text-fg-2",
          )}
        >
          {formatCueClock(hoverRatio * duration)}
        </span>
      )}
    </div>
  );
});

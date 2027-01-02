import { Film, Image as ImageIcon, Play } from "lucide-react";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { type MediaType, thumbUrl } from "../lib/api";
import { useActivityStore } from "../lib/store";
import { AudioFilmstripThumb, AudioTile } from "./AudioCard";
import { cx } from "./ui";

/** Deterministic subtle accent tint per media item so a grid of placeholders feels refined and organic. */
const TINT_GLOWS = [
  "radial-gradient(circle at 30% 25%, rgba(228,48,77,0.14), transparent 68%)",
  "radial-gradient(circle at 72% 28%, rgba(56,189,248,0.14), transparent 68%)",
  "radial-gradient(circle at 28% 72%, rgba(245,158,11,0.13), transparent 68%)",
  "radial-gradient(circle at 70% 68%, rgba(139,92,246,0.14), transparent 68%)",
  "radial-gradient(circle at 50% 22%, rgba(16,185,129,0.13), transparent 68%)",
  "radial-gradient(circle at 35% 65%, rgba(244,114,182,0.13), transparent 68%)",
] as const;

function tintIndex(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) % TINT_GLOWS.length;
}

function stripExt(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

function formatLabel(format?: string, fileName?: string): string {
  if (format && format.trim()) return format.trim().toUpperCase();
  if (fileName) {
    const dot = fileName.lastIndexOf(".");
    if (dot > 0 && dot < fileName.length - 1) {
      return fileName.slice(dot + 1).toUpperCase();
    }
  }
  return "";
}

/**
 * Isolated subscriber mounted ONLY while a thumbnail is in the failed/placeholder state.
 * Healthy loaded thumbnails never subscribe to `thumbEpoch`, keeping zero re-render overhead
 * while background FFmpeg warming recovers hundreds/thousands of H.265 video thumbnails live.
 */
function ThumbEpochWatcher({ onBump }: { onBump: () => void }) {
  const epoch = useActivityStore((s) => s.thumbEpoch);
  const initialRef = useRef(epoch);
  const cbRef = useRef(onBump);
  cbRef.current = onBump;

  useEffect(() => {
    if (epoch !== initialRef.current) {
      initialRef.current = epoch;
      cbRef.current();
    }
  }, [epoch]);

  return null;
}

/**
 * Theme-aware visual placeholder tile rendered whenever a photo/video thumbnail is still generating
 * or missing a decoder (e.g. H.265/HEVC before FFmpeg is installed). Completely eliminates ugly
 * browser default broken-image glyphs and clipped alt text.
 */
export const MediaPlaceholder = memo(function MediaPlaceholder({
  id,
  mediaType,
  fileName = "",
  format,
  dense = false,
  micro = false,
  dark = false,
  retrying = false,
  className,
}: {
  id: string;
  mediaType: MediaType;
  fileName?: string;
  format?: string;
  dense?: boolean;
  micro?: boolean;
  dark?: boolean;
  retrying?: boolean;
  className?: string;
}) {
  const glow = useMemo(() => TINT_GLOWS[tintIndex(id)]!, [id]);
  const badge = useMemo(() => formatLabel(format, fileName), [format, fileName]);
  const title = useMemo(() => stripExt(fileName), [fileName]);
  const isVideo = mediaType === "video";

  if (mediaType === "audio") {
    return dark && micro ? (
      <AudioFilmstripThumb />
    ) : (
      <AudioTile id={id} fileName={fileName} format={format} compact={dense} micro={micro} className={className} />
    );
  }

  const baseSurface = dark
    ? "bg-gradient-to-br from-white/[0.09] via-white/[0.04] to-black/40 text-white/70 ring-1 ring-inset ring-white/[0.08]"
    : "bg-gradient-to-br from-hover/90 via-surface to-panel text-fg-3 ring-1 ring-inset ring-line";

  if (micro) {
    return (
      <div
        title={fileName || undefined}
        className={cx(
          "relative flex size-full items-center justify-center overflow-hidden select-none",
          baseSurface,
          retrying && "animate-pulse",
          className,
        )}
      >
        <div aria-hidden className="pointer-events-none absolute inset-0" style={{ backgroundImage: glow }} />
        <div
          className={cx(
            "relative flex size-6 items-center justify-center rounded-full",
            dark ? "bg-white/10 text-white/75" : "bg-fg/[0.06] text-fg-2",
          )}
        >
          {isVideo ? (
            <Play size={11} className="translate-x-[0.5px]" fill="currentColor" />
          ) : (
            <ImageIcon size={12} strokeWidth={1.8} />
          )}
        </div>
      </div>
    );
  }

  if (dense) {
    return (
      <div
        title={fileName || undefined}
        className={cx(
          "relative flex size-full flex-col items-center justify-center gap-1 overflow-hidden px-1.5 text-center select-none",
          baseSurface,
          retrying && "animate-pulse",
          className,
        )}
      >
        <div aria-hidden className="pointer-events-none absolute inset-0" style={{ backgroundImage: glow }} />
        <div
          className={cx(
            "relative flex size-7 items-center justify-center rounded-full ring-1 ring-inset transition-transform duration-200 group-hover:scale-105",
            dark
              ? "bg-white/10 text-white/80 ring-white/15"
              : "bg-fg/[0.06] text-fg-2 ring-fg/[0.07] group-hover:text-accent",
          )}
        >
          {isVideo ? <Film size={13} strokeWidth={1.8} /> : <ImageIcon size={13} strokeWidth={1.8} />}
        </div>
        {badge && (
          <span
            className={cx(
              "relative rounded px-1 py-px text-[9px] font-semibold tracking-wider",
              dark ? "bg-white/10 text-white/65" : "bg-fg/[0.06] text-fg-3",
            )}
          >
            {badge}
          </span>
        )}
      </div>
    );
  }

  return (
    <div
      title={fileName || undefined}
      className={cx(
        "relative flex size-full flex-col items-center justify-center overflow-hidden px-3 pb-7 pt-4 text-center select-none",
        baseSurface,
        retrying && "animate-pulse",
        className,
      )}
    >
      <div aria-hidden className="pointer-events-none absolute inset-0" style={{ backgroundImage: glow }} />

      {/* Subtle cinema sprocket strip hint for videos */}
      {isVideo && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-3 top-2.5 flex justify-between opacity-20"
        >
          {Array.from({ length: 6 }).map((_, i) => (
            <span
              key={i}
              className={cx("h-[3px] w-2.5 rounded-full", dark ? "bg-white/70" : "bg-fg-3")}
            />
          ))}
        </div>
      )}

      {/* Centered frosted emblem */}
      <div
        className={cx(
          "relative mb-2 flex size-10 shrink-0 items-center justify-center rounded-2xl ring-1 ring-inset transition-all duration-200 group-hover:scale-105",
          dark
            ? "bg-white/10 text-white/85 ring-white/15"
            : "bg-fg/[0.055] text-fg-2 ring-fg/[0.08] group-hover:bg-accent-soft group-hover:text-accent group-hover:ring-accent/25",
        )}
      >
        {isVideo ? (
          <Film size={19} strokeWidth={1.75} />
        ) : (
          <ImageIcon size={19} strokeWidth={1.75} />
        )}
      </div>

      {/* Format badge + clean truncated filename */}
      <div className="relative flex max-w-full flex-col items-center gap-1 px-1">
        {badge && (
          <span
            className={cx(
              "rounded-md px-1.5 py-0.5 text-[9.5px] font-semibold tracking-wider",
              dark ? "bg-white/10 text-white/75" : "bg-fg/[0.06] text-fg-2",
            )}
          >
            {badge}
          </span>
        )}
        {title && (
          <span
            className={cx(
              "max-w-[140px] truncate text-[11px] leading-tight",
              dark ? "text-white/55" : "text-fg-3",
            )}
          >
            {title}
          </span>
        )}
      </div>
    </div>
  );
});

export interface SmartThumbProps {
  id: string;
  mediaType: MediaType;
  fileName?: string;
  format?: string;
  size?: "sm" | "md" | "lg";
  /** Load a sharper `md` layer on top once available (used for large timeline tiles). */
  sharp?: boolean;
  fit?: "cover" | "contain";
  dense?: boolean;
  micro?: boolean;
  dark?: boolean;
  loading?: "eager" | "lazy";
  className?: string;
  imgClassName?: string;
}

/**
 * Drop-in thumbnail renderer that never displays browser broken-image markers or overflowing alt text.
 * Automatically replaces missing/404 thumbnails with `<MediaPlaceholder />` and smoothly recovers
 * them in real time when FFmpeg installs or background thumbnail warming completes.
 */
export const SmartThumb = memo(function SmartThumb({
  id,
  mediaType,
  fileName = "",
  format,
  size = "sm",
  sharp = false,
  fit = "cover",
  dense = false,
  micro = false,
  dark = false,
  loading,
  className,
  imgClassName,
}: SmartThumbProps) {
  const [state, setState] = useState<"initial" | "loaded" | "failed" | "retrying">("initial");
  const [retry, setRetry] = useState(0);
  const [wantSharp, setWantSharp] = useState(sharp);
  const [sharpLoaded, setSharpLoaded] = useState(false);
  const [sharpFailed, setSharpFailed] = useState(false);

  useEffect(() => {
    setState("initial");
    setRetry(0);
    setWantSharp(sharp);
    setSharpLoaded(false);
    setSharpFailed(false);
  }, [id, size]);

  if (sharp && !wantSharp) {
    setWantSharp(true);
  }

  if (mediaType === "audio") {
    return (
      <MediaPlaceholder
        id={id}
        mediaType="audio"
        fileName={fileName}
        format={format}
        dense={dense}
        micro={micro}
        dark={dark}
        className={className}
      />
    );
  }

  const fitClass = fit === "contain" ? "object-contain" : "object-cover";
  const showPlaceholder = state === "failed" || state === "retrying";

  return (
    <>
      {showPlaceholder && (
        <>
          <MediaPlaceholder
            id={id}
            mediaType={mediaType}
            fileName={fileName}
            format={format}
            dense={dense}
            micro={micro}
            dark={dark}
            retrying={state === "retrying"}
            className={className}
          />
          {state === "failed" && (
            <ThumbEpochWatcher
              onBump={() => {
                setRetry((r) => r + 1);
                setState("retrying");
              }}
            />
          )}
        </>
      )}

      {state !== "failed" && (
        <img
          src={thumbUrl(id, size, retry)}
          alt=""
          loading={loading}
          decoding="async"
          draggable={false}
          onLoad={() => setState("loaded")}
          onError={() => setState("failed")}
          className={cx(
            state === "retrying"
              ? "pointer-events-none absolute inset-0 size-full opacity-0"
              : "size-full",
            fitClass,
            sharpLoaded && state === "loaded" && "opacity-0",
            imgClassName,
          )}
        />
      )}

      {wantSharp && state === "loaded" && !sharpFailed && size === "sm" && (
        <img
          src={thumbUrl(id, "md", retry)}
          alt=""
          decoding="async"
          draggable={false}
          onLoad={() => setSharpLoaded(true)}
          onError={() => setSharpFailed(true)}
          className={cx("absolute inset-0 size-full", fitClass, imgClassName)}
        />
      )}
    </>
  );
});

import { Film, RotateCcw, Sparkles, X } from "lucide-react";
import { useEffect, useState } from "react";
import { thumbUrl } from "../lib/api";
import { shortCityName } from "../lib/format";
import {
  easeOutCubic,
  timestampToCalendarParts,
  type TrajectorySummary,
} from "../lib/geoTrajectory";
import { formatDistanceKm, formatShortDate } from "../lib/geoTrajectoryRender";
import { useLang, useT } from "../lib/i18n";
import { Button, cx } from "./ui";

const DIGITS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] as const;

function DigitReel({
  digit,
  durationMs,
  className,
}: {
  digit: number;
  durationMs: number;
  className?: string;
}) {
  const safe = Math.max(0, Math.min(9, digit | 0));
  return (
    <span
      className={cx("relative inline-block h-[1.12em] w-[0.62em] overflow-hidden align-top", className)}
      aria-hidden="true"
    >
      <span
        className="flex flex-col will-change-transform"
        style={{
          transform: `translate3d(0, -${safe * 10}%, 0)`,
          transition: `transform ${durationMs}ms cubic-bezier(0.22, 1, 0.36, 1)`,
        }}
      >
        {DIGITS.map((d) => (
          <span
            key={d}
            className="flex h-[1.12em] items-center justify-center leading-none"
          >
            {d}
          </span>
        ))}
      </span>
    </span>
  );
}

interface RollingDateClockProps {
  /** Current interpolated Unix timestamp in seconds. */
  timestampSec: number;
  /** Active playback speed (`0.5..64`) used to adapt roll crispness. */
  speed: number;
  /** Optional active city/place label shown subtly beneath the date. */
  placeLabel?: string | null;
  /** Optional cumulative covered distance (km). */
  distanceKm?: number;
  /** Dim/hide smoothly when the ending summary card is open. */
  hidden?: boolean;
  /** Compact proportions for narrow portrait preview frames (e.g., 9:16 iPhone stage). */
  compact?: boolean;
}

/**
 * Fixed-position top-left editorial rolling Year + Date clock displayed during live route trail playback.
 * Large bold rolling Year on top, smaller rolling Date below — matching the exported video HUD.
 */
export function RollingDateClock({
  timestampSec,
  speed,
  placeLabel,
  distanceKm,
  hidden = false,
  compact = false,
}: RollingDateClockProps) {
  const lang = useLang();
  const { year, month, day } = timestampToCalendarParts(timestampSec);

  const y = Math.max(0, Math.min(9999, year));
  const yDigits = [
    Math.floor(y / 1000) % 10,
    Math.floor(y / 100) % 10,
    Math.floor(y / 10) % 10,
    y % 10,
  ];
  const mDigits = [Math.floor(month / 10) % 10, month % 10];
  const dDigits = [Math.floor(day / 10) % 10, day % 10];

  const yearDuration = speed >= 24 ? 130 : speed >= 8 ? 200 : 340;
  const dateDuration = speed >= 24 ? 95 : speed >= 8 ? 145 : 230;

  return (
    <div
      className={cx(
        "map-surface pointer-events-none select-none shadow-pop transition-opacity duration-150",
        compact ? "rounded-xl px-3 py-2" : "rounded-2xl px-4 py-3",
        hidden ? "opacity-0" : "opacity-100",
      )}
      aria-live="off"
      aria-label={`${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`}
    >
      <div className={cx("flex items-stretch", compact ? "gap-2" : "gap-3")}>
        <div className={cx("my-0.5 shrink-0 rounded-full bg-accent", compact ? "w-[3px]" : "w-[3.5px]")} />
        <div className="min-w-0">
          {/* Large bold rolling Year */}
          <div
            className={cx(
              "tabular flex items-center font-bold leading-none tracking-tight text-fg",
              compact ? "text-[26px]" : "text-[34px] sm:text-[38px]",
            )}
          >
            {yDigits.map((d, idx) => (
              <DigitReel key={`y-${idx}`} digit={d} durationMs={yearDuration} />
            ))}
          </div>

          {/* Smaller rolling Date right below */}
          <div
            className={cx(
              "tabular flex items-center font-semibold leading-none text-fg-2",
              compact ? "mt-1 text-[12.5px]" : "mt-1.5 text-[14.5px] sm:text-[15.5px]",
            )}
          >
            <DigitReel digit={mDigits[0]!} durationMs={dateDuration} />
            <DigitReel digit={mDigits[1]!} durationMs={dateDuration} />
            <span className={cx("mx-0.5 font-medium text-fg-3", compact ? "text-[11px]" : "text-[12.5px]")}>
              {lang === "zh" ? "月" : "·"}
            </span>
            <DigitReel digit={dDigits[0]!} durationMs={dateDuration} />
            <DigitReel digit={dDigits[1]!} durationMs={dateDuration} />
            {lang === "zh" && (
              <span className={cx("ml-0.5 font-medium text-fg-3", compact ? "text-[11px]" : "text-[12.5px]")}>日</span>
            )}
          </div>
        </div>
      </div>

      {(placeLabel || (typeof distanceKm === "number" && distanceKm > 0)) && (
        <div
          className={cx(
            "flex items-center gap-1.5 border-t border-line",
            compact ? "mt-1.5 pt-1 text-[10.5px]" : "mt-2 gap-2 pt-1.5 text-[11.5px]",
          )}
        >
          <span className="size-1.5 shrink-0 rounded-full bg-accent" />
          {placeLabel && (
            <span className={cx("truncate font-medium text-fg", compact ? "max-w-[92px]" : "max-w-[140px]")}>
              {placeLabel}
            </span>
          )}
          {typeof distanceKm === "number" && distanceKm > 0 && (
            <span className="tabular text-fg-3">{formatDistanceKm(distanceKm)}</span>
          )}
        </div>
      )}
    </div>
  );
}

interface TrailSummaryOverlayProps {
  open: boolean;
  summary: TrajectorySummary;
  /** Compact/portrait layout used when previewing inside a framed 9:16 / 3:4 / small stage. */
  compact?: boolean;
  onClose: () => void;
  onReplay: () => void;
  onExportVideo: () => void;
}

/**
 * Cinematic ending summary card shown when live route trail playback completes
 * (or on demand from the trail toolbar), summarizing photos, cities, distance, and highlights.
 */
export function TrailSummaryOverlay({
  open,
  summary,
  compact = false,
  onClose,
  onReplay,
  onExportVideo,
}: TrailSummaryOverlayProps) {
  const t = useT();
  const lang = useLang();
  const [countProgress, setCountProgress] = useState(0);

  useEffect(() => {
    if (!open) {
      setCountProgress(0);
      return;
    }
    let rafId = 0;
    const start = performance.now();
    const duration = 780;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / duration);
      setCountProgress(easeOutCubic(p));
      if (p < 1) rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [open]);

  if (!open) return null;

  const startY = new Date(summary.startTime * 1000).getFullYear();
  const endY = new Date(summary.endTime * 1000).getFullYear();
  const yearRange = startY === endY ? String(startY) : `${startY} — ${endY}`;
  const startStr = formatShortDate(summary.startTime, lang);
  const endStr = formatShortDate(summary.endTime, lang);

  const targetCities = summary.hasNamedCities ? summary.cityCount : summary.placeCount;
  const animPhotos = Math.max(1, Math.round(summary.totalItems * countProgress));
  const animCities = Math.max(1, Math.round(targetCities * countProgress));
  const animDist = formatDistanceKm(summary.totalDistanceKm * countProgress);
  const animFourth = summary.topCorridor
    ? `×${Math.max(1, Math.round(summary.topCorridor.passes * countProgress))}`
    : String(Math.max(1, Math.round(summary.stopCount * countProgress)));

  const topRouteText = summary.topCorridor
    ? (() => {
        const a = shortCityName(summary.topCorridor.labelA, lang) ?? t("map.trailUnknownPlace");
        const b = shortCityName(summary.topCorridor.labelB, lang) ?? t("map.trailUnknownPlace");
        return a === b ? a : `${a} ↔ ${b}`;
      })()
    : null;

  const statItems = [
    {
      label: t("map.summaryPhotos"),
      value: animPhotos.toLocaleString(),
      sub:
        summary.videoCount > 0
          ? t("map.summaryIncludingVideos", { n: summary.videoCount })
          : t("map.summaryYears", { n: Math.max(1, summary.yearCount) }),
      accent: false,
    },
    {
      label: summary.hasNamedCities ? t("map.summaryCities") : t("map.summaryPlaces"),
      value: animCities.toLocaleString(),
      sub:
        summary.countryCount >= 2
          ? t("map.summaryCountries", { n: summary.countryCount })
          : t("map.summaryStopsSub", { n: summary.stopCount }),
      accent: false,
    },
    {
      label: t("map.summaryDistance"),
      value: animDist,
      sub: t("map.summaryLegsSub", { n: Math.max(0, summary.stopCount - 1) }),
      accent: false,
    },
    {
      label: summary.topCorridor ? t("map.summaryPeakRoute") : t("map.summaryStops"),
      value: animFourth,
      sub:
        summary.topCorridor && topRouteText
          ? topRouteText
          : t("map.summaryYears", { n: Math.max(1, summary.yearCount) }),
      accent: Boolean(summary.topCorridor),
    },
  ];

  return (
    <div
      className={cx(
        "absolute inset-0 z-[430] flex items-center justify-center bg-black/45 backdrop-blur-[3px] transition-opacity",
        compact ? "p-3" : "p-5",
      )}
      onClick={onClose}
    >
      <div
        className={cx(
          "map-surface anim-pop relative max-h-full w-full overflow-y-auto rounded-2xl shadow-pop",
          compact ? "max-w-[340px]" : "max-w-[680px]",
        )}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Top subtle accent shimmer */}
        <div
          className="h-[3px] w-full"
          style={{
            background: "linear-gradient(90deg, transparent 0%, var(--accent) 50%, transparent 100%)",
          }}
        />

        <button
          type="button"
          aria-label={t("common.close")}
          onClick={onClose}
          className="absolute right-3 top-3 inline-flex size-7 items-center justify-center rounded-lg text-fg-3 transition-colors hover:bg-hover hover:text-fg"
        >
          <X size={15} />
        </button>

        <div className={cx("text-center", compact ? "px-4 py-4" : "px-6 py-6 sm:px-8")}>
          <div className="inline-flex items-center gap-1.5 rounded-full bg-accent-soft px-3 py-1 text-[11px] font-semibold tracking-wide text-accent">
            <Sparkles size={12} />
            <span>{t("map.summaryEyebrow")}</span>
          </div>

          <h2
            className={cx(
              "font-bold tracking-tight text-fg",
              compact ? "mt-2 text-[17px]" : "mt-2.5 text-[22px] sm:text-[26px]",
            )}
          >
            {yearRange} · {t("map.summaryTitle")}
          </h2>

          <p className={cx("tabular mt-1 text-fg-2", compact ? "text-[11px]" : "text-[12.5px]")}>
            {startStr} — {endStr} · {t("map.summarySpanDays", { days: summary.spanDays })}
          </p>

          {/* 4 Hero Stat Cards */}
          <div
            className={cx(
              "grid gap-2",
              compact ? "mt-3.5 grid-cols-2" : "mt-5 grid-cols-2 gap-2.5 sm:grid-cols-4",
            )}
          >
            {statItems.map((item) => (
              <div
                key={item.label}
                className={cx(
                  "rounded-xl border border-line bg-hover/55",
                  compact ? "px-2.5 py-2.5" : "px-3 py-3.5",
                )}
              >
                <div className={cx("font-medium text-fg-2", compact ? "text-[10.5px]" : "text-[11px]")}>
                  {item.label}
                </div>
                <div
                  className={cx(
                    "tabular mt-1 truncate font-bold leading-tight",
                    compact ? "text-[18px]" : "mt-1.5 text-[22px]",
                    item.accent ? "text-accent" : "text-fg",
                  )}
                >
                  {item.value}
                </div>
                <div className={cx("mt-0.5 truncate text-fg-3", compact ? "text-[10px]" : "mt-1 text-[10.5px]")}>
                  {item.sub}
                </div>
              </div>
            ))}
          </div>

          {/* Top Visited Cities Pills */}
          {summary.topCities.length > 0 && (
            <div className={cx("flex flex-wrap items-center justify-center gap-1.5", compact ? "mt-3" : "mt-4")}>
              {summary.topCities.slice(0, compact ? 4 : 5).map((c) => (
                <span
                  key={c.label}
                  className={cx(
                    "tabular inline-flex items-center gap-1 rounded-full border border-line bg-hover/50 text-fg-2",
                    compact ? "px-2 py-0.5 text-[10.5px]" : "gap-1.5 px-2.5 py-1 text-[11.5px]",
                  )}
                >
                  <span className="font-medium text-fg">{c.label}</span>
                  <span className="text-fg-3">{c.count}</span>
                </span>
              ))}
            </div>
          )}

          {/* Highlight Memory Filmstrip */}
          {summary.highlightMediaIds.length > 0 && (
            <div
              className={cx(
                "grid gap-1.5",
                compact ? "mt-3 grid-cols-4" : "mt-4 grid-cols-4 gap-2 sm:grid-cols-5",
              )}
            >
              {summary.highlightMediaIds.slice(0, compact ? 4 : 5).map((id) => (
                <div
                  key={id}
                  className="aspect-[4/3] overflow-hidden rounded-lg border border-line bg-surface"
                >
                  <img
                    src={thumbUrl(id, "sm")}
                    alt=""
                    loading="eager"
                    className="size-full object-cover"
                  />
                </div>
              ))}
            </div>
          )}

          {/* Interactive Actions */}
          <div className={cx("flex flex-wrap items-center justify-center gap-2", compact ? "mt-3.5" : "mt-5")}>
            <Button variant="secondary" size="sm" onClick={onReplay}>
              <RotateCcw size={13} /> {t("map.trailReplay")}
            </Button>
            <Button variant="primary" size="sm" onClick={onExportVideo}>
              <Film size={13} /> {t("map.exportVideo")}
            </Button>
            {!compact && (
              <Button variant="ghost" size="sm" onClick={onClose}>
                {t("common.close")}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

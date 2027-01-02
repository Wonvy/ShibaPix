import { Sunrise, Sunset, X } from "lucide-react";
import { useMemo } from "react";
import type { GridItem } from "../lib/api";
import { type MessageKey, useT } from "../lib/i18n";
import {
  buildSolarGradient,
  collectSameDayMarkers,
  dayPositionFromTimestamp,
  parseClockMinutes,
  phaseAccentColor,
} from "../lib/timeRuler";
import { cx } from "./ui";

const HALF_HOURS = Array.from({ length: 49 }, (_, i) => i);

export interface CaptureTimeRulerProps {
  item: GridItem;
  takenAt: number;
  items: GridItem[];
  sunrise?: string | null;
  sunset?: string | null;
  hudHidden?: boolean;
  onSelectPhoto?: (id: string) => void;
  onClose?: () => void;
}

export function CaptureTimeRuler({
  item,
  takenAt,
  items,
  sunrise,
  sunset,
  hudHidden = false,
  onSelectPhoto,
  onClose,
}: CaptureTimeRulerProps) {
  const t = useT();

  const pos = useMemo(() => dayPositionFromTimestamp(takenAt), [takenAt]);
  const sunriseMin = useMemo(() => parseClockMinutes(sunrise), [sunrise]);
  const sunsetMin = useMemo(() => parseClockMinutes(sunset), [sunset]);
  const solarGradient = useMemo(
    () => buildSolarGradient(sunriseMin, sunsetMin),
    [sunriseMin, sunsetMin],
  );
  const siblings = useMemo(
    () => collectSameDayMarkers(items, item.id, takenAt),
    [items, item.id, takenAt],
  );

  const accent = phaseAccentColor(pos.phase);
  const phaseLabel = t(`timeRuler.phase.${pos.phase}` as MessageKey);
  // Keep the floating time badge comfortably inside the ruler bounds near 00:00 and 24:00.
  const badgeLeft = Math.max(5.5, Math.min(94.5, pos.pct));
  const sunrisePct = sunriseMin !== null ? (sunriseMin / 1440) * 100 : null;
  const sunsetPct = sunsetMin !== null ? (sunsetMin / 1440) * 100 : null;

  return (
    <div
      className={cx(
        "anim-fade group/ruler pointer-events-none absolute inset-x-0 top-0 z-20 px-6 pb-2 pt-2 transition-opacity duration-300",
        hudHidden ? "opacity-55 hover:opacity-100" : "opacity-100",
      )}
    >
      <div className="relative mx-auto max-w-[1160px] rounded-xl border border-white/[0.08] bg-black/38 px-4 pb-2 pt-1.5 shadow-lg backdrop-blur-md">
        {/* Top row: floating active capture time badge + subtle hide button */}
        <div className="relative h-5 select-none">
          <div
            className="absolute top-0 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-white/[0.12] bg-black/75 px-2 py-0.5 text-[10.5px] leading-none text-white shadow transition-[left] duration-300 ease-out"
            style={{ left: `${badgeLeft}%` }}
          >
            <span
              className="size-1.5 shrink-0 rounded-full"
              style={{ backgroundColor: accent, boxShadow: `0 0 6px ${accent}` }}
            />
            <span className="tabular font-semibold tracking-tight text-white">
              {pos.timeLabel}
            </span>
            <span className="text-white/55">{phaseLabel}</span>
          </div>

          {onClose && (
            <button
              type="button"
              title={t("timeRuler.hide")}
              aria-label={t("timeRuler.hide")}
              onClick={onClose}
              className="pointer-events-auto absolute right-0 top-0 inline-flex size-5 items-center justify-center rounded-md text-white/35 opacity-0 transition hover:bg-white/10 hover:text-white group-hover/ruler:opacity-100 focus-visible:opacity-100"
            >
              <X size={11.5} />
            </button>
          )}
        </div>

        {/* Solar 24-hour horizon ribbon + same-day photo markers + animated indicator needle */}
        <div className="relative mt-1 h-4">
          {/* Solar gradient bar */}
          <div
            className="absolute inset-x-0 top-1/2 h-[3px] -translate-y-1/2 rounded-full"
            style={{ background: solarGradient }}
          />

          {/* Sunrise & Sunset indicators (when available from weather metadata) */}
          {sunrisePct !== null && sunrise && (
            <div
              title={`${t("timeRuler.sunrise")} ${sunrise}`}
              className="pointer-events-auto absolute top-1/2 -translate-x-1/2 -translate-y-1/2 text-amber-300/80"
              style={{ left: `${sunrisePct}%` }}
            >
              <Sunrise size={10} />
            </div>
          )}
          {sunsetPct !== null && sunset && (
            <div
              title={`${t("timeRuler.sunset")} ${sunset}`}
              className="pointer-events-auto absolute top-1/2 -translate-x-1/2 -translate-y-1/2 text-orange-300/80"
              style={{ left: `${sunsetPct}%` }}
            >
              <Sunset size={10} />
            </div>
          )}

          {/* Other photos taken on the same calendar day (clickable to jump) */}
          {siblings.map((m) => (
            <button
              key={m.id}
              type="button"
              title={`${m.timeLabel} · ${m.fileName}`}
              onClick={() => onSelectPhoto?.(m.id)}
              className="pointer-events-auto absolute top-1/2 size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-white/40 transition-transform hover:scale-150 hover:bg-white"
              style={{ left: `${m.pct}%` }}
            />
          ))}

          {/* Active capture-time needle + glowing dot */}
          <div
            className="pointer-events-none absolute inset-y-0 -translate-x-1/2 transition-[left] duration-300 ease-out"
            style={{ left: `${pos.pct}%` }}
          >
            <div
              className="mx-auto h-full w-[1.5px] rounded-full"
              style={{ backgroundColor: accent }}
            />
            <div
              className="absolute left-1/2 top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-black/75"
              style={{
                backgroundColor: "#ffffff",
                boxShadow: `0 0 8px ${accent}`,
              }}
            />
          </div>
        </div>

        {/* 24-hour precision ruler ticks (00:00 .. 24:00) */}
        <div className="relative mt-0.5 h-4 select-none">
          {HALF_HOURS.map((half) => {
            const pct = (half / 48) * 100;
            const isHour = half % 2 === 0;
            const hour = half / 2;
            const isMajor = isHour && hour % 3 === 0;
            const isNearActive = isMajor && Math.abs(hour - pos.minutesOfDay / 60) <= 1.5;

            return (
              <div
                key={half}
                className="absolute top-0 -translate-x-1/2"
                style={{ left: `${pct}%` }}
              >
                <div
                  className={cx(
                    "mx-auto w-px",
                    isMajor
                      ? isNearActive
                        ? "h-2 bg-white/85"
                        : "h-2 bg-white/45"
                      : isHour
                        ? "h-1.5 bg-white/24"
                        : "h-1 bg-white/12",
                  )}
                />
                {isMajor && (
                  <div
                    className={cx(
                      "tabular mt-0.5 text-center font-mono text-[9px] leading-none",
                      isNearActive ? "font-semibold text-white/90" : "text-white/42",
                    )}
                  >
                    {String(hour).padStart(2, "0")}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

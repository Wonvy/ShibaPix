import { Calendar, ChevronLeft, ChevronRight, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useLang, useT } from "../lib/i18n";
import {
  formatMapTimeFilterLabel,
  isTimeFilterActive,
  type MapTimeFilter,
  type MapYearSummary,
  stepMapTimeFilter,
} from "../lib/mapTimeFilter";
import { cx } from "./ui";

interface MapTimeFilterProps {
  value: MapTimeFilter;
  onChange: (next: MapTimeFilter) => void;
  calendar: MapYearSummary[];
}

const MONTHS_ZH = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
const MONTHS_EN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function MapTimeFilterControl({ value, onChange, calendar }: MapTimeFilterProps) {
  const t = useT();
  const lang = useLang();
  const isZh = lang.startsWith("zh");
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  const now = useMemo(() => new Date(), []);
  const curYear = now.getFullYear();
  const curMonth = now.getMonth() + 1;

  const yearOptions = useMemo(() => {
    const map = new Map<number, MapYearSummary>();
    for (const item of calendar) map.set(item.year, item);
    if (!map.has(curYear)) {
      map.set(curYear, { year: curYear, count: 0, months: {} });
    }
    return [...map.values()].sort((a, b) => b.year - a.year);
  }, [calendar, curYear]);

  const [browseYear, setBrowseYear] = useState<number>(() => {
    if (value.kind === "year" || value.kind === "month") return value.year;
    return calendar[0]?.year ?? curYear;
  });

  useEffect(() => {
    if (value.kind === "year" || value.kind === "month") {
      setBrowseYear(value.year);
    }
  }, [value]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [open]);

  const active = isTimeFilterActive(value);
  const canStep = value.kind === "year" || value.kind === "month";
  const label = formatMapTimeFilterLabel(
    value,
    lang,
    {
      all: t("map.timeAll"),
      thisYear: t("map.timeThisYear"),
      thisMonth: t("map.timeThisMonth"),
      last30d: t("map.timeLast30d"),
      last1y: t("map.timeLast1y"),
      custom: t("map.timeCustom"),
    },
    now,
  );

  const browseSummary = yearOptions.find((y) => y.year === browseYear);
  const customFrom = value.kind === "custom" ? value.from : "";
  const customTo = value.kind === "custom" ? value.to : "";

  return (
    <div ref={wrapRef} className="relative inline-flex items-center">
      <div className="inline-flex items-center rounded-lg">
        {canStep && (
          <button
            type="button"
            title={t("map.timePrev")}
            aria-label={t("map.timePrev")}
            onClick={() => onChange(stepMapTimeFilter(value, -1))}
            className="inline-flex h-6 w-5 items-center justify-center rounded-l-lg text-fg-2 transition-colors hover:bg-hover hover:text-fg"
          >
            <ChevronLeft size={13} />
          </button>
        )}
        <button
          type="button"
          aria-expanded={open}
          title={t("map.timeRangeLabel")}
          onClick={() => setOpen((v) => !v)}
          className={cx(
            "inline-flex h-6 items-center gap-1.5 px-2 text-[12px] font-medium transition-colors",
            canStep ? "rounded-none" : active ? "rounded-l-lg" : "rounded-lg",
            active
              ? "bg-accent-soft text-accent"
              : "text-fg-2 hover:bg-hover hover:text-fg",
          )}
        >
          <Calendar size={12.5} className="shrink-0" />
          <span className="tabular max-w-[165px] truncate">{label}</span>
        </button>
        {canStep && (
          <button
            type="button"
            title={t("map.timeNext")}
            aria-label={t("map.timeNext")}
            onClick={() => onChange(stepMapTimeFilter(value, 1))}
            className="inline-flex h-6 w-5 items-center justify-center text-fg-2 transition-colors hover:bg-hover hover:text-fg"
          >
            <ChevronRight size={13} />
          </button>
        )}
        {active && (
          <button
            type="button"
            title={t("map.timeClear")}
            aria-label={t("map.timeClear")}
            onClick={() => onChange({ kind: "all" })}
            className="inline-flex h-6 w-5 items-center justify-center rounded-r-lg text-fg-3 transition-colors hover:bg-hover hover:text-fg"
          >
            <X size={11.5} />
          </button>
        )}
      </div>

      {open && (
        <div
          className="map-surface anim-pop absolute left-0 top-[calc(100%+8px)] z-[460] w-[312px] rounded-2xl border border-line p-3.5 shadow-pop"
          onWheel={(e) => e.stopPropagation()}
        >
          {/* Quick Presets */}
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                {
                  key: "all",
                  label: t("map.timeAll"),
                  active: value.kind === "all",
                  next: { kind: "all" } as MapTimeFilter,
                },
                {
                  key: "thisYear",
                  label: t("map.timeThisYear"),
                  active: value.kind === "year" && value.year === curYear,
                  next: { kind: "year", year: curYear } as MapTimeFilter,
                },
                {
                  key: "thisMonth",
                  label: t("map.timeThisMonth"),
                  active: value.kind === "month" && value.year === curYear && value.month === curMonth,
                  next: { kind: "month", year: curYear, month: curMonth } as MapTimeFilter,
                },
                {
                  key: "lastYear",
                  label: t("map.timeLastYear"),
                  active: value.kind === "year" && value.year === curYear - 1,
                  next: { kind: "year", year: curYear - 1 } as MapTimeFilter,
                },
                {
                  key: "30d",
                  label: t("map.timeLast30d"),
                  active: value.kind === "days" && value.days === 30,
                  next: { kind: "days", days: 30 } as MapTimeFilter,
                },
                {
                  key: "1y",
                  label: t("map.timeLast1y"),
                  active: value.kind === "days" && value.days === 365,
                  next: { kind: "days", days: 365 } as MapTimeFilter,
                },
              ]
            ).map((preset) => (
              <button
                key={preset.key}
                type="button"
                onClick={() => {
                  onChange(preset.next);
                  setOpen(false);
                }}
                className={cx(
                  "rounded-lg px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                  preset.active
                    ? "bg-accent-strong text-white"
                    : "bg-hover text-fg-2 hover:bg-active hover:text-fg",
                )}
              >
                {preset.label}
              </button>
            ))}
          </div>

          {/* Year Selector */}
          <div className="mt-3 border-t border-line pt-2.5">
            <div className="mb-1.5 flex items-center justify-between text-[11px] font-medium text-fg-3">
              <span>{t("map.timeYears")}</span>
              {browseSummary && (
                <span className="tabular text-[10.5px]">
                  {isZh ? `${browseYear}年 · ${browseSummary.count} 张` : `${browseYear} · ${browseSummary.count}`}
                </span>
              )}
            </div>
            <div className="no-scrollbar flex items-center gap-1 overflow-x-auto pb-0.5">
              {yearOptions.map((y) => {
                const isSelectedYear = value.kind === "year" && value.year === y.year;
                const isBrowsing = browseYear === y.year;
                return (
                  <button
                    key={y.year}
                    type="button"
                    onClick={() => {
                      setBrowseYear(y.year);
                      onChange({ kind: "year", year: y.year });
                    }}
                    className={cx(
                      "tabular inline-flex shrink-0 items-center gap-1 rounded-lg px-2 py-1 text-[11.5px] font-medium transition-colors",
                      isSelectedYear
                        ? "bg-accent-strong text-white"
                        : isBrowsing
                          ? "bg-accent-soft text-accent ring-1 ring-accent/30"
                          : y.count > 0
                            ? "bg-hover text-fg-2 hover:bg-active hover:text-fg"
                            : "bg-hover/50 text-fg-4 hover:text-fg-2",
                    )}
                  >
                    <span>{y.year}</span>
                    {y.count > 0 && (
                      <span
                        className={cx(
                          "text-[10px]",
                          isSelectedYear ? "text-white/80" : "text-fg-3",
                        )}
                      >
                        {y.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* 12-Month Matrix for Browsed Year */}
          <div className="mt-2.5">
            <div className="mb-1.5 text-[11px] font-medium text-fg-3">{t("map.timeMonths")}</div>
            <div className="grid grid-cols-4 gap-1">
              {(isZh ? MONTHS_ZH : MONTHS_EN).map((mLabel, idx) => {
                const month = idx + 1;
                const count = browseSummary?.months[month] ?? 0;
                const isSelected =
                  value.kind === "month" && value.year === browseYear && value.month === month;
                return (
                  <button
                    key={month}
                    type="button"
                    onClick={() => {
                      if (isSelected) {
                        onChange({ kind: "year", year: browseYear });
                      } else {
                        onChange({ kind: "month", year: browseYear, month });
                      }
                    }}
                    className={cx(
                      "flex flex-col items-center justify-center rounded-lg px-1 py-1.5 text-[11.5px] transition-colors",
                      isSelected
                        ? "bg-accent-strong font-semibold text-white"
                        : count > 0
                          ? "bg-hover font-medium text-fg hover:bg-active"
                          : "bg-hover/40 text-fg-4 hover:bg-hover/70 hover:text-fg-2",
                    )}
                  >
                    <span>{mLabel}</span>
                    <span
                      className={cx(
                        "tabular text-[9.5px] leading-tight",
                        isSelected ? "text-white/80" : count > 0 ? "text-fg-3" : "text-fg-4/60",
                      )}
                    >
                      {count > 0 ? count : "–"}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Custom Date Range */}
          <div className="mt-3 border-t border-line pt-2.5">
            <div className="mb-1.5 text-[11px] font-medium text-fg-3">{t("map.timeCustom")}</div>
            <div className="grid grid-cols-2 gap-1.5">
              <input
                type="date"
                aria-label="Start date"
                value={customFrom}
                onChange={(e) => {
                  const nextFrom = e.target.value;
                  if (!nextFrom && !customTo) onChange({ kind: "all" });
                  else onChange({ kind: "custom", from: nextFrom, to: customTo });
                }}
                className="tabular h-7 w-full rounded-lg border border-line bg-bg px-2 text-[11px] text-fg outline-none focus:border-accent"
              />
              <input
                type="date"
                aria-label="End date"
                value={customTo}
                onChange={(e) => {
                  const nextTo = e.target.value;
                  if (!customFrom && !nextTo) onChange({ kind: "all" });
                  else onChange({ kind: "custom", from: customFrom, to: nextTo });
                }}
                className="tabular h-7 w-full rounded-lg border border-line bg-bg px-2 text-[11px] text-fg outline-none focus:border-accent"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

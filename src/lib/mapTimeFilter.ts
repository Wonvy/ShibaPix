import type { GeoMediaPoint } from "./api";

export type MapTimeFilter =
  | { kind: "all" }
  | { kind: "year"; year: number }
  | { kind: "month"; year: number; month: number } // month: 1..12
  | { kind: "days"; days: number }
  | { kind: "custom"; from: string; to: string }; // YYYY-MM-DD (inclusive)

export interface MapYearSummary {
  year: number;
  count: number;
  /** Month index 1..12 -> geotagged photo count. */
  months: Record<number, number>;
}

/** Local start-of-day Unix seconds for `YYYY-MM-DD`. */
export function parseLocalDateStart(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d, 0, 0, 0, 0);
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
  return Math.floor(dt.getTime() / 1000);
}

/** Exclusive local end-of-day Unix seconds (start of the following day) for `YYYY-MM-DD`. */
export function parseLocalDateEndExclusive(ymd: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, mo - 1, d + 1, 0, 0, 0, 0);
  return Math.floor(dt.getTime() / 1000);
}

/**
 * Resolve `[startSec, endSec)` bounds in Unix seconds for a `MapTimeFilter`.
 * `null` on either side means unbounded.
 */
export function resolveMapTimeBounds(
  filter: MapTimeFilter,
  now: Date = new Date(),
): { fromSec: number | null; toSec: number | null } {
  switch (filter.kind) {
    case "all":
      return { fromSec: null, toSec: null };
    case "year": {
      const start = Math.floor(new Date(filter.year, 0, 1, 0, 0, 0, 0).getTime() / 1000);
      const end = Math.floor(new Date(filter.year + 1, 0, 1, 0, 0, 0, 0).getTime() / 1000);
      return { fromSec: start, toSec: end };
    }
    case "month": {
      const start = Math.floor(new Date(filter.year, filter.month - 1, 1, 0, 0, 0, 0).getTime() / 1000);
      const end = Math.floor(new Date(filter.year, filter.month, 1, 0, 0, 0, 0).getTime() / 1000);
      return { fromSec: start, toSec: end };
    }
    case "days": {
      const days = Math.max(1, Math.round(filter.days));
      const end = Math.floor(now.getTime() / 1000) + 1;
      const start = end - days * 86400;
      return { fromSec: start, toSec: end };
    }
    case "custom": {
      const a = filter.from ? parseLocalDateStart(filter.from) : null;
      const b = filter.to ? parseLocalDateEndExclusive(filter.to) : null;
      if (a !== null && b !== null && a >= b) {
        // User entered inverted dates: swap gracefully so the range still works.
        const swappedStart = parseLocalDateStart(filter.to);
        const swappedEnd = parseLocalDateEndExclusive(filter.from);
        return { fromSec: swappedStart, toSec: swappedEnd };
      }
      return { fromSec: a, toSec: b };
    }
  }
}

/** Filter geotagged points by the active time range. */
export function filterGeoPointsByTime(
  points: readonly GeoMediaPoint[],
  filter: MapTimeFilter,
  now: Date = new Date(),
): GeoMediaPoint[] {
  if (filter.kind === "all") return points as GeoMediaPoint[];
  const { fromSec, toSec } = resolveMapTimeBounds(filter, now);
  if (fromSec === null && toSec === null) return points as GeoMediaPoint[];
  return points.filter((p) => {
    if (fromSec !== null && p.taken_at < fromSec) return false;
    if (toSec !== null && p.taken_at >= toSec) return false;
    return true;
  });
}

/** Group geotagged points by calendar year & month (descending year order). */
export function summarizeGeoPointCalendar(points: readonly GeoMediaPoint[]): MapYearSummary[] {
  const byYear = new Map<number, MapYearSummary>();
  for (const p of points) {
    if (!Number.isFinite(p.taken_at) || p.taken_at <= 0) continue;
    const d = new Date(p.taken_at * 1000);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    let entry = byYear.get(y);
    if (!entry) {
      entry = { year: y, count: 0, months: {} };
      byYear.set(y, entry);
    }
    entry.count += 1;
    entry.months[m] = (entry.months[m] ?? 0) + 1;
  }
  return [...byYear.values()].sort((a, b) => b.year - a.year);
}

/** Step a year or month filter forward/backward by `delta` (-1 or +1). */
export function stepMapTimeFilter(filter: MapTimeFilter, delta: -1 | 1): MapTimeFilter {
  if (filter.kind === "year") {
    return { kind: "year", year: filter.year + delta };
  }
  if (filter.kind === "month") {
    const totalMonths = filter.year * 12 + (filter.month - 1) + delta;
    const nextYear = Math.floor(totalMonths / 12);
    const nextMonth = ((totalMonths % 12) + 12) % 12 + 1;
    return { kind: "month", year: nextYear, month: nextMonth };
  }
  return filter;
}

export function isTimeFilterActive(filter: MapTimeFilter): boolean {
  if (filter.kind === "all") return false;
  if (filter.kind === "custom") return Boolean(filter.from || filter.to);
  return true;
}

export function formatMapTimeFilterLabel(
  filter: MapTimeFilter,
  lang: string,
  labels: {
    all: string;
    thisYear: string;
    thisMonth: string;
    last30d: string;
    last1y: string;
    custom: string;
  },
  now: Date = new Date(),
): string {
  const isZh = lang.startsWith("zh");
  const curY = now.getFullYear();
  const curM = now.getMonth() + 1;
  switch (filter.kind) {
    case "all":
      return labels.all;
    case "year":
      if (filter.year === curY) return `${labels.thisYear} (${curY})`;
      return isZh ? `${filter.year}年` : String(filter.year);
    case "month":
      if (filter.year === curY && filter.month === curM) {
        return isZh ? `${labels.thisMonth} (${curM}月)` : `${labels.thisMonth}`;
      }
      if (isZh) return `${filter.year}年${filter.month}月`;
      return `${new Date(filter.year, filter.month - 1, 1).toLocaleString("en-US", { month: "short" })} ${filter.year}`;
    case "days":
      if (filter.days === 30) return labels.last30d;
      if (filter.days === 365) return labels.last1y;
      return isZh ? `近 ${filter.days} 天` : `Last ${filter.days}d`;
    case "custom":
      if (filter.from && filter.to) return `${filter.from} ~ ${filter.to}`;
      if (filter.from) return `${filter.from} ~`;
      if (filter.to) return `~ ${filter.to}`;
      return labels.custom;
  }
}

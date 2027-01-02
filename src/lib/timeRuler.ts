export type DayPhase =
  | "lateNight"
  | "dawn"
  | "morning"
  | "forenoon"
  | "noon"
  | "afternoon"
  | "evening"
  | "night";

export interface DayPosition {
  year: number;
  month: number;
  day: number;
  dayKey: string;
  hour: number;
  minute: number;
  second: number;
  minutesOfDay: number;
  /** Position along the 24-hour ruler (`0..100`). */
  pct: number;
  /** Formatted `"HH:MM"`. */
  timeLabel: string;
  phase: DayPhase;
}

export interface SameDayMarker {
  id: string;
  fileName: string;
  pct: number;
  timeLabel: string;
}

const pad2 = (n: number) => String(n).padStart(2, "0");

export function phaseOfHour(hour: number): DayPhase {
  if (hour < 4) return "lateNight";
  if (hour < 6) return "dawn";
  if (hour < 9) return "morning";
  if (hour < 12) return "forenoon";
  if (hour < 14) return "noon";
  if (hour < 17) return "afternoon";
  if (hour < 19) return "evening";
  return "night";
}

export function dayPositionFromTimestamp(tsSecs: number): DayPosition {
  const d = new Date(tsSecs * 1000);
  const year = d.getFullYear();
  const month = d.getMonth() + 1;
  const day = d.getDate();
  const hour = d.getHours();
  const minute = d.getMinutes();
  const second = d.getSeconds();
  const minutesOfDay = hour * 60 + minute + second / 60;
  const pct = Math.max(0, Math.min(100, (minutesOfDay / 1440) * 100));
  return {
    year,
    month,
    day,
    dayKey: `${year}-${pad2(month)}-${pad2(day)}`,
    hour,
    minute,
    second,
    minutesOfDay,
    pct,
    timeLabel: `${pad2(hour)}:${pad2(minute)}`,
    phase: phaseOfHour(hour),
  };
}

/** Parse `"HH:MM"` or `"HH:MM:SS"` into minutes since midnight (`0..1440`). */
export function parseClockMinutes(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isFinite(h) || !Number.isFinite(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return h * 60 + min;
}

/**
 * Build a smooth 24-hour solar horizon CSS gradient reflecting night, dawn, daylight,
 * golden sunset, and blue hour based on real (or default 06:00 / 18:30) sunrise & sunset times.
 */
export function buildSolarGradient(
  sunriseMin?: number | null,
  sunsetMin?: number | null,
): string {
  const sr = typeof sunriseMin === "number" && Number.isFinite(sunriseMin) ? sunriseMin : 360; // 06:00
  const ss = typeof sunsetMin === "number" && Number.isFinite(sunsetMin) ? sunsetMin : 1110; // 18:30
  const toPct = (m: number) => `${Math.max(0, Math.min(100, (m / 1440) * 100)).toFixed(1)}%`;

  const dawnStart = Math.max(0, sr - 65);
  const morningEnd = Math.min(ss - 60, sr + 85);
  const noon = (sr + ss) / 2;
  const goldenStart = Math.max(sr + 60, ss - 75);
  const duskEnd = Math.min(1440, ss + 65);

  return `linear-gradient(90deg,
    rgba(30, 41, 88, 0.72) 0%,
    rgba(34, 48, 102, 0.75) ${toPct(dawnStart)},
    rgba(245, 158, 11, 0.75) ${toPct(sr)},
    rgba(125, 211, 252, 0.65) ${toPct(morningEnd)},
    rgba(253, 224, 71, 0.72) ${toPct(noon)},
    rgba(251, 146, 60, 0.78) ${toPct(goldenStart)},
    rgba(244, 114, 182, 0.68) ${toPct(ss)},
    rgba(49, 64, 128, 0.75) ${toPct(duskEnd)},
    rgba(28, 38, 82, 0.72) 100%)`;
}

/** Accent color of the active capture-time indicator matching the time of day. */
export function phaseAccentColor(phase: DayPhase): string {
  switch (phase) {
    case "lateNight":
    case "night":
      return "#818cf8"; // soft indigo moonlight
    case "dawn":
      return "#f59e0b"; // warm dawn amber
    case "morning":
      return "#fbbf24"; // crisp morning gold
    case "forenoon":
    case "noon":
      return "#fde047"; // bright daylight sun
    case "afternoon":
      return "#38bdf8"; // clear afternoon sky
    case "evening":
      return "#fb923c"; // sunset orange
  }
}

/**
 * Collect compact markers for other photos taken on the exact same calendar day,
 * thinning out burst clusters (< 0.45% apart on the 24h bar) to keep the ruler calm and crisp.
 */
export function collectSameDayMarkers(
  items: { id: string; taken_at: number; file_name: string }[],
  currentId: string,
  currentTs: number,
): SameDayMarker[] {
  const cur = dayPositionFromTimestamp(currentTs);
  const raw: SameDayMarker[] = [];

  for (const it of items) {
    if (it.id === currentId) continue;
    const pos = dayPositionFromTimestamp(it.taken_at);
    if (pos.dayKey !== cur.dayKey) continue;
    raw.push({
      id: it.id,
      fileName: it.file_name,
      pct: pos.pct,
      timeLabel: pos.timeLabel,
    });
  }

  raw.sort((a, b) => a.pct - b.pct);
  const out: SameDayMarker[] = [];
  for (const m of raw) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(m.pct - prev.pct) < 0.45) continue;
    out.push(m);
  }
  return out;
}

/**
 * Pure optical & photographic math for visualizing aperture iris opening, shutter motion dial,
 * focal-length field-of-view cone, ISO sensitivity gain, and viewfinder EV compensation meters.
 */

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function parseApertureNumber(fNumber?: number | null, text?: string | null): number | null {
  if (typeof fNumber === "number" && Number.isFinite(fNumber) && fNumber > 0) return fNumber;
  if (!text) return null;
  const m = /f\/?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(text) ?? /^([0-9]+(?:\.[0-9]+)?)$/.exec(text.trim());
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function parseShutterSeconds(seconds?: number | null, text?: string | null): number | null {
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) return seconds;
  if (!text) return null;
  const clean = text.trim().replace(/s$/i, "").trim();
  if (clean.includes("/")) {
    const [n, d] = clean.split("/");
    const num = Number(n);
    const den = Number(d);
    if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) return num / den;
    return null;
  }
  const v = Number(clean);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export function parseFocalMm(focalMm?: number | null, text?: string | null): number | null {
  if (typeof focalMm === "number" && Number.isFinite(focalMm) && focalMm > 0) return focalMm;
  if (!text) return null;
  const m = /([0-9]+(?:\.[0-9]+)?)\s*mm/i.exec(text) ?? /^([0-9]+(?:\.[0-9]+)?)$/.exec(text.trim());
  if (!m) return null;
  const v = Number(m[1]);
  return Number.isFinite(v) && v > 0 ? v : null;
}

export type DofHint = "shallow" | "balanced" | "deep";

export interface ApertureVisual {
  fNumber: number;
  label: string;
  /** `1.0` = wide open (`f/1.0`), `0.20` = stopped down (`f/22+`). */
  openRatio: number;
  dof: DofHint;
}

export function computeApertureVisual(fNumber: number): ApertureVisual {
  const safe = clamp(fNumber, 0.7, 64);
  // APEX Av = 2 * log2(N). f/1.0 -> 0, f/2.8 -> 3, f/5.6 -> 5, f/11 -> 7, f/22 -> 9.
  const av = Math.max(0, 2 * Math.log2(Math.max(1, safe)));
  const stopNorm = clamp(av / 9, 0, 1);
  const openRatio = +(1 - 0.8 * stopNorm).toFixed(3);
  const dof: DofHint = safe <= 2.4 ? "shallow" : safe <= 6.3 ? "balanced" : "deep";
  const digits = safe < 10 && Math.abs(safe - Math.round(safe)) >= 0.05 ? 1 : 0;
  return {
    fNumber: safe,
    label: `f/${+safe.toFixed(digits || 1)}`,
    openRatio,
    dof,
  };
}

export type MotionHint = "freeze" | "handheld" | "long";

export interface ShutterVisual {
  seconds: number;
  label: string;
  /** `0.0` = long exposure (`>= 4s`), `1.0` = high-speed freeze (`<= 1/8000s`). */
  speedRatio: number;
  motion: MotionHint;
}

export function computeShutterVisual(seconds: number): ShutterVisual {
  const safe = clamp(seconds, 1 / 32000, 3600);
  const minLog = Math.log2(1 / 8000); // -12.966
  const maxLog = Math.log2(4); // +2
  const logVal = clamp(Math.log2(safe), minLog, maxLog);
  // Invert so faster shutter speeds fill further clockwise on the speed dial.
  const speedRatio = +(1 - (logVal - minLog) / (maxLog - minLog)).toFixed(3);
  const motion: MotionHint =
    safe <= 1 / 500 ? "freeze" : safe <= 1 / 30 ? "handheld" : "long";
  const label = safe >= 0.4 ? `${+safe.toFixed(1)}s` : `1/${Math.max(1, Math.round(1 / safe))}s`;
  return { seconds: safe, label, speedRatio, motion };
}

export type FocalCategory = "ultrawide" | "wide" | "standard" | "portrait" | "telephoto";

export interface FocalVisual {
  focalMm: number;
  eq35Mm: number;
  has35Eq: boolean;
  /** Full-frame diagonal field of view in degrees (`~114°` at 14mm, `~47°` at 50mm, `~12°` at 200mm). */
  fovDeg: number;
  /** Normalized zoom bar position `[0, 1]` from 12mm to 400mm. */
  zoomRatio: number;
  category: FocalCategory;
}

export function computeFocalVisual(focalMm: number, focal35Mm?: number | null): FocalVisual {
  const has35Eq = typeof focal35Mm === "number" && Number.isFinite(focal35Mm) && focal35Mm > 0;
  const eq35Mm = has35Eq ? focal35Mm! : focalMm;
  // 35mm full-frame sensor diagonal = sqrt(36^2 + 24^2) = 43.2666 mm.
  const fovRad = 2 * Math.atan(43.2666 / (2 * Math.max(4, eq35Mm)));
  const fovDeg = clamp(Math.round((fovRad * 180) / Math.PI), 3, 150);
  const zoomRatio = +clamp(
    Math.log2(clamp(eq35Mm, 12, 400) / 12) / Math.log2(400 / 12),
    0,
    1,
  ).toFixed(3);
  const category: FocalCategory =
    eq35Mm < 20
      ? "ultrawide"
      : eq35Mm < 33
        ? "wide"
        : eq35Mm <= 62
          ? "standard"
          : eq35Mm <= 125
            ? "portrait"
            : "telephoto";
  return {
    focalMm,
    eq35Mm,
    has35Eq,
    fovDeg,
    zoomRatio,
    category,
  };
}

export type IsoTier = "base" | "moderate" | "high" | "extreme";

export interface IsoVisual {
  iso: number;
  /** `[0, 1]` logarithmic position from ISO 50 to ISO 25600. */
  gainRatio: number;
  tier: IsoTier;
}

export function computeIsoVisual(iso: number): IsoVisual {
  const safe = Math.max(1, Math.round(iso));
  const gainRatio = +clamp(
    Math.log2(clamp(safe, 50, 25600) / 50) / Math.log2(25600 / 50),
    0,
    1,
  ).toFixed(3);
  const tier: IsoTier =
    safe <= 250 ? "base" : safe <= 1600 ? "moderate" : safe <= 6400 ? "high" : "extreme";
  return { iso: safe, gainRatio, tier };
}

export type LightTier = "night" | "indoor" | "overcast" | "daylight" | "bright";

export interface EvVisual {
  bias: number | null;
  /** Viewfinder scale position `[0, 1]` across `[-3 EV, +3 EV]`, `0.5` = `0 EV`. */
  biasPos: number;
  biasOverflow: -1 | 0 | 1;
  lightValue: number | null;
  /** Scene brightness bar `[0, 1]` across `[-2 EV100, +16 EV100]`. */
  lightRatio: number;
  lightTier: LightTier | null;
}

export function computeEvVisual(
  bias?: number | null,
  lightValue?: number | null,
): EvVisual {
  const hasBias = typeof bias === "number" && Number.isFinite(bias);
  const b = hasBias ? bias! : 0;
  const biasPos = +clamp((b + 3) / 6, 0, 1).toFixed(3);
  const biasOverflow: -1 | 0 | 1 = !hasBias ? 0 : b < -3 ? -1 : b > 3 ? 1 : 0;

  const hasLv = typeof lightValue === "number" && Number.isFinite(lightValue);
  const lv = hasLv ? lightValue! : 0;
  const lightRatio = hasLv ? +clamp((lv + 2) / 18, 0, 1).toFixed(3) : 0;
  const lightTier: LightTier | null = !hasLv
    ? null
    : lv < 2
      ? "night"
      : lv < 7
        ? "indoor"
        : lv < 11
          ? "overcast"
          : lv < 14
            ? "daylight"
            : "bright";

  return {
    bias: hasBias ? b : null,
    biasPos,
    biasOverflow,
    lightValue: hasLv ? lv : null,
    lightRatio,
    lightTier,
  };
}

import type { PhotoWeather } from "./api";
import { parseColorPalette } from "./colors.ts";
import { computeEvVisual, type LightTier } from "./exposureVisual.ts";

export type WeatherSceneKind =
  | "clear-day"
  | "clear-night"
  | "partly-cloudy-day"
  | "partly-cloudy-night"
  | "cloudy"
  | "fog"
  | "drizzle"
  | "rain"
  | "sleet"
  | "snow"
  | "thunder"
  | "wind";

export type PhotoToneProfile =
  | "golden"
  | "warm"
  | "neutral"
  | "cool"
  | "neon_night"
  | "monochrome";

export interface PhotoToneInput {
  colorPalette?: string | null;
  /** Scene brightness EV100 from EXIF (matches `PhotoExposureVisual`'s Scene EV100 meter). */
  lightValue?: number | null;
  /** Exposure compensation in EV (`-3 .. +3`, matches `PhotoExposureVisual`'s EV bias ruler). */
  exposureBias?: number | null;
  /** EXIF LightSource tag (3 = tungsten, 10 = cloudy, 11 = shade, etc.). */
  lightSource?: number | null;
  /** EXIF WhiteBalance tag. */
  whiteBalance?: number | null;
}

export interface PhotoAtmosphere {
  profile: PhotoToneProfile;
  /** Perceived warmth: -1 (icy cool) .. 0 (neutral) .. +1 (deep warm). */
  warmth: number;
  /** Estimated correlated color temperature in Kelvin (2800..9000). */
  kelvin: number;
  /** Perceived scene brightness: 0 (dark low-key) .. 1 (bright high-key). */
  luminance: number;
  /** Weighted chroma / saturation: 0 (monochrome) .. 1 (vivid). */
  saturation: number;
  /** Dominant harmonizing accent color `[r, g, b]` extracted from the photo. */
  accentRgb: [number, number, number];
  /** Scene EV100 classification from `computeEvVisual` when EXIF light value is present. */
  lightTier: LightTier | null;
  lightValue: number | null;
  /** Camera exposure compensation (`-3..+3 EV`) when present. */
  exposureBias: number | null;
  /** True when a daytime photo metered indoor/dim EV (`EV 2..7`), softening outdoor effects. */
  isIndoorSoftened: boolean;
  /** True when high-EV sunlight (`EV >= 13`) coincides with rain/drizzle (sunshower). */
  isSunshower: boolean;
}

export interface WeatherPalette {
  rainRgb: [number, number, number];
  rainAccentRgb: [number, number, number];
  rainAlphaScale: number;
  snowRgb: [number, number, number];
  snowHaloRgb: [number, number, number];
  cloudRgb: [number, number, number];
  fogRgb: [number, number, number];
  sunRgb: [number, number, number];
  flareRgb: [number, number, number];
  moteRgb: [number, number, number];
  starTints: string[];
  lightningRgb: [number, number, number];
  windRgb: [number, number, number];
  /** Scales ambient radial glow so bright high-key photos never clip highlights. */
  glowScale: number;
  /** Scales sunbeam strength cleanly across EV100 tiers and exposure bias. */
  sunStrength: number;
  /** Scales center attenuation (stronger softening for indoor shots so subjects stay untouched). */
  centerClearance: number;
}

export interface WeatherScene {
  kind: WeatherSceneKind;
  isNight: boolean;
  /** 0.2..1.0 visual intensity derived from real precipitation / cloud / wind + EV100 telemetry. */
  intensity: number;
  /** Horizontal drift multiplier driven by wind speed (0..1.5). */
  windFactor: number;
  /** Cloud opacity / density multiplier (0..1). */
  cloudFactor: number;
  rainCount: number;
  snowCount: number;
  cloudCount: number;
  starCount: number;
  moteCount: number;
  windStreakCount: number;
  fogBandCount: number;
  hasSunbeams: boolean;
  hasLightning: boolean;
  hasShootingStars: boolean;
  /** Subtle radial/edge atmospheric gradient CSS color stops. */
  topGlow: string;
  bottomGlow: string;
  atmosphere: PhotoAtmosphere;
  palette: WeatherPalette;
}

type Rgb = [number, number, number];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function hexToRgb(hex: string): Rgb | null {
  const clean = hex.trim().replace(/^#/, "");
  if (!/^[0-9a-fA-F]{6}$/.test(clean)) return null;
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function mixRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = clamp(t, 0, 1);
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

export function rgba(rgb: Rgb, alpha: number): string {
  return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

function parseHour(hhmm: string | null | undefined): number | null {
  if (!hhmm) return null;
  const m = hhmm.match(/^(\d{1,2}):(\d{2})/);
  if (!m) return null;
  return Number(m[1]) + Number(m[2]) / 60;
}

function isGoldenWindow(weather: PhotoWeather): boolean {
  const sr = parseHour(weather.sunrise);
  const ss = parseHour(weather.sunset);
  const h = weather.hour + 0.5;
  if (sr !== null && Math.abs(h - sr) <= 1.25) return true;
  if (ss !== null && Math.abs(h - ss) <= 1.25) return true;
  return false;
}

export function normalizeSceneKind(weather: PhotoWeather): WeatherSceneKind {
  switch (weather.icon) {
    case "clear-day":
    case "clear-night":
    case "partly-cloudy-day":
    case "partly-cloudy-night":
    case "cloudy":
    case "fog":
    case "drizzle":
    case "rain":
    case "sleet":
    case "snow":
    case "thunder":
    case "wind":
      return weather.icon;
    default:
      return "cloudy";
  }
}

/**
 * Derive perceived color temperature, scene EV100 light tier, exposure-bias mood,
 * luminance, saturation, and harmonizing accent color from the photo's palette + EXIF.
 */
export function analyzePhotoAtmosphere(
  weather: PhotoWeather,
  tone?: PhotoToneInput | null,
): PhotoAtmosphere {
  const kind = normalizeSceneKind(weather);
  const ev = computeEvVisual(tone?.exposureBias, tone?.lightValue);
  const hexes = parseColorPalette(tone?.colorPalette);
  const swatches = hexes.map(hexToRgb).filter((c): c is Rgb => c !== null);

  let warmth = 0;
  let luminance = 0.48;
  let saturation = 0.25;
  let accentRgb: Rgb = [180, 210, 240];

  if (swatches.length > 0) {
    const weights = [1.0, 0.78, 0.58, 0.42, 0.3];
    let wSum = 0;
    let warmAcc = 0;
    let lumaAcc = 0;
    let satAcc = 0;
    let bestAccentScore = -1;

    swatches.forEach((rgb, idx) => {
      const w = weights[idx] ?? 0.25;
      const r = rgb[0] / 255;
      const g = rgb[1] / 255;
      const b = rgb[2] / 255;
      const max = Math.max(r, g, b);
      const min = Math.min(r, g, b);
      const delta = max - min;
      const sat = max > 0.001 ? delta / max : 0;
      const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;

      const swWarmth = clamp((r - b) * 1.35 + (g - b) * 0.28 - (b - r) * 0.15, -1, 1);

      wSum += w;
      warmAcc += swWarmth * w;
      lumaAcc += luma * w;
      satAcc += sat * w;

      const accentScore = sat * (0.45 + Math.sin(luma * Math.PI) * 0.55) * w;
      if (accentScore > bestAccentScore) {
        bestAccentScore = accentScore;
        accentRgb = rgb;
      }
    });

    warmth = clamp(warmAcc / wSum, -1, 1);
    luminance = clamp(lumaAcc / wSum, 0, 1);
    saturation = clamp(satAcc / wSum, 0, 1);
  }

  // Refine warmth with EXIF light source (tag 37384).
  switch (tone?.lightSource) {
    case 3: // Tungsten / incandescent
    case 12: // Daylight fluorescent warm
    case 15: // Warm white fluorescent
      warmth = clamp(warmth + 0.18, -1, 1);
      break;
    case 10: // Cloudy
    case 11: // Shade
      warmth = clamp(warmth - 0.12, -1, 1);
      break;
    default:
      break;
  }

  // Blend EXIF Scene EV100 (`lightValue`) and Exposure Compensation (`exposureBias`) into scene brightness & warmth.
  if (ev.lightValue !== null) {
    const lvNorm = clamp((ev.lightValue - 1) / 14, 0, 1);
    luminance = swatches.length > 0 ? clamp(luminance * 0.68 + lvNorm * 0.32, 0, 1) : lvNorm;
    if (ev.lightTier === "bright" && saturation >= 0.14 && warmth >= -0.04) {
      warmth = clamp(warmth + 0.12, -1, 1);
    } else if (ev.lightTier === "daylight" && saturation >= 0.14 && warmth >= 0.0) {
      warmth = clamp(warmth + 0.07, -1, 1);
    } else if (ev.lightTier === "overcast" && warmth <= 0.15) {
      warmth = clamp(warmth - 0.08, -1, 1);
    } else if (ev.lightTier === "night" && warmth <= 0.1) {
      warmth = clamp(warmth - 0.1, -1, 1);
    }
  }

  // Positive exposure compensation lifts airy brightness; negative compensation deepens moody contrast.
  if (ev.bias !== null) {
    luminance = clamp(luminance + clamp(ev.bias, -3, 3) * 0.045, 0, 1);
  }

  const goldenTime = isGoldenWindow(weather);
  if (goldenTime && saturation >= 0.14 && warmth > -0.05) {
    warmth = clamp(warmth + 0.12, -1, 1);
  }

  const kelvin = Math.round(
    warmth >= 0 ? 5500 - warmth * 2650 : 5500 + Math.abs(warmth) * 3400,
  );

  const isClockNight =
    kind === "clear-night" ||
    kind === "partly-cloudy-night" ||
    weather.hour < 6 ||
    weather.hour >= 19;
  const effectiveNight = ev.lightTier === "night" || isClockNight;

  // Daytime capture that metered low indoor EV100 (2..7) -> soften outdoor weather intrusion.
  const isIndoorSoftened =
    !isClockNight &&
    ev.lightTier === "indoor" &&
    (kind === "rain" ||
      kind === "drizzle" ||
      kind === "thunder" ||
      kind === "snow" ||
      kind === "sleet" ||
      kind === "clear-day");

  // Bright daylight EV100 (>= 13) during rain/drizzle -> magical backlit sunshower!
  const isSunshower =
    !effectiveNight &&
    (kind === "rain" || kind === "drizzle") &&
    ev.lightValue !== null &&
    ev.lightValue >= 13;

  let profile: PhotoToneProfile = "neutral";
  if (swatches.length > 0 && saturation < 0.115) {
    profile = "monochrome";
  } else if (effectiveNight && luminance < 0.36 && saturation >= 0.28) {
    profile = "neon_night";
  } else if (warmth >= 0.24 || (goldenTime && warmth >= 0.14) || isSunshower) {
    profile = "golden";
  } else if (warmth >= 0.1 || (ev.lightTier === "bright" && warmth >= 0.06)) {
    profile = "warm";
  } else if (warmth <= -0.1 || (ev.lightTier === "night" && warmth <= 0.02)) {
    profile = "cool";
  }

  return {
    profile,
    warmth,
    kelvin,
    luminance,
    saturation,
    accentRgb,
    lightTier: ev.lightTier,
    lightValue: ev.lightValue,
    exposureBias: ev.bias,
    isIndoorSoftened,
    isSunshower,
  };
}

function buildPalette(
  kind: WeatherSceneKind,
  isNight: boolean,
  atmo: PhotoAtmosphere,
): { palette: WeatherPalette; topGlow: string; bottomGlow: string } {
  // Modulate optical response using Scene EV100 + Exposure Compensation + Luminance.
  const bias = atmo.exposureBias ?? 0;
  // Negative EV bias (-0.3 .. -2.5) = intentional dramatic/moody shot -> crisper highlights & richer rays.
  const moodyBoost = bias < -0.15 ? clamp(1 + Math.abs(bias) * 0.14, 1, 1.32) : 1;
  // Positive EV bias (+0.3 .. +2.5) = airy high-key shot -> gentler glow & lighter veil so highlights don't clip.
  const airyDamp = bias > 0.15 ? clamp(1 - bias * 0.12, 0.7, 1) : 1;

  const highKeyDamp = atmo.luminance > 0.65 ? clamp(1 - (atmo.luminance - 0.65) * 1.15, 0.56, 1) : 1;
  const lowKeyLift = atmo.luminance < 0.32 ? 1.14 : 1;

  const evSunMod =
    atmo.lightTier === "bright"
      ? 1.28
      : atmo.lightTier === "daylight"
        ? 1.12
        : atmo.lightTier === "overcast"
          ? 0.58
          : atmo.lightTier === "indoor"
            ? 0.48
            : atmo.lightTier === "night"
              ? 0.0
              : 1.0;

  const indoorDamp = atmo.isIndoorSoftened ? 0.66 : 1.0;
  const rainAlphaScale = clamp(lowKeyLift * moodyBoost * airyDamp * indoorDamp, 0.55, 1.3);
  const glowScale = clamp(highKeyDamp * airyDamp * (atmo.luminance < 0.28 ? 0.92 : 1) * (atmo.isIndoorSoftened ? 0.75 : 1), 0.48, 1.15);
  const baseSun = kind === "clear-day" ? 1 : kind === "partly-cloudy-day" ? 0.72 : atmo.isSunshower ? 0.78 : 0.52;
  const sunStrength = clamp(baseSun * evSunMod * highKeyDamp * moodyBoost * airyDamp, 0, 1.28);
  const centerClearance = atmo.isIndoorSoftened ? 0.46 : 0.68;

  const liftedAccent = mixRgb(atmo.accentRgb, [240, 244, 255], 0.38);

  switch (atmo.profile) {
    case "monochrome":
      return {
        palette: {
          rainRgb: [232, 234, 238],
          rainAccentRgb: [248, 248, 250],
          rainAlphaScale,
          snowRgb: [252, 252, 252],
          snowHaloRgb: [216, 218, 224],
          cloudRgb: [218, 220, 224],
          fogRgb: [214, 216, 220],
          sunRgb: [242, 242, 238],
          flareRgb: [228, 228, 228],
          moteRgb: [236, 236, 236],
          starTints: ["#ffffff", "#e5e7eb", "#d1d5db"],
          lightningRgb: [240, 240, 244],
          windRgb: [228, 230, 234],
          glowScale: glowScale * 0.85,
          sunStrength: sunStrength * 0.85,
          centerClearance,
        },
        topGlow: rgba([220, 222, 226], 0.11 * glowScale),
        bottomGlow: rgba([130, 134, 140], 0.08 * glowScale),
      };

    case "golden":
      return {
        palette: {
          rainRgb: [255, 222, 178],
          rainAccentRgb: [255, 194, 126],
          rainAlphaScale,
          snowRgb: [255, 248, 236],
          snowHaloRgb: [255, 218, 178],
          cloudRgb: [252, 224, 192],
          fogRgb: [248, 222, 194],
          sunRgb: [255, 188, 102],
          flareRgb: [255, 158, 92],
          moteRgb: [255, 220, 146],
          starTints: ["#fffbeb", "#fde68a", "#fed7aa", "#ffffff"],
          lightningRgb: [255, 224, 192],
          windRgb: [255, 228, 188],
          glowScale,
          sunStrength: clamp(sunStrength * 1.12, 0, 1.3),
          centerClearance,
        },
        topGlow: rgba([255, 186, 102], (kind === "clear-day" ? 0.19 : 0.15) * glowScale),
        bottomGlow: rgba([232, 146, 86], 0.09 * glowScale),
      };

    case "warm":
      return {
        palette: {
          rainRgb: [244, 226, 200],
          rainAccentRgb: [255, 210, 160],
          rainAlphaScale,
          snowRgb: [255, 250, 244],
          snowHaloRgb: [244, 228, 206],
          cloudRgb: [242, 232, 218],
          fogRgb: [238, 228, 214],
          sunRgb: [255, 218, 146],
          flareRgb: [255, 198, 134],
          moteRgb: [255, 232, 176],
          starTints: ["#ffffff", "#fef3c7", "#fde68a", "#e5e7eb"],
          lightningRgb: [244, 232, 214],
          windRgb: [245, 234, 214],
          glowScale,
          sunStrength,
          centerClearance,
        },
        topGlow: rgba([255, 212, 148], 0.14 * glowScale),
        bottomGlow: rgba([212, 168, 118], 0.07 * glowScale),
      };

    case "neon_night":
      return {
        palette: {
          rainRgb: mixRgb([198, 230, 255], liftedAccent, 0.44),
          rainAccentRgb: mixRgb([255, 255, 255], atmo.accentRgb, 0.58),
          rainAlphaScale: clamp(rainAlphaScale * 1.08, 0.65, 1.32),
          snowRgb: mixRgb([246, 250, 255], liftedAccent, 0.25),
          snowHaloRgb: mixRgb([180, 212, 255], atmo.accentRgb, 0.45),
          cloudRgb: mixRgb([138, 162, 212], atmo.accentRgb, 0.3),
          fogRgb: mixRgb([148, 168, 212], atmo.accentRgb, 0.34),
          sunRgb: liftedAccent,
          flareRgb: atmo.accentRgb,
          moteRgb: liftedAccent,
          starTints: ["#ffffff", "#dbeafe", "#e0e7ff", "#f5d0fe"],
          lightningRgb: mixRgb([214, 224, 255], liftedAccent, 0.35),
          windRgb: mixRgb([192, 222, 255], liftedAccent, 0.4),
          glowScale,
          sunStrength: sunStrength * 0.85,
          centerClearance,
        },
        topGlow: rgba(mixRgb([88, 112, 214], atmo.accentRgb, 0.42), 0.17 * glowScale),
        bottomGlow: rgba(mixRgb([42, 56, 112], atmo.accentRgb, 0.48), 0.14 * glowScale),
      };

    case "cool":
      return {
        palette: {
          rainRgb: [182, 220, 255],
          rainAccentRgb: [152, 208, 255],
          rainAlphaScale,
          snowRgb: [244, 251, 255],
          snowHaloRgb: [184, 222, 255],
          cloudRgb: isNight ? [144, 174, 220] : [204, 222, 244],
          fogRgb: [198, 218, 240],
          sunRgb: [216, 238, 255],
          flareRgb: [176, 216, 255],
          moteRgb: [212, 236, 255],
          starTints: ["#ffffff", "#bfdbfe", "#bae6fd", "#e0e7ff"],
          lightningRgb: [204, 224, 255],
          windRgb: [192, 228, 252],
          glowScale,
          sunStrength: sunStrength * 0.9,
          centerClearance,
        },
        topGlow: rgba([116, 168, 236], (isNight ? 0.16 : 0.14) * glowScale),
        bottomGlow: rgba([72, 118, 184], 0.1 * glowScale),
      };

    case "neutral":
    default: {
      const warmTint: Rgb = atmo.warmth >= 0 ? [255, 224, 172] : [186, 220, 255];
      const nudge = Math.abs(atmo.warmth) * 0.6;
      const baseTop: Rgb =
        kind === "clear-day"
          ? [255, 218, 146]
          : isNight
            ? [102, 130, 218]
            : kind === "snow" || kind === "sleet"
              ? [190, 224, 248]
              : kind === "thunder"
                ? [114, 118, 198]
                : kind === "rain" || kind === "drizzle"
                  ? [104, 148, 204]
                  : [188, 204, 224];
      const baseBottom: Rgb =
        kind === "clear-day"
          ? [255, 196, 118]
          : kind === "fog"
            ? [186, 200, 216]
            : [72, 98, 138];

      return {
        palette: {
          rainRgb: mixRgb([210, 232, 255], warmTint, nudge),
          rainAccentRgb: mixRgb([232, 244, 255], warmTint, nudge),
          rainAlphaScale,
          snowRgb: [252, 254, 255],
          snowHaloRgb: mixRgb([216, 236, 255], warmTint, nudge * 0.5),
          cloudRgb: isNight ? [156, 178, 218] : mixRgb([232, 240, 250], warmTint, nudge * 0.5),
          fogRgb: mixRgb([220, 232, 244], warmTint, nudge * 0.5),
          sunRgb: mixRgb([255, 230, 172], warmTint, nudge * 0.5),
          flareRgb: mixRgb([255, 210, 148], warmTint, nudge * 0.5),
          moteRgb:
            kind === "clear-day" || kind === "partly-cloudy-day"
              ? [255, 236, 186]
              : [220, 234, 248],
          starTints: ["#ffffff", "#dbeafe", "#fef3c7", "#e0e7ff"],
          lightningRgb: [222, 232, 255],
          windRgb: mixRgb([220, 238, 250], warmTint, nudge * 0.5),
          glowScale,
          sunStrength,
          centerClearance,
        },
        topGlow: rgba(mixRgb(baseTop, warmTint, nudge * 0.5), 0.15 * glowScale),
        bottomGlow: rgba(
          mixRgb(baseBottom, warmTint, nudge * 0.4),
          (kind === "fog" ? 0.16 : 0.09) * glowScale,
        ),
      };
    }
  }
}

/**
 * Translate real historical weather telemetry fused with the photo's Scene EV100,
 * Exposure Compensation, and color temperature into calibrated 60fps canvas parameters.
 */
export function buildWeatherScene(
  weather: PhotoWeather,
  tone?: PhotoToneInput | null,
): WeatherScene {
  const kind = normalizeSceneKind(weather);
  const atmosphere = analyzePhotoAtmosphere(weather, tone);
  const isNight =
    atmosphere.lightTier === "night" ||
    kind === "clear-night" ||
    kind === "partly-cloudy-night" ||
    weather.hour < 6 ||
    weather.hour >= 19;

  const { palette, topGlow, bottomGlow } = buildPalette(kind, isNight, atmosphere);

  const windKmh =
    typeof weather.wind_kmh === "number" && Number.isFinite(weather.wind_kmh)
      ? Math.max(0, weather.wind_kmh)
      : 10;
  const precipMm =
    typeof weather.precip_mm === "number" && Number.isFinite(weather.precip_mm)
      ? Math.max(0, weather.precip_mm)
      : 0;
  const cloudPct =
    typeof weather.cloud_cover_pct === "number" && Number.isFinite(weather.cloud_cover_pct)
      ? clamp(weather.cloud_cover_pct, 0, 100)
      : kind === "cloudy"
        ? 85
        : kind.startsWith("partly-cloudy")
          ? 50
          : kind === "clear-day" || kind === "clear-night"
            ? 8
            : 70;

  const windFactor = clamp(windKmh / 28, 0.12, 1.45);
  const evCloudBoost = atmosphere.lightTier === "overcast" ? 1.15 : 1.0;
  const cloudFactor = clamp((cloudPct / 100) * evCloudBoost, 0.15, 1.0);
  const indoorScale = atmosphere.isIndoorSoftened ? 0.58 : 1.0;

  const precipSeverity = (() => {
    if (precipMm > 0) return clamp(0.32 + Math.log1p(precipMm) * 0.34, 0.32, 1.0);
    if (
      weather.wmo_code === 65 ||
      weather.wmo_code === 82 ||
      weather.wmo_code === 75 ||
      weather.wmo_code === 99
    ) {
      return 0.95;
    }
    if (
      weather.wmo_code === 63 ||
      weather.wmo_code === 81 ||
      weather.wmo_code === 73 ||
      weather.wmo_code === 95
    ) {
      return 0.72;
    }
    if (kind === "drizzle") return 0.36;
    if (kind === "thunder") return 0.85;
    return 0.58;
  })();

  // Strong daylight EV100 (>= 11) can bring sunbeams breaking through partly-cloudy/cloudy skies or sunshowers.
  const sunlitBreak =
    !isNight &&
    (atmosphere.lightTier === "bright" || atmosphere.lightTier === "daylight");

  const base = {
    kind,
    isNight,
    windFactor,
    cloudFactor,
    topGlow,
    bottomGlow,
    atmosphere,
    palette,
  };

  switch (kind) {
    case "clear-day":
      if (isNight) {
        return {
          ...base,
          intensity: 0.72,
          cloudFactor: 0,
          rainCount: 0,
          snowCount: 0,
          cloudCount: 0,
          starCount: atmosphere.profile === "neon_night" ? 28 : 64,
          moteCount: atmosphere.profile === "neon_night" ? 16 : 0,
          windStreakCount: 0,
          fogBandCount: 0,
          hasSunbeams: false,
          hasLightning: false,
          hasShootingStars: atmosphere.profile !== "neon_night",
        };
      }
      return {
        ...base,
        intensity: 0.72,
        cloudFactor: 0,
        rainCount: 0,
        snowCount: 0,
        cloudCount: 0,
        starCount: 0,
        moteCount: Math.round((atmosphere.profile === "golden" || atmosphere.lightTier === "bright" ? 44 : 34) * indoorScale),
        windStreakCount: windKmh >= 24 ? 6 : 0,
        fogBandCount: 0,
        hasSunbeams: palette.sunStrength > 0.12,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "clear-night":
      return {
        ...base,
        intensity: 0.78,
        cloudFactor: 0,
        rainCount: 0,
        snowCount: 0,
        cloudCount: 0,
        starCount: atmosphere.profile === "neon_night" ? 28 : 72,
        moteCount: atmosphere.profile === "neon_night" ? 18 : 0,
        windStreakCount: 0,
        fogBandCount: 0,
        hasSunbeams: false,
        hasLightning: false,
        hasShootingStars: atmosphere.profile !== "neon_night",
      };

    case "partly-cloudy-day":
      return {
        ...base,
        intensity: 0.62,
        rainCount: 0,
        snowCount: 0,
        cloudCount: 5,
        starCount: isNight ? 32 : 0,
        moteCount: isNight ? 0 : Math.round((atmosphere.profile === "golden" || sunlitBreak ? 28 : 20) * indoorScale),
        windStreakCount: windKmh >= 26 ? 6 : 0,
        fogBandCount: 0,
        hasSunbeams: !isNight && palette.sunStrength > 0.12,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "partly-cloudy-night":
      return {
        ...base,
        intensity: 0.66,
        rainCount: 0,
        snowCount: 0,
        cloudCount: 5,
        starCount: atmosphere.profile === "neon_night" ? 18 : 42,
        moteCount: atmosphere.profile === "neon_night" ? 14 : 0,
        windStreakCount: 0,
        fogBandCount: 0,
        hasSunbeams: false,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "cloudy":
      return {
        ...base,
        intensity: clamp(0.45 + cloudFactor * 0.45, 0.45, 0.9),
        rainCount: 0,
        snowCount: 0,
        cloudCount: 8,
        starCount: 0,
        moteCount: sunlitBreak ? 16 : 0,
        windStreakCount: windKmh >= 24 ? 8 : 0,
        fogBandCount: atmosphere.lightTier === "overcast" ? 3 : 2,
        // If Scene EV100 shows bright sunlight breaking through clouds, render gentle sunlit shafts!
        hasSunbeams: sunlitBreak && palette.sunStrength > 0.15,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "fog":
      return {
        ...base,
        intensity: 0.78,
        windFactor: Math.min(windFactor, 0.55),
        cloudFactor: 0.85,
        rainCount: 0,
        snowCount: 0,
        cloudCount: 4,
        starCount: 0,
        moteCount: 18,
        windStreakCount: 0,
        fogBandCount: 7,
        hasSunbeams: sunlitBreak && palette.sunStrength > 0.2,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "drizzle":
      return {
        ...base,
        intensity: precipSeverity * indoorScale,
        cloudFactor: Math.max(cloudFactor, 0.65),
        rainCount: Math.round((52 + precipSeverity * 42) * indoorScale),
        snowCount: 0,
        cloudCount: 4,
        starCount: 0,
        moteCount: atmosphere.isSunshower ? 20 : 0,
        windStreakCount: 0,
        fogBandCount: 2,
        hasSunbeams: atmosphere.isSunshower,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "rain":
      return {
        ...base,
        intensity: precipSeverity * indoorScale,
        cloudFactor: Math.max(cloudFactor, 0.75),
        rainCount: Math.round((85 + precipSeverity * 95) * indoorScale),
        snowCount: 0,
        cloudCount: 5,
        starCount: 0,
        moteCount: atmosphere.isSunshower ? 22 : 0,
        windStreakCount: 0,
        fogBandCount: 1,
        hasSunbeams: atmosphere.isSunshower,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "thunder":
      return {
        ...base,
        intensity: Math.max(precipSeverity, 0.75) * indoorScale,
        windFactor: Math.max(windFactor, 0.65),
        cloudFactor: 0.95,
        rainCount: Math.round((115 + precipSeverity * 85) * indoorScale),
        snowCount: 0,
        cloudCount: 6,
        starCount: 0,
        moteCount: 0,
        windStreakCount: 0,
        fogBandCount: 1,
        hasSunbeams: false,
        hasLightning: !atmosphere.isIndoorSoftened,
        hasShootingStars: false,
      };

    case "sleet":
      return {
        ...base,
        intensity: precipSeverity * indoorScale,
        cloudFactor: Math.max(cloudFactor, 0.75),
        rainCount: Math.round((55 + precipSeverity * 45) * indoorScale),
        snowCount: Math.round((45 + precipSeverity * 45) * indoorScale),
        cloudCount: 4,
        starCount: 0,
        moteCount: 0,
        windStreakCount: 0,
        fogBandCount: 1,
        hasSunbeams: false,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "snow":
      return {
        ...base,
        intensity: precipSeverity * indoorScale,
        cloudFactor: Math.max(cloudFactor, 0.6),
        rainCount: 0,
        snowCount: Math.round((70 + precipSeverity * 85) * indoorScale),
        cloudCount: 3,
        starCount: 0,
        moteCount: 0,
        windStreakCount: 0,
        fogBandCount: 1,
        hasSunbeams: sunlitBreak && palette.sunStrength > 0.2,
        hasLightning: false,
        hasShootingStars: false,
      };

    case "wind":
      return {
        ...base,
        intensity: clamp(0.45 + windFactor * 0.4, 0.45, 0.95),
        windFactor: Math.max(windFactor, 0.85),
        rainCount: 0,
        snowCount: 0,
        cloudCount: 4,
        starCount: 0,
        moteCount: 28,
        windStreakCount: 16,
        fogBandCount: 0,
        hasSunbeams: sunlitBreak && palette.sunStrength > 0.25,
        hasLightning: false,
        hasShootingStars: false,
      };
  }
}

import type { PhotoWeather, WeatherUnit } from "./api";

export const WEATHER_PLACEHOLDERS = [
  "{lat}",
  "{lon}",
  "{date}",
  "{hour}",
  "{timestamp}",
  "{lang}",
  "{key}",
] as const;

export const CUSTOM_WEATHER_PRESETS = {
  openMeteo:
    "https://archive-api.open-meteo.com/v1/archive?latitude={lat}&longitude={lon}&start_date={date}&end_date={date}&hourly=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,cloud_cover,surface_pressure&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,sunrise,sunset&timezone=auto",
  visualCrossing:
    "https://weather.visualcrossing.com/VisualCrossingWebServices/rest/services/timeline/{lat},{lon}/{date}?unitGroup=metric&include=days,hours&lang={lang}&key={key}",
  simpleProxy:
    "https://your-weather-api.example.com/weather?lat={lat}&lon={lon}&date={date}&hour={hour}&lang={lang}&key={key}",
} as const;

export const SIMPLE_JSON_EXAMPLE = `{
  "temp": 22.5,
  "feels_like": 23.0,
  "temp_min": 18.0,
  "temp_max": 26.0,
  "humidity": 65,
  "wind_kmh": 12.4,
  "precip_mm": 0.0,
  "condition": "晴朗",
  "icon": "clear-day"
}`;

export function toDisplayTemp(tempC: number, unit: WeatherUnit): number {
  return unit === "f" ? (tempC * 9) / 5 + 32 : tempC;
}

export function formatTemp(tempC: number, unit: WeatherUnit): string {
  const raw = toDisplayTemp(tempC, unit);
  const rounded = Math.round(raw * 10) / 10;
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return `${clean.toFixed(1)}°${unit === "f" ? "F" : "C"}`;
}

export function formatTempCompact(tempC: number, unit: WeatherUnit): string {
  const raw = toDisplayTemp(tempC, unit);
  const rounded = Math.round(raw);
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  return `${clean}°`;
}

export function formatTempRange(
  minC: number | null | undefined,
  maxC: number | null | undefined,
  unit: WeatherUnit,
): string | null {
  if (typeof minC !== "number" || typeof maxC !== "number") return null;
  return `${formatTempCompact(minC, unit)} ~ ${formatTempCompact(maxC, unit)}`;
}

const WMO_ZH: Record<number, string> = {
  0: "晴朗",
  1: "大部晴朗",
  2: "多云",
  3: "阴天",
  45: "有雾",
  48: "冻雾",
  51: "毛毛雨",
  53: "中毛毛雨",
  55: "浓毛毛雨",
  56: "轻冻毛毛雨",
  57: "冻毛毛雨",
  61: "小雨",
  63: "中雨",
  65: "大雨",
  66: "小冻雨",
  67: "大冻雨",
  71: "小雪",
  73: "中雪",
  75: "大雪",
  77: "米雪",
  80: "小阵雨",
  81: "中阵雨",
  82: "强阵雨",
  85: "小阵雪",
  86: "大阵雪",
  95: "雷阵雨",
  96: "雷阵雨伴冰雹",
  99: "强雷暴冰雹",
};

const WMO_EN: Record<number, string> = {
  0: "Clear sky",
  1: "Mainly clear",
  2: "Partly cloudy",
  3: "Overcast",
  45: "Fog",
  48: "Rime fog",
  51: "Light drizzle",
  53: "Drizzle",
  55: "Dense drizzle",
  56: "Light freezing drizzle",
  57: "Freezing drizzle",
  61: "Light rain",
  63: "Moderate rain",
  65: "Heavy rain",
  66: "Light freezing rain",
  67: "Heavy freezing rain",
  71: "Light snow",
  73: "Moderate snow",
  75: "Heavy snow",
  77: "Snow grains",
  80: "Light showers",
  81: "Rain showers",
  82: "Heavy showers",
  85: "Light snow showers",
  86: "Heavy snow showers",
  95: "Thunderstorm",
  96: "Thunderstorm & hail",
  99: "Heavy hailstorm",
};

const ICON_FALLBACK_ZH: Record<string, string> = {
  "clear-day": "晴朗",
  "clear-night": "晴夜",
  "partly-cloudy-day": "多云",
  "partly-cloudy-night": "多云",
  cloudy: "阴天",
  fog: "有雾",
  drizzle: "毛毛雨",
  rain: "降雨",
  sleet: "雨夹雪",
  snow: "降雪",
  thunder: "雷暴",
  wind: "大风",
};

const ICON_FALLBACK_EN: Record<string, string> = {
  "clear-day": "Clear",
  "clear-night": "Clear night",
  "partly-cloudy-day": "Partly cloudy",
  "partly-cloudy-night": "Partly cloudy",
  cloudy: "Cloudy",
  fog: "Fog",
  drizzle: "Drizzle",
  rain: "Rain",
  sleet: "Sleet",
  snow: "Snow",
  thunder: "Thunderstorm",
  wind: "Windy",
};

export function describeWmoCode(code: number, lang: "zh" | "en"): string | null {
  const table = lang === "zh" ? WMO_ZH : WMO_EN;
  return table[code] ?? null;
}

export function weatherConditionLabel(weather: PhotoWeather, lang: "zh" | "en"): string {
  const direct = weather.condition?.trim();
  if (direct) return direct;
  if (typeof weather.wmo_code === "number") {
    const wmo = describeWmoCode(weather.wmo_code, lang);
    if (wmo) return wmo;
  }
  const fallback = lang === "zh" ? ICON_FALLBACK_ZH : ICON_FALLBACK_EN;
  return fallback[weather.icon] ?? (lang === "zh" ? "天气" : "Weather");
}

export function isLocalCustomUrl(url: string): boolean {
  const m = url.trim().match(/^https?:\/\/(?:[^/@]+@)?(\[[^\]]+\]|[^/:?#]+)/i);
  if (!m) return false;
  const host = m[1]!.replace(/^\[|\]$/g, "").toLowerCase();
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    host.startsWith("192.168.") ||
    host.startsWith("10.") ||
    host.endsWith(".local")
  );
}

import { useEffect, useState } from "react";
import { api, type PhotoWeather, type WeatherConfig } from "./api";
import { useLang } from "./i18n";
import { useUi } from "./store";
import { isLocalCustomUrl } from "./weather";

/**
 * Small session cache so toggling Weather View or the right info panel (`I`) never fires
 * duplicate backend RPC calls for the same photo/config.
 */
const SESSION_WEATHER_CACHE = new Map<string, PhotoWeather | null>();
const INFLIGHT_WEATHER = new Map<string, Promise<PhotoWeather | null>>();
const SESSION_CACHE_MAX = 256;

function fetchPhotoWeatherDedup(
  cacheKey: string,
  mediaId: string,
  lang: string,
): Promise<PhotoWeather | null> {
  const existing = INFLIGHT_WEATHER.get(cacheKey);
  if (existing) return existing;
  const req = api
    .photoWeather(mediaId, lang)
    .then((res) => {
      const val = res ?? null;
      if (val) cacheSet(cacheKey, val);
      return val;
    })
    .catch(() => null)
    .finally(() => {
      INFLIGHT_WEATHER.delete(cacheKey);
    });
  INFLIGHT_WEATHER.set(cacheKey, req);
  return req;
}

function cacheSet(key: string, value: PhotoWeather | null): void {
  if (SESSION_WEATHER_CACHE.size >= SESSION_CACHE_MAX) {
    const oldest = SESSION_WEATHER_CACHE.keys().next().value;
    if (oldest !== undefined) SESSION_WEATHER_CACHE.delete(oldest);
  }
  SESSION_WEATHER_CACHE.set(key, value);
}

export function useOnlineState(): boolean {
  const [online, setOnline] = useState(() =>
    typeof navigator === "undefined" ? true : navigator.onLine !== false,
  );
  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);
  return online;
}

export function hasValidCoords(lat: number | null | undefined, lon: number | null | undefined): boolean {
  return (
    typeof lat === "number" &&
    typeof lon === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lon) &&
    !(Math.abs(lat) < 1e-4 && Math.abs(lon) < 1e-4)
  );
}

export interface UsePhotoWeatherOptions {
  mediaId: string | null;
  gpsLat: number | null | undefined;
  gpsLon: number | null | undefined;
  takenAt: number | null | undefined;
  /** Only fetches when `active` is true (e.g., info panel open OR weather view enabled). */
  active: boolean;
}

export interface UsePhotoWeatherResult {
  weather: PhotoWeather | null;
  config: WeatherConfig | null;
  online: boolean;
  canShowWeather: boolean;
}

export function usePhotoWeather({
  mediaId,
  gpsLat,
  gpsLon,
  takenAt,
  active,
}: UsePhotoWeatherOptions): UsePhotoWeatherResult {
  const lang = useLang();
  const online = useOnlineState();
  const weatherConfigVersion = useUi((s) => s.weatherConfigVersion);
  const setWeatherUnit = useUi((s) => s.setWeatherUnit);

  const [config, setConfig] = useState<WeatherConfig | null>(null);
  const [weather, setWeather] = useState<PhotoWeather | null>(null);

  useEffect(() => {
    SESSION_WEATHER_CACHE.clear();
    INFLIGHT_WEATHER.clear();
    let alive = true;
    void api
      .getWeatherConfig()
      .then((cfg) => {
        if (!alive) return;
        setConfig(cfg);
        setWeatherUnit(cfg.unit === "f" ? "f" : "c");
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [weatherConfigVersion, setWeatherUnit]);

  const hasGps = hasValidCoords(gpsLat, gpsLon);
  const allowOfflineLocal =
    config?.provider === "custom" && isLocalCustomUrl(config.custom_url);
  const networkAllowed = online || allowOfflineLocal;
  const canShowWeather = Boolean(mediaId && hasGps && config?.enabled && networkAllowed);

  const fetchConfigKey = config
    ? [
        config.enabled ? "1" : "0",
        config.provider,
        config.api_key,
        config.custom_url,
        config.custom_format,
        config.custom_header_name,
        config.custom_header_value,
      ].join("|")
    : "";

  useEffect(() => {
    if (!active || !canShowWeather || !mediaId) {
      setWeather(null);
      return;
    }

    const cacheKey = `${weatherConfigVersion}|${fetchConfigKey}|${lang}|${mediaId}|${gpsLat?.toFixed(4) ?? ""}|${gpsLon?.toFixed(4) ?? ""}|${takenAt ?? ""}`;
    if (SESSION_WEATHER_CACHE.has(cacheKey)) {
      setWeather(SESSION_WEATHER_CACHE.get(cacheKey) ?? null);
      return;
    }

    setWeather(null);
    let alive = true;
    const timer = setTimeout(() => {
      void fetchPhotoWeatherDedup(cacheKey, mediaId, lang).then((val) => {
        if (alive) setWeather(val);
      });
    }, 220);

    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [
    active,
    canShowWeather,
    mediaId,
    gpsLat,
    gpsLon,
    takenAt,
    lang,
    fetchConfigKey,
    weatherConfigVersion,
  ]);

  return {
    weather: networkAllowed ? weather : null,
    config,
    online,
    canShowWeather,
  };
}

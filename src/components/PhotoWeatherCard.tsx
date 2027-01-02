import {
  Cloud,
  CloudDrizzle,
  CloudFog,
  CloudLightning,
  CloudMoon,
  CloudRain,
  CloudSnow,
  CloudSun,
  Droplets,
  ExternalLink,
  Moon,
  Settings2,
  Sparkles,
  Sun,
  Sunrise,
  Thermometer,
  Umbrella,
  Wind,
} from "lucide-react";
import { useLang, useT } from "../lib/i18n";
import { openExternal } from "../lib/platform";
import { useUi } from "../lib/store";
import { usePhotoWeather } from "../lib/usePhotoWeather";
import { formatTemp, formatTempRange, weatherConditionLabel } from "../lib/weather";
import { cx } from "./ui";

export function WeatherIcon({
  icon,
  size = 18,
  className,
}: {
  icon: string;
  size?: number;
  className?: string;
}) {
  switch (icon) {
    case "clear-day":
      return <Sun size={size} className={cx("text-amber-300", className)} />;
    case "clear-night":
      return <Moon size={size} className={cx("text-indigo-300", className)} />;
    case "partly-cloudy-day":
      return <CloudSun size={size} className={cx("text-amber-200", className)} />;
    case "partly-cloudy-night":
      return <CloudMoon size={size} className={cx("text-indigo-200", className)} />;
    case "fog":
      return <CloudFog size={size} className={cx("text-slate-300", className)} />;
    case "drizzle":
      return <CloudDrizzle size={size} className={cx("text-sky-300", className)} />;
    case "rain":
      return <CloudRain size={size} className={cx("text-sky-400", className)} />;
    case "sleet":
    case "snow":
      return <CloudSnow size={size} className={cx("text-cyan-200", className)} />;
    case "thunder":
      return <CloudLightning size={size} className={cx("text-violet-300", className)} />;
    case "wind":
      return <Wind size={size} className={cx("text-teal-300", className)} />;
    default:
      return <Cloud size={size} className={cx("text-slate-300", className)} />;
  }
}

function weatherAccentBg(icon: string): string {
  switch (icon) {
    case "clear-day":
    case "partly-cloudy-day":
      return "bg-amber-400/12 border-amber-300/15";
    case "clear-night":
    case "partly-cloudy-night":
      return "bg-indigo-400/12 border-indigo-300/15";
    case "drizzle":
    case "rain":
      return "bg-sky-400/12 border-sky-300/15";
    case "sleet":
    case "snow":
      return "bg-cyan-400/12 border-cyan-300/15";
    case "thunder":
      return "bg-violet-400/12 border-violet-300/15";
    default:
      return "bg-white/[0.06] border-white/[0.09]";
  }
}

export interface PhotoWeatherCardProps {
  mediaId: string;
  gpsLat: number | null;
  gpsLon: number | null;
  takenAt: number;
  advanced?: boolean;
}

export function PhotoWeatherCard({
  mediaId,
  gpsLat,
  gpsLon,
  takenAt,
  advanced = false,
}: PhotoWeatherCardProps) {
  const t = useT();
  const lang = useLang();
  const openSettings = useUi((s) => s.openSettings);
  const weatherUnit = useUi((s) => s.weatherUnit);
  const weatherVisual = useUi((s) => s.weatherVisual);
  const setWeatherVisual = useUi((s) => s.setWeatherVisual);

  const { weather } = usePhotoWeather({
    mediaId,
    gpsLat,
    gpsLon,
    takenAt,
    active: true,
  });

  // Completely invisible when offline, disabled, missing GPS, loading, or unreachable.
  if (!weather) return null;

  const conditionText = weatherConditionLabel(weather, lang);
  const rangeText = formatTempRange(weather.temp_min_c, weather.temp_max_c, weatherUnit);
  const timeBadge = weather.is_hourly
    ? `${String(weather.hour).padStart(2, "0")}:00`
    : t("weather.daySummary");

  const showFeelsLike =
    typeof weather.feels_like_c === "number" &&
    (typeof weather.temp_c !== "number" || Math.abs(weather.feels_like_c - weather.temp_c) >= 1.5);

  return (
    <section className="anim-fade rounded-xl border border-white/[0.07] bg-white/[0.03] p-3">
      {/* Header */}
      <div className="mb-2 flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5 text-[11px] font-medium tracking-wide text-white/45">
          <WeatherIcon icon={weather.icon} size={12.5} />
          <span>{t("weather.title")}</span>
          <span className="tabular rounded bg-white/[0.07] px-1.5 py-0.2 text-[10px] font-normal text-white/60">
            {timeBadge}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            aria-pressed={weatherVisual}
            title={`${t("weather.visualToggle")} (W)`}
            onClick={() => setWeatherVisual(!weatherVisual)}
            className={cx(
              "inline-flex h-5 items-center gap-1 rounded px-1.5 text-[10px] font-medium transition",
              weatherVisual
                ? "bg-sky-400/20 text-sky-200 hover:bg-sky-400/30"
                : "bg-white/[0.06] text-white/55 hover:bg-white/[0.12] hover:text-white",
            )}
          >
            <Sparkles size={10} />
            <span>{t("weather.visualTitle")}</span>
          </button>
          <button
            type="button"
            title={t("weather.settingsShortcut")}
            onClick={() => openSettings(true, "weather")}
            className="inline-flex size-5 items-center justify-center rounded text-white/40 transition hover:bg-white/10 hover:text-white/90"
          >
            <Settings2 size={11.5} />
          </button>
        </div>
      </div>

      {/* Primary temperature + condition */}
      <div className="flex items-center justify-between gap-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={cx(
              "flex size-10 shrink-0 items-center justify-center rounded-xl border",
              weatherAccentBg(weather.icon),
            )}
          >
            <WeatherIcon icon={weather.icon} size={21} />
          </div>
          <div className="min-w-0">
            {typeof weather.temp_c === "number" && (
              <div className="tabular text-[19px] font-semibold leading-tight text-white">
                {formatTemp(weather.temp_c, weatherUnit)}
              </div>
            )}
            <div className="mt-0.5 truncate text-[12px] text-white/75" title={conditionText}>
              {conditionText}
            </div>
          </div>
        </div>
        {rangeText && (
          <div className="tabular shrink-0 text-right text-[11.5px] text-white/55">
            {rangeText}
          </div>
        )}
      </div>

      {/* Compact Metrics Grid */}
      {(showFeelsLike ||
        typeof weather.humidity_pct === "number" ||
        typeof weather.wind_kmh === "number" ||
        (typeof weather.precip_mm === "number" && weather.precip_mm > 0)) && (
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {showFeelsLike && typeof weather.feels_like_c === "number" && (
            <span className="tabular inline-flex items-center gap-1 rounded-md bg-white/[0.05] px-2 py-0.5 text-[11px] text-white/75">
              <Thermometer size={11} className="text-white/45" />
              <span>
                {t("weather.feelsLike")} {formatTemp(weather.feels_like_c, weatherUnit)}
              </span>
            </span>
          )}
          {typeof weather.humidity_pct === "number" && (
            <span className="tabular inline-flex items-center gap-1 rounded-md bg-white/[0.05] px-2 py-0.5 text-[11px] text-white/75">
              <Droplets size={11} className="text-sky-300/80" />
              <span>
                {t("weather.humidity")} {Math.round(weather.humidity_pct)}%
              </span>
            </span>
          )}
          {typeof weather.wind_kmh === "number" && (
            <span className="tabular inline-flex items-center gap-1 rounded-md bg-white/[0.05] px-2 py-0.5 text-[11px] text-white/75">
              <Wind size={11} className="text-white/45" />
              <span>{+weather.wind_kmh.toFixed(1)} km/h</span>
            </span>
          )}
          {typeof weather.precip_mm === "number" && weather.precip_mm > 0 && (
            <span className="tabular inline-flex items-center gap-1 rounded-md bg-sky-400/12 px-2 py-0.5 text-[11px] text-sky-200">
              <Umbrella size={11} className="text-sky-300" />
              <span>
                {t("weather.precip")} {+weather.precip_mm.toFixed(1)} mm
              </span>
            </span>
          )}
        </div>
      )}

      {/* Extra atmospheric details in Advanced mode */}
      {advanced &&
        (typeof weather.cloud_cover_pct === "number" ||
          typeof weather.pressure_hpa === "number" ||
          (weather.sunrise && weather.sunset)) && (
          <div className="mt-2 space-y-1 border-t border-white/[0.06] pt-2 text-[11.5px]">
            {typeof weather.cloud_cover_pct === "number" && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-white/45">{t("weather.clouds")}</span>
                <span className="tabular text-white/80">{Math.round(weather.cloud_cover_pct)}%</span>
              </div>
            )}
            {typeof weather.pressure_hpa === "number" && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-white/45">{t("weather.pressure")}</span>
                <span className="tabular text-white/80">{+weather.pressure_hpa.toFixed(1)} hPa</span>
              </div>
            )}
            {weather.sunrise && weather.sunset && (
              <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1 text-white/45">
                  <Sunrise size={11} />
                  {t("weather.sunriseSunset")}
                </span>
                <span className="tabular text-white/80">
                  {weather.sunrise} / {weather.sunset}
                </span>
              </div>
            )}
          </div>
        )}

      {/* Provider Attribution */}
      <div className="mt-2 flex items-center justify-end text-[10px] text-white/35">
        {weather.source_url ? (
          <button
            type="button"
            onClick={() => void openExternal(weather.source_url!)}
            className="inline-flex items-center gap-1 transition hover:text-white/65"
          >
            <span>
              {t("weather.sourcePrefix")}: {weather.source_label}
            </span>
            <ExternalLink size={9.5} />
          </button>
        ) : (
          <span>
            {t("weather.sourcePrefix")}: {weather.source_label}
          </span>
        )}
      </div>
    </section>
  );
}

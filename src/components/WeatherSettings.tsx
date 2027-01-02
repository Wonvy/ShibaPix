import {
  AlertTriangle,
  Check,
  CloudSun,
  ExternalLink,
  Eye,
  EyeOff,
  Play,
  Trash2,
} from "lucide-react";
import { useEffect, useState } from "react";
import {
  api,
  type CustomWeatherFormat,
  type WeatherConfig,
  type WeatherProvider,
  type WeatherTestResult,
  type WeatherUnit,
} from "../lib/api";
import { useLang, useT } from "../lib/i18n";
import { formatSize, openExternal } from "../lib/platform";
import { useUi } from "../lib/store";
import {
  CUSTOM_WEATHER_PRESETS,
  formatTemp,
  SIMPLE_JSON_EXAMPLE,
  WEATHER_PLACEHOLDERS,
  weatherConditionLabel,
} from "../lib/weather";
import { WeatherIcon } from "./PhotoWeatherCard";
import { toast } from "./Toast";
import { Button, Field, Segmented, Select, SettingRow, Switch, TextInput } from "./ui";

const DEFAULT_CONFIG: WeatherConfig = {
  enabled: true,
  provider: "open_meteo",
  api_key: "",
  custom_url: "",
  custom_format: "auto",
  custom_header_name: "",
  custom_header_value: "",
  unit: "c",
};

const OPEN_METEO_DOCS = "https://open-meteo.com/en/docs/historical-weather-api";
const VISUAL_CROSSING_DOCS =
  "https://www.visualcrossing.com/resources/documentation/weather-api/free-weather-api-no-key/";

export function WeatherSettings() {
  const t = useT();
  const lang = useLang();
  const bumpWeatherConfigVersion = useUi((s) => s.bumpWeatherConfigVersion);
  const setWeatherUnit = useUi((s) => s.setWeatherUnit);
  const weatherVisual = useUi((s) => s.weatherVisual);
  const setWeatherVisual = useUi((s) => s.setWeatherVisual);

  const [config, setConfig] = useState<WeatherConfig>(DEFAULT_CONFIG);
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<WeatherTestResult | null>(null);
  const [showKey, setShowKey] = useState(false);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    let alive = true;
    void api
      .getWeatherConfig()
      .then((cfg) => {
        if (!alive) return;
        setConfig({ ...DEFAULT_CONFIG, ...cfg });
        setWeatherUnit(cfg.unit === "f" ? "f" : "c");
        setLoaded(true);
      })
      .catch(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, [setWeatherUnit]);

  const persist = async (next: WeatherConfig, showToast = true, refreshFetch = true) => {
    setSaving(true);
    try {
      const saved = await api.setWeatherConfig(next);
      setConfig(saved);
      setWeatherUnit(saved.unit === "f" ? "f" : "c");
      if (refreshFetch) bumpWeatherConfigVersion();
      if (showToast) toast(t("weather.saved"));
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await api.testWeatherConfig(config, lang);
      setTestResult(res);
    } catch (err) {
      setTestResult({ ok: false, weather: null, error: String(err), latency_ms: 0 });
    } finally {
      setTesting(false);
    }
  };

  const handleClearCache = async () => {
    setClearing(true);
    try {
      const r = await api.clearWeatherCache();
      bumpWeatherConfigVersion();
      toast(t("weather.cacheCleared", { size: formatSize(r.freed_bytes) }));
    } catch (err) {
      toast(String(err), "error");
    } finally {
      setClearing(false);
    }
  };

  const updateField = <K extends keyof WeatherConfig>(key: K, value: WeatherConfig[K]) => {
    setTestResult(null);
    setConfig((prev) => ({ ...prev, [key]: value }));
  };

  if (!loaded) return null;

  return (
    <div className="space-y-4">
      <div className="divide-y divide-line">
        <SettingRow label={t("weather.enable")} hint={t("weather.enableHint")}>
          <Switch
            label={t("weather.enable")}
            checked={config.enabled}
            disabled={saving}
            onChange={(enabled) => {
              const next = { ...config, enabled };
              setConfig(next);
              void persist(next, false);
            }}
          />
        </SettingRow>

        <SettingRow label={t("weather.visualSetting")} hint={t("weather.visualSettingHint")}>
          <Switch
            label={t("weather.visualSetting")}
            checked={weatherVisual}
            disabled={!config.enabled}
            onChange={setWeatherVisual}
          />
        </SettingRow>

        <SettingRow label={t("weather.provider")}>
          <Segmented<WeatherProvider>
            value={config.provider}
            onChange={(provider) => {
              setTestResult(null);
              const next = { ...config, provider };
              setConfig(next);
              if (provider !== "custom" || next.custom_url.trim().length > 0) {
                void persist(next, false);
              }
            }}
            options={[
              { value: "open_meteo", label: t("weather.providerOpenMeteo") },
              { value: "visual_crossing", label: t("weather.providerVisualCrossing") },
              { value: "custom", label: t("weather.providerCustom") },
            ]}
          />
        </SettingRow>

        <SettingRow label={t("weather.unit")}>
          <Segmented<WeatherUnit>
            value={config.unit}
            onChange={(unit) => {
              const next = { ...config, unit };
              setConfig(next);
              setWeatherUnit(unit);
              if (next.provider !== "custom" || next.custom_url.trim().length > 0) {
                void persist(next, false, false);
              }
            }}
            options={[
              { value: "c", label: "°C" },
              { value: "f", label: "°F" },
            ]}
          />
        </SettingRow>
      </div>

      {/* Provider-specific card */}
      <section className="space-y-3 rounded-xl border border-line bg-panel/60 p-4">
        {config.provider === "open_meteo" && (
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-fg">
                <CloudSun size={15} className="text-accent" />
                <span>Open-Meteo Historical Weather API</span>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void openExternal(OPEN_METEO_DOCS)}
              >
                <ExternalLink size={12.5} /> {t("weather.docs")}
              </Button>
            </div>
            <p className="text-[12px] leading-relaxed text-fg-3">{t("weather.openMeteoDesc")}</p>
          </div>
        )}

        {config.provider === "visual_crossing" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-fg">
                <CloudSun size={15} className="text-accent" />
                <span>Visual Crossing Timeline API</span>
              </div>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => void openExternal(VISUAL_CROSSING_DOCS)}
              >
                <ExternalLink size={12.5} /> {t("weather.docs")}
              </Button>
            </div>
            <p className="text-[12px] leading-relaxed text-fg-3">
              {t("weather.visualCrossingDesc")}
            </p>
            <p className="rounded-lg bg-hover/70 px-3 py-2 text-[11.5px] leading-relaxed text-fg-3">
              {t("weather.visualCrossingNotice")}
            </p>
            <Field label={t("weather.apiKey")}>
              <div className="flex items-center gap-1.5">
                <TextInput
                  type={showKey ? "text" : "password"}
                  className="min-w-0 flex-1 font-mono text-[12px]"
                  value={config.api_key}
                  onChange={(e) => updateField("api_key", e.target.value)}
                  placeholder={t("weather.apiKeyPlaceholder")}
                />
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setShowKey((v) => !v)}
                  aria-label="Toggle key visibility"
                >
                  {showKey ? <EyeOff size={13.5} /> : <Eye size={13.5} />}
                </Button>
              </div>
            </Field>
          </div>
        )}

        {config.provider === "custom" && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[12px] font-medium text-fg-2">{t("weather.presets")}</span>
              <div className="flex flex-wrap gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    updateField("custom_url", CUSTOM_WEATHER_PRESETS.openMeteo);
                    updateField("custom_format", "open_meteo");
                  }}
                >
                  {t("weather.presetOpenMeteo")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    updateField("custom_url", CUSTOM_WEATHER_PRESETS.visualCrossing);
                    updateField("custom_format", "visual_crossing");
                  }}
                >
                  {t("weather.presetVisualCrossing")}
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    updateField("custom_url", CUSTOM_WEATHER_PRESETS.simpleProxy);
                    updateField("custom_format", "auto");
                  }}
                >
                  {t("weather.presetSimple")}
                </Button>
              </div>
            </div>

            <Field label={t("weather.customUrl")} hint={t("weather.customUrlHint")}>
              <TextInput
                className="font-mono text-[12px]"
                value={config.custom_url}
                onChange={(e) => updateField("custom_url", e.target.value)}
                placeholder={t("weather.customUrlPlaceholder")}
              />
              <div className="mt-1.5 flex flex-wrap gap-1">
                {WEATHER_PLACEHOLDERS.map((ph) => (
                  <button
                    key={ph}
                    type="button"
                    onClick={() => updateField("custom_url", `${config.custom_url}${ph}`)}
                    className="rounded border border-line bg-surface px-1.5 py-0.5 font-mono text-[11px] text-fg-2 transition hover:border-accent/50 hover:text-fg"
                  >
                    {ph}
                  </button>
                ))}
              </div>
            </Field>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <Field label={t("weather.customFormat")}>
                <Select
                  value={config.custom_format}
                  onChange={(e) =>
                    updateField("custom_format", e.target.value as CustomWeatherFormat)
                  }
                >
                  <option value="auto">{t("weather.formatAuto")}</option>
                  <option value="simple_json">{t("weather.formatSimple")}</option>
                  <option value="open_meteo">{t("weather.formatOpenMeteo")}</option>
                  <option value="visual_crossing">{t("weather.formatVisualCrossing")}</option>
                </Select>
              </Field>

              <Field label={t("weather.apiKey")}>
                <div className="flex items-center gap-1.5">
                  <TextInput
                    type={showKey ? "text" : "password"}
                    className="min-w-0 flex-1 font-mono text-[12px]"
                    value={config.api_key}
                    onChange={(e) => updateField("api_key", e.target.value)}
                    placeholder={t("weather.customApiKeyPlaceholder")}
                  />
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowKey((v) => !v)}
                    aria-label="Toggle key visibility"
                  >
                    {showKey ? <EyeOff size={13.5} /> : <Eye size={13.5} />}
                  </Button>
                </div>
              </Field>
            </div>

            <Field label={t("weather.customHeader")}>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <TextInput
                  className="font-mono text-[12px]"
                  value={config.custom_header_name}
                  onChange={(e) => updateField("custom_header_name", e.target.value)}
                  placeholder={t("weather.customHeaderName")}
                />
                <TextInput
                  type={showKey ? "text" : "password"}
                  className="font-mono text-[12px]"
                  value={config.custom_header_value}
                  onChange={(e) => updateField("custom_header_value", e.target.value)}
                  placeholder={t("weather.customHeaderValue")}
                />
              </div>
            </Field>

            <details className="rounded-lg border border-line/70 bg-surface/60 px-3 py-2">
              <summary className="cursor-pointer select-none text-[11.5px] font-medium text-fg-2 hover:text-fg">
                {t("weather.simpleJsonGuide")}
              </summary>
              <pre className="mt-2 overflow-x-auto font-mono text-[11px] leading-relaxed text-fg-3">
                {SIMPLE_JSON_EXAMPLE}
              </pre>
            </details>
          </div>
        )}
      </section>

      {/* Live test result preview */}
      {testResult && (
        <div
          className={
            testResult.ok
              ? "rounded-xl border border-success/30 bg-success/10 px-3.5 py-2.5 text-[12px]"
              : "flex items-start gap-2 rounded-xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-[12px] text-danger"
          }
        >
          {testResult.ok && testResult.weather ? (
            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5 font-medium text-success">
                <Check size={13.5} />
                <span>{t("weather.testSuccess", { ms: testResult.latency_ms })}</span>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-fg">
                <WeatherIcon icon={testResult.weather.icon} size={16} />
                {typeof testResult.weather.temp_c === "number" && (
                  <span className="tabular font-semibold">
                    {formatTemp(testResult.weather.temp_c, config.unit)}
                  </span>
                )}
                <span>{weatherConditionLabel(testResult.weather, lang)}</span>
                {typeof testResult.weather.humidity_pct === "number" && (
                  <span className="tabular text-fg-3">
                    · {t("weather.humidity")} {Math.round(testResult.weather.humidity_pct)}%
                  </span>
                )}
                {typeof testResult.weather.wind_kmh === "number" && (
                  <span className="tabular text-fg-3">
                    · {+testResult.weather.wind_kmh.toFixed(1)} km/h
                  </span>
                )}
              </div>
            </div>
          ) : (
            <>
              <AlertTriangle size={14} className="mt-0.5 shrink-0" />
              <span className="break-all">
                {t("weather.testFailed", { error: testResult.error ?? "Unknown error" })}
              </span>
            </>
          )}
        </div>
      )}

      {/* Footer Actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <Button size="sm" variant="ghost" busy={clearing} onClick={() => void handleClearCache()}>
          <Trash2 size={13} /> {t("weather.clearCache")}
        </Button>
        <div className="flex items-center gap-2">
          <Button size="sm" busy={testing} onClick={() => void handleTest()}>
            {!testing && <Play size={12.5} />}
            {testing ? t("weather.testing") : t("weather.test")}
          </Button>
          <Button
            size="sm"
            variant="primary"
            busy={saving}
            onClick={() => void persist(config, true)}
          >
            {t("common.save")}
          </Button>
        </div>
      </div>
    </div>
  );
}

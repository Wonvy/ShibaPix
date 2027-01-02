//! Historical shooting-weather lookup for geotagged media with multi-provider support
//! (Open-Meteo, Visual Crossing, and user-defined custom HTTP endpoints).
//!
//! Designed for offline-first desktop usage:
//! - Non-blocking async fetches with tight timeouts and bounded concurrency.
//! - L1 RAM + L2 disk cache keyed by quantized location (~2 km) + date, storing the full
//!   day payload so browsing photos from the same trip/day requires at most one HTTP call.
//! - Silent offline backoff: when unreachable or rate-limited, returns `Ok(None)` without
//!   error banners or impacting any local library features.

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use chrono::{Datelike, Local, NaiveDate, TimeZone, Timelike, Utc};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use tokio::sync::Semaphore;

use crate::{Core, CoreError, Result};

const SETTING_KEY: &str = "weather_config";
const RAM_CAP: usize = 512;
const MAX_BODY_BYTES: usize = 512 * 1024;
const HISTORICAL_TTL_SECS: i64 = 180 * 24 * 3600;
const RECENT_TTL_SECS: i64 = 6 * 3600;
const OFFLINE_COOLDOWN_SECS: i64 = 30;
const RATE_LIMIT_COOLDOWN_SECS: i64 = 60;

static SLOTS: Semaphore = Semaphore::const_new(4);
static OFFLINE_UNTIL: AtomicI64 = AtomicI64::new(0);
static RATE_LIMITED_UNTIL: AtomicI64 = AtomicI64::new(0);

fn default_true() -> bool {
    true
}

fn default_unit() -> String {
    "c".to_string()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WeatherProvider {
    #[default]
    OpenMeteo,
    VisualCrossing,
    Custom,
}

impl WeatherProvider {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::OpenMeteo => "open_meteo",
            Self::VisualCrossing => "visual_crossing",
            Self::Custom => "custom",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CustomWeatherFormat {
    #[default]
    Auto,
    SimpleJson,
    OpenMeteo,
    VisualCrossing,
}

impl CustomWeatherFormat {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::SimpleJson => "simple_json",
            Self::OpenMeteo => "open_meteo",
            Self::VisualCrossing => "visual_crossing",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WeatherConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub provider: WeatherProvider,
    /// Optional API key: used by Visual Crossing (`&key=...`) or `{key}` in custom URL templates.
    #[serde(default)]
    pub api_key: String,
    /// Custom HTTP(S) URL template supporting `{lat}`, `{lon}`, `{date}`, `{hour}`, `{timestamp}`, `{lang}`, `{key}`.
    #[serde(default)]
    pub custom_url: String,
    #[serde(default)]
    pub custom_format: CustomWeatherFormat,
    /// Optional HTTP request header name for custom endpoints (e.g. `Authorization` or `X-API-Key`).
    #[serde(default)]
    pub custom_header_name: String,
    /// Optional HTTP request header value for custom endpoints.
    #[serde(default)]
    pub custom_header_value: String,
    /// Preferred temperature unit (`"c"` or `"f"`).
    #[serde(default = "default_unit")]
    pub unit: String,
}

impl Default for WeatherConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            provider: WeatherProvider::OpenMeteo,
            api_key: String::new(),
            custom_url: String::new(),
            custom_format: CustomWeatherFormat::Auto,
            custom_header_name: String::new(),
            custom_header_value: String::new(),
            unit: default_unit(),
        }
    }
}

impl WeatherConfig {
    pub fn normalized(mut self) -> Self {
        self.api_key = self.api_key.trim().to_string();
        self.custom_url = self.custom_url.trim().to_string();
        self.custom_header_name = self.custom_header_name.trim().to_string();
        self.custom_header_value = self.custom_header_value.trim().to_string();
        self.unit = if self.unit.eq_ignore_ascii_case("f") {
            "f".to_string()
        } else {
            "c".to_string()
        };
        self
    }

    pub fn validate(&self) -> Result<()> {
        if !self.enabled {
            return Ok(());
        }
        self.validate_endpoint()
    }

    pub fn validate_endpoint(&self) -> Result<()> {
        if self.provider == WeatherProvider::Custom {
            if self.custom_url.is_empty() {
                return Err(CoreError::BadRequest(
                    "Custom weather URL template cannot be empty".into(),
                ));
            }
            let lower = self.custom_url.to_ascii_lowercase();
            if !(lower.starts_with("http://") || lower.starts_with("https://")) {
                return Err(CoreError::BadRequest(
                    "Custom weather URL must start with http:// or https://".into(),
                ));
            }
            if !self.custom_header_name.is_empty()
                && reqwest::header::HeaderName::from_bytes(self.custom_header_name.as_bytes()).is_err()
            {
                return Err(CoreError::BadRequest(format!(
                    "Invalid custom HTTP header name: {}",
                    self.custom_header_name
                )));
            }
            if !self.custom_header_name.is_empty()
                && reqwest::header::HeaderValue::from_str(&self.custom_header_value).is_err()
            {
                return Err(CoreError::BadRequest(
                    "Invalid custom HTTP header value".into(),
                ));
            }
        }
        Ok(())
    }

    fn custom_is_hourly_template(&self) -> bool {
        self.custom_url.contains("{hour}") || self.custom_url.contains("{timestamp}")
    }

    fn custom_is_local_host(&self) -> bool {
        let Some(host) = extract_url_host(&self.custom_url) else {
            return false;
        };
        let host = host.to_ascii_lowercase();
        host == "localhost"
            || host == "127.0.0.1"
            || host == "::1"
            || host.starts_with("192.168.")
            || host.starts_with("10.")
            || host.ends_with(".local")
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct WeatherSample {
    icon: Option<String>,
    wmo_code: Option<u8>,
    condition: Option<String>,
    temp_c: Option<f64>,
    feels_like_c: Option<f64>,
    temp_min_c: Option<f64>,
    temp_max_c: Option<f64>,
    humidity_pct: Option<f64>,
    precip_mm: Option<f64>,
    wind_kmh: Option<f64>,
    cloud_cover_pct: Option<f64>,
    pressure_hpa: Option<f64>,
    sunrise: Option<String>,
    sunset: Option<String>,
}

impl WeatherSample {
    fn has_data(&self) -> bool {
        self.temp_c.is_some()
            || self.condition.as_deref().is_some_and(|s| !s.trim().is_empty())
            || self.wmo_code.is_some()
            || self.temp_max_c.is_some()
            || self.temp_min_c.is_some()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedWeatherDay {
    fetched_at: i64,
    provider: String,
    source_label: String,
    source_url: Option<String>,
    date: String,
    timezone: Option<String>,
    daily: WeatherSample,
    hours: Vec<Option<WeatherSample>>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotoWeather {
    pub provider: String,
    pub source_label: String,
    pub source_url: Option<String>,
    pub icon: String,
    pub wmo_code: Option<u8>,
    pub condition: Option<String>,
    pub temp_c: Option<f64>,
    pub feels_like_c: Option<f64>,
    pub temp_min_c: Option<f64>,
    pub temp_max_c: Option<f64>,
    pub humidity_pct: Option<f64>,
    pub precip_mm: Option<f64>,
    pub wind_kmh: Option<f64>,
    pub cloud_cover_pct: Option<f64>,
    pub pressure_hpa: Option<f64>,
    pub sunrise: Option<String>,
    pub sunset: Option<String>,
    pub date: String,
    pub hour: u8,
    pub is_hourly: bool,
    pub timezone: Option<String>,
    pub cached: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WeatherTestResult {
    pub ok: bool,
    pub weather: Option<PhotoWeather>,
    pub error: Option<String>,
    pub latency_ms: u64,
}

#[derive(Default)]
struct WeatherRamCache {
    map: HashMap<String, CachedWeatherDay>,
    order: VecDeque<String>,
}

impl WeatherRamCache {
    fn get(&self, key: &str) -> Option<CachedWeatherDay> {
        self.map.get(key).cloned()
    }

    fn put(&mut self, key: String, day: CachedWeatherDay) {
        if self.map.contains_key(&key) {
            self.map.insert(key, day);
            return;
        }
        while self.order.len() >= RAM_CAP {
            if let Some(old) = self.order.pop_front() {
                self.map.remove(&old);
            }
        }
        self.order.push_back(key.clone());
        self.map.insert(key, day);
    }

    fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
    }
}

fn ram_cache() -> &'static Mutex<WeatherRamCache> {
    static CACHE: OnceLock<Mutex<WeatherRamCache>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(WeatherRamCache::default()))
}

fn http_client(timeout_secs: u64) -> reqwest::Client {
    if timeout_secs == 6 {
        static FAST_CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
        FAST_CLIENT
            .get_or_init(|| {
                reqwest::Client::builder()
                    .user_agent(concat!("ShibaPix/", env!("CARGO_PKG_VERSION")))
                    .connect_timeout(Duration::from_secs(3))
                    .timeout(Duration::from_secs(6))
                    .pool_max_idle_per_host(4)
                    .build()
                    .unwrap_or_default()
            })
            .clone()
    } else {
        reqwest::Client::builder()
            .user_agent(concat!("ShibaPix/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(timeout_secs))
            .build()
            .unwrap_or_default()
    }
}

pub(crate) fn weather_cache_dir(cache_dir: &Path) -> PathBuf {
    cache_dir.join("weather")
}

#[derive(Debug)]
enum FetchError {
    Network(String),
    RateLimited,
    Upstream(String),
    Parse(String),
}

impl std::fmt::Display for FetchError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Network(s) => write!(f, "Network error: {s}"),
            Self::RateLimited => write!(f, "Rate limited by weather service (HTTP 429)"),
            Self::Upstream(s) => write!(f, "{s}"),
            Self::Parse(s) => write!(f, "Could not parse weather response: {s}"),
        }
    }
}

impl Core {
    pub fn get_weather_config(&self) -> WeatherConfig {
        let raw = self
            .reader
            .lock()
            .unwrap()
            .get_settings()
            .ok()
            .and_then(|s| s.get(SETTING_KEY).cloned());
        raw.and_then(|v| serde_json::from_value::<WeatherConfig>(v).ok())
            .map(WeatherConfig::normalized)
            .unwrap_or_default()
    }

    pub fn set_weather_config(&self, config: WeatherConfig) -> Result<WeatherConfig> {
        let clean = config.normalized();
        clean.validate()?;
        let val = serde_json::to_value(&clean)?;
        self.store.lock().unwrap().set_setting(SETTING_KEY, &val)?;
        OFFLINE_UNTIL.store(0, Ordering::Relaxed);
        RATE_LIMITED_UNTIL.store(0, Ordering::Relaxed);
        ram_cache().lock().unwrap().clear();
        Ok(clean)
    }

    pub fn clear_weather_cache(&self) -> u64 {
        OFFLINE_UNTIL.store(0, Ordering::Relaxed);
        RATE_LIMITED_UNTIL.store(0, Ordering::Relaxed);
        ram_cache().lock().unwrap().clear();
        let dir = weather_cache_dir(&self.cache_dir());
        let mut freed = 0u64;
        if let Ok(entries) = std::fs::read_dir(&dir) {
            for entry in entries.flatten() {
                if let Ok(meta) = entry.metadata() {
                    if meta.is_file() {
                        freed = freed.saturating_add(meta.len());
                        let _ = std::fs::remove_file(entry.path());
                    }
                }
            }
        }
        freed
    }

    /// Look up historical shooting weather for a media item.
    /// Returns `Ok(None)` silently if disabled, lacking valid GPS/time, offline, or unreachable.
    pub async fn photo_weather(&self, media_id: &str, lang: &str) -> Result<Option<PhotoWeather>> {
        let config = self.get_weather_config();
        if !config.enabled {
            return Ok(None);
        }
        if config.validate().is_err() {
            return Ok(None);
        }

        let (lat, lon, taken_at) = {
            let store = self.reader.lock().unwrap();
            let Ok(item) = store.get_media(media_id) else {
                return Ok(None);
            };
            let mut coords = item.gps_lat.zip(item.gps_lon);
            if coords.is_none() {
                if let Ok(Some(exif_json)) = store.get_exif_json(media_id) {
                    if let Ok(info) = serde_json::from_str::<shibapix_media::exif_info::PhotoInfo>(&exif_json) {
                        coords = info.gps_lat.zip(info.gps_lon);
                    }
                }
            }
            match coords {
                Some((lat, lon)) => (lat, lon, item.taken_at),
                None => return Ok(None),
            }
        };

        if !valid_coords(lat, lon) {
            return Ok(None);
        }
        let Some((date, hour)) = resolve_local_date_hour(taken_at) else {
            return Ok(None);
        };
        if !date_in_supported_range(date) {
            return Ok(None);
        }

        let norm_lang = normalize_lang(lang);
        let cache_key = make_cache_key(&config, lat, lon, date, hour, norm_lang);
        let cache_dir = weather_cache_dir(&self.cache_dir());
        let is_recent = (Utc::now().date_naive() - date).num_days() <= 2;

        if let Some(day) = read_cached_day(&cache_dir, &cache_key, is_recent) {
            return Ok(materialize_weather(&day, hour, true));
        }

        let now = Utc::now().timestamp();
        let skip_cooldown = config.provider == WeatherProvider::Custom && config.custom_is_local_host();
        if !skip_cooldown {
            if now < OFFLINE_UNTIL.load(Ordering::Relaxed)
                || now < RATE_LIMITED_UNTIL.load(Ordering::Relaxed)
            {
                return Ok(None);
            }
        }

        match fetch_day(&config, lat, lon, date, hour, taken_at, norm_lang, 6).await {
            Ok(day) => {
                OFFLINE_UNTIL.store(0, Ordering::Relaxed);
                write_cached_day(&cache_dir, &cache_key, &day);
                Ok(materialize_weather(&day, hour, false))
            }
            Err(FetchError::Network(msg)) => {
                if !skip_cooldown {
                    OFFLINE_UNTIL.store(Utc::now().timestamp() + OFFLINE_COOLDOWN_SECS, Ordering::Relaxed);
                }
                tracing::debug!(provider = config.provider.as_str(), "weather offline/unreachable: {msg}");
                Ok(None)
            }
            Err(FetchError::RateLimited) => {
                if !skip_cooldown {
                    RATE_LIMITED_UNTIL.store(
                        Utc::now().timestamp() + RATE_LIMIT_COOLDOWN_SECS,
                        Ordering::Relaxed,
                    );
                }
                tracing::debug!(provider = config.provider.as_str(), "weather rate limited (429)");
                Ok(None)
            }
            Err(err) => {
                tracing::debug!(provider = config.provider.as_str(), "weather unavailable: {err}");
                Ok(None)
            }
        }
    }

    /// Interactively test a (possibly unsaved) weather configuration against a fixed historical sample
    /// (Shanghai, 2025-06-01 14:00) bypassing caches and offline cooldowns.
    pub async fn test_weather_config(&self, config: WeatherConfig, lang: &str) -> WeatherTestResult {
        let start = Instant::now();
        let clean = config.normalized();
        if let Err(e) = clean.validate_endpoint() {
            return WeatherTestResult {
                ok: false,
                weather: None,
                error: Some(e.to_string()),
                latency_ms: start.elapsed().as_millis() as u64,
            };
        }
        let sample_lat = 31.2304;
        let sample_lon = 121.4737;
        let sample_date = NaiveDate::from_ymd_opt(2025, 6, 1).unwrap();
        let sample_hour = 14u8;
        let sample_ts = 1_748_757_600_i64; // 2025-06-01 14:00:00 +08:00
        let norm_lang = normalize_lang(lang);

        match fetch_day(
            &clean,
            sample_lat,
            sample_lon,
            sample_date,
            sample_hour,
            sample_ts,
            norm_lang,
            10,
        )
        .await
        {
            Ok(day) => match materialize_weather(&day, sample_hour, false) {
                Some(weather) => {
                    OFFLINE_UNTIL.store(0, Ordering::Relaxed);
                    RATE_LIMITED_UNTIL.store(0, Ordering::Relaxed);
                    WeatherTestResult {
                        ok: true,
                        weather: Some(weather),
                        error: None,
                        latency_ms: start.elapsed().as_millis() as u64,
                    }
                }
                None => WeatherTestResult {
                    ok: false,
                    weather: None,
                    error: Some("Response contained no recognizable weather fields".into()),
                    latency_ms: start.elapsed().as_millis() as u64,
                },
            },
            Err(err) => WeatherTestResult {
                ok: false,
                weather: None,
                error: Some(err.to_string()),
                latency_ms: start.elapsed().as_millis() as u64,
            },
        }
    }
}

fn valid_coords(lat: f64, lon: f64) -> bool {
    lat.is_finite()
        && lon.is_finite()
        && (-90.0..=90.0).contains(&lat)
        && (-180.0..=180.0).contains(&lon)
        && !(lat.abs() < 1e-4 && lon.abs() < 1e-4)
}

fn resolve_local_date_hour(taken_at: i64) -> Option<(NaiveDate, u8)> {
    if taken_at <= 0 {
        return None;
    }
    let dt = Local
        .timestamp_opt(taken_at, 0)
        .earliest()
        .or_else(|| Local.timestamp_opt(taken_at, 0).latest())?;
    Some((dt.date_naive(), dt.hour() as u8))
}

fn date_in_supported_range(date: NaiveDate) -> bool {
    let min_date = NaiveDate::from_ymd_opt(1940, 1, 1).unwrap();
    let max_date = Utc::now().date_naive() + chrono::Duration::days(1);
    date >= min_date && date <= max_date
}

fn normalize_lang(lang: &str) -> &'static str {
    if lang.to_ascii_lowercase().starts_with("zh") {
        "zh"
    } else {
        "en"
    }
}

fn quantize_coord(v: f64) -> f64 {
    (v * 50.0).round() / 50.0
}

fn make_cache_key(
    config: &WeatherConfig,
    lat: f64,
    lon: f64,
    date: NaiveDate,
    hour: u8,
    lang: &str,
) -> String {
    let qlat = quantize_coord(lat);
    let qlon = quantize_coord(lon);
    let mut hasher = Sha256::new();
    hasher.update(b"shibapix-weather-v1:");
    hasher.update(config.provider.as_str().as_bytes());
    hasher.update(b":");
    match config.provider {
        WeatherProvider::OpenMeteo => {
            hasher.update(format!("{qlat:.2},{qlon:.2},{date}").as_bytes());
        }
        WeatherProvider::VisualCrossing => {
            // Visual Crossing returns localized condition strings, so include lang.
            hasher.update(format!("{qlat:.2},{qlon:.2},{date},{lang}").as_bytes());
        }
        WeatherProvider::Custom => {
            hasher.update(config.custom_url.as_bytes());
            hasher.update(b":");
            hasher.update(config.custom_format.as_str().as_bytes());
            hasher.update(b":");
            if config.custom_is_hourly_template() {
                hasher.update(format!("{qlat:.2},{qlon:.2},{date},{hour:02},{lang}").as_bytes());
            } else {
                hasher.update(format!("{qlat:.2},{qlon:.2},{date},{lang}").as_bytes());
            }
        }
    }
    hex::encode(&hasher.finalize()[..12])
}

fn cache_fresh(fetched_at: i64, is_recent: bool) -> bool {
    let ttl = if is_recent {
        RECENT_TTL_SECS
    } else {
        HISTORICAL_TTL_SECS
    };
    Utc::now().timestamp().saturating_sub(fetched_at) < ttl
}

fn read_cached_day(dir: &Path, key: &str, is_recent: bool) -> Option<CachedWeatherDay> {
    if let Some(hit) = ram_cache().lock().unwrap().get(key) {
        if cache_fresh(hit.fetched_at, is_recent) {
            return Some(hit);
        }
    }
    let path = dir.join(format!("{key}.json"));
    let raw = std::fs::read(&path).ok()?;
    let parsed: CachedWeatherDay = serde_json::from_slice(&raw).ok()?;
    if !cache_fresh(parsed.fetched_at, is_recent) {
        return None;
    }
    ram_cache().lock().unwrap().put(key.to_string(), parsed.clone());
    Some(parsed)
}

fn write_cached_day(dir: &Path, key: &str, day: &CachedWeatherDay) {
    ram_cache().lock().unwrap().put(key.to_string(), day.clone());
    let Ok(bytes) = serde_json::to_vec(day) else {
        return;
    };
    if std::fs::create_dir_all(dir).is_err() {
        return;
    }
    let path = dir.join(format!("{key}.json"));
    let part = dir.join(format!("{key}.{}.part", uuid::Uuid::new_v4().simple()));
    if std::fs::write(&part, bytes).and_then(|()| std::fs::rename(&part, &path)).is_err() {
        let _ = std::fs::remove_file(&part);
    }
}

fn materialize_weather(day: &CachedWeatherDay, hour: u8, cached: bool) -> Option<PhotoWeather> {
    let idx = (hour as usize).min(23);
    let exact = day
        .hours
        .get(idx)
        .and_then(|s| s.as_ref())
        .filter(|s| s.has_data());

    let (sample, is_hourly) = if let Some(s) = exact {
        (s, true)
    } else {
        // Check nearest hour within +/-2 hours before falling back to daily summary.
        let mut near: Option<&WeatherSample> = None;
        for delta in 1..=2usize {
            if let Some(s) = idx
                .checked_sub(delta)
                .and_then(|i| day.hours.get(i))
                .and_then(|o| o.as_ref())
                .filter(|s| s.has_data())
            {
                near = Some(s);
                break;
            }
            if let Some(s) = day
                .hours
                .get(idx + delta)
                .and_then(|o| o.as_ref())
                .filter(|s| s.has_data())
            {
                near = Some(s);
                break;
            }
        }
        if let Some(s) = near {
            (s, true)
        } else if day.daily.has_data() {
            (&day.daily, false)
        } else {
            return None;
        }
    };

    let daily = &day.daily;
    let is_night = is_night_hour(hour, daily.sunrise.as_deref(), daily.sunset.as_deref());
    let wmo_code = sample.wmo_code.or(daily.wmo_code);
    let icon = sample
        .icon
        .clone()
        .or_else(|| wmo_code.map(|c| wmo_to_icon(c, is_night).to_string()))
        .or_else(|| daily.icon.clone())
        .unwrap_or_else(|| {
            if is_night {
                "clear-night".to_string()
            } else {
                "clear-day".to_string()
            }
        });

    Some(PhotoWeather {
        provider: day.provider.clone(),
        source_label: day.source_label.clone(),
        source_url: day.source_url.clone(),
        icon,
        wmo_code,
        condition: sample.condition.clone().or_else(|| daily.condition.clone()),
        temp_c: sample.temp_c.or(daily.temp_c),
        feels_like_c: sample.feels_like_c.or(daily.feels_like_c),
        temp_min_c: sample.temp_min_c.or(daily.temp_min_c),
        temp_max_c: sample.temp_max_c.or(daily.temp_max_c),
        humidity_pct: sample.humidity_pct.or(daily.humidity_pct),
        precip_mm: sample.precip_mm.or(daily.precip_mm),
        wind_kmh: sample.wind_kmh.or(daily.wind_kmh),
        cloud_cover_pct: sample.cloud_cover_pct.or(daily.cloud_cover_pct),
        pressure_hpa: sample.pressure_hpa.or(daily.pressure_hpa),
        sunrise: sample.sunrise.clone().or_else(|| daily.sunrise.clone()),
        sunset: sample.sunset.clone().or_else(|| daily.sunset.clone()),
        date: day.date.clone(),
        hour: idx as u8,
        is_hourly,
        timezone: day.timezone.clone(),
        cached,
    })
}

async fn fetch_day(
    config: &WeatherConfig,
    lat: f64,
    lon: f64,
    date: NaiveDate,
    hour: u8,
    taken_at: i64,
    lang: &str,
    timeout_secs: u64,
) -> std::result::Result<CachedWeatherDay, FetchError> {
    let _slot = SLOTS
        .acquire()
        .await
        .map_err(|e| FetchError::Upstream(e.to_string()))?;

    match config.provider {
        WeatherProvider::OpenMeteo => fetch_open_meteo(lat, lon, date, timeout_secs).await,
        WeatherProvider::VisualCrossing => {
            fetch_visual_crossing(lat, lon, date, lang, &config.api_key, timeout_secs).await
        }
        WeatherProvider::Custom => {
            fetch_custom(config, lat, lon, date, hour, taken_at, lang, timeout_secs).await
        }
    }
}

async fn get_json(
    url: &str,
    extra_headers: &[(&str, &str)],
    timeout_secs: u64,
) -> std::result::Result<Value, FetchError> {
    let client = http_client(timeout_secs);
    let mut req = client.get(url);
    for (k, v) in extra_headers {
        req = req.header(*k, *v);
    }
    let resp = req.send().await.map_err(|e| {
        if e.is_connect() || e.is_timeout() {
            FetchError::Network(e.to_string())
        } else {
            FetchError::Upstream(e.to_string())
        }
    })?;

    let status = resp.status();
    if status == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err(FetchError::RateLimited);
    }
    if !status.is_success() {
        let snippet = resp
            .text()
            .await
            .unwrap_or_default()
            .chars()
            .take(180)
            .collect::<String>();
        return Err(FetchError::Upstream(format!(
            "HTTP {}: {}",
            status.as_u16(),
            snippet.trim()
        )));
    }
    if let Some(len) = resp.content_length() {
        if len as usize > MAX_BODY_BYTES {
            return Err(FetchError::Parse("Response body exceeds 512 KB limit".into()));
        }
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| FetchError::Network(e.to_string()))?;
    if bytes.len() > MAX_BODY_BYTES {
        return Err(FetchError::Parse("Response body exceeds 512 KB limit".into()));
    }
    serde_json::from_slice(&bytes).map_err(|e| FetchError::Parse(e.to_string()))
}

// ---------------------------------------------------------------------------
// Open-Meteo (Historical Archive API + automatic Forecast API for recent days)
// ---------------------------------------------------------------------------

fn build_open_meteo_url(base: &str, lat: f64, lon: f64, date: NaiveDate) -> String {
    format!(
        "{base}?latitude={lat:.2}&longitude={lon:.2}&start_date={date}&end_date={date}\
         &hourly=temperature_2m,apparent_temperature,relative_humidity_2m,precipitation,weather_code,wind_speed_10m,cloud_cover,surface_pressure\
         &daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_sum,sunrise,sunset\
         &timezone=auto"
    )
}

async fn fetch_open_meteo(
    lat: f64,
    lon: f64,
    date: NaiveDate,
    timeout_secs: u64,
) -> std::result::Result<CachedWeatherDay, FetchError> {
    const ARCHIVE_BASE: &str = "https://archive-api.open-meteo.com/v1/archive";
    const FORECAST_BASE: &str = "https://api.open-meteo.com/v1/forecast";

    let days_ago = (Utc::now().date_naive() - date).num_days();
    let (primary, fallback) = if days_ago <= 5 {
        (FORECAST_BASE, (days_ago >= 1).then_some(ARCHIVE_BASE))
    } else {
        (ARCHIVE_BASE, None)
    };

    let primary_url = build_open_meteo_url(primary, lat, lon, date);
    match get_json(&primary_url, &[], timeout_secs).await {
        Ok(val) => {
            if let Ok(day) = parse_open_meteo(&val, date, "open_meteo", "Open-Meteo", Some("https://open-meteo.com/")) {
                if day_has_any_data(&day) {
                    return Ok(day);
                }
            }
            if let Some(fb) = fallback {
                let fb_url = build_open_meteo_url(fb, lat, lon, date);
                let fb_val = get_json(&fb_url, &[], timeout_secs).await?;
                return parse_open_meteo(
                    &fb_val,
                    date,
                    "open_meteo",
                    "Open-Meteo",
                    Some("https://open-meteo.com/"),
                );
            }
            Err(FetchError::Parse("Open-Meteo returned empty weather data".into()))
        }
        Err(e) => {
            if let Some(fb) = fallback {
                if !matches!(e, FetchError::Network(_) | FetchError::RateLimited) {
                    let fb_url = build_open_meteo_url(fb, lat, lon, date);
                    if let Ok(fb_val) = get_json(&fb_url, &[], timeout_secs).await {
                        if let Ok(day) = parse_open_meteo(
                            &fb_val,
                            date,
                            "open_meteo",
                            "Open-Meteo",
                            Some("https://open-meteo.com/"),
                        ) {
                            if day_has_any_data(&day) {
                                return Ok(day);
                            }
                        }
                    }
                }
            }
            Err(e)
        }
    }
}

fn parse_open_meteo(
    val: &Value,
    date: NaiveDate,
    provider: &str,
    source_label: &str,
    source_url: Option<&str>,
) -> std::result::Result<CachedWeatherDay, FetchError> {
    if val.get("error").and_then(Value::as_bool) == Some(true) {
        let reason = val
            .get("reason")
            .and_then(Value::as_str)
            .unwrap_or("Open-Meteo API error");
        return Err(FetchError::Upstream(reason.to_string()));
    }

    let timezone = val.get("timezone").and_then(Value::as_str).map(String::from);
    let mut daily = WeatherSample::default();

    if let Some(d) = val.get("daily").and_then(Value::as_object) {
        daily.wmo_code = first_u8(d.get("weather_code"));
        daily.temp_max_c = first_f64(d.get("temperature_2m_max"));
        daily.temp_min_c = first_f64(d.get("temperature_2m_min"));
        if let (Some(lo), Some(hi)) = (daily.temp_min_c, daily.temp_max_c) {
            daily.temp_c = Some(((lo + hi) * 5.0).round() / 10.0);
        }
        daily.precip_mm = first_f64(d.get("precipitation_sum"));
        daily.sunrise = first_str(d.get("sunrise")).and_then(|s| extract_hhmm(&s));
        daily.sunset = first_str(d.get("sunset")).and_then(|s| extract_hhmm(&s));
        if let Some(code) = daily.wmo_code {
            daily.icon = Some(wmo_to_icon(code, false).to_string());
        }
    }

    let mut hours: Vec<Option<WeatherSample>> = vec![None; 24];
    if let Some(h) = val.get("hourly").and_then(Value::as_object) {
        let times = h.get("time").and_then(Value::as_array);
        let temps = h.get("temperature_2m").and_then(Value::as_array);
        let feels = h.get("apparent_temperature").and_then(Value::as_array);
        let hums = h.get("relative_humidity_2m").and_then(Value::as_array);
        let precips = h.get("precipitation").and_then(Value::as_array);
        let codes = h.get("weather_code").and_then(Value::as_array);
        let winds = h.get("wind_speed_10m").and_then(Value::as_array);
        let clouds = h.get("cloud_cover").and_then(Value::as_array);
        let pressures = h
            .get("surface_pressure")
            .or_else(|| h.get("pressure_msl"))
            .and_then(Value::as_array);

        if let Some(times) = times {
            for (i, t) in times.iter().enumerate() {
                let Some(ts) = t.as_str() else { continue };
                let Some(hr) = extract_hour_from_iso(ts) else { continue };
                let is_night = is_night_hour(hr, daily.sunrise.as_deref(), daily.sunset.as_deref());
                let wmo_code = arr_u8(codes, i);
                let sample = WeatherSample {
                    icon: wmo_code.map(|c| wmo_to_icon(c, is_night).to_string()),
                    wmo_code,
                    condition: None,
                    temp_c: arr_f64(temps, i),
                    feels_like_c: arr_f64(feels, i),
                    temp_min_c: daily.temp_min_c,
                    temp_max_c: daily.temp_max_c,
                    humidity_pct: arr_f64(hums, i),
                    precip_mm: arr_f64(precips, i),
                    wind_kmh: arr_f64(winds, i),
                    cloud_cover_pct: arr_f64(clouds, i),
                    pressure_hpa: arr_f64(pressures, i),
                    sunrise: daily.sunrise.clone(),
                    sunset: daily.sunset.clone(),
                };
                if sample.has_data() {
                    hours[hr as usize] = Some(sample);
                }
            }
        }
    }

    let day = CachedWeatherDay {
        fetched_at: Utc::now().timestamp(),
        provider: provider.to_string(),
        source_label: source_label.to_string(),
        source_url: source_url.map(String::from),
        date: date.to_string(),
        timezone,
        daily,
        hours,
    };
    if !day_has_any_data(&day) {
        return Err(FetchError::Parse("No weather data in Open-Meteo payload".into()));
    }
    Ok(day)
}

// ---------------------------------------------------------------------------
// Visual Crossing (Timeline Weather API: free no-key mode or optional API key)
// ---------------------------------------------------------------------------

fn build_visual_crossing_url(
    lat: f64,
    lon: f64,
    date: NaiveDate,
    lang: &str,
    api_key: &str,
) -> String {
    let mut url = format!(
        "https://weather.visualcrossing.com/VisualCrossingWebServices/rest/services/timeline/{lat:.2},{lon:.2}/{date}\
         ?unitGroup=metric&include=days,hours&lang={lang}\
         &elements=datetime,tempmax,tempmin,temp,feelslike,humidity,precip,windspeed,pressure,cloudcover,conditions,icon,sunrise,sunset"
    );
    let key = api_key.trim();
    if !key.is_empty() {
        url.push_str("&key=");
        url.push_str(&percent_encode(key));
    }
    url
}

async fn fetch_visual_crossing(
    lat: f64,
    lon: f64,
    date: NaiveDate,
    lang: &str,
    api_key: &str,
    timeout_secs: u64,
) -> std::result::Result<CachedWeatherDay, FetchError> {
    if date.year() < 1970 {
        return Err(FetchError::Upstream("Visual Crossing supports dates from 1970 onward".into()));
    }
    let url = build_visual_crossing_url(lat, lon, date, lang, api_key);
    let headers = [("X-VC-AppId", "ShibaPix")];
    let val = get_json(&url, &headers, timeout_secs).await?;
    parse_visual_crossing(
        &val,
        date,
        "visual_crossing",
        "Visual Crossing Weather",
        Some("https://www.visualcrossing.com/"),
    )
}

fn parse_visual_crossing(
    val: &Value,
    date: NaiveDate,
    provider: &str,
    source_label: &str,
    source_url: Option<&str>,
) -> std::result::Result<CachedWeatherDay, FetchError> {
    let timezone = val.get("timezone").and_then(Value::as_str).map(String::from);
    let mut daily = WeatherSample::default();
    let mut hours: Vec<Option<WeatherSample>> = vec![None; 24];

    if let Some(day_obj) = val
        .get("days")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_object)
    {
        daily.sunrise = day_obj
            .get("sunrise")
            .and_then(Value::as_str)
            .and_then(extract_hhmm);
        daily.sunset = day_obj
            .get("sunset")
            .and_then(Value::as_str)
            .and_then(extract_hhmm);
        daily.temp_c = obj_f64(day_obj, "temp");
        daily.feels_like_c = obj_f64(day_obj, "feelslike");
        daily.temp_min_c = obj_f64(day_obj, "tempmin");
        daily.temp_max_c = obj_f64(day_obj, "tempmax");
        daily.humidity_pct = obj_f64(day_obj, "humidity");
        daily.precip_mm = obj_f64(day_obj, "precip");
        daily.wind_kmh = obj_f64(day_obj, "windspeed");
        daily.cloud_cover_pct = obj_f64(day_obj, "cloudcover");
        daily.pressure_hpa = obj_f64(day_obj, "pressure");
        daily.condition = obj_str(day_obj, "conditions");
        daily.icon = obj_str(day_obj, "icon").map(|s| normalize_vc_icon(&s, false).to_string());

        if let Some(hr_arr) = day_obj.get("hours").and_then(Value::as_array) {
            for item in hr_arr {
                let Some(hobj) = item.as_object() else { continue };
                let Some(dt_str) = hobj.get("datetime").and_then(Value::as_str) else {
                    continue;
                };
                let Some(hr) = extract_hour_from_hms(dt_str) else { continue };
                let is_night = is_night_hour(hr, daily.sunrise.as_deref(), daily.sunset.as_deref());
                let sample = WeatherSample {
                    icon: obj_str(hobj, "icon")
                        .map(|s| normalize_vc_icon(&s, is_night).to_string())
                        .or_else(|| daily.icon.clone()),
                    wmo_code: None,
                    condition: obj_str(hobj, "conditions"),
                    temp_c: obj_f64(hobj, "temp"),
                    feels_like_c: obj_f64(hobj, "feelslike"),
                    temp_min_c: daily.temp_min_c,
                    temp_max_c: daily.temp_max_c,
                    humidity_pct: obj_f64(hobj, "humidity"),
                    precip_mm: obj_f64(hobj, "precip"),
                    wind_kmh: obj_f64(hobj, "windspeed"),
                    cloud_cover_pct: obj_f64(hobj, "cloudcover"),
                    pressure_hpa: obj_f64(hobj, "pressure"),
                    sunrise: daily.sunrise.clone(),
                    sunset: daily.sunset.clone(),
                };
                if sample.has_data() {
                    hours[hr as usize] = Some(sample);
                }
            }
        }
    } else if let Some(cur) = val.get("currentConditions").and_then(Value::as_object) {
        daily.temp_c = obj_f64(cur, "temp");
        daily.feels_like_c = obj_f64(cur, "feelslike");
        daily.humidity_pct = obj_f64(cur, "humidity");
        daily.precip_mm = obj_f64(cur, "precip");
        daily.wind_kmh = obj_f64(cur, "windspeed");
        daily.cloud_cover_pct = obj_f64(cur, "cloudcover");
        daily.pressure_hpa = obj_f64(cur, "pressure");
        daily.condition = obj_str(cur, "conditions");
        daily.icon = obj_str(cur, "icon").map(|s| normalize_vc_icon(&s, false).to_string());
    }

    let day = CachedWeatherDay {
        fetched_at: Utc::now().timestamp(),
        provider: provider.to_string(),
        source_label: source_label.to_string(),
        source_url: source_url.map(String::from),
        date: date.to_string(),
        timezone,
        daily,
        hours,
    };
    if !day_has_any_data(&day) {
        return Err(FetchError::Parse("No weather data in Visual Crossing payload".into()));
    }
    Ok(day)
}

// ---------------------------------------------------------------------------
// Custom Weather Endpoint (template URL + auto/explicit JSON format detection)
// ---------------------------------------------------------------------------

pub(crate) fn render_custom_url(
    template: &str,
    lat: f64,
    lon: f64,
    date: NaiveDate,
    hour: u8,
    taken_at: i64,
    lang: &str,
    api_key: &str,
) -> String {
    template
        .replace("{lat}", &format!("{lat:.4}"))
        .replace("{lon}", &format!("{lon:.4}"))
        .replace("{date}", &date.to_string())
        .replace("{hour}", &format!("{hour:02}"))
        .replace("{timestamp}", &taken_at.to_string())
        .replace("{lang}", lang)
        .replace("{key}", &percent_encode(api_key.trim()))
}

async fn fetch_custom(
    config: &WeatherConfig,
    lat: f64,
    lon: f64,
    date: NaiveDate,
    hour: u8,
    taken_at: i64,
    lang: &str,
    timeout_secs: u64,
) -> std::result::Result<CachedWeatherDay, FetchError> {
    let url = render_custom_url(
        &config.custom_url,
        lat,
        lon,
        date,
        hour,
        taken_at,
        lang,
        &config.api_key,
    );
    let mut headers: Vec<(&str, &str)> = Vec::new();
    if !config.custom_header_name.is_empty() {
        headers.push((
            config.custom_header_name.as_str(),
            config.custom_header_value.as_str(),
        ));
    }
    let val = get_json(&url, &headers, timeout_secs).await?;
    let host = extract_url_host(&url).unwrap_or_else(|| "Custom API".to_string());

    parse_custom_payload(&val, config.custom_format, date, hour, &host)
}

fn parse_custom_payload(
    val: &Value,
    format: CustomWeatherFormat,
    date: NaiveDate,
    hour: u8,
    source_label: &str,
) -> std::result::Result<CachedWeatherDay, FetchError> {
    match format {
        CustomWeatherFormat::OpenMeteo => {
            parse_open_meteo(val, date, "custom", source_label, None)
        }
        CustomWeatherFormat::VisualCrossing => {
            parse_visual_crossing(val, date, "custom", source_label, None)
        }
        CustomWeatherFormat::SimpleJson => parse_simple_json(val, date, hour, source_label),
        CustomWeatherFormat::Auto => {
            // 1. Visual Crossing shape
            if val.get("days").and_then(Value::as_array).is_some()
                || val.get("currentConditions").and_then(Value::as_object).is_some()
            {
                if let Ok(day) = parse_visual_crossing(val, date, "custom", source_label, None) {
                    return Ok(day);
                }
            }
            // 2. Open-Meteo shape
            if val
                .get("hourly")
                .and_then(|h| h.get("time"))
                .and_then(Value::as_array)
                .is_some()
                || val
                    .get("daily")
                    .and_then(|d| d.get("time"))
                    .and_then(Value::as_array)
                    .is_some()
            {
                if let Ok(day) = parse_open_meteo(val, date, "custom", source_label, None) {
                    return Ok(day);
                }
            }
            // 3. Simple JSON / QWeather / OpenWeatherMap-like payload
            parse_simple_json(val, date, hour, source_label)
        }
    }
}

fn parse_simple_json(
    val: &Value,
    date: NaiveDate,
    hour: u8,
    source_label: &str,
) -> std::result::Result<CachedWeatherDay, FetchError> {
    let root = val
        .as_object()
        .ok_or_else(|| FetchError::Parse("Expected JSON object".into()))?;

    // Unwrap common container keys (`data`, `weather`, `current`, `now`, `result`) if top-level doesn't have temp.
    let target = if has_direct_weather_keys(root) {
        root
    } else if let Some(obj) = root
        .get("data")
        .or_else(|| root.get("now"))
        .or_else(|| root.get("current"))
        .or_else(|| root.get("result"))
        .and_then(|v| {
            v.as_object()
                .or_else(|| v.as_array().and_then(|a| a.first()).and_then(Value::as_object))
        })
    {
        obj
    } else {
        root
    };

    let main_obj = target.get("main").and_then(Value::as_object);
    let wind_obj = target.get("wind").and_then(Value::as_object);
    let owm_weather = target
        .get("weather")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_object);

    let mut temp_c = first_obj_f64(target, &["temp_c", "tempC", "temp", "temperature", "temperature_2m"])
        .or_else(|| main_obj.and_then(|m| obj_f64(m, "temp")));
    // Convert Kelvin if an OpenWeatherMap-style caller omitted `units=metric`
    if let Some(t) = temp_c {
        if t > 150.0 {
            temp_c = Some(((t - 273.15) * 10.0).round() / 10.0);
        }
    }
    let mut feels_like_c = first_obj_f64(
        target,
        &[
            "feels_like_c",
            "feels_like",
            "feelsLike",
            "feelslike",
            "apparent_temperature",
        ],
    )
    .or_else(|| main_obj.and_then(|m| obj_f64(m, "feels_like")));
    if let Some(t) = feels_like_c {
        if t > 150.0 {
            feels_like_c = Some(((t - 273.15) * 10.0).round() / 10.0);
        }
    }

    let temp_min_c = first_obj_f64(target, &["temp_min_c", "temp_min", "tempMin", "tempmin"])
        .or_else(|| main_obj.and_then(|m| obj_f64(m, "temp_min")));
    let temp_max_c = first_obj_f64(target, &["temp_max_c", "temp_max", "tempMax", "tempmax"])
        .or_else(|| main_obj.and_then(|m| obj_f64(m, "temp_max")));

    let humidity_pct = first_obj_f64(target, &["humidity_pct", "humidity", "relative_humidity_2m"])
        .or_else(|| main_obj.and_then(|m| obj_f64(m, "humidity")));
    let precip_mm = first_obj_f64(target, &["precip_mm", "precip", "precipitation"]);
    let wind_kmh = first_obj_f64(
        target,
        &["wind_kmh", "windKmh", "wind_speed", "windSpeed", "windspeed"],
    )
    .or_else(|| wind_obj.and_then(|w| obj_f64(w, "speed")).map(|ms| (ms * 36.0).round() / 10.0));
    let cloud_cover_pct = first_obj_f64(target, &["cloud_cover_pct", "cloud_cover", "cloudcover", "clouds"]);
    let pressure_hpa = first_obj_f64(target, &["pressure_hpa", "pressure", "surface_pressure"])
        .or_else(|| main_obj.and_then(|m| obj_f64(m, "pressure")));

    let wmo_code = first_obj_f64(target, &["wmo_code", "weather_code", "weatherCode"])
        .and_then(|v| (0.0..=99.0).contains(&v).then_some(v.round() as u8));
    let condition = first_obj_str(target, &["condition", "conditions", "text", "weather", "description"])
        .or_else(|| owm_weather.and_then(|w| obj_str(w, "description").or_else(|| obj_str(w, "main"))));
    let sunrise = first_obj_str(target, &["sunrise"]).and_then(|s| extract_hhmm(&s));
    let sunset = first_obj_str(target, &["sunset"]).and_then(|s| extract_hhmm(&s));

    let is_night = is_night_hour(hour, sunrise.as_deref(), sunset.as_deref());
    let icon = first_obj_str(target, &["icon"])
        .map(|s| normalize_vc_icon(&s, is_night).to_string())
        .or_else(|| wmo_code.map(|c| wmo_to_icon(c, is_night).to_string()))
        .or_else(|| condition.as_deref().map(|c| infer_icon_from_text(c, is_night).to_string()));

    let sample = WeatherSample {
        icon,
        wmo_code,
        condition,
        temp_c,
        feels_like_c,
        temp_min_c,
        temp_max_c,
        humidity_pct,
        precip_mm,
        wind_kmh,
        cloud_cover_pct,
        pressure_hpa,
        sunrise,
        sunset,
    };

    // Also support QWeather-style `hourly: [{ fxTime, temp, text, humidity, windSpeed, precip }]`
    let mut hours: Vec<Option<WeatherSample>> = vec![None; 24];
    if let Some(arr) = target.get("hourly").and_then(Value::as_array) {
        for item in arr {
            let Some(hobj) = item.as_object() else { continue };
            let hr = first_obj_str(hobj, &["fxTime", "time", "datetime"])
                .and_then(|s| extract_hour_from_iso(&s).or_else(|| extract_hour_from_hms(&s)))
                .or_else(|| obj_f64(hobj, "hour").map(|h| (h.round() as i64).clamp(0, 23) as u8));
            let Some(hr) = hr else { continue };
            let night = is_night_hour(hr, sample.sunrise.as_deref(), sample.sunset.as_deref());
            let hc = first_obj_str(hobj, &["condition", "conditions", "text", "description"]);
            let hwmo = first_obj_f64(hobj, &["wmo_code", "weather_code"])
                .and_then(|v| (0.0..=99.0).contains(&v).then_some(v.round() as u8));
            let hsample = WeatherSample {
                icon: first_obj_str(hobj, &["icon"])
                    .map(|s| normalize_vc_icon(&s, night).to_string())
                    .or_else(|| hwmo.map(|c| wmo_to_icon(c, night).to_string()))
                    .or_else(|| hc.as_deref().map(|t| infer_icon_from_text(t, night).to_string())),
                wmo_code: hwmo,
                condition: hc,
                temp_c: first_obj_f64(hobj, &["temp_c", "temp", "temperature"]),
                feels_like_c: first_obj_f64(hobj, &["feels_like_c", "feels_like", "feelsLike", "feelslike"]),
                temp_min_c: sample.temp_min_c,
                temp_max_c: sample.temp_max_c,
                humidity_pct: first_obj_f64(hobj, &["humidity_pct", "humidity"]),
                precip_mm: first_obj_f64(hobj, &["precip_mm", "precip", "precipitation"]),
                wind_kmh: first_obj_f64(hobj, &["wind_kmh", "wind_speed", "windSpeed", "windspeed"]),
                cloud_cover_pct: first_obj_f64(hobj, &["cloud_cover_pct", "cloud_cover", "cloud"]),
                pressure_hpa: first_obj_f64(hobj, &["pressure_hpa", "pressure"]),
                sunrise: sample.sunrise.clone(),
                sunset: sample.sunset.clone(),
            };
            if hsample.has_data() {
                hours[hr as usize] = Some(hsample);
            }
        }
    }

    if hours.iter().all(Option::is_none) && sample.has_data() {
        hours[(hour as usize).min(23)] = Some(sample.clone());
    }

    let day = CachedWeatherDay {
        fetched_at: Utc::now().timestamp(),
        provider: "custom".to_string(),
        source_label: source_label.to_string(),
        source_url: None,
        date: date.to_string(),
        timezone: first_obj_str(root, &["timezone"]),
        daily: sample,
        hours,
    };
    if !day_has_any_data(&day) {
        return Err(FetchError::Parse(
            "No recognized weather fields (expected temp/condition/wmo_code, Open-Meteo, or Visual Crossing JSON)".into(),
        ));
    }
    Ok(day)
}

fn has_direct_weather_keys(obj: &serde_json::Map<String, Value>) -> bool {
    [
        "temp_c",
        "tempC",
        "temp",
        "temperature",
        "condition",
        "conditions",
        "wmo_code",
        "weather_code",
        "main",
        "hourly",
    ]
    .iter()
    .any(|k| obj.contains_key(*k))
}

fn day_has_any_data(day: &CachedWeatherDay) -> bool {
    day.daily.has_data() || day.hours.iter().any(|h| h.as_ref().is_some_and(WeatherSample::has_data))
}

// ---------------------------------------------------------------------------
// Normalization & Parsing Helpers
// ---------------------------------------------------------------------------

fn wmo_to_icon(code: u8, is_night: bool) -> &'static str {
    match code {
        0 => {
            if is_night {
                "clear-night"
            } else {
                "clear-day"
            }
        }
        1 | 2 => {
            if is_night {
                "partly-cloudy-night"
            } else {
                "partly-cloudy-day"
            }
        }
        3 => "cloudy",
        45 | 48 => "fog",
        51 | 53 | 55 | 56 | 57 => "drizzle",
        61 | 63 | 65 | 80 | 81 | 82 => "rain",
        66 | 67 => "sleet",
        71 | 73 | 75 | 77 | 85 | 86 => "snow",
        95 | 96 | 99 => "thunder",
        _ => "cloudy",
    }
}

fn normalize_vc_icon(raw: &str, is_night: bool) -> &'static str {
    match raw.trim().to_ascii_lowercase().as_str() {
        "clear-day" | "sunny" | "clear" => {
            if is_night && raw.eq_ignore_ascii_case("clear") {
                "clear-night"
            } else {
                "clear-day"
            }
        }
        "clear-night" => "clear-night",
        "partly-cloudy-day" => "partly-cloudy-day",
        "partly-cloudy-night" => "partly-cloudy-night",
        "partly-cloudy" => {
            if is_night {
                "partly-cloudy-night"
            } else {
                "partly-cloudy-day"
            }
        }
        "cloudy" | "overcast" => "cloudy",
        "fog" | "mist" | "haze" => "fog",
        "wind" | "windy" => "wind",
        "drizzle" => "drizzle",
        "rain" | "showers-day" | "showers-night" | "rain-snow-showers-day" | "rain-snow-showers-night" => "rain",
        "sleet" | "rain-snow" | "hail" => "sleet",
        "snow" | "snow-showers-day" | "snow-showers-night" => "snow",
        "thunder" | "thunder-rain" | "thunder-showers-day" | "thunder-showers-night" => "thunder",
        other => infer_icon_from_text(other, is_night),
    }
}

fn infer_icon_from_text(text: &str, is_night: bool) -> &'static str {
    let lower = text.to_ascii_lowercase();
    if lower.contains("thunder") || lower.contains("storm") || text.contains('雷') {
        "thunder"
    } else if lower.contains("sleet") || text.contains("雨夹雪") || text.contains("冻雨") {
        "sleet"
    } else if lower.contains("snow") || text.contains('雪') {
        "snow"
    } else if lower.contains("drizzle") || text.contains("毛毛雨") || text.contains("微雨") {
        "drizzle"
    } else if lower.contains("rain") || lower.contains("shower") || text.contains('雨') {
        "rain"
    } else if lower.contains("fog") || lower.contains("mist") || lower.contains("haze") || text.contains('雾') || text.contains('霾') {
        "fog"
    } else if lower.contains("overcast") || text.contains('阴') {
        "cloudy"
    } else if lower.contains("partly") || lower.contains("cloud") || text.contains("多云") || text.contains('云') {
        if is_night {
            "partly-cloudy-night"
        } else {
            "partly-cloudy-day"
        }
    } else if lower.contains("wind") || text.contains('风') {
        "wind"
    } else if is_night {
        "clear-night"
    } else {
        "clear-day"
    }
}

fn is_night_hour(hour: u8, sunrise: Option<&str>, sunset: Option<&str>) -> bool {
    let sr = sunrise
        .and_then(extract_hour_from_hms)
        .unwrap_or(6);
    let ss = sunset
        .and_then(extract_hour_from_hms)
        .unwrap_or(19);
    hour < sr || hour >= ss
}

fn extract_hhmm(raw: &str) -> Option<String> {
    let time_part = raw.split('T').nth(1).unwrap_or(raw);
    let mut parts = time_part.split(':');
    let h = parts.next()?.trim();
    let m = parts.next()?.trim();
    if h.len() >= 2 && m.len() >= 2 && h[..2].bytes().all(|b| b.is_ascii_digit()) && m[..2].bytes().all(|b| b.is_ascii_digit()) {
        Some(format!("{}:{}", &h[..2], &m[..2]))
    } else {
        None
    }
}

fn extract_hour_from_iso(raw: &str) -> Option<u8> {
    let time_part = raw.split('T').nth(1)?;
    extract_hour_from_hms(time_part)
}

fn extract_hour_from_hms(raw: &str) -> Option<u8> {
    let hh = raw.split(':').next()?.trim();
    let h: u8 = hh.parse().ok()?;
    (h <= 23).then_some(h)
}

fn extract_url_host(url: &str) -> Option<String> {
    let after_scheme = url
        .split_once("://")
        .map(|(_, rest)| rest)?;
    let authority = after_scheme.split(['/', '?', '#']).next()?;
    let host_port = authority.rsplit('@').next()?;
    if host_port.starts_with('[') {
        let end = host_port.find(']')?;
        Some(host_port[1..end].to_string())
    } else {
        let host = host_port.split(':').next()?.trim();
        (!host.is_empty()).then(|| host.to_string())
    }
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn value_as_f64(v: &Value) -> Option<f64> {
    v.as_f64()
        .or_else(|| v.as_str().and_then(|s| s.trim().parse::<f64>().ok()))
        .filter(|x| x.is_finite())
}

fn obj_f64(obj: &serde_json::Map<String, Value>, key: &str) -> Option<f64> {
    obj.get(key).and_then(value_as_f64)
}

fn first_obj_f64(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<f64> {
    keys.iter().find_map(|k| obj_f64(obj, k))
}

fn obj_str(obj: &serde_json::Map<String, Value>, key: &str) -> Option<String> {
    obj.get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn first_obj_str(obj: &serde_json::Map<String, Value>, keys: &[&str]) -> Option<String> {
    keys.iter().find_map(|k| obj_str(obj, k))
}

fn arr_f64(arr: Option<&Vec<Value>>, idx: usize) -> Option<f64> {
    arr.and_then(|a| a.get(idx)).and_then(value_as_f64)
}

fn arr_u8(arr: Option<&Vec<Value>>, idx: usize) -> Option<u8> {
    arr_f64(arr, idx).and_then(|v| (0.0..=99.0).contains(&v).then_some(v.round() as u8))
}

fn first_f64(val: Option<&Value>) -> Option<f64> {
    val.and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(value_as_f64)
}

fn first_u8(val: Option<&Value>) -> Option<u8> {
    first_f64(val).and_then(|v| (0.0..=99.0).contains(&v).then_some(v.round() as u8))
}

fn first_str(val: Option<&Value>) -> Option<String> {
    val.and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_str)
        .map(String::from)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_open_meteo_hourly_and_daily() {
        let payload = json!({
            "timezone": "Asia/Shanghai",
            "hourly": {
                "time": ["2025-06-01T08:00", "2025-06-01T14:00", "2025-06-01T21:00"],
                "temperature_2m": [17.6, 19.1, 19.7],
                "apparent_temperature": [17.1, 19.5, 21.4],
                "relative_humidity_2m": [90, 91, 95],
                "precipitation": [2.7, 1.7, 0.6],
                "weather_code": [63, 61, 0],
                "wind_speed_10m": [17.6, 16.2, 10.7],
                "cloud_cover": [100, 100, 10],
                "surface_pressure": [1004.2, 1003.5, 1006.0]
            },
            "daily": {
                "time": ["2025-06-01"],
                "weather_code": [63],
                "temperature_2m_max": [20.4],
                "temperature_2m_min": [17.5],
                "precipitation_sum": [36.2],
                "sunrise": ["2025-06-01T04:51"],
                "sunset": ["2025-06-01T18:54"]
            }
        });
        let date = NaiveDate::from_ymd_opt(2025, 6, 1).unwrap();
        let day = parse_open_meteo(&payload, date, "open_meteo", "Open-Meteo", Some("https://open-meteo.com/")).unwrap();
        let w14 = materialize_weather(&day, 14, false).unwrap();
        assert!(w14.is_hourly);
        assert_eq!(w14.temp_c, Some(19.1));
        assert_eq!(w14.feels_like_c, Some(19.5));
        assert_eq!(w14.temp_min_c, Some(17.5));
        assert_eq!(w14.temp_max_c, Some(20.4));
        assert_eq!(w14.wmo_code, Some(61));
        assert_eq!(w14.icon, "rain");
        assert_eq!(w14.sunrise.as_deref(), Some("04:51"));
        assert_eq!(w14.sunset.as_deref(), Some("18:54"));

        let w21 = materialize_weather(&day, 21, true).unwrap();
        assert_eq!(w21.icon, "clear-night");
        assert!(w21.cached);
    }

    #[test]
    fn parses_visual_crossing_timeline_json() {
        let payload = json!({
            "timezone": "Asia/Shanghai",
            "days": [{
                "datetime": "2025-06-01",
                "tempmax": 20.0,
                "tempmin": 17.8,
                "temp": 19.0,
                "feelslike": 19.0,
                "humidity": 93.0,
                "precip": 27.9,
                "windspeed": 28.8,
                "pressure": 1004.0,
                "conditions": "雨, 部分多云",
                "icon": "rain",
                "sunrise": "04:51:12",
                "sunset": "18:54:03",
                "hours": [{
                    "datetime": "14:00:00",
                    "temp": 19.0,
                    "feelslike": 19.0,
                    "humidity": 94.15,
                    "precip": 6.7,
                    "windspeed": 22.1,
                    "conditions": "雨, 部分多云",
                    "icon": "rain"
                }]
            }]
        });
        let date = NaiveDate::from_ymd_opt(2025, 6, 1).unwrap();
        let day = parse_visual_crossing(
            &payload,
            date,
            "visual_crossing",
            "Visual Crossing Weather",
            Some("https://www.visualcrossing.com/"),
        )
        .unwrap();
        let w = materialize_weather(&day, 14, false).unwrap();
        assert!(w.is_hourly);
        assert_eq!(w.temp_c, Some(19.0));
        assert_eq!(w.condition.as_deref(), Some("雨, 部分多云"));
        assert_eq!(w.icon, "rain");
        assert_eq!(w.temp_min_c, Some(17.8));
        assert_eq!(w.temp_max_c, Some(20.0));
        assert_eq!(w.sunrise.as_deref(), Some("04:51"));
    }

    #[test]
    fn parses_custom_simple_json_and_auto_formats() {
        let date = NaiveDate::from_ymd_opt(2025, 6, 1).unwrap();
        let simple = json!({
            "temp": 23.4,
            "temp_min": 18.0,
            "temp_max": 27.5,
            "feels_like": 24.1,
            "humidity": 62,
            "wind_kmh": 11.2,
            "precip_mm": 0.0,
            "condition": "晴朗",
            "icon": "clear-day"
        });
        let day = parse_custom_payload(&simple, CustomWeatherFormat::Auto, date, 15, "my.weather.local").unwrap();
        let w = materialize_weather(&day, 15, false).unwrap();
        assert_eq!(w.temp_c, Some(23.4));
        assert_eq!(w.condition.as_deref(), Some("晴朗"));
        assert_eq!(w.icon, "clear-day");
        assert_eq!(w.source_label, "my.weather.local");

        // OpenWeatherMap-style Kelvin payload auto-converts to Celsius
        let owm = json!({
            "main": { "temp": 298.15, "feels_like": 299.15, "humidity": 55, "pressure": 1012 },
            "wind": { "speed": 3.5 },
            "weather": [{ "main": "Clouds", "description": "scattered clouds" }]
        });
        let day2 = parse_custom_payload(&owm, CustomWeatherFormat::Auto, date, 10, "api.example.com").unwrap();
        let w2 = materialize_weather(&day2, 10, false).unwrap();
        assert_eq!(w2.temp_c, Some(25.0));
        assert_eq!(w2.wind_kmh, Some(12.6));
        assert_eq!(w2.condition.as_deref(), Some("scattered clouds"));
        assert_eq!(w2.icon, "partly-cloudy-day");
    }

    #[test]
    fn renders_custom_url_templates_and_validates() {
        let date = NaiveDate::from_ymd_opt(2025, 6, 1).unwrap();
        let url = render_custom_url(
            "https://proxy.example.com/v1?lat={lat}&lon={lon}&date={date}&h={hour}&ts={timestamp}&lang={lang}&key={key}",
            31.23041,
            121.47372,
            date,
            9,
            1748739600,
            "zh",
            "a b+c",
        );
        assert_eq!(
            url,
            "https://proxy.example.com/v1?lat=31.2304&lon=121.4737&date=2025-06-01&h=09&ts=1748739600&lang=zh&key=a%20b%2Bc"
        );

        let bad = WeatherConfig {
            provider: WeatherProvider::Custom,
            custom_url: "file:///etc/passwd".into(),
            ..Default::default()
        };
        assert!(bad.validate().is_err());

        let good = WeatherConfig {
            provider: WeatherProvider::Custom,
            custom_url: "http://127.0.0.1:8787/weather?lat={lat}&lon={lon}".into(),
            ..Default::default()
        };
        assert!(good.validate().is_ok());
        assert!(good.custom_is_local_host());
    }

    #[tokio::test]
    async fn custom_endpoint_fetches_and_caches_locally() {
        use std::sync::Arc;
        use std::sync::atomic::{AtomicUsize, Ordering as AOrd};

        let hits = Arc::new(AtomicUsize::new(0));
        let hits_clone = Arc::clone(&hits);
        let app = axum::Router::new().fallback(move || {
            let h = Arc::clone(&hits_clone);
            async move {
                h.fetch_add(1, AOrd::SeqCst);
                axum::Json(json!({
                    "temp": 21.5,
                    "temp_min": 16.0,
                    "temp_max": 25.0,
                    "humidity": 70,
                    "wind_kmh": 14.0,
                    "condition": "多云",
                    "icon": "partly-cloudy-day"
                }))
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await });

        let dir = tempfile::tempdir().unwrap();
        let cfg = WeatherConfig {
            enabled: true,
            provider: WeatherProvider::Custom,
            custom_url: format!("http://{addr}/weather?lat={{lat}}&lon={{lon}}&date={{date}}"),
            custom_format: CustomWeatherFormat::Auto,
            ..Default::default()
        };
        let date = NaiveDate::from_ymd_opt(2025, 6, 1).unwrap();
        let key = make_cache_key(&cfg, 31.2304, 121.4737, date, 14, "zh");

        let day = fetch_day(&cfg, 31.2304, 121.4737, date, 14, 1_748_757_600, "zh", 6)
            .await
            .unwrap();
        write_cached_day(dir.path(), &key, &day);
        assert_eq!(hits.load(AOrd::SeqCst), 1);

        let cached = read_cached_day(dir.path(), &key, false).unwrap();
        let weather = materialize_weather(&cached, 14, true).unwrap();
        assert_eq!(weather.temp_c, Some(21.5));
        assert_eq!(weather.condition.as_deref(), Some("多云"));
        assert!(weather.cached);
        assert_eq!(hits.load(AOrd::SeqCst), 1);
    }

    #[tokio::test]
    async fn rpc_config_test_and_silent_offline_handling() {
        let app = axum::Router::new().fallback(|| async {
            axum::Json(json!({
                "temp": 18.8,
                "temp_min": 14.2,
                "temp_max": 22.1,
                "humidity": 78,
                "wind_kmh": 9.5,
                "condition": "微风晴",
                "icon": "clear-day"
            }))
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await });

        let tmp = tempfile::tempdir().unwrap();
        let core = Core::open(tmp.path().to_path_buf()).unwrap();

        // Default config loads cleanly
        let initial = core.rpc("weather.config_get", Value::Null).await.unwrap();
        assert_eq!(initial["enabled"], true);
        assert_eq!(initial["provider"], "open_meteo");

        // Configure custom endpoint and test via RPC
        let custom_cfg = json!({
            "enabled": true,
            "provider": "custom",
            "api_key": "",
            "custom_url": format!("http://{addr}/w?lat={{lat}}&lon={{lon}}&date={{date}}"),
            "custom_format": "auto",
            "custom_header_name": "",
            "custom_header_value": "",
            "unit": "c"
        });
        let saved = core.rpc("weather.config_set", custom_cfg.clone()).await.unwrap();
        assert_eq!(saved["provider"], "custom");

        let tested = core
            .rpc("weather.test", json!({ "config": custom_cfg, "lang": "zh" }))
            .await
            .unwrap();
        assert_eq!(tested["ok"], true);
        assert_eq!(tested["weather"]["temp_c"], 18.8);
        assert_eq!(tested["weather"]["condition"], "微风晴");

        // Unreachable custom endpoint returns ok: false on test, never panics
        let dead_cfg = json!({
            "enabled": true,
            "provider": "custom",
            "api_key": "",
            "custom_url": "http://127.0.0.1:1/unreachable",
            "custom_format": "auto",
            "custom_header_name": "",
            "custom_header_value": "",
            "unit": "c"
        });
        let failed = core
            .rpc("weather.test", json!({ "config": dead_cfg, "lang": "zh" }))
            .await
            .unwrap();
        assert_eq!(failed["ok"], false);
        assert!(failed["error"].as_str().is_some());

        // Missing media returns null cleanly (no error)
        let none_res = core
            .rpc("media.weather", json!({ "id": "nonexistent-id", "lang": "zh" }))
            .await
            .unwrap();
        assert!(none_res.is_null());
    }
}

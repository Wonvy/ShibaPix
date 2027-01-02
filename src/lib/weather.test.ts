import assert from "node:assert/strict";
import test from "node:test";
import {
  describeWmoCode,
  formatTemp,
  formatTempRange,
  isLocalCustomUrl,
  weatherConditionLabel,
} from "./weather.ts";

test("formats temperatures in Celsius and Fahrenheit without -0", () => {
  assert.equal(formatTemp(0, "c"), "0.0°C");
  assert.equal(formatTemp(-0.01, "c"), "0.0°C");
  assert.equal(formatTemp(20, "f"), "68.0°F");
  assert.equal(formatTempRange(17.5, 20.4, "c"), "18° ~ 20°");
  assert.equal(formatTempRange(0, 10, "f"), "32° ~ 50°");
  assert.equal(formatTempRange(null, 10, "c"), null);
});

test("resolves localized condition labels from direct text, WMO code, or icon fallback", () => {
  assert.equal(describeWmoCode(61, "zh"), "小雨");
  assert.equal(describeWmoCode(61, "en"), "Light rain");

  assert.equal(
    weatherConditionLabel(
      {
        provider: "visual_crossing",
        source_label: "Visual Crossing Weather",
        source_url: "https://www.visualcrossing.com/",
        icon: "rain",
        wmo_code: null,
        condition: "雨, 部分多云",
        temp_c: 19,
        feels_like_c: 19,
        temp_min_c: 17.8,
        temp_max_c: 20,
        humidity_pct: 93,
        precip_mm: 6.7,
        wind_kmh: 22.1,
        cloud_cover_pct: null,
        pressure_hpa: null,
        sunrise: "04:51",
        sunset: "18:54",
        date: "2025-06-01",
        hour: 14,
        is_hourly: true,
        timezone: "Asia/Shanghai",
        cached: false,
      },
      "zh",
    ),
    "雨, 部分多云",
  );

  assert.equal(
    weatherConditionLabel(
      {
        provider: "open_meteo",
        source_label: "Open-Meteo",
        source_url: "https://open-meteo.com/",
        icon: "clear-day",
        wmo_code: 0,
        condition: null,
        temp_c: 24,
        feels_like_c: 24,
        temp_min_c: 18,
        temp_max_c: 27,
        humidity_pct: 50,
        precip_mm: 0,
        wind_kmh: 8,
        cloud_cover_pct: 5,
        pressure_hpa: 1014,
        sunrise: "05:30",
        sunset: "18:40",
        date: "2025-06-01",
        hour: 10,
        is_hourly: true,
        timezone: "Asia/Shanghai",
        cached: false,
      },
      "en",
    ),
    "Clear sky",
  );
});

test("detects local custom weather endpoints", () => {
  assert.equal(isLocalCustomUrl("http://127.0.0.1:8787/weather?lat={lat}"), true);
  assert.equal(isLocalCustomUrl("http://localhost:3000/api"), true);
  assert.equal(isLocalCustomUrl("https://weather.example.com/api"), false);
});

import assert from "node:assert/strict";
import test from "node:test";
import type { PhotoWeather } from "./api.ts";
import { analyzePhotoAtmosphere, buildWeatherScene } from "./weatherVisual.ts";

function makeWeather(patch: Partial<PhotoWeather>): PhotoWeather {
  return {
    provider: "open_meteo",
    source_label: "Open-Meteo",
    source_url: "https://open-meteo.com/",
    icon: "clear-day",
    wmo_code: 0,
    condition: null,
    temp_c: 20,
    feels_like_c: 20,
    temp_min_c: 15,
    temp_max_c: 25,
    humidity_pct: 60,
    precip_mm: 0,
    wind_kmh: 10,
    cloud_cover_pct: 10,
    pressure_hpa: 1013,
    sunrise: "05:30",
    sunset: "18:45",
    date: "2025-06-01",
    hour: 14,
    is_hourly: true,
    timezone: "Asia/Shanghai",
    cached: false,
    ...patch,
  };
}

test("scales rain density and wind slant from real precipitation and wind telemetry", () => {
  const lightRain = buildWeatherScene(makeWeather({ icon: "rain", precip_mm: 0.4, wind_kmh: 6 }));
  const heavyRain = buildWeatherScene(makeWeather({ icon: "rain", precip_mm: 12.5, wind_kmh: 36 }));
  assert.equal(lightRain.kind, "rain");
  assert.ok(heavyRain.rainCount > lightRain.rainCount);
  assert.ok(heavyRain.windFactor > lightRain.windFactor);
  assert.equal(heavyRain.hasLightning, false);
});

test("enables lightning for thunder, mixed particles for sleet, and stars/sunbeams for clear skies", () => {
  const thunder = buildWeatherScene(makeWeather({ icon: "thunder", wmo_code: 95, precip_mm: 8 }));
  assert.equal(thunder.hasLightning, true);
  assert.ok(thunder.rainCount >= 140);

  const sleet = buildWeatherScene(makeWeather({ icon: "sleet", precip_mm: 2.5 }));
  assert.ok(sleet.rainCount > 0 && sleet.snowCount > 0);

  const clearDay = buildWeatherScene(makeWeather({ icon: "clear-day", hour: 11 }));
  assert.equal(clearDay.hasSunbeams, true);
  assert.equal(clearDay.starCount, 0);

  const clearNight = buildWeatherScene(makeWeather({ icon: "clear-night", hour: 22 }));
  assert.equal(clearNight.isNight, true);
  assert.ok(clearNight.starCount > 0);
  assert.equal(clearNight.hasShootingStars, true);

  const fog = buildWeatherScene(makeWeather({ icon: "fog" }));
  assert.ok(fog.fogBandCount >= 5);

  const wind = buildWeatherScene(makeWeather({ icon: "wind", wind_kmh: 40 }));
  assert.ok(wind.windStreakCount >= 12);
});

test("fuses Scene EV100, Exposure Bias, and photo color temperature into distinct weather renderings", () => {
  const rainy = makeWeather({ icon: "rain", precip_mm: 3.5, hour: 14 });

  // Bright daylight EV100 (>= 13) during rain -> golden sunshower with backlit sunbeams
  const sunshower = buildWeatherScene(rainy, {
    lightValue: 13.8,
    exposureBias: -0.3,
    colorPalette: "#d8a86a,#6e86a4,#f0d49c",
  });
  assert.equal(sunshower.atmosphere.isSunshower, true);
  assert.equal(sunshower.hasSunbeams, true);
  assert.equal(sunshower.atmosphere.profile, "golden");
  assert.ok(sunshower.palette.rainRgb[0] > sunshower.palette.rainRgb[2]);

  // Indoor daytime capture (EV 5.0) softens rain count and increases center clearance
  const outdoorRain = buildWeatherScene(rainy, { lightValue: 9.5 });
  const indoorRain = buildWeatherScene(rainy, { lightValue: 5.0 });
  assert.equal(indoorRain.atmosphere.isIndoorSoftened, true);
  assert.ok(indoorRain.rainCount < outdoorRain.rainCount);
  assert.ok(indoorRain.palette.centerClearance < outdoorRain.palette.centerClearance);

  // Night EV100 (< 2) switches clear-day dusk shot into starry nocturnal rendering
  const nightEv = buildWeatherScene(makeWeather({ icon: "clear-day", hour: 18 }), {
    lightValue: 1.2,
    exposureBias: -0.7,
    colorPalette: "#182442,#2c3f6e,#8ab2e0",
  });
  assert.equal(nightEv.isNight, true);
  assert.equal(nightEv.hasSunbeams, false);
  assert.ok(nightEv.starCount > 0);

  // Cloudy weather with bright EV 11.9 daylight breaks sunbeams through drifting clouds
  const brightCloudy = buildWeatherScene(makeWeather({ icon: "cloudy", hour: 13 }), {
    lightValue: 11.9,
    exposureBias: -0.3,
  });
  assert.equal(brightCloudy.atmosphere.lightTier, "daylight");
  assert.equal(brightCloudy.hasSunbeams, true);

  // Monochrome B&W photo keeps neutral silver weather with zero color clash
  const mono = buildWeatherScene(rainy, {
    colorPalette: "#1c1c1e,#555558,#9a9a9e,#d8d8dc",
  });
  assert.equal(mono.atmosphere.profile, "monochrome");
  assert.ok(Math.abs(mono.palette.rainRgb[0] - mono.palette.rainRgb[2]) <= 10);

  // Negative exposure bias boosts drama compared to airy positive bias
  const moody = buildWeatherScene(makeWeather({ icon: "clear-day" }), {
    lightValue: 11.9,
    exposureBias: -1.3,
  });
  const airy = buildWeatherScene(makeWeather({ icon: "clear-day" }), {
    lightValue: 11.9,
    exposureBias: 1.7,
  });
  assert.ok(moody.palette.sunStrength > airy.palette.sunStrength);

  // Dark neon city night photo catches vivid accent color
  const neon = analyzePhotoAtmosphere(makeWeather({ icon: "rain", hour: 21 }), {
    colorPalette: "#12101f,#c9288e,#211b3a,#0e2e4a",
    lightValue: 3.5,
  });
  assert.equal(neon.profile, "neon_night");
});

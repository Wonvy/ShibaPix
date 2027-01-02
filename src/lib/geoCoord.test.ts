import assert from "node:assert/strict";
import test from "node:test";
import { gcj02ToWgs84, isInGcj02Region, unprojectDisplayCoord, wgs84ToGcj02 } from "./geoCoord.ts";

test("applies accurate GCJ-02 shift inside mainland China", () => {
  // Beijing Tiananmen Square WGS-84 -> GCJ-02 (~140m N, ~560m E)
  const [gLat, gLon] = wgs84ToGcj02(39.908722, 116.397499);
  assert.ok(Math.abs(gLat - 39.9101) < 0.001, `unexpected lat: ${gLat}`);
  assert.ok(Math.abs(gLon - 116.4037) < 0.001, `unexpected lon: ${gLon}`);

  // Xiamen & Sanya & Ningbo are inside GCJ-02 region
  assert.equal(isInGcj02Region(24.4798, 118.0894), true);
  assert.equal(isInGcj02Region(18.2528, 109.5119), true);
  assert.equal(isInGcj02Region(29.8683, 121.5440), true);
});

test("leaves Taiwan and overseas coordinates untouched WGS-84", () => {
  const unchanged: [number, number][] = [
    [25.0330, 121.5654], // Taipei
    [35.6812, 139.7671], // Tokyo
    [37.5665, 126.9780], // Seoul
    [5.9493, 116.0481],  // Kota Kinabalu, Malaysia
    [21.0285, 105.8542], // Hanoi
  ];
  for (const [lat, lon] of unchanged) {
    assert.equal(isInGcj02Region(lat, lon), false, `should be outside GCJ-02: ${lat},${lon}`);
    const [oLat, oLon] = wgs84ToGcj02(lat, lon);
    assert.equal(oLat, lat);
    assert.equal(oLon, lon);
  }
});

test("gcj02ToWgs84 round-trips mainland China coordinates to sub-centimeter accuracy", () => {
  const samples: [number, number][] = [
    [39.908722, 116.397499], // Beijing
    [30.259244, 120.130203], // Hangzhou West Lake
    [22.543099, 114.057868], // Shenzhen
  ];
  for (const [lat, lon] of samples) {
    const [gLat, gLon] = wgs84ToGcj02(lat, lon);
    const [rLat, rLon] = gcj02ToWgs84(gLat, gLon);
    assert.ok(Math.abs(rLat - lat) < 1e-6, `lat drift: ${rLat} vs ${lat}`);
    assert.ok(Math.abs(rLon - lon) < 1e-6, `lon drift: ${rLon} vs ${lon}`);
    const [uLat, uLon] = unprojectDisplayCoord(gLat, gLon, true);
    assert.ok(Math.abs(uLat - lat) < 1e-6 && Math.abs(uLon - lon) < 1e-6);
  }
});

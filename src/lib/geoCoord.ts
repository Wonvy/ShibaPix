/**
 * WGS-84 <-> GCJ-02 coordinate conversion for China map tiles (AutoNavi / AMap).
 * Photo EXIF GPS is stored in standard WGS-84. When rendering on GCJ-02 tile layers,
 * mainland China / HK / Macau coordinates are projected to GCJ-02 so photo pins match
 * streets and buildings accurately; Taiwan and overseas coordinates remain untouched WGS-84.
 */

const PI = Math.PI;
const A = 6378245.0;
const EE = 0.00669342162296594323;

function transformLat(x: number, y: number): number {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * PI) + 40.0 * Math.sin((y / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * PI) + 320.0 * Math.sin((y * PI) / 30.0)) * 2.0) / 3.0;
  return ret;
}

function transformLon(x: number, y: number): number {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * PI) + 20.0 * Math.sin(2.0 * x * PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * PI) + 40.0 * Math.sin((x / 3.0) * PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * PI) + 300.0 * Math.sin((x / 30.0) * PI)) * 2.0) / 3.0;
  return ret;
}

/**
 * Returns true if the WGS-84 coordinate lies inside the region where Chinese tile providers
 * (AMap / AutoNavi) apply GCJ-02 offset (mainland China, Hainan, Hong Kong, Macau), while
 * excluding Taiwan, Japan, Korea, and Southeast Asia.
 */
export function isInGcj02Region(lat: number, lon: number): boolean {
  if (lat < 18.0 || lat > 53.56 || lon < 73.66 || lon > 135.05) return false;
  // Exclude Taiwan (AMap uses WGS-84 there)
  if (lat >= 21.5 && lat <= 25.6 && lon >= 119.9 && lon <= 122.5) return false;
  // Exclude South Korea, Jeju, Okinawa, and Japan
  if (lon > 124.4 && lat < 38.7) return false;
  if (lon > 130.7 && lat < 42.6) return false;
  // Exclude northern Vietnam / Laos / Myanmar south of Yunnan & west of Hainan
  if (lat < 21.3 && lon < 108.5) return false;
  // Exclude Philippines / open South China Sea east of Hainan
  if (lat < 21.5 && lon > 111.5) return false;
  return true;
}

function deltaGcj(lat: number, lon: number): [number, number] {
  const dLat = transformLat(lon - 105.0, lat - 35.0);
  const dLon = transformLon(lon - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * PI;
  let magic = Math.sin(radLat);
  magic = 1 - EE * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  return [
    (dLat * 180.0) / (((A * (1 - EE)) / (magic * sqrtMagic)) * PI),
    (dLon * 180.0) / ((A / sqrtMagic) * Math.cos(radLat) * PI),
  ];
}

/** Convert standard EXIF WGS-84 `(lat, lon)` to GCJ-02 for display on China map tiles. */
export function wgs84ToGcj02(lat: number, lon: number): [number, number] {
  if (!isInGcj02Region(lat, lon)) return [lat, lon];
  const [dLat, dLon] = deltaGcj(lat, lon);
  return [lat + dLat, lon + dLon];
}

/** Exact fixed-point inverse: convert GCJ-02 map click `(lat, lon)` back to standard EXIF WGS-84 (<0.01m error). */
export function gcj02ToWgs84(gcjLat: number, gcjLon: number): [number, number] {
  if (!isInGcj02Region(gcjLat, gcjLon)) return [gcjLat, gcjLon];
  let wLat = gcjLat;
  let wLon = gcjLon;
  for (let i = 0; i < 4; i++) {
    const [pLat, pLon] = wgs84ToGcj02(wLat, wLon);
    wLat += gcjLat - pLat;
    wLon += gcjLon - pLon;
  }
  return [wLat, wLon];
}

/** Project a WGS-84 coordinate for the active map CRS (`gcj02` vs `wgs84`). */
export function projectDisplayCoord(lat: number, lon: number, useGcj02: boolean): [number, number] {
  return useGcj02 ? wgs84ToGcj02(lat, lon) : [lat, lon];
}

/** Inverse-project a display map coordinate back into canonical WGS-84 for EXIF/SQLite storage. */
export function unprojectDisplayCoord(lat: number, lon: number, useGcj02: boolean): [number, number] {
  return useGcj02 ? gcj02ToWgs84(lat, lon) : [lat, lon];
}

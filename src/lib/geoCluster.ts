import type { GeoMediaPoint } from "./api";

export interface GeoCluster {
  id: string;
  lat: number;
  lon: number;
  cover: GeoMediaPoint;
  items: GeoMediaPoint[];
  bounds: { minLat: number; maxLat: number; minLon: number; maxLon: number };
}

/** Convert lat/lon to Web Mercator world pixel coordinates at a given zoom level. */
function project(lat: number, lon: number, zoom: number): [number, number] {
  const scale = 256 * 2 ** zoom;
  const x = ((lon + 180) / 360) * scale;
  const sinLat = Math.sin((Math.max(-85.0511, Math.min(85.0511, lat)) * Math.PI) / 180);
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;
  return [x, y];
}

/**
 * Fast zoom-aware spatial grid clustering for thousands of photo GPS pins.
 * Groups nearby markers within `cellPx` pixels so thumbnails never overlap into chaos.
 */
export function clusterGeoPoints(
  points: GeoMediaPoint[],
  zoom: number,
  cellPx = 56,
): GeoCluster[] {
  const buckets = new Map<string, GeoMediaPoint[]>();
  const z = Math.max(0, Math.min(20, Math.floor(zoom)));

  for (const pt of points) {
    const [px, py] = project(pt.gps_lat, pt.gps_lon, z);
    const gx = Math.floor(px / cellPx);
    const gy = Math.floor(py / cellPx);
    const key = `${gx}:${gy}`;
    let arr = buckets.get(key);
    if (!arr) {
      arr = [];
      buckets.set(key, arr);
    }
    arr.push(pt);
  }

  const clusters: GeoCluster[] = [];
  for (const [key, items] of buckets) {
    let sumLat = 0;
    let sumLon = 0;
    let minLat = 90;
    let maxLat = -90;
    let minLon = 180;
    let maxLon = -180;
    for (const it of items) {
      sumLat += it.gps_lat;
      sumLon += it.gps_lon;
      if (it.gps_lat < minLat) minLat = it.gps_lat;
      if (it.gps_lat > maxLat) maxLat = it.gps_lat;
      if (it.gps_lon < minLon) minLon = it.gps_lon;
      if (it.gps_lon > maxLon) maxLon = it.gps_lon;
    }
    clusters.push({
      id: `${z}:${key}`,
      lat: sumLat / items.length,
      lon: sumLon / items.length,
      cover: items[0]!,
      items,
      bounds: { minLat, maxLat, minLon, maxLon },
    });
  }

  return clusters;
}

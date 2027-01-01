import type { GeoMediaPoint } from "./api";
import { projectDisplayCoord } from "./geoCoord.ts";

export interface GeoCluster {
  id: string;
  /** Display latitude in the active map's CRS (GCJ-02 for China tiles, WGS-84 for global tiles). */
  lat: number;
  /** Display longitude in the active map's CRS. */
  lon: number;
  /** Original EXIF WGS-84 centroid latitude for accurate coordinate readout. */
  rawLat: number;
  /** Original EXIF WGS-84 centroid longitude for accurate coordinate readout. */
  rawLon: number;
  cover: GeoMediaPoint;
  items: GeoMediaPoint[];
  /** Bounding box in display CRS for accurate map.fitBounds(). */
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
 * Adaptive cluster radius in screen pixels: comfortably groups pins at world/city zoom,
 * then tightens progressively at neighborhood/street zoom so nearby locations separate accurately.
 */
export function clusterRadiusForZoom(zoom: number, baseRadiusPx = 56): number {
  const z = Math.floor(zoom);
  if (z >= 19) return Math.min(baseRadiusPx, 14);
  if (z === 18) return Math.min(baseRadiusPx, 22);
  if (z === 17) return Math.min(baseRadiusPx, 30);
  if (z === 16) return Math.min(baseRadiusPx, 40);
  if (z === 15) return Math.min(baseRadiusPx, 48);
  return baseRadiusPx;
}

interface InternalCluster {
  sumX: number;
  sumY: number;
  cx: number;
  cy: number;
  sumLat: number;
  sumLon: number;
  sumRawLat: number;
  sumRawLon: number;
  minLat: number;
  maxLat: number;
  minLon: number;
  maxLon: number;
  items: GeoMediaPoint[];
}

/**
 * O(N) radius-based spatial clustering (3x3 spatial-hash neighbor lookup).
 * Unlike rigid grid bucketing, nearby points across cell boundaries merge naturally,
 * and single/tight spots sit at their exact projected coordinates without grid shift.
 */
export function clusterGeoPoints(
  points: GeoMediaPoint[],
  zoom: number,
  baseRadiusPx = 56,
  useGcj02 = false,
): GeoCluster[] {
  if (points.length === 0) return [];
  const z = Math.max(0, Math.min(20, Math.floor(zoom)));
  const radius = clusterRadiusForZoom(z, baseRadiusPx);
  const r2 = radius * radius;
  const grid = new Map<string, number[]>();
  const internal: InternalCluster[] = [];

  for (const pt of points) {
    const [dLat, dLon] = projectDisplayCoord(pt.gps_lat, pt.gps_lon, useGcj02);
    const [px, py] = project(dLat, dLon, z);
    const gx = Math.floor(px / radius);
    const gy = Math.floor(py / radius);

    let bestIdx = -1;
    let bestD2 = r2;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const list = grid.get(`${gx + dx}:${gy + dy}`);
        if (!list) continue;
        for (const ci of list) {
          const c = internal[ci]!;
          const ddx = c.cx - px;
          const ddy = c.cy - py;
          const d2 = ddx * ddx + ddy * ddy;
          if (d2 <= bestD2) {
            bestD2 = d2;
            bestIdx = ci;
          }
        }
      }
    }

    if (bestIdx >= 0) {
      const c = internal[bestIdx]!;
      c.items.push(pt);
      const n = c.items.length;
      c.sumX += px;
      c.sumY += py;
      c.cx = c.sumX / n;
      c.cy = c.sumY / n;
      c.sumLat += dLat;
      c.sumLon += dLon;
      c.sumRawLat += pt.gps_lat;
      c.sumRawLon += pt.gps_lon;
      if (dLat < c.minLat) c.minLat = dLat;
      if (dLat > c.maxLat) c.maxLat = dLat;
      if (dLon < c.minLon) c.minLon = dLon;
      if (dLon > c.maxLon) c.maxLon = dLon;
    } else {
      const ci = internal.length;
      internal.push({
        sumX: px,
        sumY: py,
        cx: px,
        cy: py,
        sumLat: dLat,
        sumLon: dLon,
        sumRawLat: pt.gps_lat,
        sumRawLon: pt.gps_lon,
        minLat: dLat,
        maxLat: dLat,
        minLon: dLon,
        maxLon: dLon,
        items: [pt],
      });
      const cellKey = `${gx}:${gy}`;
      let list = grid.get(cellKey);
      if (!list) {
        list = [];
        grid.set(cellKey, list);
      }
      list.push(ci);
    }
  }

  const out: GeoCluster[] = new Array(internal.length);
  for (let i = 0; i < internal.length; i++) {
    const c = internal[i]!;
    const n = c.items.length;
    const cover = c.items.find((x) => x.media_type !== "audio") ?? c.items[0]!;
    const lat = n === 1 ? c.minLat : c.sumLat / n;
    const lon = n === 1 ? c.minLon : c.sumLon / n;
    const rawLat = n === 1 ? cover.gps_lat : c.sumRawLat / n;
    const rawLon = n === 1 ? cover.gps_lon : c.sumRawLon / n;
    out[i] = {
      // Stable key across pans so Leaflet reconciles markers in place without DOM churn.
      id: `${z}:${useGcj02 ? "g" : "w"}:${cover.id}:${n}`,
      lat,
      lon,
      rawLat,
      rawLon,
      cover,
      items: c.items,
      bounds: { minLat: c.minLat, maxLat: c.maxLat, minLon: c.minLon, maxLon: c.maxLon },
    };
  }

  return out;
}

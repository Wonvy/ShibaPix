import assert from "node:assert/strict";
import test from "node:test";
import type { GeoMediaPoint } from "./api.ts";
import { clusterGeoPoints } from "./geoCluster.ts";

const makePt = (id: string, lat: number, lon: number): GeoMediaPoint => ({
  id,
  file_name: `${id}.jpg`,
  media_type: "image",
  taken_at: 1700000000,
  gps_lat: lat,
  gps_lon: lon,
  width: 4000,
  height: 3000,
  is_favorite: false,
});

test("clusters nearby points at low zoom and separates them at high zoom", () => {
  const pts = [
    makePt("a", 35.6812, 139.7671), // Tokyo Station
    makePt("b", 35.6895, 139.6917), // Shinjuku (~7km away)
    makePt("c", 31.2304, 121.4737), // Shanghai
  ];

  const worldClusters = clusterGeoPoints(pts, 4);
  assert.equal(worldClusters.length, 2);
  const tokyo = worldClusters.find((c) => c.items.length === 2);
  assert.ok(tokyo);

  const cityClusters = clusterGeoPoints(pts, 13);
  assert.equal(cityClusters.length, 3);
});

test("projects mainland China pins to GCJ-02 while keeping raw WGS-84 readout", () => {
  const pts = [makePt("xm", 24.4798, 118.0894)];
  const [c] = clusterGeoPoints(pts, 16, 56, true);
  assert.ok(c);
  assert.equal(c.rawLat, 24.4798);
  assert.equal(c.rawLon, 118.0894);
  assert.notEqual(c.lat, 24.4798);
  assert.notEqual(c.lon, 118.0894);
});

test("separates nearby street-level spots at zoom 18-19", () => {
  // Two points ~60 meters apart
  const pts = [
    makePt("p1", 24.4798, 118.0894),
    makePt("p2", 24.48035, 118.0894),
  ];
  assert.equal(clusterGeoPoints(pts, 15).length, 1);
  assert.equal(clusterGeoPoints(pts, 19).length, 2);
});

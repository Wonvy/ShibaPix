"use strict";

/**
 * ShibaPix Phone Access — Interactive Footprint Map & Animated Trail Engine.
 * Zero external dependencies, strict CSP-compliant (`'self'`), using cached desktop map tiles
 * via `/map/{provider}/{z}/{x}/{y}` and geotagged library items via `/api/geo`.
 */
(function initShibaLanMap(global) {
  const PI = Math.PI;
  const EARTH_A = 6378245.0;
  const EARTH_EE = 0.00669342162296594323;
  const EARTH_R_KM = 6371.0088;
  const DEG2RAD = PI / 180;
  const MIN_SPEED = 0.5;
  const MAX_SPEED = 64;
  const INITIAL_DWELL_MS = 280;
  const ARRIVAL_DWELL_MS = 340;

  // Compact `/api/geo` row indices
  const G_ID = 0, G_NAME = 1, G_KIND = 2, G_TAKEN = 3, G_LAT = 4, G_LON = 5, G_LOC = 6, G_W = 7, G_H = 8, G_FAV = 9;

  // ------------------------------------------------------------------ GCJ-02 / WGS-84 projection
  function transformLat(x, y) {
    let r = -100 + 2 * x + 3 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
    r += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
    r += ((20 * Math.sin(y * PI) + 40 * Math.sin((y / 3) * PI)) * 2) / 3;
    r += ((160 * Math.sin((y / 12) * PI) + 320 * Math.sin((y * PI) / 30)) * 2) / 3;
    return r;
  }
  function transformLon(x, y) {
    let r = 300 + x + 2 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
    r += ((20 * Math.sin(6 * x * PI) + 20 * Math.sin(2 * x * PI)) * 2) / 3;
    r += ((20 * Math.sin(x * PI) + 40 * Math.sin((x / 3) * PI)) * 2) / 3;
    r += ((150 * Math.sin((x / 12) * PI) + 300 * Math.sin((x / 30) * PI)) * 2) / 3;
    return r;
  }
  function isInGcj02Region(lat, lon) {
    if (lat < 18.0 || lat > 53.56 || lon < 73.66 || lon > 135.05) return false;
    if (lat >= 21.5 && lat <= 25.6 && lon >= 119.9 && lon <= 122.5) return false;
    if (lon > 124.4 && lat < 38.7) return false;
    if (lon > 130.7 && lat < 42.6) return false;
    if (lat < 21.3 && lon < 108.5) return false;
    if (lat < 21.5 && lon > 111.5) return false;
    return true;
  }
  function projectCoord(lat, lon, useGcj02) {
    if (!useGcj02 || !isInGcj02Region(lat, lon)) return [lat, lon];
    const dLat = transformLat(lon - 105, lat - 35);
    const dLon = transformLon(lon - 105, lat - 35);
    const rad = lat * DEG2RAD;
    let m = Math.sin(rad);
    m = 1 - EARTH_EE * m * m;
    const sm = Math.sqrt(m);
    return [
      lat + (dLat * 180) / (((EARTH_A * (1 - EARTH_EE)) / (m * sm)) * PI),
      lon + (dLon * 180) / ((EARTH_A / sm) * Math.cos(rad) * PI),
    ];
  }

  // ------------------------------------------------------------------ Web Mercator math
  function clampLat(lat) { return Math.max(-85.05112878, Math.min(85.05112878, lat)); }
  function lonToX(lon, z) { return ((lon + 180) / 360) * 256 * Math.pow(2, z); }
  function latToY(lat, z) {
    const r = clampLat(lat) * DEG2RAD;
    return ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / PI) / 2) * 256 * Math.pow(2, z);
  }
  function xToLon(x, z) { return (x / (256 * Math.pow(2, z))) * 360 - 180; }
  function yToLat(y, z) {
    const n = PI - (2 * PI * y) / (256 * Math.pow(2, z));
    return (180 / PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));
  }

  function haversineKm(lat1, lon1, lat2, lon2) {
    const dLat = (lat2 - lat1) * DEG2RAD;
    const dLon = (lon2 - lon1) * DEG2RAD;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * DEG2RAD) * Math.cos(lat2 * DEG2RAD) * Math.sin(dLon / 2) ** 2;
    return 2 * EARTH_R_KM * Math.asin(Math.min(1, Math.sqrt(a)));
  }

  function easeInOutCubic(t) {
    const x = Math.max(0, Math.min(1, t));
    return x < 0.5 ? 4 * x * x * x : 1 - ((-2 * x + 2) ** 3) / 2;
  }
  function easeOutCubic(t) {
    const x = Math.max(0, Math.min(1, t));
    return 1 - (1 - x) ** 3;
  }

  function speedFromSlider(pos) {
    const t = Math.max(0, Math.min(1, pos));
    const raw = MIN_SPEED * Math.pow(MAX_SPEED / MIN_SPEED, t);
    if (raw < 2) return Math.round(raw * 10) / 10;
    if (raw < 10) return Math.round(raw * 2) / 2;
    return Math.min(MAX_SPEED, Math.round(raw));
  }
  function sliderFromSpeed(speed) {
    const c = Math.max(MIN_SPEED, Math.min(MAX_SPEED, speed));
    return Math.log(c / MIN_SPEED) / Math.log(MAX_SPEED / MIN_SPEED);
  }
  function formatSpeed(speed) {
    const r = speed < 10 ? Math.round(speed * 10) / 10 : Math.round(speed);
    return `${Number.isInteger(r) ? r.toFixed(0) : r.toFixed(1)}×`;
  }
  function formatKm(km) {
    if (km >= 10000) return `${(km / 1000).toFixed(1)}k km`;
    if (km >= 100) return `${Math.round(km).toLocaleString()} km`;
    return `${km.toFixed(1)} km`;
  }

  function shortPlaceName(loc, zh) {
    if (!loc) return "";
    const parts = String(loc).split("|").map((s) => s.trim());
    const text = zh ? parts[0] : (parts[1] || parts[0]);
    if (!text) return "";
    if (zh) {
      const segs = text.split("·").map((s) => s.trim()).filter(Boolean);
      const city = segs[segs.length - 1] || text;
      return city.replace(/(市|省|自治区|特别行政区)$/, "") || city;
    }
    return text.split(",")[0].trim() || text;
  }

  function countryOfLocation(loc, zh) {
    if (!loc) return "";
    const parts = String(loc).split("|").map((s) => s.trim());
    if (zh) {
      const segs = (parts[0] || "").split("·").map((s) => s.trim()).filter(Boolean);
      return segs[0] || "";
    }
    const segs = (parts[1] || parts[0] || "").split(",").map((s) => s.trim()).filter(Boolean);
    return segs[segs.length - 1] || "";
  }

  // ------------------------------------------------------------------ Trajectory Builder
  function buildTrajectory(points, useGcj02, zh) {
    if (!points.length) {
      return { stops: [], legs: [], corridors: [], maxPasses: 1, totalKm: 0, startTime: 0, endTime: 0, legEndMs: [], totalMs: 0 };
    }
    const sorted = points.slice().sort((a, b) => a[G_TAKEN] - b[G_TAKEN]);
    const stopRadiusKm = 18;
    const rawStops = [];

    for (const pt of sorted) {
      const [dLat, dLon] = projectCoord(pt[G_LAT], pt[G_LON], useGcj02);
      const last = rawStops[rawStops.length - 1];
      const ptCity = shortPlaceName(pt[G_LOC], zh);
      const sameStop =
        last &&
        (haversineKm(last.rawLat, last.rawLon, pt[G_LAT], pt[G_LON]) <= stopRadiusKm ||
          (ptCity && last.city && ptCity === last.city && haversineKm(last.rawLat, last.rawLon, pt[G_LAT], pt[G_LON]) <= 55));

      if (sameStop) {
        const n = last.items.length;
        last.rawLat = (last.rawLat * n + pt[G_LAT]) / (n + 1);
        last.rawLon = (last.rawLon * n + pt[G_LON]) / (n + 1);
        last.lat = (last.lat * n + dLat) / (n + 1);
        last.lon = (last.lon * n + dLon) / (n + 1);
        last.lastTakenAt = Math.max(last.lastTakenAt, pt[G_TAKEN]);
        if (!last.loc && pt[G_LOC]) { last.loc = pt[G_LOC]; last.city = ptCity; }
        if (pt[G_FAV] && !last.cover[G_FAV]) last.cover = pt;
        last.items.push(pt);
      } else {
        rawStops.push({
          index: rawStops.length,
          lat: dLat,
          lon: dLon,
          rawLat: pt[G_LAT],
          rawLon: pt[G_LON],
          firstTakenAt: pt[G_TAKEN],
          lastTakenAt: pt[G_TAKEN],
          cover: pt,
          items: [pt],
          loc: pt[G_LOC] || null,
          city: ptCity,
          placeId: -1,
          visitNumber: 1,
        });
      }
    }

    // Assign spatial place hubs so revisiting the same city increments visitNumber & merges corridors
    const hubs = [];
    for (const st of rawStops) {
      let hub = null;
      for (const h of hubs) {
        if (
          (st.city && h.city && st.city === h.city && haversineKm(st.rawLat, st.rawLon, h.rawLat, h.rawLon) <= 65) ||
          haversineKm(st.rawLat, st.rawLon, h.rawLat, h.rawLon) <= 22
        ) {
          hub = h;
          break;
        }
      }
      if (!hub) {
        hub = { id: hubs.length, lat: st.lat, lon: st.lon, rawLat: st.rawLat, rawLon: st.rawLon, loc: st.loc, city: st.city, visits: 0 };
        hubs.push(hub);
      }
      hub.visits++;
      st.placeId = hub.id;
      st.visitNumber = hub.visits;
      if (!st.loc && hub.loc) { st.loc = hub.loc; st.city = hub.city; }
    }

    const corridorMap = new Map();
    const corridors = [];
    const legs = [];
    let totalKm = 0;

    for (let i = 0; i + 1 < rawStops.length; i++) {
      const a = rawStops[i], b = rawStops[i + 1];
      const distKm = haversineKm(a.rawLat, a.rawLon, b.rawLat, b.rawLon);
      totalKm += distKm;
      const pA = Math.min(a.placeId, b.placeId);
      const pB = Math.max(a.placeId, b.placeId);
      const key = `${pA}:${pB}`;
      let corr = corridorMap.get(key);
      if (!corr) {
        const hA = hubs[pA], hB = hubs[pB];
        corr = { id: corridors.length, startLat: hA.lat, startLon: hA.lon, endLat: hB.lat, endLon: hB.lon, distKm, totalPasses: 0 };
        corridorMap.set(key, corr);
        corridors.push(corr);
      }
      corr.totalPasses++;
      const travelMs = Math.round(Math.max(260, Math.min(720, 260 + Math.log10(distKm + 1) * 145)));
      legs.push({
        index: legs.length,
        fromIndex: i,
        toIndex: i + 1,
        fromLat: a.lat,
        fromLon: a.lon,
        toLat: b.lat,
        toLon: b.lon,
        distKm,
        departedAt: a.lastTakenAt,
        arrivedAt: b.firstTakenAt,
        corridorId: corr.id,
        passIndex: corr.totalPasses,
        travelMs,
        dwellMs: ARRIVAL_DWELL_MS,
      });
    }

    let maxPasses = 1;
    for (const c of corridors) if (c.totalPasses > maxPasses) maxPasses = c.totalPasses;

    let acc = INITIAL_DWELL_MS;
    const legEndMs = [];
    for (const leg of legs) {
      acc += leg.travelMs + leg.dwellMs;
      legEndMs.push(acc);
    }

    return {
      stops: rawStops,
      legs,
      corridors,
      maxPasses,
      totalKm,
      startTime: sorted[0][G_TAKEN],
      endTime: sorted[sorted.length - 1][G_TAKEN],
      legEndMs,
      totalMs: acc,
    };
  }

  function sampleTrail(traj, timeMs) {
    const { stops, legs, legEndMs, totalMs } = traj;
    if (!stops.length) {
      return { stopIdx: 0, completedLegs: 0, activeLeg: null, legProg: 0, arrivalProg: 1, norm: 1, finished: true };
    }
    if (!legs.length) {
      const p = Math.min(1, Math.max(0, timeMs / Math.max(1, INITIAL_DWELL_MS)));
      return { stopIdx: 0, completedLegs: 0, activeLeg: null, legProg: 0, arrivalProg: p, norm: p, finished: timeMs >= INITIAL_DWELL_MS };
    }
    if (timeMs <= 0) {
      return { stopIdx: 0, completedLegs: 0, activeLeg: null, legProg: 0, arrivalProg: 0, norm: 0, finished: false };
    }
    if (timeMs >= totalMs) {
      return { stopIdx: stops.length - 1, completedLegs: legs.length, activeLeg: null, legProg: 0, arrivalProg: 1, norm: 1, finished: true };
    }
    if (timeMs < INITIAL_DWELL_MS) {
      return { stopIdx: 0, completedLegs: 0, activeLeg: null, legProg: 0, arrivalProg: timeMs / INITIAL_DWELL_MS, norm: timeMs / totalMs, finished: false };
    }
    let lo = 0, hi = legs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (legEndMs[mid] <= timeMs) lo = mid + 1;
      else hi = mid;
    }
    const leg = legs[lo];
    const startMs = lo === 0 ? INITIAL_DWELL_MS : legEndMs[lo - 1];
    const elapsed = timeMs - startMs;
    if (elapsed < leg.travelMs) {
      return {
        stopIdx: leg.fromIndex,
        completedLegs: lo,
        activeLeg: lo,
        legProg: easeInOutCubic(elapsed / leg.travelMs),
        arrivalProg: null,
        norm: timeMs / totalMs,
        finished: false,
      };
    }
    const dwell = Math.min(1, (elapsed - leg.travelMs) / Math.max(1, leg.dwellMs));
    return {
      stopIdx: leg.toIndex,
      completedLegs: lo + 1,
      activeLeg: null,
      legProg: 0,
      arrivalProg: dwell,
      norm: timeMs / totalMs,
      finished: false,
    };
  }

  function sampleTimestamp(traj, snap) {
    if (!traj.stops.length) return 0;
    if (snap.finished) return traj.endTime;
    if (snap.activeLeg !== null) {
      const leg = traj.legs[snap.activeLeg];
      if (leg) return leg.departedAt + Math.max(0, leg.arrivedAt - leg.departedAt) * snap.legProg;
    }
    const st = traj.stops[Math.min(traj.stops.length - 1, Math.max(0, snap.stopIdx))];
    if (!st) return traj.startTime;
    return st.firstTakenAt + Math.max(0, st.lastTakenAt - st.firstTakenAt) * (snap.arrivalProg ?? 0);
  }

  function computeSummary(traj, points, zh) {
    const cityCounts = new Map();
    const countries = new Set();
    const years = new Set();
    for (const p of points) {
      years.add(new Date(p[G_TAKEN] * 1000).getFullYear());
      const c = shortPlaceName(p[G_LOC], zh);
      if (c) cityCounts.set(c, (cityCounts.get(c) || 0) + 1);
      const co = countryOfLocation(p[G_LOC], zh);
      if (co) countries.add(co);
    }
    const topCities = [...cityCounts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, count]) => ({ name, count }));

    // Most visited city (by distinct stop visits)
    let topRevisit = null;
    const visitMap = new Map();
    for (const st of traj.stops) {
      const name = st.city || (zh ? "未知地点" : "Unknown");
      const v = (visitMap.get(name) || 0) + 1;
      visitMap.set(name, v);
      if (!topRevisit || v > topRevisit.visits) topRevisit = { name, visits: v };
    }

    const spanDays = Math.max(1, Math.round((traj.endTime - traj.startTime) / 86400) + 1);
    const startYear = traj.startTime ? new Date(traj.startTime * 1000).getFullYear() : 0;
    const endYear = traj.endTime ? new Date(traj.endTime * 1000).getFullYear() : 0;

    return {
      totalItems: points.length,
      cityCount: Math.max(cityCounts.size, traj.stops.length > 0 ? new Set(traj.stops.map((s) => s.placeId)).size : 0),
      countryCount: countries.size,
      yearCount: Math.max(1, years.size),
      totalKm: traj.totalKm,
      legCount: traj.legs.length,
      spanDays,
      startYear,
      endYear,
      startTime: traj.startTime,
      endTime: traj.endTime,
      topRevisit,
      topCities,
    };
  }

  function quadCurvePoints(x0, y0, x1, y1, bendDir) {
    const dx = x1 - x0, dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return { x0, y0, cx: x0, cy: y0, x1, y1 };
    const bend = Math.min(82, Math.max(12, dist * 0.22)) * (bendDir || 1);
    const nx = -dy / dist, ny = dx / dist;
    return { x0, y0, cx: (x0 + x1) / 2 + nx * bend, cy: (y0 + y1) / 2 + ny * bend, x1, y1 };
  }

  function evalQuad(q, t) {
    const u = 1 - t;
    return {
      x: u * u * q.x0 + 2 * u * t * q.cx + t * t * q.x1,
      y: u * u * q.y0 + 2 * u * t * q.cy + t * t * q.y1,
    };
  }

  function drawPartialQuad(ctx, q, tEnd) {
    const t = Math.max(0, Math.min(1, tEnd));
    if (t <= 0) return;
    const c1x = q.x0 + (q.cx - q.x0) * t;
    const c1y = q.y0 + (q.cy - q.y0) * t;
    const end = evalQuad(q, t);
    ctx.beginPath();
    ctx.moveTo(q.x0, q.y0);
    ctx.quadraticCurveTo(c1x, c1y, end.x, end.y);
    ctx.stroke();
  }

  function overlapStyle(passes, maxPasses, mode) {
    const p = Math.max(1, passes);
    const norm = maxPasses > 1 ? Math.log2(p) / Math.log2(maxPasses) : 0;
    const widthFactor = mode === "depth" ? 0 : Math.min(1, Math.log2(p) / 3.2);
    const alphaFactor = mode === "width" ? 0 : norm;
    return {
      width: 2.3 + widthFactor * 5.2,
      alpha: 0.42 + alphaFactor * 0.56,
      intensity: norm,
    };
  }

  // ------------------------------------------------------------------ Tile & Thumbnail Caches
  class TileCache {
    constructor(limit) {
      this.limit = limit;
      this.map = new Map();
    }
    get(url, onLoad) {
      const hit = this.map.get(url);
      if (hit) {
        this.map.delete(url);
        this.map.set(url, hit);
        return hit;
      }
      const img = new Image();
      const entry = { img, ok: false, err: false };
      img.decoding = "async";
      img.onload = () => { entry.ok = true; onLoad(); };
      img.onerror = () => { entry.err = true; };
      img.src = url;
      this.map.set(url, entry);
      if (this.map.size > this.limit) {
        const oldest = this.map.keys().next().value;
        this.map.delete(oldest);
      }
      return entry;
    }
  }

  // ------------------------------------------------------------------ Main Mobile Map Controller
  function createLanMap(opts) {
    const { root, zh, onClose, onOpenMedia } = opts;
    const L = zh
      ? {
          back: "返回",
          title: "足迹地图",
          allTime: "全部时间",
          yearFmt: "{y}年",
          monthFmt: "{m}月",
          allMonths: "全年",
          playTrail: "足迹动画",
          exitTrail: "退出动画",
          dark: "暗夜",
          light: "浅色",
          sat: "卫星",
          followOn: "动态跟随",
          followOff: "全局总览",
          modeBoth: "加粗+加深",
          modeDepth: "仅加深",
          modeWidth: "仅加粗",
          fitAll: "全局",
          emptyTitle: "暂无带定位的照片",
          emptyHint: "开启手机相机定位拍摄的照片，同步到电脑后即可在这里查看足迹与路线动画。",
          photosCount: "{n} 张",
          citiesCount: "{n} 城",
          visitBadge: "第 {n} 次到访",
          unknownPlace: "未知地点",
          summaryBadge: "足迹汇总",
          summaryTitle: "{range} · 时光足迹回顾",
          summarySub: "{from} — {to} · 跨越 {days} 天",
          statMedia: "照片与视频",
          statYears: "跨越 {n} 个年份",
          statCities: "去过城市",
          statCountries: "跨 {n} 个国家/地区",
          statDist: "累计里程",
          statLegs: "共 {n} 段行程",
          statTop: "最常往返",
          topCitiesTitle: "热门城市排行",
          replay: "再看一遍",
          backToMap: "回到地图",
          speed: "速度",
          zoomInArea: "放大区域",
          loading: "正在加载足迹…",
        }
      : {
          back: "Back",
          title: "Footprints",
          allTime: "All Time",
          yearFmt: "{y}",
          monthFmt: "M{m}",
          allMonths: "All Months",
          playTrail: "Play Trail",
          exitTrail: "Exit Trail",
          dark: "Dark",
          light: "Light",
          sat: "Sat",
          followOn: "Dynamic Follow",
          followOff: "Overview",
          modeBoth: "Thick + Deep",
          modeDepth: "Deepen",
          modeWidth: "Thicken",
          fitAll: "Fit",
          emptyTitle: "No Geotagged Photos Yet",
          emptyHint: "Photos taken with GPS location enabled will appear here with interactive routes.",
          photosCount: "{n} items",
          citiesCount: "{n} cities",
          visitBadge: "Visit #{n}",
          unknownPlace: "Unknown Place",
          summaryBadge: "JOURNEY SUMMARY",
          summaryTitle: "{range} · Footprints",
          summarySub: "{from} — {to} · {days} days",
          statMedia: "Photos & Videos",
          statYears: "Across {n} yr(s)",
          statCities: "Cities Visited",
          statCountries: "{n} region(s)",
          statDist: "Total Distance",
          statLegs: "{n} legs",
          statTop: "Most Revisited",
          topCitiesTitle: "Top Cities",
          replay: "Replay",
          backToMap: "Back to Map",
          speed: "Speed",
          zoomInArea: "Zoom In",
          loading: "Loading footprints…",
        };

    const fmtDate = (ts) => {
      const d = new Date(ts * 1000);
      return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
    };

    // Build DOM skeleton inside `root`
    root.innerHTML = `
      <div class="mp-shell">
        <canvas class="mp-canvas"></canvas>
        <div class="mp-top">
          <div class="mp-top-row">
            <button type="button" class="mp-btn mp-back" data-act="close">‹ ${L.back}</button>
            <div class="mp-title-pill">
              <strong class="mp-title">${L.title}</strong>
              <span class="mp-meta"></span>
            </div>
            <button type="button" class="mp-btn mp-icon-btn" data-act="style" title="Style"></button>
            <button type="button" class="mp-btn mp-icon-btn" data-act="fit">${L.fitAll}</button>
          </div>
          <div class="mp-filter-row">
            <select class="mp-select mp-year" aria-label="Year"></select>
            <select class="mp-select mp-month" aria-label="Month" hidden></select>
            <button type="button" class="mp-btn mp-trail-btn" data-act="trail">▶ ${L.playTrail}</button>
          </div>
        </div>

        <div class="mp-clock" hidden>
          <div class="mp-clock-year"></div>
          <div class="mp-clock-md"></div>
          <div class="mp-clock-place"></div>
        </div>

        <div class="mp-arrival" hidden>
          <button type="button" class="mp-arrival-card" data-act="open-stop">
            <div class="mp-arrival-thumb"></div>
            <div class="mp-arrival-body">
              <div class="mp-arrival-row">
                <strong class="mp-arrival-city"></strong>
                <span class="mp-arrival-visit" hidden></span>
              </div>
              <div class="mp-arrival-date"></div>
            </div>
          </button>
        </div>

        <div class="mp-deck" hidden>
          <div class="mp-deck-row">
            <button type="button" class="mp-circle-btn" data-act="play-toggle">⏸</button>
            <button type="button" class="mp-circle-btn" data-act="replay">↺</button>
            <input type="range" class="mp-progress" min="0" max="1000" value="0">
            <span class="mp-pct">0%</span>
          </div>
          <div class="mp-deck-row mp-deck-sub">
            <span class="mp-speed-lbl">${L.speed}</span>
            <input type="range" class="mp-speed" min="0" max="1000" value="400">
            <span class="mp-speed-val">2×</span>
            <button type="button" class="mp-chip" data-act="follow">${L.followOff}</button>
            <button type="button" class="mp-chip" data-act="overlap">${L.modeBoth}</button>
          </div>
        </div>

        <div class="mp-sheet" hidden>
          <div class="mp-sheet-head">
            <div class="mp-sheet-info">
              <strong class="mp-sheet-place"></strong>
              <span class="mp-sheet-sub"></span>
            </div>
            <button type="button" class="mp-chip mp-sheet-zoom" data-act="zoom-cluster" hidden>${L.zoomInArea}</button>
            <button type="button" class="mp-sheet-close" data-act="close-sheet">✕</button>
          </div>
          <div class="mp-sheet-strip"></div>
        </div>

        <div class="mp-summary" hidden>
          <div class="mp-sum-card">
            <div class="mp-sum-badge">${L.summaryBadge}</div>
            <h2 class="mp-sum-title"></h2>
            <div class="mp-sum-sub"></div>
            <div class="mp-sum-grid"></div>
            <div class="mp-sum-bars"></div>
            <div class="mp-sum-actions">
              <button type="button" class="mp-btn mp-trail-btn" data-act="replay">↺ ${L.replay}</button>
              <button type="button" class="mp-btn" data-act="close-summary">${L.backToMap}</button>
            </div>
          </div>
        </div>

        <div class="mp-empty" hidden>
          <div class="mp-empty-box">
            <div class="mp-empty-ico">📍</div>
            <strong class="mp-empty-title">${L.emptyTitle}</strong>
            <p class="mp-empty-hint">${L.emptyHint}</p>
            <button type="button" class="mp-btn mp-trail-btn" data-act="close">${L.back}</button>
          </div>
        </div>
      </div>
    `;

    const q = (sel) => root.querySelector(sel);
    const canvas = q(".mp-canvas");
    const ctx = canvas.getContext("2d");
    const yearSel = q(".mp-year");
    const monthSel = q(".mp-month");
    const metaEl = q(".mp-meta");
    const styleBtn = q('[data-act="style"]');
    const trailBtn = q('[data-act="trail"]');
    const clockEl = q(".mp-clock");
    const clockYearEl = q(".mp-clock-year");
    const clockMdEl = q(".mp-clock-md");
    const clockPlaceEl = q(".mp-clock-place");
    const arrivalEl = q(".mp-arrival");
    const arrivalThumbEl = q(".mp-arrival-thumb");
    const arrivalCityEl = q(".mp-arrival-city");
    const arrivalVisitEl = q(".mp-arrival-visit");
    const arrivalDateEl = q(".mp-arrival-date");
    const deckEl = q(".mp-deck");
    const playToggleBtn = q('[data-act="play-toggle"]');
    const progressEl = q(".mp-progress");
    const pctEl = q(".mp-pct");
    const speedEl = q(".mp-speed");
    const speedValEl = q(".mp-speed-val");
    const followBtn = q('[data-act="follow"]');
    const overlapBtn = q('[data-act="overlap"]');
    const sheetEl = q(".mp-sheet");
    const sheetPlaceEl = q(".mp-sheet-place");
    const sheetSubEl = q(".mp-sheet-sub");
    const sheetZoomBtn = q(".mp-sheet-zoom");
    const sheetStripEl = q(".mp-sheet-strip");
    const summaryEl = q(".mp-summary");
    const sumTitleEl = q(".mp-sum-title");
    const sumSubEl = q(".mp-sum-sub");
    const sumGridEl = q(".mp-sum-grid");
    const sumBarsEl = q(".mp-sum-bars");
    const emptyEl = q(".mp-empty");

    // ------------------------------------------------------------------ State
    const tiles = new TileCache(220);
    const thumbs = new TileCache(180);
    const prefersDark = () => window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;

    let open = false;
    let loadedOnce = false;
    let allPoints = [];
    let filteredPoints = [];
    let filterYear = "";
    let filterMonth = "";
    let mapStyle = prefersDark() ? "dark" : "light"; // "dark" | "light" | "sat"
    let useGcj02 = zh;

    // Camera (current + smooth target)
    let cam = { lat: 34.5, lon: 108.5, zoom: 4 };
    let targetCam = null;

    // Clusters (browse mode)
    let clusters = [];
    let selectedCluster = null;

    // Trail mode
    let trailMode = false;
    let trailPlaying = false;
    let trailTimeMs = 0;
    let trailSpeed = 2;
    let dynamicFollow = false;
    let overlapMode = "both"; // "both" | "depth" | "width"
    let trajectory = null;
    let lastStopShown = -1;
    let lastClockKey = "";
    let summaryDismissed = false;
    let activeStopForTap = null;

    // Render loop & sizing (event-driven so idle map uses 0% mobile CPU/battery)
    let W = 360, H = 640, dpr = 1;
    let rafId = 0;
    let lastFrameAt = 0;
    let dirty = true;

    function requestDraw() {
      dirty = true;
      if (open && !rafId) {
        lastFrameAt = performance.now();
        rafId = requestAnimationFrame(render);
      }
    }

    function providerConfig() {
      if (useGcj02) {
        if (mapStyle === "sat") return { base: "amap_sat", overlay: "amap_label", maxZoom: 18, bg: "#0d131a" };
        if (mapStyle === "light") return { base: "amap_light", overlay: null, maxZoom: 18, bg: "#eceef2" };
        return { base: "amap_dark", overlay: null, maxZoom: 18, bg: "#101318" };
      }
      if (mapStyle === "sat") return { base: "esri_sat", overlay: null, maxZoom: 18, bg: "#0d131a" };
      if (mapStyle === "light") return { base: "osm_light", overlay: null, maxZoom: 19, bg: "#eceef2" };
      return { base: "osm_dark", overlay: null, maxZoom: 19, bg: "#101318" };
    }

    function syncStyleBtn() {
      styleBtn.textContent = mapStyle === "dark" ? `☾ ${L.dark}` : mapStyle === "light" ? `☀ ${L.light}` : `🛰 ${L.sat}`;
      root.classList.toggle("mp-light", mapStyle === "light");
    }
    syncStyleBtn();

    function resize() {
      const rect = root.getBoundingClientRect();
      W = Math.max(200, Math.round(rect.width || window.innerWidth));
      H = Math.max(200, Math.round(rect.height || window.innerHeight));
      dpr = Math.min(2.5, window.devicePixelRatio || 1);
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
      canvas.style.width = `${W}px`;
      canvas.style.height = `${H}px`;
      requestDraw();
    }

    function latLonToScreen(lat, lon) {
      const cx = lonToX(cam.lon, cam.zoom);
      const cy = latToY(cam.lat, cam.zoom);
      return [W / 2 + (lonToX(lon, cam.zoom) - cx), H / 2 + (latToY(lat, cam.zoom) - cy)];
    }

    function computeFitCamera(coords, padTop, padBottom) {
      if (!coords.length) return { lat: 34.5, lon: 108.5, zoom: 4 };
      let minLat = 90, maxLat = -90, minLon = 180, maxLon = -180;
      for (const [lat, lon] of coords) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lon < minLon) minLon = lon;
        if (lon > maxLon) maxLon = lon;
      }
      const cLat = (minLat + maxLat) / 2;
      const cLon = (minLon + maxLon) / 2;
      const padX = Math.max(36, W * 0.12);
      const availW = Math.max(120, W - padX * 2);
      const availH = Math.max(120, H - padTop - padBottom);

      let z = 13.5;
      if (maxLat - minLat > 1e-4 || maxLon - minLon > 1e-4) {
        const dx = Math.abs(lonToX(maxLon, 0) - lonToX(minLon, 0));
        const dy = Math.abs(latToY(minLat, 0) - latToY(maxLat, 0));
        const zx = dx > 1e-6 ? Math.log2(availW / dx) : 14;
        const zy = dy > 1e-6 ? Math.log2(availH / dy) : 14;
        z = Math.max(2, Math.min(14, Math.min(zx, zy) - 0.15));
      }
      // Shift center slightly upward if bottom controls take more height than top bar
      const verticalShiftPx = (padBottom - padTop) / 2;
      const shiftedY = latToY(cLat, z) + verticalShiftPx;
      return { lat: clampLat(yToLat(shiftedY, z)), lon: cLon, zoom: z };
    }

    function fitAll(animate) {
      const coords = filteredPoints.map((p) => projectCoord(p[G_LAT], p[G_LON], useGcj02));
      const padTop = trailMode ? 128 : 112;
      const padBottom = trailMode ? 185 : (selectedCluster ? 210 : 54);
      const next = computeFitCamera(coords, padTop, padBottom);
      if (animate) targetCam = next;
      else { cam = next; targetCam = null; }
      requestDraw();
    }

    // ------------------------------------------------------------------ Time Filter & Data
    function rebuildCalendarOptions() {
      const yearMap = new Map();
      for (const p of allPoints) {
        const d = new Date(p[G_TAKEN] * 1000);
        const y = String(d.getFullYear());
        const m = d.getMonth() + 1;
        if (!yearMap.has(y)) yearMap.set(y, new Set());
        yearMap.get(y).add(m);
      }
      const years = [...yearMap.keys()].sort((a, b) => Number(b) - Number(a));
      yearSel.replaceChildren(
        new Option(L.allTime, ""),
        ...years.map((y) => new Option(L.yearFmt.replace("{y}", y), y)),
      );
      if (filterYear && yearMap.has(filterYear)) yearSel.value = filterYear;
      else { filterYear = ""; filterMonth = ""; yearSel.value = ""; }
      rebuildMonthOptions(yearMap);
    }

    function rebuildMonthOptions(yearMap) {
      if (!filterYear) {
        monthSel.hidden = true;
        filterMonth = "";
        return;
      }
      const set = yearMap ? yearMap.get(filterYear) : new Set(
        allPoints
          .filter((p) => String(new Date(p[G_TAKEN] * 1000).getFullYear()) === filterYear)
          .map((p) => new Date(p[G_TAKEN] * 1000).getMonth() + 1),
      );
      const months = [...(set || [])].sort((a, b) => a - b);
      monthSel.replaceChildren(
        new Option(L.allMonths, ""),
        ...months.map((m) => new Option(L.monthFmt.replace("{m}", m), String(m))),
      );
      monthSel.value = filterMonth && set && set.has(Number(filterMonth)) ? filterMonth : "";
      filterMonth = monthSel.value;
      monthSel.hidden = months.length === 0;
    }

    function applyFilter(doFit) {
      filteredPoints = allPoints.filter((p) => {
        if (!filterYear) return true;
        const d = new Date(p[G_TAKEN] * 1000);
        if (String(d.getFullYear()) !== filterYear) return false;
        if (filterMonth && String(d.getMonth() + 1) !== filterMonth) return false;
        return true;
      });
      // Decide China GCJ-02 vs WGS-84 based on data distribution
      if (allPoints.length) {
        let cn = 0;
        for (const p of allPoints) if (isInGcj02Region(p[G_LAT], p[G_LON])) cn++;
        useGcj02 = zh || cn / allPoints.length >= 0.45;
      }
      trajectory = buildTrajectory(filteredPoints, useGcj02, zh);
      const citySet = new Set(trajectory.stops.map((s) => s.placeId));
      metaEl.textContent = `${L.photosCount.replace("{n}", filteredPoints.length)} · ${L.citiesCount.replace("{n}", citySet.size)}`;
      emptyEl.hidden = allPoints.length > 0;
      trailBtn.hidden = filteredPoints.length === 0;
      closeSheet();
      if (trailMode) {
        trailTimeMs = 0;
        summaryDismissed = false;
        summaryEl.hidden = true;
        lastStopShown = -1;
        lastClockKey = "";
      }
      if (doFit) fitAll(false);
      requestDraw();
    }

    async function loadGeo() {
      metaEl.textContent = L.loading;
      try {
        const res = await fetch("/api/geo");
        if (res.status === 401) { location.reload(); return; }
        if (!res.ok) throw new Error(res.status);
        allPoints = await res.json();
        loadedOnce = true;
        rebuildCalendarOptions();
        applyFilter(true);
      } catch {
        metaEl.textContent = "";
      }
    }

    // ------------------------------------------------------------------ Browse Clustering & Sheet
    function rebuildClusters() {
      const cellPx = 58;
      const buckets = new Map();
      for (const pt of filteredPoints) {
        const [dLat, dLon] = projectCoord(pt[G_LAT], pt[G_LON], useGcj02);
        const [sx, sy] = latLonToScreen(dLat, dLon);
        if (sx < -80 || sx > W + 80 || sy < -80 || sy > H + 80) continue;
        const gx = Math.floor(sx / cellPx);
        const gy = Math.floor(sy / cellPx);
        const key = `${gx}:${gy}`;
        let b = buckets.get(key);
        if (!b) {
          b = { id: key, sx: 0, sy: 0, lat: 0, lon: 0, items: [], cover: pt, loc: pt[G_LOC] || null };
          buckets.set(key, b);
        }
        const n = b.items.length;
        b.sx = (b.sx * n + sx) / (n + 1);
        b.sy = (b.sy * n + sy) / (n + 1);
        b.lat = (b.lat * n + dLat) / (n + 1);
        b.lon = (b.lon * n + dLon) / (n + 1);
        if (!b.loc && pt[G_LOC]) b.loc = pt[G_LOC];
        if (pt[G_FAV] && !b.cover[G_FAV]) b.cover = pt;
        b.items.push(pt);
      }
      clusters = [...buckets.values()].sort((a, b) => a.items.length - b.items.length);
    }

    function openSheetForItems(list, title, canZoomCluster) {
      if (!list.length) return;
      const sorted = list.slice().sort((a, b) => b[G_TAKEN] - a[G_TAKEN]);
      sheetPlaceEl.textContent = title || shortPlaceName(sorted[0][G_LOC], zh) || L.unknownPlace;
      const oldest = sorted[sorted.length - 1][G_TAKEN];
      const newest = sorted[0][G_TAKEN];
      const span = fmtDate(oldest) === fmtDate(newest) ? fmtDate(newest) : `${fmtDate(oldest)} – ${fmtDate(newest)}`;
      sheetSubEl.textContent = `${L.photosCount.replace("{n}", sorted.length)} · ${span}`;
      sheetZoomBtn.hidden = !canZoomCluster;

      sheetStripEl.replaceChildren();
      const cap = Math.min(sorted.length, 160);
      for (let i = 0; i < cap; i++) {
        const pt = sorted[i];
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "mp-strip-tile";
        btn.onclick = () => onOpenMedia(sorted, i);
        if (pt[G_KIND] === 2) {
          btn.innerHTML = `<div class="mp-ph">♪</div>`;
        } else {
          const img = new Image();
          img.decoding = "async";
          img.loading = "lazy";
          img.alt = "";
          img.src = `/thumb/${pt[G_ID]}?size=sm`;
          img.onerror = () => { img.remove(); const ph = document.createElement("div"); ph.className = "mp-ph"; ph.textContent = pt[G_KIND] === 1 ? "▶" : "🖼"; btn.prepend(ph); };
          btn.append(img);
        }
        if (pt[G_KIND] === 1) {
          const badge = document.createElement("span");
          badge.className = "mp-strip-vid";
          badge.textContent = "▶";
          btn.append(badge);
        }
        sheetStripEl.append(btn);
      }
      sheetEl.hidden = false;
      requestDraw();
    }

    function closeSheet() {
      selectedCluster = null;
      sheetEl.hidden = true;
      requestDraw();
    }

    // ------------------------------------------------------------------ Trail Playback Controls
    function enterTrail() {
      if (!trajectory || !trajectory.stops.length) return;
      trailMode = true;
      trailPlaying = true;
      trailTimeMs = 0;
      summaryDismissed = false;
      lastStopShown = -1;
      lastClockKey = "";
      closeSheet();
      summaryEl.hidden = true;
      clockEl.hidden = false;
      deckEl.hidden = false;
      trailBtn.textContent = `✕ ${L.exitTrail}`;
      trailBtn.classList.add("is-active");
      syncTrailControls();
      fitAll(true);
      lastFrameAt = performance.now();
      requestDraw();
    }

    function exitTrail() {
      trailMode = false;
      trailPlaying = false;
      clockEl.hidden = true;
      arrivalEl.hidden = true;
      deckEl.hidden = true;
      summaryEl.hidden = true;
      trailBtn.textContent = `▶ ${L.playTrail}`;
      trailBtn.classList.remove("is-active");
      fitAll(true);
      requestDraw();
    }

    function syncTrailControls() {
      playToggleBtn.textContent = trailPlaying ? "⏸" : "▶";
      speedEl.value = String(Math.round(sliderFromSpeed(trailSpeed) * 1000));
      speedValEl.textContent = formatSpeed(trailSpeed);
      followBtn.textContent = dynamicFollow ? `✦ ${L.followOn}` : L.followOff;
      followBtn.classList.toggle("on", dynamicFollow);
      overlapBtn.textContent = overlapMode === "both" ? L.modeBoth : overlapMode === "depth" ? L.modeDepth : L.modeWidth;
    }

    function showEndingSummary() {
      const s = computeSummary(trajectory, filteredPoints, zh);
      const range = s.startYear === s.endYear ? String(s.startYear) : `${s.startYear} — ${s.endYear}`;
      sumTitleEl.textContent = L.summaryTitle.replace("{range}", range);
      sumSubEl.textContent = L.summarySub
        .replace("{from}", fmtDate(s.startTime))
        .replace("{to}", fmtDate(s.endTime))
        .replace("{days}", s.spanDays.toLocaleString());

      sumGridEl.innerHTML = `
        <div class="mp-stat">
          <small>${L.statMedia}</small>
          <strong>${s.totalItems.toLocaleString()}</strong>
          <span>${L.statYears.replace("{n}", s.yearCount)}</span>
        </div>
        <div class="mp-stat">
          <small>${L.statCities}</small>
          <strong>${s.cityCount.toLocaleString()}</strong>
          <span>${s.countryCount ? L.statCountries.replace("{n}", s.countryCount) : "&nbsp;"}</span>
        </div>
        <div class="mp-stat">
          <small>${L.statDist}</small>
          <strong>${formatKm(s.totalKm)}</strong>
          <span>${L.statLegs.replace("{n}", s.legCount.toLocaleString())}</span>
        </div>
        <div class="mp-stat">
          <small>${L.statTop}</small>
          <strong class="accent">${s.topRevisit ? `×${s.topRevisit.visits}` : "—"}</strong>
          <span>${s.topRevisit ? escapeHtml(s.topRevisit.name) : "&nbsp;"}</span>
        </div>
      `;

      if (s.topCities.length) {
        const maxC = s.topCities[0].count || 1;
        sumBarsEl.innerHTML = `<div class="mp-bars-title">${L.topCitiesTitle}</div>` + s.topCities.map((c, idx) => {
          const pct = Math.max(4, Math.round((c.count / maxC) * 100));
          const share = Math.max(1, Math.round((c.count / Math.max(1, s.totalItems)) * 100));
          return `
            <div class="mp-bar-row">
              <span class="mp-bar-rank">${idx + 1}</span>
              <span class="mp-bar-name">${escapeHtml(c.name)}</span>
              <div class="mp-bar-track"><div class="mp-bar-fill" style="width:${pct}%"></div></div>
              <span class="mp-bar-val">${c.count} <em>${share}%</em></span>
            </div>
          `;
        }).join("");
        sumBarsEl.hidden = false;
      } else {
        sumBarsEl.hidden = true;
      }
      arrivalEl.hidden = true;
      summaryEl.hidden = false;
    }

    function escapeHtml(s) {
      return String(s).replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch]));
    }

    function updateTrailHud(snap) {
      const ts = sampleTimestamp(trajectory, snap);
      if (ts > 0) {
        const d = new Date(ts * 1000);
        const y = String(d.getFullYear());
        const md = `${String(d.getMonth() + 1).padStart(2, "0")} / ${String(d.getDate()).padStart(2, "0")}`;
        const key = `${y}-${md}`;
        if (key !== lastClockKey) {
          if (clockYearEl.textContent !== y) {
            clockYearEl.textContent = y;
            clockYearEl.classList.remove("roll");
            void clockYearEl.offsetWidth;
            clockYearEl.classList.add("roll");
          }
          clockMdEl.textContent = md;
          lastClockKey = key;
        }
      }
      const st = trajectory.stops[snap.stopIdx];
      if (st) {
        clockPlaceEl.textContent = st.city || L.unknownPlace;
        if (st.index !== lastStopShown && !snap.finished) {
          lastStopShown = st.index;
          activeStopForTap = st;
          arrivalCityEl.textContent = st.city || L.unknownPlace;
          arrivalDateEl.textContent = `${fmtDate(st.firstTakenAt)} · ${L.photosCount.replace("{n}", st.items.length)}`;
          if (st.visitNumber > 1) {
            arrivalVisitEl.textContent = L.visitBadge.replace("{n}", st.visitNumber);
            arrivalVisitEl.hidden = false;
          } else {
            arrivalVisitEl.hidden = true;
          }
          arrivalThumbEl.replaceChildren();
          const img = new Image();
          img.alt = "";
          img.src = `/thumb/${st.cover[G_ID]}?size=sm`;
          img.onerror = () => { img.remove(); arrivalThumbEl.textContent = st.cover[G_KIND] === 1 ? "▶" : "📍"; };
          arrivalThumbEl.append(img);
        }
        arrivalEl.hidden = snap.finished;
      }
      const pct = Math.round(snap.norm * 100);
      progressEl.value = String(Math.round(snap.norm * 1000));
      pctEl.textContent = `${pct}%`;

      if (snap.finished && !summaryDismissed && summaryEl.hidden) {
        trailPlaying = false;
        syncTrailControls();
        if (dynamicFollow) fitAll(true);
        showEndingSummary();
      }
    }

    function updateDynamicCamera(snap, dtSec) {
      if (!dynamicFollow || !trajectory || !trajectory.stops.length || snap.finished) return;
      let focusLat, focusLon, goalZoom;
      if (snap.activeLeg !== null) {
        const leg = trajectory.legs[snap.activeLeg];
        focusLat = leg.fromLat + (leg.toLat - leg.fromLat) * snap.legProg;
        focusLon = leg.fromLon + (leg.toLon - leg.fromLon) * snap.legProg;
        // Pull back gracefully during long flights, stay closer on regional hops
        const midArc = Math.sin(snap.legProg * PI);
        const legZoom = Math.max(3.6, Math.min(10.5, 11.2 - Math.log10(leg.distKm + 1) * 2.15));
        goalZoom = legZoom - midArc * Math.min(1.4, Math.log10(leg.distKm + 1) * 0.35);
      } else {
        const st = trajectory.stops[snap.stopIdx];
        focusLat = st.lat;
        focusLon = st.lon;
        goalZoom = 9.2;
      }
      const k = 1 - Math.exp(-Math.min(0.12, dtSec) * 4.5);
      cam.lat += (focusLat - cam.lat) * k;
      cam.lon += (focusLon - cam.lon) * k;
      cam.zoom += (goalZoom - cam.zoom) * k;
    }

    // ------------------------------------------------------------------ Canvas Renderer
    function drawTilesLayer(provider, maxZoom) {
      const tz = Math.max(1, Math.min(maxZoom, Math.round(cam.zoom)));
      const scale = Math.pow(2, cam.zoom - tz);
      const tileSize = 256 * scale;
      const worldN = Math.pow(2, tz);
      const cx = lonToX(cam.lon, tz);
      const cy = latToY(cam.lat, tz);
      const minTx = Math.floor((cx - W / (2 * scale)) / 256) - 1;
      const maxTx = Math.floor((cx + W / (2 * scale)) / 256) + 1;
      const minTy = Math.max(0, Math.floor((cy - H / (2 * scale)) / 256) - 1);
      const maxTy = Math.min(worldN - 1, Math.floor((cy + H / (2 * scale)) / 256) + 1);

      for (let ty = minTy; ty <= maxTy; ty++) {
        for (let tx = minTx; tx <= maxTx; tx++) {
          const wtx = ((tx % worldN) + worldN) % worldN;
          const dx = W / 2 + (tx * 256 - cx) * scale;
          const dy = H / 2 + (ty * 256 - cy) * scale;
          const url = `/map/${provider}/${tz}/${wtx}/${ty}`;
          const entry = tiles.get(url, requestDraw);
          if (entry.ok) {
            ctx.drawImage(entry.img, dx, dy, tileSize + 0.5, tileSize + 0.5);
          } else {
            // Smooth parent-tile fallback while child tile arrives
            for (let up = 1; up <= 3 && tz - up >= 1; up++) {
              const pz = tz - up;
              const div = 1 << up;
              const ptx = wtx >> up;
              const pty = ty >> up;
              const pUrl = `/map/${provider}/${pz}/${ptx}/${pty}`;
              const pe = tiles.map.get(pUrl);
              if (pe && pe.ok) {
                const sub = 256 / div;
                const sx = (wtx - ptx * div) * sub;
                const sy = (ty - pty * div) * sub;
                ctx.drawImage(pe.img, sx, sy, sub, sub, dx, dy, tileSize + 0.5, tileSize + 0.5);
                break;
              }
            }
          }
        }
      }
    }

    function drawRoundRect(x, y, w, h, r) {
      ctx.beginPath();
      ctx.moveTo(x + r, y);
      ctx.arcTo(x + w, y, x + w, y + h, r);
      ctx.arcTo(x + w, y + h, x, y + h, r);
      ctx.arcTo(x, y + h, x, y, r);
      ctx.arcTo(x, y, x + w, y, r);
      ctx.closePath();
    }

    function drawClusters() {
      rebuildClusters();
      const isDark = mapStyle !== "light";
      for (const cl of clusters) {
        const active = selectedCluster && selectedCluster.id === cl.id;
        const size = active ? 52 : 44;
        const r = 10;
        const x = Math.round(cl.sx - size / 2);
        const y = Math.round(cl.sy - size - 8);

        // Pin drop shadow + pointer
        ctx.save();
        ctx.shadowColor = "rgba(0,0,0,0.38)";
        ctx.shadowBlur = active ? 14 : 9;
        ctx.shadowOffsetY = 3;
        ctx.fillStyle = active ? "#e4304d" : (isDark ? "#252830" : "#ffffff");
        drawRoundRect(x - 2, y - 2, size + 4, size + 4, r + 2);
        ctx.fill();
        // Little triangle pointer
        ctx.beginPath();
        ctx.moveTo(cl.sx - 6, y + size + 1);
        ctx.lineTo(cl.sx + 6, y + size + 1);
        ctx.lineTo(cl.sx, y + size + 8);
        ctx.closePath();
        ctx.fill();
        ctx.restore();

        // Thumbnail clipped inside rounded frame
        ctx.save();
        drawRoundRect(x, y, size, size, r);
        ctx.clip();
        ctx.fillStyle = isDark ? "#1a1c22" : "#e6e8ee";
        ctx.fillRect(x, y, size, size);

        if (cl.cover[G_KIND] !== 2) {
          const entry = thumbs.get(`/thumb/${cl.cover[G_ID]}?size=sm`, requestDraw);
          if (entry.ok) {
            const iw = entry.img.naturalWidth || 1, ih = entry.img.naturalHeight || 1;
            const s = Math.max(size / iw, size / ih);
            const dw = iw * s, dh = ih * s;
            ctx.drawImage(entry.img, x + (size - dw) / 2, y + (size - dh) / 2, dw, dh);
          } else {
            ctx.fillStyle = isDark ? "rgba(255,255,255,0.65)" : "rgba(23,24,28,0.55)";
            ctx.font = "600 16px system-ui, sans-serif";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.fillText(cl.cover[G_KIND] === 1 ? "▶" : "✦", x + size / 2, y + size / 2);
          }
        } else {
          ctx.fillStyle = "#e4304d";
          ctx.font = "600 18px system-ui, sans-serif";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText("♪", x + size / 2, y + size / 2);
        }
        ctx.restore();

        // Cluster count badge
        if (cl.items.length > 1) {
          const txt = cl.items.length > 999 ? "999+" : String(cl.items.length);
          ctx.font = "600 10.5px system-ui, -apple-system, sans-serif";
          const bw = Math.max(18, ctx.measureText(txt).width + 10);
          const bx = x + size - bw / 2;
          const by = y - 6;
          ctx.fillStyle = "#e4304d";
          drawRoundRect(bx, by, bw, 17, 8.5);
          ctx.fill();
          ctx.strokeStyle = isDark ? "#101318" : "#ffffff";
          ctx.lineWidth = 1.5;
          ctx.stroke();
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(txt, bx + bw / 2, by + 9);
        }
      }
    }

    function drawTrajectory(snap) {
      if (!trajectory || !trajectory.stops.length) return;
      const { stops, legs, maxPasses } = trajectory;
      const isDark = mapStyle !== "light";

      // Count completed passes per corridor so overlapping routes visibly deepen & thicken!
      const corridorPasses = new Map();
      const corridorLatest = new Map();
      for (let i = 0; i < snap.completedLegs; i++) {
        const leg = legs[i];
        const count = (corridorPasses.get(leg.corridorId) || 0) + 1;
        corridorPasses.set(leg.corridorId, count);
        corridorLatest.set(leg.corridorId, leg);
      }

      ctx.lineCap = "round";
      ctx.lineJoin = "round";

      // 1. Completed corridors (with overlapping heat/width accumulation!)
      for (const [cid, count] of corridorPasses.entries()) {
        const leg = corridorLatest.get(cid);
        const [x0, y0] = latLonToScreen(leg.fromLat, leg.fromLon);
        const [x1, y1] = latLonToScreen(leg.toLat, leg.toLon);
        const bendDir = (cid % 2 === 0 ? 1 : -1);
        const q = quadCurvePoints(x0, y0, x1, y1, bendDir);
        const st = overlapStyle(count, maxPasses, overlapMode);

        // Soft outer glow
        ctx.strokeStyle = isDark
          ? `rgba(244, 63, 94, ${(st.alpha * 0.28).toFixed(3)})`
          : `rgba(225, 29, 72, ${(st.alpha * 0.22).toFixed(3)})`;
        ctx.lineWidth = st.width + 6;
        drawPartialQuad(ctx, q, 1);

        // Core stroke deepening from warm rose -> vivid crimson as passes increase
        const r = Math.round(244 - st.intensity * 30);
        const g = Math.round(114 - st.intensity * 84);
        const b = Math.round(145 - st.intensity * 82);
        ctx.strokeStyle = `rgba(${r},${g},${b},${st.alpha.toFixed(3)})`;
        ctx.lineWidth = st.width;
        drawPartialQuad(ctx, q, 1);
      }

      // 2. Active animated leg + glowing travel head
      let headPos = null;
      if (snap.activeLeg !== null) {
        const leg = legs[snap.activeLeg];
        const [x0, y0] = latLonToScreen(leg.fromLat, leg.fromLon);
        const [x1, y1] = latLonToScreen(leg.toLat, leg.toLon);
        const bendDir = (leg.corridorId % 2 === 0 ? 1 : -1);
        const q = quadCurvePoints(x0, y0, x1, y1, bendDir);

        ctx.strokeStyle = "rgba(255, 110, 140, 0.35)";
        ctx.lineWidth = 10;
        drawPartialQuad(ctx, q, snap.legProg);

        ctx.strokeStyle = "#ff4d6d";
        ctx.lineWidth = 3.4;
        drawPartialQuad(ctx, q, snap.legProg);

        headPos = evalQuad(q, snap.legProg);
      }

      // 3. Visited stop nodes + arrival ripple animation
      const visitedPlaces = new Set();
      for (let i = 0; i <= snap.stopIdx && i < stops.length; i++) {
        const st = stops[i];
        if (visitedPlaces.has(st.placeId) && i !== snap.stopIdx) continue;
        visitedPlaces.add(st.placeId);
        const [sx, sy] = latLonToScreen(st.lat, st.lon);
        const isCurrent = i === snap.stopIdx;

        // Expanding pulse ring on arrival
        if (isCurrent && snap.arrivalProg !== null && !snap.finished) {
          const p = easeOutCubic(snap.arrivalProg);
          const rad = 7 + p * 26;
          ctx.beginPath();
          ctx.arc(sx, sy, rad, 0, PI * 2);
          ctx.strokeStyle = `rgba(255, 77, 109, ${((1 - p) * 0.85).toFixed(3)})`;
          ctx.lineWidth = 2.4;
          ctx.stroke();
        }

        const dotR = isCurrent ? 6.5 : Math.min(5.5, 3.2 + Math.log2(st.visitNumber + 1) * 1.1);
        ctx.beginPath();
        ctx.arc(sx, sy, dotR + 2, 0, PI * 2);
        ctx.fillStyle = isDark ? "rgba(16,19,24,0.85)" : "rgba(255,255,255,0.92)";
        ctx.fill();

        ctx.beginPath();
        ctx.arc(sx, sy, dotR, 0, PI * 2);
        ctx.fillStyle = isCurrent ? "#ff4d6d" : "#f43f5e";
        ctx.fill();

        if (isCurrent && st.city) {
          ctx.font = "600 12px system-ui, -apple-system, sans-serif";
          const tw = ctx.measureText(st.city).width;
          const px = sx - tw / 2 - 8;
          const py = sy - 30;
          ctx.fillStyle = isDark ? "rgba(18,20,26,0.86)" : "rgba(255,255,255,0.92)";
          drawRoundRect(px, py, tw + 16, 22, 11);
          ctx.fill();
          ctx.fillStyle = isDark ? "#ffffff" : "#17181c";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(st.city, sx, py + 11.5);
        }
      }

      // 4. Glowing comet dot at the active moving tip
      if (headPos) {
        const grd = ctx.createRadialGradient(headPos.x, headPos.y, 1, headPos.x, headPos.y, 18);
        grd.addColorStop(0, "rgba(255,255,255,0.98)");
        grd.addColorStop(0.32, "rgba(255,77,109,0.85)");
        grd.addColorStop(1, "rgba(255,77,109,0)");
        ctx.fillStyle = grd;
        ctx.beginPath();
        ctx.arc(headPos.x, headPos.y, 18, 0, PI * 2);
        ctx.fill();

        ctx.beginPath();
        ctx.arc(headPos.x, headPos.y, 4.5, 0, PI * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fill();
      }
    }

    function render(now) {
      rafId = 0;
      if (!open) return;
      const dtMs = lastFrameAt ? Math.min(80, now - lastFrameAt) : 16;
      lastFrameAt = now;

      let needsMore = false;
      if (targetCam) {
        const k = 1 - Math.exp(-(dtMs / 1000) * 9);
        cam.lat += (targetCam.lat - cam.lat) * k;
        cam.lon += (targetCam.lon - cam.lon) * k;
        cam.zoom += (targetCam.zoom - cam.zoom) * k;
        if (
          Math.abs(cam.lat - targetCam.lat) < 1e-4 &&
          Math.abs(cam.lon - targetCam.lon) < 1e-4 &&
          Math.abs(cam.zoom - targetCam.zoom) < 0.01
        ) {
          cam = targetCam;
          targetCam = null;
        } else {
          needsMore = true;
        }
        dirty = true;
      }

      let snap = null;
      if (trailMode && trajectory) {
        if (trailPlaying && trajectory.totalMs > 0) {
          trailTimeMs = Math.min(trajectory.totalMs, trailTimeMs + dtMs * trailSpeed);
          needsMore = true;
          dirty = true;
        }
        snap = sampleTrail(trajectory, trailTimeMs);
        updateTrailHud(snap);
        if (dynamicFollow && trailPlaying) {
          updateDynamicCamera(snap, dtMs / 1000);
          dirty = true;
        }
      }

      if (dirty) {
        dirty = false;
        const cfg = providerConfig();
        ctx.save();
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = cfg.bg;
        ctx.fillRect(0, 0, W, H);
        drawTilesLayer(cfg.base, cfg.maxZoom);
        if (cfg.overlay) drawTilesLayer(cfg.overlay, cfg.maxZoom);
        if (trailMode && snap) drawTrajectory(snap);
        else drawClusters();
        ctx.restore();
      }

      if (needsMore || dirty || (trailMode && trailPlaying)) {
        rafId = requestAnimationFrame(render);
      }
    }

    // ------------------------------------------------------------------ Touch & Pointer Gestures
    const ptrs = new Map();
    let gesture = null;
    let lastTapTime = 0;

    function panByPixels(dx, dy) {
      const cx = lonToX(cam.lon, cam.zoom) - dx;
      const cy = latToY(cam.lat, cam.zoom) - dy;
      cam.lat = clampLat(yToLat(cy, cam.zoom));
      cam.lon = ((xToLon(cx, cam.zoom) + 540) % 360) - 180;
    }

    function zoomAround(screenX, screenY, nextZoom) {
      const cfg = providerConfig();
      const clamped = Math.max(1.8, Math.min(cfg.maxZoom, nextZoom));
      const worldX = lonToX(cam.lon, cam.zoom) + (screenX - W / 2);
      const worldY = latToY(cam.lat, cam.zoom) + (screenY - H / 2);
      const anchorLat = yToLat(worldY, cam.zoom);
      const anchorLon = xToLon(worldX, cam.zoom);
      cam.zoom = clamped;
      const newCx = lonToX(anchorLon, clamped) - (screenX - W / 2);
      const newCy = latToY(anchorLat, clamped) - (screenY - H / 2);
      cam.lat = clampLat(yToLat(newCy, clamped));
      cam.lon = ((xToLon(newCx, clamped) + 540) % 360) - 180;
      requestDraw();
    }

    canvas.addEventListener("pointerdown", (e) => {
      canvas.setPointerCapture(e.pointerId);
      targetCam = null;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 1) {
        gesture = { kind: "pan", x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY, moved: false };
      } else if (ptrs.size === 2) {
        const [a, b] = [...ptrs.values()];
        gesture = {
          kind: "pinch",
          dist: Math.max(10, Math.hypot(a.x - b.x, a.y - b.y)),
          cx: (a.x + b.x) / 2,
          cy: (a.y + b.y) / 2,
          startZoom: cam.zoom,
          moved: true,
        };
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!ptrs.has(e.pointerId) || !gesture) return;
      ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptrs.size === 2 && gesture.kind === "pinch") {
        const [a, b] = [...ptrs.values()];
        const dist = Math.max(10, Math.hypot(a.x - b.x, a.y - b.y));
        const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
        const rect = canvas.getBoundingClientRect();
        panByPixels(cx - gesture.cx, cy - gesture.cy);
        const zDelta = Math.log2(dist / gesture.dist);
        zoomAround(cx - rect.left, cy - rect.top, cam.zoom + zDelta);
        gesture.dist = dist;
        gesture.cx = cx;
        gesture.cy = cy;
        requestDraw();
      } else if (ptrs.size === 1 && gesture.kind === "pan") {
        const dx = e.clientX - gesture.x, dy = e.clientY - gesture.y;
        if (Math.hypot(e.clientX - gesture.startX, e.clientY - gesture.startY) > 6) gesture.moved = true;
        panByPixels(dx, dy);
        gesture.x = e.clientX;
        gesture.y = e.clientY;
        requestDraw();
      }
    });

    function onPointerEnd(e) {
      if (!ptrs.delete(e.pointerId)) return;
      if (ptrs.size === 1) {
        const [rem] = [...ptrs.values()];
        gesture = { kind: "pan", x: rem.x, y: rem.y, startX: rem.x, startY: rem.y, moved: true };
        return;
      }
      const g = gesture;
      gesture = null;
      if (!g || g.moved || e.type === "pointercancel") return;

      const rect = canvas.getBoundingClientRect();
      const tx = e.clientX - rect.left, ty = e.clientY - rect.top;

      // Hit-test clusters in browse mode
      if (!trailMode) {
        for (let i = clusters.length - 1; i >= 0; i--) {
          const cl = clusters[i];
          const hit = tx >= cl.sx - 28 && tx <= cl.sx + 28 && ty >= cl.sy - 60 && ty <= cl.sy + 4;
          if (hit) {
            selectedCluster = cl;
            const spread = cl.items.length > 1 && cam.zoom < 14;
            openSheetForItems(cl.items, shortPlaceName(cl.loc, zh), spread);
            targetCam = { lat: cl.lat, lon: cl.lon, zoom: cam.zoom };
            requestDraw();
            return;
          }
        }
        if (selectedCluster) closeSheet();
      }

      // Double-tap zooms in smoothly
      const now = Date.now();
      if (now - lastTapTime < 280) {
        lastTapTime = 0;
        const cfg = providerConfig();
        const nextZ = Math.min(cfg.maxZoom, cam.zoom + 1.8);
        const worldX = lonToX(cam.lon, cam.zoom) + (tx - W / 2);
        const worldY = latToY(cam.lat, cam.zoom) + (ty - H / 2);
        targetCam = { lat: clampLat(yToLat(worldY, cam.zoom)), lon: xToLon(worldX, cam.zoom), zoom: nextZ };
        requestDraw();
      } else {
        lastTapTime = now;
      }
    }
    canvas.addEventListener("pointerup", onPointerEnd);
    canvas.addEventListener("pointercancel", onPointerEnd);
    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      targetCam = null;
      const rect = canvas.getBoundingClientRect();
      zoomAround(e.clientX - rect.left, e.clientY - rect.top, cam.zoom + (e.deltaY < 0 ? 0.65 : -0.65));
    }, { passive: false });

    // ------------------------------------------------------------------ UI Event Bindings
    root.addEventListener("click", (e) => {
      const btn = e.target.closest("[data-act]");
      if (!btn) return;
      const act = btn.dataset.act;
      if (act === "close") onClose();
      else if (act === "fit") fitAll(true);
      else if (act === "style") {
        mapStyle = mapStyle === "dark" ? "light" : mapStyle === "light" ? "sat" : "dark";
        syncStyleBtn();
        requestDraw();
      } else if (act === "trail") {
        if (trailMode) exitTrail();
        else enterTrail();
      } else if (act === "play-toggle") {
        if (!trajectory) return;
        if (trailTimeMs >= trajectory.totalMs) {
          trailTimeMs = 0;
          summaryDismissed = false;
          summaryEl.hidden = true;
          lastStopShown = -1;
        }
        trailPlaying = !trailPlaying;
        lastFrameAt = performance.now();
        syncTrailControls();
        requestDraw();
      } else if (act === "replay") {
        if (!trajectory) return;
        trailTimeMs = 0;
        summaryDismissed = false;
        summaryEl.hidden = true;
        lastStopShown = -1;
        lastClockKey = "";
        trailPlaying = true;
        lastFrameAt = performance.now();
        syncTrailControls();
        if (!dynamicFollow) fitAll(true);
        requestDraw();
      } else if (act === "follow") {
        dynamicFollow = !dynamicFollow;
        syncTrailControls();
        if (!dynamicFollow) fitAll(true);
        requestDraw();
      } else if (act === "overlap") {
        overlapMode = overlapMode === "both" ? "depth" : overlapMode === "depth" ? "width" : "both";
        syncTrailControls();
        requestDraw();
      } else if (act === "close-sheet") {
        closeSheet();
      } else if (act === "zoom-cluster" && selectedCluster) {
        const coords = selectedCluster.items.map((p) => projectCoord(p[G_LAT], p[G_LON], useGcj02));
        const next = computeFitCamera(coords, 112, 210);
        targetCam = { ...next, zoom: Math.max(next.zoom, Math.min(16, cam.zoom + 2.2)) };
        requestDraw();
      } else if (act === "open-stop" && activeStopForTap) {
        trailPlaying = false;
        syncTrailControls();
        onOpenMedia(activeStopForTap.items, 0);
      } else if (act === "close-summary") {
        summaryDismissed = true;
        summaryEl.hidden = true;
        requestDraw();
      }
    });

    yearSel.onchange = () => {
      filterYear = yearSel.value;
      filterMonth = "";
      rebuildMonthOptions();
      applyFilter(true);
    };
    monthSel.onchange = () => {
      filterMonth = monthSel.value;
      applyFilter(true);
    };

    progressEl.oninput = () => {
      if (!trajectory) return;
      trailPlaying = false;
      summaryDismissed = true;
      summaryEl.hidden = true;
      trailTimeMs = (Number(progressEl.value) / 1000) * trajectory.totalMs;
      syncTrailControls();
      requestDraw();
    };
    speedEl.oninput = () => {
      trailSpeed = speedFromSlider(Number(speedEl.value) / 1000);
      speedValEl.textContent = formatSpeed(trailSpeed);
    };

    window.addEventListener("resize", () => { if (open) resize(); });

    return {
      show() {
        open = true;
        root.hidden = false;
        resize();
        if (!loadedOnce) void loadGeo();
        else requestDraw();
      },
      hide() {
        open = false;
        trailPlaying = false;
        root.hidden = true;
        if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
      },
      refresh() {
        if (loadedOnce) void loadGeo();
      },
      isOpen() { return open; },
    };
  }

  global.createShibaLanMap = createLanMap;
})(window);

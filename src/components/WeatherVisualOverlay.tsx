import { X } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import type { PhotoWeather } from "../lib/api";
import { type MessageKey, useLang, useT } from "../lib/i18n";
import { useUi } from "../lib/store";
import { formatTemp, weatherConditionLabel } from "../lib/weather";
import {
  buildWeatherScene,
  type PhotoToneInput,
  rgba,
  type WeatherScene,
} from "../lib/weatherVisual";
import { WeatherIcon } from "./PhotoWeatherCard";
import { cx } from "./ui";

interface RainDrop {
  x: number;
  y: number;
  len: number;
  speed: number;
  depth: number;
  width: number;
  alpha: number;
  accent: boolean;
}

interface SplashRing {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  alpha: number;
}

interface SnowFlake {
  x: number;
  y: number;
  radius: number;
  speedY: number;
  swayAmp: number;
  swayFreq: number;
  phase: number;
  alpha: number;
  depth: number;
}

interface CloudPuff {
  x: number;
  y: number;
  rx: number;
  ry: number;
  speed: number;
  alpha: number;
}

interface FogBand {
  x: number;
  y: number;
  rx: number;
  ry: number;
  speed: number;
  phase: number;
  alpha: number;
}

interface Star {
  x: number;
  y: number;
  radius: number;
  phase: number;
  speed: number;
  bright: boolean;
  tint: string;
}

interface ShootingStar {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  maxLife: number;
  nextAt: number;
}

interface SunMote {
  x: number;
  y: number;
  radius: number;
  vx: number;
  vy: number;
  phase: number;
  alpha: number;
}

interface WindStreak {
  x: number;
  y: number;
  len: number;
  amp: number;
  speed: number;
  life: number;
  maxLife: number;
  alpha: number;
}

interface LightningState {
  nextAt: number;
  flash: number;
  boltAlpha: number;
  boltPoints: [number, number][];
}

function createSoftPuffSprite(rgb: [number, number, number], peakAlpha: number): HTMLCanvasElement {
  const size = 160;
  const off = document.createElement("canvas");
  off.width = size;
  off.height = size;
  const ctx = off.getContext("2d");
  if (!ctx) return off;
  const g = ctx.createRadialGradient(
    size / 2,
    size / 2,
    size * 0.04,
    size / 2,
    size / 2,
    size * 0.5,
  );
  g.addColorStop(0, rgba(rgb, peakAlpha));
  g.addColorStop(0.55, rgba(rgb, peakAlpha * 0.48));
  g.addColorStop(1, rgba(rgb, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return off;
}

function createSnowSprite(
  coreRgb: [number, number, number],
  haloRgb: [number, number, number],
): HTMLCanvasElement {
  const size = 32;
  const off = document.createElement("canvas");
  off.width = size;
  off.height = size;
  const ctx = off.getContext("2d");
  if (!ctx) return off;
  const g = ctx.createRadialGradient(16, 16, 1, 16, 16, 15);
  g.addColorStop(0, rgba(coreRgb, 0.96));
  g.addColorStop(0.45, rgba(haloRgb, 0.65));
  g.addColorStop(1, rgba(haloRgb, 0));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return off;
}

function generateBolt(w: number, h: number): [number, number][] {
  const startX =
    Math.random() < 0.5
      ? w * (0.12 + Math.random() * 0.22)
      : w * (0.66 + Math.random() * 0.22);
  const pts: [number, number][] = [[startX, 0]];
  let cx = startX;
  let cy = 0;
  const steps = 6 + Math.floor(Math.random() * 4);
  const maxY = h * (0.28 + Math.random() * 0.16);
  for (let i = 1; i <= steps; i++) {
    cx += (Math.random() - 0.5) * 46;
    cy = (maxY * i) / steps;
    pts.push([cx, cy]);
  }
  return pts;
}

/** Attenuate particles right over the center of the photo (stronger for indoor-metered shots). */
function centerSoftening(
  x: number,
  y: number,
  w: number,
  h: number,
  centerFloor: number,
): number {
  const nx = (x - w * 0.5) / Math.max(1, w * 0.5);
  const ny = (y - h * 0.5) / Math.max(1, h * 0.5);
  const dist2 = nx * nx + ny * ny;
  return dist2 < 0.4 ? centerFloor + (dist2 / 0.4) * (1 - centerFloor) : 1;
}

function runWeatherCanvas(canvas: HTMLCanvasElement, scene: WeatherScene): () => void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return () => {};

  let width = 1;
  let height = 1;
  let dpr = 1;

  const { palette } = scene;
  const rain: RainDrop[] = [];
  const splashes: SplashRing[] = [];
  const snow: SnowFlake[] = [];
  const clouds: CloudPuff[] = [];
  const fogs: FogBand[] = [];
  const stars: Star[] = [];
  const motes: SunMote[] = [];
  const streaks: WindStreak[] = [];

  const cloudSprite = createSoftPuffSprite(palette.cloudRgb, scene.isNight ? 0.68 : 0.76);
  const fogSprite = createSoftPuffSprite(palette.fogRgb, 0.68);
  const snowSprite = createSnowSprite(palette.snowRgb, palette.snowHaloRgb);

  const shooting: ShootingStar = {
    active: false,
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    life: 0,
    maxLife: 0.9,
    nextAt: 2.8 + Math.random() * 4.5,
  };

  const lightning: LightningState = {
    nextAt: 2.2 + Math.random() * 4.5,
    flash: 0,
    boltAlpha: 0,
    boltPoints: [],
  };

  const seedParticles = () => {
    rain.length = 0;
    splashes.length = 0;
    snow.length = 0;
    clouds.length = 0;
    fogs.length = 0;
    stars.length = 0;
    motes.length = 0;
    streaks.length = 0;

    const isDrizzle = scene.kind === "drizzle";
    for (let i = 0; i < scene.rainCount; i++) {
      const depth = 0.35 + Math.random() * 0.65;
      rain.push({
        x: Math.random() * (width + 240) - 120,
        y: Math.random() * height,
        len: (isDrizzle ? 11 : 18) * depth + Math.random() * (isDrizzle ? 8 : 16),
        speed: (isDrizzle ? 430 : 680) * (0.65 + depth * 0.65),
        depth,
        width: (isDrizzle ? 0.8 : 1.0) + depth * (isDrizzle ? 0.45 : 0.85),
        alpha: ((isDrizzle ? 0.14 : 0.18) + depth * (isDrizzle ? 0.18 : 0.28)) * palette.rainAlphaScale,
        accent: Math.random() < 0.32,
      });
    }

    for (let i = 0; i < scene.snowCount; i++) {
      const depth = 0.3 + Math.random() * 0.7;
      const isBokeh = Math.random() < 0.14;
      snow.push({
        x: Math.random() * width,
        y: Math.random() * height,
        radius: isBokeh ? 5.5 + Math.random() * 5.5 : 1.4 + depth * 2.8,
        speedY: (28 + depth * 56) * (0.75 + scene.intensity * 0.45),
        swayAmp: 12 + Math.random() * 26,
        swayFreq: 0.7 + Math.random() * 1.1,
        phase: Math.random() * Math.PI * 2,
        alpha: (isBokeh ? 0.18 + Math.random() * 0.16 : 0.35 + depth * 0.45) * palette.rainAlphaScale,
        depth,
      });
    }

    for (let i = 0; i < scene.cloudCount; i++) {
      clouds.push({
        x: Math.random() * (width + 420) - 210,
        y: height * (0.04 + Math.random() * 0.34),
        rx: 150 + Math.random() * 240,
        ry: 58 + Math.random() * 88,
        speed: (8 + Math.random() * 14) * (0.55 + scene.windFactor * 0.8),
        alpha: (0.055 + Math.random() * 0.085) * scene.cloudFactor * palette.glowScale,
      });
    }

    for (let i = 0; i < scene.fogBandCount; i++) {
      const isLower = i % 3 !== 0;
      fogs.push({
        x: Math.random() * (width + 500) - 250,
        y: isLower
          ? height * (0.64 + Math.random() * 0.32)
          : height * (0.08 + Math.random() * 0.26),
        rx: width * (0.28 + Math.random() * 0.28),
        ry: height * (0.12 + Math.random() * 0.12),
        speed: (6 + Math.random() * 10) * (Math.random() < 0.5 ? 1 : -0.7),
        phase: Math.random() * Math.PI * 2,
        alpha:
          (scene.kind === "fog" ? 0.1 + Math.random() * 0.08 : 0.05 + Math.random() * 0.04) *
          palette.glowScale,
      });
    }

    for (let i = 0; i < scene.starCount; i++) {
      const yBias = Math.pow(Math.random(), 1.55);
      stars.push({
        x: Math.random() * width,
        y: yBias * height * 0.68,
        radius: 0.7 + Math.random() * 1.4,
        phase: Math.random() * Math.PI * 2,
        speed: 0.9 + Math.random() * 2.1,
        bright: Math.random() < 0.14,
        tint: palette.starTints[i % palette.starTints.length]!,
      });
    }

    for (let i = 0; i < scene.moteCount; i++) {
      motes.push({
        x: Math.random() * width,
        y: Math.random() * height,
        radius: 1.2 + Math.random() * 2.8,
        vx: (6 + Math.random() * 14) * scene.windFactor,
        vy: -4 - Math.random() * 10,
        phase: Math.random() * Math.PI * 2,
        alpha: (0.12 + Math.random() * 0.22) * palette.glowScale,
      });
    }

    for (let i = 0; i < scene.windStreakCount; i++) {
      streaks.push({
        x: Math.random() * width,
        y: height * (0.1 + Math.random() * 0.8),
        len: 120 + Math.random() * 220,
        amp: (Math.random() - 0.5) * 34,
        speed: (220 + Math.random() * 260) * scene.windFactor,
        life: Math.random() * 2.4,
        maxLife: 1.5 + Math.random() * 1.4,
        alpha: (0.1 + Math.random() * 0.14) * palette.rainAlphaScale,
      });
    }
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    const nextW = Math.max(1, Math.round(rect.width));
    const nextH = Math.max(1, Math.round(rect.height));
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
    if (nextW === width && nextH === height && nextDpr === dpr) return;
    width = nextW;
    height = nextH;
    dpr = nextDpr;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    seedParticles();
  };

  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(canvas);

  let raf = 0;
  let last = performance.now();
  let elapsed = 0;

  const tick = (now: number) => {
    raf = requestAnimationFrame(tick);
    if (document.hidden) {
      last = now;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
    last = now;
    elapsed += dt;

    ctx.clearRect(0, 0, width, height);

    // 1. Volumetric Sunbeams & Lens-Flare Bokeh Rings (adapted to Scene EV100 & Color Temperature)
    if (scene.hasSunbeams && palette.sunStrength > 0.05) {
      const ox = width * 0.88;
      const oy = -height * 0.08;
      const s = palette.sunStrength;
      ctx.save();
      ctx.globalCompositeOperation = "screen";

      const halo = ctx.createRadialGradient(
        ox,
        oy + height * 0.08,
        8,
        ox,
        oy + height * 0.08,
        Math.max(width, height) * 0.56,
      );
      halo.addColorStop(0, rgba(palette.sunRgb, 0.17 * s));
      halo.addColorStop(0.38, rgba(palette.flareRgb, 0.072 * s));
      halo.addColorStop(1, rgba(palette.flareRgb, 0));
      ctx.fillStyle = halo;
      ctx.fillRect(0, 0, width, height);

      const rayCount = 5;
      const rayLen = Math.hypot(width, height) * 0.88;
      for (let i = 0; i < rayCount; i++) {
        const baseAngle =
          Math.PI * 0.58 + i * 0.145 + Math.sin(elapsed * 0.25 + i * 1.3) * 0.025;
        const spread = 0.048 + (i % 2) * 0.022;
        const pulse = 0.55 + 0.45 * Math.sin(elapsed * 0.55 + i * 1.7);
        const alpha = 0.044 * s * pulse;
        const x1 = ox + Math.cos(baseAngle - spread) * rayLen;
        const y1 = oy + Math.sin(baseAngle - spread) * rayLen;
        const x2 = ox + Math.cos(baseAngle + spread) * rayLen;
        const y2 = oy + Math.sin(baseAngle + spread) * rayLen;

        const g = ctx.createLinearGradient(ox, oy, (x1 + x2) * 0.5, (y1 + y2) * 0.5);
        g.addColorStop(0, rgba(palette.sunRgb, alpha * 1.65));
        g.addColorStop(0.55, rgba(palette.flareRgb, alpha * 0.55));
        g.addColorStop(1, rgba(palette.flareRgb, 0));
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.closePath();
        ctx.fill();
      }

      const flareT = [0.22, 0.38, 0.56];
      const flareR = [28, 16, 42];
      for (let i = 0; i < flareT.length; i++) {
        const t = flareT[i]! + Math.sin(elapsed * 0.35 + i) * 0.01;
        const fx = ox + (width * 0.2 - ox) * t;
        const fy = oy + height * 0.1 + (height * 0.85 - oy) * t;
        const r = flareR[i]!;
        const fg = ctx.createRadialGradient(fx, fy, r * 0.15, fx, fy, r);
        fg.addColorStop(0, rgba(palette.sunRgb, 0.055 * s));
        fg.addColorStop(0.75, rgba(palette.flareRgb, 0.028 * s));
        fg.addColorStop(1, rgba(palette.flareRgb, 0));
        ctx.fillStyle = fg;
        ctx.beginPath();
        ctx.arc(fx, fy, r, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // 2. Twinkling Starfield + Occasional Shooting Star
    if (stars.length > 0) {
      for (const s of stars) {
        const twinkle = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(elapsed * s.speed + s.phase));
        const a =
          (s.bright ? 0.82 : 0.48) *
          twinkle *
          centerSoftening(s.x, s.y, width, height, palette.centerClearance);
        ctx.fillStyle = s.tint;
        ctx.globalAlpha = a;
        ctx.beginPath();
        ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
        ctx.fill();

        if (s.bright && twinkle > 0.72) {
          const arm = s.radius * 3.6;
          ctx.strokeStyle = s.tint;
          ctx.globalAlpha = a * 0.5;
          ctx.lineWidth = 0.75;
          ctx.beginPath();
          ctx.moveTo(s.x - arm, s.y);
          ctx.lineTo(s.x + arm, s.y);
          ctx.moveTo(s.x, s.y - arm);
          ctx.lineTo(s.x, s.y + arm);
          ctx.stroke();
        }
      }
      ctx.globalAlpha = 1;

      if (scene.hasShootingStars) {
        if (!shooting.active && elapsed >= shooting.nextAt) {
          shooting.active = true;
          shooting.life = 0;
          shooting.maxLife = 0.65 + Math.random() * 0.4;
          const fromRight = Math.random() < 0.65;
          shooting.x = fromRight
            ? width * (0.55 + Math.random() * 0.38)
            : width * (0.08 + Math.random() * 0.32);
          shooting.y = height * (0.04 + Math.random() * 0.22);
          const dir = fromRight ? -1 : 1;
          shooting.vx = dir * (380 + Math.random() * 220);
          shooting.vy = 160 + Math.random() * 110;
        }
        if (shooting.active) {
          shooting.life += dt;
          shooting.x += shooting.vx * dt;
          shooting.y += shooting.vy * dt;
          const p = shooting.life / shooting.maxLife;
          if (p >= 1) {
            shooting.active = false;
            shooting.nextAt = elapsed + 6 + Math.random() * 6.5;
          } else {
            const fade = Math.sin(p * Math.PI);
            const tailX = shooting.x - shooting.vx * 0.16;
            const tailY = shooting.y - shooting.vy * 0.16;
            const sg = ctx.createLinearGradient(shooting.x, shooting.y, tailX, tailY);
            sg.addColorStop(0, `rgba(255, 255, 255, ${(0.85 * fade).toFixed(3)})`);
            sg.addColorStop(0.4, rgba(palette.windRgb, 0.35 * fade));
            sg.addColorStop(1, rgba(palette.windRgb, 0));
            ctx.strokeStyle = sg;
            ctx.lineWidth = 1.6;
            ctx.beginPath();
            ctx.moveTo(shooting.x, shooting.y);
            ctx.lineTo(tailX, tailY);
            ctx.stroke();
          }
        }
      }
    }

    // 3. Soft Drifting Cloud Puffs
    if (clouds.length > 0) {
      for (const c of clouds) {
        c.x += c.speed * dt;
        if (c.x - c.rx > width + 60) {
          c.x = -c.rx - 40;
          c.y = height * (0.04 + Math.random() * 0.34);
        }
        ctx.globalAlpha = c.alpha;
        ctx.drawImage(cloudSprite, c.x - c.rx, c.y - c.ry, c.rx * 2, c.ry * 2);
      }
      ctx.globalAlpha = 1;
    }

    // 4. Layered Drifting Mist / Fog Bands
    if (fogs.length > 0) {
      for (const f of fogs) {
        f.x += f.speed * dt;
        if (f.speed > 0 && f.x - f.rx > width + 80) f.x = -f.rx - 60;
        if (f.speed < 0 && f.x + f.rx < -80) f.x = width + f.rx + 60;
        const breathe = 0.78 + 0.22 * Math.sin(elapsed * 0.4 + f.phase);
        ctx.globalAlpha = f.alpha * breathe;
        ctx.drawImage(fogSprite, f.x - f.rx, f.y - f.ry, f.rx * 2, f.ry * 2);
      }
      ctx.globalAlpha = 1;
    }

    // 5. Distant Thunder / Lightning Pulse
    if (scene.hasLightning) {
      if (elapsed >= lightning.nextAt) {
        lightning.flash = 0.16 * palette.glowScale;
        lightning.boltAlpha = 0.72;
        lightning.boltPoints = generateBolt(width, height);
        lightning.nextAt = elapsed + 5 + Math.random() * 6.5;
      }
      if (lightning.flash > 0.002) {
        const lg = ctx.createLinearGradient(0, 0, 0, height * 0.65);
        lg.addColorStop(0, rgba(palette.lightningRgb, lightning.flash));
        lg.addColorStop(1, rgba(palette.lightningRgb, 0));
        ctx.fillStyle = lg;
        ctx.fillRect(0, 0, width, height * 0.65);
        lightning.flash *= Math.pow(0.06, dt);
      }
      if (lightning.boltAlpha > 0.02 && lightning.boltPoints.length > 1) {
        ctx.save();
        ctx.strokeStyle = rgba(palette.lightningRgb, lightning.boltAlpha);
        ctx.lineWidth = 1.6;
        ctx.shadowColor = rgba(palette.lightningRgb, 0.75);
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.moveTo(lightning.boltPoints[0]![0], lightning.boltPoints[0]![1]);
        for (let i = 1; i < lightning.boltPoints.length; i++) {
          ctx.lineTo(lightning.boltPoints[i]![0], lightning.boltPoints[i]![1]);
        }
        ctx.stroke();
        ctx.restore();
        lightning.boltAlpha *= Math.pow(0.015, dt);
      }
    }

    // 6. Tone-Harmonized Slanted Rain Streaks + Subtle Bottom Splashes
    if (rain.length > 0) {
      const slantX = 0.12 + scene.windFactor * 0.24;
      ctx.lineCap = "round";
      for (const d of rain) {
        const vx = d.speed * slantX;
        const vy = d.speed;
        d.x += vx * dt;
        d.y += vy * dt;

        if (d.y > height + 24 || d.x > width + 140) {
          if (d.depth > 0.78 && splashes.length < 22 && d.x > 0 && d.x < width) {
            splashes.push({
              x: d.x,
              y: height - 4 - Math.random() * 28,
              radius: 1.5,
              maxRadius: 9 + Math.random() * 9,
              alpha: 0.24 * palette.rainAlphaScale,
            });
          }
          d.y = -20 - Math.random() * 60;
          d.x = Math.random() * (width + 260) - 180;
        }

        const dx = d.len * slantX;
        const dy = d.len;
        const alpha =
          d.alpha * centerSoftening(d.x, d.y, width, height, palette.centerClearance);
        const rgb = d.accent ? palette.rainAccentRgb : palette.rainRgb;
        ctx.strokeStyle = rgba(rgb, alpha);
        ctx.lineWidth = d.width;
        ctx.beginPath();
        ctx.moveTo(d.x, d.y);
        ctx.lineTo(d.x - dx, d.y - dy);
        ctx.stroke();
      }

      for (let i = splashes.length - 1; i >= 0; i--) {
        const sp = splashes[i]!;
        sp.radius += dt * 36;
        sp.alpha *= Math.pow(0.04, dt);
        if (sp.radius >= sp.maxRadius || sp.alpha < 0.015) {
          splashes.splice(i, 1);
          continue;
        }
        ctx.strokeStyle = rgba(palette.rainAccentRgb, sp.alpha);
        ctx.lineWidth = 0.9;
        ctx.beginPath();
        ctx.ellipse(sp.x, sp.y, sp.radius, sp.radius * 0.34, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
    }

    // 7. Multi-depth Drifting Snowflakes
    if (snow.length > 0) {
      const driftX = 18 * scene.windFactor;
      for (const fl of snow) {
        fl.y += fl.speedY * dt;
        fl.x += (driftX + Math.sin(elapsed * fl.swayFreq + fl.phase) * fl.swayAmp) * dt;
        if (fl.y > height + 16) {
          fl.y = -12 - Math.random() * 24;
          fl.x = Math.random() * width;
        }
        if (fl.x > width + 20) fl.x = -16;
        if (fl.x < -20) fl.x = width + 16;

        const r = fl.radius;
        ctx.globalAlpha =
          fl.alpha * centerSoftening(fl.x, fl.y, width, height, palette.centerClearance);
        ctx.drawImage(snowSprite, fl.x - r, fl.y - r, r * 2, r * 2);
      }
      ctx.globalAlpha = 1;
    }

    // 8. Floating Sunlit Dust Motes / Mist Specks
    if (motes.length > 0) {
      for (const m of motes) {
        m.x += (m.vx + Math.sin(elapsed * 0.7 + m.phase) * 5) * dt;
        m.y += (m.vy + Math.cos(elapsed * 0.6 + m.phase) * 4) * dt;
        if (m.x > width + 10) m.x = -8;
        if (m.y < -10) m.y = height + 8;
        const pulse = 0.45 + 0.55 * Math.sin(elapsed * 1.1 + m.phase);
        const a =
          m.alpha * pulse * centerSoftening(m.x, m.y, width, height, palette.centerClearance);
        ctx.fillStyle = rgba(palette.moteRgb, a);
        ctx.beginPath();
        ctx.arc(m.x, m.y, m.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // 9. Aerodynamic Wind Ribbons
    if (streaks.length > 0) {
      ctx.lineCap = "round";
      for (const st of streaks) {
        st.life += dt;
        st.x += st.speed * dt;
        if (st.life >= st.maxLife || st.x - st.len > width + 40) {
          st.life = 0;
          st.x = -st.len - Math.random() * 140;
          st.y = height * (0.1 + Math.random() * 0.8);
          st.maxLife = 1.4 + Math.random() * 1.4;
        }
        const env = Math.sin((st.life / st.maxLife) * Math.PI);
        const x0 = st.x - st.len;
        const x1 = st.x;
        const cx = (x0 + x1) * 0.5;
        const cy = st.y + st.amp;
        const wg = ctx.createLinearGradient(x0, st.y, x1, st.y);
        wg.addColorStop(0, rgba(palette.windRgb, 0));
        wg.addColorStop(0.5, rgba(palette.windRgb, st.alpha * env));
        wg.addColorStop(1, rgba(palette.windRgb, 0));
        ctx.strokeStyle = wg;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.moveTo(x0, st.y);
        ctx.quadraticCurveTo(cx, cy, x1, st.y);
        ctx.stroke();
      }
    }
  };

  raf = requestAnimationFrame(tick);

  return () => {
    cancelAnimationFrame(raf);
    observer.disconnect();
  };
}

export interface WeatherVisualOverlayProps {
  weather: PhotoWeather;
  tone?: PhotoToneInput | null;
  hudHidden?: boolean;
  onClose?: () => void;
}

export function WeatherVisualOverlay({
  weather,
  tone,
  hudHidden = false,
  onClose,
}: WeatherVisualOverlayProps) {
  const t = useT();
  const lang = useLang();
  const weatherUnit = useUi((s) => s.weatherUnit);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const colorPalette = tone?.colorPalette ?? null;
  const lightValue = tone?.lightValue ?? null;
  const exposureBias = tone?.exposureBias ?? null;
  const lightSource = tone?.lightSource ?? null;
  const whiteBalance = tone?.whiteBalance ?? null;

  const scene = useMemo(
    () =>
      buildWeatherScene(weather, {
        colorPalette,
        lightValue,
        exposureBias,
        lightSource,
        whiteBalance,
      }),
    [weather, colorPalette, lightValue, exposureBias, lightSource, whiteBalance],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    return runWeatherCanvas(canvas, scene);
  }, [scene]);

  const conditionText = weatherConditionLabel(weather, lang);
  const timeText = weather.is_hourly
    ? `${String(weather.hour).padStart(2, "0")}:00`
    : t("weather.daySummary");

  const { atmosphere } = scene;
  const moodTag = atmosphere.isSunshower
    ? t("weather.tone.sunshower")
    : atmosphere.isIndoorSoftened
      ? t("weather.tone.indoor")
      : atmosphere.profile !== "neutral"
        ? t(`weather.tone.${atmosphere.profile}` as MessageKey)
        : null;

  const pillTooltip = [
    conditionText,
    atmosphere.lightValue !== null && atmosphere.lightTier
      ? `EV ${atmosphere.lightValue.toFixed(1)} · ${t(`info.vis.light.${atmosphere.lightTier}` as MessageKey)}`
      : null,
    atmosphere.exposureBias !== null
      ? `${atmosphere.exposureBias > 0 ? "+" : ""}${+atmosphere.exposureBias.toFixed(1)} EV`
      : null,
    `${atmosphere.kelvin}K`,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div
      className="anim-fade pointer-events-none absolute inset-0 z-10 overflow-hidden"
      aria-hidden={!onClose}
    >
      {/* Subtle tone-harmonized atmospheric edge lighting */}
      <div
        className="absolute inset-0"
        style={{
          background: `radial-gradient(ellipse 85% 42% at 50% 0%, ${scene.topGlow}, transparent 72%), radial-gradient(ellipse 90% 38% at 50% 100%, ${scene.bottomGlow}, transparent 75%)`,
        }}
      />

      {/* Real-time weather particle canvas */}
      <canvas ref={canvasRef} className="absolute inset-0 block size-full" />

      {/* Minimal floating weather pill showing weather + fused EV/tone mood */}
      <div
        title={pillTooltip}
        className={cx(
          "pointer-events-auto absolute bottom-3.5 left-4 flex items-center gap-1.5 rounded-full border border-white/[0.12] bg-black/45 px-2.5 py-1 text-[11.5px] text-white/90 shadow-lg backdrop-blur-md transition-opacity duration-300",
          hudHidden ? "opacity-45 hover:opacity-100" : "opacity-90 hover:opacity-100",
        )}
      >
        <WeatherIcon icon={weather.icon} size={13.5} />
        {typeof weather.temp_c === "number" && (
          <span className="tabular font-medium text-white">
            {formatTemp(weather.temp_c, weatherUnit)}
          </span>
        )}
        <span className="max-w-[130px] truncate text-white/80">{conditionText}</span>
        {moodTag && (
          <span className="rounded bg-white/[0.1] px-1.5 py-0.2 text-[10px] text-white/75">
            {moodTag}
          </span>
        )}
        <span className="tabular text-[10.5px] text-white/50">{timeText}</span>
        {onClose && (
          <button
            type="button"
            title={t("weather.visualOff")}
            aria-label={t("weather.visualOff")}
            onClick={onClose}
            className="ml-0.5 inline-flex size-4 items-center justify-center rounded-full text-white/50 transition hover:bg-white/15 hover:text-white"
          >
            <X size={10.5} />
          </button>
        )}
      </div>
    </div>
  );
}

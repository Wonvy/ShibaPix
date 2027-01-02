import {
  computeApertureVisual,
  computeEvVisual,
  computeFocalVisual,
  computeIsoVisual,
  computeShutterVisual,
  parseApertureNumber,
  parseFocalMm,
  parseShutterSeconds,
} from "../lib/exposureVisual";
import { type MessageKey, useT } from "../lib/i18n";
import { cx } from "./ui";

export interface PhotoExposureVisualProps {
  fNumber?: number | null;
  apertureText?: string | null;
  exposureTime?: number | null;
  shutterText?: string | null;
  iso?: number | null;
  focalLength?: number | null;
  focalText?: string | null;
  focalLength35mm?: number | null;
  exposureBias?: number | null;
  lightValue?: number | null;
  /** `true` inside Lightbox's dark PhotoInfoPanel; `false` inside theme-adaptive InspectorDrawer. */
  dark?: boolean;
}

const signed = (n: number, digits = 1) => `${n > 0 ? "+" : ""}${+n.toFixed(digits)}`;

/**
 * 8-blade camera iris diaphragm SVG whose inner pupil physically opens (`f/1.2`) and stops down (`f/16+`).
 */
function ApertureIrisSvg({ openRatio, dark }: { openRatio: number; dark: boolean }) {
  const cx0 = 22;
  const cy0 = 22;
  const outerR = 18.5;
  const pupilR = 3.2 + openRatio * 11.4; // 3.2px (f/22) .. 14.6px (f/1.0)
  const blades = 8;
  const strokeCol = dark ? "rgba(255,255,255,0.28)" : "var(--line-strong)";
  const bladeFill = dark ? "rgba(255,255,255,0.09)" : "rgba(128,128,138,0.13)";

  // Chord lines tangent to the inner pupil circle create authentic overlapping iris blades.
  const lines: { x1: number; y1: number; x2: number; y2: number }[] = [];
  for (let i = 0; i < blades; i++) {
    const a = (i * 2 * Math.PI) / blades;
    const tx = cx0 + pupilR * Math.cos(a);
    const ty = cy0 + pupilR * Math.sin(a);
    // Tangent ray extending outward to the outer barrel circle
    const dx = -Math.sin(a);
    const dy = Math.cos(a);
    const chordLen = Math.sqrt(Math.max(0, outerR * outerR - pupilR * pupilR));
    lines.push({
      x1: tx - dx * 1.2,
      y1: ty - dy * 1.2,
      x2: tx + dx * chordLen,
      y2: ty + dy * chordLen,
    });
  }

  return (
    <svg width="44" height="44" viewBox="0 0 44 44" className="shrink-0" aria-hidden>
      <defs>
        <clipPath id={`iris-clip-${Math.round(openRatio * 1000)}`}>
          <circle cx={cx0} cy={cy0} r={outerR} />
        </clipPath>
      </defs>
      {/* stopped-down blade ring */}
      <circle cx={cx0} cy={cy0} r={outerR} fill={bladeFill} stroke={strokeCol} strokeWidth="1.2" />
      <g clipPath={`url(#iris-clip-${Math.round(openRatio * 1000)})`}>
        {lines.map((l, idx) => (
          <line
            key={idx}
            x1={l.x1}
            y1={l.y1}
            x2={l.x2}
            y2={l.y2}
            stroke={dark ? "rgba(255,255,255,0.42)" : "var(--fg-3)"}
            strokeWidth="1.15"
            strokeLinecap="round"
          />
        ))}
      </g>
      {/* Illuminated optical pupil opening */}
      <circle
        cx={cx0}
        cy={cy0}
        r={pupilR}
        fill={dark ? "rgba(251, 191, 36, 0.18)" : "var(--accent-soft)"}
        stroke={dark ? "#fbbf24" : "var(--accent)"}
        strokeWidth="1.4"
      />
    </svg>
  );
}

/**
 * Semi-circular camera shutter speedometer arc (`225°` sweep) showing fast freeze vs long exposure.
 */
function ShutterArcSvg({ speedRatio, motion, dark }: { speedRatio: number; motion: string; dark: boolean }) {
  const cx0 = 22;
  const cy0 = 23;
  const r = 16;
  const startDeg = 135;
  const sweepDeg = 270;
  const toXY = (deg: number) => {
    const rad = (deg * Math.PI) / 180;
    return { x: cx0 + r * Math.cos(rad), y: cy0 + r * Math.sin(rad) };
  };
  const arcPath = (from: number, span: number) => {
    const clampedSpan = Math.max(2, Math.min(270, span));
    const p0 = toXY(from);
    const p1 = toXY(from + clampedSpan);
    const largeArc = clampedSpan > 180 ? 1 : 0;
    return `M ${p0.x.toFixed(2)} ${p0.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`;
  };

  const activeDeg = startDeg + speedRatio * sweepDeg;
  const tip = toXY(activeDeg);
  const accentColor =
    motion === "freeze"
      ? dark
        ? "#38bdf8"
        : "var(--accent)"
      : motion === "handheld"
        ? dark
          ? "#34d399"
          : "var(--accent)"
        : dark
          ? "#fb923c"
          : "var(--accent)";

  return (
    <svg width="44" height="44" viewBox="0 0 44 44" className="shrink-0" aria-hidden>
      {/* Background dial track */}
      <path
        d={arcPath(startDeg, sweepDeg)}
        fill="none"
        stroke={dark ? "rgba(255,255,255,0.14)" : "var(--line-strong)"}
        strokeWidth="3"
        strokeLinecap="round"
      />
      {/* Tick marks around the shutter dial */}
      {[0, 0.25, 0.5, 0.75, 1].map((t) => {
        const deg = startDeg + t * sweepDeg;
        const rad = (deg * Math.PI) / 180;
        const x1 = cx0 + (r - 4.2) * Math.cos(rad);
        const y1 = cy0 + (r - 4.2) * Math.sin(rad);
        const x2 = cx0 + (r - 2.3) * Math.cos(rad);
        const y2 = cy0 + (r - 2.3) * Math.sin(rad);
        return (
          <line
            key={t}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={dark ? "rgba(255,255,255,0.35)" : "var(--fg-3)"}
            strokeWidth="1"
          />
        );
      })}
      {/* Active shutter arc */}
      <path
        d={arcPath(startDeg, Math.max(8, speedRatio * sweepDeg))}
        fill="none"
        stroke={accentColor}
        strokeWidth="3"
        strokeLinecap="round"
      />
      {/* Needle dot */}
      <circle cx={tip.x} cy={tip.y} r="2.6" fill={accentColor} />
      {/* Center pivot & needle */}
      <line
        x1={cx0}
        y1={cy0}
        x2={cx0 + (r - 5.5) * Math.cos((activeDeg * Math.PI) / 180)}
        y2={cy0 + (r - 5.5) * Math.sin((activeDeg * Math.PI) / 180)}
        stroke={accentColor}
        strokeWidth="1.4"
        strokeLinecap="round"
      />
      <circle cx={cx0} cy={cy0} r="2" fill={dark ? "rgba(255,255,255,0.75)" : "var(--fg-2)"} />
    </svg>
  );
}

/**
 * Top-down optical Field-of-View cone SVG that widens for ultra-wide lenses (`114°`)
 * and narrows into a tight beam for telephoto lenses (`12°`).
 */
function FocalFovSvg({ fovDeg, dark }: { fovDeg: number; dark: boolean }) {
  const apexX = 22;
  const apexY = 36;
  const coneLen = 28;
  // Visual cone angle mapped faithfully between 12° and 126°
  const halfRad = (Math.min(126, Math.max(10, fovDeg)) / 2) * (Math.PI / 180);
  const lx = apexX - coneLen * Math.sin(halfRad);
  const ly = apexY - coneLen * Math.cos(halfRad);
  const rx = apexX + coneLen * Math.sin(halfRad);
  const ry = apexY - coneLen * Math.cos(halfRad);
  const largeArc = fovDeg > 180 ? 1 : 0;
  const sector = `M ${apexX} ${apexY} L ${lx.toFixed(2)} ${ly.toFixed(2)} A ${coneLen} ${coneLen} 0 ${largeArc} 1 ${rx.toFixed(2)} ${ry.toFixed(2)} Z`;

  // Reference 90° wide-angle guide cone
  const refHalf = (100 / 2) * (Math.PI / 180);
  const rlx = apexX - coneLen * Math.sin(refHalf);
  const rly = apexY - coneLen * Math.cos(refHalf);
  const rrx = apexX + coneLen * Math.sin(refHalf);
  const rry = apexY - coneLen * Math.cos(refHalf);

  const color = dark ? "#a78bfa" : "var(--accent)";

  return (
    <svg width="44" height="44" viewBox="0 0 44 44" className="shrink-0" aria-hidden>
      {/* Reference guide arc */}
      <path
        d={`M ${rlx.toFixed(2)} ${rly.toFixed(2)} A ${coneLen} ${coneLen} 0 0 1 ${rrx.toFixed(2)} ${rry.toFixed(2)}`}
        fill="none"
        stroke={dark ? "rgba(255,255,255,0.14)" : "var(--line-strong)"}
        strokeWidth="1"
        strokeDasharray="2 2"
      />
      {/* Active FOV optical cone */}
      <path
        d={sector}
        fill={dark ? "rgba(167, 139, 250, 0.22)" : "var(--accent-soft)"}
        stroke={color}
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      {/* Sensor plane bar at apex */}
      <rect
        x={apexX - 5}
        y={apexY + 1}
        width="10"
        height="2.5"
        rx="1"
        fill={dark ? "rgba(255,255,255,0.7)" : "var(--fg-2)"}
      />
    </svg>
  );
}

/**
 * ISO sensor sensitivity & grain-density gauge SVG.
 */
function IsoMeterSvg({ gainRatio, tier, dark }: { gainRatio: number; tier: string; dark: boolean }) {
  const bars = [0.28, 0.44, 0.6, 0.78, 0.96];
  const activeBars = Math.max(1, Math.round(1 + gainRatio * 4));
  const color =
    tier === "base"
      ? dark
        ? "#34d399"
        : "var(--accent)"
      : tier === "moderate"
        ? dark
          ? "#38bdf8"
          : "var(--accent)"
        : tier === "high"
          ? dark
            ? "#fbbf24"
            : "var(--accent)"
          : dark
            ? "#f87171"
            : "var(--accent)";

  return (
    <svg width="44" height="44" viewBox="0 0 44 44" className="shrink-0" aria-hidden>
      {/* Sensor frame */}
      <rect
        x="5"
        y="8"
        width="34"
        height="28"
        rx="5"
        fill={dark ? "rgba(255,255,255,0.04)" : "rgba(128,128,138,0.08)"}
        stroke={dark ? "rgba(255,255,255,0.18)" : "var(--line-strong)"}
        strokeWidth="1.1"
      />
      {/* Stepped gain bars */}
      {bars.map((h, idx) => {
        const active = idx < activeBars;
        const bh = Math.round(h * 18);
        const bx = 10 + idx * 5.2;
        const by = 31 - bh;
        return (
          <rect
            key={idx}
            x={bx}
            y={by}
            width="3.6"
            height={bh}
            rx="1.2"
            fill={active ? color : dark ? "rgba(255,255,255,0.13)" : "var(--line-strong)"}
          />
        );
      })}
    </svg>
  );
}

export function PhotoExposureVisual({
  fNumber,
  apertureText,
  exposureTime,
  shutterText,
  iso,
  focalLength,
  focalText,
  focalLength35mm,
  exposureBias,
  lightValue,
  dark = true,
}: PhotoExposureVisualProps) {
  const t = useT();

  const apNum = parseApertureNumber(fNumber, apertureText);
  const shSec = parseShutterSeconds(exposureTime, shutterText);
  const focMm = parseFocalMm(focalLength, focalText);

  const ap = apNum !== null ? computeApertureVisual(apNum) : null;
  const sh = shSec !== null ? computeShutterVisual(shSec) : null;
  const foc = focMm !== null ? computeFocalVisual(focMm, focalLength35mm) : null;
  const isoVis = typeof iso === "number" && iso > 0 ? computeIsoVisual(iso) : null;
  const ev = computeEvVisual(exposureBias, lightValue);

  if (!ap && !sh && !foc && !isoVis && ev.bias === null && ev.lightValue === null) {
    return null;
  }

  const cardCls = dark
    ? "rounded-xl border border-white/[0.07] bg-white/[0.035] p-2.5"
    : "rounded-xl border border-line bg-hover/45 p-2.5";
  const valCls = dark ? "text-white" : "text-fg";
  const labelCls = dark ? "text-white/50" : "text-fg-3";
  const subCls = dark ? "text-white/70" : "text-fg-2";

  return (
    <div className="space-y-2">
      {/* 2x2 Optical & Exposure Dial Cards */}
      {(ap || sh || foc || isoVis) && (
        <div className="grid grid-cols-2 gap-2">
          {/* 1. Aperture Iris Card */}
          {ap && (
            <div className={cx("flex items-center gap-2.5", cardCls)}>
              <ApertureIrisSvg openRatio={ap.openRatio} dark={dark} />
              <div className="min-w-0 flex-1">
                <div className={cx("tabular truncate text-[14px] font-semibold leading-tight", valCls)}>
                  {ap.label}
                </div>
                <div className={cx("mt-0.5 truncate text-[10.5px]", labelCls)}>{t("info.aperture")}</div>
                <div className={cx("mt-0.5 truncate text-[10.5px] font-medium", subCls)}>
                  {t(`info.vis.dof.${ap.dof}` as MessageKey)}
                </div>
              </div>
            </div>
          )}

          {/* 2. Shutter Speedometer Card */}
          {sh && (
            <div className={cx("flex items-center gap-2.5", cardCls)}>
              <ShutterArcSvg speedRatio={sh.speedRatio} motion={sh.motion} dark={dark} />
              <div className="min-w-0 flex-1">
                <div className={cx("tabular truncate text-[14px] font-semibold leading-tight", valCls)}>
                  {sh.label}
                </div>
                <div className={cx("mt-0.5 truncate text-[10.5px]", labelCls)}>{t("info.shutter")}</div>
                <div className={cx("mt-0.5 truncate text-[10.5px] font-medium", subCls)}>
                  {t(`info.vis.motion.${sh.motion}` as MessageKey)}
                </div>
              </div>
            </div>
          )}

          {/* 3. Focal Length & Field-of-View Cone Card */}
          {foc && (
            <div className={cx("flex items-center gap-2.5", cardCls)}>
              <FocalFovSvg fovDeg={foc.fovDeg} dark={dark} />
              <div className="min-w-0 flex-1">
                <div className={cx("tabular truncate text-[14px] font-semibold leading-tight", valCls)}>
                  {+foc.focalMm.toFixed(1)}mm
                </div>
                <div className={cx("tabular mt-0.5 truncate text-[10.5px]", labelCls)}>
                  {foc.has35Eq && Math.round(foc.eq35Mm) !== Math.round(foc.focalMm)
                    ? `${Math.round(foc.eq35Mm)}mm · ${foc.fovDeg}°`
                    : `${t("info.vis.fov")} ${foc.fovDeg}°`}
                </div>
                <div className={cx("mt-0.5 truncate text-[10.5px] font-medium", subCls)}>
                  {t(`info.vis.focal.${foc.category}` as MessageKey)}
                </div>
              </div>
            </div>
          )}

          {/* 4. ISO Gain & Purity Card */}
          {isoVis && (
            <div className={cx("flex items-center gap-2.5", cardCls)}>
              <IsoMeterSvg gainRatio={isoVis.gainRatio} tier={isoVis.tier} dark={dark} />
              <div className="min-w-0 flex-1">
                <div className={cx("tabular truncate text-[14px] font-semibold leading-tight", valCls)}>
                  ISO {isoVis.iso}
                </div>
                <div className={cx("mt-0.5 truncate text-[10.5px]", labelCls)}>
                  {t("info.vis.sensitivity")}
                </div>
                <div className={cx("mt-0.5 truncate text-[10.5px] font-medium", subCls)}>
                  {t(`info.vis.iso.${isoVis.tier}` as MessageKey)}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Viewfinder Exposure Compensation Scale (-3 .. 0 .. +3 EV) & Scene EV100 Light Meter */}
      {(ev.bias !== null || ev.lightValue !== null) && (
        <div className={cx("space-y-2.5", cardCls)}>
          {ev.bias !== null && (
            <div>
              <div className="flex items-center justify-between text-[11px]">
                <span className={labelCls}>{t("info.bias")}</span>
                <span className={cx("tabular font-medium", valCls)}>{signed(ev.bias, 1)} EV</span>
              </div>
              {/* Camera viewfinder tick ruler */}
              <div className="relative mt-1.5 h-5 select-none">
                {/* Base horizontal line */}
                <div
                  className={cx(
                    "absolute inset-x-1 top-[7px] h-[1.5px]",
                    dark ? "bg-white/15" : "bg-line-strong",
                  )}
                />
                {/* Active deviation bar from 0 EV center to current bias */}
                {Math.abs(ev.bias) >= 0.05 && (
                  <div
                    className={cx(
                      "absolute top-[6px] h-[3.5px] rounded-full",
                      dark ? "bg-amber-400" : "bg-accent",
                    )}
                    style={{
                      left: `${Math.min(50, ev.biasPos * 100)}%`,
                      width: `${Math.max(1.5, Math.abs(ev.biasPos * 100 - 50))}%`,
                    }}
                  />
                )}
                {/* -3 .. +3 major & minor ticks */}
                {[-3, -2, -1, 0, 1, 2, 3].map((stop) => {
                  const pct = ((stop + 3) / 6) * 100;
                  const isZero = stop === 0;
                  return (
                    <div
                      key={stop}
                      className="absolute top-0 -translate-x-1/2"
                      style={{ left: `${pct}%` }}
                    >
                      <div
                        className={cx(
                          "mx-auto w-[1.5px]",
                          isZero
                            ? dark
                              ? "h-3.5 bg-white/75"
                              : "h-3.5 bg-fg"
                            : dark
                              ? "mt-0.5 h-2.5 bg-white/30"
                              : "mt-0.5 h-2.5 bg-fg-3/60",
                        )}
                      />
                      <div
                        className={cx(
                          "tabular mt-0.5 text-center text-[9px] leading-none",
                          isZero ? subCls : labelCls,
                        )}
                      >
                        {stop > 0 ? `+${stop}` : stop}
                      </div>
                    </div>
                  );
                })}
                {/* Current EV pointer caret */}
                <div
                  className={cx(
                    "absolute top-[3px] size-2.5 -translate-x-1/2 rounded-full ring-2",
                    dark ? "bg-amber-300 ring-[#141518]" : "bg-accent ring-bg",
                  )}
                  style={{ left: `${ev.biasPos * 100}%` }}
                />
              </div>
            </div>
          )}

          {ev.lightValue !== null && ev.lightTier && (
            <div>
              <div className="flex items-center justify-between text-[11px]">
                <span className={labelCls}>{t("info.lightValue")}</span>
                <span className={cx("tabular font-medium", valCls)}>
                  EV {ev.lightValue.toFixed(1)} · {t(`info.vis.light.${ev.lightTier}` as MessageKey)}
                </span>
              </div>
              <div
                className={cx(
                  "relative mt-1.5 h-2 overflow-hidden rounded-full",
                  dark
                    ? "bg-gradient-to-r from-indigo-950 via-sky-500/50 to-amber-300/80"
                    : "bg-gradient-to-r from-slate-700/60 via-sky-400/55 to-amber-400/85",
                )}
              >
                <div
                  className={cx(
                    "absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2",
                    dark ? "bg-white ring-black/70" : "bg-white ring-accent",
                  )}
                  style={{ left: `${ev.lightRatio * 100}%` }}
                />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

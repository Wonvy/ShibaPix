export interface Histogram {
  r: number[];
  g: number[];
  b: number[];
  luma: number[];
  pixels: number;
  /** Mean brightness, 0..1. */
  mean: number;
  /** Share of pixels that lost all shadow / highlight detail, 0..1. */
  shadows: number;
  highlights: number;
}

/** Count channel values of RGBA pixels. */
export function computeHistogram(rgba: ArrayLike<number>): Histogram {
  const bins = () => new Array<number>(256).fill(0);
  const h: Histogram = { r: bins(), g: bins(), b: bins(), luma: bins(), pixels: 0, mean: 0, shadows: 0, highlights: 0 };
  let sum = 0;
  let dark = 0;
  let bright = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    const r = rgba[i]!;
    const g = rgba[i + 1]!;
    const b = rgba[i + 2]!;
    const y = Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b);
    h.r[r]!++;
    h.g[g]!++;
    h.b[b]!++;
    h.luma[y]!++;
    sum += y;
    if (r <= 2 && g <= 2 && b <= 2) dark++;
    if (r >= 253 && g >= 253 && b >= 253) bright++;
    h.pixels++;
  }
  if (h.pixels > 0) {
    h.mean = sum / h.pixels / 255;
    h.shadows = dark / h.pixels;
    h.highlights = bright / h.pixels;
  }
  return h;
}

/**
 * Heights 0..1 for drawing. Scaled to the tallest bin between the two ends, so pure black or white
 * areas do not flatten the rest of the curve.
 */
export function histogramHeights(channels: number[][]): number[][] {
  let peak = 0;
  for (const c of channels) for (let i = 1; i < 255; i++) peak = Math.max(peak, c[i]!);
  if (peak === 0) peak = Math.max(1, ...channels.flat());
  return channels.map((c) => c.map((v) => Math.min(1, v / peak)));
}

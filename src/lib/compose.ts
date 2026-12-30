// Layout and drawing for pictures made to share: polaroids, date stamps, framed photos, collages.

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Radians, around the centre. */
  rot?: number;
}

export type CollageLayout = "justified" | "grid" | "feature" | "strip" | "scatter";
export type CardTemplate = "polaroid" | "date" | "frame";
export type Tone = "none" | "warm" | "fade" | "mono";
export type DateStyle = "film" | "dots" | "time" | "cn";

export const MAX_COLLAGE = 30;

/** Rows of whole pictures that together fill w × h; pictures are cropped only slightly. */
function justifiedRects(ratios: number[], box: Rect, gap: number): Rect[] {
  const n = ratios.length;
  if (n === 0) return [];
  const total = ratios.reduce((a, b) => a + b, 0);
  let best: { rows: number[][]; error: number } | null = null;
  for (let count = 1; count <= n; count++) {
    const rows: number[][] = [[]];
    let sum = 0;
    ratios.forEach((r, i) => {
      // Start the next row where the running width passes an equal share, keeping no row empty.
      const row = rows[rows.length - 1]!;
      const rowsLeft = count - rows.length;
      const share = (total / count) * rows.length;
      if (row.length > 0 && rowsLeft > 0 && (sum + r / 2 > share || n - i <= rowsLeft)) rows.push([i]);
      else row.push(i);
      sum += r;
    });
    const height = rows.reduce((h, row) => {
      const width = row.reduce((a, i) => a + ratios[i]!, 0);
      return h + (box.w - gap * (row.length - 1)) / width;
    }, gap * (rows.length - 1));
    const error = Math.abs(Math.log(height / box.h));
    if (!best || error < best.error) best = { rows, error };
  }
  const rows = best!.rows;
  const natural = rows.map((row) => (box.w - gap * (row.length - 1)) / row.reduce((a, i) => a + ratios[i]!, 0));
  const scale = (box.h - gap * (rows.length - 1)) / natural.reduce((a, b) => a + b, 0);
  const out: Rect[] = [];
  let y = box.y;
  rows.forEach((row, k) => {
    const h = natural[k]! * scale;
    let x = box.x;
    for (const i of row) {
      const w = natural[k]! * ratios[i]!;
      out[i] = { x, y, w, h };
      x += w + gap;
    }
    y += h + gap;
  });
  return out;
}

function gridRects(n: number, box: Rect, gap: number, cellRatio = 1): Rect[] {
  const cols = Math.max(1, Math.min(n, Math.round(Math.sqrt((n * box.w) / box.h / cellRatio))));
  const rows = Math.ceil(n / cols);
  const h = (box.h - gap * (rows - 1)) / rows;
  return Array.from({ length: n }, (_, i) => {
    const row = Math.floor(i / cols);
    const inRow = row === rows - 1 ? n - cols * (rows - 1) : cols;
    const w = (box.w - gap * (inRow - 1)) / inRow;
    return { x: box.x + (i - row * cols) * (w + gap), y: box.y + row * (h + gap), w, h };
  });
}

function scatterRects(ratios: number[], box: Rect): Rect[] {
  const shapes = ratios.map((r) => Math.max(0.75, Math.min(1.34, r)));
  // Cells shaped like the typical picture, so the prints fill the canvas instead of floating in it.
  const typical = shapes.reduce((sum, r) => sum + r, 0) / Math.max(1, shapes.length);
  const cells = gridRects(shapes.length, box, 0, typical);
  return cells.map((c, i) => {
    // Stable pseudo-random offsets, so the picture does not jump while options change.
    const wobble = (k: number) => (Math.abs(Math.sin((i + 1) * 12.9898 + k * 78.233) * 43758.5453) % 1) - 0.5;
    const r = shapes[i]!;
    // A lone print in the last row must not grow to the full width.
    const w = Math.min(c.w * 1.02, c.h * 1.02 * r, (box.w / Math.ceil(Math.sqrt(shapes.length))) * 1.5);
    const h = w / r;
    return {
      x: c.x + (c.w - w) / 2 + wobble(1) * w * 0.08,
      y: c.y + (c.h - h) / 2 + wobble(2) * h * 0.08,
      w,
      h,
      rot: wobble(3) * 0.2,
    };
  });
}

/** Cells for every picture, in order. `height` differs from the box only for the strip layout. */
export function collageRects(
  layout: CollageLayout,
  ratios: number[],
  box: Rect,
  gap: number,
): { rects: Rect[]; height: number } {
  const safe = ratios.map((r) => (Number.isFinite(r) && r > 0 ? Math.max(0.4, Math.min(3, r)) : 1));
  const n = safe.length;
  if (layout === "strip") {
    let y = box.y;
    const rects = safe.map((r) => {
      const rect = { x: box.x, y, w: box.w, h: box.w / r };
      y += rect.h + gap;
      return rect;
    });
    return { rects, height: Math.max(0, y - gap - box.y) };
  }
  if (layout === "feature" && n > 1) {
    const share = n === 2 ? 0.5 : 0.62;
    const wide = box.w > box.h * 1.1;
    const first = wide ? { ...box, w: (box.w - gap) * share } : { ...box, h: (box.h - gap) * share };
    const rest = wide
      ? { ...box, x: box.x + first.w + gap, w: box.w - gap - first.w }
      : { ...box, y: box.y + first.h + gap, h: box.h - gap - first.h };
    return { rects: [first, ...justifiedRects(safe.slice(1), rest, gap)], height: box.h };
  }
  const rects =
    layout === "grid" ? gridRects(n, box, gap) : layout === "scatter" ? scatterRects(safe, box) : justifiedRects(safe, box, gap);
  return { rects, height: box.h };
}

/** Part of a picture that fills a cell of the given shape, centred. */
export function coverCrop(srcW: number, srcH: number, dstW: number, dstH: number): Rect {
  const scale = Math.max(dstW / srcW, dstH / srcH);
  const w = dstW / scale;
  const h = dstH / scale;
  return { x: (srcW - w) / 2, y: (srcH - h) / 2, w, h };
}

export function formatStamp(unixSeconds: number, style: DateStyle): string {
  const d = new Date(unixSeconds * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const [y, m, day] = [d.getFullYear(), d.getMonth() + 1, d.getDate()];
  if (style === "film") return `'${p(y % 100)} ${p(m)} ${p(day)}`;
  if (style === "cn") return `${y}年${m}月${day}日`;
  const dots = `${y}.${p(m)}.${p(day)}`;
  return style === "time" ? `${dots} ${p(d.getHours())}:${p(d.getMinutes())}` : dots;
}

/** "2026.05.01" or "2026.05.01 – 05.04". */
export function formatDateRange(times: number[]): string {
  if (times.length === 0) return "";
  const from = formatStamp(Math.min(...times), "dots");
  const to = formatStamp(Math.max(...times), "dots");
  if (from === to) return from;
  return `${from} – ${from.slice(0, 5) === to.slice(0, 5) ? to.slice(5) : to}`;
}

// ---------------------------------------------------------------------------------------- drawing

type Ctx = CanvasRenderingContext2D;
type Picture = HTMLImageElement;

const SERIF = '"Songti SC", "STSong", "SimSun", Georgia, serif';
const HAND = '"STKaiti", "KaiTi", "Kaiti SC", "Segoe Print", "Bradley Hand", cursive';
const SANS = '"Inter Variable", "PingFang SC", "Microsoft YaHei", system-ui, sans-serif';
const LCD = 'Consolas, "SF Mono", Menlo, monospace';

export async function loadPicture(...urls: string[]): Promise<Picture> {
  let last: unknown;
  for (const url of urls) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = url;
    try {
      await img.decode();
      return img;
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

function applyTone(ctx: Ctx, tone: Tone, r: Rect): void {
  if (tone === "none") return;
  const fill = (mode: GlobalCompositeOperation, color: string) => {
    ctx.globalCompositeOperation = mode;
    ctx.fillStyle = color;
    ctx.fillRect(r.x, r.y, r.w, r.h);
  };
  ctx.save();
  if (tone === "mono") fill("saturation", "#808080");
  if (tone === "warm") {
    fill("soft-light", "rgb(255 168 88 / 0.42)");
    fill("lighten", "rgb(46 26 22 / 0.7)");
  }
  if (tone === "fade") {
    fill("saturation", "rgb(128 128 128 / 0.28)");
    fill("lighten", "rgb(44 50 62 / 0.85)");
  }
  ctx.restore();
}

function drawCover(ctx: Ctx, img: Picture, r: Rect, radius = 0, tone: Tone = "none"): void {
  const c = coverCrop(img.naturalWidth, img.naturalHeight, r.w, r.h);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, Math.min(radius, r.w / 2, r.h / 2));
  ctx.clip();
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(img, c.x, c.y, c.w, c.h, r.x, r.y, r.w, r.h);
  applyTone(ctx, tone, r);
  ctx.restore();
}

/** Largest font size up to `size` at which the text fits. */
function fitFont(ctx: Ctx, text: string, size: number, maxWidth: number, font: (px: number) => string): void {
  ctx.font = font(size);
  const w = ctx.measureText(text).width;
  if (w > maxWidth) ctx.font = font((size * maxWidth) / w);
}

function drawStamp(ctx: Ctx, text: string, r: Rect): void {
  const size = Math.min(r.w, r.h) * 0.045;
  const m = Math.min(r.w, r.h) * 0.055;
  ctx.save();
  fitFont(ctx, text, size, r.w * 0.8, (px) => `600 ${px}px ${LCD}`);
  ctx.textAlign = "right";
  ctx.textBaseline = "alphabetic";
  ctx.shadowColor = "rgb(255 72 0 / 0.75)";
  ctx.shadowBlur = size * 0.35;
  ctx.fillStyle = "#ff9d3c";
  ctx.fillText(text, r.x + r.w - m, r.y + r.h - m);
  ctx.restore();
}

export interface CardOptions {
  template: CardTemplate;
  square: boolean;
  tone: Tone;
  caption: string;
  /** Empty for no date. */
  date: string;
  /** Lines for the framed template. */
  camera: string;
  exposure: string;
}

/** Draw one picture as a shareable card; `longEdge` is the size of the picture itself. */
export function drawCard(canvas: HTMLCanvasElement, img: Picture, o: CardOptions, longEdge: number): void {
  const square = o.square && o.template === "polaroid";
  let [w, h] = square
    ? [Math.min(img.naturalWidth, img.naturalHeight), Math.min(img.naturalWidth, img.naturalHeight)]
    : [img.naturalWidth, img.naturalHeight];
  const scale = Math.min(1, longEdge / Math.max(w, h));
  w = Math.round(w * scale);
  h = Math.round(h * scale);
  const unit = Math.min(w, h);
  const side = o.template === "polaroid" ? Math.round(unit * 0.06) : o.template === "frame" ? Math.round(unit * 0.035) : 0;
  const bottom = o.template === "polaroid" ? Math.round(unit * 0.23) : o.template === "frame" ? Math.round(unit * 0.15) : 0;
  canvas.width = w + side * 2;
  canvas.height = h + side + bottom;
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = o.template === "polaroid" ? "#fbf9f4" : "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const photo = { x: side, y: side, w, h };
  drawCover(ctx, img, photo, 0, o.tone);

  if (o.template === "date") {
    if (o.date) drawStamp(ctx, o.date, photo);
    return;
  }
  const mid = side + h + bottom / 2;
  ctx.textBaseline = "middle";
  if (o.template === "polaroid") {
    ctx.strokeStyle = "rgb(0 0 0 / 0.08)";
    ctx.lineWidth = Math.max(1, unit * 0.001);
    ctx.strokeRect(photo.x, photo.y, photo.w, photo.h);
    ctx.textAlign = "center";
    const cx = canvas.width / 2;
    ctx.fillStyle = "#33302c";
    if (o.caption) {
      fitFont(ctx, o.caption, unit * 0.068, w, (px) => `${px}px ${HAND}`);
      ctx.fillText(o.caption, cx, o.date ? mid - unit * 0.028 : mid);
    }
    if (o.date) {
      ctx.fillStyle = o.caption ? "#8b857b" : "#4b4640";
      fitFont(ctx, o.date, unit * (o.caption ? 0.036 : 0.054), w, (px) => `${px}px ${HAND}`);
      ctx.fillText(o.date, cx, o.caption ? mid + unit * 0.046 : mid);
    }
    return;
  }
  // Frame: camera and caption on the left, exposure and date on the right.
  const small = unit * 0.026;
  const big = unit * 0.034;
  const lines = (top: string, sub: string, x: number, align: CanvasTextAlign) => {
    ctx.textAlign = align;
    ctx.fillStyle = "#1b1c1f";
    fitFont(ctx, top, big, w * 0.46, (px) => `600 ${px}px ${SANS}`);
    ctx.fillText(top, x, sub ? mid - big * 0.62 : mid);
    if (!sub) return;
    ctx.fillStyle = "#8b8e96";
    fitFont(ctx, sub, small, w * 0.46, (px) => `400 ${px}px ${SANS}`);
    ctx.fillText(sub, x, top ? mid + big * 0.72 : mid);
  };
  const left = o.camera || o.caption;
  lines(left, o.camera ? o.caption : "", side + unit * 0.01, "left");
  lines(o.exposure || o.date, o.exposure ? o.date : "", side + w - unit * 0.01, "right");
}

export interface CollageOptions {
  layout: CollageLayout;
  /** width / height; ignored by the strip layout. */
  ratio: number;
  /** Share of the width, 0..0.05. */
  gap: number;
  margin: number;
  radius: number;
  background: string;
  title: string;
  subtitle: string;
}

const isDark = (hex: string) => {
  const v = Number.parseInt(hex.slice(1), 16);
  return ((v >> 16) & 255) * 0.299 + ((v >> 8) & 255) * 0.587 + (v & 255) * 0.114 < 140;
};

/** Chromium refuses canvases beyond 16384 px on a side. */
const MAX_SIDE = 16000;

/** Draws the collage and returns the cell of each picture in canvas pixels, for picking. */
export function drawCollage(canvas: HTMLCanvasElement, images: Picture[], o: CollageOptions, size: number): Rect[] {
  const ratios = images.map((i) => i.naturalWidth / i.naturalHeight);
  const place = (width: number) => {
    const margin = width * o.margin;
    const footer = o.title || o.subtitle ? width * (o.title && o.subtitle ? 0.13 : 0.09) : 0;
    const height = width / o.ratio;
    const box = { x: margin, y: margin, w: width - 2 * margin, h: height - 2 * margin - footer };
    const { rects, height: used } = collageRects(o.layout, ratios, box, width * o.gap);
    return { width, height: used + 2 * margin + footer, rects, footer, bodyEnd: margin + used };
  };
  let p = place(o.layout === "strip" ? size * 0.6 : o.ratio >= 1 ? size : size * o.ratio);
  if (p.height > MAX_SIDE) p = place((p.width * MAX_SIDE) / p.height);

  canvas.width = Math.round(p.width);
  canvas.height = Math.round(p.height);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = o.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  images.forEach((img, i) => {
    const r = p.rects[i]!;
    if (o.layout !== "scatter") {
      drawCover(ctx, img, r, p.width * o.radius);
      return;
    }
    const pad = Math.min(r.w, r.h) * 0.055;
    ctx.save();
    ctx.translate(r.x + r.w / 2, r.y + r.h / 2);
    ctx.rotate(r.rot ?? 0);
    ctx.shadowColor = "rgb(0 0 0 / 0.28)";
    ctx.shadowBlur = p.width * 0.012;
    ctx.shadowOffsetY = p.width * 0.004;
    ctx.fillStyle = "#fbf9f4";
    ctx.fillRect(-r.w / 2, -r.h / 2, r.w, r.h);
    ctx.shadowColor = "transparent";
    drawCover(ctx, img, { x: -r.w / 2 + pad, y: -r.h / 2 + pad, w: r.w - 2 * pad, h: r.h - pad * 3.4 });
    ctx.restore();
  });
  if (p.footer > 0) {
    const mid = (p.bodyEnd + p.height) / 2;
    const dark = isDark(o.background);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    if (o.title) {
      ctx.fillStyle = dark ? "#f4f4f5" : "#1f2023";
      fitFont(ctx, o.title, p.width * 0.042, p.width * 0.86, (px) => `600 ${px}px ${SERIF}`);
      ctx.fillText(o.title, p.width / 2, o.subtitle ? mid - p.width * 0.02 : mid);
    }
    if (o.subtitle) {
      ctx.fillStyle = dark ? "rgb(255 255 255 / 0.6)" : "rgb(0 0 0 / 0.5)";
      fitFont(ctx, o.subtitle, p.width * 0.021, p.width * 0.86, (px) => `400 ${px}px ${SANS}`);
      ctx.fillText(o.subtitle, p.width / 2, o.title ? mid + p.width * 0.025 : mid);
    }
  }
  return p.rects;
}

export function canvasToBlob(canvas: HTMLCanvasElement, type: "image/jpeg" | "image/png" = "image/jpeg"): Promise<Blob> {
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Could not encode the picture"))), type, 0.93),
  );
}

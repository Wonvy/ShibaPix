/** The same maths as crates/media/src/edit.rs, for the preview while editing. */

/** Left, top, width, height as parts of the turned picture. */
export type Crop = [number, number, number, number];

export interface Edit {
  /** Mirrored left to right, before turning. */
  flip: boolean;
  /** Clockwise. */
  rotate: 0 | 90 | 180 | 270;
  /** Fine free-angle straighten in degrees (-45..=45), clockwise, with automatic inscribed zoom. */
  straighten: number;
  crop: Crop | null;
  brightness: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  warmth: number;
}

export const NO_EDIT: Edit = {
  flip: false,
  rotate: 0,
  straighten: 0,
  crop: null,
  brightness: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  warmth: 0,
};

export const LIGHT = ["brightness", "contrast", "highlights", "shadows", "saturation", "warmth"] as const;

export const isEdited = (e: Edit) =>
  e.flip ||
  e.rotate !== 0 ||
  Math.abs(e.straighten || 0) > 0.01 ||
  e.crop !== null ||
  LIGHT.some((k) => Math.abs(e[k] || 0) > 0.01);

export const hasLightChanges = (e: Partial<Edit> | null | undefined): boolean =>
  Boolean(e && LIGHT.some((k) => Math.abs(Number(e[k] ?? 0)) > 0.01));

export function normalizeEdit(raw: Partial<Edit> | null | undefined): Edit {
  if (!raw) return { ...NO_EDIT };
  const rot = (((Number(raw.rotate ?? 0) % 360) + 360) % 360);
  const validRot: Edit["rotate"] = rot === 90 || rot === 180 || rot === 270 ? rot : 0;
  return {
    flip: Boolean(raw.flip),
    rotate: validRot,
    straighten: clamp(Number(raw.straighten ?? 0) || 0, -45, 45),
    crop: Array.isArray(raw.crop) && raw.crop.length === 4 ? (raw.crop as Crop) : null,
    brightness: clamp(Number(raw.brightness ?? 0) || 0, -100, 100),
    contrast: clamp(Number(raw.contrast ?? 0) || 0, -100, 100),
    highlights: clamp(Number(raw.highlights ?? 0) || 0, -100, 100),
    shadows: clamp(Number(raw.shadows ?? 0) || 0, -100, 100),
    saturation: clamp(Number(raw.saturation ?? 0) || 0, -100, 100),
    warmth: clamp(Number(raw.warmth ?? 0) || 0, -100, 100),
  };
}

/** Exact auto-zoom factor keeping an axis-aligned `(width, height)` frame completely inside a `deg`-rotated picture. */
export function straightenZoom(width: number, height: number, deg: number): number {
  const absRad = (Math.min(45, Math.abs(deg || 0)) * Math.PI) / 180;
  if (absRad < 1e-4 || width <= 0 || height <= 0) return 1;
  const c = Math.cos(absRad);
  const s = Math.sin(absRad);
  return Math.max(1, c + s * (height / width), c + s * (width / height));
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));

/** Output for each input level of red, green and blue. */
export function tables(e: Edit): Uint8Array[] {
  const part = (v: number) => clamp(v, -100, 100) / 100;
  const [brightness, contrast, highlights, shadows, warmth] = [e.brightness, e.contrast, e.highlights, e.shadows, e.warmth].map(part) as
    [number, number, number, number, number];
  return [1 + 0.15 * warmth, 1, 1 - 0.15 * warmth].map((gain) =>
    Uint8Array.from({ length: 256 }, (_, i) => {
      let v = Math.min(1, (i / 255) * gain);
      v **= 2 ** -brightness;
      v += 0.9 * shadows * v * (1 - v) * (1 - v) + 0.9 * highlights * v * v * (1 - v);
      v = 0.5 + (v - 0.5) * (1 + (contrast > 0 ? contrast : contrast / 2));
      return Math.round(clamp(v, 0, 1) * 255);
    }),
  );
}

/** Light and colour, from one RGBA buffer into another. */
export function applyLight(from: Uint8ClampedArray, to: Uint8ClampedArray, e: Edit): void {
  const [red, green, blue] = tables(e) as [Uint8Array, Uint8Array, Uint8Array];
  const saturation = 1 + clamp(e.saturation, -100, 100) / 100;
  for (let i = 0; i < from.length; i += 4) {
    const r = red[from[i]!]!;
    const g = green[from[i + 1]!]!;
    const b = blue[from[i + 2]!]!;
    const light = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // The array itself rounds and limits to 0–255.
    to[i] = light + (r - light) * saturation;
    to[i + 1] = light + (g - light) * saturation;
    to[i + 2] = light + (b - light) * saturation;
    to[i + 3] = from[i + 3]!;
  }
}

/** A quarter turn clockwise of what is on screen, crop included. */
export function turn(e: Edit): Edit {
  const crop: Crop | null = e.crop && [1 - e.crop[1] - e.crop[3], e.crop[0], e.crop[3], e.crop[2]];
  return { ...e, rotate: ((e.rotate + 90) % 360) as Edit["rotate"], crop };
}

/** Mirrors what is on screen, whichever way it is turned. */
export function mirror(e: Edit): Edit {
  const crop: Crop | null = e.crop && [1 - e.crop[0] - e.crop[2], e.crop[1], e.crop[2], e.crop[3]];
  return {
    ...e,
    flip: !e.flip,
    rotate: ((360 - e.rotate) % 360) as Edit["rotate"],
    straighten: -(e.straighten || 0),
    crop,
  };
}

export type CropHandle = "move" | "nw" | "ne" | "sw" | "se";
const MIN = 0.05;

/** `aspect` is width to height in parts of the picture, or null for any shape. */
export function dragCrop([x, y, w, h]: Crop, handle: CropHandle, dx: number, dy: number, aspect: number | null): Crop {
  if (handle === "move") return [clamp(x + dx, 0, 1 - w), clamp(y + dy, 0, 1 - h), w, h];
  const west = handle.endsWith("w");
  const north = handle.startsWith("n");
  // The opposite corner stays where it is.
  const roomW = west ? x + w : 1 - x;
  const roomH = north ? y + h : 1 - y;
  let nw = clamp(west ? w - dx : w + dx, MIN, roomW);
  let nh = clamp(north ? h - dy : h + dy, MIN, roomH);
  if (aspect !== null) {
    nw = Math.min(Math.max(nw, nh * aspect), roomW, roomH * aspect);
    nh = nw / aspect;
  }
  return [west ? x + w - nw : x, north ? y + h - nh : y, nw, nh];
}

/** The largest crop of a shape, in the middle. */
export function centredCrop(aspect: number): Crop {
  const w = Math.min(1, aspect);
  const h = w / aspect;
  return [(1 - w) / 2, (1 - h) / 2, w, h];
}

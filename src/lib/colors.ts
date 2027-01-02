export type ColorId =
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "cyan"
  | "blue"
  | "purple"
  | "pink"
  | "brown"
  | "white"
  | "gray"
  | "black";

export interface ColorSwatch {
  id: ColorId;
  /** Bit index matching `crates/media/src/color.rs::ColorBucket`. */
  bit: number;
  hex: string;
  /** Light swatch needs a dark checkmark and subtle ring on light themes. */
  light?: boolean;
}

export const COLOR_SWATCHES: readonly ColorSwatch[] = [
  { id: "red", bit: 0, hex: "#e53935" },
  { id: "orange", bit: 1, hex: "#fb8c00" },
  { id: "yellow", bit: 2, hex: "#fdd835", light: true },
  { id: "green", bit: 3, hex: "#43a047" },
  { id: "cyan", bit: 4, hex: "#00acc1" },
  { id: "blue", bit: 5, hex: "#1e88e5" },
  { id: "purple", bit: 6, hex: "#8e24aa" },
  { id: "pink", bit: 7, hex: "#ec407a" },
  { id: "brown", bit: 8, hex: "#8d6e63" },
  { id: "white", bit: 9, hex: "#f4f4f6", light: true },
  { id: "gray", bit: 10, hex: "#9ca3af" },
  { id: "black", bit: 11, hex: "#1c1d21" },
] as const;

const SWATCH_MAP = new Map<string, ColorSwatch>(COLOR_SWATCHES.map((s) => [s.id, s]));

export function findColorSwatch(id: string | null | undefined): ColorSwatch | undefined {
  if (!id) return undefined;
  return SWATCH_MAP.get(id.trim().toLowerCase());
}

/** Parse a comma-separated hex palette string (`"#e53935,#ffffff,..."`) into valid hex entries. */
export function parseColorPalette(raw: string | null | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => /^#[0-9a-fA-F]{6}$/.test(s));
}

/** Decode a SQLite `color_buckets` bitmask into ordered perceptual color IDs (chromatic first). */
export function bucketsFromMask(mask: number | null | undefined): ColorId[] {
  if (!mask || mask <= 0) return [];
  const out: ColorId[] = [];
  for (const sw of COLOR_SWATCHES) {
    if ((mask & (1 << sw.bit)) !== 0) {
      out.push(sw.id);
    }
  }
  return out;
}

/** Parse a filter's color string (single or comma-separated) into valid `ColorId`s. */
export function parseColorFilter(value: string | null | undefined): ColorId[] {
  if (!value) return [];
  const out: ColorId[] = [];
  for (const part of value.split(",")) {
    const sw = findColorSwatch(part);
    if (sw && !out.includes(sw.id)) out.push(sw.id);
  }
  return out;
}

/** Toggle a single color swatch cleanly (click active swatch clears; click another selects it). */
export function toggleColorFilter(current: string | undefined, id: ColorId): string | undefined {
  const active = parseColorFilter(current);
  if (active.length === 1 && active[0] === id) return undefined;
  return id;
}

/** Whether a `#rrggbb` hex color is visually light (for choosing dark vs white text/icon overlay). */
export function isLightHex(hex: string): boolean {
  const clean = hex.replace(/^#/, "");
  if (clean.length !== 6) return false;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  const luma = 0.299 * r + 0.587 * g + 0.114 * b;
  return luma >= 186;
}

// 9-color accent system (magenta is the brand default) + WCAG 4.5:1 contrast adjustment for custom hex colors.

export interface AccentPreset {
  id: string;
  light: string;
  dark: string;
  /** Darker variant for the warm paper background; falls back to `light`. */
  paper?: string;
  /** Fill behind white text (primary buttons); derived from the accent when omitted. */
  strong?: string;
}

export const ACCENT_PRESETS: AccentPreset[] = [
  { id: "magenta", light: "#e4304d", dark: "#ea4a64", paper: "#c4233d", strong: "#de2a48" },
  { id: "linear", light: "#5e6ad2", dark: "#5e6ad2" },
  { id: "indigo", light: "#4f46e5", dark: "#4f46e5" },
  { id: "violet", light: "#7c3aed", dark: "#7c3aed" },
  { id: "sky", light: "#0284c7", dark: "#0284c7" },
  { id: "emerald", light: "#059669", dark: "#059669" },
  { id: "amber", light: "#f59e0b", dark: "#f59e0b" },
  { id: "orange", light: "#ea580c", dark: "#ea580c" },
  { id: "slate", light: "#52525b", dark: "#52525b" },
];

export const DEFAULT_ACCENT = "magenta";

const LIGHT_BG = "#ffffff";
const LIGHT_SIDEBAR = "#f7f7f8";
const PAPER_BG = "#f1ece2";
const PAPER_SIDEBAR = "#eae3d7";
const DARK_BG = "#0f1012";
const MIN_CONTRAST = 4.5;

type Rgb = [number, number, number];

export function parseHex(hex: string): Rgb | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m?.[1]) return null;
  const n = Number.parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

const toHex = ([r, g, b]: Rgb) =>
  `#${[r, g, b].map((c) => Math.round(c).toString(16).padStart(2, "0")).join("")}`;

function luminance([r, g, b]: Rgb): number {
  const f = (c: number) => {
    const v = c / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

export function contrast(a: string, b: string): number {
  const ra = parseHex(a);
  const rb = parseHex(b);
  if (!ra || !rb) return 0;
  const [hi, lo] = [luminance(ra), luminance(rb)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

function toHsl([r, g, b]: Rgb): [number, number, number] {
  const [rr, gg, bb] = [r / 255, g / 255, b / 255];
  const max = Math.max(rr, gg, bb);
  const min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h =
    max === rr
      ? ((gg - bb) / d + (gg < bb ? 6 : 0)) / 6
      : max === gg
        ? ((bb - rr) / d + 2) / 6
        : ((rr - gg) / d + 4) / 6;
  return [h, s, l];
}

function fromHsl([h, s, l]: [number, number, number]): Rgb {
  if (s === 0) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const ch = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  return [ch(h + 1 / 3) * 255, ch(h) * 255, ch(h - 1 / 3) * 255];
}

function adjust(hex: string, backgrounds: string[], step: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const [h, s, start] = toHsl(rgb);
  let l = start;
  for (let i = 0; i < 100; i++) {
    const out = toHex(fromHsl([h, s, l]));
    if (backgrounds.every((bg) => contrast(out, bg) >= MIN_CONTRAST)) return out;
    l = Math.min(1, Math.max(0, l + step));
  }
  return toHex(fromHsl([h, s, l]));
}

function shade(hex: string, by: number): string {
  const rgb = parseHex(hex);
  if (!rgb) return hex;
  const [h, s, l] = toHsl(rgb);
  return toHex(fromHsl([h, s, Math.min(1, Math.max(0, l + by))]));
}

export interface AccentVars {
  accent: string;
  strong: string;
  soft: string;
}

export type ResolvedTheme = "light" | "dark" | "paper";

export function accentVars(choice: string, theme: ResolvedTheme): AccentVars {
  const known = ACCENT_PRESETS.find((p) => p.id === choice);
  const isCustom = !known && Boolean(parseHex(choice));
  const preset = known ?? (ACCENT_PRESETS[0] as AccentPreset);
  const base = isCustom
    ? choice.toLowerCase()
    : theme === "dark"
      ? preset.dark
      : theme === "paper"
        ? (preset.paper ?? preset.light)
        : preset.light;
  const accent = isCustom
    ? theme === "paper"
      ? adjust(base, [PAPER_BG, PAPER_SIDEBAR], -0.01)
      : theme === "light"
        ? adjust(base, [LIGHT_BG, LIGHT_SIDEBAR], -0.01)
        : adjust(base, [DARK_BG], 0.01)
    : base;
  const rgb = parseHex(accent) ?? [0, 0, 0];
  return {
    accent,
    strong: isCustom || !preset.strong ? shade(accent, -0.06) : theme === "paper" ? accent : preset.strong,
    soft: `rgb(${rgb.join(" ")} / ${theme === "dark" ? 0.16 : theme === "paper" ? 0.11 : 0.1})`,
  };
}

export function accentKind(choice: string): string {
  return ACCENT_PRESETS.some((p) => p.id === choice) ? choice : parseHex(choice) ? "custom" : DEFAULT_ACCENT;
}

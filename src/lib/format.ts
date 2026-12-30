import type { MediaItem } from "./api";
import type { BaseLang } from "./langPack";

export interface DateGroup {
  key: string; // YYYY-MM-DD
  year: number;
  month: number;
  label: string;
  items: MediaItem[];
}

export function groupMediaByDay(items: MediaItem[], lang: BaseLang): DateGroup[] {
  const map = new Map<string, DateGroup>();
  const locale = lang === "zh" ? "zh-CN" : "en-US";
  const fmt = new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
    weekday: "short",
  });

  for (const item of items) {
    const d = new Date(item.taken_at * 1000);
    const y = d.getFullYear();
    const m = d.getMonth() + 1;
    const day = d.getDate();
    const key = `${y}-${String(m).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    let group = map.get(key);
    if (!group) {
      group = { key, year: y, month: m, label: fmt.format(d), items: [] };
      map.set(key, group);
    }
    group.items.push(item);
  }
  return Array.from(map.values());
}

export function formatDateTime(ts: number, lang: BaseLang): string {
  const d = new Date(ts * 1000);
  return new Intl.DateTimeFormat(lang === "zh" ? "zh-CN" : "en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(d);
}

export function previewRename(item: MediaItem, pattern: string, idx: number): string {
  const d = new Date(item.taken_at * 1000);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  const dateOnly = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`;
  const dt = `${dateOnly}_${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
  const dot = item.file_name.lastIndexOf(".");
  const orig = dot > 0 ? item.file_name.slice(0, dot) : item.file_name;
  const ext = dot > 0 ? item.file_name.slice(dot) : "";
  const rendered = pattern
    .replaceAll("{orig}", orig)
    .replaceAll("{datetime}", dt)
    .replaceAll("{date}", dateOnly)
    .replaceAll("{index}", pad(idx + 1, 3))
    .replaceAll("{seq}", pad(idx + 1, 4))
    .replace(/[\/\\:*?"<>|]/g, "_");
  return `${rendered}${ext}`;
}

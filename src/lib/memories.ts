import type { GridItem } from "./api";

export interface Memory {
  year: number;
  /** How many years ago. */
  ago: number;
  items: GridItem[];
}

const MAX_YEARS = 12;

/** Photos taken on this day in earlier years, last year first. */
export function onThisDay(items: GridItem[], now: Date): Memory[] {
  const years = new Map<number, GridItem[]>();
  const [month, day, year] = [now.getMonth(), now.getDate(), now.getFullYear()];
  for (const item of items) {
    // Screenshots and audio files are not visual memories.
    if (item.media_type === "audio" || item.category === "screenshot" || item.category === "chat_screenshot") continue;
    const at = new Date(item.taken_at * 1000);
    if (at.getDate() !== day || at.getMonth() !== month || at.getFullYear() >= year) continue;
    const list = years.get(at.getFullYear());
    if (list) list.push(item);
    else years.set(at.getFullYear(), [item]);
  }
  return [...years]
    .sort((a, b) => b[0] - a[0])
    .slice(0, MAX_YEARS)
    .map(([y, list]) => ({ year: y, ago: year - y, items: list.sort((a, b) => b.rating - a.rating || Number(b.is_favorite) - Number(a.is_favorite)) }));
}

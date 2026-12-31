/** As in crates/core/src/music.rs. */
export const MOODS = [
  "Bright", "Uplifting", "Relaxed", "Calming", "Bouncy", "Grooving", "Humorous", "Driving", "Action", "Epic", "Intense",
  "Mystical", "Mysterious", "Somber", "Dark", "Suspenseful", "Eerie", "Unnerving", "Aggressive",
] as const;

export const GENRES = [
  "African", "Blues", "Classical", "Contemporary", "Disco", "Electronica", "Funk", "Holiday", "Horror", "Jazz", "Latin",
  "Modern", "Musical", "Polka", "Pop", "Reggae", "Rock", "Silent Film Score", "Ska", "Soundtrack", "Stings",
  "Unclassifiable", "Urban", "World",
] as const;

export type Mood = (typeof MOODS)[number];
export type Genre = (typeof GENRES)[number];
export type MusicLength = "" | "short" | "middle" | "long";

/** Up to two minutes, up to four, longer. */
export function musicLength(length: MusicLength): { min_s?: number; max_s?: number } {
  if (length === "short") return { max_s: 120 };
  if (length === "middle") return { min_s: 121, max_s: 240 };
  return length === "long" ? { min_s: 241 } : {};
}

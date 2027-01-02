import type { MediaFilter } from "./api";
import type { useUi } from "./store";

type UiState = ReturnType<typeof useUi.getState>;

/** Filters beyond source and stars. */
export type MoreFilters = Pick<
  MediaFilter,
  | "person_id"
  | "person_ids"
  | "person_match"
  | "tag"
  | "camera"
  | "lens"
  | "taken_from"
  | "taken_to"
  | "min_size"
  | "on_day"
  | "ids"
  | "min_text_score"
  | "max_text_score"
  | "color"
  | "has_gps"
  | "edited_only"
  | "large_aperture"
  | "focal_band"
>;

export type TextDensityPreset = "all" | "has_text" | "text_heavy" | "no_text";
export const TEXT_HAS_MIN = 18;
export const TEXT_HEAVY_MIN = 42;
export const TEXT_NONE_MAX = 12;

export function textPresetOf(more: MoreFilters): TextDensityPreset {
  if (typeof more.min_text_score === "number") {
    return more.min_text_score >= TEXT_HEAVY_MIN ? "text_heavy" : "has_text";
  }
  if (typeof more.max_text_score === "number") return "no_text";
  return "all";
}

export function textPresetPatch(preset: TextDensityPreset): Partial<MoreFilters> {
  if (preset === "has_text") return { min_text_score: TEXT_HAS_MIN, max_text_score: undefined };
  if (preset === "text_heavy") return { min_text_score: TEXT_HEAVY_MIN, max_text_score: undefined };
  if (preset === "no_text") return { min_text_score: undefined, max_text_score: TEXT_NONE_MAX };
  return { min_text_score: undefined, max_text_score: undefined };
}

export type FilterState = Pick<
  UiState,
  | "activeView"
  | "activeStorageId"
  | "activeAlbumId"
  | "activePersonId"
  | "activePetId"
  | "activeSpecies"
  | "mediaTypeFilter"
  | "formatFilter"
  | "categoryFilter"
  | "ratingFilter"
  | "moreFilters"
  | "searchQuery"
>;

/** What is shown right now, without sorting. A map shows everything. */
export function currentFilter(s: FilterState): MediaFilter {
  if (s.activeView === "map") return {};
  const filter: MediaFilter = {
    ...s.moreFilters,
    storage_id: s.activeStorageId ?? undefined,
    album_id: (s.activeView === "albums" && s.activeAlbumId) || undefined,
    pet_id: (s.activeView === "pets" && s.activePetId) || undefined,
    species: (s.activeView === "pets" && s.activeSpecies) || undefined,
    person_id:
      s.activeView === "people" && s.activePersonId
        ? s.activePersonId
        : s.moreFilters.person_id || undefined,
    person_ids:
      s.activeView === "people" && s.activePersonId
        ? undefined
        : s.moreFilters.person_ids?.length
          ? s.moreFilters.person_ids
          : undefined,
    person_match:
      s.activeView === "people" && s.activePersonId
        ? undefined
        : s.moreFilters.person_ids?.length
          ? s.moreFilters.person_match
          : undefined,
    media_type:
      s.activeView === "videos"
        ? "video"
        : s.activeView === "audio"
          ? "audio"
          : s.mediaTypeFilter === "all" || s.mediaTypeFilter === "audio"
            ? "visual"
            : s.mediaTypeFilter,
    format: s.formatFilter === "all" ? undefined : s.formatFilter,
    category: s.categoryFilter === "all" ? undefined : s.categoryFilter,
    min_rating: s.ratingFilter || undefined,
    favorites_only: s.activeView === "favorites" || undefined,
    query: s.searchQuery.trim() || undefined,
  };
  return Object.fromEntries(Object.entries(filter).filter(([, v]) => v !== undefined));
}

/** `2026-12-31` as local midnight in Unix seconds, `days` later. */
export function dayStart(value: string, days = 0): number | undefined {
  const [y, m, d] = value.split("-").map(Number);
  if (!y || !m || !d) return undefined;
  return new Date(y, m - 1, d + days).getTime() / 1000;
}

export function dayValue(seconds: number | undefined, days = 0): string {
  if (seconds === undefined) return "";
  const at = new Date(seconds * 1000);
  at.setDate(at.getDate() + days);
  const pad = (n: number, width = 2) => String(n).padStart(width, "0");
  return `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

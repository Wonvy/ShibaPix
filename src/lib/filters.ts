import type { MediaFilter } from "./api";
import type { useUi } from "./store";

type UiState = ReturnType<typeof useUi.getState>;

/** Filters beyond source and stars. */
export type MoreFilters = Pick<MediaFilter, "tag" | "camera" | "lens" | "taken_from" | "taken_to" | "min_size" | "on_day" | "ids">;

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
    person_id: (s.activeView === "people" && s.activePersonId) || undefined,
    media_type:
      s.activeView === "videos"
        ? "video"
        : s.activeView === "audio"
          ? "audio"
          : s.mediaTypeFilter === "all"
            ? undefined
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

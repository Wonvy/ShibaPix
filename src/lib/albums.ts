import type { Album } from "./api";

export function normalizeAlbumName(name: string): string {
  return name.trim().toLowerCase();
}

/** Find an existing album with the same trimmed, case-insensitive name, optionally ignoring `excludeId`. */
export function findAlbumByName(
  albums: readonly Album[],
  name: string,
  excludeId?: string | null,
): Album | undefined {
  const target = normalizeAlbumName(name);
  if (!target) return undefined;
  return albums.find((a) => a.id !== excludeId && normalizeAlbumName(a.name) === target);
}

/** Detect the backend duplicate-album-name error string from `StoreError::DuplicateAlbumName`. */
export function isDuplicateAlbumError(err: unknown): boolean {
  return String(err).toLowerCase().includes("album name already exists");
}

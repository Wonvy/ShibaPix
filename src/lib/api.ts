import type { Edit } from "./edit";
import type { Genre, Mood } from "./music";
import { isTauri, isWindows } from "./platform";

export type StorageKind = "local" | "nas" | "r2";
export type MediaType = "image" | "video" | "audio";

export interface StorageLocation {
  id: string;
  name: string;
  kind: StorageKind;
  mode: string;
  root_path: string;
  config: Record<string, unknown>;
  enabled: boolean;
  last_scanned_at: number | null;
  created_at: number;
  item_count: number;
  total_bytes: number;
}

export interface MediaItem {
  id: string;
  storage_id: string;
  rel_path: string;
  abs_path: string;
  file_name: string;
  media_type: MediaType;
  format: string;
  mime_type: string;
  size_bytes: number;
  width: number;
  height: number;
  duration_ms: number | null;
  taken_at: number;
  modified_at: number;
  created_at: number;
  camera_make: string | null;
  camera_model: string | null;
  lens_model: string | null;
  iso: number | null;
  aperture: string | null;
  shutter_speed: string | null;
  focal_length: string | null;
  gps_lat: number | null;
  gps_lon: number | null;
  location_name?: string | null;
  video_codec: string | null;
  audio_codec: string | null;
  bitrate: number | null;
  sha256: string | null;
  dhash: string | null;
  is_favorite: boolean;
  rating: number;
  thumb_ready: boolean;
  faces_scanned: boolean;
  compressed_path: string | null;
  compressed_size: number | null;
  original_cleaned: boolean;
  color_palette?: string | null;
  color_buckets?: number | null;
}

/** What the grid and viewer need of an item. The full record comes from `api.getMediaDetail`. */
export interface GridItem {
  id: string;
  file_name: string;
  media_type: MediaType;
  format: string;
  width: number;
  height: number;
  duration_ms: number | null;
  taken_at: number;
  size_bytes: number;
  is_favorite: boolean;
  has_compressed: boolean;
  compressed_size: number | null;
  original_cleaned: boolean;
  category: string;
  /** 0 = not rated, 1-5 stars. */
  rating: number;
  /** A photo with a short clip. */
  live: boolean;
  /** Offline visual text-density score (`0..=100`), or `null` if not yet measured. */
  text_score: number | null;
}

/** Column order of `list_media_compact` in crates/store/src/index.rs. */
type CompactRow = [
  string, string, 0 | 1 | 2, string, number, number, number | null, number, number, 0 | 1, 0 | 1, number | null, 0 | 1, string, number, number, number,
];

const fromCompact = (r: CompactRow): GridItem => ({
  id: r[0],
  file_name: r[1],
  media_type: r[2] === 1 ? "video" : r[2] === 2 ? "audio" : "image",
  format: r[3],
  width: r[4],
  height: r[5],
  duration_ms: r[6],
  taken_at: r[7],
  size_bytes: r[8],
  is_favorite: r[9] === 1,
  has_compressed: r[10] === 1,
  compressed_size: r[11],
  original_cleaned: r[12] === 1,
  category: r[13],
  rating: r[14],
  live: r[15] > 0,
  text_score: r[16] >= 0 ? r[16] : null,
});

export interface PhotoInfo {
  iso: number | null;
  f_number: number | null;
  exposure_time: number | null;
  exposure_bias: number | null;
  focal_length: number | null;
  focal_length_35mm: number | null;
  light_value: number | null;
  exposure_program: number | null;
  metering_mode: number | null;
  white_balance: number | null;
  flash_fired: boolean | null;
  color_space: number | null;
  tags: { group: string; name: string; value: string }[];
}

export interface TrashItem {
  id: string;
  storage_id: string;
  storage_name: string;
  file_name: string;
  media_type?: MediaType;
  is_video: boolean;
  size_bytes: number;
  duration_ms: number | null;
  trashed_at: number;
  original_path: string;
}

export interface TrashStatus {
  items: TrashItem[];
  /** 0 keeps everything. */
  days: number;
}

export interface FolderDataStatus {
  on: boolean;
  folders: {
    storage_id: string;
    name: string;
    path: string;
    saved_at: number | null;
    others: number;
    offline: boolean;
    error: string | null;
  }[];
}

export interface BackupStatus {
  dir: string | null;
  files: { path: string; created_at: number; size_bytes: number; external: boolean; own: boolean }[];
  error: string | null;
  recovered: boolean | null;
}

export interface BackupContents {
  created_at: number | null;
  app_version: string | null;
  photos: number;
  albums: number;
  people: number;
  marked: number;
  storages: string[];
}

export interface LanStatus {
  running: boolean;
  addresses: { interface: string; ip: string; url: string; login_url: string; qr: string[] }[];
  devices: number;
  password_set: boolean;
  upload: { enabled: boolean; dir: string | null; by_month: boolean };
}

export type CategoryCounts = Partial<Record<"screenshot" | "chat_screenshot" | "chat_media", number>>;

export type Species = "cat" | "dog";

export interface Pet {
  id: string;
  name: string;
  species: Species;
  cover_id: string | null;
  photos: number;
}

/** One animal in one photo. */
export interface Sighting {
  id: string;
  media_id: string;
  species: Species;
  /** Left, top, width, height, from 0 to 1. */
  bbox: [number, number, number, number];
  /** Where in a video, in milliseconds; null for a photo. */
  at_ms: number | null;
  pet_id: string | null;
  pet_name: string | null;
  taken_at: number;
}

export interface PetStatus {
  models: { ready: boolean; missing_bytes: number };
  scanning: boolean;
  /** Photos that were not looked at yet. */
  waiting: number;
  species: Partial<Record<Species, { photos: number; unnamed: number }>>;
  pets: Pet[];
}

export interface MediaFilter {
  storage_id?: string | null;
  album_id?: string | null;
  person_id?: string | null;
  pet_id?: string | null;
  species?: Species | null;
  media_type?: string | null;
  format?: string | null;
  favorites_only?: boolean;
  category?: string | null;
  min_rating?: number;
  min_size?: number;
  query?: string;
  year?: number;
  month?: number;
  tag?: string;
  camera?: string;
  lens?: string;
  /** Unix seconds, from inclusive to exclusive. */
  taken_from?: number;
  taken_to?: number;
  /** "MM-DD" of any year. */
  on_day?: string;
  /** Only these. */
  ids?: string[];
  min_text_score?: number;
  max_text_score?: number;
  color?: string;
  sort?: string;
  limit?: number;
  offset?: number;
}

export interface TimelineBucket {
  year: number;
  month: number;
  count: number;
}

export interface GeoMediaPoint {
  id: string;
  file_name: string;
  media_type: MediaType;
  taken_at: number;
  gps_lat: number;
  gps_lon: number;
  location_name?: string | null;
  width: number;
  height: number;
  is_favorite: boolean;
}

export interface CacheStats {
  ram_entries: number;
  ram_bytes: number;
  ram_budget_bytes: number;
  ram_hits: number;
  disk_hits: number;
  misses: number;
  disk_cache_bytes: number;
  unthumbed_count: number;
}

export interface DirsInfo {
  data_dir: string;
  default_data_dir: string;
  data_bytes: number;
  cache_dir: string;
  default_cache_dir: string;
  cache_bytes: number;
  custom_data_dir: boolean;
  custom_cache_dir: boolean;
  env_override: boolean;
}

export interface TargetPreview {
  resolved_path: string;
  appended_subfolder: boolean;
  valid: boolean;
  error: string | null;
}

export interface MigrateResult {
  ok: boolean;
  new_path: string;
  copied_files: number;
  copied_bytes: number;
  freed_bytes: number;
  restart_required: boolean;
}

export interface LogSnapshot {
  dir: string;
  current_file: string;
  crash_file: string | null;
  has_crash: boolean;
  total_bytes: number;
  lines: string[];
}

export interface Album {
  id: string;
  name: string;
  description: string;
  cover_media_id: string | null;
  item_count: number;
  created_at: number;
  updated_at: number;
  /** Set for albums that fill themselves with what matches. */
  rules: MediaFilter | null;
}

export interface NameCount {
  name: string;
  count: number;
}

export interface Facets {
  tags: NameCount[];
  cameras: NameCount[];
  lenses: NameCount[];
}

export interface PersonGroup {
  id: string;
  name: string;
  sort_order: number;
  collapsed: boolean;
  created_at: number;
  updated_at: number;
}

export interface Person {
  id: string;
  name: string;
  cover_face_id: string | null;
  face_count: number;
  media_count: number;
  is_hidden: boolean;
  group_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface FaceDetection {
  id: string;
  media_id: string;
  person_id: string | null;
  person_name: string | null;
  bbox_x: number;
  bbox_y: number;
  bbox_w: number;
  bbox_h: number;
  confidence: number;
  crop_path: string | null;
  created_at: number;
}

export interface Job {
  id: string;
  kind: string;
  status: "pending" | "running" | "paused" | "completed" | "failed" | "cancelled";
  media_id: string | null;
  file_name: string | null;
  storage_id: string | null;
  target_storage_id: string | null;
  params: Record<string, unknown>;
  progress: number;
  input_bytes: number;
  output_bytes: number;
  output_path: string | null;
  original_retained: boolean;
  retries: number;
  error: string | null;
  created_at: number;
  updated_at: number;
}

export interface DuplicateGroup {
  group_key: string;
  match_type: "exact" | "similar";
  similarity: number;
  items: MediaItem[];
  reclaimable_bytes: number;
}

export interface FormatBreakdown {
  format: string;
  media_type: string;
  count: number;
  bytes: number;
}

export interface SpaceStats {
  trash_count: number;
  total_items: number;
  image_count: number;
  video_count: number;
  audio_count: number;
  favorite_count: number;
  album_count: number;
  person_count: number;
  face_count: number;
  total_bytes: number;
  compressed_items: number;
  saved_bytes: number;
  cache_bytes: number;
  by_format: FormatBreakdown[];
  storages: StorageLocation[];
}

export interface ToolStatus {
  ffmpeg_path: string | null;
  ffmpeg_version: string | null;
  ffprobe_path: string | null;
  magick_path: string | null;
  mozjpeg_builtin: boolean;
  oxipng_builtin: boolean;
}

export type FaceModelPresetId = "buffalo_s" | "buffalo_l" | "antelopev2";
export type FaceClusterMode = "loose" | "balanced" | "strict";

export interface FacePresetInfo {
  id: FaceModelPresetId;
  detector_label: string;
  embedder_label: string;
  approx_mb: number;
  detector_ready: boolean;
  embedder_ready: boolean;
  detector_bytes: number;
  embedder_bytes: number;
  ready: boolean;
}

export interface FaceModelStatus {
  models_dir: string;
  detector_ready: boolean;
  detector_bytes: number;
  landmarks_ready?: boolean;
  embedder_ready: boolean;
  embedder_bytes: number;
  ready: boolean;
  active_preset?: FaceModelPresetId;
  detector_label?: string;
  embedder_label?: string;
  presets?: FacePresetInfo[];
}

export interface SemanticModelStatus {
  models_dir: string;
  visual_ready: boolean;
  visual_bytes: number;
  text_ready: boolean;
  text_bytes: number;
  vocab_ready: boolean;
  ready: boolean;
}

export interface SemanticStatus {
  models: SemanticModelStatus;
  scanning: boolean;
  indexed: number;
  waiting: number;
}

export interface SemanticHit {
  id: string;
  score: number;
}

export interface AppStatus {
  version: string;
  data_dir: string;
  cache_dir: string;
  cache_bytes: number;
  queue_paused: boolean;
  tools: ToolStatus;
  face_models: FaceModelStatus;
  semantic_models?: SemanticModelStatus;
}

export interface ImageCompressOptions {
  jpeg_quality: number;
  convert_heic_to_jpeg: boolean;
  png_lossless: boolean;
  max_dimension: number;
}

export interface VideoTranscodeOptions {
  codec: "h265" | "h264";
  max_height: number;
  crf: number;
  audio_bitrate_kbps: number;
}

/** Access for AI assistants and scripts on this computer. */
export interface AiStatus {
  enabled: boolean;
  running: boolean;
  /** Whether people's names and places may be told. */
  share_details: boolean;
  /** Whether they may export, import and add to albums. */
  allow_changes: boolean;
  export_dir: string | null;
  import_dir: string | null;
  url: string | null;
  access_file: string;
  /** Program that an assistant starts, with the argument `mcp`. */
  command: string;
  last_used: number | null;
}

export interface ImportLook {
  photos: number;
  videos: number;
  audios: number;
  bytes: number;
  /** Of these, how many are in a folder of the library already. */
  in_library: number;
}

export type VlogTransition =
  | "fade"
  | "cut"
  | "fade_black"
  | "slide_left"
  | "slide_right"
  | "slide_up"
  | "wipe_left"
  | "zoom";

/** Edit plan of a vlog; the same as in crates/core/src/vlog.rs. */
export interface VlogShot {
  media_id: string;
  start_ms: number;
  length_ms: number;
  caption: string;
  sound: boolean;
  /** Transition entering this shot from the previous one; omitted/null follows `VlogPlan.transition`. */
  transition?: VlogTransition | null;
}

export interface VlogPlan {
  title: string;
  subtitle: string;
  aspect: "16:9" | "9:16" | "1:1";
  quality: "1080p" | "720p";
  music: string | null;
  /** Who the music is by, shown at the end. */
  music_credit: string;
  transition: VlogTransition;
  shots: VlogShot[];
}

export interface Vlog {
  id: string;
  version: number;
  plan: VlogPlan;
  /** By id; empty in lists. */
  media: Record<string, { video: boolean; duration_ms: number | null; file_name: string; width?: number; height?: number }>;
  duration_ms: number;
  output_path: string | null;
  updated_at: number;
}

export interface MusicTrack {
  id: string;
  title: string;
  artist: string;
  length_s: number;
  genre: Genre | null;
  moods: Mood[];
  bpm: number | null;
  instruments: string;
  description: string;
  url: string;
}

export interface MusicFilter {
  text?: string;
  moods?: string[];
  genre?: string;
  tempo?: "slow" | "medium" | "fast";
  min_s?: number;
  max_s?: number;
  offset?: number;
  limit?: number;
}

export interface VlogEvent {
  from: number;
  to: number;
  photos: number;
  videos: number;
  favorites: number;
  covers: string[];
}

export type CoreEvent =
  | { type: "vlogs_changed" }
  | { type: "library_changed" }
  | { type: "faces_updated" }
  | { type: "pets_updated" }
  | { type: "show_photos"; ids: string[] }
  | { type: "job_updated"; job_id: string }
  | { type: "scan_progress"; storage_id: string; scanned: number; total: number; phase: "list" | "metadata"; done: boolean }
  | { type: "scan_failed"; storage_id: string; error: string }
  | { type: "face_scan_progress"; processed: number; total: number; faces_found: number; done: boolean; error: string | null }
  | { type: "pet_scan_progress"; processed: number; total: number; found: number; done: boolean; error: string | null }
  | { type: "semantic_scan_progress"; processed: number; total: number; done: boolean; error: string | null }
  | { type: "videos_unreadable"; count: number }
  | { type: "model_download_progress"; model: string; downloaded: number; total: number | null }
  | { type: "thumb_warm_progress"; processed: number; total: number; done: boolean };

/** Build cross-platform Tauri custom URI scheme URL for `shibapix://`. */
function schemeOrigin(): string {
  // Windows WebView2 serves custom protocols at http://<scheme>.localhost; macOS/Linux WebKit uses <scheme>://localhost
  return isWindows ? "http://shibapix.localhost" : "shibapix://localhost";
}

const VERSIONS_KEY = "shibapix.photo-versions";
const versions: Record<string, number> = (() => {
  try {
    return JSON.parse(localStorage.getItem(VERSIONS_KEY) ?? "{}");
  } catch {
    return {};
  }
})();

/** After an edit in place: pictures are cached for good under their address, so it has to change. */
export function renewPhoto(mediaId: string): void {
  versions[mediaId] = Math.floor(Date.now() / 1000);
  localStorage.setItem(VERSIONS_KEY, JSON.stringify(versions));
}

export function thumbUrl(mediaId: string, size: "sm" | "md" | "lg" = "sm"): string {
  if (!isTauri) return `https://picsum.photos/seed/${encodeURIComponent(mediaId)}/480/360`;
  return `${schemeOrigin()}/thumb/${encodeURIComponent(mediaId)}?size=${size}${versions[mediaId] ? `&v=${versions[mediaId]}` : ""}`;
}

export type MapTileProvider =
  | "amap"
  | "amap_dark"
  | "amap_light"
  | "amap_sat"
  | "amap_label"
  | "osm"
  | "osm_dark"
  | "osm_light"
  | "esri_sat";

/** Address pattern of cached map tiles. The app fetches, tints, and caches tiles locally. */
export function mapTileUrl(provider: MapTileProvider = "osm"): string {
  if (isTauri) return `${schemeOrigin()}/map/${provider}/{z}/{x}/{y}`;
  switch (provider) {
    case "amap":
    case "amap_dark":
    case "amap_light":
      return "https://webrd01.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}";
    case "amap_sat":
      return "https://webst01.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}";
    case "amap_label":
      return "https://webst01.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}";
    case "esri_sat":
      return "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
    default:
      return "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  }
}

export function mediaUrl(mediaId: string, converted = false): string {
  if (!isTauri) return `https://picsum.photos/seed/${encodeURIComponent(mediaId)}/1600/1080`;
  const params: string[] = [];
  if (converted) params.push("converted");
  if (versions[mediaId]) params.push(`v=${versions[mediaId]}`);
  const qs = params.length > 0 ? `?${params.join("&")}` : "";
  return `${schemeOrigin()}/media/${encodeURIComponent(mediaId)}${qs}`;
}

/** `converted` asks for a version that plays everywhere. */
export function liveUrl(mediaId: string, converted: boolean, attempt = 0): string {
  const params: string[] = [];
  if (converted) params.push("converted");
  if (attempt > 0) params.push(`r=${attempt}`);
  const qs = params.length > 0 ? `?${params.join("&")}` : "";
  return `${schemeOrigin()}/live/${encodeURIComponent(mediaId)}${qs}`;
}

export function compressedUrl(mediaId: string): string {
  if (!isTauri) return `https://picsum.photos/seed/${encodeURIComponent(mediaId)}/1600/1080?blur=1`;
  return `${schemeOrigin()}/compressed/${encodeURIComponent(mediaId)}`;
}

/** The last video made of a draft. `path` makes the address a new one for a new video. */
export function vlogUrl(id: string, path: string): string {
  return `${schemeOrigin()}/vlog/${encodeURIComponent(id)}?${encodeURIComponent(path)}`;
}

/** Background music stream for a vlog draft. `path` busts browser cache when switching songs. */
export function vlogMusicUrl(id: string, path: string, opts?: { wav?: boolean }): string {
  return `${schemeOrigin()}/vlog-music/${encodeURIComponent(id)}?p=${encodeURIComponent(path)}${opts?.wav ? "&wav=1" : ""}`;
}

export function petUrl(sightingId: string): string {
  if (!isTauri) return `https://picsum.photos/seed/${encodeURIComponent(sightingId)}/200/200`;
  return `${schemeOrigin()}/pet/${encodeURIComponent(sightingId)}`;
}

export function faceUrl(faceId: string): string {
  if (!isTauri) return `https://picsum.photos/seed/${encodeURIComponent(faceId)}/200/200`;
  return `${schemeOrigin()}/face/${encodeURIComponent(faceId)}`;
}

async function rpc<T>(method: string, params?: Record<string, unknown>): Promise<T> {
  if (!isTauri) {
    return browserMockRpc(method, params) as T;
  }
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>("rpc", { method, params: params ?? null });
}

export async function subscribeEvents(handler: (ev: CoreEvent) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  const { listen } = await import("@tauri-apps/api/event");
  return listen<CoreEvent>("shibapix:event", (e) => handler(e.payload));
}

export const api = {
  status: () => rpc<AppStatus>("status"),
  downloadFfmpeg: () => rpc<AppStatus["tools"]>("tools.download_ffmpeg"),

  listStorages: () => rpc<StorageLocation[]>("storages.list"),
  addStorage: (input: { name: string; kind: StorageKind; root_path: string; config?: Record<string, unknown> }) =>
    rpc<StorageLocation>("storages.add", input),
  renameStorage: (id: string, name: string) => rpc<StorageLocation>("storages.rename", { id, name }),
  /** Resolves to `ok: false` with `reason` if the folder is missing or none of its photos are found (unless `force`). */
  relocateStorage: (id: string, path: string, force = false) =>
    rpc<{ ok: boolean; reason?: "missing" | "no_match" | null }>("storages.relocate", { id, path, force }),
  removeStorage: (id: string) => rpc<{ ok: boolean }>("storages.remove", { id }),
  testStorage: (input: { id?: string; name?: string; kind?: StorageKind; root_path?: string; config?: Record<string, unknown> }) =>
    rpc<{ ok: boolean; message: string; writable: boolean }>("storages.test", input),
  scanStorage: (id: string) => rpc<{ started: boolean }>("storages.scan", { id }),
  scanAllStorages: () => rpc<{ started: boolean }>("storages.scan_all"),

  /** The whole filtered library. Skips parsing and returns null if nothing changed since `previous`. */
  listGrid: async (filter: MediaFilter, previous?: string): Promise<{ raw: string; items: GridItem[] } | null> => {
    const raw = await rpc<string>("media.list_compact", filter as Record<string, unknown>);
    return raw === previous ? null : { raw, items: (JSON.parse(raw) as CompactRow[]).map(fromCompact) };
  },
  /** `edit` goes to crates/media/src/edit.rs; the answer names the edited photo. */
  editPhoto: (id: string, edit: Edit, replace: boolean) => rpc<{ id: string }>("media.edit", { id, edit, replace }),
  checkLive: (id: string) => rpc<{ live: boolean }>("media.live", { id }),
  photoInfo: (id: string) => rpc<PhotoInfo>("media.exif", { id }),
  categoryCounts: (storage_id?: string | null) =>
    rpc<CategoryCounts>("media.category_counts", storage_id ? { storage_id } : undefined),
  reclassifyScreenshots: () => rpc<{ promoted: number }>("media.reclassify_screenshots"),
  getMediaDetail: (id: string) =>
    rpc<{ item: MediaItem; albums: Album[]; faces: FaceDetection[] }>("media.get", { id }),
  timelineBuckets: () => rpc<TimelineBucket[]>("media.timeline_buckets"),
  listGeoPoints: (storage_id?: string | null) =>
    rpc<GeoMediaPoint[]>("media.geo_points", storage_id ? { storage_id } : undefined),
  setMediaGps: (ids: string[], lat: number | null, lon: number | null) =>
    rpc<{ changed: number }>("media.set_gps", { ids, lat, lon }),
  setRating: (ids: string[], rating: number) => rpc<{ changed: number }>("media.set_rating", { ids, rating }),
  setFavorite: (ids: string[], favorite: boolean) =>
    rpc<{ changed: number }>("media.set_favorite", { ids, favorite }),
  batchCopy: (ids: string[], target_dir: string) =>
    rpc<{ succeeded: number; failed: string[] }>("media.batch_copy", { ids, target_dir }),
  batchMove: (ids: string[], target_dir: string) =>
    rpc<{ succeeded: number; failed: string[] }>("media.batch_move", { ids, target_dir }),
  batchRename: (ids: string[], pattern: string) =>
    rpc<{ succeeded: number; failed: string[] }>("media.batch_rename", { ids, pattern }),
  batchDelete: (ids: string[], mode: "trash" | "index_only" | "permanent") =>
    rpc<{ succeeded: number; failed: string[]; system_bin: number }>("media.batch_delete", { ids, mode }),

  /** `look` also checks the trash folders themselves, which takes longer on a NAS. */
  listTrash: (look: boolean) => rpc<TrashStatus>("trash.list", { look }),
  restoreTrash: (ids: string[]) => rpc<{ succeeded: number; failed: string[] }>("trash.restore", { ids }),
  purgeTrash: (ids: string[]) => rpc<{ succeeded: number; failed: string[] }>("trash.purge", { ids }),
  emptyTrash: () => rpc<{ succeeded: number; failed: string[] }>("trash.empty"),

  folderDataStatus: () => rpc<FolderDataStatus>("folder_data.status"),
  syncFolderData: () => rpc<{ ok: boolean }>("folder_data.sync"),
  backupStatus: () => rpc<BackupStatus>("backup.status"),
  backupNow: () => rpc<{ ok: boolean }>("backup.now"),
  setBackupDir: (dir: string | null) => rpc<{ ok: boolean }>("backup.set_dir", { dir }),
  inspectBackup: (path: string) =>
    rpc<{ backup: BackupContents; current: BackupContents }>("backup.inspect", { path }),
  restoreBackup: (path: string) => rpc<{ ok: boolean }>("backup.restore", { path }),

  listAlbums: () => rpc<Album[]>("albums.list"),
  /** With `rules` the album fills itself with what matches. */
  createAlbum: (name: string, description = "", rules?: MediaFilter) =>
    rpc<Album>("albums.create", { name, description, rules }),
  facets: () => rpc<Facets>("media.facets"),
  /** `count` is how many of the given photos have the tag. */
  tagsOf: (ids: string[]) => rpc<NameCount[]>("tags.of", { ids }),
  updateTags: (ids: string[], add: string[], remove: string[]) =>
    rpc<{ ok: boolean }>("tags.update", { ids, add, remove }),
  renameTag: (from: string, to: string) => rpc<{ ok: boolean }>("tags.rename", { from, to }),
  deleteTag: (tag: string) => rpc<{ ok: boolean }>("tags.delete", { tag }),
  renameAlbum: (id: string, name: string, description?: string) =>
    rpc<Album>("albums.rename", { id, name, description }),
  deleteAlbum: (id: string) => rpc<{ ok: boolean }>("albums.delete", { id }),
  addToAlbum: (album_id: string, media_ids: string[]) =>
    rpc<{ added: number }>("albums.add_media", { album_id, media_ids }),
  removeFromAlbum: (album_id: string, media_ids: string[]) =>
    rpc<{ removed: number }>("albums.remove_media", { album_id, media_ids }),
  setAlbumCover: (album_id: string, media_id: string | null) =>
    rpc<Album>("albums.set_cover", { album_id, media_id }),

  faceModelStatus: () => rpc<FaceModelStatus>("faces.model_status"),
  downloadFaceModels: (preset?: FaceModelPresetId) =>
    rpc<FaceModelStatus>("faces.download_models", preset ? { preset } : {}),
  selectFacePreset: (preset: FaceModelPresetId) =>
    rpc<FaceModelStatus>("faces.select_preset", { preset }),
  importFaceModel: (kind: "detector" | "embedder", path: string) =>
    rpc<FaceModelStatus>("faces.import_model", { kind, path }),
  scanFaces: (rescan_all = false) => rpc<{ started: boolean }>("faces.scan_library", { rescan_all }),
  stopFaceScan: () => rpc<{ ok: boolean }>("faces.stop_scan"),
  reclusterFaces: (opts?: { threshold?: number; mode?: FaceClusterMode }) =>
    rpc<{ assigned: number; merged: number }>("faces.recluster", opts ?? {}),
  petStatus: () => rpc<PetStatus>("pets.status"),
  semanticStatus: () => rpc<SemanticStatus>("semantic.status"),
  downloadSemanticModels: () => rpc<SemanticModelStatus>("semantic.download_models"),
  importSemanticModel: (kind: "visual" | "text" | "vocab", path: string) =>
    rpc<SemanticModelStatus>("semantic.import_model", { kind, path }),
  scanSemantic: (rescan_all = false) => rpc<{ started: boolean }>("semantic.scan", { rescan_all }),
  stopSemanticScan: () => rpc<{ ok: boolean }>("semantic.stop_scan"),
  semanticSearch: (query: string, limit = 150, min_score = 0.2) =>
    rpc<SemanticHit[]>("semantic.search", { query, limit, min_score }),
  semanticSimilar: (media_id: string, limit = 60, min_score = 0.55) =>
    rpc<SemanticHit[]>("semantic.similar", { media_id, limit, min_score }),
  downloadPetModels: () => rpc<PetStatus["models"]>("pets.download_models"),
  scanPets: () => rpc<{ ok: boolean }>("pets.scan"),
  stopPetScan: () => rpc<{ ok: boolean }>("pets.stop_scan"),
  unnamedPets: (species: Species, limit: number) => rpc<Sighting[]>("pets.unnamed", { species, limit }),
  petSightings: (pet_id: string) => rpc<Sighting[]>("pets.sightings", { pet_id }),
  petSuggestions: (pet_id: string) => rpc<Sighting[]>("pets.suggestions", { pet_id }),
  petsInPhoto: (media_id: string) => rpc<Sighting[]>("pets.in_photo", { media_id }),
  createPet: (name: string, species: Species, sighting_ids: string[]) =>
    rpc<Pet>("pets.create", { name, species, sighting_ids }),
  renamePet: (id: string, name: string) => rpc<Pet>("pets.rename", { id, name }),
  deletePet: (id: string) => rpc<{ ok: boolean }>("pets.delete", { id }),
  assignPets: (sighting_ids: string[], pet_id: string | null) =>
    rpc<{ ok: boolean }>("pets.assign", { sighting_ids, pet_id }),
  refusePets: (sighting_ids: string[], pet_id: string) => rpc<{ ok: boolean }>("pets.refuse", { sighting_ids, pet_id }),
  dismissPets: (sighting_ids: string[]) => rpc<{ ok: boolean }>("pets.dismiss", { sighting_ids }),
  listPersons: (include_hidden = false) => rpc<Person[]>("faces.persons", { include_hidden }),
  createPerson: (name: string, face_id?: string) => rpc<Person>("faces.create_person", { name, face_id }),
  renamePerson: (id: string, name: string) => rpc<Person>("faces.rename_person", { id, name }),
  mergePersons: (target_id: string, source_ids: string[]) =>
    rpc<Person>("faces.merge_persons", { target_id, source_ids }),
  setPersonsHidden: (ids: string[], hidden: boolean) =>
    rpc<{ changed: number }>("faces.set_hidden", { ids, hidden }),
  listPersonGroups: () => rpc<PersonGroup[]>("faces.groups"),
  createPersonGroup: (name: string) => rpc<PersonGroup>("faces.create_group", { name }),
  renamePersonGroup: (id: string, name: string) => rpc<PersonGroup>("faces.rename_group", { id, name }),
  setPersonGroupCollapsed: (id: string, collapsed: boolean) =>
    rpc<{ ok: boolean }>("faces.set_group_collapsed", { id, collapsed }),
  deletePersonGroup: (id: string) => rpc<{ ok: boolean }>("faces.delete_group", { id }),
  setPersonsGroup: (ids: string[], group_id: string | null) =>
    rpc<{ changed: number }>("faces.set_persons_group", { ids, group_id }),
  assignFace: (face_id: string, person_id: string | null) =>
    rpc<{ ok: boolean }>("faces.assign_face", { face_id, person_id }),
  unassignPersonMedia: (person_id: string, media_ids: string[]) =>
    rpc<{ changed: number }>("faces.unassign_person_media", { person_id, media_ids }),
  reassignPersonMedia: (
    from_person_id: string,
    media_ids: string[],
    target: { to_person_id?: string; new_person_name?: string },
  ) =>
    rpc<{ target_person_id: string; changed: number }>("faces.reassign_person_media", {
      from_person_id,
      media_ids,
      ...target,
    }),

  enqueueCompress: (
    media_ids: string[],
    image_options: ImageCompressOptions,
    video_options: VideoTranscodeOptions,
  ) => rpc<Job[]>("compress.enqueue", { media_ids, image_options, video_options }),
  confirmCleanOriginal: (media_id: string, job_id?: string) =>
    rpc<MediaItem>("compress.confirm_clean_original", { media_id, job_id }),
  discardCompressed: (media_id: string) =>
    rpc<{ ok: boolean }>("compress.discard_compressed", { media_id }),

  transferStorage: (media_ids: string[], target_storage_id: string, action: "copy" | "migrate" | "archive") =>
    rpc<Job[]>("storage.transfer", { media_ids, target_storage_id, action }),

  startExport: (ids: string[], dir: string, options: { photos: "original" | "jpeg"; numbered: boolean }) =>
    rpc<Job>("export.start", { ids, dir, clips: true, ...options }),
  importDefaults: () => rpc<{ dir: string | null; by_month: boolean }>("import.defaults"),
  lookAtImport: (paths: string[]) => rpc<ImportLook>("import.look", { paths }),
  startImport: (paths: string[], dir: string, by_month: boolean, album_id: string | null) =>
    rpc<Job>("import.start", { paths, dir, by_month, album_id }),

  listJobs: (limit = 200) => rpc<Job[]>("jobs.list", { limit }),
  retryJob: (id: string) => rpc<Job>("jobs.retry", { id }),
  cancelJob: (id: string) => rpc<{ ok: boolean }>("jobs.cancel", { id }),
  clearFinishedJobs: () => rpc<{ cleared: number }>("jobs.clear_finished"),
  setQueuePaused: (paused: boolean) => rpc<{ paused: boolean }>("jobs.set_paused", { paused }),

  scanDuplicates: (max_hamming = 6) => rpc<DuplicateGroup[]>("duplicates.scan", { max_hamming }),
  spaceStats: () => rpc<SpaceStats>("stats.space"),
  clearThumbCache: () => rpc<{ freed_bytes: number }>("cache.clear_thumbs"),
  cacheStats: () => rpc<CacheStats>("cache.stats"),
  prewarmThumbs: () => rpc<{ started: boolean }>("cache.prewarm_thumbs"),

  dirsInfo: () => rpc<DirsInfo>("dirs.info"),
  previewTargetDir: (kind: "data" | "cache", path: string) =>
    rpc<TargetPreview>("dirs.preview_target", { kind, path }),
  migrateCacheDir: (path?: string, reset = false) =>
    rpc<MigrateResult>("dirs.migrate_cache", { ...(path ? { path } : {}), reset }),
  migrateDataDir: (path?: string, reset = false) =>
    rpc<MigrateResult>("dirs.migrate_data", { ...(path ? { path } : {}), reset }),

  vlogEvents: () => rpc<VlogEvent[]>("vlog.events", {}),
  listVlogs: () => rpc<Vlog[]>("vlog.list"),
  getVlog: (id: string) => rpc<Vlog>("vlog.get", { id }),
  /** A first draft, of chosen photos or the best of a period. */
  suggestVlog: (from: { ids: string[] } | { from: number; to: number; title: string }) => rpc<Vlog>("vlog.suggest", from),
  /** Fails if the draft is no longer the one with this version. */
  saveVlog: (id: string, version: number, plan: VlogPlan) => rpc<Vlog>("vlog.save", { id, version, plan }),
  vlogShots: (ids: string[]) => rpc<VlogShot[]>("vlog.shots", { ids }),
  deleteVlog: (id: string) => rpc<null>("vlog.delete", { id }),
  /** How a shot will look, as a data URL. */
  vlogStill: (plan: VlogPlan, shot: number) => rpc<string | null>("vlog.still", { plan, shot }),
  /** Asks the internet for free music. */
  findMusic: (filter: MusicFilter) => rpc<{ total: number; tracks: MusicTrack[] }>("music.find", { ...filter }),
  fetchMusic: (id: string) => rpc<{ path: string; credit: string }>("music.fetch", { id }),
  renderVlog: (id: string) => rpc<Job>("vlog.render", { id }),

  aiStatus: () => rpc<AiStatus>("ai.status"),
  aiSet: (change: Partial<Pick<AiStatus, "enabled" | "share_details" | "allow_changes">> & { export_dir?: string; import_dir?: string }) => rpc<AiStatus>("ai.set", change),

  lanStatus: () => rpc<LanStatus>("lan.status"),
  lanStart: () => rpc<LanStatus>("lan.start"),
  lanStop: () => rpc<LanStatus>("lan.stop"),
  /** An empty password turns password sign-in off. */
  lanSetPassword: (password: string) => rpc<LanStatus>("lan.set_password", { password }),
  lanSetUpload: (enabled: boolean, more: { dir?: string; by_month?: boolean } = {}) =>
    rpc<LanStatus>("lan.set_upload", { enabled, ...more }),

  getSettings: () => rpc<Record<string, unknown>>("settings.get"),
  setSetting: (key: string, value: unknown) => rpc<{ ok: boolean }>("settings.set", { key, value }),

  readLogs: (max_lines = 400, level?: string) => rpc<LogSnapshot>("logs.read", { max_lines, level }),
  writeLog: (level: "info" | "warn" | "error", source: string, message: string) =>
    rpc<{ ok: boolean }>("logs.write", { level, source, message }),
  clearLogs: () => rpc<{ freed_bytes: number }>("logs.clear"),
};

// Lightweight fallback for browser-only Vite dev preview
function browserMockRpc(method: string, _params?: Record<string, unknown>): unknown {
  if (method === "status") {
    return {
      version: "0.1.0",
      data_dir: "Browser Preview Mode",
      cache_dir: "Browser Cache",
      cache_bytes: 0,
      queue_paused: false,
      tools: {
        ffmpeg_path: null,
        ffmpeg_version: null,
        ffprobe_path: null,
        magick_path: null,
        mozjpeg_builtin: true,
        oxipng_builtin: true,
      },
      face_models: {
        models_dir: "models/faces",
        detector_ready: false,
        detector_bytes: 0,
        landmarks_ready: false,
        embedder_ready: false,
        embedder_bytes: 0,
        ready: false,
        active_preset: "buffalo_s",
        detector_label: "SCRFD-500M 5-pt",
        embedder_label: "MobileFaceNet",
        presets: [
          {
            id: "buffalo_s",
            detector_label: "SCRFD-500M 5-pt",
            embedder_label: "MobileFaceNet",
            approx_mb: 16,
            detector_ready: false,
            embedder_ready: false,
            detector_bytes: 0,
            embedder_bytes: 0,
            ready: false,
          },
          {
            id: "buffalo_l",
            detector_label: "SCRFD-10G 5-pt",
            embedder_label: "ResNet50 ArcFace",
            approx_mb: 191,
            detector_ready: false,
            embedder_ready: false,
            detector_bytes: 0,
            embedder_bytes: 0,
            ready: false,
          },
          {
            id: "antelopev2",
            detector_label: "SCRFD-10G 5-pt",
            embedder_label: "Glint360K R100",
            approx_mb: 277,
            detector_ready: false,
            embedder_ready: false,
            detector_bytes: 0,
            embedder_bytes: 0,
            ready: false,
          },
        ],
      },
    };
  }
  if (method === "stats.space") {
    return {
      total_items: 0,
      image_count: 0,
      video_count: 0,
      audio_count: 0,
      favorite_count: 0,
      album_count: 0,
      person_count: 0,
      face_count: 0,
      total_bytes: 0,
      compressed_items: 0,
      saved_bytes: 0,
      cache_bytes: 0,
      by_format: [],
      storages: [],
    };
  }
  if (method === "cache.stats") {
    return {
      ram_entries: 0,
      ram_bytes: 0,
      ram_budget_bytes: 67108864,
      ram_hits: 0,
      disk_hits: 0,
      misses: 0,
      disk_cache_bytes: 0,
      unthumbed_count: 0,
    };
  }
  if (method === "dirs.info") {
    return {
      data_dir: "Browser Preview Mode",
      default_data_dir: "Browser Preview Mode",
      data_bytes: 0,
      cache_dir: "Browser Cache",
      default_cache_dir: "Browser Cache",
      cache_bytes: 0,
      custom_data_dir: false,
      custom_cache_dir: false,
      env_override: false,
    };
  }
  if (method === "dirs.preview_target") {
    return { resolved_path: String(_params?.path ?? ""), appended_subfolder: false, valid: true, error: null };
  }
  if (method === "dirs.migrate_cache" || method === "dirs.migrate_data") {
    return {
      ok: true,
      new_path: String(_params?.path ?? "Browser Preview Mode"),
      copied_files: 0,
      copied_bytes: 0,
      freed_bytes: 0,
      restart_required: method === "dirs.migrate_data",
    };
  }
  if (method === "logs.read") {
    return { dir: "Browser Preview Mode", current_file: "", crash_file: null, has_crash: false, total_bytes: 0, lines: [] };
  }
  if (method === "logs.clear") return { freed_bytes: 0 };
  if (method === "media.list_compact") return "[]";
  if (method === "media.facets") return { tags: [], cameras: [], lenses: [] };
  if (method === "tags.of") return [];
  if (method === "media.live") return { live: false };
  if (method.startsWith("trash.")) return { items: [], days: 30, succeeded: 0, failed: [] };
  if (method === "folder_data.status") return { on: true, folders: [] };
  if (method === "backup.status") return { dir: null, files: [], error: null, recovered: null };
  if (method.startsWith("ai.")) return {
    enabled: false, running: false, share_details: false, allow_changes: false, export_dir: null, import_dir: null, url: null, access_file: "", command: "shibapix", last_used: null,
  };
  if (method === "music.find") return { total: 0, tracks: [] };
  if (method === "vlog.events") return [{ from: 1790000000, to: 1790020000, photos: 42, videos: 5, favorites: 3, covers: ["a", "b", "c", "d"] }];
  if (method.startsWith("vlog.") && method !== "vlog.list") {
    if (method === "vlog.still") return null;
    const shots = ["a", "b", "c"].map((media_id) => ({ media_id, start_ms: 0, length_ms: 3000, caption: "", sound: true }));
    const plan = { title: "Kyoto", subtitle: "", aspect: "16:9", quality: "1080p", music: null, music_credit: "", transition: "fade", shots };
    return { id: "demo", version: 1, plan: _params?.plan ?? plan, media: {}, duration_ms: 8000, output_path: null, updated_at: 0 };
  }
  if (method === "import.defaults") return { dir: "D:/Photos", by_month: true };
  if (method === "import.look") return { photos: 24, videos: 3, audios: 2, bytes: 812_000_000, in_library: 2 };
  if (method.startsWith("lan.")) return {
    running: false, addresses: [], devices: 0, password_set: false, upload: { enabled: false, dir: null, by_month: false },
  };
  if (method === "pets.status") return { models: { ready: false, missing_bytes: 108752596 }, scanning: false, waiting: 0, species: {}, pets: [] };
  if (method === "semantic.status") {
    return {
      models: { models_dir: "models/semantic", visual_ready: false, visual_bytes: 0, text_ready: false, text_bytes: 0, vocab_ready: false, ready: false },
      scanning: false,
      indexed: 0,
      waiting: 0,
    };
  }
  if (method === "semantic.search" || method === "semantic.similar") return [];
  if (["pets.unnamed", "pets.sightings", "pets.suggestions", "pets.in_photo"].includes(method)) return [];
  if (method === "media.reclassify_screenshots") return { promoted: 0 };
  if (method === "settings.get" || method === "media.category_counts") return {};
  if (
    method.endsWith(".list") ||
    method === "faces.persons" ||
    method === "faces.groups" ||
    method === "duplicates.scan" ||
    method === "media.timeline_buckets" ||
    method === "media.geo_points"
  ) {
    return [];
  }
  return { ok: true };
}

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

export interface DiskVolume {
  root: string;
  suggested_dir: string;
  free_bytes: number;
  total_bytes: number;
  is_system: boolean;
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
  volumes?: DiskVolume[];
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

export function thumbUrl(mediaId: string, size: "sm" | "md" | "lg" = "sm", retry = 0): string {
  if (!isTauri) return `https://picsum.photos/seed/${encodeURIComponent(mediaId)}/480/360`;
  const params = [`size=${size}`];
  if (versions[mediaId]) params.push(`v=${versions[mediaId]}`);
  if (retry > 0) params.push(`r=${retry}`);
  return `${schemeOrigin()}/thumb/${encodeURIComponent(mediaId)}?${params.join("&")}`;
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

export function mediaUrl(mediaId: string, converted = false, attempt = 0): string {
  if (!isTauri) return `https://picsum.photos/seed/${encodeURIComponent(mediaId)}/1600/1080`;
  const params: string[] = [];
  if (converted) params.push("converted");
  if (versions[mediaId]) params.push(`v=${versions[mediaId]}`);
  if (attempt > 0) params.push(`r=${attempt}`);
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

let mockFaceInstalled: Record<FaceModelPresetId, boolean> = {
  buffalo_s: true,
  buffalo_l: false,
  antelopev2: false,
};
let mockFaceActive: FaceModelPresetId = "buffalo_s";
let mockSemanticInstalled = false;

function buildMockFaceStatus(): FaceModelStatus {
  const presets = (
    [
      { id: "buffalo_s" as const, det: "SCRFD-500M 5-pt", emb: "MobileFaceNet", mb: 16, detB: 2_540_000, embB: 13_630_000 },
      { id: "buffalo_l" as const, det: "SCRFD-10G 5-pt", emb: "ResNet50 ArcFace", mb: 191, detB: 16_900_000, embB: 174_200_000 },
      { id: "antelopev2" as const, det: "SCRFD-10G 5-pt", emb: "Glint360K R100", mb: 277, detB: 16_900_000, embB: 261_500_000 },
    ]
  ).map((p) => {
    const ready = mockFaceInstalled[p.id];
    return {
      id: p.id,
      detector_label: p.det,
      embedder_label: p.emb,
      approx_mb: p.mb,
      detector_ready: ready,
      embedder_ready: ready,
      detector_bytes: ready ? p.detB : 0,
      embedder_bytes: ready ? p.embB : 0,
      ready,
    };
  });
  const cur = presets.find((p) => p.id === mockFaceActive) ?? presets[0]!;
  return {
    models_dir: "models/faces",
    detector_ready: cur.detector_ready,
    detector_bytes: cur.detector_bytes,
    landmarks_ready: cur.detector_ready,
    embedder_ready: cur.embedder_ready,
    embedder_bytes: cur.embedder_bytes,
    ready: cur.ready,
    active_preset: cur.id,
    detector_label: cur.detector_label,
    embedder_label: cur.embedder_label,
    presets,
  };
}

function buildMockSemanticStatus(): SemanticStatus {
  const r = mockSemanticInstalled;
  return {
    models: {
      models_dir: "models/semantic",
      visual_ready: r,
      visual_bytes: r ? 172_400_000 : 0,
      text_ready: r,
      text_bytes: r ? 156_800_000 : 0,
      vocab_ready: r,
      ready: r,
    },
    scanning: false,
    indexed: r ? 12 : 0,
    waiting: r ? 0 : 12,
  };
}

// Lightweight fallback for browser-only Vite dev preview
function browserMockRpc(method: string, _params?: Record<string, unknown>): unknown {
  if (method === "status") {
    return {
      version: "0.6.10",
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
      face_models: buildMockFaceStatus(),
      semantic_models: buildMockSemanticStatus().models,
    };
  }
  if (method === "faces.model_status") return buildMockFaceStatus();
  if (method === "faces.download_models") {
    const preset = (_params?.preset as FaceModelPresetId | undefined) ?? mockFaceActive;
    mockFaceInstalled = { ...mockFaceInstalled, [preset]: true };
    mockFaceActive = preset;
    return buildMockFaceStatus();
  }
  if (method === "faces.select_preset") {
    const preset = (_params?.preset as FaceModelPresetId | undefined) ?? mockFaceActive;
    mockFaceActive = preset;
    return buildMockFaceStatus();
  }
  if (method === "semantic.download_models") {
    mockSemanticInstalled = true;
    return buildMockSemanticStatus().models;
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
      data_dir: "C:\\Users\\Demo\\AppData\\Local\\app.shibapix.desktop",
      default_data_dir: "C:\\Users\\Demo\\AppData\\Local\\app.shibapix.desktop",
      data_bytes: 0,
      cache_dir: "C:\\Users\\Demo\\AppData\\Local\\app.shibapix.desktop\\cache",
      default_cache_dir: "C:\\Users\\Demo\\AppData\\Local\\app.shibapix.desktop\\cache",
      cache_bytes: 0,
      custom_data_dir: false,
      custom_cache_dir: false,
      env_override: false,
      volumes: [
        {
          root: "D:\\",
          suggested_dir: "D:\\ShibaPixData",
          free_bytes: 486_000_000_000,
          total_bytes: 1_000_000_000_000,
          is_system: false,
        },
        {
          root: "E:\\",
          suggested_dir: "E:\\ShibaPixData",
          free_bytes: 1_180_000_000_000,
          total_bytes: 2_000_000_000_000,
          is_system: false,
        },
        {
          root: "C:\\",
          suggested_dir: "C:\\ShibaPixData",
          free_bytes: 42_000_000_000,
          total_bytes: 256_000_000_000,
          is_system: true,
        },
      ],
    };
  }
  if (method === "dirs.preview_target") {
    const raw = String(_params?.path ?? "").trim();
    const kind = String(_params?.kind ?? "data");
    const sub = kind === "cache" ? "ShibaPixCache" : "ShibaPixData";
    const isRoot = /^[A-Za-z]:\\?$/.test(raw);
    const resolved = isRoot ? `${raw.replace(/\\?$/, "\\")}${sub}` : raw;
    return {
      resolved_path: resolved,
      appended_subfolder: isRoot,
      valid: raw.length > 0,
      error: raw.length > 0 ? null : "Path cannot be empty",
    };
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
  if (method === "media.list_compact") {
    const rows = BROWSER_MOCK_GEO.map((m) => [
      m.id,
      m.file_name,
      m.media_type === "video" ? 1 : m.media_type === "audio" ? 2 : 0,
      m.media_type === "video" ? "mp4" : "jpeg",
      m.width ?? 4000,
      m.height ?? 3000,
      m.media_type === "video" ? 18000 : null,
      m.taken_at,
      m.media_type === "video" ? 42_000_000 : 4_800_000,
      m.is_favorite ? 1 : 0,
      0,
      null,
      0,
      "",
      m.is_favorite ? 5 : 4,
      0,
      4,
    ]);
    return JSON.stringify(rows);
  }
  if (method === "media.get") {
    const id = String(_params?.id ?? BROWSER_MOCK_GEO[0]!.id);
    const m = BROWSER_MOCK_GEO.find((x) => x.id === id) ?? BROWSER_MOCK_GEO[0]!;
    return {
      item: {
        id: m.id,
        storage_id: "mock-local",
        rel_path: `2026/${m.file_name}`,
        abs_path: `D:/Photos/${m.file_name}`,
        file_name: m.file_name,
        media_type: m.media_type,
        format: m.media_type === "video" ? "mp4" : "jpeg",
        mime_type: m.media_type === "video" ? "video/mp4" : "image/jpeg",
        size_bytes: m.media_type === "video" ? 42_000_000 : 4_800_000,
        width: m.width,
        height: m.height,
        duration_ms: m.media_type === "video" ? 18000 : null,
        taken_at: m.taken_at,
        modified_at: m.taken_at,
        created_at: m.taken_at,
        camera_make: "FUJIFILM",
        camera_model: "X-T5",
        lens_model: "XF35mmF2 R WR",
        iso: 200,
        aperture: "f/2.0",
        shutter_speed: "1/500s",
        focal_length: "35mm",
        gps_lat: m.gps_lat,
        gps_lon: m.gps_lon,
        location_name: m.location_name,
        video_codec: m.media_type === "video" ? "h264" : null,
        audio_codec: m.media_type === "video" ? "aac" : null,
        bitrate: null,
        sha256: null,
        dhash: null,
        is_favorite: m.is_favorite,
        rating: m.is_favorite ? 5 : 4,
        thumb_ready: true,
        faces_scanned: true,
        compressed_path: null,
        compressed_size: null,
        original_cleaned: false,
        color_palette: "#c63928,#e67e22,#2d4a31,#eab974,#1c1f22",
        color_buckets: (1 << 0) | (1 << 1) | (1 << 3),
      },
      albums: [],
      faces: [],
    };
  }
  if (method === "media.geo_points") {
    return BROWSER_MOCK_GEO;
  }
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
    return buildMockSemanticStatus();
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
    method === "media.timeline_buckets"
  ) {
    return [];
  }
  return { ok: true };
}

/** Built-in multi-year geotagged test fixtures used strictly in non-Tauri browser preview mode. */
const BROWSER_MOCK_GEO: GeoMediaPoint[] = [
  { id: "geo-01", file_name: "Shanghai_Bund_Spring.JPG", media_type: "image", taken_at: Date.UTC(2024, 2, 12, 9, 30) / 1000, gps_lat: 31.2397, gps_lon: 121.4908, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-02", file_name: "Shanghai_Coffee.JPG", media_type: "image", taken_at: Date.UTC(2024, 2, 12, 11, 15) / 1000, gps_lat: 31.2401, gps_lon: 121.4912, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-03", file_name: "Beijing_ForbiddenCity.JPG", media_type: "image", taken_at: Date.UTC(2024, 4, 3, 14, 20) / 1000, gps_lat: 39.9163, gps_lon: 116.3972, location_name: "中国 · 北京市 | Beijing, China", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-04", file_name: "Beijing_Hutong.MP4", media_type: "video", taken_at: Date.UTC(2024, 4, 4, 17, 10) / 1000, gps_lat: 39.9171, gps_lon: 116.3979, location_name: "中国 · 北京市 | Beijing, China", width: 3840, height: 2160, is_favorite: false },
  { id: "geo-05", file_name: "Shanghai_Return_May.JPG", media_type: "image", taken_at: Date.UTC(2024, 4, 18, 18, 40) / 1000, gps_lat: 31.2304, gps_lon: 121.4737, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-06", file_name: "Hangzhou_WestLake.JPG", media_type: "image", taken_at: Date.UTC(2024, 6, 8, 8, 50) / 1000, gps_lat: 30.2590, gps_lon: 120.1489, location_name: "中国 · 浙江省 · 杭州市 | Hangzhou, China", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-07", file_name: "Hangzhou_TeaHills.JPG", media_type: "image", taken_at: Date.UTC(2024, 6, 9, 15, 20) / 1000, gps_lat: 30.2595, gps_lon: 120.1494, location_name: "中国 · 浙江省 · 杭州市 | Hangzhou, China", width: 3000, height: 4000, is_favorite: false },
  { id: "geo-08", file_name: "Shanghai_SummerEvening.JPG", media_type: "image", taken_at: Date.UTC(2024, 6, 22, 19, 30) / 1000, gps_lat: 31.2312, gps_lon: 121.4745, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-09", file_name: "Beijing_AutumnGinkgo.JPG", media_type: "image", taken_at: Date.UTC(2024, 9, 26, 15, 10) / 1000, gps_lat: 39.9087, gps_lon: 116.3975, location_name: "中国 · 北京市 | Beijing, China", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-10", file_name: "Shanghai_WinterLights.JPG", media_type: "image", taken_at: Date.UTC(2024, 11, 21, 20, 15) / 1000, gps_lat: 31.2308, gps_lon: 121.4741, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-11", file_name: "Xiamen_Gulangyu.JPG", media_type: "image", taken_at: Date.UTC(2025, 0, 19, 16, 45) / 1000, gps_lat: 24.4468, gps_lon: 118.0672, location_name: "中国 · 福建省 · 厦门市 | Xiamen, China", width: 4800, height: 2700, is_favorite: true },
  { id: "geo-12", file_name: "Xiamen_Coastline.MP4", media_type: "video", taken_at: Date.UTC(2025, 0, 20, 17, 30) / 1000, gps_lat: 24.4472, gps_lon: 118.0678, location_name: "中国 · 福建省 · 厦门市 | Xiamen, China", width: 3840, height: 2160, is_favorite: false },
  { id: "geo-13", file_name: "Sanya_BlueBay.JPG", media_type: "image", taken_at: Date.UTC(2025, 1, 4, 11, 20) / 1000, gps_lat: 18.2528, gps_lon: 109.5119, location_name: "中国 · 海南省 · 三亚市 | Sanya, China", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-14", file_name: "Sanya_Sunset.JPG", media_type: "image", taken_at: Date.UTC(2025, 1, 5, 18, 10) / 1000, gps_lat: 18.2531, gps_lon: 109.5124, location_name: "中国 · 海南省 · 三亚市 | Sanya, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-15", file_name: "Chengdu_PandaValley.JPG", media_type: "image", taken_at: Date.UTC(2025, 3, 14, 10, 0) / 1000, gps_lat: 30.6586, gps_lon: 104.0647, location_name: "中国 · 四川省 · 成都市 | Chengdu, China", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-16", file_name: "Chengdu_Teahouse.JPG", media_type: "image", taken_at: Date.UTC(2025, 3, 15, 14, 45) / 1000, gps_lat: 30.6591, gps_lon: 104.0652, location_name: "中国 · 四川省 · 成都市 | Chengdu, China", width: 3000, height: 4000, is_favorite: false },
  { id: "geo-17", file_name: "Shanghai_SpringBack.JPG", media_type: "image", taken_at: Date.UTC(2025, 4, 2, 13, 30) / 1000, gps_lat: 31.2304, gps_lon: 121.4737, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-18", file_name: "Hangzhou_BambooMist.JPG", media_type: "image", taken_at: Date.UTC(2025, 5, 11, 7, 45) / 1000, gps_lat: 30.2610, gps_lon: 120.1510, location_name: "中国 · 浙江省 · 杭州市 | Hangzhou, China", width: 3000, height: 4000, is_favorite: true },
  { id: "geo-19", file_name: "Shanghai_Midsummer.JPG", media_type: "image", taken_at: Date.UTC(2025, 6, 28, 19, 10) / 1000, gps_lat: 31.2300, gps_lon: 121.4732, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-20", file_name: "Beijing_SummerPalace.JPG", media_type: "image", taken_at: Date.UTC(2025, 8, 9, 16, 20) / 1000, gps_lat: 39.9042, gps_lon: 116.4074, location_name: "中国 · 北京市 | Beijing, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-21", file_name: "Shanghai_October.JPG", media_type: "image", taken_at: Date.UTC(2025, 9, 20, 11, 5) / 1000, gps_lat: 31.2304, gps_lon: 121.4737, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-22", file_name: "Tokyo_ShibuyaNeon.JPG", media_type: "image", taken_at: Date.UTC(2025, 10, 16, 20, 40) / 1000, gps_lat: 35.6595, gps_lon: 139.7004, location_name: "日本 · 东京 | Tokyo, Japan", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-23", file_name: "Tokyo_NightWalk.MP4", media_type: "video", taken_at: Date.UTC(2025, 10, 17, 21, 15) / 1000, gps_lat: 35.6601, gps_lon: 139.7010, location_name: "日本 · 东京 | Tokyo, Japan", width: 3840, height: 2160, is_favorite: false },
  { id: "geo-24", file_name: "Kyoto_ToriiAutumn.JPG", media_type: "image", taken_at: Date.UTC(2025, 10, 22, 15, 30) / 1000, gps_lat: 35.0116, gps_lon: 135.7681, location_name: "日本 · 京都市 | Kyoto, Japan", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-25", file_name: "Kyoto_Arashiyama.JPG", media_type: "image", taken_at: Date.UTC(2025, 10, 23, 9, 45) / 1000, gps_lat: 35.0121, gps_lon: 135.7685, location_name: "日本 · 京都市 | Kyoto, Japan", width: 4000, height: 3000, is_favorite: false },
  { id: "geo-26", file_name: "Shanghai_NewYear2026.JPG", media_type: "image", taken_at: Date.UTC(2026, 0, 15, 18, 25) / 1000, gps_lat: 31.2304, gps_lon: 121.4737, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: true },
  { id: "geo-27", file_name: "Beijing_Spring2026.MP4", media_type: "video", taken_at: Date.UTC(2026, 2, 24, 14, 10) / 1000, gps_lat: 39.9042, gps_lon: 116.4074, location_name: "中国 · 北京市 | Beijing, China", width: 3840, height: 2160, is_favorite: false },
  { id: "geo-28", file_name: "Shanghai_CherryBlossom.JPG", media_type: "image", taken_at: Date.UTC(2026, 3, 18, 16, 0) / 1000, gps_lat: 31.2304, gps_lon: 121.4737, location_name: "中国 · 上海市 | Shanghai, China", width: 4000, height: 3000, is_favorite: true },
];

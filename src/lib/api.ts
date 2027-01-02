import type { Edit } from "./edit";
import type { Genre, Mood } from "./music";
import { isTauri, isWindows } from "./platform";

export type StorageKind = "local" | "nas";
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
  /** True when non-destructive parametric adjustments are active on this image. */
  has_edit?: boolean;
}

/** Column order of `list_media_compact` in crates/store/src/index.rs. */
type CompactRow = [
  string, string, 0 | 1 | 2, string, number, number, number | null, number, number, 0 | 1, 0 | 1, number | null, 0 | 1, string, number, number, number, (0 | 1)?,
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
  has_edit: r[17] === 1,
});

export interface PhotoInfo {
  version?: number;
  iso: number | null;
  f_number: number | null;
  max_aperture?: number | null;
  exposure_time: number | null;
  exposure_bias: number | null;
  focal_length: number | null;
  focal_length_35mm: number | null;
  light_value: number | null;
  brightness_value?: number | null;
  exposure_program: number | null;
  exposure_mode?: number | null;
  metering_mode: number | null;
  white_balance: number | null;
  light_source?: number | null;
  flash_fired: boolean | null;
  flash_code?: number | null;
  scene_capture_type?: number | null;
  custom_rendered?: number | null;
  digital_zoom_ratio?: number | null;
  subject_distance?: number | null;
  contrast?: number | null;
  saturation?: number | null;
  sharpness?: number | null;
  color_space: number | null;
  color_profile?: string | null;
  bits_per_sample?: number | null;
  orientation?: number | null;
  dpi?: number | null;
  camera_make?: string | null;
  camera_model?: string | null;
  body_serial?: string | null;
  lens_make?: string | null;
  lens_model?: string | null;
  lens_spec?: string | null;
  lens_serial?: string | null;
  software?: string | null;
  artist?: string | null;
  copyright?: string | null;
  description?: string | null;
  date_time_original?: string | null;
  subsec_time_original?: string | null;
  offset_time_original?: string | null;
  gps_lat?: number | null;
  gps_lon?: number | null;
  gps_altitude?: number | null;
  relative_altitude?: number | null;
  gps_direction?: number | null;
  gps_direction_ref?: string | null;
  gps_speed_kmh?: number | null;
  gps_h_error?: number | null;
  gps_dop?: number | null;
  gps_satellites?: string | null;
  gps_datum?: string | null;
  gps_timestamp?: string | null;
  temperature_c?: number | null;
  humidity_pct?: number | null;
  pressure_hpa?: number | null;
  water_depth_m?: number | null;
  elevation_angle_deg?: number | null;
  frame_rate?: number | null;
  pixel_format?: string | null;
  video_profile?: string | null;
  audio_sample_rate?: number | null;
  audio_channels?: number | null;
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
  person_ids?: string[] | null;
  person_match?: "any" | "all";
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
  has_gps?: boolean;
  edited_only?: boolean;
  large_aperture?: boolean;
  focal_band?: "wide" | "standard" | "tele";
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

export interface StatBucket {
  label: string;
  count: number;
}

export interface AltitudeRecord {
  media_id: string;
  file_name: string;
  altitude_m: number;
  location_name: string | null;
  taken_at: number;
}

export interface PhotographyStats {
  total_photos: number;
  geotagged_count: number;
  unique_places: number;
  edited_count: number;
  cameras: StatBucket[];
  lenses: StatBucket[];
  focal_buckets: StatBucket[];
  aperture_buckets: StatBucket[];
  iso_buckets: StatBucket[];
  years: StatBucket[];
  highest_altitude: AltitudeRecord | null;
}

export interface ToolStatus {
  ffmpeg_path: string | null;
  ffmpeg_version: string | null;
  ffprobe_path: string | null;
  magick_path: string | null;
  mozjpeg_builtin: boolean;
  oxipng_builtin: boolean;
  hw_h264_encoder?: string | null;
  hw_h265_encoder?: string | null;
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

export interface SpeechModel {
  id: string;
  name: string;
  kind: string;
  task: string;
  languages: string[];
  engine: number;
  recommended: string[];
  license: string;
  license_url: string;
  homepage: string;
  desc: Record<string, string>;
  size: number;
  installed: boolean;
  supported: boolean;
  retired: boolean;
  received: number | null;
}

export interface SpeechOverview {
  models: SpeechModel[];
  selected: string | null;
  dir: string;
}

export interface TranscriptCue {
  start: number;
  end: number;
  text: string;
}

export interface MediaTranscript {
  media_id: string;
  model: string;
  full_text: string;
  cues: TranscriptCue[];
  duration_secs?: number | null;
  updated_at?: number;
}

export interface TranscriptState extends MediaTranscript {
  state: "idle" | "loading" | "running" | "done" | "failed";
  progress: number;
  error: string | null;
}

export type WeatherProvider = "open_meteo" | "visual_crossing" | "custom";
export type CustomWeatherFormat = "auto" | "simple_json" | "open_meteo" | "visual_crossing";
export type WeatherUnit = "c" | "f";

export interface WeatherConfig {
  enabled: boolean;
  provider: WeatherProvider;
  api_key: string;
  custom_url: string;
  custom_format: CustomWeatherFormat;
  custom_header_name: string;
  custom_header_value: string;
  unit: WeatherUnit;
}

export interface PhotoWeather {
  provider: WeatherProvider | string;
  source_label: string;
  source_url: string | null;
  icon: string;
  wmo_code: number | null;
  condition: string | null;
  temp_c: number | null;
  feels_like_c: number | null;
  temp_min_c: number | null;
  temp_max_c: number | null;
  humidity_pct: number | null;
  precip_mm: number | null;
  wind_kmh: number | null;
  cloud_cover_pct: number | null;
  pressure_hpa: number | null;
  sunrise: string | null;
  sunset: string | null;
  date: string;
  hour: number;
  is_hourly: boolean;
  timezone: string | null;
  cached: boolean;
}

export interface WeatherTestResult {
  ok: boolean;
  weather: PhotoWeather | null;
  error: string | null;
  latency_ms: number;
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
  speech_ready?: boolean;
  speech_selected?: string | null;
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
  hardware_accel?: boolean;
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
  | { type: "thumb_warm_progress"; processed: number; total: number; done: boolean }
  | { type: "speech_model_progress"; id: string; received: number; total: number; state: "downloading" | "installed" | "failed"; error: string | null }
  | { type: "audio_transcript_update"; media_id: string; state: "loading" | "running" | "done" | "failed"; model: string; full_text: string; cues: TranscriptCue[]; progress: number; error: string | null }
  | { type: "audio_batch_progress"; processed: number; total: number; current_media_id: string | null; done: boolean; error: string | null };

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
      return "https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}";
    case "amap_sat":
      return "https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}";
    case "amap_label":
      return "https://webst0{s}.is.autonavi.com/appmaptile?style=8&x={x}&y={y}&z={z}";
    case "esri_sat":
      return "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}";
    default:
      return "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
  }
}

export function mediaUrl(mediaId: string, converted = false, attempt = 0, original = false): string {
  if (!isTauri) return `https://picsum.photos/seed/${encodeURIComponent(mediaId)}/1600/1080`;
  const params: string[] = [];
  if (converted) params.push("converted");
  if (original) params.push("original=1");
  if (!original && versions[mediaId]) params.push(`v=${versions[mediaId]}`);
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
  getPhotoEdit: (id: string) => rpc<{ edit: Partial<Edit> | null }>("media.get_edit", { id }),
  saveNonDestructiveEdit: (id: string, edit: Edit) =>
    rpc<{ id: string }>("media.save_non_destructive_edit", { id, edit }),
  revertPhotoEdits: (ids: string[]) => rpc<{ reverted: number }>("media.revert_edit", { ids }),
  batchApplyEdit: (ids: string[], edit: Edit) =>
    rpc<{ applied: number }>("media.batch_apply_edit", { ids, edit }),
  captureVideoFrame: (id: string, at_ms: number) =>
    rpc<{ id: string; file_name: string }>("video.capture_frame", { id, at_ms }),
  trimVideo: (id: string, start_ms: number, end_ms: number, replace: boolean) =>
    rpc<{ id: string }>("video.trim", { id, start_ms, end_ms, replace }),
  checkLive: (id: string) => rpc<{ live: boolean }>("media.live", { id }),
  photoInfo: (id: string) => rpc<PhotoInfo>("media.exif", { id }),
  photoWeather: (id: string, lang: string) => rpc<PhotoWeather | null>("media.weather", { id, lang }),
  getWeatherConfig: () => rpc<WeatherConfig>("weather.config_get"),
  setWeatherConfig: (config: WeatherConfig) =>
    rpc<WeatherConfig>("weather.config_set", config as unknown as Record<string, unknown>),
  testWeatherConfig: (config: WeatherConfig, lang: string) =>
    rpc<WeatherTestResult>("weather.test", { config, lang }),
  clearWeatherCache: () => rpc<{ freed_bytes: number }>("weather.clear_cache"),
  categoryCounts: (storage_id?: string | null) =>
    rpc<CategoryCounts>("media.category_counts", storage_id ? { storage_id } : undefined),
  reclassifyScreenshots: () => rpc<{ promoted: number }>("media.reclassify_screenshots"),
  getMediaDetail: (id: string) =>
    rpc<{ item: MediaItem; albums: Album[]; faces: FaceDetection[]; tags?: string[] }>("media.get", { id }),
  timelineBuckets: () => rpc<TimelineBucket[]>("media.timeline_buckets"),
  listGeoPoints: (storage_id?: string | null) =>
    rpc<GeoMediaPoint[]>("media.geo_points", storage_id ? { storage_id } : undefined),
  setMediaGps: (ids: string[], lat: number | null, lon: number | null, location_name?: string | null) =>
    rpc<{ changed: number; location_name?: string | null }>("media.set_gps", {
      ids,
      lat,
      lon,
      ...(location_name !== undefined ? { location_name } : {}),
    }),
  setMediaLocation: (ids: string[], location_name: string | null) =>
    rpc<{ changed: number }>("media.set_location", { ids, location_name }),
  adjustMediaTime: (input: {
    ids: string[];
    mode: "shift" | "set" | "filename";
    offset_secs?: number;
    base_ts?: number;
    step_secs?: number;
    update_mtime?: boolean;
    dry_run?: boolean;
  }) =>
    rpc<{
      updated: number;
      skipped: number;
      previews: { id: string; file_name: string; old_ts: number; new_ts: number }[];
    }>("media.adjust_time", input),
  matchGpx: (input: {
    gpx_xml?: string;
    gpx_path?: string;
    ids?: string[];
    max_gap_secs?: number;
    camera_offset_secs?: number;
    overwrite_existing?: boolean;
    dry_run?: boolean;
  }) =>
    rpc<{
      track_points: number;
      candidates: number;
      matched: number;
      updated: number;
    }>("media.match_gpx", input),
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
    rpc<{ succeeded: number; failed: string[]; system_bin: number; trashed_ids?: string[] }>(
      "media.batch_delete",
      { ids, mode },
    ),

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
  listAlbumPersons: (album_id: string) => rpc<Person[]>("albums.persons", { album_id }),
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
  photographyStats: () => rpc<PhotographyStats>("stats.photography"),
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

  speechOverview: () => rpc<SpeechOverview>("speech.overview"),
  speechDownload: (id: string) => rpc<{ started: boolean }>("speech.download", { id }),
  speechSelect: (id: string) => rpc<SpeechOverview>("speech.select", { id }),
  speechRemove: (id: string) => rpc<SpeechOverview>("speech.remove", { id }),
  speechImport: (id: string, path: string) => rpc<SpeechOverview>("speech.import", { id, path }),

  transcribeAudio: (id: string, force = false) => rpc<TranscriptState>("audio.transcribe", { id, force }),
  transcribeAudioBatch: (ids?: string[], force = false) =>
    rpc<{ started: boolean; total: number }>("audio.transcribe_batch", { ids, force }),
  stopTranscribeAudio: (id?: string) => rpc<{ ok: boolean }>("audio.stop_transcribe", id ? { id } : {}),
  getAudioTranscript: (id: string) => rpc<TranscriptState>("audio.transcript_get", { id }),
  listAudioTranscripts: (ids?: string[]) => rpc<MediaTranscript[]>("audio.transcripts_list", ids ? { ids } : {}),
  deleteAudioTranscript: (id: string) => rpc<{ deleted: boolean }>("audio.transcript_delete", { id }),
  audioWaveform: (id: string, buckets = 180) => rpc<number[]>("audio.waveform", { id, buckets }),
};

let mockFaceInstalled: Record<FaceModelPresetId, boolean> = {
  buffalo_s: true,
  buffalo_l: false,
  antelopev2: false,
};
let mockFaceActive: FaceModelPresetId = "buffalo_s";
let mockSemanticInstalled = false;
let mockWeatherConfig: WeatherConfig = {
  enabled: true,
  provider: "open_meteo",
  api_key: "",
  custom_url: "",
  custom_format: "auto",
  custom_header_name: "",
  custom_header_value: "",
  unit: "c",
};

function buildMockWeather(cfg: WeatherConfig, lang: string, mediaId?: string): PhotoWeather {
  const isZh = lang.startsWith("zh");
  const isVc = cfg.provider === "visual_crossing";
  const isCustom = cfg.provider === "custom";
  const presets: {
    icon: string;
    wmo: number;
    zh: string;
    en: string;
    temp: number;
    min: number;
    max: number;
    hum: number;
    precip: number;
    wind: number;
    clouds: number;
    hour: number;
  }[] = [
    { icon: "clear-day", wmo: 0, zh: "晴朗", en: "Clear sky", temp: 22.4, min: 15.8, max: 25.2, hum: 54, precip: 0, wind: 11.2, clouds: 8, hour: 16 },
    { icon: "rain", wmo: 63, zh: "中雨", en: "Moderate rain", temp: 18.6, min: 16.0, max: 20.1, hum: 91, precip: 4.8, wind: 22.4, clouds: 95, hour: 14 },
    { icon: "fog", wmo: 45, zh: "晨雾", en: "Morning fog", temp: 16.2, min: 13.5, max: 21.0, hum: 96, precip: 0, wind: 6.2, clouds: 80, hour: 7 },
    { icon: "snow", wmo: 73, zh: "中雪", en: "Moderate snow", temp: -1.4, min: -4.8, max: 0.6, hum: 84, precip: 2.6, wind: 16.8, clouds: 88, hour: 19 },
    { icon: "partly-cloudy-day", wmo: 2, zh: "部分多云", en: "Partially cloudy", temp: 21.6, min: 16.4, max: 25.8, hum: 64, precip: 0, wind: 12.6, clouds: 42, hour: 14 },
    { icon: "clear-night", wmo: 0, zh: "晴夜", en: "Clear night", temp: 13.8, min: 10.2, max: 19.5, hum: 68, precip: 0, wind: 8.4, clouds: 5, hour: 21 },
  ];
  const idx = mediaId
    ? Math.abs(Array.from(mediaId).reduce((a, ch) => a * 31 + ch.charCodeAt(0), 0)) % presets.length
    : 4;
  const p = presets[idx]!;
  return {
    provider: cfg.provider,
    source_label: isCustom ? "Custom API" : isVc ? "Visual Crossing Weather" : "Open-Meteo",
    source_url: isCustom
      ? null
      : isVc
        ? "https://www.visualcrossing.com/"
        : "https://open-meteo.com/",
    icon: p.icon,
    wmo_code: isVc ? null : p.wmo,
    condition: isVc || isCustom ? (isZh ? p.zh : p.en) : null,
    temp_c: p.temp,
    feels_like_c: +(p.temp - 0.4).toFixed(1),
    temp_min_c: p.min,
    temp_max_c: p.max,
    humidity_pct: p.hum,
    precip_mm: p.precip,
    wind_kmh: p.wind,
    cloud_cover_pct: p.clouds,
    pressure_hpa: 1014.2,
    sunrise: "05:32",
    sunset: "18:41",
    date: "2025-06-01",
    hour: p.hour,
    is_hourly: true,
    timezone: "Asia/Shanghai",
    cached: false,
  };
}

interface MockPerson {
  id: string;
  name: string;
  cover_face_id: string | null;
  is_hidden: boolean;
  group_id: string | null;
  media_ids: string[];
  created_at: number;
  updated_at: number;
}

const mockNow = Math.floor(Date.now() / 1000);
let mockPersons: MockPerson[] = [
  { id: "person-1", name: "林小柴", cover_face_id: "face-shiba-1", is_hidden: false, group_id: null, media_ids: ["geo-01", "geo-02", "geo-06", "geo-09", "geo-11", "geo-13", "geo-15", "geo-22", "geo-24", "geo-26", "geo-28"], created_at: mockNow - 9000, updated_at: mockNow - 100 },
  { id: "person-2", name: "苏念", cover_face_id: "face-sunian-2", is_hidden: false, group_id: null, media_ids: ["geo-01", "geo-03", "geo-06", "geo-11", "geo-15", "geo-18", "geo-22", "geo-24", "geo-28"], created_at: mockNow - 8000, updated_at: mockNow - 200 },
  { id: "person-3", name: "妈妈", cover_face_id: "face-mom-3", is_hidden: false, group_id: null, media_ids: ["geo-03", "geo-07", "geo-09", "geo-16", "geo-26"], created_at: mockNow - 7000, updated_at: mockNow - 300 },
  { id: "person-4", name: "Person 1", cover_face_id: "face-p1", is_hidden: false, group_id: null, media_ids: ["geo-02", "geo-05", "geo-10", "geo-17"], created_at: mockNow - 6000, updated_at: mockNow - 400 },
  { id: "person-5", name: "Person 2", cover_face_id: "face-p2", is_hidden: false, group_id: null, media_ids: ["geo-04", "geo-08", "geo-20"], created_at: mockNow - 5000, updated_at: mockNow - 500 },
  { id: "person-6", name: "Person 3", cover_face_id: "face-p3", is_hidden: false, group_id: null, media_ids: ["geo-12", "geo-14"], created_at: mockNow - 4000, updated_at: mockNow - 600 },
  { id: "person-7", name: "Person 4", cover_face_id: "face-p4", is_hidden: false, group_id: null, media_ids: ["geo-19"], created_at: mockNow - 3000, updated_at: mockNow - 700 },
  { id: "person-8", name: "Person 5", cover_face_id: "face-p5", is_hidden: false, group_id: null, media_ids: ["geo-21"], created_at: mockNow - 2000, updated_at: mockNow - 800 },
  { id: "person-9", name: "Person 6", cover_face_id: "face-p6", is_hidden: false, group_id: null, media_ids: ["geo-25"], created_at: mockNow - 1000, updated_at: mockNow - 900 },
];
let mockPersonGroups: PersonGroup[] = [];
let mockAlbums: (Album & { manual_ids: string[] })[] = [
  {
    id: "album-trip-2025",
    name: "2025 旅途精选",
    description: "东京、京都、三亚与成都",
    cover_media_id: "geo-24",
    item_count: 10,
    created_at: mockNow - 5000,
    updated_at: mockNow - 200,
    rules: null,
    manual_ids: ["geo-11", "geo-13", "geo-15", "geo-16", "geo-18", "geo-22", "geo-24", "geo-25", "geo-26", "geo-28"],
  },
];

const mockRatings = new Map<string, number>();
const mockTagsByMedia = new Map<string, string[]>();

function mockMatchFilter(filter?: Record<string, unknown> | MediaFilter | null): GeoMediaPoint[] {
  const f = (filter ?? {}) as MediaFilter;
  let list = [...BROWSER_MOCK_GEO];
  if (f.album_id) {
    const album = mockAlbums.find((a) => a.id === f.album_id);
    if (!album) return [];
    if (album.rules) {
      const ruleIds = new Set(mockMatchFilter(album.rules).map((m) => m.id));
      list = list.filter((m) => ruleIds.has(m.id));
    } else {
      const set = new Set(album.manual_ids);
      list = list.filter((m) => set.has(m.id));
    }
  }
  if (f.person_id) {
    const p = mockPersons.find((x) => x.id === f.person_id);
    const set = new Set(p?.media_ids ?? []);
    list = list.filter((m) => set.has(m.id));
  }
  if (f.person_ids && f.person_ids.length > 0) {
    const sets = f.person_ids.map((pid) => new Set(mockPersons.find((x) => x.id === pid)?.media_ids ?? []));
    if (f.person_match === "all") {
      list = list.filter((m) => sets.every((s) => s.has(m.id)));
    } else {
      list = list.filter((m) => sets.some((s) => s.has(m.id)));
    }
  }
  if (f.favorites_only) list = list.filter((m) => m.is_favorite);
  if (f.media_type === "image" || f.media_type === "video") list = list.filter((m) => m.media_type === f.media_type);
  if (f.query) {
    const q = f.query.toLowerCase();
    list = list.filter((m) => m.file_name.toLowerCase().includes(q) || (m.location_name ?? "").toLowerCase().includes(q));
  }
  return list;
}

function hydrateMockAlbum(a: Album & { manual_ids: string[] }): Album {
  if (a.rules) {
    const matched = mockMatchFilter(a.rules);
    return {
      id: a.id,
      name: a.name,
      description: a.description,
      cover_media_id: matched[matched.length - 1]?.id ?? null,
      item_count: matched.length,
      created_at: a.created_at,
      updated_at: a.updated_at,
      rules: a.rules,
    };
  }
  return {
    id: a.id,
    name: a.name,
    description: a.description,
    cover_media_id: a.cover_media_id ?? a.manual_ids[0] ?? null,
    item_count: a.manual_ids.length,
    created_at: a.created_at,
    updated_at: a.updated_at,
    rules: null,
  };
}

function toMockPersonDto(p: MockPerson, mediaIdsOverride?: Set<string>): Person {
  const count = mediaIdsOverride ? p.media_ids.filter((id) => mediaIdsOverride.has(id)).length : p.media_ids.length;
  return {
    id: p.id,
    name: p.name,
    cover_face_id: p.cover_face_id,
    face_count: count,
    media_count: count,
    is_hidden: p.is_hidden,
    group_id: p.group_id,
    created_at: p.created_at,
    updated_at: p.updated_at,
  };
}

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
      trash_count: 0,
      total_items: BROWSER_MOCK_GEO.length,
      image_count: BROWSER_MOCK_GEO.filter((m) => m.media_type === "image").length,
      video_count: BROWSER_MOCK_GEO.filter((m) => m.media_type === "video").length,
      audio_count: BROWSER_MOCK_AUDIO.length,
      favorite_count: BROWSER_MOCK_GEO.filter((m) => m.is_favorite).length,
      album_count: mockAlbums.length,
      person_count: mockPersons.filter((p) => !p.is_hidden).length,
      face_count: mockPersons.reduce((acc, p) => acc + p.media_ids.length, 0),
      total_bytes: 184_000_000,
      compressed_items: 2,
      saved_bytes: 46_000_000,
      cache_bytes: 12_400_000,
      by_format: [
        { format: "jpeg", media_type: "image", count: 14, bytes: 96_000_000 },
        { format: "mp4", media_type: "video", count: 2, bytes: 88_000_000 },
      ],
      storages: [],
    };
  }
  if (method === "stats.photography") {
    const lead = BROWSER_MOCK_GEO[0]!;
    return {
      total_photos: 1420,
      geotagged_count: 986,
      unique_places: 28,
      edited_count: 134,
      cameras: [
        { label: "FUJIFILM X-T5", count: 640 },
        { label: "Apple iPhone 16 Pro", count: 520 },
        { label: "Sony ILCE-7M4", count: 260 },
      ],
      lenses: [
        { label: "XF35mmF2 R WR", count: 380 },
        { label: "XF16-55mmF2.8 R LM WR", count: 260 },
        { label: "FE 24-70mm F2.8 GM II", count: 220 },
      ],
      focal_buckets: [
        { label: "<24mm", count: 195 },
        { label: "24-35mm", count: 480 },
        { label: "36-65mm", count: 410 },
        { label: "66-120mm", count: 215 },
        { label: ">120mm", count: 120 },
      ],
      aperture_buckets: [
        { label: "≤f/1.8", count: 340 },
        { label: "f/2-2.8", count: 520 },
        { label: "f/3.2-5.6", count: 360 },
        { label: "f/6.3-11", count: 170 },
        { label: "≥f/13", count: 30 },
      ],
      iso_buckets: [
        { label: "≤200", count: 690 },
        { label: "201-800", count: 430 },
        { label: "801-3200", count: 220 },
        { label: ">3200", count: 80 },
      ],
      years: [
        { label: "2022", count: 210 },
        { label: "2023", count: 340 },
        { label: "2024", count: 480 },
        { label: "2025", count: 390 },
      ],
      highest_altitude: {
        media_id: lead.id,
        file_name: lead.file_name,
        altitude_m: 4280.5,
        location_name: lead.location_name ?? "中国 · 四川省",
        taken_at: lead.taken_at,
      },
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
    if (_params?.media_type === "audio") {
      const q = String(_params?.query ?? "").trim().toLowerCase();
      const rows = BROWSER_MOCK_AUDIO
        .filter((a) => !q || a.file_name.toLowerCase().includes(q))
        .map((a) => [
          a.id,
          a.file_name,
          2,
          a.format,
          0,
          0,
          a.duration_ms,
          a.taken_at,
          a.size_bytes,
          a.is_favorite ? 1 : 0,
          0,
          null,
          0,
          "",
          a.rating,
          0,
          -1,
        ]);
      return JSON.stringify(rows);
    }
    const rows = mockMatchFilter(_params).map((m) => [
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
      mockRatings.get(m.id) ?? (m.is_favorite ? 5 : 4),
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
        rating: mockRatings.get(m.id) ?? (m.is_favorite ? 5 : 4),
        thumb_ready: true,
        faces_scanned: true,
        compressed_path: null,
        compressed_size: null,
        original_cleaned: false,
        color_palette: "#c63928,#e67e22,#2d4a31,#eab974,#1c1f22",
        color_buckets: (1 << 0) | (1 << 1) | (1 << 3),
      },
      albums: mockAlbums
        .filter((a) => (a.rules ? mockMatchFilter(a.rules).some((x) => x.id === m.id) : a.manual_ids.includes(m.id)))
        .map(hydrateMockAlbum),
      faces: [],
      tags: mockTagsByMedia.get(m.id) ?? [],
    };
  }
  if (method === "media.set_favorite") {
    const ids = new Set(Array.isArray(_params?.ids) ? (_params.ids as string[]) : []);
    const fav = Boolean(_params?.favorite);
    for (const m of BROWSER_MOCK_GEO) if (ids.has(m.id)) m.is_favorite = fav;
    return { changed: ids.size };
  }
  if (method === "media.set_rating") {
    const ids = Array.isArray(_params?.ids) ? (_params.ids as string[]) : [];
    const r = Number(_params?.rating ?? 0);
    for (const id of ids) mockRatings.set(id, r);
    return { changed: ids.length };
  }
  if (method === "media.batch_rename") {
    const ids = Array.isArray(_params?.ids) ? (_params.ids as string[]) : [];
    const pattern = String(_params?.pattern ?? "").trim();
    for (const id of ids) {
      const m = BROWSER_MOCK_GEO.find((x) => x.id === id);
      if (m && pattern) {
        const dot = m.file_name.lastIndexOf(".");
        const ext = dot > 0 ? m.file_name.slice(dot) : "";
        m.file_name = `${pattern}${ext}`;
      }
    }
    return { succeeded: ids.length, failed: [] };
  }
  if (method === "media.adjust_time") {
    const ids = Array.isArray(_params?.ids) ? (_params.ids as string[]) : [];
    const baseTs = Number(_params?.base_ts ?? 0);
    for (const id of ids) {
      const m = BROWSER_MOCK_GEO.find((x) => x.id === id);
      if (m && baseTs > 0) m.taken_at = baseTs;
    }
    return { updated: ids.length, skipped: 0, previews: [] };
  }
  if (method === "media.set_location") {
    const ids = Array.isArray(_params?.ids) ? (_params.ids as string[]) : [];
    const loc = (_params?.location_name as string | null | undefined) ?? null;
    for (const id of ids) {
      const m = BROWSER_MOCK_GEO.find((x) => x.id === id);
      if (m) m.location_name = loc;
    }
    return { changed: ids.length };
  }
  if (method === "media.set_gps") {
    const ids = Array.isArray(_params?.ids) ? (_params.ids as string[]) : [];
    const lat = typeof _params?.lat === "number" ? _params.lat : null;
    const lon = typeof _params?.lon === "number" ? _params.lon : null;
    const loc = typeof _params?.location_name === "string" ? _params.location_name : null;
    for (const id of ids) {
      const m = BROWSER_MOCK_GEO.find((x) => x.id === id);
      if (m) {
        if (lat !== null && lon !== null) {
          m.gps_lat = lat;
          m.gps_lon = lon;
        }
        if (loc !== null) m.location_name = loc;
      }
    }
    return { changed: ids.length, location_name: loc };
  }
  if (method === "tags.update") {
    const ids = Array.isArray(_params?.ids) ? (_params.ids as string[]) : [];
    const add = Array.isArray(_params?.add) ? (_params.add as string[]) : [];
    const remove = new Set(Array.isArray(_params?.remove) ? (_params.remove as string[]) : []);
    for (const id of ids) {
      const cur = (mockTagsByMedia.get(id) ?? []).filter((t) => !remove.has(t));
      mockTagsByMedia.set(id, Array.from(new Set([...cur, ...add])));
    }
    return { ok: true };
  }
  if (method === "media.geo_points") {
    return BROWSER_MOCK_GEO;
  }
  if (method === "media.exif") {
    const id = String(_params?.id ?? BROWSER_MOCK_GEO[0]!.id);
    const m = BROWSER_MOCK_GEO.find((x) => x.id === id) ?? BROWSER_MOCK_GEO[0]!;
    return {
      version: 2,
      iso: 200,
      f_number: 2.0,
      max_aperture: 2.0,
      exposure_time: 1 / 500,
      exposure_bias: -0.3,
      focal_length: 35,
      focal_length_35mm: 53,
      light_value: 11.9,
      brightness_value: 9.2,
      exposure_program: 3,
      exposure_mode: 0,
      metering_mode: 5,
      white_balance: 0,
      light_source: 1,
      flash_fired: false,
      scene_capture_type: 1,
      color_space: 65535,
      color_profile: "Display P3",
      bits_per_sample: 14,
      orientation: 1,
      dpi: 300,
      camera_make: "FUJIFILM",
      camera_model: "X-T5",
      body_serial: "3A004821",
      lens_make: "FUJIFILM",
      lens_model: "XF35mmF2 R WR",
      lens_spec: "35mm f/2",
      software: "Digital Camera X-T5 Ver4.00",
      offset_time_original: "+08:00",
      subsec_time_original: "420",
      gps_lat: m.gps_lat,
      gps_lon: m.gps_lon,
      gps_altitude: 1482.6,
      relative_altitude: 86.4,
      gps_direction: 142.5,
      gps_direction_ref: "T",
      gps_speed_kmh: 4.2,
      gps_h_error: 3.8,
      gps_satellites: "14",
      gps_datum: "WGS-84",
      tags: [
        { group: "image", name: "Make", value: "FUJIFILM" },
        { group: "image", name: "Model", value: "X-T5" },
        { group: "image", name: "Software", value: "Digital Camera X-T5 Ver4.00" },
        { group: "exif", name: "ExposureTime", value: "1/500 s" },
        { group: "exif", name: "FNumber", value: "f/2.0" },
        { group: "exif", name: "PhotographicSensitivity", value: "200" },
        { group: "exif", name: "FocalLength", value: "35 mm" },
        { group: "exif", name: "FocalLengthIn35mmFilm", value: "53 mm" },
        { group: "exif", name: "LensModel", value: "XF35mmF2 R WR" },
        { group: "gps", name: "GPSAltitude", value: "1482.6 meters above sea level" },
        { group: "gps", name: "RelativeAltitude", value: "+86.4 m" },
        { group: "gps", name: "GPSImgDirection", value: "142.5 degrees in true direction" },
      ],
    };
  }
  if (method === "media.facets") return { tags: [], cameras: [], lenses: [] };
  if (method === "tags.of") return [];
  if (method === "media.live") return { live: false };
  if (method === "weather.config_get") {
    return mockWeatherConfig;
  }
  if (method === "weather.config_set") {
    mockWeatherConfig = { ...mockWeatherConfig, ...(_params as Partial<WeatherConfig>) };
    return mockWeatherConfig;
  }
  if (method === "weather.clear_cache") return { freed_bytes: 0 };
  if (method === "weather.test") {
    const cfg = (_params?.config as WeatherConfig | undefined) ?? mockWeatherConfig;
    const lang = String(_params?.lang ?? "zh");
    return {
      ok: true,
      latency_ms: 142,
      error: null,
      weather: buildMockWeather(cfg, lang),
    };
  }
  if (method === "media.weather") {
    if (!mockWeatherConfig.enabled || (typeof navigator !== "undefined" && navigator.onLine === false)) {
      return null;
    }
    const lang = String(_params?.lang ?? "zh");
    const mediaId = typeof _params?.id === "string" ? _params.id : undefined;
    return buildMockWeather(mockWeatherConfig, lang, mediaId);
  }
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
  if (method === "speech.overview") {
    return {
      selected: null,
      dir: "speech/models",
      models: [
        {
          id: "sense-voice-small",
          name: "SenseVoice Small",
          kind: "sense_voice",
          task: "asr",
          languages: ["zh", "yue", "en", "ja", "ko"],
          engine: 1,
          recommended: ["zh"],
          license: "FunASR Model License 1.1",
          license_url: "https://github.com/modelscope/FunASR/blob/main/MODEL_LICENSE",
          homepage: "https://github.com/FunAudioLLM/SenseVoice",
          desc: {
            zh: "阿里 FunAudioLLM 的模型。中文和粤语最准，带标点，速度很快。",
            en: "From Alibaba's FunAudioLLM. Best for Mandarin and Cantonese, adds punctuation, very fast.",
          },
          size: 239549735,
          installed: false,
          supported: true,
          retired: false,
          received: null,
        },
      ],
    };
  }
  if (method === "audio.transcripts_list") return [];
  if (method === "audio.transcript_get") {
    return { media_id: String(_params?.id ?? ""), state: "idle", model: "", full_text: "", cues: [], progress: 0, error: null };
  }
  if (method === "audio.waveform") {
    const id = String(_params?.id ?? "audio");
    const n = Number(_params?.buckets ?? 180);
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) {
      h ^= id.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const out: number[] = [];
    let phrase = 0.4;
    for (let i = 0; i < n; i++) {
      h ^= h << 13;
      h ^= h >>> 17;
      h ^= h << 5;
      const r = ((h >>> 0) % 1000) / 1000;
      if (i % 14 === 0) phrase = r < 0.22 ? 0.05 : 0.25 + r * 0.72;
      const v = phrase < 0.08 ? 0.03 + r * 0.04 : Math.max(0.05, Math.min(1, phrase * (0.45 + r * 0.75)));
      out.push(v);
    }
    return out;
  }
  if (method === "semantic.status") {
    return buildMockSemanticStatus();
  }
  if (method === "semantic.search" || method === "semantic.similar") return [];
  if (["pets.unnamed", "pets.sightings", "pets.suggestions", "pets.in_photo"].includes(method)) return [];
  if (method === "media.reclassify_screenshots") return { promoted: 0 };
  if (method === "settings.get" || method === "media.category_counts") return {};
  if (method === "albums.list") {
    return mockAlbums.map(hydrateMockAlbum);
  }
  if (method === "albums.create") {
    const name = String(_params?.name ?? "").trim();
    const description = String(_params?.description ?? "");
    const rules = (_params?.rules as MediaFilter | undefined) ?? null;
    if (mockAlbums.some((a) => a.name.toLowerCase() === name.toLowerCase())) {
      throw new Error(`album already exists: ${name}`);
    }
    const now = Math.floor(Date.now() / 1000);
    const created: Album & { manual_ids: string[] } = {
      id: `album-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      name,
      description,
      cover_media_id: null,
      item_count: 0,
      created_at: now,
      updated_at: now,
      rules,
      manual_ids: [],
    };
    mockAlbums = [created, ...mockAlbums];
    return hydrateMockAlbum(created);
  }
  if (method === "albums.rename") {
    const id = String(_params?.id ?? "");
    const name = String(_params?.name ?? "").trim();
    const description = typeof _params?.description === "string" ? _params.description : undefined;
    mockAlbums = mockAlbums.map((a) =>
      a.id === id ? { ...a, name, description: description ?? a.description, updated_at: Math.floor(Date.now() / 1000) } : a,
    );
    const found = mockAlbums.find((a) => a.id === id);
    return found ? hydrateMockAlbum(found) : { ok: true };
  }
  if (method === "albums.delete") {
    const id = String(_params?.id ?? "");
    mockAlbums = mockAlbums.filter((a) => a.id !== id);
    return { ok: true };
  }
  if (method === "albums.add_media") {
    const albumId = String(_params?.album_id ?? "");
    const mediaIds = Array.isArray(_params?.media_ids) ? (_params.media_ids as string[]) : [];
    let added = 0;
    mockAlbums = mockAlbums.map((a) => {
      if (a.id !== albumId) return a;
      const before = a.manual_ids.length;
      const next = Array.from(new Set([...a.manual_ids, ...mediaIds]));
      added = next.length - before;
      return { ...a, manual_ids: next, updated_at: Math.floor(Date.now() / 1000) };
    });
    return { added };
  }
  if (method === "albums.persons") {
    const albumId = String(_params?.album_id ?? "");
    const albumMedia = new Set(mockMatchFilter({ album_id: albumId }).map((m) => m.id));
    return mockPersons
      .filter((p) => !p.is_hidden)
      .map((p) => toMockPersonDto(p, albumMedia))
      .filter((p) => p.media_count > 0)
      .sort((a, b) => b.media_count - a.media_count);
  }
  if (method === "faces.persons") {
    const includeHidden = Boolean(_params?.include_hidden);
    return mockPersons
      .filter((p) => includeHidden || !p.is_hidden)
      .map((p) => toMockPersonDto(p))
      .sort((a, b) => b.media_count - a.media_count);
  }
  if (method === "faces.rename_person") {
    const id = String(_params?.id ?? "");
    const name = String(_params?.name ?? "").trim();
    mockPersons = mockPersons.map((p) => (p.id === id ? { ...p, name, updated_at: Math.floor(Date.now() / 1000) } : p));
    const found = mockPersons.find((p) => p.id === id);
    return found ? toMockPersonDto(found) : { ok: true };
  }
  if (method === "faces.set_hidden") {
    const ids = new Set(Array.isArray(_params?.ids) ? (_params.ids as string[]) : []);
    const hidden = Boolean(_params?.hidden);
    mockPersons = mockPersons.map((p) => (ids.has(p.id) ? { ...p, is_hidden: hidden } : p));
    return { changed: ids.size };
  }
  if (method === "faces.merge_persons") {
    const targetId = String(_params?.target_id ?? "");
    const srcIds = new Set(Array.isArray(_params?.source_ids) ? (_params.source_ids as string[]) : []);
    const extraMedia = mockPersons.filter((p) => srcIds.has(p.id)).flatMap((p) => p.media_ids);
    mockPersons = mockPersons
      .filter((p) => !srcIds.has(p.id) || p.id === targetId)
      .map((p) => (p.id === targetId ? { ...p, media_ids: Array.from(new Set([...p.media_ids, ...extraMedia])) } : p));
    const found = mockPersons.find((p) => p.id === targetId);
    return found ? toMockPersonDto(found) : { ok: true };
  }
  if (method === "faces.groups") return mockPersonGroups;
  if (method === "faces.create_group") {
    const name = String(_params?.name ?? "").trim();
    const now = Math.floor(Date.now() / 1000);
    const g: PersonGroup = { id: `pg-${Date.now()}`, name, sort_order: mockPersonGroups.length, collapsed: false, created_at: now, updated_at: now };
    mockPersonGroups = [...mockPersonGroups, g];
    return g;
  }
  if (method === "faces.rename_group") {
    const id = String(_params?.id ?? "");
    const name = String(_params?.name ?? "").trim();
    mockPersonGroups = mockPersonGroups.map((g) => (g.id === id ? { ...g, name } : g));
    return mockPersonGroups.find((g) => g.id === id) ?? { ok: true };
  }
  if (method === "faces.set_group_collapsed") {
    const id = String(_params?.id ?? "");
    const collapsed = Boolean(_params?.collapsed);
    mockPersonGroups = mockPersonGroups.map((g) => (g.id === id ? { ...g, collapsed } : g));
    return { ok: true };
  }
  if (method === "faces.delete_group") {
    const id = String(_params?.id ?? "");
    mockPersonGroups = mockPersonGroups.filter((g) => g.id !== id);
    mockPersons = mockPersons.map((p) => (p.group_id === id ? { ...p, group_id: null } : p));
    return { ok: true };
  }
  if (method === "faces.set_persons_group") {
    const ids = new Set(Array.isArray(_params?.ids) ? (_params.ids as string[]) : []);
    const gid = (_params?.group_id as string | null | undefined) ?? null;
    mockPersons = mockPersons.map((p) => (ids.has(p.id) ? { ...p, group_id: gid } : p));
    return { changed: ids.size };
  }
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

const BROWSER_MOCK_AUDIO = [
  { id: "aud-01", file_name: "产品周会讨论纪要_20260418.m4a", format: "m4a", duration_ms: 184_000, size_bytes: 3_420_000, taken_at: Date.UTC(2026, 3, 18, 10, 30) / 1000, is_favorite: true, rating: 5 },
  { id: "aud-02", file_name: "京都岚山清晨环境录音.wav", format: "wav", duration_ms: 76_000, size_bytes: 13_450_000, taken_at: Date.UTC(2026, 3, 18, 8, 15) / 1000, is_favorite: false, rating: 4 },
  { id: "aud-03", file_name: "旅行灵感语音备忘.mp3", format: "mp3", duration_ms: 48_000, size_bytes: 980_000, taken_at: Date.UTC(2026, 2, 24, 19, 40) / 1000, is_favorite: true, rating: 0 },
  { id: "aud-04", file_name: "吉他指弹练习_草稿.flac", format: "flac", duration_ms: 215_000, size_bytes: 21_600_000, taken_at: Date.UTC(2026, 2, 24, 16, 10) / 1000, is_favorite: false, rating: 5 },
];

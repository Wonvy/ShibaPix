use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum StorageKind {
    Local,
    Nas,
}

impl StorageKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Local => "local",
            Self::Nas => "nas",
        }
    }

    pub fn from_str(s: &str) -> Self {
        match s {
            "nas" => Self::Nas,
            _ => Self::Local,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StorageLocation {
    pub id: String,
    pub name: String,
    pub kind: StorageKind,
    /// "reference" (in-place indexing without copying/modifying originals)
    pub mode: String,
    pub root_path: String,
    pub config: serde_json::Value,
    pub enabled: bool,
    pub last_scanned_at: Option<i64>,
    pub created_at: i64,
    #[serde(default)]
    pub item_count: i64,
    #[serde(default)]
    pub total_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NewStorage {
    pub name: String,
    pub kind: StorageKind,
    pub root_path: String,
    #[serde(default)]
    pub config: serde_json::Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MediaItem {
    pub id: String,
    pub storage_id: String,
    pub rel_path: String,
    pub abs_path: String,
    pub file_name: String,
    /// "image", "video", or "audio"
    pub media_type: String,
    pub format: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub width: i32,
    pub height: i32,
    pub duration_ms: Option<i64>,
    pub taken_at: i64,
    pub modified_at: i64,
    pub created_at: i64,
    pub camera_make: Option<String>,
    pub camera_model: Option<String>,
    pub lens_model: Option<String>,
    pub iso: Option<i32>,
    pub aperture: Option<String>,
    pub shutter_speed: Option<String>,
    pub focal_length: Option<String>,
    pub gps_lat: Option<f64>,
    pub gps_lon: Option<f64>,
    #[serde(default)]
    pub location_name: Option<String>,
    pub video_codec: Option<String>,
    pub audio_codec: Option<String>,
    pub bitrate: Option<i64>,
    pub sha256: Option<String>,
    pub dhash: Option<String>,
    pub is_favorite: bool,
    pub rating: i32,
    pub thumb_ready: bool,
    pub faces_scanned: bool,
    pub compressed_path: Option<String>,
    pub compressed_size: Option<i64>,
    pub original_cleaned: bool,
    /// Comma-separated top dominant hex swatches (up to 5, e.g. `"#2e7d32,#ededed"`).
    #[serde(default)]
    pub color_palette: Option<String>,
    /// Bitmask of prominent perceptual color buckets (`1 << bucket`).
    #[serde(default)]
    pub color_buckets: Option<i32>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MediaFilter {
    pub storage_id: Option<String>,
    pub album_id: Option<String>,
    pub person_id: Option<String>,
    /// Multiple people filter for co-occurrence ("all") or union ("any") smart albums.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person_ids: Option<Vec<String>>,
    /// `"all"` (every person in `person_ids` appears in the photo) or `"any"` (default).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub person_match: Option<String>,
    pub pet_id: Option<String>,
    /// "cat" | "dog"
    pub species: Option<String>,
    pub media_type: Option<String>,
    pub format: Option<String>,
    pub favorites_only: Option<bool>,
    /// 1-5: only items with at least this many stars.
    pub min_rating: Option<i64>,
    /// "screenshot" (includes chat screenshots) | "chat_screenshot" | "chat_media"
    pub category: Option<String>,
    pub min_size: Option<i64>,
    pub query: Option<String>,
    pub year: Option<i32>,
    pub month: Option<i32>,
    pub tag: Option<String>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    /// Unix seconds, from inclusive to exclusive.
    pub taken_from: Option<i64>,
    pub taken_to: Option<i64>,
    /// "MM-DD" of any year.
    pub on_day: Option<String>,
    /// Only these.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ids: Option<Vec<String>>,
    /// Part of the path inside the storage.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub no_screenshots: Option<bool>,
    /// Text-density range (`0..=100`) estimated offline from image pixels.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_text_score: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_text_score: Option<i32>,
    /// Perceptual color filter (`red`, `orange`, `yellow`, `green`, `cyan`, `blue`, `purple`,
    /// `pink`, `brown`, `white`, `gray`, `black`, or comma-separated list).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Only items carrying valid GPS coordinates.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub has_gps: Option<bool>,
    /// Only photos with active non-destructive parametric edits.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edited_only: Option<bool>,
    /// Only wide-aperture shots (`<= f/2.8`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub large_aperture: Option<bool>,
    /// 35mm-equivalent focal length band: `"wide"` (`<35mm`), `"standard"` (`35-70mm`), `"tele"` (`>70mm`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub focal_band: Option<String>,
    /// "taken_desc" | "taken_asc" | "size_desc" | "name_asc" | "text_desc"
    pub sort: Option<String>,
    pub limit: Option<i64>,
    pub offset: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TimelineBucket {
    pub year: i32,
    pub month: i32,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GeoMediaPoint {
    pub id: String,
    pub file_name: String,
    pub media_type: String,
    pub taken_at: i64,
    pub gps_lat: f64,
    pub gps_lon: f64,
    #[serde(default)]
    pub location_name: Option<String>,
    pub width: i32,
    pub height: i32,
    pub is_favorite: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Album {
    pub id: String,
    pub name: String,
    pub description: String,
    pub cover_media_id: Option<String>,
    pub item_count: i64,
    pub created_at: i64,
    pub updated_at: i64,
    /// Set for albums that fill themselves with what matches.
    pub rules: Option<MediaFilter>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PersonGroup {
    pub id: String,
    pub name: String,
    pub sort_order: i64,
    pub collapsed: bool,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Person {
    pub id: String,
    pub name: String,
    pub cover_face_id: Option<String>,
    pub face_count: i64,
    pub media_count: i64,
    pub is_hidden: bool,
    #[serde(default)]
    pub group_id: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FaceDetection {
    pub id: String,
    pub media_id: String,
    pub person_id: Option<String>,
    pub person_name: Option<String>,
    /// Normalized [0..1] bounding box coordinates
    pub bbox_x: f32,
    pub bbox_y: f32,
    pub bbox_w: f32,
    pub bbox_h: f32,
    pub confidence: f32,
    pub crop_path: Option<String>,
    pub created_at: i64,
}

/// A face just found, before anybody knows whose it is.
#[derive(Debug, Clone)]
pub struct NewFace {
    pub id: String,
    pub bbox: [f32; 4],
    pub confidence: f32,
    pub embedding: Vec<f32>,
    pub crop_path: Option<String>,
    /// Where in a video, in milliseconds.
    pub at_ms: Option<i64>,
}

#[derive(Debug, Clone)]
pub struct FaceEmbeddingRow {
    pub face_id: String,
    pub media_id: String,
    pub person_id: Option<String>,
    pub embedding: Vec<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Job {
    pub id: String,
    pub kind: String,
    pub status: String,
    pub media_id: Option<String>,
    pub file_name: Option<String>,
    pub storage_id: Option<String>,
    pub target_storage_id: Option<String>,
    pub params: serde_json::Value,
    pub progress: f32,
    pub input_bytes: i64,
    pub output_bytes: i64,
    pub output_path: Option<String>,
    pub original_retained: bool,
    pub retries: i32,
    pub error: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateGroup {
    pub group_key: String,
    /// "exact" or "similar"
    pub match_type: String,
    pub similarity: f32,
    pub items: Vec<MediaItem>,
    pub reclaimable_bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormatBreakdown {
    pub format: String,
    pub media_type: String,
    pub count: i64,
    pub bytes: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpaceStats {
    /// Photos in the recycle bin.
    pub trash_count: i64,
    pub total_items: i64,
    pub image_count: i64,
    pub video_count: i64,
    #[serde(default)]
    pub audio_count: i64,
    pub favorite_count: i64,
    pub album_count: i64,
    pub person_count: i64,
    pub face_count: i64,
    pub total_bytes: i64,
    pub compressed_items: i64,
    pub saved_bytes: i64,
    pub cache_bytes: i64,
    pub by_format: Vec<FormatBreakdown>,
    pub storages: Vec<StorageLocation>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatBucket {
    pub label: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AltitudeRecord {
    pub media_id: String,
    pub file_name: String,
    pub altitude_m: f64,
    pub location_name: Option<String>,
    pub taken_at: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PhotographyStats {
    pub total_photos: i64,
    pub geotagged_count: i64,
    pub unique_places: i64,
    pub edited_count: i64,
    pub cameras: Vec<StatBucket>,
    pub lenses: Vec<StatBucket>,
    pub focal_buckets: Vec<StatBucket>,
    pub aperture_buckets: Vec<StatBucket>,
    pub iso_buckets: Vec<StatBucket>,
    pub years: Vec<StatBucket>,
    pub highest_altitude: Option<AltitudeRecord>,
}

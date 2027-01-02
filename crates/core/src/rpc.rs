use std::sync::Arc;
use std::sync::atomic::Ordering;

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use serde_json::{Value, json};
use shibapix_media::compress::{ImageCompressOptions, VideoTranscodeOptions};
use shibapix_store::{MediaFilter, NewStorage};

use crate::{Core, CoreError, Event, Result, file_ops};

impl Core {
    pub async fn rpc(self: &Arc<Self>, method: &str, params: Value) -> Result<Value> {
        if !matches!(method, "logs.write" | "logs.read" | "media.weather") {
            self.thumb_cache.note_ui_activity(220);
        }
        match method {
            // ---------------------------------------------------------------
            // System & Status
            // ---------------------------------------------------------------
            "status" => {
                let ffmpeg_custom = self.custom_ffmpeg_locked(&self.reader.lock().unwrap());
                let cache_bytes = self.cache_bytes(false);
                let tools = tokio::task::spawn_blocking(move || shibapix_media::probe_tools(ffmpeg_custom.as_deref()))
                    .await
                    .map_err(|e| CoreError::Internal(e.to_string()))?;
                let face_models = shibapix_faces::model_status(&self.data_dir);
                let semantic_models = shibapix_faces::semantic::model_status(&self.data_dir);
                let speech_selected = self.speech.selected();
                Ok(json!({
                    "version": env!("CARGO_PKG_VERSION"),
                    "data_dir": self.data_dir.to_string_lossy(),
                    "cache_dir": self.cache_dir().to_string_lossy(),
                    "cache_bytes": cache_bytes,
                    "queue_paused": self.paused.load(Ordering::Relaxed),
                    "tools": tools,
                    "face_models": face_models,
                    "semantic_models": semantic_models,
                    "speech_ready": speech_selected.is_some(),
                    "speech_selected": speech_selected,
                }))
            }
            "tools.download_ffmpeg" => {
                let tools = self.download_ffmpeg().await?;
                let _ = self.store.lock().unwrap().reset_failed_thumbs();
                self.unplayable.lock().unwrap().clear();
                self.start_thumbnail_warmup();
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(tools)?)
            }

            // ---------------------------------------------------------------
            // Storages (Local Reference & NAS SMB)
            // ---------------------------------------------------------------
            "storages.list" => {
                let list = self.in_background(|core| Ok(core.reader.lock().unwrap().list_storages()?)).await?;
                Ok(serde_json::to_value(list)?)
            }
            "storages.add" => {
                let input: NewStorage = serde_json::from_value(params)?;
                let storage = {
                    let store = self.store.lock().unwrap();
                    store.add_storage(input)?
                };
                self.refresh_watchers();
                self.emit(Event::LibraryChanged);
                // Kick off immediate background scan in reference mode
                let core = Arc::clone(self);
                let sid = storage.id.clone();
                tokio::spawn(async move {
                    if let Err(e) = core.scan_storage(&sid).await {
                        tracing::warn!(storage_id = %sid, "Initial scan failed: {e}");
                    }
                });
                Ok(serde_json::to_value(storage)?)
            }
            "storages.rename" => {
                let id = req_str(&params, "id")?;
                let name = req_str(&params, "name")?.trim().to_string();
                if name.is_empty() {
                    return Err(CoreError::BadRequest("Storage name cannot be empty".into()));
                }
                let storage = {
                    let store = self.store.lock().unwrap();
                    store.rename_storage(&id, &name)?
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(storage)?)
            }
            "storages.remove" => {
                let id = req_str(&params, "id")?;
                {
                    let store = self.store.lock().unwrap();
                    store.remove_storage(&id)?;
                }
                self.refresh_watchers();
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "storages.relocate" => {
                let (id, path) = (req_str(&params, "id")?, req_str(&params, "path")?);
                let force = params.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
                let scan_id = id.clone();
                let outcome = self.in_background(move |core| core.relocate_storage(&id, &path, force)).await?;
                if outcome.ok {
                    self.refresh_watchers();
                    self.emit(Event::LibraryChanged);
                    let core = Arc::clone(self);
                    tokio::spawn(async move {
                        if let Err(e) = core.scan_storage(&scan_id).await {
                            tracing::warn!("scan after moving a storage failed: {e}");
                        }
                    });
                }
                Ok(json!({ "ok": outcome.ok, "reason": outcome.reason }))
            }
            "storages.test" => {
                let storage = if let Some(id) = params.get("id").and_then(|v| v.as_str()) {
                    let store = self.store.lock().unwrap();
                    store.get_storage(id)?
                } else {
                    let input: NewStorage = serde_json::from_value(params)?;
                    shibapix_store::StorageLocation {
                        id: "preview".into(),
                        name: input.name,
                        kind: input.kind,
                        mode: "reference".into(),
                        root_path: input.root_path,
                        config: input.config,
                        enabled: true,
                        last_scanned_at: None,
                        created_at: 0,
                        item_count: 0,
                        total_bytes: 0,
                    }
                };
                let res = shibapix_storage::test_storage(&storage).await;
                Ok(serde_json::to_value(res)?)
            }
            "storages.scan" => {
                let id = req_str(&params, "id")?;
                let core = Arc::clone(self);
                tokio::spawn(async move {
                    if let Err(e) = core.scan_storage(&id).await {
                        tracing::warn!(storage_id = %id, "Rescan failed: {e}");
                    }
                });
                Ok(json!({ "started": true }))
            }
            "storages.scan_all" => {
                let ids: Vec<String> = {
                    let store = self.store.lock().unwrap();
                    store
                        .list_storages()?
                        .into_iter()
                        .filter(|s| s.enabled)
                        .map(|s| s.id)
                        .collect()
                };
                let core = Arc::clone(self);
                tokio::spawn(async move {
                    for id in ids {
                        let _ = core.scan_storage(&id).await;
                    }
                });
                Ok(json!({ "started": true }))
            }

            // ---------------------------------------------------------------
            // Media Library & Timeline
            // ---------------------------------------------------------------
            "media.list" => {
                let filter: MediaFilter = serde_json::from_value(params).unwrap_or_default();
                let list = self.in_background(move |core| Ok(core.reader.lock().unwrap().list_media(&filter)?)).await?;
                Ok(serde_json::to_value(list)?)
            }
            "media.list_compact" => {
                let filter: MediaFilter = serde_json::from_value(params)?;
                let reader = Arc::clone(&self.reader);
                let rows = tokio::task::spawn_blocking(move || reader.lock().unwrap().list_media_compact(&filter))
                    .await
                    .map_err(|e| CoreError::Internal(e.to_string()))??;
                // One string instead of a million small JSON values; the UI parses it natively.
                Ok(Value::String(rows))
            }
            "media.live" => {
                let id = req_str(&params, "id")?;
                Ok(json!({ "live": self.in_background(move |core| core.check_live(&id)).await? }))
            }
            "media.edit" => {
                let id = req_str(&params, "id")?;
                let edit: shibapix_media::edit::Edit = serde_json::from_value(params["edit"].clone())?;
                let replace = params.get("replace").and_then(|v| v.as_bool()).unwrap_or(false);
                let id = self.in_background(move |core| core.save_edit(&id, &edit, replace)).await?;
                Ok(json!({ "id": id }))
            }
            "media.get_edit" => {
                let id = req_str(&params, "id")?;
                let edit = self.in_background(move |core| core.get_photo_edit(&id)).await?;
                Ok(json!({ "edit": edit }))
            }
            "media.save_non_destructive_edit" => {
                let id = req_str(&params, "id")?;
                let edit: shibapix_media::edit::Edit = serde_json::from_value(params["edit"].clone())?;
                let id_for_bg = id.clone();
                self.in_background(move |core| core.save_non_destructive_edit(&id_for_bg, &edit)).await?;
                Ok(json!({ "id": id }))
            }
            "media.revert_edit" => {
                let ids = req_str_vec(&params, "ids")?;
                let reverted = self.in_background(move |core| core.revert_photo_edits(&ids)).await?;
                Ok(json!({ "reverted": reverted }))
            }
            "media.batch_apply_edit" => {
                let ids = req_str_vec(&params, "ids")?;
                let edit: shibapix_media::edit::Edit = serde_json::from_value(params["edit"].clone())?;
                let applied = self.in_background(move |core| core.batch_apply_light_edit(&ids, &edit)).await?;
                Ok(json!({ "applied": applied }))
            }
            "video.capture_frame" => {
                let id = req_str(&params, "id")?;
                let at_ms = params.get("at_ms").and_then(|v| v.as_i64()).unwrap_or(0);
                let (new_id, file_name) = self
                    .in_background(move |core| core.capture_video_frame(&id, at_ms))
                    .await?;
                Ok(json!({ "id": new_id, "file_name": file_name }))
            }
            "video.trim" => {
                let id = req_str(&params, "id")?;
                let start_ms = params.get("start_ms").and_then(|v| v.as_i64()).unwrap_or(0);
                let end_ms = params.get("end_ms").and_then(|v| v.as_i64()).unwrap_or(0);
                let replace = params.get("replace").and_then(|v| v.as_bool()).unwrap_or(false);
                let out_id = self
                    .in_background(move |core| core.trim_video_clip(&id, start_ms, end_ms, replace))
                    .await?;
                Ok(json!({ "id": out_id }))
            }
            "media.facets" => {
                let facets = self.in_background(|core| Ok(core.reader.lock().unwrap().facets()?)).await?;
                Ok(serde_json::to_value(facets)?)
            }
            "tags.of" => {
                let ids = req_str_vec(&params, "ids")?;
                let tags = self.in_background(move |core| Ok(core.reader.lock().unwrap().tags_of(&ids)?)).await?;
                Ok(serde_json::to_value(tags)?)
            }
            "tags.update" => {
                let ids = req_str_vec(&params, "ids")?;
                let (add, remove) = (req_str_vec(&params, "add")?, req_str_vec(&params, "remove")?);
                self.store.lock().unwrap().update_tags(&ids, &add, &remove)?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "tags.rename" => {
                let (from, to) = (req_str(&params, "from")?, req_str(&params, "to")?);
                self.store.lock().unwrap().rename_tag(&from, &to)?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "tags.delete" => {
                self.store.lock().unwrap().delete_tag(&req_str(&params, "tag")?)?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "media.category_counts" => {
                let storage_id = params.get("storage_id").and_then(|v| v.as_str()).map(String::from);
                let counts = self
                    .in_background(move |core| {
                        Ok(core.reader.lock().unwrap().category_counts(storage_id.as_deref())?)
                    })
                    .await?;
                Ok(serde_json::to_value(counts)?)
            }
            "media.reclassify_screenshots" => {
                let promoted = self
                    .in_background(move |core| core.reclassify_screenshots())
                    .await?;
                Ok(json!({ "promoted": promoted }))
            }
            "media.exif" => {
                let id = req_str(&params, "id")?;
                let info = self
                    .in_background(move |core| {
                        use shibapix_media::exif_info::{
                            PHOTO_INFO_VERSION, PhotoInfo, has_meaningful_photo_info, read_photo_info,
                            read_video_info,
                        };

                        let (cached, item, custom_ffmpeg) = {
                            let store = core.reader.lock().unwrap();
                            let cached = store.get_exif_json(&id)?;
                            let item = store.get_media(&id)?;
                            let ff = core.custom_ffmpeg_locked(&store);
                            (cached, item, ff)
                        };

                        let mut stale_fallback: Option<PhotoInfo> = None;
                        if let Some(json) = cached {
                            if json.is_empty() && item.media_type == "image" {
                                return Ok(PhotoInfo::default());
                            }
                            if !json.is_empty() {
                                if let Ok(parsed) = serde_json::from_str::<PhotoInfo>(&json) {
                                    if parsed.version >= PHOTO_INFO_VERSION {
                                        return Ok(parsed);
                                    }
                                    stale_fallback = Some(parsed);
                                }
                            }
                        }

                        let path = std::path::Path::new(&item.abs_path);
                        if item.media_type != "image" {
                            if !path.is_file() {
                                return Ok(stale_fallback.unwrap_or_default());
                            }
                            let info = read_video_info(path, custom_ffmpeg.as_deref());
                            if let Ok(serialized) = serde_json::to_string(&info) {
                                let _ = core.store.lock().unwrap().set_exif_json(&item.id, &serialized);
                            }
                            return Ok(info);
                        }

                        match read_photo_info(path, &item.format) {
                            Ok(info) => {
                                let serialized = if has_meaningful_photo_info(&info) {
                                    serde_json::to_string(&info).unwrap_or_default()
                                } else {
                                    String::new()
                                };
                                let _ = core.store.lock().unwrap().set_exif_json(&item.id, &serialized);
                                Ok(info)
                            }
                            Err(e) => {
                                if let Some(fallback) = stale_fallback {
                                    Ok(fallback)
                                } else {
                                    Err(CoreError::Internal(e.to_string()))
                                }
                            }
                        }
                    })
                    .await?;
                Ok(serde_json::to_value(info)?)
            }
            "media.get" => {
                let id = req_str(&params, "id")?;
                self.in_background(move |core| {
                    let (mut item, albums, faces, tags) = {
                        let store = core.reader.lock().unwrap();
                        let item = store.get_media(&id)?;
                        let albums = store.albums_for_media(&id)?;
                        let faces = store.list_faces_for_media(&id)?;
                        let tags = store.tags_of(&[id.clone()])?;
                        (item, albums, faces, tags)
                    };
                    // Lazily extract the color card from cached thumbnail on first inspection if
                    // background backfill hasn't reached this item yet.
                    if item.color_palette.as_deref().unwrap_or("").is_empty() && item.media_type != "audio" {
                        let thumb = shibapix_media::thumbs::thumb_path(
                            &core.cache_dir(),
                            &item.id,
                            shibapix_media::thumbs::ThumbSize::Sm,
                        );
                        if let Some(c) = shibapix_media::thumbs::read_color_facts(&thumb) {
                            let _ = core.store.lock().unwrap().apply_colors(&[(
                                item.id.clone(),
                                c.palette.clone(),
                                c.buckets,
                            )]);
                            item.color_palette = Some(c.palette);
                            item.color_buckets = Some(c.buckets);
                        }
                    }
                    Ok(json!({ "item": item, "albums": albums, "faces": faces, "tags": tags }))
                })
                .await
            }
            "media.timeline_buckets" => {
                let buckets = self.in_background(|core| Ok(core.reader.lock().unwrap().timeline_buckets()?)).await?;
                Ok(serde_json::to_value(buckets)?)
            }
            "media.geo_points" => {
                let storage_id = params.get("storage_id").and_then(|v| v.as_str()).map(String::from);
                let pts = self
                    .in_background(move |core| {
                        Ok(core.reader.lock().unwrap().list_geo_points(storage_id.as_deref())?)
                    })
                    .await?;
                Ok(serde_json::to_value(pts)?)
            }
            "media.set_gps" => {
                let ids = req_str_vec(&params, "ids")?;
                let lat = params.get("lat").and_then(|v| v.as_f64());
                let lon = params.get("lon").and_then(|v| v.as_f64());
                let custom_loc = params
                    .get("location_name")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let loc = custom_loc.or_else(|| lat.zip(lon).and_then(|(la, lo)| crate::geo::reverse_geocode(la, lo)));
                let changed = {
                    let store = self.store.lock().unwrap();
                    let n = store.set_media_gps(&ids, lat, lon)?;
                    let _ = store.set_media_location(&ids, loc.as_deref());
                    n
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "changed": changed, "location_name": loc }))
            }
            "media.set_location" => {
                let ids = req_str_vec(&params, "ids")?;
                let custom = params
                    .get("location_name")
                    .and_then(|v| v.as_str())
                    .map(|s| s.trim().to_string())
                    .filter(|s| !s.is_empty());
                let changed = {
                    let store = self.store.lock().unwrap();
                    if let Some(ref name) = custom {
                        store.set_media_location(&ids, Some(name))?
                    } else {
                        // Reset to offline reverse-geocoded place name when custom name is cleared
                        let mut n = 0usize;
                        for id in &ids {
                            if let Ok(item) = store.get_media(id) {
                                let auto = item
                                    .gps_lat
                                    .zip(item.gps_lon)
                                    .and_then(|(la, lo)| crate::geo::reverse_geocode(la, lo));
                                n += store.set_media_location(std::slice::from_ref(id), auto.as_deref())?;
                            }
                        }
                        n
                    }
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "changed": changed }))
            }
            "media.adjust_time" => {
                let ids = req_str_vec(&params, "ids")?;
                let mode = params.get("mode").and_then(|v| v.as_str()).unwrap_or("shift");
                let offset_secs = params.get("offset_secs").and_then(|v| v.as_i64()).unwrap_or(0);
                let base_ts = params.get("base_ts").and_then(|v| v.as_i64()).unwrap_or(0);
                let step_secs = params.get("step_secs").and_then(|v| v.as_i64()).unwrap_or(0);
                let update_mtime = params.get("update_mtime").and_then(|v| v.as_bool()).unwrap_or(false);
                let dry_run = params.get("dry_run").and_then(|v| v.as_bool()).unwrap_or(false);

                let mut items = self.fetch_items(&ids)?;
                if mode == "set" {
                    items.sort_by(|a, b| (a.taken_at, &a.file_name).cmp(&(b.taken_at, &b.file_name)));
                }
                let mut updates: Vec<(String, i64)> = Vec::with_capacity(items.len());
                let mut skipped = 0usize;
                let mut previews = Vec::new();
                for (idx, item) in items.iter().enumerate() {
                    let next_ts = match mode {
                        "shift" => Some((item.taken_at + offset_secs).max(0)),
                        "set" => (base_ts > 0).then(|| (base_ts + step_secs * (idx as i64)).max(0)),
                        "filename" => crate::geo::parse_timestamp_from_filename(&item.file_name),
                        _ => return Err(CoreError::BadRequest(format!("Unknown adjust_time mode: {mode}"))),
                    };
                    match next_ts {
                        Some(ts) => {
                            if previews.len() < 8 {
                                previews.push(json!({
                                    "id": item.id,
                                    "file_name": item.file_name,
                                    "old_ts": item.taken_at,
                                    "new_ts": ts,
                                }));
                            }
                            updates.push((item.id.clone(), ts));
                        }
                        None => skipped += 1,
                    }
                }
                let updated = if dry_run || updates.is_empty() {
                    updates.len()
                } else {
                    if update_mtime {
                        let map: std::collections::HashMap<&str, i64> =
                            updates.iter().map(|(id, ts)| (id.as_str(), *ts)).collect();
                        for item in &items {
                            if let Some(&ts) = map.get(item.id.as_str()) {
                                if ts > 0 {
                                    if let Ok(f) = std::fs::File::options().write(true).open(&item.abs_path) {
                                        let _ = f.set_modified(
                                            std::time::UNIX_EPOCH + std::time::Duration::from_secs(ts as u64),
                                        );
                                    }
                                }
                            }
                        }
                    }
                    let n = self.store.lock().unwrap().set_media_taken_at(&updates)?;
                    self.emit(Event::LibraryChanged);
                    n
                };
                Ok(json!({
                    "updated": updated,
                    "skipped": skipped,
                    "previews": previews,
                }))
            }
            "media.match_gpx" => {
                let xml = if let Some(raw) = params.get("gpx_xml").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    raw.to_string()
                } else if let Some(path) = params.get("gpx_path").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                    std::fs::read_to_string(path).map_err(|e| CoreError::BadRequest(format!("Cannot read GPX file: {e}")))?
                } else {
                    return Err(CoreError::BadRequest("Missing gpx_xml or gpx_path".into()));
                };
                let track = crate::geo::parse_gpx_points(&xml);
                if track.is_empty() {
                    return Err(CoreError::BadRequest("No timestamped GPS trackpoints found in GPX file".into()));
                }
                let max_gap_secs = params.get("max_gap_secs").and_then(|v| v.as_i64()).unwrap_or(3600).max(60);
                let camera_offset_secs = params.get("camera_offset_secs").and_then(|v| v.as_i64()).unwrap_or(0);
                let overwrite_existing = params.get("overwrite_existing").and_then(|v| v.as_bool()).unwrap_or(false);
                let dry_run = params.get("dry_run").and_then(|v| v.as_bool()).unwrap_or(false);

                let scope_ids: Vec<String> = params
                    .get("ids")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect())
                    .unwrap_or_default();

                let candidates = if scope_ids.is_empty() {
                    self.reader.lock().unwrap().list_media(&MediaFilter::default())?
                } else {
                    self.fetch_items(&scope_ids)?
                };
                let eligible: Vec<_> = candidates
                    .into_iter()
                    .filter(|m| m.media_type != "audio" && (overwrite_existing || m.gps_lat.is_none() || m.gps_lon.is_none()))
                    .collect();
                let candidate_count = eligible.len();

                let mut matched: Vec<(String, f64, f64, Option<String>)> = Vec::new();
                for item in &eligible {
                    let adj_ts = item.taken_at + camera_offset_secs;
                    if let Some((lat, lon)) = crate::geo::match_timestamp_to_gpx(adj_ts, &track, max_gap_secs) {
                        let loc = crate::geo::reverse_geocode(lat, lon);
                        matched.push((item.id.clone(), lat, lon, loc));
                    }
                }

                let mut updated = 0usize;
                if !dry_run && !matched.is_empty() {
                    let store = self.store.lock().unwrap();
                    for (id, lat, lon, loc) in &matched {
                        let single = std::slice::from_ref(id);
                        updated += store.set_media_gps(single, Some(*lat), Some(*lon))?;
                        let _ = store.set_media_location(single, loc.as_deref());
                    }
                }
                if !dry_run && updated > 0 {
                    self.emit(Event::LibraryChanged);
                }
                Ok(json!({
                    "track_points": track.len(),
                    "candidates": candidate_count,
                    "matched": matched.len(),
                    "updated": if dry_run { matched.len() } else { updated },
                }))
            }
            "media.set_favorite" => {
                let ids = req_str_vec(&params, "ids")?;
                let favorite = params
                    .get("favorite")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(true);
                let changed = {
                    let store = self.store.lock().unwrap();
                    store.set_favorite(&ids, favorite)?
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "changed": changed }))
            }
            "media.set_rating" => {
                let ids = req_str_vec(&params, "ids")?;
                let rating = params.get("rating").and_then(|v| v.as_i64()).unwrap_or(0);
                let changed = self.store.lock().unwrap().set_rating(&ids, rating)?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "changed": changed }))
            }
            "media.batch_copy" => {
                let ids = req_str_vec(&params, "ids")?;
                let target_dir = req_str(&params, "target_dir")?;
                let (items, clips) = self.fetch_with_clips(&ids)?;
                let mut res = file_ops::batch_copy(&items, std::path::Path::new(&target_dir))?;
                res.succeeded = res.succeeded.saturating_sub(clips);
                Ok(serde_json::to_value(res)?)
            }
            "media.batch_move" => {
                let ids = req_str_vec(&params, "ids")?;
                let target_dir = req_str(&params, "target_dir")?;
                let (items, clips) = self.fetch_with_clips(&ids)?;
                let mut res = {
                    let store = self.store.lock().unwrap();
                    let res = file_ops::batch_move(&store, &items, std::path::Path::new(&target_dir))?;
                    // A name that was taken there may have separated them.
                    for (photo, clip) in store.live_clips(&ids)? {
                        file_ops::rename_clip(&store, &store.get_media(&photo)?, &clip)?;
                    }
                    res
                };
                res.succeeded = res.succeeded.saturating_sub(clips);
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(res)?)
            }
            "media.batch_rename" => {
                let ids = req_str_vec(&params, "ids")?;
                let pattern = req_str(&params, "pattern")?;
                let items = self.fetch_items(&ids)?;
                let res = {
                    let store = self.store.lock().unwrap();
                    let res = file_ops::batch_rename(&store, &items, &pattern)?;
                    for (photo, clip) in store.live_clips(&ids)? {
                        file_ops::rename_clip(&store, &store.get_media(&photo)?, &clip)?;
                    }
                    res
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(res)?)
            }
            "media.batch_delete" => {
                let ids = req_str_vec(&params, "ids")?;
                let mode = params
                    .get("mode")
                    .and_then(|v| v.as_str())
                    .unwrap_or("trash");
                let (items, _) = self.fetch_with_clips(&ids)?;
                let mode = mode.to_string();
                let res = self.in_background(move |core| core.delete_media(&items, &mode)).await?;
                Ok(json!({
                    "succeeded": res.trashed.iter().map(|t| &t.id).chain(&res.gone).filter(|id| ids.contains(id)).count(),
                    "failed": res.failed,
                    "system_bin": res.system_bin,
                    "trashed_ids": res.trashed.iter().map(|t| &t.id).collect::<Vec<_>>(),
                }))
            }

            // ---------------------------------------------------------------
            // Recycle bin
            // ---------------------------------------------------------------
            "trash.list" => {
                let look = params.get("look").and_then(|v| v.as_bool()).unwrap_or(false);
                let status = self
                    .in_background(move |core| {
                        if look {
                            core.sync_trash()?;
                        }
                        core.trash_status()
                    })
                    .await?;
                Ok(serde_json::to_value(status)?)
            }
            "trash.restore" => {
                let ids = req_str_vec(&params, "ids")?;
                let res = self.in_background(move |core| core.restore_trash(&ids)).await?;
                Ok(serde_json::to_value(res)?)
            }
            "trash.purge" => {
                let ids = req_str_vec(&params, "ids")?;
                let res = self.in_background(move |core| core.purge_trash(Some(&ids))).await?;
                Ok(serde_json::to_value(res)?)
            }
            "trash.empty" => {
                let res = self.in_background(|core| core.purge_trash(None)).await?;
                Ok(serde_json::to_value(res)?)
            }

            // ---------------------------------------------------------------
            // Backup of the library data
            // ---------------------------------------------------------------
            "backup.status" => {
                let status = self.in_background(|core| core.backup_status()).await?;
                Ok(serde_json::to_value(status)?)
            }
            "backup.now" => {
                self.in_background(|core| core.back_up(true)).await?;
                Ok(json!({ "ok": true }))
            }
            "backup.set_dir" => {
                let dir = params.get("dir").and_then(|v| v.as_str()).map(String::from);
                self.in_background(move |core| {
                    core.set_backup_dir(dir.as_deref())?;
                    core.back_up(false)
                })
                .await?;
                Ok(json!({ "ok": true }))
            }
            "folder_data.status" => {
                let status = self.in_background(|core| core.folder_data_status()).await?;
                Ok(serde_json::to_value(status)?)
            }
            "folder_data.sync" => {
                let ok = self.in_background(|core| core.sync_all_folders()).await?;
                Ok(json!({ "ok": ok }))
            }
            "backup.inspect" => {
                let path = req_str(&params, "path")?;
                let (backup, current) = self.in_background(move |core| core.inspect_backup(&path)).await?;
                Ok(json!({ "backup": backup, "current": current }))
            }
            "backup.restore" => {
                let path = req_str(&params, "path")?;
                self.in_background(move |core| core.restore_backup(&path)).await?;
                Ok(json!({ "ok": true }))
            }

            // ---------------------------------------------------------------
            // Albums
            // ---------------------------------------------------------------
            "albums.list" => {
                let list = self.in_background(|core| Ok(core.reader.lock().unwrap().list_albums()?)).await?;
                Ok(serde_json::to_value(list)?)
            }
            "albums.persons" => {
                let album_id = req_str(&params, "album_id")?;
                let list = self
                    .in_background(move |core| Ok(core.reader.lock().unwrap().list_persons_in_album(&album_id)?))
                    .await?;
                Ok(serde_json::to_value(list)?)
            }
            "albums.create" => {
                let name = req_str(&params, "name")?;
                let description = params
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let album = {
                    let store = self.store.lock().unwrap();
                    let album = store.create_album(&name, description)?;
                    match params.get("rules").filter(|r| !r.is_null()) {
                        Some(rules) => store.set_album_rules(&album.id, &serde_json::from_value(rules.clone())?)?,
                        None => album,
                    }
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(album)?)
            }
            "albums.rename" => {
                let id = req_str(&params, "id")?;
                let name = req_str(&params, "name")?;
                let description = params.get("description").and_then(|v| v.as_str());
                let album = {
                    let store = self.store.lock().unwrap();
                    store.rename_album(&id, &name, description)?
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(album)?)
            }
            "albums.delete" => {
                let id = req_str(&params, "id")?;
                {
                    let store = self.store.lock().unwrap();
                    store.delete_album(&id)?;
                }
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "albums.add_media" => {
                let album_id = req_str(&params, "album_id")?;
                let media_ids = req_str_vec(&params, "media_ids")?;
                let added = {
                    let store = self.store.lock().unwrap();
                    store.add_to_album(&album_id, &media_ids)?
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "added": added }))
            }
            "albums.remove_media" => {
                let album_id = req_str(&params, "album_id")?;
                let media_ids = req_str_vec(&params, "media_ids")?;
                let removed = {
                    let store = self.store.lock().unwrap();
                    store.remove_from_album(&album_id, &media_ids)?
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "removed": removed }))
            }
            "albums.set_cover" => {
                let album_id = req_str(&params, "album_id")?;
                let media_id = params.get("media_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
                let album = {
                    let store = self.store.lock().unwrap();
                    store.set_album_cover(&album_id, media_id)?
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(album)?)
            }

            // ---------------------------------------------------------------
            // Face Recognition & People Clustering
            // ---------------------------------------------------------------
            "faces.model_status" => {
                Ok(serde_json::to_value(shibapix_faces::model_status(&self.data_dir))?)
            }
            "faces.download_models" => {
                let prev_preset = shibapix_faces::active_preset(&self.data_dir);
                let target_preset = match params.get("preset").and_then(|v| v.as_str()) {
                    Some(raw) => shibapix_faces::FaceModelPreset::from_str(raw)
                        .ok_or_else(|| CoreError::BadRequest(format!("Unknown face model preset: {raw}")))?,
                    None => prev_preset,
                };
                if target_preset != prev_preset {
                    self.stop_face_scan();
                }
                let core = Arc::clone(self);
                let data_dir = self.data_dir.clone();
                let status = shibapix_faces::download_models_for_preset(
                    &data_dir,
                    target_preset,
                    |model, got, total| {
                        core.emit(Event::ModelDownloadProgress {
                            model: model.to_string(),
                            downloaded: got,
                            total,
                        });
                    },
                )
                .await
                .map_err(|e| CoreError::Internal(e.to_string()))?;
                // Reset cached session so new models load cleanly
                *self.face_session.lock().unwrap() = None;
                self.emit(Event::LibraryChanged);
                // Only auto-start incremental scan when staying on the same embedder space (or empty DB)
                // so we never silently mix MobileFaceNet & ResNet50 embeddings.
                let has_existing_faces = self
                    .reader
                    .lock()
                    .unwrap()
                    .space_stats(0)
                    .map(|s| s.face_count > 0)
                    .unwrap_or(false);
                if target_preset == prev_preset || !has_existing_faces {
                    self.face_scan_stop.store(false, Ordering::SeqCst);
                    self.recognise_new();
                }
                Ok(serde_json::to_value(status)?)
            }
            "faces.select_preset" => {
                let raw = req_str(&params, "preset")?;
                let preset = shibapix_faces::FaceModelPreset::from_str(&raw)
                    .ok_or_else(|| CoreError::BadRequest(format!("Unknown face model preset: {raw}")))?;
                self.stop_face_scan();
                let status = shibapix_faces::select_preset(&self.data_dir, preset)
                    .map_err(|e| CoreError::Internal(e.to_string()))?;
                *self.face_session.lock().unwrap() = None;
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(status)?)
            }
            "faces.import_model" => {
                let kind = req_str(&params, "kind")?;
                let path = req_str(&params, "path")?;
                let status = shibapix_faces::import_model_file(
                    &self.data_dir,
                    &kind,
                    std::path::Path::new(&path),
                )
                .map_err(|e| CoreError::Internal(e.to_string()))?;
                *self.face_session.lock().unwrap() = None;
                self.face_scan_stop.store(false, Ordering::SeqCst);
                self.emit(Event::LibraryChanged);
                self.recognise_new();
                Ok(serde_json::to_value(status)?)
            }
            "faces.scan_library" => {
                let rescan_all = params
                    .get("rescan_all")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let core = Arc::clone(self);
                core.unplayable.lock().unwrap().clear();
                tokio::task::spawn_blocking(move || {
                    if rescan_all {
                        // Cleanly wind down any active scan before resetting and rescanning everything.
                        if core.face_scanning.load(Ordering::SeqCst) {
                            core.stop_face_scan();
                            for _ in 0..300 {
                                if !core.face_scanning.load(Ordering::SeqCst) {
                                    break;
                                }
                                std::thread::sleep(std::time::Duration::from_millis(50));
                            }
                        }
                        if let Err(e) = core.store.lock().unwrap().reset_faces_scanned() {
                            tracing::warn!("Could not reset face scan state: {e}");
                            core.emit(Event::FaceScanProgress {
                                processed: 0,
                                total: 0,
                                faces_found: 0,
                                done: true,
                                error: Some(e.to_string()),
                            });
                            return;
                        }
                        core.emit(Event::FacesUpdated);
                    }
                    core.face_scan_stop.store(false, Ordering::SeqCst);
                    if let Err(e) = core.scan_faces(false) {
                        tracing::warn!("Face scan failed: {e}");
                        core.emit(Event::FaceScanProgress {
                            processed: 0,
                            total: 0,
                            faces_found: 0,
                            done: true,
                            error: Some(e.to_string()),
                        });
                    }
                });
                Ok(json!({ "started": true }))
            }
            "faces.stop_scan" => {
                self.stop_face_scan();
                Ok(json!({ "ok": true }))
            }
            "faces.recluster" => {
                if let Some(mode) = params.get("mode").and_then(|v| v.as_str()) {
                    if matches!(mode, "loose" | "balanced" | "strict") {
                        let _ = self
                            .store
                            .lock()
                            .unwrap()
                            .set_setting("face_cluster_mode", &json!(mode));
                    }
                }
                let threshold = params
                    .get("threshold")
                    .and_then(|v| v.as_f64())
                    .map(|v| v as f32)
                    .unwrap_or_else(|| self.face_cluster_threshold());
                let (assigned, merged) = self
                    .in_background(move |core| core.recluster_faces(threshold))
                    .await?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "assigned": assigned, "merged": merged }))
            }
            "faces.persons" => {
                let include_hidden = params
                    .get("include_hidden")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let list = self
                    .in_background(move |core| Ok(core.reader.lock().unwrap().list_persons(include_hidden)?))
                    .await?;
                Ok(serde_json::to_value(list)?)
            }
            "faces.create_person" => {
                let name = req_str(&params, "name")?;
                let face_id = params.get("face_id").and_then(|v| v.as_str());
                let person = {
                    let store = self.store.lock().unwrap();
                    let p = store.create_person(&name, face_id)?;
                    if let Some(fid) = face_id {
                        store.assign_face_to_person(fid, Some(&p.id))?;
                    }
                    store.get_person(&p.id)?
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(person)?)
            }
            "faces.rename_person" => {
                let id = req_str(&params, "id")?;
                let name = req_str(&params, "name")?;
                let p = {
                    let store = self.store.lock().unwrap();
                    store.rename_person(&id, &name)?
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(p)?)
            }
            "faces.merge_persons" => {
                let target_id = req_str(&params, "target_id")?;
                let source_ids = req_str_vec(&params, "source_ids")?;
                let merged = {
                    let store = self.store.lock().unwrap();
                    store.merge_persons(&target_id, &source_ids)?
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(merged)?)
            }
            "faces.set_hidden" => {
                let ids = req_str_vec(&params, "ids")?;
                let hidden = params.get("hidden").and_then(|v| v.as_bool()).unwrap_or(true);
                let changed = {
                    let store = self.store.lock().unwrap();
                    store.set_persons_hidden(&ids, hidden)?
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "changed": changed }))
            }
            "faces.groups" => {
                let groups = self.in_background(|core| Ok(core.reader.lock().unwrap().list_person_groups()?)).await?;
                Ok(serde_json::to_value(groups)?)
            }
            "faces.create_group" => {
                let name = req_str(&params, "name")?;
                let group = {
                    let store = self.store.lock().unwrap();
                    store.create_person_group(&name)?
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(group)?)
            }
            "faces.rename_group" => {
                let id = req_str(&params, "id")?;
                let name = req_str(&params, "name")?;
                let group = {
                    let store = self.store.lock().unwrap();
                    store.rename_person_group(&id, &name)?
                };
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(group)?)
            }
            "faces.set_group_collapsed" => {
                let id = req_str(&params, "id")?;
                let collapsed = params.get("collapsed").and_then(|v| v.as_bool()).unwrap_or(false);
                {
                    let store = self.store.lock().unwrap();
                    store.set_person_group_collapsed(&id, collapsed)?;
                }
                Ok(json!({ "ok": true }))
            }
            "faces.delete_group" => {
                let id = req_str(&params, "id")?;
                {
                    let store = self.store.lock().unwrap();
                    store.delete_person_group(&id)?;
                }
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "faces.set_persons_group" => {
                let ids = req_str_vec(&params, "ids")?;
                let group_id = params.get("group_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
                let changed = {
                    let store = self.store.lock().unwrap();
                    store.set_persons_group(&ids, group_id)?
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "changed": changed }))
            }
            "faces.assign_face" => {
                let face_id = req_str(&params, "face_id")?;
                let person_id = params.get("person_id").and_then(|v| v.as_str());
                {
                    let store = self.store.lock().unwrap();
                    store.assign_face_to_person(&face_id, person_id)?;
                    let _ = store.cleanup_empty_persons();
                }
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "faces.unassign_person_media" => {
                let person_id = req_str(&params, "person_id")?;
                let media_ids = req_str_vec(&params, "media_ids")?;
                let changed = {
                    let store = self.store.lock().unwrap();
                    store.unassign_person_media(&person_id, &media_ids)?
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "changed": changed }))
            }
            "faces.reassign_person_media" => {
                let from_person_id = req_str(&params, "from_person_id")?;
                let media_ids = req_str_vec(&params, "media_ids")?;
                let to_person_id = params.get("to_person_id").and_then(|v| v.as_str()).filter(|s| !s.is_empty());
                let new_person_name = params.get("new_person_name").and_then(|v| v.as_str()).map(str::trim).filter(|s| !s.is_empty());
                let (target_id, changed) = {
                    let store = self.store.lock().unwrap();
                    let target = if let Some(name) = new_person_name {
                        store.create_person(name, None)?.id
                    } else if let Some(pid) = to_person_id {
                        pid.to_string()
                    } else {
                        return Err(CoreError::BadRequest("Missing to_person_id or new_person_name".into()));
                    };
                    let n = store.reassign_person_media(&from_person_id, &target, &media_ids)?;
                    (target, n)
                };
                self.emit(Event::LibraryChanged);
                Ok(json!({ "target_person_id": target_id, "changed": changed }))
            }

            // ---------------------------------------------------------------
            // Pets
            // ---------------------------------------------------------------
            "pets.status" => {
                let status = self.in_background(|core| core.pet_status()).await?;
                Ok(serde_json::to_value(status)?)
            }

            // ---------------------------------------------------------------
            // Offline Semantic Search (Chinese-CLIP ONNX)
            // ---------------------------------------------------------------
            "semantic.status" => {
                let status = self.in_background(|core| core.semantic_status()).await?;
                Ok(serde_json::to_value(status)?)
            }
            "semantic.download_models" => {
                let core = Arc::clone(self);
                let status = shibapix_faces::semantic::download_models(&self.data_dir, |model, got, total| {
                    core.emit(Event::ModelDownloadProgress {
                        model: model.to_string(),
                        downloaded: got,
                        total,
                    });
                })
                .await
                .map_err(|e| CoreError::Internal(e.to_string()))?;
                *self.semantic_vision.lock().unwrap() = None;
                *self.semantic_text.lock().unwrap() = None;
                self.semantic_scan_stop.store(false, Ordering::SeqCst);
                self.emit(Event::LibraryChanged);
                self.recognise_new();
                Ok(serde_json::to_value(status)?)
            }
            "semantic.import_model" => {
                let kind = req_str(&params, "kind")?;
                let path = req_str(&params, "path")?;
                let status = shibapix_faces::semantic::import_model_file(
                    &self.data_dir,
                    &kind,
                    std::path::Path::new(&path),
                )
                .map_err(|e| CoreError::Internal(e.to_string()))?;
                *self.semantic_vision.lock().unwrap() = None;
                *self.semantic_text.lock().unwrap() = None;
                self.semantic_scan_stop.store(false, Ordering::SeqCst);
                self.emit(Event::LibraryChanged);
                self.recognise_new();
                Ok(serde_json::to_value(status)?)
            }
            "semantic.scan" => {
                let rescan_all = params.get("rescan_all").and_then(|v| v.as_bool()).unwrap_or(false);
                self.start_semantic_scan(rescan_all)?;
                Ok(json!({ "started": true }))
            }
            "semantic.stop_scan" => {
                self.stop_semantic_scan();
                Ok(json!({ "ok": true }))
            }
            "semantic.search" => {
                let query = req_str(&params, "query")?;
                let limit = params.get("limit").and_then(|v| v.as_u64()).unwrap_or(150).clamp(1, 500) as usize;
                let min_score = params.get("min_score").and_then(|v| v.as_f64()).unwrap_or(0.20) as f32;
                let hits = self
                    .in_background(move |core| core.semantic_search(&query, limit, min_score))
                    .await?;
                Ok(serde_json::to_value(hits)?)
            }
            "semantic.similar" => {
                let media_id = req_str(&params, "media_id")?;
                let limit = params.get("limit").and_then(|v| v.as_u64()).unwrap_or(60).clamp(1, 300) as usize;
                let min_score = params.get("min_score").and_then(|v| v.as_f64()).unwrap_or(0.55) as f32;
                let hits = self
                    .in_background(move |core| core.semantic_similar(&media_id, limit, min_score))
                    .await?;
                Ok(serde_json::to_value(hits)?)
            }
            "pets.download_models" => {
                let core = Arc::clone(self);
                let status = shibapix_faces::pets::download_models(&self.data_dir, |model, got, total| {
                    core.emit(Event::ModelDownloadProgress { model: model.to_string(), downloaded: got, total });
                })
                .await
                .map_err(|e| CoreError::Internal(e.to_string()))?;
                self.pet_scan_stop.store(false, std::sync::atomic::Ordering::SeqCst);
                self.emit(Event::LibraryChanged);
                self.recognise_new();
                Ok(serde_json::to_value(status)?)
            }
            "pets.scan" => {
                self.start_pet_scan()?;
                Ok(json!({ "ok": true }))
            }
            "pets.stop_scan" => {
                self.stop_pet_scan();
                Ok(json!({ "ok": true }))
            }
            "pets.unnamed" => {
                let species = req_str(&params, "species")?;
                let number = |key: &str, default: i64| params.get(key).and_then(Value::as_i64).unwrap_or(default).max(0);
                let (limit, offset) = (number("limit", 200), number("offset", 0));
                let list = self
                    .in_background(move |core| Ok(core.reader.lock().unwrap().unnamed_sightings(&species, limit, offset)?))
                    .await?;
                Ok(serde_json::to_value(list)?)
            }
            "pets.sightings" => {
                let pet_id = req_str(&params, "pet_id")?;
                let list = self
                    .in_background(move |core| Ok(core.reader.lock().unwrap().sightings_of_pet(&pet_id)?))
                    .await?;
                Ok(serde_json::to_value(list)?)
            }
            "pets.in_photo" => {
                let media_id = req_str(&params, "media_id")?;
                let list = self
                    .in_background(move |core| Ok(core.reader.lock().unwrap().sightings_in_photo(&media_id)?))
                    .await?;
                Ok(serde_json::to_value(list)?)
            }
            "pets.suggestions" => {
                let pet_id = req_str(&params, "pet_id")?;
                let list = self
                    .in_background(move |core| core.suggest_for_pet(&pet_id, 60))
                    .await?;
                Ok(serde_json::to_value(list)?)
            }
            "pets.create" => {
                let (name, species) = (req_str(&params, "name")?, req_str(&params, "species")?);
                if !matches!(species.as_str(), "cat" | "dog") {
                    return Err(CoreError::BadRequest(format!("Unknown species '{species}'")));
                }
                let ids = req_str_vec(&params, "sighting_ids")?;
                let pet = self.store.lock().unwrap().create_pet(name.trim(), &species, &ids)?;
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(pet)?)
            }
            "pets.rename" => {
                let (id, name) = (req_str(&params, "id")?, req_str(&params, "name")?);
                let pet = self.store.lock().unwrap().rename_pet(&id, name.trim())?;
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(pet)?)
            }
            "pets.delete" => {
                let id = req_str(&params, "id")?;
                self.store.lock().unwrap().delete_pet(&id)?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "pets.assign" => {
                let ids = req_str_vec(&params, "sighting_ids")?;
                let pet_id = params.get("pet_id").and_then(Value::as_str);
                self.store.lock().unwrap().assign_sightings(&ids, pet_id)?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "pets.refuse" => {
                let (ids, pet_id) = (req_str_vec(&params, "sighting_ids")?, req_str(&params, "pet_id")?);
                self.store.lock().unwrap().refuse_sightings(&ids, &pet_id)?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }
            "pets.dismiss" => {
                let ids = req_str_vec(&params, "sighting_ids")?;
                self.store.lock().unwrap().dismiss_sightings(&ids)?;
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }

            // ---------------------------------------------------------------
            // Smart Compression & Transcoding
            // ---------------------------------------------------------------
            "compress.enqueue" => {
                let media_ids = req_str_vec(&params, "media_ids")?;
                let img_opts: ImageCompressOptions = params
                    .get("image_options")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .unwrap_or_default();
                let vid_opts: VideoTranscodeOptions = params
                    .get("video_options")
                    .cloned()
                    .and_then(|v| serde_json::from_value(v).ok())
                    .unwrap_or_default();

                let mut jobs = Vec::new();
                {
                    let store = self.store.lock().unwrap();
                    for mid in media_ids {
                        if let Ok(item) = store.get_media(&mid) {
                            if item.media_type == "audio" {
                                continue;
                            }
                            let (kind, job_params) = if item.media_type == "video" {
                                ("transcode_video", serde_json::to_value(&vid_opts)?)
                            } else {
                                ("compress_image", serde_json::to_value(&img_opts)?)
                            };
                            let j = store.create_job(
                                kind,
                                Some(&item.id),
                                Some(&item.storage_id),
                                None,
                                &job_params,
                                item.size_bytes,
                            )?;
                            jobs.push(j);
                        }
                    }
                }
                self.wake_queue();
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(jobs)?)
            }
            "compress.confirm_clean_original" => {
                let media_id = req_str(&params, "media_id")?;
                let job_id = params.get("job_id").and_then(|v| v.as_str());
                let updated = {
                    let _guard = self.trash_lock.lock().unwrap();
                    let store = self.store.lock().unwrap();
                    file_ops::confirm_clean_original(&store, &media_id, job_id)?
                };
                let _ = self.sync_trash();
                self.emit(Event::LibraryChanged);
                Ok(serde_json::to_value(updated)?)
            }
            "compress.discard_compressed" => {
                let media_id = req_str(&params, "media_id")?;
                {
                    let store = self.store.lock().unwrap();
                    let item = store.get_media(&media_id)?;
                    if let Some(p) = &item.compressed_path {
                        if !p.is_empty() {
                            let _ = std::fs::remove_file(p);
                        }
                    }
                    let _ = store.clear_media_compressed(&media_id);
                }
                self.emit(Event::LibraryChanged);
                Ok(json!({ "ok": true }))
            }

            // ---------------------------------------------------------------
            // Cross-storage Transfer (Copy / Migrate / Archive)
            // ---------------------------------------------------------------
            "storage.transfer" => {
                let media_ids = req_str_vec(&params, "media_ids")?;
                let target_storage_id = req_str(&params, "target_storage_id")?;
                let action = params
                    .get("action")
                    .and_then(|v| v.as_str())
                    .unwrap_or("copy");
                let kind = match action {
                    "migrate" => "storage_migrate",
                    "archive" => "storage_archive",
                    _ => "storage_copy",
                };
                let mut jobs = Vec::new();
                {
                    let (items, _) = self.fetch_with_clips(&media_ids)?;
                    let store = self.store.lock().unwrap();
                    for item in items {
                        {
                            let j = store.create_job(
                                kind,
                                Some(&item.id),
                                Some(&item.storage_id),
                                Some(&target_storage_id),
                                &json!({ "action": action }),
                                item.size_bytes,
                            )?;
                            jobs.push(j);
                        }
                    }
                }
                self.wake_queue();
                Ok(serde_json::to_value(jobs)?)
            }

            // ---------------------------------------------------------------
            // Task Queue
            // ---------------------------------------------------------------
            "jobs.list" => {
                let limit = params.get("limit").and_then(|v| v.as_i64()).unwrap_or(200);
                let jobs = self
                    .in_background(move |core| {
                        let mut jobs = core.reader.lock().unwrap().list_jobs(limit)?;
                        for params in jobs.iter_mut().filter_map(|j| j.params.as_object_mut()) {
                            params.remove("ids");
                            params.remove("paths");
                            params.remove("plan");
                        }
                        Ok(jobs)
                    })
                    .await?;
                Ok(serde_json::to_value(jobs)?)
            }
            "jobs.retry" => {
                let id = req_str(&params, "id")?;
                let job = {
                    let store = self.store.lock().unwrap();
                    store.retry_job(&id)?
                };
                self.wake_queue();
                self.emit(Event::JobUpdated { job_id: job.id.clone() });
                Ok(serde_json::to_value(job)?)
            }
            "jobs.cancel" => {
                let id = req_str(&params, "id")?;
                Ok(json!({ "ok": self.cancel_job(&id)? }))
            }
            "jobs.clear_finished" => {
                let cleared = {
                    let store = self.store.lock().unwrap();
                    store.clear_finished_jobs()?
                };
                Ok(json!({ "cleared": cleared }))
            }
            "jobs.set_paused" => {
                let paused = params.get("paused").and_then(|v| v.as_bool()).unwrap_or(false);
                self.paused.store(paused, Ordering::Relaxed);
                if !paused {
                    self.wake_queue();
                }
                Ok(json!({ "paused": paused }))
            }

            // ---------------------------------------------------------------
            // Duplicates & Space Statistics & Cache & Settings
            // ---------------------------------------------------------------
            "duplicates.scan" => {
                let max_hamming = params
                    .get("max_hamming")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(6) as u32;
                let core = Arc::clone(self);
                let groups = tokio::task::spawn_blocking(move || -> Result<_> {
                    // Instant index-backed check: only hashes any unhashed `(size_bytes, head_hash)`
                    // collision candidates (0 disk reads once initial scan & warm-up finished), and
                    // backfills any missing image `dhash` strictly from local SSD thumbnails.
                    core.prehash_duplicate_candidates(false)?;
                    if max_hamming > 0 {
                        let _ = core.backfill_cached_dhashes();
                    }
                    let items = core.reader.lock().unwrap().list_media_for_dedup()?;
                    Ok(shibapix_media::dedup::find_duplicates(&items, max_hamming))
                })
                .await
                .map_err(|e| CoreError::Internal(e.to_string()))??;
                Ok(serde_json::to_value(groups)?)
            }
            "stats.space" => {
                let stats = self
                    .in_background(|core| {
                        let cache_bytes = core.cache_bytes(false);
                        Ok(core.reader.lock().unwrap().space_stats(cache_bytes)?)
                    })
                    .await?;
                Ok(serde_json::to_value(stats)?)
            }
            "stats.photography" => {
                let stats = self
                    .in_background(|core| Ok(core.reader.lock().unwrap().photography_stats()?))
                    .await?;
                Ok(serde_json::to_value(stats)?)
            }
            "cache.clear_thumbs" => {
                self.thumb_cache.clear_ram();
                let mut freed = shibapix_media::thumbs::clear_thumb_cache(&self.cache_dir())
                    .map_err(|e| CoreError::Internal(e.to_string()))?;
                let map = crate::tiles::map_dir(&self.cache_dir());
                freed += shibapix_media::thumbs::dir_size_bytes(&map);
                let _ = std::fs::remove_dir_all(&map);
                self.store.lock().unwrap().reset_thumbs()?;
                self.cache_bytes(true);
                Ok(json!({ "freed_bytes": freed }))
            }
            "cache.stats" => {
                let stats = self
                    .in_background(|core| {
                        let disk_bytes = core.cache_bytes(true);
                        let unthumbed = core.reader.lock().unwrap().count_unthumbed()?;
                        Ok(core.thumb_cache.stats(disk_bytes, unthumbed))
                    })
                    .await?;
                Ok(serde_json::to_value(stats)?)
            }
            "cache.prewarm_thumbs" => {
                self.start_thumbnail_warmup();
                Ok(json!({ "started": true }))
            }
            // ---------------------------------------------------------------
            // Local Data & Cache Directory Migration
            // ---------------------------------------------------------------
            "dirs.info" => {
                let info = self.in_background(|core| Ok(core.dirs_info())).await?;
                Ok(serde_json::to_value(info)?)
            }
            "dirs.preview_target" => {
                let kind = req_str(&params, "kind")?;
                let path = req_str(&params, "path")?;
                Ok(serde_json::to_value(self.preview_target_dir(&kind, &path))?)
            }
            "dirs.migrate_cache" => {
                let path = params.get("path").and_then(|v| v.as_str()).map(String::from);
                let reset = params.get("reset").and_then(|v| v.as_bool()).unwrap_or(false);
                let res = self
                    .in_background(move |core| core.migrate_cache_dir(path.as_deref(), reset))
                    .await?;
                Ok(serde_json::to_value(res)?)
            }
            "dirs.migrate_data" => {
                let path = params.get("path").and_then(|v| v.as_str()).map(String::from);
                let reset = params.get("reset").and_then(|v| v.as_bool()).unwrap_or(false);
                let res = self
                    .in_background(move |core| core.migrate_data_dir(path.as_deref(), reset))
                    .await?;
                Ok(serde_json::to_value(res)?)
            }
            // ---------------------------------------------------------------
            // Phone access over the local network
            // ---------------------------------------------------------------
            "lan.start" => Ok(serde_json::to_value(self.lan_start().await?)?),
            "lan.stop" => {
                self.lan_stop();
                Ok(serde_json::to_value(self.lan_status()?)?)
            }
            "lan.set_password" => {
                let password = params.get("password").and_then(|v| v.as_str()).unwrap_or("").to_string();
                let core = Arc::clone(self);
                tokio::task::spawn_blocking(move || core.lan_set_password(&password))
                    .await
                    .map_err(|e| CoreError::Internal(e.to_string()))??;
                Ok(serde_json::to_value(self.lan_status()?)?)
            }
            "lan.set_upload" => {
                let enabled = params.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
                self.lan_set_upload(enabled, params.get("dir").and_then(|v| v.as_str()))?;
                if let Some(by_month) = params.get("by_month").and_then(|v| v.as_bool()) {
                    self.lan_set_upload_by_month(by_month)?;
                }
                Ok(serde_json::to_value(self.lan_status()?)?)
            }
            "lan.status" => Ok(serde_json::to_value(self.lan_status()?)?),

            "ai.status" => Ok(serde_json::to_value(self.ai_status()?)?),
            "export.start" => Ok(serde_json::to_value(self.start_export(serde_json::from_value(params)?)?)?),
            "import.defaults" => Ok(serde_json::to_value(self.import_defaults()?)?),
            "import.look" => {
                let paths = req_str_vec(&params, "paths")?;
                let seen = self.in_background(move |core| core.look_at_import(&paths)).await?;
                Ok(serde_json::to_value(seen)?)
            }
            "import.start" => Ok(serde_json::to_value(self.start_import(serde_json::from_value(params)?)?)?),
            "vlog.events" => {
                let filter: MediaFilter = serde_json::from_value(params)?;
                let events = self.in_background(move |core| core.event_groups(&filter, 6)).await?;
                Ok(serde_json::to_value(&events[..events.len().min(60)])?)
            }
            "vlog.list" => Ok(serde_json::to_value(self.list_vlogs()?)?),
            "vlog.get" => Ok(serde_json::to_value(self.get_vlog(&req_str(&params, "id")?)?)?),
            "vlog.suggest" => {
                let wish = serde_json::from_value(params)?;
                Ok(serde_json::to_value(self.in_background(move |core| core.suggest_vlog(wish)).await?)?)
            }
            "vlog.save" => {
                let plan = serde_json::from_value(params["plan"].clone())?;
                let (id, version) = (req_str(&params, "id")?, params["version"].as_i64().unwrap_or(0));
                Ok(serde_json::to_value(self.save_vlog(Some((&id, version)), plan)?)?)
            }
            "music.find" => Ok(serde_json::to_value(self.find_music(&serde_json::from_value(params)?).await?)?),
            "music.fetch" => Ok(serde_json::to_value(self.fetch_music(&req_str(&params, "id")?).await?)?),
            "vlog.shots" => {
                let ids = req_str_vec(&params, "ids")?;
                let shots = self.in_background(move |core| core.shots_for(&ids)).await?;
                Ok(serde_json::to_value(shots)?)
            }
            "vlog.delete" => {
                self.delete_vlog(&req_str(&params, "id")?)?;
                Ok(Value::Null)
            }
            "vlog.still" => {
                let plan: crate::vlog::Plan = serde_json::from_value(params["plan"].clone())?;
                let shot = params["shot"].as_u64().unwrap_or(0) as usize;
                let still = self.in_background(move |core| core.vlog_stills(&plan, &[shot])).await?;
                let img = still.into_iter().next().and_then(|(_, img)| img);
                let jpeg = img.map(|img| crate::contact_sheet::to_jpeg(&img)).transpose()?;
                Ok(json!(jpeg.map(|j| format!("data:image/jpeg;base64,{}", BASE64_STANDARD.encode(j)))))
            }
            "vlog.render" => {
                let dir = params["dir"].as_str().map(String::from);
                let id = req_str(&params, "id")?;
                Ok(serde_json::to_value(self.in_background(move |core| core.start_vlog(&id, dir)).await?)?)
            }
            "ai.set" => {
                Ok(serde_json::to_value(self.ai_set(serde_json::from_value(params)?).await?)?)
            }

            "media.weather" => {
                let id = req_str(&params, "id")?;
                let lang = params.get("lang").and_then(|v| v.as_str()).unwrap_or("zh");
                let weather = self.photo_weather(&id, lang).await?;
                Ok(serde_json::to_value(weather)?)
            }
            "weather.config_get" => {
                let cfg = self.get_weather_config();
                Ok(serde_json::to_value(cfg)?)
            }
            "weather.config_set" => {
                let cfg: crate::weather::WeatherConfig = serde_json::from_value(params)?;
                let saved = self.set_weather_config(cfg)?;
                Ok(serde_json::to_value(saved)?)
            }
            "weather.test" => {
                let cfg_val = params.get("config").cloned().unwrap_or_else(|| params.clone());
                let cfg: crate::weather::WeatherConfig = serde_json::from_value(cfg_val)?;
                let lang = params.get("lang").and_then(|v| v.as_str()).unwrap_or("zh");
                let res = self.test_weather_config(cfg, lang).await;
                Ok(serde_json::to_value(res)?)
            }
            "weather.clear_cache" => {
                let freed = self.clear_weather_cache();
                Ok(json!({ "freed_bytes": freed }))
            }

            "settings.get" => {
                let store = self.reader.lock().unwrap();
                Ok(serde_json::to_value(store.get_settings()?)?)
            }
            "settings.set" => {
                let key = req_str(&params, "key")?;
                let value = params.get("value").cloned().unwrap_or(Value::Null);
                {
                    let store = self.store.lock().unwrap();
                    store.set_setting(&key, &value)?;
                }
                if key == "auto_recognise" {
                    self.auto_recognise_changed(value != json!(false));
                } else if key == "watch_local_folders" {
                    self.refresh_watchers();
                } else if key == "ffmpeg_path" {
                    let _ = self.store.lock().unwrap().reset_failed_thumbs();
                    self.unplayable.lock().unwrap().clear();
                    self.start_thumbnail_warmup();
                }
                Ok(json!({ "ok": true }))
            }
            "logs.read" => {
                let max_lines = params
                    .get("max_lines")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(300)
                    .clamp(10, 2000) as usize;
                let level = params.get("level").and_then(|v| v.as_str()).map(String::from);
                let dir = self.data_dir.clone();
                let snapshot = tokio::task::spawn_blocking(move || {
                    crate::logs::read_recent_logs(&dir, max_lines, level.as_deref())
                })
                .await
                .map_err(|e| CoreError::Internal(e.to_string()))?;
                Ok(serde_json::to_value(snapshot)?)
            }
            "logs.write" => {
                let level = params.get("level").and_then(|v| v.as_str()).unwrap_or("info");
                let source = params.get("source").and_then(|v| v.as_str()).unwrap_or("ui");
                let message = params.get("message").and_then(|v| v.as_str()).unwrap_or("");
                if !message.is_empty() {
                    crate::logs::append_client_log(&self.data_dir, level, source, message);
                }
                Ok(json!({ "ok": true }))
            }
            "logs.clear" => {
                let dir = self.data_dir.clone();
                let freed = tokio::task::spawn_blocking(move || crate::logs::clear_logs(&dir))
                    .await
                    .map_err(|e| CoreError::Internal(e.to_string()))?
                    .map_err(|e| CoreError::Internal(e.to_string()))?;
                Ok(json!({ "freed_bytes": freed }))
            }

            // ---------------------------------------------------------------
            // Speech Recognition Models & Audio Transcription
            // ---------------------------------------------------------------
            "speech.overview" => Ok(serde_json::to_value(self.speech_overview())?),
            "speech.download" => {
                let id = req_str(&params, "id")?;
                self.speech_download(id)?;
                Ok(json!({ "started": true }))
            }
            "speech.select" => {
                let id = req_str(&params, "id")?;
                Ok(serde_json::to_value(self.speech_select(&id)?)?)
            }
            "speech.remove" => {
                let id = req_str(&params, "id")?;
                Ok(serde_json::to_value(self.speech_remove(id).await?)?)
            }
            "speech.import" => {
                let id = req_str(&params, "id")?;
                let path = req_str(&params, "path")?;
                Ok(serde_json::to_value(self.speech_import(id, path).await?)?)
            }
            "audio.transcribe" => {
                let id = req_str(&params, "id")?;
                let force = params.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
                self.transcribe_audio(id, force)
            }
            "audio.transcribe_batch" => {
                let ids = params
                    .get("ids")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect());
                let force = params.get("force").and_then(|v| v.as_bool()).unwrap_or(false);
                self.transcribe_audio_batch(ids, force)
            }
            "audio.stop_transcribe" => {
                let id = params.get("id").and_then(|v| v.as_str());
                self.stop_speech_work(id);
                Ok(json!({ "ok": true }))
            }
            "audio.transcript_get" => {
                let id = req_str(&params, "id")?;
                self.get_transcript_state(&id)
            }
            "audio.transcripts_list" => {
                let ids: Option<Vec<String>> = params
                    .get("ids")
                    .and_then(|v| v.as_array())
                    .map(|arr| arr.iter().filter_map(|x| x.as_str().map(String::from)).collect());
                let list = self
                    .in_background(move |core| {
                        Ok(core.reader.lock().unwrap().list_transcripts(ids.as_deref())?)
                    })
                    .await?;
                Ok(serde_json::to_value(list)?)
            }
            "audio.transcript_delete" => {
                let id = req_str(&params, "id")?;
                self.stop_speech_work(Some(&id));
                let deleted = self.store.lock().unwrap().delete_transcript(&id)?;
                Ok(json!({ "deleted": deleted }))
            }
            "audio.waveform" => {
                let id = req_str(&params, "id")?;
                let buckets = params
                    .get("buckets")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(180) as usize;
                let peaks = self
                    .in_background(move |core| core.audio_waveform(&id, buckets))
                    .await?;
                Ok(serde_json::to_value(peaks)?)
            }

            _ => Err(CoreError::BadRequest(format!("Unknown RPC method: {method}"))),
        }
    }

    /// Runs work that touches files away from the threads that answer requests.
    async fn in_background<T: Send + 'static>(
        self: &Arc<Self>,
        work: impl FnOnce(&Arc<Core>) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let core = Arc::clone(self);
        tokio::task::spawn_blocking(move || work(&core)).await.map_err(|e| CoreError::Internal(e.to_string()))?
    }

    /// Points a storage at a new folder. Returns `ok: false` if the folder does not exist
    /// (`reason: "missing"`) or none of its photos are there (`reason: "no_match"`, unless `force`).
    fn relocate_storage(&self, id: &str, path: &str, force: bool) -> Result<RelocateOutcome> {
        let trimmed = path.trim();
        let root = std::path::Path::new(trimmed);
        if self.scanning.lock().unwrap().contains_key(id) {
            return Err(CoreError::BadRequest("This folder is being scanned, try again afterwards".into()));
        }
        let _storage = self.reader.lock().unwrap().get_storage(id)?;
        if trimmed.is_empty() || !root.is_dir() {
            return Ok(RelocateOutcome { ok: false, reason: Some("missing") });
        }
        let samples = self.reader.lock().unwrap().sample_paths(id, 200)?;
        if !force && !samples.is_empty() && !samples.iter().any(|rel| root.join(rel).is_file()) {
            return Ok(RelocateOutcome { ok: false, reason: Some("no_match") });
        }
        // Same form as paths found by a scan.
        let abs_of = |rel: &str| rel.split('/').fold(root.to_path_buf(), |p, part| p.join(part)).to_string_lossy().into_owned();
        self.store.lock().unwrap().relocate_storage(id, trimmed, abs_of)?;
        Ok(RelocateOutcome { ok: true, reason: None })
    }

    fn fetch_items(&self, ids: &[String]) -> Result<Vec<shibapix_store::MediaItem>> {
        let store = self.reader.lock().unwrap();
        let mut out = Vec::with_capacity(ids.len());
        for id in ids {
            if let Ok(item) = store.get_media(id) {
                out.push(item);
            }
        }
        Ok(out)
    }
}

struct RelocateOutcome {
    ok: bool,
    reason: Option<&'static str>,
}

fn req_str(params: &Value, key: &str) -> Result<String> {
    params
        .get(key)
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .filter(|s| !s.is_empty())
        .ok_or_else(|| CoreError::BadRequest(format!("Missing required string parameter '{key}'")))
}

fn req_str_vec(params: &Value, key: &str) -> Result<Vec<String>> {
    let arr = params
        .get(key)
        .and_then(|v| v.as_array())
        .ok_or_else(|| CoreError::BadRequest(format!("Missing array parameter '{key}'")))?;
    Ok(arr
        .iter()
        .filter_map(|v| v.as_str().map(String::from))
        .collect())
}

//! End-to-end indexing on real folders with generated pictures.

use std::path::Path;
use std::sync::Arc;

use serde_json::json;
use shibapix_core::Core;
use shibapix_store::{MediaFilter, NewStorage, StorageKind};

fn picture(path: &Path, seed: u8) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let img = image::RgbImage::from_fn(640, 480, |x, y| {
        image::Rgb([(x as u8).wrapping_mul(seed), (y as u8).wrapping_add(seed), seed])
    });
    img.save(path).unwrap();
}

fn add(core: &Arc<Core>, root: &Path) -> String {
    let input = NewStorage {
        name: "photos".into(),
        kind: StorageKind::Nas,
        root_path: root.to_string_lossy().into(),
        config: json!({}),
    };
    core.store.lock().unwrap().add_storage(input).unwrap().id
}

fn names(core: &Arc<Core>) -> Vec<String> {
    let filter = MediaFilter { sort: Some("name_asc".into()), ..Default::default() };
    core.reader.lock().unwrap().list_media(&filter).unwrap().into_iter().map(|m| m.file_name).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn scans_only_what_changed_and_survives_an_offline_share() {
    let (data, share) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = share.path().join("nas");
    picture(&root.join("2024/a.jpg"), 3);
    picture(&root.join("2024/b.jpg"), 5);
    picture(&root.join("Screenshots/Screenshot_1_com.tencent.mm.png"), 7);
    std::fs::write(root.join("broken.jpg"), b"not a picture").unwrap();

    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, &root);
    assert_eq!(core.scan_storage(&sid).await.unwrap(), 4);
    assert_eq!(names(&core).len(), 4);
    let item = |name: &str| {
        let all = core.reader.lock().unwrap().list_media(&MediaFilter::default()).unwrap();
        all.into_iter().find(|m| m.file_name == name).unwrap()
    };
    assert_eq!((item("a.jpg").width, item("a.jpg").height), (640, 480));

    // Thumbnails, including the one broken file, settle without looping forever.
    let worker = Arc::clone(&core);
    tokio::task::spawn_blocking(move || while worker.warm_thumbnails().unwrap() > 0 {}).await.unwrap();
    assert!(item("a.jpg").thumb_ready && item("a.jpg").dhash.is_some());
    assert!(!item("broken.jpg").thumb_ready);

    // Unchanged: nothing to do. Changed and new files only: exactly those.
    assert_eq!(core.scan_storage(&sid).await.unwrap(), 0);
    let id = item("a.jpg").id;
    core.store.lock().unwrap().set_favorite(&[id.clone()], true).unwrap();
    std::fs::write(root.join("2024/a.jpg"), std::fs::read(root.join("2024/b.jpg")).unwrap().repeat(2)).unwrap();
    picture(&root.join("2024/c.jpg"), 9);
    assert_eq!(core.scan_storage(&sid).await.unwrap(), 2);
    assert_eq!(item("a.jpg").id, id);
    assert!(item("a.jpg").is_favorite);

    // A deleted file disappears from the library.
    std::fs::remove_file(root.join("2024/b.jpg")).unwrap();
    core.scan_storage(&sid).await.unwrap();
    assert!(!names(&core).contains(&"b.jpg".to_string()));

    // The share goes away: the scan fails and the library stays.
    let before = names(&core);
    std::fs::rename(&root, share.path().join("offline")).unwrap();
    assert!(core.scan_storage(&sid).await.is_err());
    assert_eq!(names(&core), before);
    // Mounted but empty is just as suspicious.
    std::fs::create_dir(&root).unwrap();
    core.scan_storage(&sid).await.unwrap();
    assert_eq!(names(&core), before);
}

#[tokio::test(flavor = "multi_thread")]
async fn deleting_from_an_offline_share_keeps_the_entries() {
    let (data, share) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = share.path().join("nas");
    picture(&root.join("a.jpg"), 3);
    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, &root);
    core.scan_storage(&sid).await.unwrap();
    let id = core.reader.lock().unwrap().list_media(&MediaFilter::default()).unwrap()[0].id.clone();

    std::fs::rename(&root, share.path().join("offline")).unwrap();
    let res = core.rpc("media.batch_delete", json!({ "ids": [id], "mode": "permanent" })).await.unwrap();
    assert_eq!(res["succeeded"], 0);
    assert_eq!(names(&core).len(), 1);

    std::fs::rename(share.path().join("offline"), &root).unwrap();
    let res = core.rpc("media.batch_delete", json!({ "ids": [id], "mode": "permanent" })).await.unwrap();
    assert_eq!(res["succeeded"], 1);
    assert!(names(&core).is_empty() && !root.join("a.jpg").exists());
}

#[tokio::test(flavor = "multi_thread")]
async fn exact_duplicates_are_found_without_hashing_everything() {
    let (data, share) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    picture(&share.path().join("a.jpg"), 3);
    std::fs::copy(share.path().join("a.jpg"), share.path().join("copy.jpg")).unwrap();
    picture(&share.path().join("other.jpg"), 90);
    // A large unique video (>256 KB) only gets a 64 KB head hash during initial scan and must
    // never be full-read just to compute SHA-256 when no other file shares its size.
    std::fs::write(share.path().join("unique_big.mp4"), vec![0x5Au8; 300 * 1024]).unwrap();
    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, share.path());
    core.scan_storage(&sid).await.unwrap();
    let groups = core.rpc("duplicates.scan", json!({ "max_hamming": 0 })).await.unwrap();
    assert_eq!(groups.as_array().unwrap().len(), 1);
    assert_eq!(groups[0]["items"].as_array().unwrap().len(), 2);
    let all = core.reader.lock().unwrap().list_media(&MediaFilter::default()).unwrap();
    assert!(all.iter().find(|m| m.file_name == "a.jpg").unwrap().sha256.is_some());
    assert!(all.iter().find(|m| m.file_name == "other.jpg").unwrap().sha256.is_some());
    assert!(all.iter().find(|m| m.file_name == "unique_big.mp4").unwrap().sha256.is_none());
}

fn wav_recording(path: &Path, seconds: u32) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    // 16-bit mono 16kHz PCM => 32,000 bytes/sec
    let byte_rate: u32 = 32_000;
    let data_size: u32 = byte_rate * seconds;
    let mut wav = Vec::with_capacity(44 + data_size as usize);
    wav.extend_from_slice(b"RIFF");
    wav.extend_from_slice(&(36 + data_size).to_le_bytes());
    wav.extend_from_slice(b"WAVE");
    wav.extend_from_slice(b"fmt ");
    wav.extend_from_slice(&16u32.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&1u16.to_le_bytes());
    wav.extend_from_slice(&16_000u32.to_le_bytes());
    wav.extend_from_slice(&byte_rate.to_le_bytes());
    wav.extend_from_slice(&2u16.to_le_bytes());
    wav.extend_from_slice(&16u16.to_le_bytes());
    wav.extend_from_slice(b"data");
    wav.extend_from_slice(&data_size.to_le_bytes());
    wav.resize(44 + data_size as usize, 0);
    std::fs::write(path, &wav).unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn audio_files_are_indexed_filtered_deduped_and_skipped_by_visual_jobs() {
    let (data, share) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = share.path().join("media");
    picture(&root.join("photo.jpg"), 11);
    wav_recording(&root.join("2026/memo.wav"), 2);
    wav_recording(&root.join("2026/memo_copy.wav"), 2);

    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, &root);
    assert_eq!(core.scan_storage(&sid).await.unwrap(), 3);

    // Metadata, stats, compact encoding, and type filter.
    let audio_filter = MediaFilter { media_type: Some("audio".into()), sort: Some("name_asc".into()), ..Default::default() };
    let audios = core.reader.lock().unwrap().list_media(&audio_filter).unwrap();
    assert_eq!(audios.len(), 2);
    assert_eq!(audios[0].format, "wav");
    assert_eq!(audios[0].mime_type, "audio/wav");
    assert_eq!(audios[0].duration_ms, Some(2_000));

    let compact_raw = core.reader.lock().unwrap().list_media_compact(&audio_filter).unwrap();
    let compact: Vec<Vec<serde_json::Value>> = serde_json::from_str(&compact_raw).unwrap();
    assert_eq!(compact.len(), 2);
    assert_eq!(compact[0][2], json!(2), "audio encoded as 2 in compact rows");

    let stats = core.reader.lock().unwrap().space_stats(0).unwrap();
    assert_eq!((stats.total_items, stats.image_count, stats.video_count, stats.audio_count), (3, 1, 0, 2));

    // Visual background queues (thumbnails, faces, pets, semantic) must skip audio files.
    // `scan_storage` kicks off async thumbnail warmup, which may already be running or done;
    // wait for it to finish, then reset_thumbs() for a deterministic, race-free assertion.
    while core.is_warming() {
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    let worker = Arc::clone(&core);
    tokio::task::spawn_blocking(move || while worker.warm_thumbnails().unwrap() > 0 {}).await.unwrap();
    core.store.lock().unwrap().reset_thumbs().unwrap();
    {
        let reader = core.reader.lock().unwrap();
        assert_eq!(reader.count_unthumbed().unwrap(), 1);
        assert_eq!(reader.count_face_work(&sid).unwrap(), 1);
        assert_eq!(reader.count_pet_work().unwrap(), 1);
        assert_eq!(reader.count_semantic_work().unwrap(), 1);
    }
    let worker = Arc::clone(&core);
    tokio::task::spawn_blocking(move || while worker.warm_thumbnails().unwrap() > 0 {}).await.unwrap();
    assert_eq!(core.reader.lock().unwrap().count_unthumbed().unwrap(), 0);
    assert!(core.reader.lock().unwrap().list_media(&audio_filter).unwrap().iter().all(|a| !a.thumb_ready));

    // Exact duplicate detection works for audio files too.
    let dup_groups = core.rpc("duplicates.scan", json!({ "max_hamming": 6 })).await.unwrap();
    assert_eq!(dup_groups.as_array().unwrap().len(), 1);
    assert_eq!(dup_groups[0]["match_type"], "exact");
    assert_eq!(dup_groups[0]["items"].as_array().unwrap().len(), 2);

    // Compression skips audio cleanly without creating bogus image jobs.
    let jobs = core.rpc("compress.enqueue", json!({ "media_ids": [audios[0].id] })).await.unwrap();
    assert!(jobs.as_array().unwrap().is_empty());

    // Import preview counts audios separately.
    let look = core.look_at_import(&[root.to_string_lossy().into_owned()]).unwrap();
    assert_eq!((look.photos, look.videos, look.audios), (1, 0, 2));

    // Trash & restore preserves audio media_type cleanly.
    let del = core.rpc("media.batch_delete", json!({ "ids": [audios[0].id], "mode": "trash" })).await.unwrap();
    assert_eq!(del["succeeded"], 1);
    let trash = core.rpc("trash.list", json!({ "look": false })).await.unwrap();
    let trashed = trash["items"].as_array().unwrap();
    assert_eq!(trashed.len(), 1);
    assert_eq!(trashed[0]["media_type"], "audio");
    assert_eq!(trashed[0]["is_video"], false);
    core.rpc("trash.restore", json!({ "ids": [audios[0].id] })).await.unwrap();
    assert_eq!(core.reader.lock().unwrap().list_media(&audio_filter).unwrap().len(), 2);

    // Visual filter excludes audio items; audio waveform extracts real peaks.
    let visual_filter = MediaFilter { media_type: Some("visual".into()), ..Default::default() };
    let visuals = core.reader.lock().unwrap().list_media(&visual_filter).unwrap();
    assert_eq!(visuals.len(), 1);
    assert_eq!(visuals[0].media_type, "image");

    let wf = core.rpc("audio.waveform", json!({ "id": audios[0].id, "buckets": 64 })).await.unwrap();
    assert_eq!(wf.as_array().unwrap().len(), 64);
}

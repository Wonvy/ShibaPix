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
    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, share.path());
    core.scan_storage(&sid).await.unwrap();
    let groups = core.rpc("duplicates.scan", json!({ "max_hamming": 0 })).await.unwrap();
    assert_eq!(groups.as_array().unwrap().len(), 1);
    assert_eq!(groups[0]["items"].as_array().unwrap().len(), 2);
    let all = core.reader.lock().unwrap().list_media(&MediaFilter::default()).unwrap();
    assert!(all.iter().find(|m| m.file_name == "other.jpg").unwrap().sha256.is_none());
}

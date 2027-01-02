//! Nothing people care about gets lost: the recycle bin and backups of the library data.

use std::path::Path;
use std::sync::Arc;

use serde_json::{Value, json};
use shibapix_core::Core;
use shibapix_store::{MediaFilter, MediaItem, NewStorage, StorageKind};

fn picture(path: &Path, seed: u8) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    image::RgbImage::from_pixel(64, 48, image::Rgb([seed, 90, 120])).save(path).unwrap();
}

fn add(core: &Arc<Core>, kind: StorageKind, root: &str, config: Value) -> String {
    let input = NewStorage { name: "photos".into(), kind, root_path: root.into(), config };
    core.store.lock().unwrap().add_storage(input).unwrap().id
}

fn items(core: &Arc<Core>) -> Vec<MediaItem> {
    let filter = MediaFilter { sort: Some("name_asc".into()), ..Default::default() };
    core.reader.lock().unwrap().list_media(&filter).unwrap()
}

fn names(core: &Arc<Core>) -> Vec<String> {
    items(core).into_iter().map(|m| m.file_name).collect()
}

async fn trash(core: &Arc<Core>) -> Vec<Value> {
    core.rpc("trash.list", json!({ "look": true })).await.unwrap()["items"].as_array().unwrap().clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn deleted_photos_come_back_with_everything() {
    let (data, share) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = share.path();
    picture(&root.join("2024/a.jpg"), 3);
    picture(&root.join("b.jpg"), 5);
    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, StorageKind::Local, &root.to_string_lossy(), json!({}));
    core.scan_storage(&sid).await.unwrap();
    let id = items(&core)[0].id.clone();
    core.store.lock().unwrap().set_rating(&[id.clone()], 5).unwrap();
    let album = core.store.lock().unwrap().create_album("trip", "").unwrap().id;
    core.store.lock().unwrap().add_to_album(&album, &[id.clone()]).unwrap();
    let album_count = || core.reader.lock().unwrap().get_album(&album).unwrap().item_count;

    let res = core.rpc("media.batch_delete", json!({ "ids": [id], "mode": "trash" })).await.unwrap();
    assert_eq!((&res["succeeded"], &res["system_bin"]), (&json!(1), &json!(0)));
    assert!(!root.join("2024/a.jpg").exists());
    assert_eq!((names(&core), album_count()), (vec!["b.jpg".to_string()], 0));
    core.scan_storage(&sid).await.unwrap();
    assert_eq!(names(&core), ["b.jpg"], "a scan does not bring it back");
    let bin = trash(&core).await;
    assert_eq!((bin.len(), &bin[0]["original_path"]), (1, &json!("2024/a.jpg")));
    let (file, _) = core.resolve_media_file(&id).unwrap();
    assert!(file.is_file(), "can still be looked at");

    // Its name has been taken meanwhile: both stay.
    picture(&root.join("2024/a.jpg"), 200);
    core.scan_storage(&sid).await.unwrap();
    let newcomer = std::fs::read(root.join("2024/a.jpg")).unwrap();
    let res = core.rpc("trash.restore", json!({ "ids": [id] })).await.unwrap();
    assert_eq!(res["succeeded"], 1);
    assert_eq!(std::fs::read(root.join("2024/a.jpg")).unwrap(), newcomer);
    assert_eq!(names(&core), ["a.jpg", "a_1.jpg", "b.jpg"]);
    let back = core.reader.lock().unwrap().get_media(&id).unwrap();
    assert_eq!((back.rating, back.rel_path.as_str(), album_count()), (5, "2024/a_1.jpg", 1));
    assert!(Path::new(&back.abs_path).is_file() && trash(&core).await.is_empty());
    assert!(!root.join(".shibapix_trash").exists(), "no empty folders left behind");
    core.scan_storage(&sid).await.unwrap();
    assert_eq!(items(&core).len(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn purging_only_touches_the_bin_and_waits_for_its_time() {
    let (data, share) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = share.path().join("nas");
    for (name, seed) in [("a.jpg", 3), ("b.jpg", 5), ("c.jpg", 7), ("keep.jpg", 9)] {
        picture(&root.join(name), seed);
    }
    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, StorageKind::Nas, &root.to_string_lossy(), json!({}));
    core.scan_storage(&sid).await.unwrap();
    let ids: Vec<String> = items(&core).into_iter().map(|m| m.id).collect();
    core.rpc("media.batch_delete", json!({ "ids": ids[..3] })).await.unwrap();
    assert_eq!(trash(&core).await.len(), 3);

    // Asking to purge a photo of the library does nothing.
    let res = core.rpc("trash.purge", json!({ "ids": [ids[3], ids[0]] })).await.unwrap();
    assert_eq!(res["succeeded"], 1);
    assert!(root.join("keep.jpg").exists());

    // Fresh ones stay, expired ones go, and with 0 days nothing ever expires.
    assert_eq!(core.purge_expired_trash().unwrap(), 0);
    let long_ago = chrono::Utc::now().timestamp() - 31 * 86_400;
    let db = rusqlite::Connection::open(data.path().join("shibapix.db")).unwrap();
    db.execute("UPDATE media_items SET trashed_at = ?1 WHERE id = ?2", rusqlite::params![long_ago, ids[1]]).unwrap();
    core.rpc("settings.set", json!({ "key": "trash_days", "value": 0 })).await.unwrap();
    assert_eq!(core.purge_expired_trash().unwrap(), 0);
    core.rpc("settings.set", json!({ "key": "trash_days", "value": 30 })).await.unwrap();

    // While the share is away nothing is forgotten.
    std::fs::rename(&root, share.path().join("offline")).unwrap();
    assert_eq!(core.purge_expired_trash().unwrap(), 0);
    assert_eq!(trash(&core).await.len(), 2);
    let res = core.rpc("trash.restore", json!({ "ids": [ids[1]] })).await.unwrap();
    assert_eq!((&res["succeeded"], res["failed"].as_array().unwrap().len()), (&json!(0), 1));
    std::fs::rename(share.path().join("offline"), &root).unwrap();

    assert_eq!(core.purge_expired_trash().unwrap(), 1);
    assert_eq!(trash(&core).await.len(), 1);
    core.rpc("trash.empty", json!({})).await.unwrap();
    assert!(trash(&core).await.is_empty() && !root.join(".shibapix_trash").exists());
    assert_eq!(names(&core), ["keep.jpg"]);
}

#[tokio::test(flavor = "multi_thread")]
async fn finds_what_older_versions_have_put_into_the_bin() {
    let (data, share) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = share.path();
    picture(&root.join("keep.jpg"), 1);
    picture(&root.join("2023/rated.jpg"), 2);
    picture(&root.join(".shibapix_trash/2026-12-30/2022/old.jpg"), 3);
    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, StorageKind::Nas, &root.to_string_lossy(), json!({}));
    core.scan_storage(&sid).await.unwrap();
    let rated = items(&core).into_iter().find(|m| m.file_name == "rated.jpg").unwrap().id;
    core.store.lock().unwrap().set_rating(&[rated.clone()], 4).unwrap();
    // Moved by hand or another computer, and noticed as missing by a scan first.
    std::fs::create_dir_all(root.join(".shibapix_trash/2026-12-31/2023")).unwrap();
    std::fs::rename(root.join("2023/rated.jpg"), root.join(".shibapix_trash/2026-12-31/2023/rated.jpg")).unwrap();
    core.scan_storage(&sid).await.unwrap();

    let bin = trash(&core).await;
    let mut paths: Vec<&str> = bin.iter().map(|i| i["original_path"].as_str().unwrap()).collect();
    paths.sort();
    assert_eq!(paths, ["2022/old.jpg", "2023/rated.jpg"]);
    assert_eq!(core.purge_expired_trash().unwrap(), 0, "their time starts now");
    let ids: Vec<&Value> = bin.iter().map(|i| &i["id"]).collect();
    core.rpc("trash.restore", json!({ "ids": ids })).await.unwrap();
    assert_eq!(names(&core), ["keep.jpg", "old.jpg", "rated.jpg"]);
    assert!(root.join("2022/old.jpg").is_file());
    assert_eq!(core.reader.lock().unwrap().get_media(&rated).unwrap().rating, 4);

    // Emptied by hand: the entry goes as well.
    core.rpc("media.batch_delete", json!({ "ids": [rated] })).await.unwrap();
    std::fs::remove_dir_all(root.join(".shibapix_trash")).unwrap();
    assert!(trash(&core).await.is_empty());
}

#[tokio::test(flavor = "multi_thread")]
async fn backup_moves_the_library_to_another_computer() {
    let (old, new) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (photos, vault) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let old_root = photos.path().join("old/pics");
    picture(&old_root.join("2024/a.jpg"), 3);
    picture(&old_root.join("b.jpg"), 5);
    let core = Core::open(old.path().into()).unwrap();
    core.back_up(true).unwrap();
    assert!(core.backup_status().unwrap().files.is_empty(), "an empty library is not worth a backup");
    let sid = add(&core, StorageKind::Local, &old_root.to_string_lossy(), json!({}));
    let nas_cfg = json!({ "host": "192.168.1.10", "secret_access_key": "TOP-SECRET-KEY" });
    let nas_id = add(&core, StorageKind::Nas, &old_root.to_string_lossy(), nas_cfg);
    core.scan_storage(&sid).await.unwrap();
    let id = items(&core)[0].id.clone();
    core.store.lock().unwrap().set_rating(&[id.clone()], 5).unwrap();
    core.lan_set_password("phone password").unwrap();
    let hash = core.reader.lock().unwrap().get_settings().unwrap()["lan_password"].as_str().unwrap().to_string();
    core.store.lock().unwrap().create_job("storage_migrate", Some(&id), None, None, &json!({}), 1).unwrap();

    core.rpc("backup.set_dir", json!({ "dir": vault.path().to_string_lossy() })).await.unwrap();
    let status = core.backup_status().unwrap();
    assert_eq!((status.files.len(), status.files[0].external, status.error), (1, true, None));
    let file = status.files[0].path.clone();
    let bytes = std::fs::read(&file).unwrap();
    let contains = |needle: &str| bytes.windows(needle.len()).any(|w| w == needle.as_bytes());
    assert!(contains("a.jpg") && !contains("TOP-SECRET-KEY") && !contains(&hash), "no secrets in backups");
    core.back_up(false).unwrap();
    assert_eq!(core.backup_status().unwrap().files.len(), 1, "once a day is enough");

    // On the same computer a restore keeps the keys, and the state before it is saved.
    core.store.lock().unwrap().set_rating(&[id.clone()], 1).unwrap();
    core.rpc("backup.restore", json!({ "path": file })).await.unwrap();
    assert_eq!(core.reader.lock().unwrap().get_media(&id).unwrap().rating, 5);
    let config = core.reader.lock().unwrap().get_storage(&nas_id).unwrap().config;
    assert_eq!(config["secret_access_key"], "TOP-SECRET-KEY");
    assert_eq!(core.reader.lock().unwrap().get_settings().unwrap()["lan_password"], json!(hash));
    assert!(core.reader.lock().unwrap().list_jobs(10).unwrap().is_empty(), "old tasks do not run again");
    let status = core.backup_status().unwrap();
    assert_eq!(status.files.len(), 2);
    core.rpc("backup.restore", json!({ "path": status.files[0].path })).await.unwrap();
    assert_eq!(core.reader.lock().unwrap().get_media(&id).unwrap().rating, 1, "undone");

    // A new computer, where the photos are somewhere else.
    let new_root = photos.path().join("new place");
    std::fs::rename(&old_root, &new_root).unwrap();
    let fresh = Core::open(new.path().into()).unwrap();
    let seen = fresh.rpc("backup.inspect", json!({ "path": file })).await.unwrap();
    assert_eq!((&seen["backup"]["photos"], &seen["backup"]["marked"]), (&json!(2), &json!(1)));
    assert_eq!(seen["current"]["photos"], 0);
    fresh.rpc("backup.restore", json!({ "path": file })).await.unwrap();
    assert_eq!(items(&fresh).len(), 2);
    let empty = tempfile::tempdir().unwrap();
    let go = |path: &Path| json!({ "id": sid, "path": path.to_string_lossy() });
    let missing = fresh.rpc("storages.relocate", go(&empty.path().join("nope"))).await.unwrap();
    assert_eq!((&missing["ok"], &missing["reason"]), (&json!(false), &json!("missing")));
    let no_match = fresh.rpc("storages.relocate", go(empty.path())).await.unwrap();
    assert_eq!((&no_match["ok"], &no_match["reason"]), (&json!(false), &json!("no_match")));
    assert_eq!(fresh.rpc("storages.relocate", go(&new_root)).await.unwrap()["ok"], true);
    let moved = fresh.reader.lock().unwrap().get_media(&id).unwrap();
    assert!(moved.rating == 5 && Path::new(&moved.abs_path).is_file());
    while fresh.scan_storage(&sid).await.unwrap() > 0 {}
    assert_eq!(items(&fresh).len(), 2, "recognised, not added again");
    assert_eq!(fresh.reader.lock().unwrap().get_media(&id).unwrap().rating, 5);
}

#[tokio::test(flavor = "multi_thread")]
async fn rename_and_force_relocate_storage() {
    let (data, photos, other) = (
        tempfile::tempdir().unwrap(),
        tempfile::tempdir().unwrap(),
        tempfile::tempdir().unwrap(),
    );
    picture(&photos.path().join("a.jpg"), 3);
    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, StorageKind::Local, &photos.path().to_string_lossy(), json!({}));
    core.scan_storage(&sid).await.unwrap();

    let renamed = core.rpc("storages.rename", json!({ "id": sid, "name": "Family Archive" })).await.unwrap();
    assert_eq!(renamed["name"], "Family Archive");
    assert_eq!(core.reader.lock().unwrap().get_storage(&sid).unwrap().name, "Family Archive");
    assert!(core.rpc("storages.rename", json!({ "id": sid, "name": "   " })).await.is_err());

    let missing = core
        .rpc("storages.relocate", json!({ "id": sid, "path": other.path().join("nope").to_string_lossy() }))
        .await
        .unwrap();
    assert_eq!((&missing["ok"], &missing["reason"]), (&json!(false), &json!("missing")));

    let no_match = core
        .rpc("storages.relocate", json!({ "id": sid, "path": other.path().to_string_lossy() }))
        .await
        .unwrap();
    assert_eq!((&no_match["ok"], &no_match["reason"]), (&json!(false), &json!("no_match")));

    let forced = core
        .rpc("storages.relocate", json!({ "id": sid, "path": other.path().to_string_lossy(), "force": true }))
        .await
        .unwrap();
    assert_eq!(forced["ok"], true);
    assert_eq!(
        core.reader.lock().unwrap().get_storage(&sid).unwrap().root_path,
        other.path().to_string_lossy()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn bad_backups_and_a_damaged_library() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    picture(&photos.path().join("a.jpg"), 3);
    let core = Core::open(data.path().into()).unwrap();
    let sid = add(&core, StorageKind::Local, &photos.path().to_string_lossy(), json!({}));
    core.scan_storage(&sid).await.unwrap();
    core.back_up(true).unwrap();
    let good = core.backup_status().unwrap().files[0].path.clone();

    let bad = data.path().join("bad.db");
    let mut half = std::fs::read(&good).unwrap();
    half.truncate(half.len() / 2);
    for content in [b"not a database, just some text that is long enough".to_vec(), half, Vec::new()] {
        std::fs::write(&bad, content).unwrap();
        assert!(core.rpc("backup.restore", json!({ "path": bad.to_string_lossy() })).await.is_err());
        assert_eq!(names(&core), ["a.jpg"], "the library is untouched");
    }

    // An unreachable folder is reported, and does not stop backups on this computer.
    let away = data.path().join("away");
    std::fs::create_dir(&away).unwrap();
    core.rpc("backup.set_dir", json!({ "dir": away.to_string_lossy() })).await.unwrap();
    std::fs::remove_dir_all(&away).unwrap();
    assert!(core.back_up(true).is_err());
    let status = core.backup_status().unwrap();
    assert!(status.error.is_some() && status.files.len() == 2);

    // The next start finds a broken library file and goes back to the last backup.
    let crashed = tempfile::tempdir().unwrap();
    std::fs::create_dir(crashed.path().join("backups")).unwrap();
    let name = Path::new(&good).file_name().unwrap();
    std::fs::copy(&good, crashed.path().join("backups").join(name)).unwrap();
    std::fs::write(crashed.path().join("shibapix.db"), vec![7u8; 8192]).unwrap();
    let revived = Core::open(crashed.path().into()).unwrap();
    assert_eq!(names(&revived), ["a.jpg"]);
    assert_eq!(revived.backup_status().unwrap().recovered, Some(true));
    let kept = std::fs::read_dir(crashed.path()).unwrap().flatten();
    assert!(kept.into_iter().any(|e| e.file_name().to_string_lossy().starts_with("shibapix-damaged-")));
}

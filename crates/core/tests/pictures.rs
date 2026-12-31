//! Live Photos stay together, and editing never loses the original.

use std::path::Path;
use std::sync::Arc;

use serde_json::{Value, json};
use shibapix_core::Core;
use shibapix_store::{MediaFilter, MediaItem, NewStorage, StorageKind};

fn picture(path: &Path, colour: [u8; 3]) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    image::RgbImage::from_pixel(64, 48, image::Rgb(colour)).save(path).unwrap();
}

async fn library(data: &Path, root: &Path) -> (Arc<Core>, String) {
    let core = Core::open(data.into()).unwrap();
    let input = NewStorage {
        name: "p".into(),
        kind: StorageKind::Local,
        root_path: root.to_string_lossy().into(),
        config: json!({}),
    };
    let sid = core.store.lock().unwrap().add_storage(input).unwrap().id;
    core.scan_storage(&sid).await.unwrap();
    (core, sid)
}

fn items(core: &Arc<Core>) -> Vec<MediaItem> {
    let filter = MediaFilter { sort: Some("name_asc".into()), ..Default::default() };
    core.reader.lock().unwrap().list_media(&filter).unwrap()
}

fn names(core: &Arc<Core>) -> Vec<String> {
    items(core).into_iter().map(|m| m.file_name).collect()
}

async fn bin(core: &Arc<Core>) -> Vec<Value> {
    core.rpc("trash.list", json!({ "look": true })).await.unwrap()["items"].as_array().unwrap().clone()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_live_photo_is_moved_renamed_deleted_and_restored_as_one() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = photos.path();
    picture(&root.join("IMG_1.jpg"), [9, 9, 9]);
    std::fs::write(root.join("IMG_1.MOV"), b"a clip").unwrap();
    std::fs::write(root.join("holiday.mp4"), b"a film").unwrap();
    let mut motion = std::fs::read(root.join("IMG_1.jpg")).unwrap();
    motion.splice(2..2, [&[0xFF, 0xE1, 0, 25][..], b"MotionPhoto=\"1\" ......."].concat());
    let clip = [&[0, 0, 0, 24][..], b"ftypmp42\0\0\0\0isommp42", &[0, 0, 0, 8], b"mdat"].concat();
    motion.extend(&clip);
    motion.extend(b"!");
    std::fs::write(root.join("PXL_2.MP.jpg"), motion).unwrap();

    let (core, sid) = library(data.path(), root).await;
    assert_eq!(names(&core), ["IMG_1.jpg", "PXL_2.MP.jpg", "holiday.mp4"]);
    let (live, embedded) = (items(&core)[0].id.clone(), items(&core)[1].id.clone());
    assert_eq!(std::fs::read(core.resolve_live_clip(&live, false).unwrap()).unwrap(), b"a clip");
    assert!(std::fs::read(core.resolve_live_clip(&embedded, false).unwrap()).unwrap().starts_with(&clip));
    assert!(core.resolve_live_clip(&items(&core)[2].id, false).is_err());

    core.rpc("media.batch_rename", json!({ "ids": [live], "pattern": "trip" })).await.unwrap();
    assert!(root.join("trip.jpg").is_file() && root.join("trip.MOV").is_file());
    core.scan_storage(&sid).await.unwrap();
    assert_eq!(names(&core), ["PXL_2.MP.jpg", "holiday.mp4", "trip.jpg"]);

    let res = core.rpc("media.batch_delete", json!({ "ids": [live] })).await.unwrap();
    assert_eq!(res["succeeded"], 1, "counted as one");
    assert!(!root.join("trip.MOV").exists());
    assert_eq!(bin(&core).await.len(), 1);
    core.scan_storage(&sid).await.unwrap();
    let res = core.rpc("trash.restore", json!({ "ids": [live] })).await.unwrap();
    assert_eq!(res["succeeded"], 1);
    assert!(root.join("trip.jpg").is_file() && root.join("trip.MOV").is_file());
    core.scan_storage(&sid).await.unwrap();
    assert_eq!(names(&core), ["PXL_2.MP.jpg", "holiday.mp4", "trip.jpg"]);
    assert!(core.resolve_live_clip(&live, false).is_ok());

    // Moved to where the photo's name is taken: both get the same new one.
    picture(&root.join("sub/trip.jpg"), [1, 2, 3]);
    let to = root.join("sub").to_string_lossy().into_owned();
    let res = core.rpc("media.batch_move", json!({ "ids": [live], "target_dir": to })).await.unwrap();
    assert_eq!(res["succeeded"], 1);
    let moved = core.reader.lock().unwrap().get_media(&live).unwrap().abs_path;
    assert!(Path::new(&moved).is_file() && Path::new(&moved).with_extension("MOV").is_file(), "{moved}");
    assert!(!root.join("trip.MOV").exists());

    core.rpc("media.batch_delete", json!({ "ids": [live] })).await.unwrap();
    assert_eq!(core.rpc("trash.empty", json!({})).await.unwrap()["succeeded"], 1);
    assert!(!root.join(".shibapix_trash").exists(), "the clip is gone too");
}

#[tokio::test(flavor = "multi_thread")]
async fn edits_are_saved_as_a_copy_or_in_place() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let root = photos.path();
    picture(&root.join("2024/a.png"), [60, 60, 60]);
    picture(&root.join("b.jpg"), [60, 60, 60]);
    let (core, sid) = library(data.path(), root).await;
    let a = items(&core)[0].clone();
    core.rpc("media.set_rating", json!({ "ids": [a.id], "rating": 4 })).await.unwrap();
    core.rpc("tags.update", json!({ "ids": [a.id], "add": ["cat"], "remove": [] })).await.unwrap();
    let before = std::fs::read(root.join("2024/a.png")).unwrap();

    let edit = json!({ "rotate": 90, "brightness": 50 });
    let res = core.rpc("media.edit", json!({ "id": a.id, "edit": edit })).await.unwrap();
    let copy = core.reader.lock().unwrap().get_media(res["id"].as_str().unwrap()).unwrap();
    assert_eq!((copy.rel_path.as_str(), copy.width, copy.height, copy.rating), ("2024/a_edited.jpg", 48, 64, 4));
    assert_eq!(copy.taken_at, a.taken_at + 1, "sorted next to the original");
    assert_eq!(core.reader.lock().unwrap().tags_of(&[copy.id.clone()]).unwrap().len(), 1);
    assert_eq!(std::fs::read(root.join("2024/a.png")).unwrap(), before, "original untouched");
    let pixel = image::open(&copy.abs_path).unwrap().to_rgb8()[(20, 20)].0[0];
    assert!((85..=100).contains(&pixel), "brighter: {pixel}");

    // In place: same entry, and the original can still be had from the bin.
    let res = core.rpc("media.edit", json!({ "id": a.id, "edit": edit, "replace": true })).await.unwrap();
    assert_eq!(res["id"], json!(a.id));
    let now = core.reader.lock().unwrap().get_media(&a.id).unwrap();
    assert_eq!((now.rel_path.as_str(), now.format.as_str(), now.rating, now.width), ("2024/a.jpg", "jpeg", 4, 48));
    let kept = bin(&core).await;
    assert_eq!((kept.len(), &kept[0]["original_path"]), (1, &json!("2024/a.png")));
    core.rpc("trash.restore", json!({ "ids": [kept[0]["id"]] })).await.unwrap();
    assert_eq!(std::fs::read(root.join("2024/a.png")).unwrap(), before);
    core.scan_storage(&sid).await.unwrap();
    assert_eq!(names(&core), ["a.jpg", "a.png", "a_edited.jpg", "b.jpg"]);

    let b = items(&core)[3].id.clone();
    let thumb = core.resolve_thumbnail_bytes(&b, "sm").unwrap();
    core.rpc("media.edit", json!({ "id": b, "edit": { "rotate": 270 }, "replace": true })).await.unwrap();
    assert_ne!(core.resolve_thumbnail_bytes(&b, "sm").unwrap(), thumb, "no stale thumbnail");
    assert_eq!(bin(&core).await[0]["original_path"], "b.jpg");
    assert!(std::fs::read_dir(root).unwrap().flatten().all(|e| !e.file_name().to_string_lossy().ends_with(".part")));
}

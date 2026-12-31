//! What people did with their photos lives next to the photos, for every computer that opens them.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde_json::json;
use shibapix_core::Core;
use shibapix_store::{MediaFilter, MediaItem, NewStorage, StorageKind};

struct Pc {
    core: Arc<Core>,
    sid: String,
    _data: tempfile::TempDir,
}

fn connect(core: &Arc<Core>, root: &Path) -> String {
    let root_path = root.to_string_lossy().into_owned();
    let input = NewStorage { name: "nas".into(), kind: StorageKind::Nas, root_path, config: json!({}) };
    core.store.lock().unwrap().add_storage(input).unwrap().id
}

async fn pc(root: &Path) -> Pc {
    let data = tempfile::tempdir().unwrap();
    let core = Core::open(data.path().into()).unwrap();
    let sid = connect(&core, root);
    core.scan_storage(&sid).await.unwrap();
    Pc { core, sid, _data: data }
}

impl Pc {
    fn item(&self, name: &str) -> MediaItem {
        let all = self.core.reader.lock().unwrap().list_media(&MediaFilter::default()).unwrap();
        all.into_iter().find(|m| m.file_name == name).unwrap()
    }

    fn rate(&self, name: &str, stars: i64) {
        let id = self.item(name).id;
        self.core.store.lock().unwrap().set_rating(&[id], stars).unwrap();
    }

    fn sync(&self) {
        self.core.sync_folder(&self.sid, true).unwrap();
    }
}

fn files(root: &Path) -> Vec<PathBuf> {
    let entries = std::fs::read_dir(root.join(".shibapix"));
    let mut all: Vec<PathBuf> = entries.map(|e| e.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    all.sort();
    all
}

#[tokio::test(flavor = "multi_thread")]
async fn computers_share_marks_through_the_folder() {
    let share = tempfile::tempdir().unwrap();
    let root = share.path();
    for (i, name) in ["a.jpg", "b.jpg"].into_iter().enumerate() {
        image::RgbImage::from_pixel(64, 48, image::Rgb([i as u8 * 90, 90, 120])).save(root.join(name)).unwrap();
    }
    let one = pc(root).await;
    assert!(files(root).is_empty(), "nothing is written before there is something to keep");
    one.rate("a.jpg", 5);
    one.sync();
    let [own] = &files(root)[..] else { panic!("one file, and nothing left over: {:?}", files(root)) };
    let written = std::fs::metadata(own).unwrap().modified().unwrap();

    let two = pc(root).await;
    assert_eq!(two.item("a.jpg").rating, 5, "there right after the first scan");
    assert_eq!(files(root).len(), 2);
    two.rate("a.jpg", 0);
    two.rate("b.jpg", 3);
    two.sync();
    one.sync();
    assert_eq!(one.item("a.jpg").rating, 5, "without news of its own it leaves the disk alone");
    one.core.sync_all_folders(false).unwrap();
    assert_eq!((one.item("a.jpg").rating, one.item("b.jpg").rating), (0, 3));
    assert!(std::fs::metadata(own).unwrap().modified().unwrap() > written);
    let times = || files(root).iter().map(|f| std::fs::metadata(f).unwrap().modified().unwrap()).collect::<Vec<_>>();
    let before = times();
    one.core.sync_all_folders(false).unwrap();
    two.core.sync_all_folders(false).unwrap();
    one.core.sync_all_folders(false).unwrap();
    assert_eq!(times(), before, "once they agree, nobody writes any more");

    let status = one.core.rpc("folder_data.status", json!({})).await.unwrap();
    let folder = &status["folders"][0];
    assert_eq!((&status["on"], &folder["others"], &folder["error"]), (&json!(true), &json!(1), &json!(null)));
    assert!(folder["saved_at"].is_i64());

    one.core.rpc("settings.set", json!({ "key": "folder_data", "value": false })).await.unwrap();
    one.rate("a.jpg", 1);
    one.sync();
    one.core.sync_all_folders(false).unwrap();
    assert_eq!(times(), before, "switched off");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_new_or_restored_library_loses_nothing() {
    let share = tempfile::tempdir().unwrap();
    let root = share.path();
    image::RgbImage::from_pixel(64, 48, image::Rgb([9, 90, 120])).save(root.join("a.jpg")).unwrap();
    let mut one = pc(root).await;
    one.rate("a.jpg", 2);
    one.core.back_up(true).unwrap();
    one.rate("a.jpg", 4);
    one.sync();
    let own = files(root)[0].clone();

    // The user goes back on purpose, so the newer stars in the folder must not return.
    let backups = one.core.backup_status().unwrap().files;
    one.core.restore_backup(&backups[0].path).unwrap();
    assert_eq!(one.item("a.jpg").rating, 2);
    one.core.sync_all_folders(false).unwrap();
    assert_eq!(one.item("a.jpg").rating, 2);
    let two = pc(root).await;
    assert_eq!(two.item("a.jpg").rating, 2);

    // Its own file knows a photo that is there but was not seen by the scan: it is not thrown away.
    std::fs::write(root.join("later.txt"), "x").unwrap();
    let file = rusqlite::Connection::open(&own).unwrap();
    file.execute("INSERT INTO marks VALUES ('later.txt', 'rating', 5, 9)", []).unwrap();
    drop(file);
    one.core.store.lock().unwrap().remove_storage(&one.sid).unwrap();
    one.sid = connect(&one.core, root);
    one.core.sync_all_folders(false).unwrap();
    assert_eq!(files(root).len(), 2, "not before the first scan");
    one.core.scan_storage(&one.sid).await.unwrap();
    assert_eq!(one.item("a.jpg").rating, 2, "back after removing and adding the folder");
    let all = files(root);
    assert_eq!(all.len(), 3);
    let knows = |f: &PathBuf| {
        let db = rusqlite::Connection::open(f).unwrap();
        db.query_row("SELECT COUNT(*) FROM marks WHERE rel = 'later.txt'", [], |r| r.get::<_, i64>(0)).unwrap()
    };
    assert_eq!(all.iter().map(knows).sum::<i64>(), 1);
    assert_eq!(knows(&own), 0);

    // A damaged file of another computer is no reason to stop.
    std::fs::write(root.join(".shibapix/library-00000000.db"), "junk").unwrap();
    one.rate("a.jpg", 5);
    one.core.sync_all_folders(false).unwrap();
    two.core.sync_all_folders(false).unwrap();
    assert_eq!(two.item("a.jpg").rating, 5);
}

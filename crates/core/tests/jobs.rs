//! Copying files in and out, and that stopping a job really stops it.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::json;
use shibapix_core::{Core, Event, Export, Import, Photos};
use shibapix_store::{Job, NewStorage, StorageKind};

fn picture(path: &Path, seed: u8) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    image::RgbImage::from_fn(64, 48, |x, y| image::Rgb([x as u8 ^ seed, y as u8, seed])).save(path).unwrap();
}

fn files_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> =
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

fn storage(core: &Core, root: &Path) -> String {
    let input = NewStorage {
        name: "p".into(),
        kind: StorageKind::Local,
        root_path: root.to_string_lossy().into(),
        config: json!({}),
    };
    core.store.lock().unwrap().add_storage(input).unwrap().id
}

fn ids(core: &Core) -> Vec<String> {
    core.reader.lock().unwrap().list_media(&Default::default()).unwrap().into_iter().map(|m| m.id).collect()
}

async fn finished(core: &Arc<Core>, id: &str) -> Job {
    for _ in 0..600 {
        let job = core.reader.lock().unwrap().get_job(id).unwrap();
        if !matches!(job.status.as_str(), "pending" | "running") {
            return job;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the job does not end");
}

fn export(ids: Vec<String>, dir: &Path) -> Export {
    Export { ids, dir: dir.to_string_lossy().into(), photos: Photos::Original, numbered: false, clips: true }
}

/// Large and slow enough to be stopped halfway: hundreds of files, each flushed to disk.
fn many(root: &Path) {
    for i in 0..400 {
        std::fs::write(root.join(format!("{i}.jpg")), vec![i as u8; 300_000 + i]).unwrap();
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn export_replaces_nothing_and_can_be_stopped() {
    let (data, photos, out) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    many(photos.path());
    let core = Core::open(data.path().into()).unwrap();
    let sid = storage(&core, photos.path());
    core.scan_storage(&sid).await.unwrap();
    let all = ids(&core);
    assert_eq!(all.len(), 400);

    // Waits, then is stopped before it starts.
    core.rpc("jobs.set_paused", json!({ "paused": true })).await.unwrap();
    let mut events = core.subscribe();
    let waiting = core.start_export(export(all.clone(), &out.path().join("never"))).unwrap();
    let told = std::iter::from_fn(|| events.try_recv().ok());
    assert!(told.into_iter().any(|e| matches!(e, Event::JobUpdated { job_id } if job_id == waiting.id)), "the task list shows it");
    assert!(core.cancel_job(&waiting.id).unwrap());
    core.rpc("jobs.set_paused", json!({ "paused": false })).await.unwrap();
    assert_eq!(finished(&core, &waiting.id).await.status, "cancelled");
    assert!(!out.path().join("never").exists());
    assert!(!core.cancel_job(&waiting.id).unwrap(), "it is over");

    let running = core.start_export(export(all.clone(), &out.path().join("half"))).unwrap();
    while files_in(out.path()).is_empty() || files_in(&out.path().join("half")).len() < 3 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(core.cancel_job(&running.id).unwrap());
    assert_eq!(finished(&core, &running.id).await.status, "cancelled");
    let left = files_in(&out.path().join("half"));
    assert!(left.len() < 400 && left.iter().all(|f| f.ends_with(".jpg")), "{} files", left.len());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(files_in(&out.path().join("half")).len(), left.len(), "nothing more arrives");

    // Again from the task list: complete, and without doubles of what was there.
    core.rpc("jobs.retry", json!({ "id": running.id })).await.unwrap();
    let job = finished(&core, &running.id).await;
    assert_eq!((job.status.as_str(), &job.params["result"]["files"]), ("completed", &json!(400)));
    assert_eq!(files_in(&out.path().join("half")).len(), 400);

    // A stranger with the same name is kept.
    std::fs::create_dir(out.path().join("taken")).unwrap();
    std::fs::write(out.path().join("taken/7.jpg"), "mine").unwrap();
    let seven = all.iter().find(|id| core.reader.lock().unwrap().get_media(id).unwrap().file_name == "7.jpg").unwrap();
    let job = core.start_export(export(vec![seven.clone(), "gone".into()], &out.path().join("taken"))).unwrap();
    assert_eq!(finished(&core, &job.id).await.params["result"]["not_found"], 1);
    assert_eq!(files_in(&out.path().join("taken")), ["7 (2).jpg", "7.jpg"]);
    assert_eq!(std::fs::read(out.path().join("taken/7.jpg")).unwrap(), b"mine");

    let jobs = core.rpc("jobs.list", json!({})).await.unwrap();
    assert!(jobs.as_array().unwrap().iter().all(|j| j["params"].get("ids").is_none()));
}

#[tokio::test(flavor = "multi_thread")]
async fn import_joins_the_library() {
    let (data, camera, target) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    picture(&camera.path().join("DCIM/a.jpg"), 1);
    picture(&camera.path().join("DCIM/more/a.jpg"), 2);
    std::fs::write(camera.path().join("DCIM/readme.txt"), "x").unwrap();
    let core = Core::open(data.path().into()).unwrap();
    let album = core.store.lock().unwrap().create_album("trip", "").unwrap().id;
    let import = |paths: Vec<String>| Import {
        paths,
        dir: target.path().to_string_lossy().into(),
        by_month: false,
        album_id: Some(album.clone()),
        tags: vec![],
    };
    let dcim = camera.path().join("DCIM").to_string_lossy().into_owned();
    let look = core.look_at_import(&[dcim.clone()]).unwrap();
    assert_eq!((look.photos, look.videos, look.in_library), (2, 0, 0));

    let job = core.start_import(import(vec![dcim.clone(), format!("{dcim}/a.jpg"), format!("{dcim}/nope.jpg")])).unwrap();
    let job = finished(&core, &job.id).await;
    let result = &job.params["result"];
    assert_eq!((job.status.as_str(), &result["added"], &result["failed"]), ("completed", &json!(2), &json!(1)), "{result}");
    assert_eq!(files_in(target.path()), ["a (2).jpg", "a.jpg"]);
    assert_eq!(ids(&core).len(), 2);
    assert_eq!(core.store.lock().unwrap().get_album(&album).unwrap().item_count, 2);
    assert_eq!(core.import_defaults().unwrap().dir.unwrap(), target.path().to_string_lossy());

    // Files that are in the library already are not copied into another folder.
    let own = target.path().join("a.jpg").to_string_lossy().into_owned();
    let job = core.start_import(import(vec![own])).unwrap();
    assert_eq!(finished(&core, &job.id).await.params["result"]["already_there"], 1);
    assert_eq!(files_in(target.path()).len(), 2);

    let nothing = core.start_import(import(vec![format!("{dcim}/readme.txt")])).unwrap();
    assert_eq!(finished(&core, &nothing.id).await.status, "failed");
}

/// It used to replace whatever had the same name there.
#[tokio::test(flavor = "multi_thread")]
async fn moving_to_another_storage_keeps_what_is_there() {
    let (data, a, b) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    picture(&a.path().join("x/1.jpg"), 1);
    picture(&b.path().join("x/1.jpg"), 2);
    let before = std::fs::read(b.path().join("x/1.jpg")).unwrap();
    let core = Core::open(data.path().into()).unwrap();
    let (from, to) = (storage(&core, a.path()), storage(&core, b.path()));
    core.scan_storage(&from).await.unwrap();
    let id = ids(&core).remove(0);
    core.scan_storage(&to).await.unwrap();

    let args = json!({ "media_ids": [id], "target_storage_id": to, "action": "migrate" });
    let jobs = core.rpc("storage.transfer", args).await.unwrap();
    let job = finished(&core, jobs[0]["id"].as_str().unwrap()).await;
    assert_eq!(job.status, "completed", "{:?}", job.error);
    assert_eq!(std::fs::read(b.path().join("x/1.jpg")).unwrap(), before);
    let moved = core.store.lock().unwrap().get_media(&id).unwrap();
    assert_eq!((moved.rel_path.as_str(), moved.file_name.as_str()), ("x/1 (2).jpg", "1 (2).jpg"));
    assert!(Path::new(&moved.abs_path).is_file() && !a.path().join("x/1.jpg").exists());
}

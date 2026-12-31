//! What AI assistants get to see, and that nobody else gets in.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use reqwest::{Client, StatusCode};
use serde_json::{Value, json};
use shibapix_core::{AiChange, Core, Event};
use shibapix_store::{NewStorage, StorageKind};

fn picture(path: &Path, seed: u8, day: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    image::RgbImage::from_fn(640, 480, |x, y| image::Rgb([x as u8 ^ seed, y as u8, seed])).save(path).unwrap();
    let noon = chrono::NaiveDateTime::parse_from_str(&format!("{day} 12:00:00"), "%Y-%m-%d %H:%M:%S").unwrap();
    let time = noon.and_local_timezone(chrono::Local).unwrap();
    std::fs::File::options().write(true).open(path).unwrap().set_modified(time.into()).unwrap();
}

async fn library(data: &Path, root: &Path) -> Arc<Core> {
    picture(&root.join("trip/a.jpg"), 3, "2026-10-03");
    picture(&root.join("trip/b.jpg"), 5, "2026-10-03");
    picture(&root.join("c.jpg"), 7, "2026-10-31");
    picture(&root.join("d.jpg"), 9, "2025-01-01");
    picture(&root.join("Screenshots/Screenshot_1.png"), 11, "2026-10-03");
    let core = Core::open(data.into()).unwrap();
    let input = NewStorage {
        name: "p".into(),
        kind: StorageKind::Local,
        root_path: root.to_string_lossy().into(),
        config: json!({ "secret_access_key": "hush" }),
    };
    let sid = core.store.lock().unwrap().add_storage(input).unwrap().id;
    core.scan_storage(&sid).await.unwrap();
    core
}

async fn ask(core: &Arc<Core>, tool: &str, args: Value) -> Value {
    core.ask(tool, args).await.unwrap().data
}

fn names(found: &Value) -> Vec<&str> {
    found["items"].as_array().unwrap().iter().map(|m| m["file_name"].as_str().unwrap()).collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn finds_material_by_day_and_name() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = library(data.path(), photos.path()).await;

    let status = ask(&core, "get_status", json!({})).await;
    assert_eq!((&status["photos"], &status["access"]), (&json!(5), &json!("read-only")));
    assert_eq!(status["oldest"], "2025-01-01T12:00:00");

    let days = ask(&core, "list_days", json!({ "from": "2026-10" })).await;
    let day = |date: &str, photos: i64| json!({ "date": date, "photos": photos, "videos": 0, "favorites": 0 });
    assert_eq!(days, json!({ "counted_by": "day", "list": [day("2026-10-03", 2), day("2026-10-31", 1)] }));
    let months = ask(&core, "list_days", json!({})).await;
    assert_eq!(months["counted_by"], "month");
    assert_eq!(months["list"], json!([day("2025-01", 1), day("2026-10", 3)]));

    let search = |args: Value| ask(&core, "search_media", args);
    let october = search(json!({ "from": "2026-10" })).await;
    assert_eq!((names(&october), &october["total"]), (vec!["a.jpg", "b.jpg", "c.jpg"], &json!(3)));
    assert_eq!(names(&search(json!({ "from": "2026-10-03", "include_screenshots": true })).await).len(), 3);
    assert_eq!(names(&search(json!({ "to": "2025" })).await), ["d.jpg"]);
    assert_eq!(names(&search(json!({ "on_day": "10-31" })).await), ["c.jpg"]);
    assert_eq!(names(&search(json!({ "path": "TRIP" })).await), ["a.jpg", "b.jpg"]);
    let page = search(json!({ "from": "2026", "limit": 2, "sort": "newest" })).await;
    assert_eq!((names(&page)[0], &page["next_offset"]), ("c.jpg", &json!(2)));
    let rest = search(json!({ "from": "2026", "limit": 2, "offset": 2 })).await;
    assert_eq!((names(&rest).len(), &rest["next_offset"]), (1, &Value::Null));

    let id = |found: &Value, i: usize| found["items"][i]["id"].as_str().unwrap().to_string();
    let (a, c) = (id(&october, 0), id(&october, 2));
    {
        let store = core.store.lock().unwrap();
        let album = store.create_album("旅行", "").unwrap();
        store.add_to_album(&album.id, &[a.clone(), c.clone()]).unwrap();
        store.update_tags(&[a.clone()], &["海边".into()], &[]).unwrap();
        store.set_rating(&[a.clone()], 5).unwrap();
    }
    assert_eq!(names(&search(json!({ "album": "旅行" })).await), ["a.jpg", "c.jpg"]);
    assert_eq!(names(&search(json!({ "album": "旅行", "min_rating": 4, "tag": "海边" })).await), ["a.jpg"]);
    let known = ask(&core, "find_names", json!({ "text": "旅" })).await;
    assert_eq!((known["albums"][0]["count"].as_i64(), known["tags"].as_array().unwrap().len()), (Some(2), 0));

    // A mistake must not turn into "everything".
    for wrong in [
        json!({ "form": "2026-10" }),
        json!({ "from": "last week" }),
        json!({ "from": "2026-10", "to": "2026-09" }),
        json!({ "type": "movie" }),
        json!({ "album": "Rom" }),
        json!({ "on_day": "13-40" }),
        json!({ "min_rating": 9 }),
        json!({ "limit": 5000 }),
        json!(["2026"]),
    ] {
        assert!(core.ask("search_media", wrong.clone()).await.is_err(), "{wrong}");
    }
    assert!(core.ask("storages.list", json!({})).await.is_err(), "only the listed tools");

    let details = ask(&core, "get_media", json!({ "ids": [c, a, "nope"] })).await;
    assert_eq!((names(&details), &details["not_found"]), (vec!["c.jpg", "a.jpg"], &json!(["nope"])));
    let path = details["items"][1]["path"].as_str().unwrap();
    assert!(Path::new(path).is_file(), "{path}");
    assert_eq!(details["items"][1]["tags"], json!(["海边"]));

    // Deleted photos are gone here too.
    core.store.lock().unwrap().mark_media_deleted(&[c.clone()]).unwrap();
    assert!(core.ask("get_media", json!({ "ids": [c] })).await.is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn people_and_places_only_when_shared() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = library(data.path(), photos.path()).await;
    let id = ask(&core, "search_media", json!({})).await["items"][0]["id"].as_str().unwrap().to_string();
    {
        let store = core.store.lock().unwrap();
        store.set_media_gps(&[id.clone()], Some(31.2), Some(121.5)).unwrap();
        let person = store.create_person("奶奶", None).unwrap();
        store.insert_face("f1", &id, Some(&person.id), [0.1, 0.1, 0.2, 0.2], 0.9, &[0.5; 4], None, None).unwrap();
    }
    let all = async || {
        let details = ask(&core, "get_media", json!({ "ids": [id] })).await;
        let known = ask(&core, "find_names", json!({})).await;
        format!("{details}{known}")
    };
    let hidden = all().await;
    assert!(!hidden.contains("奶奶") && !hidden.contains("121.5"), "{hidden}");
    assert!(core.ask("search_media", json!({ "person": "奶奶" })).await.is_err());

    core.ai_set(AiChange { share_details: Some(true), ..Default::default() }).await.unwrap();
    let shown = all().await;
    assert!(shown.contains("奶奶") && shown.contains("121.5"), "{shown}");
    assert_eq!(ask(&core, "search_media", json!({ "person": "奶奶" })).await["total"], 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn previews_and_showing_a_choice() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = library(data.path(), photos.path()).await;
    let found = ask(&core, "search_media", json!({ "from": "2026" })).await;
    let ids: Vec<&str> = found["items"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();

    let sheet = core.ask("preview_media", json!({ "ids": ids })).await.unwrap();
    assert_eq!((names(&sheet.data).len(), sheet.images.len()), (3, 1));
    assert_eq!(sheet.data["items"][2]["number"], "3");
    assert!(image::load_from_memory(&sheet.images[0]).unwrap().width() > 900);
    let single = core.ask("preview_media", json!({ "ids": [ids[0]] })).await.unwrap();
    assert_eq!(image::load_from_memory(&single.images[0]).unwrap().width(), 640);

    let mut events = core.subscribe();
    assert_eq!(ask(&core, "show_in_app", json!({ "ids": [ids[1], "nope"] })).await, json!({ "shown": 1, "not_found": 1 }));
    let shown = loop {
        if let Event::ShowPhotos { ids } = events.recv().await.unwrap() {
            break ids;
        }
    };
    assert_eq!(shown, [ids[1]]);
}

#[tokio::test(flavor = "multi_thread")]
async fn only_with_the_token_and_only_while_on() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = library(data.path(), photos.path()).await;
    let file = data.path().join("ai-access.json");
    assert!(!core.ai_status().unwrap().running && !file.exists(), "off by default");

    let status = core.ai_set(AiChange { enabled: Some(true), ..Default::default() }).await.unwrap();
    let access: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
    let (url, token) = (access["url"].as_str().unwrap(), access["token"].as_str().unwrap());
    assert_eq!(status.url.as_deref(), Some(url));
    let http = Client::builder().no_proxy().timeout(Duration::from_secs(20)).build().unwrap();
    let tools = format!("{url}/v1/tools");

    assert_eq!(http.get(&tools).send().await.unwrap().status(), StatusCode::UNAUTHORIZED);
    assert_eq!(http.get(&tools).bearer_auth("wrong").send().await.unwrap().status(), StatusCode::UNAUTHORIZED);
    // A website whose name was pointed at this computer.
    let rebound = http.get(&tools).bearer_auth(token).header("host", "evil.example:8689").send().await.unwrap();
    assert_eq!(rebound.status(), StatusCode::FORBIDDEN);
    assert_eq!(core.ai_status().unwrap().last_used, None);

    let list: Value = http.get(&tools).bearer_auth(token).send().await.unwrap().json().await.unwrap();
    assert_eq!(list["tools"].as_array().unwrap().len(), 18);
    let call = |tool: &str, body: &str| http.post(format!("{tools}/{tool}")).bearer_auth(token).body(body.to_string()).send();
    let found: Value = call("search_media", r#"{"from":"2026-10"}"#).await.unwrap().json().await.unwrap();
    assert_eq!(found["data"]["total"], 3);
    let wrong = call("search_media", r#"{"when":"2026-10"}"#).await.unwrap();
    assert_eq!(wrong.status(), StatusCode::BAD_REQUEST);
    assert!(wrong.text().await.unwrap().contains("when"));
    assert_eq!(call("settings.get", "").await.unwrap().status(), StatusCode::BAD_REQUEST);
    for tool in ["get_status", "find_names", "list_days"] {
        assert!(!call(tool, "").await.unwrap().text().await.unwrap().contains("hush"), "{tool}");
    }
    assert!(core.ai_status().unwrap().last_used.is_some());

    // Off: refused on connections that are still open, too.
    core.ai_set(AiChange { enabled: Some(false), ..Default::default() }).await.unwrap();
    assert!(!file.exists());
    assert!(!call("get_status", "").await.is_ok_and(|r| r.status().is_success()));
}

fn files_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> =
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

#[tokio::test(flavor = "multi_thread")]
async fn adds_only_what_the_user_allows() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (out, elsewhere) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = library(data.path(), photos.path()).await;
    let found = ask(&core, "search_media", json!({ "from": "2026-10" })).await;
    let ids: Vec<&str> = found["items"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
    picture(&elsewhere.path().join("new/vlog.jpg"), 21, "2026-11-05");
    std::fs::write(elsewhere.path().join("new/notes.txt"), "no").unwrap();
    let import = json!({ "paths": [elsewhere.path().join("new"), photos.path().join("c.jpg")], "album": "Vlog", "tags": ["cut"] });

    for (tool, args) in [
        ("export_media", json!({ "ids": ids })),
        ("import_media", import.clone()),
        ("organize_media", json!({ "ids": ids, "favorite": true })),
        ("cancel_job", json!({ "job_id": "x" })),
    ] {
        let refused = core.ask(tool, args).await.unwrap_err().to_string();
        assert!(refused.contains("can only look"), "{tool}: {refused}");
    }
    let export_dir = Some(out.path().to_string_lossy().into_owned());
    core.ai_set(AiChange { allow_changes: Some(true), export_dir, ..Default::default() }).await.unwrap();

    // Every export has its own folder inside the one the user chose.
    let args = json!({ "ids": [ids[2], ids[0]], "folder": "../Trip", "numbered": true });
    let export = ask(&core, "export_media", args.clone()).await;
    assert_eq!((&export["status"], &export["files"]), (&json!("completed"), &json!(2)), "{export}");
    assert_eq!(files_in(&out.path().join("_Trip")), ["001_c.jpg", "002_a.jpg"]);
    let again = ask(&core, "export_media", args).await;
    assert!(again["folder"].as_str().unwrap().ends_with("_Trip (2)"), "{again}");

    // Without a folder the user has chosen, nothing is imported.
    assert!(core.ask("import_media", import.clone()).await.unwrap_err().to_string().contains("not chosen"));
    let import_dir = Some(photos.path().to_string_lossy().into_owned());
    core.ai_set(AiChange { import_dir, ..Default::default() }).await.unwrap();
    let imported = ask(&core, "import_media", import.clone()).await;
    assert_eq!((&imported["added"], &imported["already_there"]), (&json!(1), &json!(1)), "{imported}");
    assert_eq!(imported["media_ids"].as_array().unwrap().len(), 2);
    assert!(photos.path().join("2026/2026-11/vlog.jpg").is_file());
    assert!(elsewhere.path().join("new/vlog.jpg").is_file(), "the original stays");
    let repeated = ask(&core, "import_media", import).await;
    assert_eq!((&repeated["added"], &repeated["already_there"]), (&json!(0), &json!(2)));
    let album = ask(&core, "search_media", json!({ "album": "vlog", "tag": "cut" })).await;
    assert_eq!(names(&album), ["c.jpg", "vlog.jpg"]);
    assert_eq!(core.store.lock().unwrap().list_albums().unwrap().len(), 1);

    // Stars the user has given stay.
    core.store.lock().unwrap().set_rating(&[ids[0].to_string()], 2).unwrap();
    let done = ask(&core, "organize_media", json!({ "ids": ids, "rating": 5, "favorite": true })).await;
    assert_eq!((&done["rated"], &done["kept_own_rating"]), (&json!(2), &json!(1)));
    let rating = |i: usize| core.store.lock().unwrap().get_media(ids[i]).unwrap().rating;
    assert_eq!((rating(0), rating(1)), (2, 5));
    assert!(core.ask("organize_media", json!({ "ids": ids, "favorite": false })).await.is_err());
}

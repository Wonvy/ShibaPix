//! From photos to a finished video: by one click, by an assistant, and what must not get lost.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{Value, json};
use shibapix_core::vlog::{Plan, Shot};
use shibapix_core::{AiChange, Core, Event};
use shibapix_store::{Job, NewStorage, StorageKind};

/// Different motifs, so that they do not count as doubles.
fn picture(path: &Path, motif: u32, time: &str) {
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    let mut state = motif.wrapping_mul(2_654_435_761) | 1;
    let blocks: Vec<u8> = (0..64)
        .map(|_| {
            state = state.wrapping_mul(1_664_525).wrapping_add(1_013_904_223);
            40 + (state >> 24) as u8 % 180
        })
        .collect();
    let shade = |x: u32, y: u32| blocks[(y * 8 / 768 * 8 + x * 8 / 1024) as usize];
    image::RgbImage::from_fn(1024, 768, |x, y| image::Rgb([shade(x, y), 90, 255 - shade(x, y)])).save(path).unwrap();
    let at = chrono::NaiveDateTime::parse_from_str(time, "%Y-%m-%d %H:%M").unwrap();
    let at = at.and_local_timezone(chrono::Local).unwrap();
    std::fs::File::options().write(true).open(path).unwrap().set_modified(at.into()).unwrap();
}

async fn library(data: &Path, root: &Path) -> Arc<Core> {
    for i in 0..8 {
        picture(&root.join(format!("trip{i}.png")), i, &format!("2026-10-03 {}:15", 10 + i));
    }
    // The same motif again a moment later.
    picture(&root.join("trip3b.png"), 3, "2026-10-03 13:16");
    for i in 0..2 {
        picture(&root.join(format!("home{i}.png")), 20 + i, &format!("2026-11-20 0{}:00", 8 + i));
    }
    let core = Core::open(data.into()).unwrap();
    let input = NewStorage {
        name: "p".into(),
        kind: StorageKind::Local,
        root_path: root.to_string_lossy().into(),
        config: json!({}),
    };
    let sid = core.store.lock().unwrap().add_storage(input).unwrap().id;
    core.scan_storage(&sid).await.unwrap();
    core
}

async fn finished(core: &Arc<Core>, id: &str) -> Job {
    for _ in 0..1_200 {
        let job = core.reader.lock().unwrap().get_job(id).unwrap();
        if !matches!(job.status.as_str(), "pending" | "running") {
            return job;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    panic!("the job does not end");
}

fn files_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<_> =
        std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
    names.sort();
    names
}

/// Whether this computer can make videos at all.
fn can_write() -> bool {
    cfg!(windows) || shibapix_media::resolve_binary(None, "ffmpeg").is_some()
}

#[tokio::test(flavor = "multi_thread")]
async fn one_click_makes_a_draft_and_a_video() {
    let (data, photos, out) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = library(data.path(), photos.path()).await;

    let events = core.rpc("vlog.events", json!({})).await.unwrap();
    assert_eq!(events.as_array().unwrap().len(), 1, "two photos are no event");
    assert_eq!((&events[0]["photos"], events[0]["covers"].as_array().unwrap().len()), (&json!(9), 4));

    let wish = json!({ "from": events[0]["from"], "to": events[0]["to"], "title": "Trip: day 1/3", "target_s": 10 });
    let mut told = core.subscribe();
    let draft = core.rpc("vlog.suggest", wish).await.unwrap();
    assert!(std::iter::from_fn(|| told.try_recv().ok()).any(|e| matches!(e, Event::VlogsChanged)));
    let shots = draft["plan"]["shots"].as_array().unwrap().clone();
    assert!((3..=5).contains(&shots.len()) && draft["duration_ms"].as_i64().unwrap() <= 12_000, "{draft}");
    assert_eq!(draft["media"].as_object().unwrap().len(), shots.len());

    // All that was chosen by hand is used, whatever a rule thinks of it.
    let store = core.reader.lock().unwrap().list_media(&Default::default()).unwrap();
    let all: Vec<String> = store.iter().map(|m| m.id.clone()).collect();
    let whole = core.rpc("vlog.suggest", json!({ "ids": all })).await.unwrap();
    assert_eq!(whole["plan"]["shots"].as_array().unwrap().len(), 11);
    core.rpc("vlog.delete", json!({ "id": whole["id"] })).await.unwrap();
    assert_eq!(core.rpc("vlog.list", json!({})).await.unwrap().as_array().unwrap().len(), 1);

    // Shorter, and one photo leaves the library meanwhile.
    let mut plan = draft["plan"].clone();
    plan["quality"] = json!("720p");
    plan["shots"] = json!(shots[..3].iter().map(|s| {
        let mut s = s.clone();
        s["length_ms"] = json!(800);
        s
    }).collect::<Vec<_>>());
    let save = |version: i64, plan: Value| core.rpc("vlog.save", json!({ "id": draft["id"], "version": version, "plan": plan }));
    assert_eq!(save(1, plan.clone()).await.unwrap()["version"], 2);
    let late = save(1, plan.clone()).await.unwrap_err().to_string();
    assert!(late.contains("changed meanwhile"), "{late}");
    let still = core.rpc("vlog.still", json!({ "plan": plan, "shot": 1 })).await.unwrap();
    assert!(still.as_str().unwrap().starts_with("data:image/jpeg;base64,"));

    let gone = plan["shots"][2]["media_id"].as_str().unwrap();
    std::fs::remove_file(core.reader.lock().unwrap().get_media(gone).unwrap().abs_path).unwrap();
    if !can_write() {
        return;
    }
    let start = || core.rpc("vlog.render", json!({ "id": draft["id"], "dir": out.path() }));
    let job = finished(&core, start().await.unwrap()["id"].as_str().unwrap()).await;
    assert_eq!(job.status, "completed", "{:?}", job.error);
    assert_eq!(job.params["result"]["problems"].as_array().unwrap().len(), 1, "says what is missing");
    assert_eq!(files_in(out.path()), ["Vlog Trip day 1 3.mp4"]);
    let made = core.rpc("vlog.get", json!({ "id": draft["id"] })).await.unwrap()["output_path"].clone();
    assert_eq!(made, json!(out.path().join("Vlog Trip day 1 3.mp4")));
    if let Some(facts) = shibapix_media::video::system_facts(Path::new(made.as_str().unwrap())) {
        assert_eq!((facts.width, facts.height), (1280, 720));
        assert!((1_200..1_500).contains(&facts.duration_ms), "{}", facts.duration_ms);
    }

    // Again: a new file. Stopped: none, not even a part of one.
    let job = finished(&core, start().await.unwrap()["id"].as_str().unwrap()).await;
    assert_eq!(job.status, "completed");
    assert_eq!(files_in(out.path()), ["Vlog Trip day 1 3 (2).mp4", "Vlog Trip day 1 3.mp4"]);
    plan["shots"][0]["length_ms"] = json!(60_000);
    save(2, plan).await.unwrap();
    let id = start().await.unwrap()["id"].as_str().unwrap().to_string();
    while files_in(out.path()).len() < 3 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(core.cancel_job(&id).unwrap());
    assert_eq!(finished(&core, &id).await.status, "cancelled");
    assert_eq!(files_in(out.path()).len(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_assistant_makes_a_vlog_if_allowed() {
    let (data, photos, out) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = library(data.path(), photos.path()).await;
    let ask = async |tool: &str, args: Value| core.ask(tool, args).await.map(|a| a.data).map_err(|e| e.to_string());

    let events = ask("group_events", json!({ "from": "2026" })).await.unwrap();
    assert_eq!((&events["total"], &events["events"][0]["photos"]), (&json!(1), &json!(9)));
    let (start, end) = (&events["events"][0]["start"], &events["events"][0]["end"]);
    assert_eq!((start, end), (&json!("2026-10-03T10:15:00"), &json!("2026-10-03T17:15:00")));
    assert_eq!(ask("group_events", json!({ "min_items": 1 })).await.unwrap()["total"], 2);

    let best = ask("pick_best", json!({ "from": start, "to": end, "count": 20 })).await.unwrap();
    let ids: Vec<&str> = best["items"].as_array().unwrap().iter().map(|m| m["id"].as_str().unwrap()).collect();
    assert_eq!((&best["picked_from"], ids.len()), (&json!(9), 8), "without the double");
    assert!(ask("pick_best", json!({})).await.is_err());
    assert!(ask("pick_best", json!({ "from": "2026-10-03T25:00" })).await.is_err());
    assert!(ask("pick_best", json!({ "from": "2026", "person": "Ann" })).await.is_err());

    let shots = json!([{ "id": ids[0], "length_s": 1, "caption": "早上" }, { "id": ids[1], "length_s": 1.5 }]);
    let plan = json!({ "title": "京都", "shots": shots, "quality": "720p" });
    assert!(ask("save_vlog", plan.clone()).await.unwrap_err().contains("only look"));
    core.ai_set(AiChange {
        allow_changes: Some(true),
        export_dir: Some(out.path().to_string_lossy().into()),
        ..Default::default()
    })
    .await
    .unwrap();
    let draft = ask("save_vlog", plan).await.unwrap();
    let id = draft["vlog_id"].as_str().unwrap();
    assert_eq!((&draft["version"], &draft["duration_s"]), (&json!(1), &json!(2.166)));

    // Only what is given changes, and only if nobody was faster.
    assert!(ask("save_vlog", json!({ "vlog_id": id, "title": "x" })).await.unwrap_err().contains("version"));
    let second = ask("save_vlog", json!({ "vlog_id": id, "version": 1, "aspect": "9:16" })).await.unwrap();
    assert_eq!((&second["title"], &second["aspect"], second["shots"].as_array().unwrap().len()), (&json!("京都"), &json!("9:16"), 2));
    assert!(ask("save_vlog", json!({ "vlog_id": id, "version": 1, "title": "x" })).await.unwrap_err().contains("changed meanwhile"));
    for wrong in [
        json!({ "shots": [{ "id": "nope" }] }),
        json!({ "shots": [{ "id": ids[0], "length_s": 99 }] }),
        json!({ "shots": [] }),
        json!({ "shots": shots, "music": "\\\\server\\a.mp3" }),
        json!({ "shots": shots, "music": photos.path().join("none.mp3") }),
        json!({ "title": "no shots" }),
    ] {
        assert!(ask("save_vlog", wrong.clone()).await.is_err(), "{wrong}");
    }

    let look = core.ask("get_vlog", json!({ "vlog_id": id })).await.unwrap();
    assert_eq!((look.images.len(), &look.data["shots"][0]["caption"]), (1, &json!("早上")));
    assert_eq!(ask("get_vlog", json!({})).await.unwrap()["vlogs"][0]["vlog_id"], id);
    if !can_write() {
        return;
    }
    let mut made = ask("render_vlog", json!({ "vlog_id": id })).await.unwrap();
    while made["status"] == "running" || made["status"] == "pending" {
        made = ask("get_job", json!({ "job_id": made["job_id"] })).await.unwrap();
    }
    assert_eq!((&made["status"], &made["kind"]), (&json!("completed"), &json!("vlog")), "{made}");
    assert_eq!(made["path"], json!(out.path().join("Vlog 京都.mp4")));
    let jobs = core.rpc("jobs.list", json!({})).await.unwrap();
    assert!(jobs[0]["params"].get("plan").is_none() && jobs[0]["params"]["vlog_id"] == id);
}

#[tokio::test(flavor = "multi_thread")]
async fn drafts_survive_a_restart_and_missing_photos() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let id = {
        let core = library(data.path(), photos.path()).await;
        let shot = Shot { media_id: "deleted".into(), start_ms: 0, length_ms: 3_000, caption: String::new(), sound: true, transition: None };
        core.save_vlog(None, Plan { title: "kept".into(), shots: vec![shot], ..Default::default() }).unwrap().id
    };
    let core = Core::open(data.path().into()).unwrap();
    assert_eq!(core.get_vlog(&id).unwrap().plan.title, "kept");
    let error = core.start_vlog(&id, None).unwrap_err().to_string();
    assert!(error.contains("no longer in the library"), "{error}");
    assert!(core.rpc("jobs.list", json!({})).await.unwrap().as_array().unwrap().is_empty());
}

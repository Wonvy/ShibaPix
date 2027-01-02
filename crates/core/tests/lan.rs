//! Phone access: what an authorised phone can read, and that nothing else gets through.

use std::net::Ipv4Addr;

use reqwest::{Client, StatusCode, redirect::Policy};
use serde_json::json;
use shibapix_core::Core;
use shibapix_store::{NewStorage, StorageKind};

#[tokio::test(flavor = "multi_thread")]
async fn phones_need_the_key_and_can_only_look_and_mark() {
    let (data, photos) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let file = photos.path().join("合影 1.jpg");
    image::RgbImage::from_fn(800, 600, |x, y| image::Rgb([x as u8, y as u8, 90])).save(&file).unwrap();
    let original = std::fs::read(&file).unwrap();

    let core = Core::open(data.path().into()).unwrap();
    let input = NewStorage {
        name: "p".into(),
        kind: StorageKind::Local,
        root_path: photos.path().to_string_lossy().into(),
        config: json!({}),
    };
    let sid = core.store.lock().unwrap().add_storage(input).unwrap().id;
    core.scan_storage(&sid).await.unwrap();

    assert!(!core.lan_status().unwrap().running, "off by default");
    let status = core.lan_start_on(Ipv4Addr::LOCALHOST).await.unwrap();
    assert!(status.running);
    let Some(address) = status.addresses.first() else {
        return; // a machine without a network
    };
    let link = address.url.replace(&address.ip, "127.0.0.1");
    let (base, key) = link.split_once("/?k=").unwrap();
    let http = Client::builder().redirect(Policy::none()).no_proxy().build().unwrap();
    let cookie = format!("a=b; shibapix={key}");
    let get = |path: &str| http.get(format!("{base}{path}")).header("cookie", &cookie);

    // Without the key, with a wrong one, or with the key anywhere but on the start page: nothing.
    for path in ["/", "/?k=wrong", "/api/library", "/api/albums", "/api/geo", "/lan_map.js", "/map/amap_dark/1/0/0"] {
        assert_eq!(http.get(format!("{base}{path}")).send().await.unwrap().status(), StatusCode::UNAUTHORIZED);
    }
    let on_api = http.get(format!("{base}/api/library?k={key}")).send().await.unwrap();
    assert_eq!(on_api.status(), StatusCode::UNAUTHORIZED);

    // The QR code's link is swapped for a cookie.
    let first = http.get(&link).send().await.unwrap();
    assert_eq!(first.status(), StatusCode::SEE_OTHER);
    assert_eq!(first.headers()["location"], "/");
    let set = first.headers()["set-cookie"].to_str().unwrap().to_string();
    assert!(set.contains(key) && set.contains("HttpOnly"));
    assert!(get("/").send().await.unwrap().text().await.unwrap().contains("ShibaPix"));
    assert_eq!(core.lan_status().unwrap().devices, 1);

    let rows: Vec<Vec<serde_json::Value>> =
        serde_json::from_str(&get("/api/library?show=image").send().await.unwrap().text().await.unwrap()).unwrap();
    assert_eq!(rows.len(), 1);
    let id = rows[0][0].as_str().unwrap().to_string();
    let videos = get("/api/library?show=video").send().await.unwrap().text().await.unwrap();
    assert_eq!(videos, "[]");

    let thumb = get(&format!("/thumb/{id}?size=sm")).send().await.unwrap();
    assert_eq!((thumb.status(), &thumb.headers()["content-type"]), (StatusCode::OK, &"image/jpeg".parse().unwrap()));

    let part = get(&format!("/media/{id}")).header("range", "bytes=2-5").send().await.unwrap();
    assert_eq!(part.status(), StatusCode::PARTIAL_CONTENT);
    assert_eq!(part.bytes().await.unwrap(), original[2..6]);

    let saved = get(&format!("/download/{id}")).send().await.unwrap();
    assert_eq!(saved.headers()["content-disposition"], "attachment; filename*=UTF-8''%E5%90%88%E5%BD%B1%201.jpg");
    assert_eq!(saved.bytes().await.unwrap(), original);

    for path in ["/thumb/..%2F..%2Fshibapix", "/media/..%2Fshibapix.db", "/media/nope", "/shibapix.db"] {
        assert_eq!(get(path).send().await.unwrap().status(), StatusCode::NOT_FOUND, "{path}");
    }
    let delete = http.delete(format!("{base}/media/{id}")).header("cookie", &cookie).send().await.unwrap();
    assert_eq!(delete.status(), StatusCode::METHOD_NOT_ALLOWED);

    // Hearts and stars, and only from the own page.
    let mark = |query: &str, header: &str| {
        http.post(format!("{base}/mark?{query}")).header("cookie", &cookie).header(header, "1").send()
    };
    let query = format!("id={id}&favorite=true&rating=4");
    assert_eq!(mark(&query, "x-other").await.unwrap().status(), StatusCode::FORBIDDEN);
    assert_eq!(mark(&query, "x-shibapix").await.unwrap().status(), StatusCode::NO_CONTENT);
    let marked = core.reader.lock().unwrap().get_media(&id).unwrap();
    assert_eq!((marked.is_favorite, marked.rating), (true, 4));
    assert_eq!(mark("id=nope&rating=1", "x-shibapix").await.unwrap().status(), StatusCode::NOT_FOUND);
    assert_ne!(get(&format!("/live/{id}")).send().await.unwrap().status(), StatusCode::OK, "has no clip");

    // Footprint map script, geotagged points API, and cached map tile proxy.
    let map_js = get("/lan_map.js").send().await.unwrap();
    assert_eq!(map_js.status(), StatusCode::OK);
    assert!(map_js.text().await.unwrap().contains("createShibaLanMap"));

    let empty_geo: Vec<serde_json::Value> =
        serde_json::from_str(&get("/api/geo").send().await.unwrap().text().await.unwrap()).unwrap();
    assert!(empty_geo.is_empty(), "photo has no GPS yet");

    {
        let store = core.store.lock().unwrap();
        store.set_media_gps(&[id.clone()], Some(31.2397), Some(121.4908)).unwrap();
        store
            .apply_locations(&[(id.clone(), "中国 · 上海市 | Shanghai, China".into())])
            .unwrap();
    }
    let geo_rows: Vec<Vec<serde_json::Value>> =
        serde_json::from_str(&get("/api/geo").send().await.unwrap().text().await.unwrap()).unwrap();
    assert_eq!(geo_rows.len(), 1);
    assert_eq!(geo_rows[0][0].as_str().unwrap(), id);
    assert!((geo_rows[0][4].as_f64().unwrap() - 31.2397).abs() < 1e-4);
    assert!((geo_rows[0][5].as_f64().unwrap() - 121.4908).abs() < 1e-4);
    assert_eq!(geo_rows[0][9].as_i64().unwrap(), 1, "favorite flag preserved");

    // Seed a cached tile on disk and verify `/map/{provider}/{z}/{x}/{y}` serves it safely offline.
    let cached_tile = core.cache_dir().join("map/amap_dark/1/0/0.png");
    std::fs::create_dir_all(cached_tile.parent().unwrap()).unwrap();
    let fake_png = b"\x89PNG\r\n\x1a\nlan-test-tile";
    std::fs::write(&cached_tile, fake_png).unwrap();
    let tile_resp = get("/map/amap_dark/1/0/0").send().await.unwrap();
    assert_eq!(tile_resp.status(), StatusCode::OK);
    assert_eq!(tile_resp.headers()["content-type"], "image/png");
    assert_eq!(tile_resp.bytes().await.unwrap().as_ref(), fake_png);
    assert_eq!(get("/map/unknown_provider/1/0/0").send().await.unwrap().status(), StatusCode::NOT_FOUND);
    assert_eq!(get("/map/amap_dark/25/0/0").send().await.unwrap().status(), StatusCode::NOT_FOUND);

    // Stopping cuts off devices at once, and the old code never works again.
    core.lan_stop();
    if let Ok(r) = get("/api/library").send().await {
        assert_eq!(r.status(), StatusCode::UNAUTHORIZED);
    }
    let again = core.lan_start_on(Ipv4Addr::LOCALHOST).await.unwrap();
    assert!(!again.addresses[0].url.contains(key));
}

#[tokio::test(flavor = "multi_thread")]
async fn password_sign_in_and_import() {
    let (data, inbox) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let core = Core::open(data.path().into()).unwrap();
    let status = core.lan_start_on(Ipv4Addr::LOCALHOST).await.unwrap();
    let Some(address) = status.addresses.first() else {
        return;
    };
    let base = address.login_url.replace(&address.ip, "127.0.0.1");
    let http = Client::builder().redirect(Policy::none()).no_proxy().build().unwrap();
    let login = |password: &'static str| {
        http.post(format!("{base}/login")).header("x-shibapix", "1").body(password).send()
    };

    // No password set: the QR code is the only way in.
    assert_eq!(login("").await.unwrap().status(), StatusCode::NOT_FOUND);
    assert!(http.get(&base).send().await.unwrap().text().await.unwrap().contains(r#"data-mode="scan""#));

    assert!(core.lan_set_password("12345").is_err(), "too short");
    core.lan_set_password("柴犬 secret").unwrap();
    let stored = core.reader.lock().unwrap().get_settings().unwrap()["lan_password"].to_string();
    assert!(!stored.contains("secret"), "only a hash is kept");
    assert!(http.get(&base).send().await.unwrap().text().await.unwrap().contains(r#"data-mode="login""#));

    let plain = http.post(format!("{base}/login")).body("柴犬 secret").send().await.unwrap();
    assert_eq!(plain.status(), StatusCode::FORBIDDEN, "not from the own page");
    assert_eq!(login("wrong").await.unwrap().status(), StatusCode::UNAUTHORIZED);
    let ok = login("柴犬 secret").await.unwrap();
    assert_eq!(ok.status(), StatusCode::NO_CONTENT);
    let cookie = ok.headers()["set-cookie"].to_str().unwrap().split(';').next().unwrap().to_string();

    let send = |name: &str, bytes: Vec<u8>| {
        http.post(format!("{base}/upload"))
            .query(&[("name", name), ("modified", "1600000000000")])
            .header("x-shibapix", "1")
            .header("cookie", &cookie)
            .body(bytes)
            .send()
    };
    let mut picture = std::io::Cursor::new(Vec::new());
    image::RgbImage::from_pixel(64, 48, image::Rgb([200, 40, 70]))
        .write_to(&mut picture, image::ImageFormat::Jpeg)
        .unwrap();
    let picture = picture.into_inner();
    let mut other = picture.clone();
    other.push(0);

    // Off until allowed, then into the chosen folder only.
    assert_eq!(send("a.jpg", picture.clone()).await.unwrap().status(), StatusCode::FORBIDDEN);
    assert!(core.lan_set_upload(true, None).is_err(), "needs a folder");
    core.lan_set_upload(true, Some(&inbox.path().to_string_lossy())).unwrap();
    assert_eq!(core.reader.lock().unwrap().list_storages().unwrap().len(), 1, "the folder joined the library");
    core.lan_set_upload(true, None).unwrap();
    assert_eq!(core.reader.lock().unwrap().list_storages().unwrap().len(), 1, "but only once");

    let anonymous = http.post(format!("{base}/upload?name=x.jpg")).header("x-shibapix", "1").body("x").send().await;
    assert!(anonymous.is_err() || anonymous.unwrap().status() == StatusCode::UNAUTHORIZED);
    let no_header = http.post(format!("{base}/upload?name=x.jpg")).header("cookie", &cookie).body("x").send().await;
    assert_eq!(no_header.unwrap().status(), StatusCode::FORBIDDEN);
    assert_eq!(send("tool.exe", b"MZ".to_vec()).await.unwrap().status(), StatusCode::UNSUPPORTED_MEDIA_TYPE);

    let outcome = async |name: &str, bytes: Vec<u8>| send(name, bytes).await.unwrap().text().await.unwrap();
    assert!(outcome("../合影.jpg", picture.clone()).await.contains("saved"));
    assert!(outcome("合影.jpg", picture.clone()).await.contains("exists"), "importing again adds nothing");
    assert!(outcome("合影.jpg", other.clone()).await.contains("saved"));
    let mut files: Vec<String> = std::fs::read_dir(inbox.path())
        .unwrap()
        .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    files.sort();
    assert_eq!(files, ["合影 (2).jpg", "合影.jpg"], "no overwriting, nothing left over");
    assert_eq!(std::fs::read(inbox.path().join("合影.jpg")).unwrap(), picture);

    // Sorted by month: what is already there is still recognised, new pictures go into folders.
    core.lan_set_upload_by_month(true).unwrap();
    assert!(outcome("合影.jpg", picture.clone()).await.contains("exists"));
    other.push(1);
    assert!(outcome("new.jpg", other.clone()).await.contains("saved"));
    assert!(outcome("new.jpg", other.clone()).await.contains("exists"));
    assert!(inbox.path().join("2020/2020-09/new.jpg").is_file());

    // The library picks them up by itself, dated like on the phone.
    let mut items = Vec::new();
    for _ in 0..60 {
        items = core.reader.lock().unwrap().list_media(&Default::default()).unwrap();
        if items.len() == 3 && items.iter().all(|m| m.width == 64) {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
    }
    assert_eq!(items.len(), 3);
    assert!(items.iter().all(|m| m.taken_at == 1_600_000_000));

    // A new password signs everybody out; guessing is stopped after a few tries.
    core.lan_set_password("another one").unwrap();
    let old = http.get(format!("{base}/api/info")).header("cookie", &cookie).send().await.unwrap();
    assert_eq!(old.status(), StatusCode::UNAUTHORIZED);
    for _ in 0..5 {
        assert_eq!(login("wrong").await.unwrap().status(), StatusCode::UNAUTHORIZED);
    }
    assert_eq!(login("another one").await.unwrap().status(), StatusCode::TOO_MANY_REQUESTS);
}

//! Naming pets, from the first photo to a restored backup. The finds are made up: no models needed.

use std::sync::Arc;

use serde_json::{Value, json};
use shibapix_core::Core;
use shibapix_store::{NewSighting, NewStorage, StorageKind};

fn dog(id: u8, look: [f32; 2]) -> NewSighting {
    let len = look[0].hypot(look[1]);
    NewSighting {
        id: uuid::Uuid::from_bytes([id; 16]).to_string(),
        species: "dog".into(),
        bbox: [0.25, 0.25, 0.5, 0.5],
        at_ms: None,
        confidence: 0.9,
        embedding: look.map(|v| v / len).to_vec(),
    }
}

fn ids(list: &Value) -> Vec<&str> {
    list.as_array().unwrap().iter().map(|s| s["id"].as_str().unwrap()).collect()
}

async fn ask(core: &Arc<Core>, method: &str, params: Value) -> Value {
    core.rpc(method, params).await.unwrap_or_else(|e| panic!("{method}: {e}"))
}

#[tokio::test(flavor = "multi_thread")]
async fn a_pet_is_named_suggested_confirmed_and_kept() {
    let (data, photos, saved) =
        (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    for i in 1..=4u8 {
        image::RgbImage::from_pixel(80, 60, image::Rgb([i * 40; 3])).save(photos.path().join(format!("{i}.png"))).unwrap();
    }
    let core = Core::open(data.path().into()).unwrap();
    let root_path = photos.path().to_string_lossy().into();
    let input = NewStorage { name: "p".into(), kind: StorageKind::Local, root_path, config: json!({}) };
    let sid = core.store.lock().unwrap().add_storage(input).unwrap().id;
    core.scan_storage(&sid).await.unwrap();
    let media = |n: usize| {
        let store = core.reader.lock().unwrap();
        let all = store.list_media(&Default::default()).unwrap();
        all.into_iter().find(|m| m.file_name == format!("{n}.png")).unwrap()
    };

    assert_eq!(ask(&core, "pets.status", json!({})).await["waiting"], 4);
    assert!(core.rpc("pets.scan", json!({})).await.is_err(), "not without the models");
    let looks = [[1.0, 0.0], [1.0, 0.1], [1.0, 0.4], [0.0, 1.0]];
    for (i, look) in looks.into_iter().enumerate() {
        core.store.lock().unwrap().save_sightings(&media(i + 1).id, &[dog(i as u8 + 1, look)]).unwrap();
    }
    let sighting = |n: u8| dog(n, [1.0, 0.0]).id;

    let rex = ask(&core, "pets.create", json!({ "name": " Rex ", "species": "dog", "sighting_ids": [sighting(1)] })).await;
    assert_eq!((&rex["name"], &rex["photos"]), (&json!("Rex"), &json!(1)));
    let rex = json!({ "pet_id": rex["id"] });
    assert_eq!(ids(&ask(&core, "pets.suggestions", rex.clone()).await), [sighting(2), sighting(3)], "not the other dog");
    ask(&core, "pets.assign", json!({ "sighting_ids": [sighting(2)], "pet_id": rex["pet_id"] })).await;
    ask(&core, "pets.refuse", json!({ "sighting_ids": [sighting(3)], "pet_id": rex["pet_id"] })).await;
    assert!(ids(&ask(&core, "pets.suggestions", rex.clone()).await).is_empty());
    assert_eq!(ids(&ask(&core, "pets.sightings", rex.clone()).await).len(), 2);
    assert_eq!(ids(&ask(&core, "pets.unnamed", json!({ "species": "dog" })).await).len(), 2);
    assert!(core.rpc("pets.create", json!({ "name": "x", "species": "cow", "sighting_ids": [] })).await.is_err());

    // Its picture is cut out again if the cache is gone.
    let crop = core.resolve_pet_crop(&sighting(1)).unwrap();
    std::fs::remove_file(&crop).unwrap();
    assert!(core.resolve_pet_crop(&sighting(1)).unwrap().is_file());
    assert!(core.resolve_pet_crop("../../shibapix").is_err());

    // A backup knows the pets.
    let backup = saved.path().join("b.db");
    shibapix_store::write_backup(&data.path().join("shibapix.db"), &backup, 1, "test").unwrap();
    let store = shibapix_store::Store::open(&backup).unwrap();
    assert_eq!(store.list_pets().unwrap()[0].photos, 2);

    // Turning a photo moves everybody in it, so it has to be looked at again.
    let first = media(1);
    ask(&core, "media.edit", json!({ "id": first.id, "replace": true, "edit": { "rotate": 90 } })).await;
    let status = ask(&core, "pets.status", json!({})).await;
    assert_eq!((&status["waiting"], &status["pets"][0]["photos"]), (&json!(1), &json!(1)));
}

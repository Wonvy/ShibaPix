use shibapix_core::Core;
use shibapix_store::{MediaItem, NewFace, NewStorage, StorageKind};
use tempfile::tempdir;

fn stub_media(id: &str, storage_id: &str) -> MediaItem {
    MediaItem {
        id: id.into(),
        storage_id: storage_id.into(),
        rel_path: format!("{id}.jpg"),
        abs_path: format!("/tmp/{id}.jpg"),
        file_name: format!("{id}.jpg"),
        media_type: "image".into(),
        format: "jpeg".into(),
        mime_type: "image/jpeg".into(),
        size_bytes: 1024,
        width: 800,
        height: 600,
        duration_ms: None,
        taken_at: 1_700_000_000,
        modified_at: 1_700_000_000,
        created_at: 1_700_000_000,
        camera_make: None,
        camera_model: None,
        lens_model: None,
        iso: None,
        aperture: None,
        shutter_speed: None,
        focal_length: None,
        gps_lat: None,
        gps_lon: None,
        video_codec: None,
        audio_codec: None,
        bitrate: None,
        sha256: None,
        dhash: None,
        is_favorite: false,
        rating: 0,
        thumb_ready: false,
        faces_scanned: false,
        compressed_path: None,
        compressed_size: None,
        original_cleaned: false,
    }
}

#[tokio::test]
async fn incremental_face_clustering_and_startup_recovery() {
    let dir = tempdir().unwrap();
    let core = Core::open(dir.path().to_path_buf()).unwrap();
    let storage_id = {
        let store = core.store.lock().unwrap();
        let st = store
            .add_storage(NewStorage {
                name: "Test".into(),
                kind: StorageKind::Local,
                root_path: dir.path().to_string_lossy().into(),
                config: serde_json::json!({}),
            })
            .unwrap();
        store.upsert_media(&stub_media("m1", &st.id)).unwrap();
        store.upsert_media(&stub_media("m2", &st.id)).unwrap();
        store.upsert_media(&stub_media("m3", &st.id)).unwrap();
        st.id
    };
    let _ = storage_id;

    // Batch 1: save two distinct faces and cluster immediately
    {
        let store = core.store.lock().unwrap();
        store
            .save_faces(
                "m1",
                &[
                    NewFace {
                        id: "f1".into(),
                        bbox: [0.1, 0.1, 0.2, 0.2],
                        confidence: 0.95,
                        embedding: vec![1.0, 0.0, 0.0, 0.0],
                        crop_path: None,
                        at_ms: None,
                    },
                    NewFace {
                        id: "f2".into(),
                        bbox: [0.5, 0.1, 0.2, 0.2],
                        confidence: 0.93,
                        embedding: vec![0.0, 1.0, 0.0, 0.0],
                        crop_path: None,
                        at_ms: None,
                    },
                ],
            )
            .unwrap();
        assert_eq!(store.count_unclustered_faces().unwrap(), 2);
    }

    // The work that every start resumes may have grouped them already: only the outcome counts.
    core.cluster_faces(0.58).unwrap();
    {
        let reader = core.reader.lock().unwrap();
        assert_eq!(reader.count_unclustered_faces().unwrap(), 0);
        let persons = reader.list_persons(false).unwrap();
        assert_eq!(persons.len(), 2);
        // Rename f1's person -> Alice; next batch should still pick Person 3 (no duplicate Person 2)
        let f1_person_id = reader
            .list_faces_for_media("m1")
            .unwrap()
            .into_iter()
            .find(|f| f.id == "f1")
            .and_then(|f| f.person_id)
            .expect("f1 should be clustered");
        core.store.lock().unwrap().rename_person(&f1_person_id, "Alice").unwrap();
    }

    // Batch 2: one matching face + one brand-new face
    {
        let store = core.store.lock().unwrap();
        store
            .save_faces(
                "m2",
                &[
                    NewFace {
                        id: "f3".into(),
                        bbox: [0.1, 0.1, 0.2, 0.2],
                        confidence: 0.91,
                        embedding: vec![0.98, 0.15, 0.0, 0.0],
                        crop_path: None,
                        at_ms: None,
                    },
                    NewFace {
                        id: "f4".into(),
                        bbox: [0.5, 0.1, 0.2, 0.2],
                        confidence: 0.90,
                        embedding: vec![0.0, 0.0, 1.0, 0.0],
                        crop_path: None,
                        at_ms: None,
                    },
                ],
            )
            .unwrap();
        assert_eq!(store.count_unclustered_faces().unwrap(), 2);
    }

    core.cluster_faces(0.58).unwrap();
    {
        let reader = core.reader.lock().unwrap();
        assert_eq!(reader.count_unclustered_faces().unwrap(), 0);
        let persons = reader.list_persons(false).unwrap();
        assert_eq!(persons.len(), 3);
        let names: std::collections::HashSet<&str> = persons.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names.len(), 3, "incremental clustering must not create duplicate person names");
        // f3 matched existing named person Alice
        let m2_faces = reader.list_faces_for_media("m2").unwrap();
        let f3 = m2_faces.iter().find(|f| f.id == "f3").unwrap();
        assert_eq!(f3.person_name.as_deref(), Some("Alice"));
    }

    // User manually removes f3 from named person Alice: it must stay unclustered
    // and not count as pending auto-cluster work.
    {
        let store = core.store.lock().unwrap();
        store.assign_face_to_person("f3", None).unwrap();
        assert_eq!(store.count_unclustered_faces().unwrap(), 0);
    }
    assert_eq!(core.cluster_faces(0.58).unwrap(), 0);

    // Simulate an interrupted scan: save a new face on m3 without clustering, then reopen Core.
    {
        let store = core.store.lock().unwrap();
        store
            .save_faces(
                "m3",
                &[NewFace {
                    id: "f5".into(),
                    bbox: [0.2, 0.2, 0.2, 0.2],
                    confidence: 0.92,
                    embedding: vec![0.0, 0.0, 0.0, 1.0],
                    crop_path: None,
                    at_ms: None,
                }],
            )
            .unwrap();
        assert_eq!(store.count_unclustered_faces().unwrap(), 1);
    }
    drop(core);

    let reopened = Core::open(dir.path().to_path_buf()).unwrap();
    // Startup recovery runs asynchronously via heal_unclustered_faces_async.
    let mut healed = false;
    for _ in 0..40 {
        if reopened.reader.lock().unwrap().count_unclustered_faces().unwrap() == 0 {
            healed = true;
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    assert!(healed, "startup recovery should automatically cluster leftover ungrouped faces");
    assert_eq!(reopened.reader.lock().unwrap().list_persons(false).unwrap().len(), 4);
}

#[tokio::test]
async fn one_person_stays_one_when_faces_are_grouped_from_two_places() {
    for _ in 0..5 {
        let dir = tempdir().unwrap();
        let core = Core::open(dir.path().to_path_buf()).unwrap();
        let ids: Vec<String> = (0..40).map(|i| format!("m{i}")).collect();
        {
            let store = core.store.lock().unwrap();
            let root_path = dir.path().to_string_lossy().into();
            let input = NewStorage { name: "Test".into(), kind: StorageKind::Local, root_path, config: serde_json::json!({}) };
            let storage = store.add_storage(input).unwrap();
            for id in &ids {
                store.upsert_media(&stub_media(id, &storage.id)).unwrap();
            }
        }
        std::thread::scope(|s| {
            for half in ids.chunks(20) {
                let core = &core;
                s.spawn(move || {
                    for id in half {
                        let face = NewFace {
                            id: format!("face-{id}"),
                            bbox: [0.1, 0.1, 0.2, 0.2],
                            confidence: 0.9,
                            embedding: vec![1.0, 0.0],
                            crop_path: None,
                            at_ms: None,
                        };
                        core.store.lock().unwrap().save_faces(id, &[face]).unwrap();
                        core.cluster_faces(0.58).unwrap();
                    }
                });
            }
        });
        let persons = core.reader.lock().unwrap().list_persons(true).unwrap();
        assert_eq!(persons.iter().map(|p| p.face_count).collect::<Vec<_>>(), [40]);
    }
}

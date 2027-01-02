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
        location_name: None,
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
        color_palette: None,
        color_buckets: None,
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

#[tokio::test]
async fn person_groups_exclusion_and_recluster_consolidation() {
    let dir = tempdir().unwrap();
    let core = Core::open(dir.path().to_path_buf()).unwrap();
    {
        let store = core.store.lock().unwrap();
        let st = store
            .add_storage(NewStorage {
                name: "Test".into(),
                kind: StorageKind::Local,
                root_path: dir.path().to_string_lossy().into(),
                config: serde_json::json!({}),
            })
            .unwrap();
        for id in ["m1", "m2", "m3", "m4", "m5"] {
            store.upsert_media(&stub_media(id, &st.id)).unwrap();
        }
        // Create two fragmented auto-named persons with similar embeddings + one named person + one excluded person
        let p_alice = store.create_person("Alice", None).unwrap();
        let p_frag = store.create_person("Person 2", None).unwrap();
        let p_bob = store.create_person("Bob", None).unwrap();
        let p_stranger = store.create_person("Person 4", None).unwrap();

        store.insert_face("fa1", "m1", Some(&p_alice.id), [0.1, 0.1, 0.2, 0.2], 0.95, &[1.0, 0.0, 0.0, 0.0], None, None).unwrap();
        // Very close to Alice (sim = 0.99) -> recluster should merge Person 2 into Alice
        store.insert_face("fa2", "m2", Some(&p_frag.id), [0.1, 0.1, 0.2, 0.2], 0.92, &[0.99, 0.14, 0.0, 0.0], None, None).unwrap();
        // Also above threshold with Alice (sim = 0.82), but user explicitly named him Bob -> must NEVER be auto-merged!
        store.insert_face("fb1", "m3", Some(&p_bob.id), [0.1, 0.1, 0.2, 0.2], 0.91, &[0.82, 0.57, 0.0, 0.0], None, None).unwrap();
        // Stranger in background -> exclude (hide)
        store.insert_face("fs1", "m4", Some(&p_stranger.id), [0.5, 0.5, 0.2, 0.2], 0.88, &[0.0, 0.0, 1.0, 0.0], None, None).unwrap();
        store.set_persons_hidden(&[p_stranger.id.clone()], true).unwrap();

        // Create collapsible group and assign Alice to it
        let grp = store.create_person_group("Family").unwrap();
        assert!(!grp.collapsed);
        store.set_person_group_collapsed(&grp.id, true).unwrap();
        let groups = store.list_person_groups().unwrap();
        assert_eq!(groups.len(), 1);
        assert!(groups[0].collapsed);
        assert_eq!(groups[0].name, "Family");

        store.set_persons_group(&[p_alice.id.clone()], Some(&grp.id)).unwrap();
        assert_eq!(store.get_person(&p_alice.id).unwrap().group_id.as_deref(), Some(grp.id.as_str()));
    }

    // Recluster consolidates auto-named Person 2 into Alice, keeps Bob separate, keeps stranger hidden
    let (_assigned, merged) = core.recluster_faces(0.54).unwrap();
    assert_eq!(merged, 1);

    {
        let reader = core.reader.lock().unwrap();
        let visible = reader.list_persons(false).unwrap();
        assert_eq!(visible.len(), 2, "Alice + Bob visible; stranger hidden");
        assert_eq!(reader.space_stats(0).unwrap().person_count, 2);

        let all = reader.list_persons(true).unwrap();
        assert_eq!(all.len(), 3);
        let alice = visible.iter().find(|p| p.name == "Alice").unwrap();
        assert_eq!(alice.face_count, 2, "Person 2 merged into Alice");
        assert!(alice.group_id.is_some(), "Alice kept her group after merge");

        let stranger = all.iter().find(|p| p.is_hidden).unwrap();
        assert_eq!(stranger.name, "Person 4");
    }

    // A new photo of the excluded stranger should match the hidden person and NOT reappear as visible
    {
        let store = core.store.lock().unwrap();
        store
            .save_faces(
                "m5",
                &[NewFace {
                    id: "fs2".into(),
                    bbox: [0.5, 0.5, 0.2, 0.2],
                    confidence: 0.9,
                    embedding: vec![0.0, 0.0, 0.99, 0.14],
                    crop_path: None,
                    at_ms: None,
                }],
            )
            .unwrap();
    }
    core.cluster_faces(0.54).unwrap();
    {
        let reader = core.reader.lock().unwrap();
        assert_eq!(reader.list_persons(false).unwrap().len(), 2, "stranger stays in Excluded category");
        let hidden = reader.list_persons(true).unwrap().into_iter().find(|p| p.is_hidden).unwrap();
        assert_eq!(hidden.face_count, 2);

        // Deleting a group moves its members back to ungrouped without deleting people
        let grp_id = reader.list_person_groups().unwrap()[0].id.clone();
        drop(reader);
        core.store.lock().unwrap().delete_person_group(&grp_id).unwrap();
        let alice = core.reader.lock().unwrap().list_persons(false).unwrap().into_iter().find(|p| p.name == "Alice").unwrap();
        assert_eq!(alice.group_id, None);
    }
}

#[tokio::test]
async fn rescan_upgrades_named_embeddings_and_clears_stale_auto_fragments() {
    let dir = tempdir().unwrap();
    let core = Core::open(dir.path().to_path_buf()).unwrap();
    {
        let store = core.store.lock().unwrap();
        let st = store
            .add_storage(NewStorage {
                name: "Test".into(),
                kind: StorageKind::Local,
                root_path: dir.path().to_string_lossy().into(),
                config: serde_json::json!({}),
            })
            .unwrap();
        for id in ["m1", "m2", "m3"] {
            store.upsert_media(&stub_media(id, &st.id)).unwrap();
        }
        let p_alice = store.create_person("Alice", None).unwrap();
        let p_auto = store.create_person("Person 2", None).unwrap();
        let p_hidden = store.create_person("Person 3", None).unwrap();
        store.set_persons_hidden(&[p_hidden.id.clone()], true).unwrap();

        // Old unaligned embedding on Alice, stale auto fragment on m2, hidden stranger on m3
        store
            .insert_face("fa1", "m1", Some(&p_alice.id), [0.1, 0.1, 0.2, 0.2], 0.85, &[0.5, 0.5, 0.5, 0.5], None, None)
            .unwrap();
        store
            .insert_face("fx1", "m2", Some(&p_auto.id), [0.2, 0.2, 0.2, 0.2], 0.80, &[0.0, 1.0, 0.0, 0.0], None, None)
            .unwrap();
        store
            .insert_face("fh1", "m3", Some(&p_hidden.id), [0.3, 0.3, 0.2, 0.2], 0.90, &[0.0, 0.0, 0.0, 1.0], None, None)
            .unwrap();

        // Resetting for full rescan clears stale Person 2 but keeps Alice and excluded Person 3
        store.reset_faces_scanned().unwrap();
        let persons = store.list_persons(true).unwrap();
        assert_eq!(persons.len(), 2);
        assert!(persons.iter().any(|p| p.name == "Alice"));
        assert!(persons.iter().any(|p| p.is_hidden));

        // Rescanning m1 with upgraded 5-point aligned embedding updates Alice's embedding in place
        let added = store
            .save_faces(
                "m1",
                &[NewFace {
                    id: "fa1_new".into(),
                    bbox: [0.105, 0.105, 0.195, 0.195],
                    confidence: 0.98,
                    embedding: vec![1.0, 0.0, 0.0, 0.0],
                    crop_path: None,
                    at_ms: None,
                }],
            )
            .unwrap();
        assert_eq!(added, 0, "overlapping named face is updated in place rather than duplicated");
        let embs = store.list_all_face_embeddings().unwrap();
        let alice_emb = embs.iter().find(|e| e.face_id == "fa1").expect("Alice face preserved");
        assert_eq!(alice_emb.embedding, vec![1.0, 0.0, 0.0, 0.0]);
    }
}

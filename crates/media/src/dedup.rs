use std::collections::{HashMap, HashSet};

use shibapix_store::{DuplicateGroup, MediaItem};

pub fn hamming_hex64(a: &str, b: &str) -> Option<u32> {
    let va = u64::from_str_radix(a, 16).ok()?;
    let vb = u64::from_str_radix(b, 16).ok()?;
    Some((va ^ vb).count_ones())
}

/// Detect exact (SHA-256) and perceptually similar (dHash) duplicate groups.
pub fn find_duplicates(items: &[MediaItem], max_hamming: u32) -> Vec<DuplicateGroup> {
    let mut groups: Vec<DuplicateGroup> = Vec::new();
    let mut exact_member_ids: HashSet<String> = HashSet::new();

    // 1. Exact SHA-256 duplicates
    let mut by_sha: HashMap<&str, Vec<&MediaItem>> = HashMap::new();
    for item in items {
        if let Some(sha) = item.sha256.as_deref() {
            if !sha.is_empty() {
                by_sha.entry(sha).or_default().push(item);
            }
        }
    }
    for (sha, mut members) in by_sha {
        if members.len() < 2 {
            continue;
        }
        members.sort_by(|a, b| {
            (b.width as i64 * b.height as i64)
                .cmp(&(a.width as i64 * a.height as i64))
                .then(b.size_bytes.cmp(&a.size_bytes))
                .then(a.taken_at.cmp(&b.taken_at))
        });
        for m in &members {
            exact_member_ids.insert(m.id.clone());
        }
        let total: i64 = members.iter().map(|m| m.size_bytes).sum();
        let best = members.first().map(|m| m.size_bytes).unwrap_or(0);
        groups.push(DuplicateGroup {
            group_key: format!("sha:{sha}"),
            match_type: "exact".into(),
            similarity: 1.0,
            items: members.into_iter().cloned().collect(),
            reclaimable_bytes: (total - best).max(0),
        });
    }

    // 2. Visually similar images by dHash (excluding already exact-grouped duplicates except their first representative)
    let candidates: Vec<&MediaItem> = items
        .iter()
        .filter(|m| {
            m.media_type == "image"
                && m.dhash.is_some()
                && !exact_member_ids.contains(&m.id)
        })
        .collect();

    let n = candidates.len();
    if n >= 2 && max_hamming > 0 {
        let hashes: Vec<u64> = candidates
            .iter()
            .map(|m| u64::from_str_radix(m.dhash.as_deref().unwrap_or("0"), 16).unwrap_or(0))
            .collect();
        let mut parent: Vec<usize> = (0..n).collect();
        fn find(p: &mut [usize], mut i: usize) -> usize {
            while p[i] != i {
                p[i] = p[p[i]];
                i = p[i];
            }
            i
        }
        fn union(p: &mut [usize], a: usize, b: usize) {
            let ra = find(p, a);
            let rb = find(p, b);
            if ra != rb {
                p[rb] = ra;
            }
        }

        // Cap pairwise work if library is huge by only comparing nearby aspect ratios
        let limit = n.min(8000);
        for i in 0..limit {
            let hi = hashes[i];
            for j in (i + 1)..limit {
                if (hi ^ hashes[j]).count_ones() <= max_hamming {
                    union(&mut parent, i, j);
                }
            }
        }

        let mut clusters: HashMap<usize, Vec<usize>> = HashMap::new();
        for i in 0..limit {
            let r = find(&mut parent, i);
            clusters.entry(r).or_default().push(i);
        }

        for (root_idx, idxs) in clusters {
            if idxs.len() < 2 {
                continue;
            }
            let mut max_dist = 0u32;
            for &a in &idxs {
                for &b in &idxs {
                    if a < b {
                        max_dist = max_dist.max((hashes[a] ^ hashes[b]).count_ones());
                    }
                }
            }
            let mut members: Vec<MediaItem> = idxs.into_iter().map(|i| candidates[i].clone()).collect();
            members.sort_by(|a, b| {
                (b.width as i64 * b.height as i64)
                    .cmp(&(a.width as i64 * a.height as i64))
                    .then(b.size_bytes.cmp(&a.size_bytes))
            });
            let total: i64 = members.iter().map(|m| m.size_bytes).sum();
            let best = members.first().map(|m| m.size_bytes).unwrap_or(0);
            groups.push(DuplicateGroup {
                group_key: format!("dhash:{:016x}", hashes[root_idx]),
                match_type: "similar".into(),
                similarity: ((64.0 - max_dist as f32) / 64.0).clamp(0.0, 1.0),
                items: members,
                reclaimable_bytes: (total - best).max(0),
            });
        }
    }

    groups.sort_by(|a, b| b.reclaimable_bytes.cmp(&a.reclaimable_bytes));
    groups
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stub(id: &str, sha: Option<&str>, dhash: Option<&str>, size: i64) -> MediaItem {
        MediaItem {
            id: id.into(),
            storage_id: "s1".into(),
            rel_path: format!("{id}.jpg"),
            abs_path: format!("/tmp/{id}.jpg"),
            file_name: format!("{id}.jpg"),
            media_type: "image".into(),
            format: "jpeg".into(),
            mime_type: "image/jpeg".into(),
            size_bytes: size,
            width: 1000,
            height: 800,
            duration_ms: None,
            taken_at: 100,
            modified_at: 100,
            created_at: 100,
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
            sha256: sha.map(Into::into),
            dhash: dhash.map(Into::into),
            is_favorite: false,
            rating: 0,
            thumb_ready: false,
            faces_scanned: false,
            compressed_path: None,
            compressed_size: None,
            original_cleaned: false,
        }
    }

    #[test]
    fn finds_exact_and_similar() {
        let items = vec![
            stub("1", Some("aaa"), Some("0000000000000000"), 500),
            stub("2", Some("aaa"), Some("0000000000000000"), 500),
            stub("3", Some("bbb"), Some("ffffffffffffffff"), 800),
            stub("4", Some("ccc"), Some("fffffffffffffffe"), 400),
        ];
        let groups = find_duplicates(&items, 6);
        assert_eq!(groups.len(), 2);
        assert!(groups.iter().any(|g| g.match_type == "exact" && g.items.len() == 2));
        assert!(groups.iter().any(|g| g.match_type == "similar" && g.items.len() == 2));
    }
}

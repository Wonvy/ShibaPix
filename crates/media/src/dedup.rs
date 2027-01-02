use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::Path;

use rayon::prelude::*;
use sha2::{Digest, Sha256};
use shibapix_store::{DuplicateGroup, MediaItem};

pub fn hamming_hex64(a: &str, b: &str) -> Option<u32> {
    let va = u64::from_str_radix(a, 16).ok()?;
    let vb = u64::from_str_radix(b, 16).ok()?;
    Some((va ^ vb).count_ones())
}

/// Compute 64 KB prefix hashes (plus full SHA-256 for small `<= 64 KB` files) in parallel
/// for legacy rows that share a `size_bytes` with another file and lack a stored `head_hash`.
pub fn compute_missing_head_hashes(
    candidates: &[(String, String, i64)],
) -> Vec<(String, String, Option<String>)> {
    candidates
        .par_iter()
        .filter_map(|(id, abs_path, _)| {
            let (head, full) = crate::scanner::compute_head_hash(Path::new(abs_path))?;
            Some((id.clone(), head, full))
        })
        .collect()
}

/// Compute full SHA-256 digests in parallel for files that share `(size_bytes, head_hash)` with
/// at least one other file in the library and still lack a stored `sha256`.
pub fn compute_missing_sha256s(candidates: &[(String, String)]) -> Vec<(String, String)> {
    candidates
        .par_iter()
        .filter_map(|(id, abs_path)| {
            let sha = crate::scanner::compute_sha256(Path::new(abs_path))?;
            Some((id.clone(), sha))
        })
        .collect()
}

/// Hash only files that can possibly be exact duplicates: same size, then same first 64 KB. The rest of
/// a large library is never read. Returns the new (id, sha256) pairs, also filled in on `items`.
pub fn hash_duplicate_candidates(items: &mut [MediaItem]) -> Vec<(String, String)> {
    let mut by_size: HashMap<i64, Vec<usize>> = HashMap::new();
    for (i, m) in items.iter().enumerate() {
        if m.size_bytes > 0 && !m.abs_path.starts_with("r2://") {
            by_size.entry(m.size_bytes).or_default().push(i);
        }
    }
    let same_size: Vec<usize> = by_size
        .into_values()
        .filter(|g| g.len() > 1 && g.iter().any(|&i| items[i].sha256.is_none()))
        .flatten()
        .collect();
    let path = |i: usize| Path::new(&items[i].abs_path);
    let mut by_head: HashMap<(i64, Vec<u8>), Vec<usize>> = HashMap::new();
    let heads: Vec<_> = same_size.par_iter().filter_map(|&i| Some((i, head_digest(path(i))?))).collect();
    for (i, head) in heads {
        by_head.entry((items[i].size_bytes, head)).or_default().push(i);
    }
    let todo: Vec<usize> = by_head
        .into_values()
        .filter(|g| g.len() > 1)
        .flatten()
        .filter(|&i| items[i].sha256.is_none())
        .collect();
    let hashes: Vec<(usize, String)> =
        todo.par_iter().filter_map(|&i| Some((i, crate::scanner::compute_sha256(path(i))?))).collect();
    hashes
        .into_iter()
        .map(|(i, sha)| {
            items[i].sha256 = Some(sha.clone());
            (items[i].id.clone(), sha)
        })
        .collect()
}

fn head_digest(path: &Path) -> Option<Vec<u8>> {
    let mut head = Vec::new();
    std::fs::File::open(path).ok()?.take(64 * 1024).read_to_end(&mut head).ok()?;
    Some(Sha256::digest(&head).to_vec())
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

        // Identical hashes need no comparison; only distinct ones are compared pairwise.
        let mut first_with: HashMap<u64, usize> = HashMap::new();
        let mut distinct: Vec<usize> = Vec::new();
        for (i, h) in hashes.iter().enumerate() {
            match first_with.get(h) {
                Some(&f) => union(&mut parent, f, i),
                None => {
                    first_with.insert(*h, i);
                    distinct.push(i);
                }
            }
        }
        for chunk in (0..distinct.len()).collect::<Vec<_>>().chunks(2_000) {
            let pairs: Vec<(usize, usize)> = chunk
                .par_iter()
                .flat_map_iter(|&a| {
                    let (distinct, hashes) = (&distinct, &hashes);
                    let ha = hashes[distinct[a]];
                    distinct[a + 1..]
                        .iter()
                        .filter(move |&&j| (ha ^ hashes[j]).count_ones() <= max_hamming)
                        .map(move |&j| (distinct[a], j))
                })
                .collect();
            for (a, b) in pairs {
                union(&mut parent, a, b);
            }
        }

        let mut clusters: HashMap<usize, Vec<usize>> = HashMap::new();
        for i in 0..n {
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
            location_name: None,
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
            color_palette: None,
            color_buckets: None,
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

    #[test]
    fn compares_libraries_beyond_a_few_thousand_photos() {
        // Spread hashes far apart, then put a near-duplicate pair at the very end.
        let mut items: Vec<MediaItem> = (0..12_000u64)
            .map(|i| stub(&i.to_string(), None, Some(&format!("{:016x}", (i + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15))), 1))
            .collect();
        items.push(stub("x", None, Some("00000000ffffffff"), 9));
        items.push(stub("y", None, Some("00000000fffffffe"), 5));
        let groups = find_duplicates(&items, 2);
        assert!(groups.iter().any(|g| g.items.iter().any(|m| m.id == "x") && g.items.iter().any(|m| m.id == "y")));
    }
}

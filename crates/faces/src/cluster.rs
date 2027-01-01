use std::collections::{HashMap, HashSet};

use shibapix_store::FaceEmbeddingRow;

pub fn l2_normalize(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for (&x, &y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    let denom = (na * nb).sqrt();
    if denom > 1e-8 { dot / denom } else { 0.0 }
}

#[derive(Debug, Clone)]
pub struct ClusterAssignment {
    pub face_id: String,
    /// Existing person_id if matched to a known person
    pub existing_person_id: Option<String>,
    /// New cluster index if grouped into a new person
    pub new_cluster_idx: Option<usize>,
}

/// Assign unassigned faces to existing persons (by centroid similarity) or cluster them into new persons.
pub fn cluster_unassigned_faces(
    rows: &[FaceEmbeddingRow],
    threshold: f32,
) -> Vec<ClusterAssignment> {
    // 1. Compute mean normalized centroids for existing persons
    let mut person_vecs: HashMap<String, Vec<&[f32]>> = HashMap::new();
    for r in rows {
        if let Some(pid) = &r.person_id {
            if !r.embedding.is_empty() {
                person_vecs.entry(pid.clone()).or_default().push(&r.embedding);
            }
        }
    }

    let mut centroids: Vec<(String, Vec<f32>)> = person_vecs
        .into_iter()
        .map(|(pid, vecs)| {
            let dim = vecs[0].len();
            let mut mean = vec![0.0f32; dim];
            for v in &vecs {
                if v.len() == dim {
                    for (m, &x) in mean.iter_mut().zip(v.iter()) {
                        *m += x;
                    }
                }
            }
            l2_normalize(&mut mean);
            (pid, mean)
        })
        .collect();

    let mut assignments = Vec::new();
    let mut new_clusters: Vec<(Vec<f32>, usize)> = Vec::new(); // (centroid_sum, count)

    for r in rows {
        if r.person_id.is_some() || r.embedding.is_empty() {
            continue;
        }

        // First match against known persons
        let mut best_existing: Option<(String, f32)> = None;
        for (pid, cent) in &centroids {
            let sim = cosine_similarity(&r.embedding, cent);
            if sim >= threshold && best_existing.as_ref().map(|b| sim > b.1).unwrap_or(true) {
                best_existing = Some((pid.clone(), sim));
            }
        }
        if let Some((pid, _)) = best_existing {
            // Incrementally nudge centroid
            if let Some((_, cent)) = centroids.iter_mut().find(|(id, _)| id == &pid) {
                if cent.len() == r.embedding.len() {
                    for (c, &x) in cent.iter_mut().zip(r.embedding.iter()) {
                        *c = *c * 0.85 + x * 0.15;
                    }
                    l2_normalize(cent);
                }
            }
            assignments.push(ClusterAssignment {
                face_id: r.face_id.clone(),
                existing_person_id: Some(pid),
                new_cluster_idx: None,
            });
            continue;
        }

        // Otherwise match against new clusters created in this pass
        let mut best_new: Option<(usize, f32)> = None;
        for (idx, (cent, _)) in new_clusters.iter().enumerate() {
            let sim = cosine_similarity(&r.embedding, cent);
            if sim >= threshold && best_new.as_ref().map(|b| sim > b.1).unwrap_or(true) {
                best_new = Some((idx, sim));
            }
        }

        let cluster_idx = if let Some((idx, _)) = best_new {
            let (cent, count) = &mut new_clusters[idx];
            if cent.len() == r.embedding.len() {
                let w = *count as f32;
                for (c, &x) in cent.iter_mut().zip(r.embedding.iter()) {
                    *c = (*c * w + x) / (w + 1.0);
                }
                l2_normalize(cent);
            }
            *count += 1;
            idx
        } else {
            let mut v = r.embedding.clone();
            l2_normalize(&mut v);
            let idx = new_clusters.len();
            new_clusters.push((v, 1));
            idx
        };

        assignments.push(ClusterAssignment {
            face_id: r.face_id.clone(),
            existing_person_id: None,
            new_cluster_idx: Some(cluster_idx),
        });
    }

    assignments
}

/// Suggest safe `(target_person_id, source_person_id)` merges to consolidate fragmented auto-named
/// clusters whose normalized centroids now match >= `threshold`.
/// Only persons in `auto_person_ids` can be merged away as sources; hidden persons outside
/// `visible_person_ids` are never touched, and two user-named persons are never merged.
pub fn consolidate_auto_clusters(
    rows: &[FaceEmbeddingRow],
    auto_person_ids: &HashSet<String>,
    visible_person_ids: &HashSet<String>,
    threshold: f32,
) -> Vec<(String, String)> {
    let mut person_vecs: HashMap<String, Vec<&[f32]>> = HashMap::new();
    for r in rows {
        if let Some(pid) = &r.person_id {
            if visible_person_ids.contains(pid) && !r.embedding.is_empty() {
                person_vecs.entry(pid.clone()).or_default().push(&r.embedding);
            }
        }
    }

    let mut centroids: HashMap<String, (Vec<f32>, usize)> = HashMap::new();
    for (pid, vecs) in person_vecs {
        let dim = vecs[0].len();
        let mut mean = vec![0.0f32; dim];
        let mut count = 0usize;
        for v in &vecs {
            if v.len() == dim {
                for (m, &x) in mean.iter_mut().zip(v.iter()) {
                    *m += x;
                }
                count += 1;
            }
        }
        if count > 0 {
            l2_normalize(&mut mean);
            centroids.insert(pid, (mean, count));
        }
    }

    // Merge smaller auto-created fragments into named or larger clusters first.
    let mut candidates: Vec<(String, usize)> = centroids
        .iter()
        .filter(|(pid, _)| auto_person_ids.contains(*pid))
        .map(|(pid, (_, count))| (pid.clone(), *count))
        .collect();
    candidates.sort_by(|a, b| a.1.cmp(&b.1).then_with(|| a.0.cmp(&b.0)));

    let mut merges = Vec::new();
    for (src_id, _) in candidates {
        let Some((src_vec, src_count)) = centroids.get(&src_id).cloned() else {
            continue;
        };
        let mut best: Option<(String, bool, usize, f32)> = None;
        for (tgt_id, (tgt_vec, tgt_count)) in &centroids {
            if tgt_id == &src_id {
                continue;
            }
            let sim = cosine_similarity(&src_vec, tgt_vec);
            if sim < threshold {
                continue;
            }
            let tgt_is_named = !auto_person_ids.contains(tgt_id);
            let better = match &best {
                None => true,
                Some((_, best_named, best_count, best_sim)) => {
                    (tgt_is_named, sim > *best_sim + 0.03, *tgt_count, sim)
                        > (*best_named, false, *best_count, *best_sim)
                }
            };
            if better {
                best = Some((tgt_id.clone(), tgt_is_named, *tgt_count, sim));
            }
        }
        if let Some((tgt_id, ..)) = best {
            centroids.remove(&src_id);
            if let Some((tgt_vec, tgt_count)) = centroids.get_mut(&tgt_id) {
                if tgt_vec.len() == src_vec.len() {
                    let total = (*tgt_count + src_count) as f32;
                    let tw = *tgt_count as f32 / total;
                    let sw = src_count as f32 / total;
                    for (t, &s) in tgt_vec.iter_mut().zip(src_vec.iter()) {
                        *t = *t * tw + s * sw;
                    }
                    l2_normalize(tgt_vec);
                    *tgt_count += src_count;
                }
            }
            merges.push((tgt_id, src_id));
        }
    }
    merges
}

/// Somebody seen in one picture of a video.
pub struct Seen<T> {
    pub at_ms: i64,
    /// How good the view is: the best one is kept.
    pub quality: f32,
    pub look: Vec<f32>,
    pub what: T,
}

/// The same face or animal is in many pictures of a video: keep one view of each. Two in the same
/// picture are never the same.
pub fn keep_distinct<T>(seen: Vec<Seen<T>>, same: f32) -> Vec<Seen<T>> {
    let mut groups: Vec<(HashSet<i64>, Seen<T>)> = Vec::new();
    for s in seen {
        let alike = groups
            .iter_mut()
            .filter(|(times, _)| !times.contains(&s.at_ms))
            .map(|group| (cosine_similarity(&group.1.look, &s.look), group))
            .filter(|(score, _)| *score >= same)
            .max_by(|a, b| a.0.total_cmp(&b.0));
        match alike {
            Some((_, (times, best))) => {
                times.insert(s.at_ms);
                if s.quality > best.quality {
                    *best = s;
                }
            }
            None => groups.push((HashSet::from([s.at_ms]), s)),
        }
    }
    groups.into_iter().map(|(_, best)| best).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clusters_similar_faces_and_matches_existing() {
        let rows = vec![
            FaceEmbeddingRow {
                face_id: "f0".into(),
                media_id: "m0".into(),
                person_id: Some("p_alice".into()),
                embedding: vec![1.0, 0.0, 0.0],
            },
            FaceEmbeddingRow {
                face_id: "f1".into(),
                media_id: "m1".into(),
                person_id: None,
                embedding: vec![0.96, 0.28, 0.0],
            },
            FaceEmbeddingRow {
                face_id: "f2".into(),
                media_id: "m2".into(),
                person_id: None,
                embedding: vec![0.0, 1.0, 0.0],
            },
            FaceEmbeddingRow {
                face_id: "f3".into(),
                media_id: "m3".into(),
                person_id: None,
                embedding: vec![0.05, 0.99, 0.0],
            },
        ];
        let out = cluster_unassigned_faces(&rows, 0.75);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].existing_person_id.as_deref(), Some("p_alice"));
        assert!(out[1].new_cluster_idx.is_some());
        assert_eq!(out[1].new_cluster_idx, out[2].new_cluster_idx);
    }

    #[test]
    fn keeps_one_view_of_everybody_in_a_video() {
        let seen = |at_ms, quality, look: [f32; 2], what| Seen { at_ms, quality, look: look.to_vec(), what };
        let kept = keep_distinct(
            vec![
                seen(0, 0.5, [1.0, 0.0], "rex, far away"),
                seen(5, 0.9, [1.0, 0.1], "rex"),
                seen(5, 0.4, [1.0, 0.2], "his twin beside him"),
                seen(9, 0.7, [0.0, 1.0], "a cat"),
            ],
            0.75,
        );
        assert_eq!(kept.iter().map(|s| s.what).collect::<Vec<_>>(), ["rex", "his twin beside him", "a cat"]);
        assert_eq!(kept[0].at_ms, 5);
    }
}

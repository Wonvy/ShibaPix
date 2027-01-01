use std::cmp::Ordering;
use std::collections::{BinaryHeap, HashMap, HashSet};

use shibapix_store::FaceEmbeddingRow;

/// Candidate merge pair stored in a max-heap with lazy generation numbers (`va`, `vb`)
/// so invalidated entries are discarded in O(1) without quadratic re-scans.
#[derive(Clone, Copy)]
struct HeapEdge {
    score: f32,
    a: usize,
    b: usize,
    va: u32,
    vb: u32,
}

impl PartialEq for HeapEdge {
    fn eq(&self, other: &Self) -> bool {
        self.score.to_bits() == other.score.to_bits() && self.a == other.a && self.b == other.b
    }
}
impl Eq for HeapEdge {}

impl PartialOrd for HeapEdge {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl Ord for HeapEdge {
    fn cmp(&self, other: &Self) -> Ordering {
        self.score
            .total_cmp(&other.score)
            .then_with(|| other.a.cmp(&self.a))
            .then_with(|| other.b.cmp(&self.b))
    }
}

/// Maximum diverse exemplars retained per person for multi-pose / lighting matching.
const MAX_EXEMPLARS: usize = 16;
/// Minimum cosine distance between exemplars of the same person (1 - 0.82 = 0.18).
const EXEMPLAR_DIVERSITY_SIM: f32 = 0.82;

pub fn l2_normalize(v: &mut [f32]) {
    let norm = v.iter().map(|x| x * x).sum::<f32>().sqrt();
    if norm > 1e-8 {
        for x in v.iter_mut() {
            *x /= norm;
        }
    }
}

fn normalized_copy(v: &[f32]) -> Vec<f32> {
    let mut out = v.to_vec();
    l2_normalize(&mut out);
    out
}

#[inline]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() {
        return 0.0;
    }
    // 4-way unrolled accumulation for auto-vectorization.
    let chunks_a = a.chunks_exact(4);
    let chunks_b = b.chunks_exact(4);
    let rem_a = chunks_a.remainder();
    let rem_b = chunks_b.remainder();
    let mut s0 = 0.0f32;
    let mut s1 = 0.0f32;
    let mut s2 = 0.0f32;
    let mut s3 = 0.0f32;
    for (ca, cb) in chunks_a.zip(chunks_b) {
        s0 += ca[0] * cb[0];
        s1 += ca[1] * cb[1];
        s2 += ca[2] * cb[2];
        s3 += ca[3] * cb[3];
    }
    let mut sum = (s0 + s1) + (s2 + s3);
    for (&x, &y) in rem_a.iter().zip(rem_b.iter()) {
        sum += x * y;
    }
    sum
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut d = 0.0f32;
    let mut na = 0.0f32;
    let mut nb = 0.0f32;
    for (&x, &y) in a.iter().zip(b.iter()) {
        d += x * y;
        na += x * x;
        nb += y * y;
    }
    let denom = (na * nb).sqrt();
    if denom > 1e-8 { d / denom } else { 0.0 }
}

#[derive(Debug, Clone)]
pub struct ClusterAssignment {
    pub face_id: String,
    /// Existing person_id if matched to a known person
    pub existing_person_id: Option<String>,
    /// New cluster index if grouped into a new person
    pub new_cluster_idx: Option<usize>,
}

/// Complete re-clustering assignment for auto-managed faces.
#[derive(Debug, Clone, Default)]
pub struct ReclusterPlan {
    /// `(face_id, target_existing_person_id, new_cluster_idx)` for every face whose assignment
    /// should be set or updated.
    pub updates: Vec<(String, Option<String>, Option<usize>)>,
    /// Number of previously unassigned faces newly placed into a person.
    pub newly_assigned: usize,
    /// Net reduction in auto-named persons (fragmented clusters consolidated).
    pub consolidated_persons: usize,
}

/// Exact sufficient statistics for a cluster of L2-normalized face embeddings.
///
/// Key exact mathematical identity for unit vectors:
/// - `cohesion = ||sum|| / count` (= `||mean||`, i.e. sqrt of exact mean intra-cluster similarity)
/// - `centroid_sim(A, B) = dot(A.unit, B.unit)`
/// - `avg_pairwise_sim(A, B) = dot(A.mean, B.mean) = centroid_sim(A, B) * A.cohesion * B.cohesion`
///   — EXACT O(D) average-linkage (UPGMA) score with only ONE dot product!
#[derive(Clone)]
struct ClusterStats {
    sum: Vec<f32>,
    unit: Vec<f32>,
    /// `||sum|| / count` in `(0.0, 1.0]`.
    cohesion: f32,
    count: usize,
    /// Compact set of diverse unit vectors for capturing pose/glasses/expression sub-modes.
    exemplars: Vec<Vec<f32>>,
}

impl ClusterStats {
    fn from_unit(v: Vec<f32>) -> Self {
        Self {
            sum: v.clone(),
            unit: v.clone(),
            cohesion: 1.0,
            count: 1,
            exemplars: vec![v],
        }
    }

    fn from_vecs(vecs: &[Vec<f32>]) -> Option<Self> {
        let first = vecs.first()?;
        let dim = first.len();
        if dim == 0 {
            return None;
        }
        let mut sum = vec![0.0f32; dim];
        let mut count = 0usize;
        let mut exemplars: Vec<Vec<f32>> = Vec::new();
        for v in vecs {
            if v.len() != dim {
                continue;
            }
            for (s, &x) in sum.iter_mut().zip(v.iter()) {
                *s += x;
            }
            count += 1;
            if exemplars.len() < MAX_EXEMPLARS
                && exemplars.iter().all(|ex| dot(ex, v) < EXEMPLAR_DIVERSITY_SIM)
            {
                exemplars.push(v.clone());
            }
        }
        if count == 0 {
            return None;
        }
        let mut stats = Self {
            unit: vec![0.0f32; dim],
            cohesion: 1.0,
            sum,
            count,
            exemplars,
        };
        stats.recompute_derived();
        Some(stats)
    }

    fn add_unit(&mut self, v: &[f32]) {
        if self.sum.len() != v.len() {
            return;
        }
        for (s, &x) in self.sum.iter_mut().zip(v.iter()) {
            *s += x;
        }
        self.count += 1;
        if self.exemplars.len() < MAX_EXEMPLARS
            && self.exemplars.iter().all(|ex| dot(ex, v) < EXEMPLAR_DIVERSITY_SIM)
        {
            self.exemplars.push(v.to_vec());
        }
        self.recompute_derived();
    }

    fn merge_from(&mut self, other: &ClusterStats) {
        if self.sum.len() != other.sum.len() {
            return;
        }
        for (s, &x) in self.sum.iter_mut().zip(other.sum.iter()) {
            *s += x;
        }
        self.count += other.count;
        for ex in &other.exemplars {
            if self.exemplars.len() >= MAX_EXEMPLARS {
                break;
            }
            if self.exemplars.iter().all(|cur| dot(cur, ex) < EXEMPLAR_DIVERSITY_SIM) {
                self.exemplars.push(ex.clone());
            }
        }
        self.recompute_derived();
    }

    fn recompute_derived(&mut self) {
        let norm = self.sum.iter().map(|&s| s * s).sum::<f32>().sqrt();
        self.cohesion = (norm / self.count.max(1) as f32).clamp(0.0, 1.0);
        if norm > 1e-8 {
            let inv_norm = 1.0 / norm;
            for (u, &s) in self.unit.iter_mut().zip(self.sum.iter()) {
                *u = s * inv_norm;
            }
        }
    }

    /// Match score for assigning a single unit face embedding `x` to this cluster.
    /// Combines centroid similarity with exact average-linkage guard and multi-exemplar
    /// verification (captures glasses/pose/age variations without single-bridge chaining).
    fn match_face_score(&self, x: &[f32], threshold: f32) -> Option<f32> {
        if self.unit.len() != x.len() {
            return None;
        }
        let cent_sim = dot(x, &self.unit);
        self.match_face_score_with_cent(x, cent_sim, threshold)
    }

    #[inline]
    fn match_face_score_with_cent(&self, x: &[f32], cent_sim: f32, threshold: f32) -> Option<f32> {
        let min_cent = (threshold - 0.08).max(0.28);
        if cent_sim < min_cent {
            return None;
        }
        let avg_sim = cent_sim * self.cohesion;
        // Scale the average-linkage floor relative to threshold so healthy multi-year clusters
        // (natural cohesion ~0.60-0.66) accept clear same-person faces while diffuse/noisy clusters
        // (cohesion < 0.50) are still rejected.
        let avg_floor = (threshold * 0.62).max(0.25);

        // Primary gate: strong match to cluster centroid + healthy cluster cohesion.
        if cent_sim >= threshold
            && (self.count == 1 || (self.cohesion >= 0.50 && avg_sim >= avg_floor))
        {
            return Some(cent_sim);
        }

        // Secondary gate: for established clusters (>= 3 faces), accept a face that closely
        // matches at least 2 distinct exemplars of this person while still reasonably close to
        // the overall centroid (handles frontal vs profile / glasses / age variation).
        if self.count >= 3
            && self.cohesion >= 0.50
            && self.exemplars.len() >= 2
            && avg_sim >= (avg_floor - 0.03).max(0.22)
        {
            let strict = (threshold + 0.05).min(0.95);
            let mut hits = 0usize;
            let mut best_ex = 0.0f32;
            for ex in &self.exemplars {
                let s = dot(x, ex);
                if s >= strict {
                    hits += 1;
                    best_ex = best_ex.max(s);
                }
            }
            if hits >= 2 {
                return Some(cent_sim.max(best_ex - 0.04));
            }
        }

        None
    }
}

/// Exact O(1) cohesion (`||sum_A + sum_B|| / (n_A + n_B)`) of the union of two clusters.
#[inline]
fn merged_cohesion(a: &ClusterStats, b: &ClusterStats, cent_sim: f32) -> f32 {
    let na = a.count as f32;
    let nb = b.count as f32;
    let norm_a = na * a.cohesion;
    let norm_b = nb * b.cohesion;
    let norm_sq = (norm_a * norm_a + norm_b * norm_b + 2.0 * norm_a * norm_b * cent_sim).max(0.0);
    (norm_sq.sqrt() / (na + nb).max(1.0)).clamp(0.0, 1.0)
}

/// Dual-gate cluster merge criterion (Centroid Similarity + Exact Average-Linkage & Post-Merge Cohesion).
/// Returns `Some(score)` if clusters `a` and `b` represent the same person and should merge.
#[inline]
fn cluster_merge_score(a: &ClusterStats, b: &ClusterStats, threshold: f32) -> Option<f32> {
    if a.unit.len() != b.unit.len() || a.unit.is_empty() {
        return None;
    }
    let cent_sim = dot(&a.unit, &b.unit);
    let quick_min = (threshold - 0.08).max(0.28);
    if cent_sim < quick_min {
        return None;
    }

    if a.count == 1 && b.count == 1 {
        return (cent_sim >= threshold).then_some(cent_sim);
    }

    let avg_sim = cent_sim * a.cohesion * b.cohesion;
    if a.count == 1 || b.count == 1 {
        let (single, multi) = if a.count == 1 { (a, b) } else { (b, a) };
        let avg_floor = (threshold * 0.62).max(0.25);
        if cent_sim >= threshold && multi.cohesion >= 0.50 && avg_sim >= avg_floor {
            return Some(0.5 * (cent_sim + avg_sim));
        }
        // Also allow verified multi-exemplar match for singletons joining established clusters.
        return multi
            .match_face_score_with_cent(&single.unit, cent_sim, threshold)
            .map(|s| s * 0.95);
    }

    // Both clusters have >= 2 faces:
    // Guard against diffuse chaining via exact O(1) post-merge cohesion AND centroid alignment.
    let multi_cent_thresh = (threshold + 0.06).min(0.88);
    if cent_sim < multi_cent_thresh {
        return None;
    }
    let post_coh = merged_cohesion(a, b, cent_sim);
    if post_coh < 0.53 {
        return None;
    }

    let strict_avg_floor = (threshold - 0.10).max(0.28);
    // High-centroid multi-year clusters (e.g. cent_sim >= 0.65, cohesion ~0.61-0.64) naturally have
    // avg_sim ~0.27-0.33 while maintaining strong post-merge cohesion (>= 0.56).
    let high_cent_thresh = (threshold + 0.20).min(0.84);
    let ok = avg_sim >= strict_avg_floor
        || (cent_sim >= high_cent_thresh && post_coh >= 0.56 && avg_sim >= 0.24);
    if ok {
        Some(0.5 * (cent_sim + avg_sim))
    } else {
        None
    }
}

/// 2-stage Exact Average-Linkage Agglomerative Clustering (UPGMA) over unit embeddings.
///
/// Stage 1 forms ultra-pure micro-clusters (tight threshold `min(threshold + 0.14, 0.78)`) in O(N*M)
/// so even 20,000+ faces compress to a few thousand seeds in tens of milliseconds.
/// Stage 2 runs cached-nearest-neighbor exact greedy UPGMA on the micro-clusters until convergence.
///
/// Returns a cluster index `0..K` for every input vector in `unit_vecs`.
fn agglomerative_cluster(unit_vecs: &[Vec<f32>], threshold: f32) -> Vec<usize> {
    let n = unit_vecs.len();
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![0];
    }

    // Stage 1: High-purity micro-cluster seeding.
    // Skip seeding for small batches where direct exact UPGMA is already instantaneous.
    let mut clusters: Vec<(ClusterStats, Vec<usize>)> = Vec::new();
    if n <= 400 {
        clusters.reserve(n);
        for (idx, v) in unit_vecs.iter().enumerate() {
            clusters.push((ClusterStats::from_unit(v.clone()), vec![idx]));
        }
    } else {
        let seed_thresh = (threshold + 0.11).clamp(threshold, 0.74);
        for (idx, v) in unit_vecs.iter().enumerate() {
            let mut best: Option<(usize, f32)> = None;
            for (ci, (st, _)) in clusters.iter().enumerate() {
                let s = dot(&st.unit, v);
                if s >= seed_thresh && best.map_or(true, |b| s > b.1) {
                    best = Some((ci, s));
                }
            }
            if let Some((ci, _)) = best {
                clusters[ci].0.add_unit(v);
                clusters[ci].1.push(idx);
            } else {
                clusters.push((ClusterStats::from_unit(v.clone()), vec![idx]));
            }
        }
    }

    // Stage 2: Exact Heap-UPGMA with lazy versioning.
    // Every valid candidate pair is pushed once in the initial O(K^2/2) pass; each merge only
    // performs a single O(K) scan for the newly merged cluster, eliminating O(K^3) re-scans.
    let k = clusters.len();
    let mut alive = vec![true; k];
    let mut version = vec![0u32; k];
    let mut heap: BinaryHeap<HeapEdge> = BinaryHeap::new();
    let threads = if k >= 512 {
        std::thread::available_parallelism()
            .map(|n| n.get().clamp(1, 8))
            .unwrap_or(1)
    } else {
        1
    };
    if threads <= 1 {
        for i in 0..k {
            let si = &clusters[i].0;
            for j in (i + 1)..k {
                if let Some(score) = cluster_merge_score(si, &clusters[j].0, threshold) {
                    heap.push(HeapEdge { score, a: i, b: j, va: 0, vb: 0 });
                }
            }
        }
    } else {
        let clusters_ref = &clusters;
        let per_thread: Vec<Vec<HeapEdge>> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..threads)
                .map(|t| {
                    s.spawn(move || {
                        let mut local = Vec::new();
                        let mut i = t;
                        while i < k {
                            let si = &clusters_ref[i].0;
                            for j in (i + 1)..k {
                                if let Some(score) =
                                    cluster_merge_score(si, &clusters_ref[j].0, threshold)
                                {
                                    local.push(HeapEdge { score, a: i, b: j, va: 0, vb: 0 });
                                }
                            }
                            i += threads;
                        }
                        local
                    })
                })
                .collect();
            handles.into_iter().map(|h| h.join().unwrap_or_default()).collect()
        });
        for chunk in per_thread {
            heap.extend(chunk);
        }
    }

    while let Some(edge) = heap.pop() {
        let (a, b) = (edge.a, edge.b);
        if !alive[a] || !alive[b] || version[a] != edge.va || version[b] != edge.vb {
            continue;
        }

        // Keep the larger cluster (or smaller index on tie) as survivor.
        let (keep, drop_idx) = if clusters[a].1.len() >= clusters[b].1.len() {
            (a, b)
        } else {
            (b, a)
        };

        let dropped_stats = clusters[drop_idx].0.clone();
        let mut dropped_members = std::mem::take(&mut clusters[drop_idx].1);
        clusters[keep].0.merge_from(&dropped_stats);
        clusters[keep].1.append(&mut dropped_members);
        alive[drop_idx] = false;
        version[keep] = version[keep].wrapping_add(1);
        let vk = version[keep];

        // Single O(K) scan for the updated survivor cluster.
        for j in 0..k {
            if j == keep || !alive[j] {
                continue;
            }
            if let Some(score) = cluster_merge_score(&clusters[keep].0, &clusters[j].0, threshold) {
                let (lo, hi, vlo, vhi) = if keep < j {
                    (keep, j, vk, version[j])
                } else {
                    (j, keep, version[j], vk)
                };
                heap.push(HeapEdge { score, a: lo, b: hi, va: vlo, vb: vhi });
            }
        }
    }

    let mut out = vec![0usize; n];
    let mut next_cid = 0usize;
    for i in 0..k {
        if !alive[i] {
            continue;
        }
        for &member in &clusters[i].1 {
            out[member] = next_cid;
        }
        next_cid += 1;
    }
    out
}

/// Assign unassigned faces to existing persons (using exact centroids + multi-exemplar verification)
/// or cluster remaining unassigned faces into new persons via exact average-linkage (UPGMA).
pub fn cluster_unassigned_faces(
    rows: &[FaceEmbeddingRow],
    threshold: f32,
) -> Vec<ClusterAssignment> {
    // 1. Build exact cluster stats for existing persons (no EMA drift).
    let mut person_vecs: HashMap<String, Vec<Vec<f32>>> = HashMap::new();
    for r in rows {
        if let Some(pid) = &r.person_id {
            if !r.embedding.is_empty() {
                person_vecs
                    .entry(pid.clone())
                    .or_default()
                    .push(normalized_copy(&r.embedding));
            }
        }
    }

    let mut existing: Vec<(String, ClusterStats)> = person_vecs
        .into_iter()
        .filter_map(|(pid, vecs)| ClusterStats::from_vecs(&vecs).map(|st| (pid, st)))
        .collect();
    // Deterministic ordering across runs.
    existing.sort_by(|a, b| b.1.count.cmp(&a.1.count).then_with(|| a.0.cmp(&b.0)));

    let mut assignments = Vec::new();
    let mut unmatched: Vec<(String, Vec<f32>)> = Vec::new();

    for r in rows {
        if r.person_id.is_some() || r.embedding.is_empty() {
            continue;
        }
        let u = normalized_copy(&r.embedding);

        let mut best_existing: Option<(usize, f32)> = None;
        for (idx, (_, stats)) in existing.iter().enumerate() {
            if let Some(score) = stats.match_face_score(&u, threshold) {
                if best_existing.map_or(true, |b| score > b.1) {
                    best_existing = Some((idx, score));
                }
            }
        }

        if let Some((idx, _)) = best_existing {
            existing[idx].1.add_unit(&u);
            assignments.push(ClusterAssignment {
                face_id: r.face_id.clone(),
                existing_person_id: Some(existing[idx].0.clone()),
                new_cluster_idx: None,
            });
        } else {
            unmatched.push((r.face_id.clone(), u));
        }
    }

    if !unmatched.is_empty() {
        let vecs: Vec<Vec<f32>> = unmatched.iter().map(|(_, v)| v.clone()).collect();
        let labels = agglomerative_cluster(&vecs, threshold);
        for ((face_id, _), cluster_idx) in unmatched.into_iter().zip(labels) {
            assignments.push(ClusterAssignment {
                face_id,
                existing_person_id: None,
                new_cluster_idx: Some(cluster_idx),
            });
        }
    }

    assignments
}

/// Suggest safe `(target_person_id, source_person_id)` merges to consolidate fragmented auto-named
/// clusters iteratively until convergence using exact dual-gate UPGMA (centroid + average-linkage).
/// Only persons in `auto_person_ids` can be merged away as sources; hidden persons outside
/// `visible_person_ids` are never touched, and two user-named/grouped persons are never merged.
pub fn consolidate_auto_clusters(
    rows: &[FaceEmbeddingRow],
    auto_person_ids: &HashSet<String>,
    visible_person_ids: &HashSet<String>,
    threshold: f32,
) -> Vec<(String, String)> {
    let mut person_vecs: HashMap<String, Vec<Vec<f32>>> = HashMap::new();
    for r in rows {
        if let Some(pid) = &r.person_id {
            if visible_person_ids.contains(pid) && !r.embedding.is_empty() {
                person_vecs
                    .entry(pid.clone())
                    .or_default()
                    .push(normalized_copy(&r.embedding));
            }
        }
    }

    let mut nodes: Vec<(String, bool, ClusterStats)> = person_vecs
        .into_iter()
        .filter_map(|(pid, vecs)| {
            let is_auto = auto_person_ids.contains(&pid);
            ClusterStats::from_vecs(&vecs).map(|st| (pid, is_auto, st))
        })
        .collect();
    nodes.sort_by(|a, b| a.0.cmp(&b.0));

    let k = nodes.len();
    if k < 2 {
        return Vec::new();
    }

    let mut alive = vec![true; k];
    let mut version = vec![0u32; k];
    // A pair (i, j) is mergeable iff at least one of them is auto (`is_auto == true`).
    let pair_score = |i: usize, j: usize, nodes: &[(String, bool, ClusterStats)]| -> Option<f32> {
        if i == j || (!nodes[i].1 && !nodes[j].1) {
            return None;
        }
        let base = cluster_merge_score(&nodes[i].2, &nodes[j].2, threshold)?;
        // Slight preference for merging auto fragments into user-named persons when scores are close.
        let named_bonus = if nodes[i].1 != nodes[j].1 { 0.02 } else { 0.0 };
        Some(base + named_bonus)
    };

    let mut heap: BinaryHeap<HeapEdge> = BinaryHeap::new();
    for i in 0..k {
        for j in (i + 1)..k {
            if let Some(score) = pair_score(i, j, &nodes) {
                heap.push(HeapEdge { score, a: i, b: j, va: 0, vb: 0 });
            }
        }
    }

    let mut merges = Vec::new();
    while let Some(edge) = heap.pop() {
        let (a, b) = (edge.a, edge.b);
        if !alive[a] || !alive[b] || version[a] != edge.va || version[b] != edge.vb {
            continue;
        }

        // Choose target (kept) vs source (merged away):
        // - Named/grouped person ALWAYS wins over auto person.
        // - Between two auto persons, larger cluster wins (tie-break by id).
        let (target, source) = match (nodes[a].1, nodes[b].1) {
            (false, true) => (a, b),
            (true, false) => (b, a),
            (true, true) => {
                if (nodes[a].2.count, &nodes[b].0) >= (nodes[b].2.count, &nodes[a].0) {
                    (a, b)
                } else {
                    (b, a)
                }
            }
            (false, false) => unreachable!(),
        };

        merges.push((nodes[target].0.clone(), nodes[source].0.clone()));
        let src_stats = nodes[source].2.clone();
        nodes[target].2.merge_from(&src_stats);
        alive[source] = false;
        version[target] = version[target].wrapping_add(1);
        let vt = version[target];

        for j in 0..k {
            if j == target || !alive[j] {
                continue;
            }
            if let Some(score) = pair_score(target, j, &nodes) {
                let (lo, hi, vlo, vhi) = if target < j {
                    (target, j, vt, version[j])
                } else {
                    (j, target, version[j], vt)
                };
                heap.push(HeapEdge { score, a: lo, b: hi, va: vlo, vb: vhi });
            }
        }
    }

    merges
}

/// Full re-clustering of all auto-managed faces (faces in `auto_person_ids` plus unassigned faces),
/// while strictly preserving all user-named persons, grouped persons, and hidden/excluded persons.
///
/// Unlike single-pass consolidation, this re-evaluates every auto-managed face from scratch with
/// exact 2-stage UPGMA, fixing both fragmented clusters AND early greedy/EMA assignment mistakes.
pub fn recluster_auto_faces(
    rows: &[FaceEmbeddingRow],
    auto_person_ids: &HashSet<String>,
    visible_person_ids: &HashSet<String>,
    threshold: f32,
) -> ReclusterPlan {
    // 1. Build locked visible persons (user-named or grouped, non-hidden) and locked hidden persons.
    let mut locked_visible_vecs: HashMap<String, Vec<Vec<f32>>> = HashMap::new();
    let mut locked_hidden_vecs: HashMap<String, Vec<Vec<f32>>> = HashMap::new();
    let mut free_faces: Vec<&FaceEmbeddingRow> = Vec::new();
    let mut original_auto_persons: HashSet<String> = HashSet::new();

    for r in rows {
        if r.embedding.is_empty() {
            continue;
        }
        match &r.person_id {
            None => free_faces.push(r),
            Some(pid) if auto_person_ids.contains(pid) => {
                original_auto_persons.insert(pid.clone());
                free_faces.push(r);
            }
            Some(pid) if visible_person_ids.contains(pid) => {
                locked_visible_vecs
                    .entry(pid.clone())
                    .or_default()
                    .push(normalized_copy(&r.embedding));
            }
            Some(pid) => {
                locked_hidden_vecs
                    .entry(pid.clone())
                    .or_default()
                    .push(normalized_copy(&r.embedding));
            }
        }
    }

    if free_faces.is_empty() {
        return ReclusterPlan::default();
    }

    let mut locked_visible: Vec<(String, ClusterStats)> = locked_visible_vecs
        .into_iter()
        .filter_map(|(pid, vecs)| ClusterStats::from_vecs(&vecs).map(|st| (pid, st)))
        .collect();
    locked_visible.sort_by(|a, b| b.1.count.cmp(&a.1.count).then_with(|| a.0.cmp(&b.0)));

    let mut locked_hidden: Vec<(String, ClusterStats)> = locked_hidden_vecs
        .into_iter()
        .filter_map(|(pid, vecs)| ClusterStats::from_vecs(&vecs).map(|st| (pid, st)))
        .collect();
    locked_hidden.sort_by(|a, b| b.1.count.cmp(&a.1.count).then_with(|| a.0.cmp(&b.0)));

    let mut updates: Vec<(String, Option<String>, Option<usize>)> = Vec::new();
    let mut newly_assigned = 0usize;
    let mut remaining: Vec<(&FaceEmbeddingRow, Vec<f32>)> = Vec::new();

    // 2. Match free faces against locked persons first.
    //    - Unassigned faces may match either visible locked persons OR hidden (excluded) persons.
    //    - Previously visible auto faces only match visible locked persons (never auto-hiding).
    for r in free_faces {
        let u = normalized_copy(&r.embedding);
        let mut best_vis: Option<(usize, f32)> = None;
        for (idx, (_, stats)) in locked_visible.iter().enumerate() {
            if let Some(s) = stats.match_face_score(&u, threshold) {
                if best_vis.map_or(true, |b| s > b.1) {
                    best_vis = Some((idx, s));
                }
            }
        }

        let mut best_hid: Option<(usize, f32)> = None;
        if r.person_id.is_none() {
            for (idx, (_, stats)) in locked_hidden.iter().enumerate() {
                if let Some(s) = stats.match_face_score(&u, threshold) {
                    if best_hid.map_or(true, |b| s > b.1) {
                        best_hid = Some((idx, s));
                    }
                }
            }
        }

        let pick_hidden = match (best_vis, best_hid) {
            (None, Some(_)) => true,
            (Some((_, vs)), Some((_, hs))) => hs > vs,
            _ => false,
        };

        if pick_hidden {
            let (idx, _) = best_hid.unwrap();
            locked_hidden[idx].1.add_unit(&u);
            if r.person_id.is_none() {
                newly_assigned += 1;
            }
            updates.push((r.face_id.clone(), Some(locked_hidden[idx].0.clone()), None));
        } else if let Some((idx, _)) = best_vis {
            locked_visible[idx].1.add_unit(&u);
            if r.person_id.is_none() {
                newly_assigned += 1;
            }
            let pid = locked_visible[idx].0.clone();
            if r.person_id.as_deref() != Some(pid.as_str()) {
                updates.push((r.face_id.clone(), Some(pid), None));
            }
        } else {
            remaining.push((r, u));
        }
    }

    // 3. Run 2-stage Exact UPGMA on all remaining free faces.
    let mut final_auto_cluster_count = 0usize;
    if !remaining.is_empty() {
        let vecs: Vec<Vec<f32>> = remaining.iter().map(|(_, v)| v.clone()).collect();
        let labels = agglomerative_cluster(&vecs, threshold);
        let num_clusters = labels.iter().copied().max().map_or(0, |m| m + 1);

        let mut grouped: Vec<Vec<usize>> = vec![Vec::new(); num_clusters];
        for (i, &c) in labels.iter().enumerate() {
            grouped[c].push(i);
        }
        // Process larger clusters first so they get priority when reusing existing Person IDs.
        grouped.sort_by(|a, b| b.len().cmp(&a.len()));

        let mut used_auto_ids: HashSet<String> = HashSet::new();
        let mut next_new_idx = 0usize;

        for member_indices in grouped {
            let member_vecs: Vec<Vec<f32>> =
                member_indices.iter().map(|&i| remaining[i].1.clone()).collect();
            let Some(c_stats) = ClusterStats::from_vecs(&member_vecs) else {
                continue;
            };

            // Check if the consolidated cluster as a whole now matches a locked visible person.
            let mut best_locked: Option<(usize, f32)> = None;
            for (li, (_, l_stats)) in locked_visible.iter().enumerate() {
                if let Some(s) = cluster_merge_score(&c_stats, l_stats, threshold) {
                    if best_locked.map_or(true, |b| s > b.1) {
                        best_locked = Some((li, s));
                    }
                }
            }
            if let Some((li, _)) = best_locked {
                locked_visible[li].1.merge_from(&c_stats);
                let target_pid = locked_visible[li].0.clone();
                for &i in &member_indices {
                    let r = remaining[i].0;
                    if r.person_id.is_none() {
                        newly_assigned += 1;
                    }
                    if r.person_id.as_deref() != Some(target_pid.as_str()) {
                        updates.push((r.face_id.clone(), Some(target_pid.clone()), None));
                    }
                }
                continue;
            }

            final_auto_cluster_count += 1;

            // Reuse the dominant existing auto person_id among members for UI/ID stability.
            let mut pid_counts: HashMap<&str, usize> = HashMap::new();
            for &i in &member_indices {
                if let Some(pid) = remaining[i].0.person_id.as_deref() {
                    if auto_person_ids.contains(pid) && !used_auto_ids.contains(pid) {
                        *pid_counts.entry(pid).or_insert(0) += 1;
                    }
                }
            }
            let reuse_pid = pid_counts
                .into_iter()
                .max_by(|a, b| a.1.cmp(&b.1).then_with(|| b.0.cmp(a.0)))
                .map(|(pid, _)| pid.to_string());

            if let Some(pid) = reuse_pid {
                used_auto_ids.insert(pid.clone());
                for &i in &member_indices {
                    let r = remaining[i].0;
                    if r.person_id.is_none() {
                        newly_assigned += 1;
                    }
                    if r.person_id.as_deref() != Some(pid.as_str()) {
                        updates.push((r.face_id.clone(), Some(pid.clone()), None));
                    }
                }
            } else {
                let cidx = next_new_idx;
                next_new_idx += 1;
                for &i in &member_indices {
                    let r = remaining[i].0;
                    if r.person_id.is_none() {
                        newly_assigned += 1;
                    }
                    updates.push((r.face_id.clone(), None, Some(cidx)));
                }
            }
        }
    }

    let consolidated_persons = original_auto_persons.len().saturating_sub(final_auto_cluster_count);

    ReclusterPlan {
        updates,
        newly_assigned,
        consolidated_persons,
    }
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

    fn row(face_id: &str, media_id: &str, person_id: Option<&str>, emb: Vec<f32>) -> FaceEmbeddingRow {
        FaceEmbeddingRow {
            face_id: face_id.into(),
            media_id: media_id.into(),
            person_id: person_id.map(Into::into),
            embedding: emb,
        }
    }

    #[test]
    fn clusters_similar_faces_and_matches_existing() {
        let rows = vec![
            row("f0", "m0", Some("p_alice"), vec![1.0, 0.0, 0.0]),
            row("f1", "m1", None, vec![0.96, 0.28, 0.0]),
            row("f2", "m2", None, vec![0.0, 1.0, 0.0]),
            row("f3", "m3", None, vec![0.05, 0.99, 0.0]),
        ];
        let out = cluster_unassigned_faces(&rows, 0.75);
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].existing_person_id.as_deref(), Some("p_alice"));
        assert!(out[1].new_cluster_idx.is_some());
        assert_eq!(out[1].new_cluster_idx, out[2].new_cluster_idx);
    }

    #[test]
    fn agglomerative_clustering_is_order_independent_and_avoids_over_splitting() {
        // Three poses of Alice: left-turn, frontal (bridge), right-turn.
        // Greedy order [left, right, frontal] with single-pass threshold 0.75 would split into 2
        // clusters if left & right are 0.70 apart; UPGMA merges frontal with closest first and
        // unifies all 3 cleanly.
        let left = vec![0.92, 0.39, 0.0, 0.0];
        let frontal = vec![1.0, 0.0, 0.0, 0.0];
        let right = vec![0.92, -0.39, 0.0, 0.0];
        let bob = vec![0.0, 0.0, 1.0, 0.0];

        // sim(left, right) = 0.694 < 0.75; sim(left, frontal) = 0.92; sim(right, frontal) = 0.92.
        let rows = vec![
            row("f_left", "m1", None, left),
            row("f_right", "m2", None, right),
            row("f_front", "m3", None, frontal),
            row("f_bob", "m4", None, bob),
        ];
        let out = cluster_unassigned_faces(&rows, 0.75);
        let by_id: HashMap<&str, Option<usize>> = out
            .iter()
            .map(|a| (a.face_id.as_str(), a.new_cluster_idx))
            .collect();
        assert_eq!(by_id["f_left"], by_id["f_front"]);
        assert_eq!(by_id["f_right"], by_id["f_front"]);
        assert_ne!(by_id["f_bob"], by_id["f_front"]);
    }

    #[test]
    fn consolidation_converges_across_multiple_fragmented_clones() {
        // 4 fragmented auto-named clones of the same person + 1 named person + 1 distinct person.
        let rows = vec![
            row("a1", "m1", Some("p_alice"), vec![1.0, 0.0, 0.0, 0.0]),
            row("a2", "m2", Some("p_frag1"), vec![0.96, 0.28, 0.0, 0.0]),
            row("a3", "m3", Some("p_frag2"), vec![0.96, -0.28, 0.0, 0.0]),
            row("a4", "m4", Some("p_frag3"), vec![0.98, 0.19, 0.0, 0.0]),
            row("b1", "m5", Some("p_bob"), vec![0.0, 0.0, 1.0, 0.0]),
        ];
        let auto_ids: HashSet<String> = ["p_frag1", "p_frag2", "p_frag3"]
            .into_iter()
            .map(String::from)
            .collect();
        let visible_ids: HashSet<String> = ["p_alice", "p_frag1", "p_frag2", "p_frag3", "p_bob"]
            .into_iter()
            .map(String::from)
            .collect();

        let merges = consolidate_auto_clusters(&rows, &auto_ids, &visible_ids, 0.60);
        assert_eq!(merges.len(), 3, "all 3 fragments must consolidate: {merges:?}");
        // Alice (named) must never be merged away as a source.
        assert!(merges.iter().all(|(_, src)| src != "p_alice" && src != "p_bob"));
    }

    #[test]
    fn recluster_auto_faces_unifies_fragments_and_preserves_named_and_hidden() {
        let rows = vec![
            row("a1", "m1", Some("p_alice"), vec![1.0, 0.0, 0.0, 0.0]),
            row("a2", "m2", Some("p_auto1"), vec![0.95, 0.31, 0.0, 0.0]),
            row("c1", "m3", Some("p_auto2"), vec![0.0, 0.0, 1.0, 0.0]),
            row("c2", "m4", Some("p_auto3"), vec![0.0, 0.15, 0.98, 0.0]),
            row("h1", "m5", Some("p_hidden"), vec![0.0, 0.0, 0.0, 1.0]),
            row("h2", "m6", None, vec![0.0, 0.0, 0.05, 0.99]),
        ];
        let auto_ids: HashSet<String> = ["p_auto1", "p_auto2", "p_auto3"]
            .into_iter()
            .map(String::from)
            .collect();
        let visible_ids: HashSet<String> = ["p_alice", "p_auto1", "p_auto2", "p_auto3"]
            .into_iter()
            .map(String::from)
            .collect();

        let plan = recluster_auto_faces(&rows, &auto_ids, &visible_ids, 0.55);
        assert_eq!(plan.newly_assigned, 1);
        assert_eq!(plan.consolidated_persons, 2, "3 auto persons -> 1 surviving auto person");

        let by_id: HashMap<&str, (&Option<String>, &Option<usize>)> = plan
            .updates
            .iter()
            .map(|(fid, pid, cidx)| (fid.as_str(), (pid, cidx)))
            .collect();
        // a2 moved into p_alice
        assert_eq!(by_id["a2"].0.as_deref(), Some("p_alice"));
        // h2 matched hidden person
        assert_eq!(by_id["h2"].0.as_deref(), Some("p_hidden"));
        // c1 and c2 ended up in the same auto person (one of p_auto2/p_auto3 reused)
        assert!(by_id.contains_key("c1") || by_id.contains_key("c2"));
    }

    #[test]
    fn exact_sum_prevents_ema_centroid_hijack() {
        // 20 faces of Alice at [1, 0, 0] + 1 slightly noisy face at [0.8, 0.6, 0].
        // With exact mean, centroid stays ~[0.999, 0.028, 0], NOT dragged to 15% weight!
        let mut rows: Vec<FaceEmbeddingRow> = (0..20)
            .map(|i| row(&format!("f{i}"), &format!("m{i}"), Some("p_alice"), vec![1.0, 0.0, 0.0]))
            .collect();
        rows.push(row("f_noisy", "m_noisy", None, vec![0.8, 0.6, 0.0]));
        rows.push(row("f_impostor", "m_imp", None, vec![0.68, 0.73, 0.0]));
        // sim([0.68, 0.73, 0], [1, 0, 0]) = 0.68 < 0.75 (should NOT match Alice).
        // Under old 0.85/0.15 EMA, centroid became ~[0.97, 0.09] -> boosted impostor!
        let out = cluster_unassigned_faces(&rows, 0.75);
        assert_eq!(out[0].existing_person_id.as_deref(), Some("p_alice"));
        assert_eq!(out[1].existing_person_id, None, "impostor must not hijack Alice");
    }

    #[test]
    fn merges_multi_year_large_clusters_with_high_centroid_similarity() {
        // Simulate two multi-year clusters of the same person, each with natural intra-cluster
        // cohesion ~0.62 and centroid similarity ~0.80 (so avg_sim ~0.31 < old fixed 0.35 floor).
        let make_spread = |cx: f32, cy: f32| -> Vec<Vec<f32>> {
            // 4 symmetric unit vectors around (cx, cy, 0, 0) with cohesion ~0.62
            let base_norm = (cx * cx + cy * cy).sqrt();
            let ux = cx / base_norm;
            let uy = cy / base_norm;
            let c = 0.62f32;
            let s = (1.0 - c * c).sqrt();
            vec![
                vec![c * ux, c * uy, s, 0.0],
                vec![c * ux, c * uy, -s, 0.0],
                vec![c * ux, c * uy, 0.0, s],
                vec![c * ux, c * uy, 0.0, -s],
            ]
        };
        let a = ClusterStats::from_vecs(&make_spread(1.0, 0.0)).unwrap();
        let b = ClusterStats::from_vecs(&make_spread(0.80, 0.60)).unwrap();
        let imp = ClusterStats::from_vecs(&make_spread(0.10, 0.995)).unwrap();

        assert!((a.cohesion - 0.62).abs() < 0.01);
        assert!(
            cluster_merge_score(&a, &b, 0.45).is_some(),
            "same-person multi-year clusters (cent=0.80, coh=0.62) must merge"
        );
        assert!(
            cluster_merge_score(&a, &imp, 0.45).is_none(),
            "different-person clusters must stay separate"
        );
    }

    #[test]
    fn keeps_one_view_of_everybody_in_a_video() {
        let seen = |at_ms, quality, look: [f32; 2], what| Seen {
            at_ms,
            quality,
            look: look.to_vec(),
            what,
        };
        let kept = keep_distinct(
            vec![
                seen(0, 0.5, [1.0, 0.0], "rex, far away"),
                seen(5, 0.9, [1.0, 0.1], "rex"),
                seen(5, 0.4, [1.0, 0.2], "his twin beside him"),
                seen(9, 0.7, [0.0, 1.0], "a cat"),
            ],
            0.75,
        );
        assert_eq!(
            kept.iter().map(|s| s.what).collect::<Vec<_>>(),
            ["rex", "his twin beside him", "a cat"]
        );
        assert_eq!(kept[0].at_ms, 5);
    }

    /// Manual benchmark against a snapshot SQLite DB:
    /// FACE_BENCH_DB=copy.db cargo test -p shibapix-faces --release bench_recluster_db -- --ignored --nocapture
    #[test]
    #[ignore]
    fn bench_recluster_db() {
        let db = std::env::var("FACE_BENCH_DB").unwrap();
        let store = shibapix_store::Store::open(&db).unwrap();
        let rows = store.list_all_face_embeddings().unwrap();
        let (auto_ids, visible_ids) = store.person_consolidation_sets().unwrap();
        println!(
            "Loaded {} faces, {} auto persons, {} visible persons",
            rows.len(),
            auto_ids.len(),
            visible_ids.len()
        );
        for thresh in [0.54f32, 0.50, 0.48, 0.46, 0.44] {
            let t0 = std::time::Instant::now();
            let plan = recluster_auto_faces(&rows, &auto_ids, &visible_ids, thresh);
            let dt = t0.elapsed();
            let remaining = auto_ids.len().saturating_sub(plan.consolidated_persons);
            println!(
                "thresh={thresh:.2}: time={dt:?} updates={} consolidated={} remaining_auto={remaining}",
                plan.updates.len(),
                plan.consolidated_persons
            );
        }
    }
}

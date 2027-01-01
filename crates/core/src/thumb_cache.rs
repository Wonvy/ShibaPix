use std::collections::{HashMap, VecDeque};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Lower OS scheduling priority of the calling background worker thread so WebView2 UI, input,
/// GPU composition, and Tauri IPC threads always preempt heavy ONNX matrix math with zero stutter.
/// Uses `THREAD_PRIORITY_BELOW_NORMAL` (-1) on Windows so mutex dynamic priority boost still prevents
/// priority inversion when committing short SQLite transactions.
pub fn lower_current_thread_priority() {
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetCurrentThread() -> *mut std::ffi::c_void;
            fn SetThreadPriority(thread: *mut std::ffi::c_void, priority: i32) -> i32;
        }
        const THREAD_PRIORITY_BELOW_NORMAL: i32 = -1;
        unsafe {
            let _ = SetThreadPriority(GetCurrentThread(), THREAD_PRIORITY_BELOW_NORMAL);
        }
    }
}

/// Default L1 RAM budget for compressed JPEG thumbnails (64 MB holds ~3,500–5,000 thumbnails).
pub const DEFAULT_RAM_BUDGET_BYTES: usize = 64 * 1024 * 1024;
/// Maximum simultaneous on-demand thumbnail decodes to avoid saturating HDD / NAS I/O.
const MAX_CONCURRENT_DECODES: usize = 3;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheStats {
    pub ram_entries: usize,
    pub ram_bytes: usize,
    pub ram_budget_bytes: usize,
    pub ram_hits: u64,
    pub disk_hits: u64,
    pub misses: u64,
    pub disk_cache_bytes: i64,
    pub unthumbed_count: i64,
}

struct LruEntry {
    bytes: Arc<Vec<u8>>,
    stamp: u64,
}

struct LruInner {
    map: HashMap<String, LruEntry>,
    order: VecDeque<(String, u64)>,
    used_bytes: usize,
    max_bytes: usize,
    seq: u64,
}

impl LruInner {
    fn new(max_bytes: usize) -> Self {
        Self {
            map: HashMap::new(),
            order: VecDeque::new(),
            used_bytes: 0,
            max_bytes,
            seq: 0,
        }
    }

    fn get(&mut self, key: &str) -> Option<Arc<Vec<u8>>> {
        let entry = self.map.get_mut(key)?;
        self.seq += 1;
        entry.stamp = self.seq;
        let bytes = Arc::clone(&entry.bytes);
        self.order.push_back((key.to_string(), self.seq));
        if self.order.len() > 4 * self.map.len() + 1024 {
            // Every hit appends a stamp; drop the outdated ones.
            let map = &self.map;
            self.order.retain(|(k, stamp)| map.get(k).is_some_and(|e| e.stamp == *stamp));
        }
        Some(bytes)
    }

    fn put(&mut self, key: String, bytes: Arc<Vec<u8>>) {
        let sz = bytes.len();
        if sz > self.max_bytes / 4 {
            // Skip oversized entries from L1 RAM cache
            return;
        }
        if let Some(old) = self.map.remove(&key) {
            self.used_bytes = self.used_bytes.saturating_sub(old.bytes.len());
        }
        while self.used_bytes + sz > self.max_bytes {
            let Some((evict_key, evict_stamp)) = self.order.pop_front() else {
                break;
            };
            if let Some(cur) = self.map.get(&evict_key) {
                if cur.stamp == evict_stamp {
                    let removed = self.map.remove(&evict_key).unwrap();
                    self.used_bytes = self.used_bytes.saturating_sub(removed.bytes.len());
                }
            }
        }
        self.seq += 1;
        self.used_bytes += sz;
        self.map.insert(
            key.clone(),
            LruEntry {
                bytes,
                stamp: self.seq,
            },
        );
        self.order.push_back((key, self.seq));
    }

    fn clear(&mut self) {
        self.map.clear();
        self.order.clear();
        self.used_bytes = 0;
    }
}

/// Blocking concurrency limiter that serves the newest request first: after a fast scroll, what is on
/// screen now comes before everything that was scrolled past.
pub struct DecodeGate {
    state: Mutex<GateState>,
    cv: Condvar,
    limit: usize,
}

#[derive(Default)]
struct GateState {
    active: usize,
    next_ticket: u64,
    waiting: Vec<u64>,
}

impl DecodeGate {
    pub fn new(limit: usize) -> Self {
        Self {
            state: Mutex::new(GateState::default()),
            cv: Condvar::new(),
            limit: limit.max(1),
        }
    }

    pub fn acquire(&self) -> DecodePermit<'_> {
        let mut state = self.state.lock().unwrap();
        let ticket = state.next_ticket;
        state.next_ticket += 1;
        state.waiting.push(ticket);
        while state.active >= self.limit || state.waiting.last() != Some(&ticket) {
            state = self.cv.wait(state).unwrap();
        }
        state.waiting.pop();
        state.active += 1;
        // There may be another free slot for the next in line.
        self.cv.notify_all();
        DecodePermit { gate: self }
    }
}

pub struct DecodePermit<'a> {
    gate: &'a DecodeGate,
}

impl Drop for DecodePermit<'_> {
    fn drop(&mut self) {
        self.gate.state.lock().unwrap().active -= 1;
        self.gate.cv.notify_all();
    }
}

/// Multi-tier thumbnail cache:
/// - L1: Bounded in-memory LRU byte cache (zero SQLite lock, zero disk I/O)
/// - Singleflight per-key lock: deduplicates concurrent requests for the same uncached thumbnail
/// - Bounded decode gate: prevents HDD / NAS seek storms during rapid scrolling
pub struct ThumbCache {
    lru: Mutex<LruInner>,
    inflight: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    gate: DecodeGate,
    viewers: AtomicUsize,
    epoch: Instant,
    ui_busy_until_ms: AtomicU64,
    pub ram_hits: AtomicU64,
    pub disk_hits: AtomicU64,
    pub misses: AtomicU64,
}

impl ThumbCache {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            lru: Mutex::new(LruInner::new(max_bytes)),
            inflight: Mutex::new(HashMap::new()),
            gate: DecodeGate::new(MAX_CONCURRENT_DECODES),
            viewers: AtomicUsize::new(0),
            epoch: Instant::now(),
            ui_busy_until_ms: AtomicU64::new(0),
            ram_hits: AtomicU64::new(0),
            disk_hits: AtomicU64::new(0),
            misses: AtomicU64::new(0),
        }
    }

    /// Mark interactive UI activity (scroll, thumbnail load, view navigation, or user RPC) so
    /// background AI scanners yield immediately for `hold_ms` milliseconds.
    pub fn note_ui_activity(&self, hold_ms: u64) {
        let until = (self.epoch.elapsed().as_millis() as u64).saturating_add(hold_ms);
        self.ui_busy_until_ms.fetch_max(until, Ordering::Relaxed);
    }

    pub fn get_ram(&self, key: &str) -> Option<Arc<Vec<u8>>> {
        let found = self.lru.lock().unwrap().get(key);
        if found.is_some() {
            self.ram_hits.fetch_add(1, Ordering::Relaxed);
        }
        found
    }

    pub fn put_ram(&self, key: String, bytes: Arc<Vec<u8>>) {
        self.lru.lock().unwrap().put(key, bytes);
    }

    /// Drop a file whose content changed.
    pub fn forget(&self, media_id: &str) {
        let mut lru = self.lru.lock().unwrap();
        for size in ["sm", "md", "lg"] {
            if let Some(old) = lru.map.remove(&format!("{size}:{media_id}")) {
                lru.used_bytes = lru.used_bytes.saturating_sub(old.bytes.len());
            }
        }
    }

    /// Held while something on screen waits for its thumbnail.
    pub fn viewer_waiting(&self) -> ViewerGuard<'_> {
        self.viewers.fetch_add(1, Ordering::SeqCst);
        ViewerGuard(&self.viewers)
    }

    /// Called by background work before each file/frame: let on-screen UI interactions and thumbnail
    /// decodes go first without starving background progress during prolonged browsing.
    pub fn yield_to_viewer(&self) {
        for _ in 0..24 {
            if self.viewers.load(Ordering::SeqCst) == 0 {
                break;
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        for _ in 0..8 {
            let now_ms = self.epoch.elapsed().as_millis() as u64;
            if now_ms >= self.ui_busy_until_ms.load(Ordering::Relaxed) {
                break;
            }
            std::thread::sleep(Duration::from_millis(30));
        }
    }

    pub fn clear_ram(&self) {
        self.lru.lock().unwrap().clear();
    }

    /// Acquire a per-key singleflight mutex so duplicate requests for the same thumbnail coalesce.
    pub fn lock_key(&self, key: &str) -> Arc<Mutex<()>> {
        let mut map = self.inflight.lock().unwrap();
        let entry = map
            .entry(key.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone();
        // Periodically prune unreferenced locks
        if map.len() > 512 {
            map.retain(|_, v| Arc::strong_count(v) > 1);
        }
        entry
    }

    pub fn acquire_decode_slot(&self) -> DecodePermit<'_> {
        self.gate.acquire()
    }

    pub fn stats(&self, disk_cache_bytes: i64, unthumbed_count: i64) -> CacheStats {
        let lru = self.lru.lock().unwrap();
        CacheStats {
            ram_entries: lru.map.len(),
            ram_bytes: lru.used_bytes,
            ram_budget_bytes: lru.max_bytes,
            ram_hits: self.ram_hits.load(Ordering::Relaxed),
            disk_hits: self.disk_hits.load(Ordering::Relaxed),
            misses: self.misses.load(Ordering::Relaxed),
            disk_cache_bytes,
            unthumbed_count,
        }
    }
}

pub struct ViewerGuard<'a>(&'a AtomicUsize);

impl Drop for ViewerGuard<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn newest_waiting_request_goes_first() {
        let gate = DecodeGate::new(1);
        let order = Mutex::new(Vec::new());
        std::thread::scope(|s| {
            let busy = gate.acquire();
            for i in 0..3 {
                let (gate, order) = (&gate, &order);
                s.spawn(move || {
                    let _permit = gate.acquire();
                    order.lock().unwrap().push(i);
                });
                while gate.state.lock().unwrap().waiting.len() <= i {
                    std::thread::yield_now();
                }
            }
            drop(busy);
        });
        assert_eq!(*order.lock().unwrap(), [2, 1, 0]);
    }

    #[test]
    fn ram_lru_evicts_oldest_under_budget() {
        let cache = ThumbCache::new(100);
        cache.put_ram("a".into(), Arc::new(vec![1; 20]));
        cache.put_ram("b".into(), Arc::new(vec![2; 20]));
        cache.put_ram("c".into(), Arc::new(vec![3; 20]));
        cache.put_ram("d".into(), Arc::new(vec![4; 20]));
        cache.put_ram("e".into(), Arc::new(vec![5; 20]));
        // Touch "a" so "b" becomes least recently used
        assert!(cache.get_ram("a").is_some());
        cache.put_ram("f".into(), Arc::new(vec![6; 20]));
        assert!(cache.get_ram("b").is_none());
        assert!(cache.get_ram("a").is_some());
        assert!(cache.get_ram("f").is_some());
    }
}

//! Music for vlogs that may be used for free if its author is named: the catalogue of Kevin MacLeod's
//! incompetech.com, whose pieces are all under CC BY 4.0. Nothing is asked for before someone looks.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::{Core, CoreError, Result};

const SERVER: &str = "https://incompetech.com";
const CATALOGUE: &str = "/music/royalty-free/pieces.json";
const FILES: &str = "/music/royalty-free/mp3-royaltyfree/";
const LICENSE: &str = "https://creativecommons.org/licenses/by/4.0/";
/// New pieces come a few times a year.
const FRESH: Duration = Duration::from_secs(7 * 24 * 3600);
const MAX_CATALOGUE: usize = 20 << 20;
const MAX_FILE: usize = 150 << 20;
const MAX_PAGE: usize = 50;

/// As numbered by the site.
const GENRES: &[(u32, &str)] = &[
    (2, "African"),
    (3, "Blues"),
    (4, "Classical"),
    (5, "Contemporary"),
    (6, "Disco"),
    (7, "Electronica"),
    (8, "Funk"),
    (9, "Holiday"),
    (10, "Horror"),
    (11, "Jazz"),
    (12, "Latin"),
    (13, "Modern"),
    (14, "Musical"),
    (15, "Polka"),
    (16, "Pop"),
    (18, "Reggae"),
    (19, "Rock"),
    (20, "Silent Film Score"),
    (21, "Ska"),
    (22, "Soundtrack"),
    (23, "Stings"),
    (24, "Unclassifiable"),
    (25, "World"),
    (26, "Urban"),
];
pub const MOODS: &[&str] = &[
    "Action", "Aggressive", "Bouncy", "Bright", "Calming", "Dark", "Driving", "Eerie", "Epic", "Grooving", "Humorous",
    "Intense", "Mysterious", "Mystical", "Relaxed", "Somber", "Suspenseful", "Unnerving", "Uplifting",
];

pub fn genres() -> impl Iterator<Item = &'static str> {
    GENRES.iter().map(|(_, name)| *name)
}

/// As the site describes a piece.
#[derive(Deserialize)]
struct Piece {
    title: String,
    filename: String,
    length: String,
    genre: Option<String>,
    bpm: Option<String>,
    description: Option<String>,
    feel: Option<String>,
    instruments: Option<String>,
    uploaded: Option<String>,
    url: String,
    license: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Track {
    pub id: String,
    pub title: String,
    pub artist: &'static str,
    pub length_s: u32,
    pub genre: Option<&'static str>,
    pub moods: Vec<&'static str>,
    pub bpm: Option<u32>,
    pub instruments: String,
    pub description: String,
    /// To listen to before it is chosen.
    pub url: String,
    #[serde(skip)]
    uploaded: String,
}

impl Track {
    /// What the license asks for.
    pub fn credit(&self) -> String {
        format!("\"{}\" {} (incompetech.com)\nLicensed under Creative Commons: By Attribution 4.0", self.title, self.artist)
    }
}

/// What is on this computer now.
#[derive(Debug, Clone, Serialize)]
pub struct Fetched {
    pub path: String,
    pub credit: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tempo {
    Slow,
    Medium,
    Fast,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct MusicFilter {
    /// Every word has to be in the title, the instruments or the description.
    pub text: String,
    /// All of them.
    pub moods: Vec<String>,
    pub genre: Option<String>,
    pub tempo: Option<Tempo>,
    pub min_s: Option<u32>,
    pub max_s: Option<u32>,
    pub offset: usize,
    pub limit: Option<usize>,
}

#[derive(Debug, Serialize)]
pub struct Found {
    pub total: usize,
    pub tracks: Vec<Track>,
}

fn bad(message: impl Into<String>) -> CoreError {
    CoreError::BadRequest(message.into())
}

fn unreachable_now(e: impl std::fmt::Display) -> CoreError {
    CoreError::Internal(format!("The music library cannot be reached: {e}"))
}

fn seconds(clock: &str) -> Option<u32> {
    clock.split(':').try_fold(0u32, |sum, part| sum.checked_mul(60)?.checked_add(part.trim().parse().ok()?))
}

/// Only pieces with the known license, and only files of the site itself. Newest first.
fn read(json: &[u8], server: &str) -> serde_json::Result<Vec<Track>> {
    let pieces: Vec<serde_json::Value> = serde_json::from_slice(json)?;
    let mut out: Vec<Track> = pieces
        .into_iter()
        .filter_map(|v| serde_json::from_value::<Piece>(v).ok())
        .filter(|p| p.license == LICENSE && p.url.starts_with(&format!("{server}{FILES}")) && !p.url.contains(".."))
        .filter_map(|p| {
            let feel = p.feel.unwrap_or_default();
            let genre = p.genre.and_then(|g| g.trim().parse().ok());
            Some(Track {
                id: p.filename.strip_suffix(".mp3").unwrap_or(&p.filename).to_string(),
                title: p.title.trim().to_string(),
                artist: "Kevin MacLeod",
                length_s: seconds(&p.length).filter(|s| *s > 0)?,
                genre: GENRES.iter().find(|(n, _)| Some(*n) == genre).map(|(_, name)| *name),
                moods: MOODS.iter().copied().filter(|m| feel.split(',').any(|f| f.trim() == *m)).collect(),
                bpm: p.bpm.and_then(|b| b.trim().parse().ok()).filter(|b| *b > 0),
                instruments: p.instruments.unwrap_or_default(),
                description: p.description.unwrap_or_default(),
                url: p.url,
                uploaded: p.uploaded.unwrap_or_default(),
            })
        })
        .collect();
    out.sort_by(|a, b| b.uploaded.cmp(&a.uploaded));
    Ok(out)
}

impl MusicFilter {
    fn takes(&self, track: &Track) -> bool {
        let all = format!("{} {} {}", track.title, track.instruments, track.description).to_lowercase();
        let tempo = track.bpm.map(|b| match b {
            0..90 => Tempo::Slow,
            90..130 => Tempo::Medium,
            _ => Tempo::Fast,
        });
        self.text.to_lowercase().split_whitespace().all(|word| all.contains(word))
            && self.moods.iter().all(|m| track.moods.iter().any(|t| t.eq_ignore_ascii_case(m)))
            && self.genre.as_ref().is_none_or(|g| track.genre.is_some_and(|t| t.eq_ignore_ascii_case(g)))
            && self.tempo.is_none_or(|t| tempo == Some(t))
            && self.min_s.is_none_or(|s| track.length_s >= s)
            && self.max_s.is_none_or(|s| track.length_s <= s)
    }
}

fn client() -> &'static reqwest::Client {
    static CLIENT: OnceLock<reqwest::Client> = OnceLock::new();
    CLIENT.get_or_init(|| {
        reqwest::Client::builder()
            .user_agent(concat!("ShibaPix/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(30))
            .build()
            .unwrap_or_default()
    })
}

/// Writes it aside first, so that half a file is never taken for a whole one.
async fn download(url: &str, to: &Path, max: usize) -> std::result::Result<(), String> {
    let reply = client().get(url).send().await.and_then(reqwest::Response::error_for_status);
    let reply = reply.map_err(|e| e.without_url().to_string())?;
    let length = reply.content_length();
    let part = to.with_extension(format!("{}.part", uuid::Uuid::new_v4().simple()));
    let written = async {
        tokio::fs::create_dir_all(to.parent().ok_or("no folder")?).await.map_err(|e| e.to_string())?;
        let mut file = tokio::fs::File::create(&part).await.map_err(|e| e.to_string())?;
        let (mut body, mut size) = (reply.bytes_stream(), 0);
        while let Some(piece) = body.next().await {
            let piece = piece.map_err(|e| e.without_url().to_string())?;
            size += piece.len();
            if size > max {
                return Err("it is too large".to_string());
            }
            file.write_all(&piece).await.map_err(|e| e.to_string())?;
        }
        if size == 0 || length.is_some_and(|l| l != size as u64) {
            return Err("it did not arrive as a whole".into());
        }
        file.flush().await.map_err(|e| e.to_string())?;
        drop(file);
        tokio::fs::rename(&part, to).await.map_err(|e| e.to_string())
    }
    .await;
    if written.is_err() {
        let _ = tokio::fs::remove_file(&part).await;
    }
    written
}

/// The whole catalogue. An old copy is better than none while offline.
async fn catalogue(server: &str, cache: &Path) -> Result<Vec<Track>> {
    let path = cache.join("music").join("incompetech.json");
    let kept = || std::fs::read(&path).ok().and_then(|json| read(&json, server).ok()).filter(|list| !list.is_empty());
    let age = std::fs::metadata(&path).ok().and_then(|m| m.modified().ok()?.elapsed().ok());
    if let Some(list) = age.filter(|age| *age < FRESH).and_then(|_| kept()) {
        return Ok(list);
    }
    let fresh = path.with_extension("new");
    let loaded = match download(&format!("{server}{CATALOGUE}"), &fresh, MAX_CATALOGUE).await {
        Ok(()) => std::fs::read(&fresh)
            .map_err(|e| e.to_string())
            .and_then(|json| read(&json, server).map_err(|e| e.to_string()))
            .and_then(|list| if list.is_empty() { Err("its list has changed".into()) } else { Ok(list) }),
        Err(e) => Err(e),
    };
    match loaded {
        Ok(list) => {
            let _ = std::fs::rename(&fresh, &path);
            Ok(list)
        }
        Err(e) => {
            let _ = std::fs::remove_file(&fresh);
            kept().ok_or_else(|| unreachable_now(e))
        }
    }
}

async fn fetch(server: &str, cache: &Path, dir: &Path, id: &str) -> Result<Fetched> {
    let list = catalogue(server, cache).await?;
    let track = list.iter().find(|t| t.id == id).ok_or_else(|| bad(format!("There is no music with the id '{id}'")))?;
    let name: String = track.id.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { '_' } else { c }).collect();
    let path = dir.join(format!("{}.mp3", name.trim_matches([' ', '.'])));
    if !path.is_file() {
        download(&track.url, &path, MAX_FILE).await.map_err(unreachable_now)?;
    }
    Ok(Fetched { path: path.to_string_lossy().into_owned(), credit: track.credit() })
}

impl Core {
    async fn music_list(&self) -> Result<Arc<Vec<Track>>> {
        static LIST: Mutex<Option<Arc<Vec<Track>>>> = Mutex::new(None);
        if let Some(list) = LIST.lock().unwrap().clone() {
            return Ok(list);
        }
        let list = Arc::new(catalogue(SERVER, &self.cache_dir()).await?);
        *LIST.lock().unwrap() = Some(Arc::clone(&list));
        Ok(list)
    }

    pub async fn find_music(&self, filter: &MusicFilter) -> Result<Found> {
        let list = self.music_list().await?;
        let fits: Vec<&Track> = list.iter().filter(|t| filter.takes(t)).collect();
        let limit = filter.limit.unwrap_or(30).clamp(1, MAX_PAGE);
        Ok(Found { total: fits.len(), tracks: fits.into_iter().skip(filter.offset).take(limit).cloned().collect() })
    }

    /// Downloads a piece, once. It stays with the app's data, since drafts need it later.
    pub async fn fetch_music(&self, id: &str) -> Result<Fetched> {
        fetch(SERVER, &self.cache_dir(), &self.music_dir(), id).await
    }

    fn music_dir(&self) -> PathBuf {
        self.data_dir.join("music")
    }
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use axum::http::{StatusCode, Uri};
    use serde_json::json;

    use super::*;

    fn piece(server: &str, title: &str, extra: serde_json::Value) -> serde_json::Value {
        let mut piece = json!({
            "title": title, "filename": format!("{title}.mp3"), "length": "00:02:05", "genre": "11", "bpm": "104",
            "feel": "Bright, Relaxed", "instruments": "Piano", "description": null, "uploaded": "2020-01-01",
            "url": format!("{server}{FILES}{}.mp3", title.replace(' ', "%20")), "license": LICENSE,
        });
        piece.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        piece
    }

    #[test]
    fn reads_only_what_may_be_used() {
        let list = json!([
            piece("https://a", "Old", json!({})),
            piece("https://a", "New", json!({ "uploaded": "2026-01-01", "bpm": null, "feel": null, "genre": "99" })),
            piece("https://a", "Other license", json!({ "license": "https://example.org/pay" })),
            piece("https://b", "Other site", json!({})),
            piece("https://a", "Outside", json!({ "url": format!("https://a{FILES}../../x.mp3") })),
            piece("https://a", "No length", json!({ "length": "?" })),
            { "title": "broken" },
        ]);
        let list = read(list.to_string().as_bytes(), "https://a").unwrap();
        assert_eq!(list.iter().map(|t| &*t.title).collect::<Vec<_>>(), ["New", "Old"]);
        assert_eq!((list[0].bpm, list[0].genre, list[0].moods.len()), (None, None, 0));
        assert_eq!((list[1].length_s, list[1].genre, &*list[1].moods), (125, Some("Jazz"), &["Bright", "Relaxed"][..]));
        assert!(list[1].credit().starts_with("\"Old\" Kevin MacLeod (incompetech.com)\nLicensed under Creative Commons"));
    }

    #[test]
    fn filters_match_together() {
        let list = json!([piece("https://a", "Morning Walk", json!({}))]);
        let track = &read(list.to_string().as_bytes(), "https://a").unwrap()[0];
        let takes = |f: serde_json::Value| serde_json::from_value::<MusicFilter>(f).unwrap().takes(track);
        assert!(takes(json!({})));
        assert!(takes(json!({ "text": "PIANO walk", "moods": ["bright", "Relaxed"], "genre": "Jazz", "tempo": "medium", "min_s": 125, "max_s": 125 })));
        for no in [
            json!({ "text": "walk guitar" }),
            json!({ "moods": ["Bright", "Dark"] }),
            json!({ "genre": "Rock" }),
            json!({ "tempo": "slow" }),
            json!({ "min_s": 126 }),
            json!({ "max_s": 124 }),
        ] {
            assert!(!takes(no.clone()), "{no}");
        }
    }

    #[tokio::test]
    async fn downloads_once_and_works_offline_later() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let server = format!("http://{}", listener.local_addr().unwrap());
        let (asked, online) = (Arc::new(AtomicUsize::new(0)), Arc::new(AtomicBool::new(true)));
        let list = json!([piece(&server, "Morning Walk", json!({})), piece(&server, "Gone", json!({}))]).to_string();
        let (counter, up) = (Arc::clone(&asked), Arc::clone(&online));
        let app = axum::Router::new().fallback(move |uri: Uri| {
            counter.fetch_add(1, Ordering::SeqCst);
            let reply = match uri.path() {
                _ if !up.load(Ordering::SeqCst) => (StatusCode::BAD_GATEWAY, String::new()),
                CATALOGUE => (StatusCode::OK, list.clone()),
                path if path.ends_with("Morning%20Walk.mp3") => (StatusCode::OK, "sound".into()),
                _ => (StatusCode::NOT_FOUND, "no".into()),
            };
            async move { reply }
        });
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });

        let tmp = tempfile::tempdir().unwrap();
        let (cache, dir) = (tmp.path().join("cache"), tmp.path().join("music"));
        let got = fetch(&server, &cache, &dir, "Morning Walk").await.unwrap();
        assert_eq!(std::fs::read(&got.path).unwrap(), b"sound");
        assert!(got.credit.contains("Morning Walk"));
        fetch(&server, &cache, &dir, "Morning Walk").await.unwrap();
        assert_eq!(asked.load(Ordering::SeqCst), 2, "the list and the file, each once");

        assert!(fetch(&server, &cache, &dir, "Gone").await.is_err());
        assert!(fetch(&server, &cache, &dir, "../x").await.is_err());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1, "nothing half is left");

        // Offline, with a list that is too old.
        online.store(false, Ordering::SeqCst);
        let kept = cache.join("music").join("incompetech.json");
        let old = std::time::SystemTime::now() - FRESH * 2;
        std::fs::File::options().write(true).open(&kept).unwrap().set_modified(old).unwrap();
        assert_eq!(catalogue(&server, &cache).await.unwrap().len(), 2);
        std::fs::remove_file(&kept).unwrap();
        assert!(catalogue(&server, &cache).await.is_err());
    }
}

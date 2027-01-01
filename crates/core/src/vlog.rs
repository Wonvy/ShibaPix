//! Vlogs: an edit plan that a rule makes and that people and assistants can change, and the video
//! that comes out of it. The photos and videos themselves are only read.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::json;
use shibapix_media::film::{self, Film, Scene, Source, Tools};
use shibapix_media::video;
use shibapix_storage::files::place;
use shibapix_store::{Job, MediaFilter, MediaItem, VlogRow};

use crate::export::MAX_PROBLEMS;
use crate::pick::sharpness;
use crate::queue::{Finished, JobControl, Outcome};
use crate::{Core, CoreError, Event, Result};

pub const MAX_SHOTS: usize = 200;
pub const MAX_MS: i64 = 10 * 60_000;
pub const MIN_SHOT_MS: i64 = 500;
pub const MAX_SHOT_MS: i64 = 60_000;
const PHOTO_MS: i64 = 3_000;
const CLIP_MS: i64 = 5_000;
/// Previews have their long side this long.
const PREVIEW: u32 = 640;

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Aspect {
    #[default]
    #[serde(rename = "16:9")]
    Wide,
    #[serde(rename = "9:16")]
    Tall,
    #[serde(rename = "1:1")]
    Square,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Quality {
    #[default]
    #[serde(rename = "1080p")]
    Full,
    #[serde(rename = "720p")]
    Small,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Transition {
    #[default]
    Fade,
    Cut,
    FadeBlack,
    SlideLeft,
    SlideRight,
    SlideUp,
    WipeLeft,
    Zoom,
}

impl From<Transition> for film::Transition {
    fn from(value: Transition) -> Self {
        match value {
            Transition::Fade => Self::Fade,
            Transition::Cut => Self::Cut,
            Transition::FadeBlack => Self::FadeBlack,
            Transition::SlideLeft => Self::SlideLeft,
            Transition::SlideRight => Self::SlideRight,
            Transition::SlideUp => Self::SlideUp,
            Transition::WipeLeft => Self::WipeLeft,
            Transition::Zoom => Self::Zoom,
        }
    }
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Shot {
    pub media_id: String,
    /// Where a clip begins.
    #[serde(default)]
    pub start_ms: i64,
    pub length_ms: i64,
    #[serde(default)]
    pub caption: String,
    /// Whether a clip is heard.
    #[serde(default = "yes")]
    pub sound: bool,
    /// Transition entering this shot from the previous one; `None` follows `Plan.transition`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub transition: Option<Transition>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Plan {
    pub title: String,
    pub subtitle: String,
    pub aspect: Aspect,
    pub quality: Quality,
    pub music: Option<String>,
    /// Who the music is by, shown at the end; many licenses ask for that.
    pub music_credit: String,
    pub transition: Transition,
    pub shots: Vec<Shot>,
}

/// What an editor has to know about a photo or video.
#[derive(Debug, Clone, Serialize)]
pub struct ShotMedia {
    pub video: bool,
    pub duration_ms: Option<i64>,
    pub file_name: String,
    pub width: i32,
    pub height: i32,
}

#[derive(Debug, Clone, Serialize)]
pub struct Vlog {
    pub id: String,
    pub version: i64,
    pub plan: Plan,
    /// By id; empty in lists.
    pub media: HashMap<String, ShotMedia>,
    pub duration_ms: i64,
    pub output_path: Option<String>,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Suggest {
    /// Chosen by the user: all are used if they fit.
    #[serde(default)]
    pub ids: Vec<String>,
    /// Or everything between these, of which the best is taken. Unix seconds, both included.
    #[serde(default)]
    pub from: Option<i64>,
    #[serde(default)]
    pub to: Option<i64>,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub target_s: Option<i64>,
}

/// What a job needs, even if the draft is changed or deleted meanwhile.
#[derive(Debug, Serialize, Deserialize)]
struct Render {
    vlog_id: String,
    plan: Plan,
    dir: String,
}

fn bad(message: impl Into<String>) -> CoreError {
    CoreError::BadRequest(message.into())
}

fn failed(e: impl std::fmt::Display) -> CoreError {
    CoreError::Internal(e.to_string())
}

impl Plan {
    pub fn duration_ms(&self) -> i64 {
        let scenes: Vec<(i64, film::Transition)> = self
            .shots
            .iter()
            .map(|s| (s.length_ms, s.transition.unwrap_or(self.transition).into()))
            .collect();
        film::duration_ms_for(&scenes)
    }

    fn check(&self) -> Result<()> {
        if self.shots.len() > MAX_SHOTS {
            return Err(bad(format!("{} shots, but at most {MAX_SHOTS} are possible", self.shots.len())));
        }
        for (i, shot) in self.shots.iter().enumerate() {
            if !(MIN_SHOT_MS..=MAX_SHOT_MS).contains(&shot.length_ms) || shot.start_ms < 0 {
                return Err(bad(format!("shot {}: a shot takes 0.5 to 60 seconds and cannot start before 0", i + 1)));
            }
        }
        if self.duration_ms() > MAX_MS {
            return Err(bad(format!("it would be {} seconds long, but at most 600 are possible", self.duration_ms() / 1000)));
        }
        let long = |text: &str, max: usize| text.chars().count() > max;
        if long(&self.title, 100) || long(&self.subtitle, 100) || self.shots.iter().any(|s| long(&s.caption, 200)) {
            return Err(bad("a title takes up to 100 characters, a caption up to 200"));
        }
        if long(&self.music_credit, 300) {
            return Err(bad("the credit for the music takes up to 300 characters"));
        }
        if self.music.as_ref().is_some_and(|m| !Path::new(m).is_absolute()) {
            return Err(bad("the music has to be a full path"));
        }
        Ok(())
    }

    /// Nothing starts or ends outside its video.
    fn fit_clips(&mut self, items: &HashMap<String, MediaItem>) {
        for shot in &mut self.shots {
            let Some(item) = items.get(&shot.media_id) else { continue };
            if item.media_type != "video" {
                shot.start_ms = 0;
            } else if let Some(whole) = item.duration_ms.filter(|ms| *ms > 0) {
                shot.start_ms = shot.start_ms.min(whole - MIN_SHOT_MS).max(0);
                shot.length_ms = shot.length_ms.min(whole - shot.start_ms).max(MIN_SHOT_MS);
            }
        }
    }

    fn size(&self) -> (u32, u32) {
        let short = if self.quality == Quality::Full { 1080 } else { 720 };
        match self.aspect {
            Aspect::Wide => (short * 16 / 9, short),
            Aspect::Tall => (short, short * 16 / 9),
            Aspect::Square => (short, short),
        }
    }
}

fn from_row(row: VlogRow) -> Vlog {
    let plan: Plan = serde_json::from_value(row.plan).unwrap_or_default();
    Vlog {
        id: row.id,
        version: row.version,
        duration_ms: plan.duration_ms(),
        plan,
        media: HashMap::new(),
        output_path: row.output_path,
        updated_at: row.updated_at,
    }
}

/// A title may have what a file name may not.
fn file_name(title: &str) -> String {
    let clean: String =
        title.chars().map(|c| if c.is_control() || "<>:\"/\\|?*".contains(c) { ' ' } else { c }).take(80).collect();
    let clean = clean.split_whitespace().collect::<Vec<_>>().join(" ");
    match clean.trim_matches(|c| c == '.' || c == ' ') {
        "" => format!("Vlog {}.mp4", chrono::Local::now().format("%Y-%m-%d")),
        name => format!("Vlog {name}.mp4"),
    }
}

/// Where the calmest and sharpest `length` of a clip starts.
fn best_start(frames: &[(i64, f32)], whole: i64, length: i64) -> i64 {
    let last = whole - length;
    if last <= 0 {
        return 0;
    }
    // Phones are often still being raised or lowered at the ends.
    let margin = (whole / 20).clamp(0, 800).min(last / 2);
    let starts = (0..=8).map(|i| margin + (last - 2 * margin) * i / 8);
    let value = |start: i64| {
        let inside: Vec<f32> =
            frames.iter().filter(|(at, _)| (start..=start + length).contains(at)).map(|(_, s)| *s).collect();
        if inside.is_empty() { 0.0 } else { inside.iter().sum::<f32>() / inside.len() as f32 }
    };
    starts.map(|s| (s, value(s))).fold((margin, f32::MIN), |a, b| if b.1 > a.1 + 0.05 { b } else { a }).0
}

impl Core {
    fn items_by_id<'a>(&self, ids: impl Iterator<Item = &'a String>) -> Result<HashMap<String, MediaItem>> {
        let filter = MediaFilter { ids: Some(ids.cloned().collect()), ..Default::default() };
        let items = self.reader.lock().unwrap().list_media(&filter)?;
        Ok(items.into_iter().map(|m| (m.id.clone(), m)).collect())
    }

    /// The part of a clip that is worth showing: where it starts and how long it is.
    pub(crate) fn best_part(&self, item: &mut MediaItem) -> (i64, i64) {
        self.complete_video(item);
        let Some(whole) = item.duration_ms.filter(|ms| *ms > 0) else { return (0, CLIP_MS) };
        let length = whole.clamp(MIN_SHOT_MS, CLIP_MS);
        if whole <= length + 500 {
            return (0, length);
        }
        let ffmpeg = self.custom_ffmpeg_locked(&self.reader.lock().unwrap());
        let frames = {
            let _slot = self.thumb_cache.acquire_decode_slot();
            video::sample_frames(Path::new(&item.abs_path), ffmpeg.as_deref(), 320)
        };
        let seen: Vec<_> = frames.unwrap_or_default().iter().map(|(at, img)| (*at, sharpness(img))).collect();
        (best_start(&seen, whole, length), length)
    }

    pub fn list_vlogs(&self) -> Result<Vec<Vlog>> {
        Ok(self.reader.lock().unwrap().list_vlogs()?.into_iter().map(from_row).collect())
    }

    pub fn get_vlog(&self, id: &str) -> Result<Vlog> {
        let row = self.store.lock().unwrap().get_vlog(id)?;
        let mut vlog = row.map(from_row).ok_or_else(|| bad(format!("There is no vlog with the id '{id}'")))?;
        let items = self.items_by_id(vlog.plan.shots.iter().map(|s| &s.media_id))?;
        let known = |m: MediaItem| ShotMedia {
            video: m.media_type == "video",
            duration_ms: m.duration_ms,
            file_name: m.file_name,
            width: m.width,
            height: m.height,
        };
        vlog.media = items.into_iter().map(|(id, m)| (id, known(m))).collect();
        Ok(vlog)
    }

    /// Makes a new draft, or changes the one that has this version.
    pub fn save_vlog(&self, known: Option<(&str, i64)>, mut plan: Plan) -> Result<Vlog> {
        plan.fit_clips(&self.items_by_id(plan.shots.iter().map(|s| &s.media_id))?);
        plan.check()?;
        let value = serde_json::to_value(&plan)?;
        let id = {
            let store = self.store.lock().unwrap();
            match known {
                None => store.add_vlog(&value)?,
                Some((id, version)) if store.save_vlog(id, version, &value)? => id.to_string(),
                Some((id, _)) if store.get_vlog(id)?.is_some() => {
                    return Err(bad("This vlog was changed meanwhile. Read it again first"));
                }
                Some((id, _)) => return Err(bad(format!("There is no vlog with the id '{id}'"))),
            }
        };
        self.emit(Event::VlogsChanged);
        self.get_vlog(&id)
    }

    /// The last video that was made of a draft.
    pub fn vlog_file(&self, id: &str) -> Result<PathBuf> {
        let row = self.reader.lock().unwrap().get_vlog(id)?;
        row.and_then(|r| r.output_path).map(PathBuf::from).ok_or_else(|| bad("there is no video yet"))
    }

    /// The background music file chosen for a draft, plus its audio MIME type.
    /// When `force_wav` is true (or for formats webviews cannot decode natively like WMA),
    /// decodes via Windows Media Foundation / FFmpeg into a cached WAV preview file.
    pub fn vlog_music_file(&self, id: &str, force_wav: bool) -> Result<(PathBuf, String)> {
        let row = self.reader.lock().unwrap().get_vlog(id)?;
        let Some(row) = row else {
            return Err(bad("there is no such vlog"));
        };
        let plan: Plan = serde_json::from_value(row.plan).unwrap_or_default();
        let Some(music) = plan.music else {
            return Err(bad("this vlog has no music"));
        };
        let path = PathBuf::from(&music);
        if !path.is_file() {
            return Err(bad("music file not found"));
        }
        let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        if force_wav || ext == "wma" {
            let meta = std::fs::metadata(&path)?;
            let mtime = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_secs());
            let mut hash: u64 = 0xcbf29ce484222325;
            for byte in format!("{}|{}|{}", music, meta.len(), mtime).bytes() {
                hash ^= u64::from(byte);
                hash = hash.wrapping_mul(0x100000001b3);
            }
            let cached = self.cache_dir().join("vlog_music").join(format!("{hash:016x}.wav"));
            if !cached.is_file() {
                film::decode_audio_to_wav(&path, &cached, &self.film_tools()).map_err(failed)?;
            }
            return Ok((cached, "audio/wav".to_string()));
        }
        let mime = match ext.as_str() {
            "mp3" => "audio/mpeg",
            "m4a" => "audio/mp4",
            "aac" => "audio/aac",
            "wav" => "audio/wav",
            "flac" => "audio/flac",
            "ogg" | "opus" => "audio/ogg",
            _ => "audio/mpeg",
        };
        Ok((path, mime.to_string()))
    }

    pub fn delete_vlog(&self, id: &str) -> Result<()> {
        self.store.lock().unwrap().delete_vlog(id)?;
        self.emit(Event::VlogsChanged);
        Ok(())
    }

    /// Shots of these, in this order, to add to a plan.
    pub fn shots_for(&self, ids: &[String]) -> Result<Vec<Shot>> {
        if ids.len() > MAX_SHOTS {
            return Err(bad(format!("{} shots, but at most {MAX_SHOTS} are possible", ids.len())));
        }
        let mut items = self.items_by_id(ids.iter())?;
        Ok(ids
            .iter()
            .filter_map(|id| items.remove(id))
            .filter(|m| m.media_type != "audio")
            .map(|mut m| self.shot_of(&mut m))
            .collect())
    }

    fn shot_of(&self, item: &mut MediaItem) -> Shot {
        let (start_ms, length_ms) = if item.media_type == "video" { self.best_part(item) } else { (0, PHOTO_MS) };
        Shot { media_id: item.id.clone(), start_ms, length_ms, caption: String::new(), sound: true, transition: None }
    }

    /// A first plan by rule: the best of it in order of time, photos three seconds, clips up to five.
    pub fn suggest_vlog(&self, wish: Suggest) -> Result<Vlog> {
        let target = wish.target_s.unwrap_or(60).clamp(5, MAX_MS / 1000) * 1000;
        let chosen = !wish.ids.is_empty();
        let filter = MediaFilter {
            ids: chosen.then_some(wish.ids.clone()),
            taken_from: wish.from,
            taken_to: wish.to.map(|t| t + 1),
            no_screenshots: (!chosen).then_some(true),
            sort: Some("taken_asc".into()),
            ..Default::default()
        };
        if !chosen && (wish.from.is_none() || wish.to.is_none()) {
            return Err(bad("a vlog needs photos or a period"));
        }
        let mut items = self.reader.lock().unwrap().list_media(&filter)?;
        items.retain(|m| !m.abs_path.starts_with("r2://") && m.media_type != "audio");
        if items.is_empty() {
            return Err(bad("there are no photos or videos on this computer to use"));
        }
        // Everything the user chose, as long as it stays watchable.
        let all = chosen && items.len() <= 100;
        let mut picked: Vec<(MediaItem, f32)> = if all {
            items.into_iter().map(|m| (m, 0.0)).collect()
        } else {
            self.pick_best(items, ((target / 2_500) as usize).clamp(3, MAX_SHOTS))?
        };
        let tall = picked.iter().filter(|(m, _)| m.height > m.width).count();
        let mut plan = Plan {
            title: wish.title.chars().take(100).collect(),
            aspect: if tall * 10 > picked.len() * 7 { Aspect::Tall } else { Aspect::Wide },
            ..Default::default()
        };
        plan.shots = picked.iter_mut().map(|(item, _)| self.shot_of(item)).collect();
        // Clips are longer than photos: the least good ones go until it fits.
        while !all && plan.shots.len() > 3 && plan.duration_ms() > target + 2_000 {
            let least = picked.iter().enumerate().min_by(|a, b| a.1.1.total_cmp(&b.1.1)).map_or(0, |(i, _)| i);
            picked.remove(least);
            plan.shots.remove(least);
        }
        self.save_vlog(None, plan)
    }

    fn film_tools(&self) -> Tools {
        let ffmpeg = self.custom_ffmpeg_locked(&self.reader.lock().unwrap());
        Tools { cache_dir: self.cache_dir(), ffmpeg }
    }

    /// What to draw, and what is missing for it.
    fn film_of(&self, plan: &Plan, (width, height): (u32, u32)) -> Result<(Film, Vec<String>)> {
        let mut plan = plan.clone();
        let items = self.items_by_id(plan.shots.iter().map(|s| &s.media_id))?;
        plan.fit_clips(&items);
        plan.check()?;
        let ids: Vec<String> = items.keys().cloned().collect();
        let faces = self.reader.lock().unwrap().main_faces(&ids)?;
        let (mut scenes, mut problems) = (Vec::new(), Vec::new());
        for (i, shot) in plan.shots.into_iter().enumerate() {
            let Some(item) = items.get(&shot.media_id) else {
                problems.push(format!("shot {}: no longer in the library", i + 1));
                continue;
            };
            if item.abs_path.starts_with("r2://") {
                problems.push(format!("{}: only in cloud storage", item.file_name));
                continue;
            }
            if item.media_type == "audio" {
                problems.push(format!("{}: audio files cannot be used as video shots", item.file_name));
                continue;
            }
            let path = PathBuf::from(&item.abs_path);
            let source = if item.media_type == "video" {
                Source::Clip { path, from_ms: shot.start_ms }
            } else {
                Source::Photo { path, format: item.format.clone(), focus: faces.get(&item.id).map(|f| f.1) }
            };
            let default_transition = plan.transition;
            let transition = shot.transition.unwrap_or(default_transition).into();
            scenes.push(Scene { source, length_ms: shot.length_ms, caption: shot.caption, sound: shot.sound, transition });
        }
        if scenes.is_empty() {
            return Err(bad(problems.into_iter().next().unwrap_or("this vlog has no shots yet".into())));
        }
        let film = Film {
            width,
            height,
            scenes,
            title: plan.title,
            subtitle: plan.subtitle,
            credit: if plan.music.is_some() { plan.music_credit } else { String::new() },
            music: plan.music.map(PathBuf::from),
        };
        Ok((film, problems))
    }

    /// How it looks in the middle of these shots, small.
    pub fn vlog_stills(&self, plan: &Plan, shots: &[usize]) -> Result<Vec<(usize, Option<image::RgbImage>)>> {
        let (w, h) = plan.size();
        let small = |v: u32| (v * PREVIEW / w.max(h)) & !1;
        let tools = self.film_tools();
        let mut out = Vec::with_capacity(shots.len());
        for &i in shots {
            let Some(shot) = plan.shots.get(i) else { return Err(bad("there is no such shot")) };
            // Only this one is drawn; the title belongs to the first.
            let (title, subtitle) = if i == 0 { (&*plan.title, &*plan.subtitle) } else { ("", "") };
            let mut one = Plan { title: title.into(), subtitle: subtitle.into(), shots: vec![shot.clone()], ..plan.clone() };
            if i + 1 < plan.shots.len() {
                one.music_credit.clear();
            }
            let img = self.film_of(&one, (small(w), small(h))).and_then(|(film, _)| {
                film::still(&film, shot.length_ms.min(3_000) / 2, &tools).map_err(failed)
            });
            if let Err(e) = &img {
                tracing::info!("shot {} cannot be shown: {e}", i + 1);
            }
            out.push((i, img.ok()));
        }
        Ok(out)
    }

    /// Queues the video. It gets the plan as it is now.
    pub fn start_vlog(&self, id: &str, dir: Option<String>) -> Result<Job> {
        let vlog = self.get_vlog(id)?;
        let dir = match dir {
            Some(dir) if !Path::new(&dir).is_absolute() => return Err(bad(format!("Not a full path: {dir}"))),
            Some(dir) => dir,
            None => self.ai_export_dir()?.to_string_lossy().into_owned(),
        };
        self.film_of(&vlog.plan, vlog.plan.size())?;
        let params = Render { vlog_id: vlog.id, plan: vlog.plan, dir };
        let job = self.store.lock().unwrap().create_job("vlog", None, None, None, &serde_json::to_value(&params)?, 0)?;
        self.wake_queue();
        self.emit(Event::JobUpdated { job_id: job.id.clone() });
        Ok(job)
    }

    fn render_vlog(&self, wish: &Render, job: &Job, control: &JobControl) -> Result<Option<Finished>> {
        let (film, mut problems) = self.film_of(&wish.plan, wish.plan.size())?;
        let dir = PathBuf::from(&wish.dir);
        std::fs::create_dir_all(&dir)?;
        let part = dir.join(format!(".shibapix-{}.part.mp4", job.id));
        let done = film::render(&film, &part, &self.film_tools(), &|p| control.report(self, &job.id, p));
        let done = match done {
            Ok(Some(done)) => done,
            other => {
                let _ = std::fs::remove_file(&part);
                return other.map(|_| None).map_err(failed);
            }
        };
        let bytes = part.metadata()?.len();
        // No size and no hash: a new video is never taken for one that is there.
        let placed = place(&dir, &part, &file_name(&wish.plan.title), 0, "").inspect_err(|_| {
            let _ = std::fs::remove_file(&part);
        })?;
        let path = placed.path().to_string_lossy().into_owned();
        self.store.lock().unwrap().set_vlog_output(&wish.vlog_id, &path)?;
        self.emit(Event::VlogsChanged);
        problems.extend(done.problems);
        let count = problems.len();
        problems.truncate(MAX_PROBLEMS);
        Ok(Some(Finished {
            bytes: bytes as i64,
            path: Some(path.clone()),
            problem: (count > 0).then(|| problems.join("\n")),
            result: Some(json!({
                "path": path,
                "duration_s": done.duration_ms as f64 / 1000.0,
                "bytes": bytes,
                "problems": problems,
            })),
        }))
    }
}

pub(crate) async fn run(core: &Arc<Core>, job: &Job, control: &Arc<JobControl>) -> Outcome {
    let mut params = job.params.clone();
    if let Some(p) = params.as_object_mut() {
        p.remove("result"); // of an earlier attempt
    }
    let wish: Render = serde_json::from_value(params).map_err(|e| e.to_string())?;
    let (core, control, job) = (Arc::clone(core), Arc::clone(control), job.clone());
    tokio::task::spawn_blocking(move || core.render_vlog(&wish, &job, &control))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shot(length_ms: i64) -> Shot {
        Shot { media_id: "a".into(), start_ms: 0, length_ms, caption: String::new(), sound: true, transition: None }
    }

    #[test]
    fn plans_have_limits() {
        let plan = |shots| Plan { shots, ..Default::default() };
        assert!(plan(vec![]).check().is_ok());
        assert!(plan(vec![shot(3_000); 3]).check().is_ok());
        assert!(plan(vec![shot(100)]).check().is_err());
        assert!(plan(vec![shot(60_000); 11]).check().is_err());
        assert!(plan(vec![shot(500); 201]).check().is_err());
        assert!(Plan { music: Some("a.mp3".into()), ..Default::default() }.check().is_err());
        assert!(Plan { title: "字".repeat(101), ..Default::default() }.check().is_err());
        assert_eq!(plan(vec![shot(3_000); 3]).duration_ms(), 8_000);
    }

    #[test]
    fn titles_become_file_names() {
        assert_eq!(file_name("京都 / 10月: 秋?"), "Vlog 京都 10月 秋.mp4");
        assert_eq!(file_name("con"), "Vlog con.mp4");
        assert!(file_name(" .. ").starts_with("Vlog 20"));
    }

    #[test]
    fn takes_the_sharp_part_of_a_clip() {
        let frames: Vec<_> = (0..10).map(|i| (i * 2_000 + 1_000, if (6..9).contains(&i) { 5.0 } else { 2.0 })).collect();
        let start = best_start(&frames, 20_000, 5_000);
        assert!((11_000..=13_500).contains(&start), "{start}");
        assert_eq!(best_start(&[], 20_000, 5_000), 800);
        assert_eq!(best_start(&frames, 4_000, 5_000), 0);
    }
}

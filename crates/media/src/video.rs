//! Still pictures out of a video: with FFmpeg if there is one, otherwise with what Windows has built in.

use std::path::Path;

use image::DynamicImage;

use crate::scanner::probe_video;
use crate::{MediaError, Result, resolve_binary};

/// A picture and where in the video it is, in milliseconds.
pub type Frame = (i64, DynamicImage);

/// Pictures spread over the whole video, upright, none larger than `max_dim`.
pub fn sample_frames(path: &Path, custom_ffmpeg: Option<&str>, max_dim: u32) -> Result<Vec<Frame>> {
    // Up to a second early will do: whole pictures are far apart, and those between take long to work out.
    frames(path, custom_ffmpeg, max_dim, 1_000, &spread)
}

/// The picture at exactly this time.
pub fn frame_at(path: &Path, custom_ffmpeg: Option<&str>, max_dim: u32, at_ms: i64) -> Result<DynamicImage> {
    let found = frames(path, custom_ffmpeg, max_dim, 0, &|_| vec![at_ms])
        .and_then(|list| list.into_iter().next().ok_or_else(unreadable));
    match found {
        // Shorter than that.
        Err(_) if at_ms > 0 => frame_at(path, custom_ffmpeg, max_dim, 0),
        other => other.map(|(_, img)| img),
    }
}

/// One picture every five seconds, but at least three and at most 16.
fn spread(duration_ms: i64) -> Vec<i64> {
    if duration_ms <= 0 {
        return vec![0];
    }
    let duration = duration_ms;
    let count = (duration / 5_000).clamp(3, 16);
    (0..count).map(|i| duration * (2 * i + 1) / (2 * count)).collect()
}

/// Size as shown and length of a video.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct VideoFacts {
    pub width: i32,
    pub height: i32,
    pub duration_ms: i64,
}

/// For computers without FFmpeg. `None` if the system cannot read the video either.
pub fn system_facts(path: &Path) -> Option<VideoFacts> {
    #[cfg(windows)]
    return windows_media::facts(path).ok().filter(|f| f.duration_ms > 0);
    #[cfg(not(windows))]
    {
        let _ = path;
        None
    }
}

fn unreadable() -> MediaError {
    MediaError::Unsupported("no picture could be read from this video".into())
}

fn frames(
    path: &Path,
    custom_ffmpeg: Option<&str>,
    max_dim: u32,
    early_ms: i64,
    times: &dyn Fn(i64) -> Vec<i64>,
) -> Result<Vec<Frame>> {
    // A drive that went away is not a broken video.
    std::fs::File::open(path)?;
    let with_ffmpeg = match resolve_binary(custom_ffmpeg, "ffmpeg") {
        Some(bin) => {
            let duration = probe_video(path, custom_ffmpeg).duration_ms.unwrap_or(0);
            let list: Vec<Frame> = times(duration)
                .into_iter()
                .filter_map(|at| Some((at, ffmpeg_frame(&bin, path, at, max_dim)?)))
                .collect();
            if list.is_empty() { Err(unreadable()) } else { Ok(list) }
        }
        None => Err(MediaError::FfmpegMissing("FFmpeg is needed to look into this video".into())),
    };
    #[cfg(windows)]
    let with_ffmpeg = with_ffmpeg.or_else(|e| match windows_media::frames(path, max_dim, early_ms, times) {
        Ok(list) if !list.is_empty() => Ok(list),
        Ok(_) => Err(e),
        Err(reason) => {
            tracing::info!("Windows cannot read {}: {reason}", path.display());
            Err(e)
        }
    });
    with_ffmpeg
}

fn ffmpeg_frame(bin: &Path, path: &Path, at_ms: i64, max_dim: u32) -> Option<DynamicImage> {
    let out = crate::tool_command(bin)
        .args(["-v", "error", "-ss", &format!("{:.3}", at_ms as f64 / 1000.0), "-i"])
        .arg(path)
        .args(["-frames:v", "1", "-vf"])
        .arg(format!("scale='min({max_dim},iw)':'min({max_dim},ih)':force_original_aspect_ratio=decrease"))
        .args(["-q:v", "3", "-f", "image2pipe", "-c:v", "mjpeg", "-"])
        .stdin(std::process::Stdio::null())
        .output()
        .ok()?;
    image::load_from_memory(&out.stdout).ok()
}

#[cfg(windows)]
mod windows_media {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use std::sync::OnceLock;

    use image::{DynamicImage, RgbaImage};
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
    use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};
    use windows::core::{GUID, PCWSTR, Result};

    use super::Frame;
    use crate::thumbs::fast_resize_fit;

    const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
    /// Windows counts in steps of 100 ns.
    const PER_MS: i64 = 10_000;

    struct Com(bool);

    impl Com {
        fn start() -> Self {
            // Fails harmlessly if this thread already uses it in another way.
            Self(unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok())
        }
    }

    impl Drop for Com {
        fn drop(&mut self) {
            if self.0 {
                unsafe { CoUninitialize() };
            }
        }
    }

    pub fn frames(path: &Path, max_dim: u32, early_ms: i64, times: &dyn Fn(i64) -> Vec<i64>) -> Result<Vec<Frame>> {
        let _com = start()?;
        // The simple converter leaves pictures as they are stored. The advanced one is needed for HDR.
        let list = read(path, max_dim, early_ms, times, &MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING);
        match list {
            Ok(list) if !list.is_empty() => Ok(list),
            _ => read(path, max_dim, early_ms, times, &MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING),
        }
    }

    pub fn facts(path: &Path) -> Result<super::VideoFacts> {
        let _com = start()?;
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        // SAFETY: plain calls into Media Foundation; the path outlives them.
        unsafe {
            let reader = MFCreateSourceReaderFromURL(PCWSTR(wide.as_ptr()), None)?;
            let stored = reader.GetNativeMediaType(VIDEO, 0)?;
            let (mut w, mut h) = size(&stored);
            if stored.GetUINT32(&MF_MT_VIDEO_ROTATION).unwrap_or(0) % 180 == 90 {
                (w, h) = (h, w);
            }
            Ok(super::VideoFacts { width: w as i32, height: h as i32, duration_ms: length(&reader) / PER_MS })
        }
    }

    fn start() -> Result<Com> {
        static STARTED: OnceLock<Result<()>> = OnceLock::new();
        let com = Com::start();
        STARTED.get_or_init(|| unsafe { MFStartup(MF_VERSION, MFSTARTUP_LITE) }).clone()?;
        Ok(com)
    }

    unsafe fn length(reader: &IMFSourceReader) -> i64 {
        unsafe { reader.GetPresentationAttribute(MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION) }
            .ok()
            .and_then(|v| u64::try_from(&v).ok())
            .unwrap_or(0) as i64
    }

    fn read(
        path: &Path,
        max_dim: u32,
        early_ms: i64,
        times: &dyn Fn(i64) -> Vec<i64>,
        converter: &GUID,
    ) -> Result<Vec<Frame>> {
        let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut out = Vec::new();
        // SAFETY: plain calls into Media Foundation; the path and all out-values outlive them.
        unsafe {
            let mut options = None;
            MFCreateAttributes(&mut options, 1)?;
            if let Some(options) = &options {
                options.SetUINT32(converter, 1)?;
            }
            let reader = MFCreateSourceReaderFromURL(PCWSTR(wide.as_ptr()), options.as_ref())?;
            reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
            reader.SetStreamSelection(VIDEO, true)?;
            let stored = reader.GetNativeMediaType(VIDEO, 0)?;
            let wanted = MFCreateMediaType()?;
            wanted.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
            wanted.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32)?;
            reader.SetCurrentMediaType(VIDEO, None, &wanted)?;
            let duration = length(&reader);

            for at in times(duration / PER_MS) {
                let target = at * PER_MS;
                if reader.SetCurrentPosition(&GUID::zeroed(), &PROPVARIANT::from(target)).is_err() {
                    continue;
                }
                // Lands on a complete picture some time before; go on until close enough.
                loop {
                    let (mut flags, mut time, mut sample) = (0u32, 0i64, None);
                    reader.ReadSample(VIDEO, 0, None, Some(&mut flags), Some(&mut time), Some(&mut sample))?;
                    if flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 | MF_SOURCE_READERF_ERROR.0) as u32 != 0 {
                        break;
                    }
                    let Some(sample) = sample.filter(|_| time + early_ms * PER_MS >= target) else { continue };
                    let shown = reader.GetCurrentMediaType(VIDEO)?;
                    if let Some(img) = picture(&sample, &shown, max_dim)? {
                        let img = turn(img, &stored, &shown);
                        out.push((time / PER_MS, img));
                    }
                    break;
                }
            }
        }
        Ok(out)
    }

    fn size(kind: &IMFMediaType) -> (u32, u32) {
        let both = unsafe { kind.GetUINT64(&MF_MT_FRAME_SIZE) }.unwrap_or(0);
        ((both >> 32) as u32, both as u32)
    }

    /// Phones store upright videos lying on their side, with a note.
    fn turn(img: DynamicImage, stored: &IMFMediaType, shown: &IMFMediaType) -> DynamicImage {
        let angle = unsafe { stored.GetUINT32(&MF_MT_VIDEO_ROTATION) }.unwrap_or(0);
        let ((sw, sh), (w, h)) = (size(stored), size(shown));
        let already = angle % 180 == 90 && (sw > sh) != (w > h);
        match angle {
            90 if !already => img.rotate90(),
            180 => img.rotate180(),
            270 if !already => img.rotate270(),
            _ => img,
        }
    }

    unsafe fn picture(sample: &IMFSample, kind: &IMFMediaType, max_dim: u32) -> Result<Option<DynamicImage>> {
        let (w, h) = size(kind);
        let (w, h) = (w as usize, h as usize);
        let stride = unsafe { kind.GetUINT32(&MF_MT_DEFAULT_STRIDE) }.map_or(w as i32 * 4, |v| v as i32);
        let row = stride.unsigned_abs() as usize;
        // Decoders work in blocks, so there can be a rim that is not part of the picture.
        let mut area = MFVideoArea::default();
        let raw = unsafe {
            std::slice::from_raw_parts_mut(std::ptr::from_mut(&mut area).cast::<u8>(), size_of::<MFVideoArea>())
        };
        let (mut x, mut y, mut pw, mut ph) = (0, 0, w, h);
        if unsafe { kind.GetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, raw, None) }.is_ok() {
            let (ax, ay) = (area.OffsetX.value.max(0) as usize, area.OffsetY.value.max(0) as usize);
            let (aw, ah) = (area.Area.cx.max(0) as usize, area.Area.cy.max(0) as usize);
            if aw > 0 && ah > 0 && ax + aw <= w && ay + ah <= h {
                (x, y, pw, ph) = (ax, ay, aw, ah);
            }
        }
        let mut pixels = Vec::with_capacity(pw * ph * 4);
        unsafe {
            let buffer = sample.ConvertToContiguousBuffer()?;
            let (mut start, mut len) = (std::ptr::null_mut(), 0u32);
            buffer.Lock(&mut start, None, Some(&mut len))?;
            // SAFETY: locked, so `len` bytes stay valid until `Unlock`.
            let data = std::slice::from_raw_parts(start, len as usize);
            if w > 0 && row >= w * 4 && data.len() >= row * h {
                for line in y..y + ph {
                    let line = if stride < 0 { h - 1 - line } else { line };
                    pixels.extend_from_slice(&data[line * row + x * 4..][..pw * 4]);
                }
            }
            buffer.Unlock()?;
        }
        // The fourth value is unused, not a transparency.
        pixels.iter_mut().skip(3).step_by(4).for_each(|a| *a = 255);
        let Some(full) = RgbaImage::from_raw(pw as u32, ph as u32, pixels).filter(|i| i.width() > 0) else {
            return Ok(None);
        };
        // Smaller first, then from blue-green-red to red-green-blue.
        let mut img = fast_resize_fit(&DynamicImage::ImageRgba8(full), max_dim).into_rgb8();
        img.pixels_mut().for_each(|p| p.0.reverse());
        Ok(Some(DynamicImage::ImageRgb8(img)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spreads_over_the_video() {
        assert_eq!(spread(6_000), [1_000, 3_000, 5_000]);
        assert_eq!(spread(0), [0], "unknown length");
        assert_eq!(spread(50_000).len(), 10);
        let long = spread(3_600_000);
        assert_eq!(long.len(), 16);
        assert!(long[15] < 3_600_000);
    }

    #[test]
    fn a_missing_file_is_told_apart_from_a_broken_one() {
        assert!(matches!(sample_frames(Path::new("/gone/x.mp4"), None, 100), Err(MediaError::Io(_))));
        let file = tempfile::NamedTempFile::with_suffix(".mp4").unwrap();
        std::fs::write(file.path(), b"not a video").unwrap();
        assert!(!matches!(sample_frames(file.path(), None, 100), Ok(_) | Err(MediaError::Io(_))));
    }

    /// VIDEO=file OUT=folder cargo test -p shibapix-media video -- --ignored --nocapture
    #[test]
    #[ignore]
    fn try_on_a_video() {
        let start = std::time::Instant::now();
        let list = sample_frames(Path::new(&std::env::var("VIDEO").unwrap()), None, 720).unwrap();
        println!("{} pictures in {:?}", list.len(), start.elapsed());
        for (at, img) in list {
            println!("{at} ms: {} x {}", img.width(), img.height());
            img.save(Path::new(&std::env::var("OUT").unwrap()).join(format!("{at}.jpg"))).unwrap();
        }
    }
}

//! What Windows has built in for reading and writing videos and sound.

use std::os::windows::ffi::OsStrExt;
use std::path::Path;
use std::sync::OnceLock;

use fast_image_resize::images::{Image, ImageRef};
use fast_image_resize::{FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer};
use image::{DynamicImage, RgbImage, RgbaImage};
use rayon::prelude::*;
use windows::Win32::Media::MediaFoundation::*;
use windows::Win32::System::Com::StructuredStorage::PROPVARIANT;
use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};
use windows::core::{GUID, PCWSTR, Result};

use crate::thumbs::fast_resize_fit;
use crate::video::{AudioFacts, Frame, VideoFacts};

const VIDEO: u32 = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
/// Windows counts in steps of 100 ns.
const PER_MS: i64 = 10_000;

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain([0]).collect()
}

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

pub fn facts(path: &Path) -> Result<VideoFacts> {
    let _com = start()?;
    let wide = wide(path);
    // SAFETY: plain calls into Media Foundation; the path outlives them.
    unsafe {
        let reader = MFCreateSourceReaderFromURL(PCWSTR(wide.as_ptr()), None)?;
        let stored = reader.GetNativeMediaType(VIDEO, 0)?;
        let (mut w, mut h) = size(&stored);
        if stored.GetUINT32(&MF_MT_VIDEO_ROTATION).unwrap_or(0) % 180 == 90 {
            (w, h) = (h, w);
        }
        Ok(VideoFacts { width: w as i32, height: h as i32, duration_ms: length(&reader) / PER_MS })
    }
}

pub fn audio_facts(path: &Path) -> Result<AudioFacts> {
    const AUDIO: u32 = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
    let _com = start()?;
    let wide = wide(path);
    // SAFETY: plain calls into Media Foundation; the path outlives them.
    unsafe {
        let reader = MFCreateSourceReaderFromURL(PCWSTR(wide.as_ptr()), None)?;
        let duration_ms = length(&reader) / PER_MS;
        let bitrate = reader
            .GetNativeMediaType(AUDIO, 0)
            .ok()
            .and_then(|t| t.GetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND).ok())
            .filter(|bps| *bps > 0)
            .map(|bps| i64::from(bps) * 8);
        Ok(AudioFacts { duration_ms, bitrate })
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

/// A reader that hands out whole pictures, and the kind they are stored as.
unsafe fn open_pictures(
    path: &[u16],
    converter: Option<&GUID>,
    format: &GUID,
) -> Result<(IMFSourceReader, IMFMediaType)> {
    unsafe {
        let mut options = None;
        MFCreateAttributes(&mut options, 1)?;
        if let Some((options, converter)) = options.as_ref().zip(converter) {
            options.SetUINT32(converter, 1)?;
        }
        let reader = MFCreateSourceReaderFromURL(PCWSTR(path.as_ptr()), options.as_ref())?;
        reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
        reader.SetStreamSelection(VIDEO, true)?;
        let stored = reader.GetNativeMediaType(VIDEO, 0)?;
        let wanted = MFCreateMediaType()?;
        wanted.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
        wanted.SetGUID(&MF_MT_SUBTYPE, format)?;
        reader.SetCurrentMediaType(VIDEO, None, &wanted)?;
        Ok((reader, stored))
    }
}

fn read(
    path: &Path,
    max_dim: u32,
    early_ms: i64,
    times: &dyn Fn(i64) -> Vec<i64>,
    converter: &GUID,
) -> Result<Vec<Frame>> {
    let wide = wide(path);
    let mut out = Vec::new();
    // SAFETY: plain calls into Media Foundation; the path and all out-values outlive them.
    unsafe {
        let (reader, stored) = open_pictures(&wide, Some(converter), &MFVideoFormat_RGB32)?;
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

pub struct Sound {
    pub rate: u32,
    /// Left and right.
    pub samples: Vec<[f32; 2]>,
}

/// The sound of a video or music file from `from_ms` on, at most `length_ms` long.
pub fn sound(path: &Path, from_ms: i64, length_ms: i64) -> Result<Sound> {
    const AUDIO: u32 = MF_SOURCE_READER_FIRST_AUDIO_STREAM.0 as u32;
    let _com = start()?;
    let wide = wide(path);
    let mut out = Vec::new();
    // SAFETY: plain calls into Media Foundation; the path and all out-values outlive them.
    unsafe {
        let reader = MFCreateSourceReaderFromURL(PCWSTR(wide.as_ptr()), None)?;
        reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false)?;
        reader.SetStreamSelection(AUDIO, true)?;
        let wanted = MFCreateMediaType()?;
        wanted.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
        wanted.SetGUID(&MF_MT_SUBTYPE, &MFAudioFormat_Float)?;
        reader.SetCurrentMediaType(AUDIO, None, &wanted)?;
        if from_ms > 0 {
            reader.SetCurrentPosition(&GUID::zeroed(), &PROPVARIANT::from(from_ms * PER_MS))?;
        }
        let kind = reader.GetCurrentMediaType(AUDIO)?;
        let rate = kind.GetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND)?.max(1);
        let channels = kind.GetUINT32(&MF_MT_AUDIO_NUM_CHANNELS)?.max(1) as usize;
        let most = (length_ms.max(0) * i64::from(rate) / 1000) as usize;
        // Lands a little before; what is too early is left out.
        let mut skip = None;
        while out.len() < most {
            let (mut flags, mut time, mut sample) = (0u32, 0i64, None);
            reader.ReadSample(AUDIO, 0, None, Some(&mut flags), Some(&mut time), Some(&mut sample))?;
            if flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 | MF_SOURCE_READERF_ERROR.0) as u32 != 0 {
                break;
            }
            let Some(sample) = sample else { continue };
            let skip = skip.get_or_insert_with(|| {
                let early = (from_ms * PER_MS - time).max(0);
                (early * i64::from(rate) / (1000 * PER_MS)) as usize
            });
            let buffer = sample.ConvertToContiguousBuffer()?;
            let (mut start, mut len) = (std::ptr::null_mut(), 0u32);
            buffer.Lock(&mut start, None, Some(&mut len))?;
            // SAFETY: locked, so `len` bytes stay valid until `Unlock`.
            let data = std::slice::from_raw_parts(start, len as usize);
            for frame in data.chunks_exact(channels * 4) {
                if *skip > 0 {
                    *skip -= 1;
                    continue;
                }
                let at = |i: usize| f32::from_le_bytes(frame[i * 4..][..4].try_into().unwrap_or_default());
                out.push(match channels {
                    1 => [at(0); 2],
                    2 => [at(0), at(1)],
                    // The third is the voice in the middle.
                    _ => [at(0) * 0.7 + at(2) * 0.5, at(1) * 0.7 + at(2) * 0.5],
                });
            }
            buffer.Unlock()?;
        }
        out.truncate(most);
        Ok(Sound { rate, samples: out })
    }
}

/// The pictures of a video one after the other.
pub struct Clip {
    reader: IMFSourceReader,
    stored: IMFMediaType,
    /// Brightness and colour apart, as decoders have them. Much faster for large videos.
    planes: bool,
    from: i64,
    /// No picture has to be larger than what fills this.
    fill: (u32, u32),
    next: Option<(i64, IMFSample, IMFMediaType)>,
    // Last, so that it goes last.
    _com: Com,
}

impl Clip {
    /// Fails if there is no picture from `from_ms` on.
    pub fn open(path: &Path, from_ms: i64, fill: (u32, u32)) -> Result<Self> {
        let simple = &MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING;
        let advanced = &MF_SOURCE_READER_ENABLE_ADVANCED_VIDEO_PROCESSING;
        let ways = [(None, true), (Some(advanced), true), (Some(simple), false), (Some(advanced), false)];
        let mut last = windows::core::Error::from(MF_E_INVALIDMEDIATYPE);
        for (converter, planes) in ways {
            match Self::open_with(path, from_ms, fill, converter, planes) {
                Ok(clip) => return Ok(clip),
                Err(e) => last = e,
            }
        }
        Err(last)
    }

    fn open_with(path: &Path, from_ms: i64, fill: (u32, u32), converter: Option<&GUID>, planes: bool) -> Result<Self> {
        let com = start()?;
        let wide = wide(path);
        // SAFETY: plain calls into Media Foundation; the path outlives them.
        let (reader, stored) = unsafe {
            let format = if planes { &MFVideoFormat_NV12 } else { &MFVideoFormat_RGB32 };
            let (reader, stored) = open_pictures(&wide, converter, format)?;
            if from_ms > 0 {
                reader.SetCurrentPosition(&GUID::zeroed(), &PROPVARIANT::from(from_ms * PER_MS))?;
            }
            (reader, stored)
        };
        let mut clip = Self { reader, stored, planes, from: from_ms * PER_MS, fill, next: None, _com: com };
        clip.next = clip.read()?;
        let Some((_, sample, kind)) = &clip.next else { return Err(MF_E_END_OF_STREAM.into()) };
        if clip.convert(sample, kind)?.is_none() {
            return Err(MF_E_INVALIDMEDIATYPE.into());
        }
        Ok(clip)
    }

    fn read(&self) -> Result<Option<(i64, IMFSample, IMFMediaType)>> {
        // SAFETY: plain calls into Media Foundation; all out-values outlive them.
        unsafe {
            loop {
                let (mut flags, mut time, mut sample) = (0u32, 0i64, None);
                self.reader.ReadSample(VIDEO, 0, None, Some(&mut flags), Some(&mut time), Some(&mut sample))?;
                if flags & (MF_SOURCE_READERF_ENDOFSTREAM.0 | MF_SOURCE_READERF_ERROR.0) as u32 != 0 {
                    return Ok(None);
                }
                // One picture of 60 a second may be a little early.
                let Some(sample) = sample.filter(|_| time + 20 * PER_MS >= self.from) else { continue };
                return Ok(Some((time / PER_MS, sample, self.reader.GetCurrentMediaType(VIDEO)?)));
            }
        }
    }

    fn convert(&self, sample: &IMFSample, kind: &IMFMediaType) -> Result<Option<DynamicImage>> {
        // Lying on its side it has to fill the other way round. Enough for both is enough.
        let turned = unsafe { self.stored.GetUINT32(&MF_MT_VIDEO_ROTATION) }.is_ok_and(|angle| angle % 180 == 90);
        let fill = if turned { [self.fill, (self.fill.1, self.fill.0)] } else { [self.fill; 2] };
        let img = match self.planes {
            true => unsafe { picture_of_planes(sample, kind, fill)? },
            false => unsafe { picture(sample, kind, u32::MAX)? },
        };
        Ok(img.map(|img| turn(img, &self.stored, kind)))
    }

    /// The picture that is shown at this time. `None` if it is still the one before.
    pub fn at(&mut self, ms: i64, first: bool) -> Result<Option<DynamicImage>> {
        let mut latest = None;
        while self.next.as_ref().is_some_and(|(at, ..)| *at <= ms + 8 || (first && latest.is_none())) {
            latest = self.next.take();
            self.next = self.read()?;
        }
        latest.map_or(Ok(None), |(_, sample, kind)| self.convert(&sample, &kind))
    }
}

/// The part that is meant to be seen: x, y, width, height.
unsafe fn visible(kind: &IMFMediaType) -> (usize, usize, usize, usize) {
    let (w, h) = size(kind);
    let (w, h) = (w as usize, h as usize);
    // Decoders work in blocks, so there can be a rim that is not part of the picture.
    let mut area = MFVideoArea::default();
    let raw = unsafe {
        std::slice::from_raw_parts_mut(std::ptr::from_mut(&mut area).cast::<u8>(), size_of::<MFVideoArea>())
    };
    if unsafe { kind.GetBlob(&MF_MT_MINIMUM_DISPLAY_APERTURE, raw, None) }.is_ok() {
        let (ax, ay) = (area.OffsetX.value.max(0) as usize, area.OffsetY.value.max(0) as usize);
        let (aw, ah) = (area.Area.cx.max(0) as usize, area.Area.cy.max(0) as usize);
        if aw > 0 && ah > 0 && ax + aw <= w && ay + ah <= h {
            return (ax, ay, aw, ah);
        }
    }
    (0, 0, w, h)
}

/// Makes the planes small first and colours after that.
unsafe fn picture_of_planes(sample: &IMFSample, kind: &IMFMediaType, fill: [(u32, u32); 2]) -> Result<Option<DynamicImage>> {
    let (w, h) = size(kind);
    let stride = unsafe { kind.GetUINT32(&MF_MT_DEFAULT_STRIDE) }.map_or(w as i32, |v| v as i32);
    let (row, h) = (stride.max(0) as usize, h as usize);
    let (x, y, pw, ph) = unsafe { visible(kind) };
    if row < w as usize || row % 2 == 1 || pw < 2 || ph < 2 {
        return Ok(None);
    }
    let need = |(a, b): (u32, u32)| (f64::from(a) / pw as f64).max(f64::from(b) / ph as f64);
    let factor = need(fill[0]).max(need(fill[1])).min(1.0);
    let small = |v: usize| ((v as f64 * factor).round() as u32).max(2);
    let (ow, oh) = (small(pw), small(ph));
    let (mut light, mut color) = (Image::new(ow, oh, PixelType::U8), Image::new(ow, oh, PixelType::U8x2));
    let part = |img: &mut Image, data: &[u8], w: usize, h: usize, kind: PixelType, half: f64| {
        let source = ImageRef::new(w as u32, h as u32, data, kind).ok()?;
        let options = ResizeOptions::new()
            .resize_alg(ResizeAlg::Convolution(FilterType::Bilinear))
            .crop(x as f64 / half, y as f64 / half, pw as f64 / half, ph as f64 / half);
        Resizer::new().resize(&source, img, &options).ok()
    };
    let done = unsafe {
        let buffer = sample.ConvertToContiguousBuffer()?;
        let (mut start, mut len) = (std::ptr::null_mut(), 0u32);
        buffer.Lock(&mut start, None, Some(&mut len))?;
        // SAFETY: locked, so `len` bytes stay valid until `Unlock`.
        let data = std::slice::from_raw_parts(start, len as usize);
        let done = (data.len() >= row * h + row * (h / 2)).then(|| {
            let (upper, lower) = data.split_at(row * h);
            part(&mut light, &upper[..row * h], row, h, PixelType::U8, 1.0)?;
            part(&mut color, &lower[..row * (h / 2)], row / 2, h / 2, PixelType::U8x2, 2.0)
        });
        buffer.Unlock()?;
        done.flatten()
    };
    if done.is_none() {
        return Ok(None);
    }
    // How brightness and colour were taken apart depends on the size and age of a video.
    let matrix = unsafe { kind.GetUINT32(&MF_MT_YUV_MATRIX) }.map_or(0, |v| v as i32);
    let (kr, kb) = match matrix {
        m if m == MFVideoTransferMatrix_BT601.0 => (0.299, 0.114),
        m if m == MFVideoTransferMatrix_BT709.0 => (0.2126, 0.0722),
        m if m == MFVideoTransferMatrix_BT2020_10.0 || m == MFVideoTransferMatrix_BT2020_12.0 => (0.2627, 0.0593),
        _ if h >= 720 => (0.2126, 0.0722),
        _ => (0.299, 0.114),
    };
    let full = unsafe { kind.GetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE) }.is_ok_and(|v| v as i32 == MFNominalRange_0_255.0);
    let (low, ys, cs) = if full { (0, 1.0, 1.0) } else { (16, 255.0 / 219.0, 255.0 / 224.0) };
    let fixed = |v: f64| (v * 65_536.0).round() as i32;
    let kg = 1.0 - kr - kb;
    let (ys, rv, bu) = (fixed(ys), fixed(2.0 * (1.0 - kr) * cs), fixed(2.0 * (1.0 - kb) * cs));
    let (gu, gv) = (fixed(2.0 * (1.0 - kb) * kb / kg * cs), fixed(2.0 * (1.0 - kr) * kr / kg * cs));
    let mut out = RgbImage::new(ow, oh);
    let width = ow as usize;
    let lines = light.buffer().par_chunks(width).zip(color.buffer().par_chunks(width * 2));
    out.par_chunks_mut(width * 3).zip(lines).for_each(|(rgb, (ys_line, uv))| {
        for ((rgb, y), uv) in rgb.chunks_exact_mut(3).zip(ys_line).zip(uv.chunks_exact(2)) {
            let l = (i32::from(*y) - low) * ys + (1 << 15);
            let (u, v) = (i32::from(uv[0]) - 128, i32::from(uv[1]) - 128);
            let byte = |v: i32| (v >> 16).clamp(0, 255) as u8;
            rgb.copy_from_slice(&[byte(l + rv * v), byte(l - gu * u - gv * v), byte(l + bu * u)]);
        }
    });
    Ok(Some(DynamicImage::ImageRgb8(out)))
}

/// Writes an MP4 with H.264 (and optional AAC audio).
pub struct Writer {
    sink: IMFSinkWriter,
    video: u32,
    audio: Option<u32>,
    pictures: i64,
    samples: i64,
    fps: u32,
    rate: u32,
    _com: Com,
}

impl Writer {
    pub fn create(path: &Path, (w, h): (u32, u32), fps: u32, rate: u32, bits_per_second: u32) -> Result<Self> {
        Self::create_inner(path, (w, h), fps, Some(rate), bits_per_second)
    }

    pub fn create_video_only(path: &Path, (w, h): (u32, u32), fps: u32, bits_per_second: u32) -> Result<Self> {
        Self::create_inner(path, (w, h), fps, None, bits_per_second)
    }

    fn create_inner(
        path: &Path,
        (w, h): (u32, u32),
        fps: u32,
        audio_rate: Option<u32>,
        bits_per_second: u32,
    ) -> Result<Self> {
        let com = start()?;
        let wide = wide(path);
        let pair = |a: u32, b: u32| (u64::from(a) << 32) | u64::from(b);
        // SAFETY: plain calls into Media Foundation; the path outlives them.
        unsafe {
            let picture = |format: &GUID| -> Result<IMFMediaType> {
                let kind = MFCreateMediaType()?;
                kind.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video)?;
                kind.SetGUID(&MF_MT_SUBTYPE, format)?;
                kind.SetUINT32(&MF_MT_INTERLACE_MODE, MFVideoInterlace_Progressive.0 as u32)?;
                kind.SetUINT64(&MF_MT_FRAME_SIZE, pair(w, h))?;
                kind.SetUINT64(&MF_MT_FRAME_RATE, pair(fps, 1))?;
                kind.SetUINT64(&MF_MT_PIXEL_ASPECT_RATIO, pair(1, 1))?;
                let matrix = if h >= 720 { MFVideoTransferMatrix_BT709 } else { MFVideoTransferMatrix_BT601 };
                kind.SetUINT32(&MF_MT_YUV_MATRIX, matrix.0 as u32)?;
                kind.SetUINT32(&MF_MT_VIDEO_PRIMARIES, MFVideoPrimaries_BT709.0 as u32)?;
                kind.SetUINT32(&MF_MT_TRANSFER_FUNCTION, MFVideoTransFunc_709.0 as u32)?;
                kind.SetUINT32(&MF_MT_VIDEO_NOMINAL_RANGE, MFNominalRange_16_235.0 as u32)?;
                Ok(kind)
            };
            let sink = MFCreateSinkWriterFromURL(PCWSTR(wide.as_ptr()), None, None)?;
            let coded = picture(&MFVideoFormat_H264)?;
            coded.SetUINT32(&MF_MT_AVG_BITRATE, bits_per_second)?;
            coded.SetUINT32(&MF_MT_MPEG2_PROFILE, eAVEncH264VProfile_High.0 as u32)?;
            let video = sink.AddStream(&coded)?;
            let raw = picture(&MFVideoFormat_NV12)?;
            raw.SetUINT32(&MF_MT_DEFAULT_STRIDE, w)?;
            sink.SetInputMediaType(video, &raw, None)?;
            let audio = if let Some(rate) = audio_rate {
                let sound = |format: &GUID| -> Result<IMFMediaType> {
                    let kind = MFCreateMediaType()?;
                    kind.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Audio)?;
                    kind.SetGUID(&MF_MT_SUBTYPE, format)?;
                    kind.SetUINT32(&MF_MT_AUDIO_BITS_PER_SAMPLE, 16)?;
                    kind.SetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND, rate)?;
                    kind.SetUINT32(&MF_MT_AUDIO_NUM_CHANNELS, 2)?;
                    Ok(kind)
                };
                let coded = sound(&MFAudioFormat_AAC)?;
                coded.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, 24_000)?;
                let stream = sink.AddStream(&coded)?;
                let raw = sound(&MFAudioFormat_PCM)?;
                raw.SetUINT32(&MF_MT_AUDIO_BLOCK_ALIGNMENT, 4)?;
                raw.SetUINT32(&MF_MT_AUDIO_AVG_BYTES_PER_SECOND, rate * 4)?;
                sink.SetInputMediaType(stream, &raw, None)?;
                Some(stream)
            } else {
                None
            };
            sink.BeginWriting()?;
            Ok(Self {
                sink,
                video,
                audio,
                pictures: 0,
                samples: 0,
                fps,
                rate: audio_rate.unwrap_or(0),
                _com: com,
            })
        }
    }

    unsafe fn write(&self, stream: u32, data: &[u8], from: i64, to: i64) -> Result<()> {
        unsafe {
            let buffer = MFCreateMemoryBuffer(data.len() as u32)?;
            let mut start = std::ptr::null_mut();
            buffer.Lock(&mut start, None, None)?;
            // SAFETY: the buffer was made with exactly this length.
            std::ptr::copy_nonoverlapping(data.as_ptr(), start, data.len());
            buffer.Unlock()?;
            buffer.SetCurrentLength(data.len() as u32)?;
            let sample = MFCreateSample()?;
            sample.AddBuffer(&buffer)?;
            sample.SetSampleTime(from)?;
            sample.SetSampleDuration(to - from)?;
            self.sink.WriteSample(stream, &sample)
        }
    }

    /// One picture in NV12.
    pub fn picture(&mut self, nv12: &[u8]) -> Result<()> {
        let at = |n: i64| n * 1000 * PER_MS / i64::from(self.fps);
        unsafe { self.write(self.video, nv12, at(self.pictures), at(self.pictures + 1))? };
        self.pictures += 1;
        Ok(())
    }

    /// Left and right in turns, 16 bits each.
    pub fn sound(&mut self, pcm: &[i16]) -> Result<()> {
        let Some(audio) = self.audio else {
            return Ok(());
        };
        if pcm.is_empty() {
            return Ok(());
        }
        let bytes: Vec<u8> = pcm.iter().flat_map(|v| v.to_le_bytes()).collect();
        let (from, to) = (self.samples, self.samples + pcm.len() as i64 / 2);
        let at = |n: i64| n * 1000 * PER_MS / i64::from(self.rate);
        unsafe { self.write(audio, &bytes, at(from), at(to))? };
        self.samples = to;
        Ok(())
    }

    pub fn finish(self) -> Result<()> {
        unsafe { self.sink.Finalize() }
    }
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
    let (x, y, pw, ph) = unsafe { visible(kind) };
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

/// Resample stereo float audio to a standard AAC-compatible sample rate (`48_000` Hz) and encode
/// interleaved 16-bit PCM samples.
fn resample_to_48k_pcm(sound: &Sound, target_samples: usize) -> Vec<i16> {
    const TARGET_RATE: u32 = 48_000;
    let mut pcm = Vec::with_capacity(target_samples * 2);
    if sound.samples.is_empty() || target_samples == 0 {
        pcm.resize(target_samples * 2, 0);
        return pcm;
    }
    let ratio = f64::from(sound.rate) / f64::from(TARGET_RATE);
    let last = sound.samples.len() - 1;
    let to_i16 = |v: f32| (v.clamp(-1.0, 1.0) * 32767.0).round() as i16;
    for i in 0..target_samples {
        let pos = i as f64 * ratio;
        let idx = pos as usize;
        if idx >= last {
            let s = sound.samples[last];
            pcm.push(to_i16(s[0]));
            pcm.push(to_i16(s[1]));
            continue;
        }
        let frac = (pos - idx as f64) as f32;
        let a = sound.samples[idx];
        let b = sound.samples[idx + 1];
        pcm.push(to_i16(a[0] + (b[0] - a[0]) * frac));
        pcm.push(to_i16(a[1] + (b[1] - a[1]) * frac));
    }
    pcm
}

/// Transcode a short clip (such as an Apple Live Photo `.MOV`) to a universally web-playable
/// H.264 + AAC `.mp4` using built-in Windows Media Foundation (zero FFmpeg required).
pub fn transcode_to_mp4(src: &Path, dst: &Path) -> Result<()> {
    const FPS: u32 = 30;
    const RATE: u32 = 48_000;
    const MAX_EDGE: u32 = 1920;

    let duration_ms = facts(src)
        .ok()
        .map(|f| f.duration_ms)
        .filter(|&d| d > 0)
        .or_else(|| crate::scanner::probe_bmff_duration_ms(src))
        .unwrap_or(3_000)
        .clamp(300, 15_000);

    let mut clip = Clip::open(src, 0, (MAX_EDGE, MAX_EDGE))?;
    let first_frame = clip
        .at(0, true)?
        .ok_or_else(|| windows::core::Error::from(MF_E_END_OF_STREAM))?;
    let first_rgb = first_frame.to_rgb8();
    let out_w = (first_rgb.width().min(MAX_EDGE) & !1).max(2);
    let out_h = (first_rgb.height().min(MAX_EDGE) & !1).max(2);

    let fit_even = |img: &DynamicImage| -> RgbImage {
        let rgb = img.to_rgb8();
        if rgb.width() == out_w && rgb.height() == out_h {
            return rgb;
        }
        if rgb.width() >= out_w && rgb.height() >= out_h && rgb.width() - out_w <= 2 && rgb.height() - out_h <= 2 {
            return image::imageops::crop_imm(&rgb, 0, 0, out_w, out_h).to_image();
        }
        image::imageops::resize(&rgb, out_w, out_h, image::imageops::FilterType::Triangle)
    };

    let total_frames = ((duration_ms * i64::from(FPS) + 500) / 1000).clamp(10, 450) as usize;
    let target_audio_samples = (total_frames * RATE as usize) / FPS as usize;
    let audio_pcm = match sound(src, 0, duration_ms) {
        Ok(s) => resample_to_48k_pcm(&s, target_audio_samples),
        Err(_) => vec![0i16; target_audio_samples * 2],
    };

    let bitrate = ((u64::from(out_w) * u64::from(out_h) * 6).clamp(2_500_000, 12_000_000)) as u32;
    let mut writer = Writer::create(dst, (out_w, out_h), FPS, RATE, bitrate)?;
    let mut nv12 = Vec::with_capacity((out_w as usize * out_h as usize * 3) / 2);
    let mut last_rgb = fit_even(&first_frame);
    let samples_per_frame = (RATE / FPS) as usize;

    for i in 0..total_frames {
        if i > 0 {
            let ms = (i as i64 * 1000) / i64::from(FPS);
            if let Ok(Some(next_img)) = clip.at(ms, false) {
                last_rgb = fit_even(&next_img);
            }
        }
        crate::film::paint::to_nv12(&last_rgb, &mut nv12);
        writer.picture(&nv12)?;
        let start = i * samples_per_frame * 2;
        let end = ((i + 1) * samples_per_frame * 2).min(audio_pcm.len());
        if start < end {
            writer.sound(&audio_pcm[start..end])?;
        }
    }
    writer.finish()
}

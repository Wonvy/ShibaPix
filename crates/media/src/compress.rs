use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::thumbs::{decode_image_any, fast_resize_fit};
use crate::{MediaError, Result, resolve_binary};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageCompressOptions {
    /// MozJPEG quality (default: 92 per PRD)
    #[serde(default = "default_jpeg_quality")]
    pub jpeg_quality: u8,
    /// Convert HEIC to JPEG automatically
    #[serde(default = "default_true")]
    pub convert_heic_to_jpeg: bool,
    /// Lossless PNG optimization via oxipng
    #[serde(default = "default_true")]
    pub png_lossless: bool,
    /// Optional max dimension (0 = keep original resolution)
    #[serde(default)]
    pub max_dimension: u32,
}

impl Default for ImageCompressOptions {
    fn default() -> Self {
        Self {
            jpeg_quality: 92,
            convert_heic_to_jpeg: true,
            png_lossless: true,
            max_dimension: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VideoTranscodeOptions {
    /// Codec: "h265" (HEVC, default per PRD) or "h264"
    #[serde(default = "default_video_codec")]
    pub codec: String,
    /// Max height (default: 1080 per PRD)
    #[serde(default = "default_max_height")]
    pub max_height: u32,
    /// Constant Rate Factor (default: 21 per PRD)
    #[serde(default = "default_crf")]
    pub crf: u8,
    /// Audio bitrate in kbps (default: 192 per PRD)
    #[serde(default = "default_audio_kbps")]
    pub audio_bitrate_kbps: u32,
    /// Use GPU hardware acceleration (NVENC / QSV / AMF / VideoToolbox) when available, with CPU fallback
    #[serde(default = "default_true")]
    pub hardware_accel: bool,
}

impl Default for VideoTranscodeOptions {
    fn default() -> Self {
        Self {
            codec: "h265".into(),
            max_height: 1080,
            crf: 21,
            audio_bitrate_kbps: 192,
            hardware_accel: true,
        }
    }
}

fn default_jpeg_quality() -> u8 { 92 }
fn default_true() -> bool { true }
fn default_video_codec() -> String { "h265".into() }
fn default_max_height() -> u32 { 1080 }
fn default_crf() -> u8 { 21 }
fn default_audio_kbps() -> u32 { 192 }

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompressOutcome {
    pub output_path: PathBuf,
    pub input_bytes: i64,
    pub output_bytes: i64,
    pub output_format: String,
}

/// Compress a JPEG using authentic MozJPEG (quality 92 default, progressive + trellis optimization).
pub fn encode_mozjpeg(rgb: &image::RgbImage, quality: u8) -> Result<Vec<u8>> {
    let width = rgb.width() as usize;
    let height = rgb.height() as usize;
    let mut comp = mozjpeg::Compress::new(mozjpeg::ColorSpace::JCS_RGB);
    comp.set_size(width, height);
    comp.set_quality(quality as f32);
    comp.set_progressive_mode();
    comp.set_optimize_scans(true);
    let mut started = comp
        .start_compress(Vec::new())
        .map_err(|e| MediaError::Process(format!("mozjpeg init failed: {e}")))?;
    started
        .write_scanlines(rgb.as_raw())
        .map_err(|e| MediaError::Process(format!("mozjpeg write failed: {e}")))?;
    let bytes = started
        .finish()
        .map_err(|e| MediaError::Process(format!("mozjpeg finish failed: {e}")))?;
    Ok(bytes)
}

/// Compress an image into `output_dir` while preserving the original file completely untouched.
pub fn compress_image(
    src_path: &Path,
    format: &str,
    media_id: &str,
    output_dir: &Path,
    cache_dir: &Path,
    opts: &ImageCompressOptions,
    custom_ffmpeg: Option<&str>,
) -> Result<CompressOutcome> {
    std::fs::create_dir_all(output_dir)?;
    let input_bytes = std::fs::metadata(src_path)?.len() as i64;

    if format == "png" && opts.png_lossless && opts.max_dimension == 0 {
        let out_path = output_dir.join(format!("{media_id}.png"));
        let raw = std::fs::read(src_path)?;
        let mut oxi_opts = oxipng::Options::from_preset(3);
        oxi_opts.strip = oxipng::StripChunks::Safe;
        let optimized = oxipng::optimize_from_memory(&raw, &oxi_opts)
            .map_err(|e| MediaError::Process(format!("oxipng error: {e}")))?;
        let final_bytes = if optimized.len() < raw.len() {
            optimized
        } else {
            raw
        };
        std::fs::write(&out_path, &final_bytes)?;
        return Ok(CompressOutcome {
            output_path: out_path,
            input_bytes,
            output_bytes: final_bytes.len() as i64,
            output_format: "png".into(),
        });
    }

    let img = decode_image_any(src_path, format, cache_dir, custom_ffmpeg)?;
    let img = if opts.max_dimension > 0 {
        fast_resize_fit(&img, opts.max_dimension)
    } else {
        img
    };

    if format == "png" && opts.png_lossless {
        let out_path = output_dir.join(format!("{media_id}.png"));
        let mut png_buf = Vec::new();
        img.write_to(&mut std::io::Cursor::new(&mut png_buf), image::ImageFormat::Png)?;
        let mut oxi_opts = oxipng::Options::from_preset(3);
        oxi_opts.strip = oxipng::StripChunks::Safe;
        let optimized = oxipng::optimize_from_memory(&png_buf, &oxi_opts).unwrap_or(png_buf);
        std::fs::write(&out_path, &optimized)?;
        return Ok(CompressOutcome {
            output_path: out_path,
            input_bytes,
            output_bytes: optimized.len() as i64,
            output_format: "png".into(),
        });
    }

    // Default JPEG / HEIC -> MozJPEG (preserving original EXIF & ICC color profile)
    let out_path = output_dir.join(format!("{media_id}.jpg"));
    let rgb = img.to_rgb8();
    let raw_jpeg = encode_mozjpeg(&rgb, opts.jpeg_quality.clamp(40, 100))?;
    let encoded = crate::edit::preserve_jpeg_metadata(raw_jpeg, src_path, format);
    std::fs::write(&out_path, &encoded)?;
    Ok(CompressOutcome {
        output_path: out_path,
        input_bytes,
        output_bytes: encoded.len() as i64,
        output_format: "jpeg".into(),
    })
}

/// Transcode a video via FFmpeg using H.265/HEVC, max 1080P, CRF 21, AAC 192kbps.
pub fn transcode_video(
    src_path: &Path,
    media_id: &str,
    output_dir: &Path,
    opts: &VideoTranscodeOptions,
    custom_ffmpeg: Option<&str>,
    duration_ms: Option<i64>,
    keep_going: &dyn Fn(Option<f32>) -> bool,
) -> Result<Option<CompressOutcome>> {
    let ffmpeg = resolve_binary(custom_ffmpeg, "ffmpeg").ok_or_else(|| {
        MediaError::FfmpegMissing(
            "FFmpeg not found. Install FFmpeg or set its path in Settings → Media.".into(),
        )
    })?;
    std::fs::create_dir_all(output_dir)?;
    let input_bytes = std::fs::metadata(src_path)?.len() as i64;
    let out_path = output_dir.join(format!("{media_id}.mp4"));
    // An earlier result stays until the new one is complete.
    let part = output_dir.join(format!("{media_id}.part.mp4"));

    let max_h = opts.max_height.max(240);
    let vf = format!(
        "scale=-2:'min({max_h},ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2"
    );
    let is_hevc = !opts.codec.eq_ignore_ascii_case("h264");
    let sw_encoder = if is_hevc { "libx265" } else { "libx264" };
    let hw_encoder = if opts.hardware_accel {
        crate::detect_hw_encoder(&ffmpeg, is_hevc)
    } else {
        None
    };
    let audio_br = format!("{}k", opts.audio_bitrate_kbps.clamp(64, 320));

    let run_with_encoder = |encoder: &str| -> std::io::Result<Option<std::process::Output>> {
        let mut cmd = crate::tool_command(&ffmpeg);
        cmd.args(["-nostats", "-progress", "pipe:1", "-y", "-i"])
            .arg(src_path)
            .args(["-vf", &vf]);
        let enc_args = crate::video_encoder_args(encoder, is_hevc, opts.crf, false);
        cmd.args(&enc_args);
        cmd.args([
            "-map_metadata",
            "0",
            "-pix_fmt",
            "yuv420p",
            "-c:a",
            "aac",
            "-b:a",
            &audio_br,
            "-movflags",
            "+faststart+use_metadata_tags",
        ])
        .arg(&part);

        crate::run_stoppable(cmd, &|line| {
            let done_us = line
                .and_then(|l| l.strip_prefix("out_time_us="))
                .and_then(|v| v.trim().parse::<f64>().ok());
            let whole_us = duration_ms.filter(|ms| *ms > 0).map(|ms| ms as f64 * 1000.0);
            keep_going(done_us.zip(whole_us).map(|(done, whole)| (done / whole).clamp(0.0, 1.0) as f32))
        })
    };

    let primary = hw_encoder.unwrap_or(sw_encoder);
    let mut output = match run_with_encoder(primary)? {
        Some(out) => out,
        None => {
            let _ = std::fs::remove_file(&part);
            return Ok(None);
        }
    };

    // Transparent fallback to software encoder if GPU hardware encoder rejects an unusual stream/profile.
    if !output.status.success() && primary != sw_encoder {
        let _ = std::fs::remove_file(&part);
        tracing::warn!(encoder = primary, fallback = sw_encoder, "GPU video encode failed; retrying on CPU");
        output = match run_with_encoder(sw_encoder)? {
            Some(out) => out,
            None => {
                let _ = std::fs::remove_file(&part);
                return Ok(None);
            }
        };
    }

    if !output.status.success() {
        let _ = std::fs::remove_file(&part);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr
            .lines()
            .rev()
            .take(5)
            .collect::<Vec<_>>()
            .into_iter()
            .rev()
            .collect::<Vec<_>>()
            .join("\n");
        return Err(MediaError::Process(format!("FFmpeg transcode failed: {tail}")));
    }

    std::fs::rename(&part, &out_path)?;
    let output_bytes = std::fs::metadata(&out_path)?.len() as i64;
    Ok(Some(CompressOutcome {
        output_path: out_path,
        input_bytes,
        output_bytes,
        output_format: "mp4".into(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mozjpeg_and_oxipng_work() {
        let dir = tempfile::tempdir().unwrap();
        let img = image::RgbImage::from_fn(128, 128, |x, y| {
            image::Rgb([(x * 2) as u8, (y * 2) as u8, ((x + y) % 255) as u8])
        });
        let jpg_src = dir.path().join("sample.jpg");
        img.save(&jpg_src).unwrap();
        let out = compress_image(
            &jpg_src,
            "jpeg",
            "m1",
            &dir.path().join("out"),
            &dir.path().join("cache"),
            &ImageCompressOptions::default(),
            None,
        )
        .unwrap();
        assert!(out.output_path.is_file());
        assert!(out.output_bytes > 0);

        let png_src = dir.path().join("sample.png");
        img.save(&png_src).unwrap();
        let out_png = compress_image(
            &png_src,
            "png",
            "m2",
            &dir.path().join("out"),
            &dir.path().join("cache"),
            &ImageCompressOptions::default(),
            None,
        )
        .unwrap();
        assert!(out_png.output_path.is_file());
        assert!(out_png.output_bytes <= out_png.input_bytes);
    }
}

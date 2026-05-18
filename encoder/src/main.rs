use anyhow::{anyhow, Context};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, VecDeque};
use std::{
    env, fs as stdfs,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{
    fs::{self, OpenOptions},
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    sync::OnceCell,
    time::Duration,
};
use tracing::{error, info, warn};

const TARGET_VMAF: f32 = 93.0;
const LADDER_HEIGHTS: [u32; 5] = [240, 360, 480, 720, 1080];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct VideoAsset {
    id: String,
    title: String,
    original_filename: String,
    original_path: String,
    compressed_path: Option<String>,
    #[serde(default)]
    hls_path: Option<String>,
    thumbnail_path: Option<String>,
    status: JobStatus,
    profile: CompressionProfile,
    metrics: CompressionMetrics,
    metadata: MediaMetadata,
    #[serde(default)]
    playback_ready: bool,
    #[serde(default)]
    validation: PlaybackValidation,
    tmdb: Option<TmdbMetadata>,
    created_at: u64,
    updated_at: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompressionProfile {
    codec: Codec,
    crf: u8,
    preset: String,
    two_pass: bool,
    target_height: Option<u32>,
    max_fps: Option<f32>,
    strip_metadata: bool,
    audio_bitrate: String,
    rationale: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum Codec {
    H264,
    H265,
    Av1,
}

/// How `vmaf_score` was obtained for a rendition. `Vmaf` means the libvmaf
/// filter actually ran; `Perceptual` means we fell back to `estimate_vmaf`
/// because the FFmpeg in the image wasn't built with `--enable-libvmaf`
/// (or the measurement failed for some other reason).
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "kebab-case")]
enum QualityMethod {
    Vmaf,
    Perceptual,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
enum JobStatus {
    Queued,
    Analyzing,
    Encoding,
    Completed,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompressionMetrics {
    original_bytes: u64,
    compressed_bytes: Option<u64>,
    reduction_percent: Option<f32>,
    compression_seconds: Option<f32>,
    estimated_quality: String,
    #[serde(default)]
    vmaf_score: Option<f32>,
    #[serde(default)]
    quality_target: Option<f32>,
    #[serde(default)]
    ladder: Vec<RenditionMetric>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenditionMetric {
    height: u32,
    width: u32,
    bitrate_kbps: u32,
    codec: Codec,
    crf: u8,
    bytes: u64,
    vmaf_score: Option<f32>,
    /// `Vmaf` if libvmaf ran, `Perceptual` if we used `estimate_vmaf`.
    /// Optional + serde(default) so old metadata JSON without this field still loads.
    #[serde(default)]
    vmaf_method: Option<QualityMethod>,
    playlist_path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MediaMetadata {
    width: Option<u32>,
    height: Option<u32>,
    fps: Option<f32>,
    bitrate: Option<u64>,
    duration_seconds: Option<f32>,
    scene_complexity: Option<f32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct PlaybackValidation {
    playback_ready: bool,
    video_codec: Option<String>,
    pixel_format: Option<String>,
    audio_codec: Option<String>,
    sample_rate: Option<u32>,
    channels: Option<u32>,
    duration_seconds: Option<f32>,
    hls_segments: usize,
    message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TmdbMetadata {
    tmdb_id: String,
    title: String,
    overview: String,
    poster_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CompressionJob {
    id: String,
    asset_id: String,
    original_path: String,
    asset_metadata_path: String,
    created_at: u64,
}

#[derive(Clone)]
struct Storage {
    jobs: PathBuf,
    compressed: PathBuf,
    hls: PathBuf,
    logs: PathBuf,
    thumbnails: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct EncodingLogEvent {
    #[serde(skip_serializing_if = "Option::is_none")]
    job_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    attempt: Option<u32>,
    #[serde(rename = "type")]
    event_type: String,
    level: String,
    progress: f32,
    stage: String,
    fps: Option<f32>,
    bitrate: Option<String>,
    time: Option<String>,
    speed: Option<String>,
    message: String,
    details: Option<String>,
    timestamp: String,
    created_at: u64,
}

#[derive(Debug, Clone)]
struct RenditionPlan {
    height: u32,
    width: u32,
    bitrate_kbps: u32,
    crf: u8,
    preset: String,
    codec: Codec,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let root =
        PathBuf::from(env::var("ULTRASTREAM_STORAGE_DIR").unwrap_or_else(|_| "/data".to_string()));
    let storage = Storage {
        jobs: root.join("jobs"),
        compressed: root.join("compressed"),
        hls: root.join("hls"),
        logs: root.join("logs"),
        thumbnails: root.join("thumbnails"),
    };
    for dir in [
        &storage.jobs,
        &storage.compressed,
        &storage.hls,
        &storage.logs,
        &storage.thumbnails,
    ] {
        fs::create_dir_all(dir).await?;
    }

    info!(jobs = %storage.jobs.display(), "UltraStream Pro Encoder polling queue");
    loop {
        if let Err(err) = process_next_job(&storage).await {
            error!(error = %format!("{err:#}"), "encoder loop failed");
        }
        tokio::time::sleep(Duration::from_secs(2)).await;
    }
}

async fn process_next_job(storage: &Storage) -> anyhow::Result<()> {
    let mut entries = fs::read_dir(&storage.jobs).await?;
    while let Some(entry) = entries.next_entry().await? {
        let path = entry.path();
        let extension = path.extension().and_then(|ext| ext.to_str());
        if !matches!(extension, Some("json" | "processing")) {
            continue;
        }

        let processing = if extension == Some("processing") {
            path
        } else {
            let processing = path.with_extension("processing");
            if fs::rename(&path, &processing).await.is_err() {
                continue;
            }
            processing
        };

        match process_job(storage, &processing).await {
            Ok(()) => {
                fs::remove_file(&processing).await.ok();
            }
            Err(err) => {
                mark_job_failed(storage, &processing, &format!("{err:#}"))
                    .await
                    .ok();
                return Err(err);
            }
        }
        return Ok(());
    }
    Ok(())
}

async fn mark_job_failed(storage: &Storage, job_path: &Path, details: &str) -> anyhow::Result<()> {
    if let Ok(job) = serde_json::from_slice::<CompressionJob>(&fs::read(job_path).await?) {
        let asset_path = PathBuf::from(job.asset_metadata_path);
        if let Ok(mut asset) = serde_json::from_slice::<VideoAsset>(&fs::read(&asset_path).await?) {
            asset.status = JobStatus::Failed;
            asset.updated_at = unix_now();
            asset.metrics.estimated_quality = "Encoding failed; inspect worker logs.".to_string();
            write_asset(&asset_path, &asset).await.ok();
            emit_log_context(
                &storage.logs.join(format!("{}.ndjson", asset.id)),
                "ERROR",
                "encoding",
                0.0,
                "Encoder job failed",
                Some(details),
                None,
                Some(1),
                Some(&job.id),
            )
            .await
            .ok();
        }
    }
    fs::rename(job_path, job_path.with_extension("failed"))
        .await
        .ok();
    Ok(())
}

async fn process_job(storage: &Storage, job_path: &Path) -> anyhow::Result<()> {
    let job: CompressionJob = serde_json::from_slice(&fs::read(job_path).await?)?;
    let asset_path = PathBuf::from(&job.asset_metadata_path);
    let mut asset: VideoAsset = serde_json::from_slice(&fs::read(&asset_path).await?)?;
    let log_path = storage.logs.join(format!("{}.ndjson", asset.id));
    fs::write(&log_path, "").await.ok();
    emit_log(
        &log_path,
        "INFO",
        "idle",
        0.0,
        "Upload received; encoder job queued",
        None,
        None,
    )
    .await
    .ok();

    asset.status = JobStatus::Analyzing;
    asset.updated_at = unix_now();
    write_asset(&asset_path, &asset).await?;
    emit_log(
        &log_path,
        "INFO",
        "analyzing",
        8.0,
        "Running ffprobe metadata analysis",
        None,
        None,
    )
    .await
    .ok();

    let metadata = ffprobe(&job.original_path).await?;
    emit_log(
        &log_path,
        "INFO",
        "analyzing",
        16.0,
        "Sampling scene motion, brightness and complexity",
        None,
        None,
    )
    .await
    .ok();
    let analysis = analyze_content(&job.original_path, &metadata).await.unwrap_or_else(|err| {
        warn!(asset_id = %asset.id, error = %format!("{err:#}"), "content analysis fallback activated");
        metadata.scene_complexity.unwrap_or(2.0)
    });
    asset.metadata = MediaMetadata {
        scene_complexity: Some(analysis),
        ..metadata
    };
    asset.profile = choose_profile(&asset);
    asset.status = JobStatus::Encoding;
    asset.updated_at = unix_now();
    write_asset(&asset_path, &asset).await?;
    emit_log(
        &log_path,
        "INFO",
        "encoding",
        24.0,
        &format!(
            "Strategy selected: {:?}, CRF {}",
            asset.profile.codec, asset.profile.crf
        ),
        None,
        None,
    )
    .await
    .ok();

    let started = Instant::now();
    let hls_dir = storage.hls.join(&asset.id);
    if hls_dir.exists() {
        fs::remove_dir_all(&hls_dir).await.ok();
    }
    fs::create_dir_all(&hls_dir).await?;

    let plans = build_ladder(&asset);
    let mut metrics = Vec::new();
    let mut primary_mp4 = None;

    let total_plans = plans.len().max(1) as f32;
    let mut attempt_counter = 1_u32;

    for (index, plan) in plans.into_iter().enumerate() {
        let progress_base = 25.0 + (index as f32 * 55.0 / total_plans);
        let progress_span = 55.0 / total_plans;
        emit_log(
            &log_path,
            "INFO",
            "encoding",
            progress_base,
            &format!("Encoding {}p rendition", plan.height),
            None,
            None,
        )
        .await
        .ok();
        let encoded = encode_with_quality_loop(
            &job.original_path,
            &storage.compressed,
            &asset.id,
            &plan,
            asset.profile.max_fps,
            asset.metadata.duration_seconds,
            &log_path,
            &job.id,
            &mut attempt_counter,
            progress_base,
            progress_span,
        )
        .await?;
        emit_log(
            &log_path,
            "INFO",
            "finalizing",
            82.0,
            &format!("Packaging {}p HLS segments", encoded.plan.height),
            None,
            None,
        )
        .await
        .ok();
        let playlist = package_hls(&encoded.output, &hls_dir, &encoded.plan).await?;
        if primary_mp4
            .as_ref()
            .map(|(height, _): &(u32, PathBuf)| encoded.plan.height > *height)
            .unwrap_or(true)
        {
            primary_mp4 = Some((encoded.plan.height, encoded.output.clone()));
        }
        metrics.push(RenditionMetric {
            height: encoded.plan.height,
            width: encoded.plan.width,
            bitrate_kbps: encoded.plan.bitrate_kbps,
            codec: encoded.plan.codec,
            crf: encoded.plan.crf,
            bytes: fs::metadata(&encoded.output).await?.len(),
            vmaf_score: encoded.vmaf,
            vmaf_method: Some(encoded.vmaf_method),
            playlist_path: playlist.to_string_lossy().to_string(),
        });
    }

    let master = write_master_playlist(&hls_dir, &asset.id, &metrics).await?;
    emit_log(
        &log_path,
        "INFO",
        "finalizing",
        92.0,
        "Writing master playlist and thumbnail",
        None,
        None,
    )
    .await
    .ok();
    generate_thumbnail(
        &job.original_path,
        &storage.thumbnails.join(format!("{}.jpg", asset.id)),
    )
    .await
    .ok();

    let primary_path = primary_mp4
        .as_ref()
        .map(|(_, path)| path.clone())
        .ok_or_else(|| anyhow!("encoding finished without a primary MP4 output"))?;
    let validation = validate_playback_output(&primary_path, &hls_dir).await?;
    if !validation.playback_ready {
        let message = validation.message.clone();
        asset.status = JobStatus::Failed;
        asset.playback_ready = false;
        asset.validation = validation;
        asset.updated_at = unix_now();
        write_asset(&asset_path, &asset).await?;
        emit_log_context(
            &log_path,
            "ERROR",
            "failed",
            92.0,
            &format!("Output invalido: {message}"),
            Some("Reencode necessario: video H.264 yuv420p e audio AAC 48kHz stereo."),
            None,
            None,
            Some(&job.id),
        )
        .await
        .ok();
        return Err(anyhow!("Output invalido: {message}"));
    }

    let final_bytes = dir_size(&hls_dir).await?;
    let reduction = if asset.metrics.original_bytes > 0 {
        Some((1.0 - final_bytes as f32 / asset.metrics.original_bytes as f32) * 100.0)
    } else {
        None
    };
    let average_vmaf = average_vmaf(&metrics);

    asset.status = JobStatus::Completed;
    asset.playback_ready = true;
    asset.validation = validation;
    asset.compressed_path = Some(primary_path.to_string_lossy().to_string());
    asset.hls_path = Some(master.to_string_lossy().to_string());
    asset.thumbnail_path = Some(
        storage
            .thumbnails
            .join(format!("{}.jpg", asset.id))
            .to_string_lossy()
            .to_string(),
    );
    asset.metrics.compressed_bytes = Some(final_bytes);
    asset.metrics.reduction_percent = reduction;
    asset.metrics.compression_seconds = Some(started.elapsed().as_secs_f32());
    asset.metrics.vmaf_score = average_vmaf;
    asset.metrics.quality_target = Some(TARGET_VMAF);
    asset.metrics.ladder = metrics;
    asset.metrics.estimated_quality =
        quality_label(reduction.unwrap_or(0.0), average_vmaf, asset.profile.codec);
    asset.updated_at = unix_now();
    write_asset(&asset_path, &asset).await?;
    emit_log(
        &log_path,
        "INFO",
        "completed",
        100.0,
        "Encoding completed successfully",
        None,
        None,
    )
    .await
    .ok();

    info!(asset_id = %asset.id, codec = ?asset.profile.codec, reduction = ?asset.metrics.reduction_percent, vmaf = ?asset.metrics.vmaf_score, "pro encoding completed");
    Ok(())
}

struct EncodedRendition {
    plan: RenditionPlan,
    output: PathBuf,
    vmaf: Option<f32>,
    vmaf_method: QualityMethod,
}

async fn encode_with_quality_loop(
    input: &str,
    out_dir: &Path,
    asset_id: &str,
    plan: &RenditionPlan,
    max_fps: Option<f32>,
    duration_seconds: Option<f32>,
    log_path: &Path,
    job_id: &str,
    attempt_counter: &mut u32,
    progress_base: f32,
    progress_span: f32,
) -> anyhow::Result<EncodedRendition> {
    let mut current = plan.clone();
    let mut best = None;
    // Cached once-per-process: if FFmpeg lacks libvmaf we skip the subprocess
    // entirely instead of spawning it just to fail with "No such filter".
    let libvmaf = libvmaf_available().await;

    for retry_index in 0..3 {
        let attempt = *attempt_counter;
        let output = out_dir.join(format!(
            "{asset_id}__{}p__{}.mp4",
            current.height,
            codec_slug(current.codec)
        ));
        let command_preview = ffmpeg_encode_command_preview(input, &output, &current, max_fps);
        emit_log_context(
            log_path,
            "INFO",
            "encoding",
            progress_base,
            &format!(
                "FFmpeg attempt {attempt}: {}p {:?} CRF {}",
                current.height, current.codec, current.crf
            ),
            Some(&command_preview),
            None,
            Some(attempt),
            Some(job_id),
        )
        .await
        .ok();
        run_ffmpeg_encode(
            input,
            &output,
            &current,
            max_fps,
            duration_seconds,
            log_path,
            progress_base,
            progress_span,
            attempt,
            job_id,
        )
        .await?;
        *attempt_counter += 1;

        // `loop_score` drives the CRF retry decision (always a number).
        // `stored_score` is what we persist in the rendition metric — None when
        // we couldn't actually measure VMAF, so consumers don't mistake the
        // perceptual estimate for a real measurement.
        let (loop_score, stored_score, method) = if libvmaf {
            match calculate_vmaf(input, &output, current.width, current.height).await {
                Ok(score) => (score, Some(score), QualityMethod::Vmaf),
                Err(err) => {
                    warn!(
                        height = current.height,
                        error = %format!("{err:#}"),
                        "libvmaf was reported available but the measurement failed; falling back to perceptual estimate for this rendition"
                    );
                    let est = estimate_vmaf(current.crf, current.codec, current.height);
                    (est, None, QualityMethod::Perceptual)
                }
            }
        } else {
            let est = estimate_vmaf(current.crf, current.codec, current.height);
            (est, None, QualityMethod::Perceptual)
        };

        best = Some(EncodedRendition {
            plan: current.clone(),
            output,
            vmaf: stored_score,
            vmaf_method: method,
        });
        if loop_score >= TARGET_VMAF
            || current.crf <= minimum_crf(current.codec)
            || retry_index == 2
        {
            break;
        }
        emit_log_context(
            log_path,
            "WARN",
            "encoding",
            progress_base,
            &format!("VMAF target not reached ({loop_score:.1}); retrying with lower CRF"),
            None,
            None,
            Some(*attempt_counter),
            Some(job_id),
        )
        .await
        .ok();
        current.crf = current.crf.saturating_sub(2);
    }

    best.ok_or_else(|| anyhow!("encoding produced no output"))
}

/// One-shot probe of `ffmpeg -filters` cached for the life of the process.
/// We do this once instead of failing inside `calculate_vmaf` every rendition.
async fn libvmaf_available() -> bool {
    static AVAILABLE: OnceCell<bool> = OnceCell::const_new();
    *AVAILABLE
        .get_or_init(|| async {
            let result = Command::new("ffmpeg")
                .args(["-hide_banner", "-filters"])
                .stdin(Stdio::null())
                .output()
                .await;
            let filter_present = match result {
                Ok(out) => {
                    let stdout = String::from_utf8_lossy(&out.stdout);
                    stdout.lines().any(|line| {
                        // `ffmpeg -filters` lines look like:
                        //   "T.. libvmaf           VV->V       Calculate the VMAF ..."
                        // The filter name is the second whitespace-separated token.
                        line.split_whitespace().nth(1) == Some("libvmaf")
                    })
                }
                Err(err) => {
                    warn!(error = %err, "failed to query ffmpeg filters; assuming libvmaf unavailable");
                    false
                }
            };
            if !filter_present {
                info!("ffmpeg lacks libvmaf filter; renditions will store vmafScore=null and vmafMethod=perceptual (rebuild the encoder image to enable measurement)");
                return false;
            }

            let smoke_log = PathBuf::from("/tmp/ultrastream-vmaf-smoke.json");
            let _ = fs::remove_file(&smoke_log).await;
            let filter = format!(
                "[0:v][1:v]libvmaf=log_fmt=json:log_path={}",
                smoke_log.display()
            );
            let smoke = Command::new("ffmpeg")
                .args([
                    "-hide_banner",
                    "-y",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=32x32:rate=1:duration=1",
                    "-f",
                    "lavfi",
                    "-i",
                    "testsrc2=size=32x32:rate=1:duration=1",
                    "-lavfi",
                    &filter,
                    "-f",
                    "null",
                    "-",
                ])
                .stdin(Stdio::null())
                .output()
                .await;

            match smoke {
                Ok(output) if output.status.success() => {
                    info!("ffmpeg libvmaf smoke test passed; VMAF will be measured per rendition");
                    true
                }
                Ok(output) => {
                    warn!(
                        stderr = %String::from_utf8_lossy(&output.stderr),
                        "libvmaf filter is present but the model smoke test failed; using perceptual quality estimates"
                    );
                    false
                }
                Err(err) => {
                    warn!(error = %err, "failed to run libvmaf smoke test; using perceptual quality estimates");
                    false
                }
            }
        })
        .await
}

async fn ffprobe(input: &str) -> anyhow::Result<MediaMetadata> {
    let output = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            input,
        ])
        .output()
        .await
        .context("failed to run ffprobe")?;
    if !output.status.success() {
        return Err(anyhow!(
            "ffprobe failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ));
    }

    let value: Value = serde_json::from_slice(&output.stdout)?;
    let video = value["streams"].as_array().and_then(|streams| {
        streams
            .iter()
            .find(|stream| stream["codec_type"] == "video")
    });
    let width = video
        .and_then(|stream| stream["width"].as_u64())
        .map(|v| v as u32);
    let height = video
        .and_then(|stream| stream["height"].as_u64())
        .map(|v| v as u32);
    let fps = video
        .and_then(|stream| stream["avg_frame_rate"].as_str())
        .and_then(parse_ratio);
    let bitrate = value["format"]["bit_rate"]
        .as_str()
        .and_then(|v| v.parse::<u64>().ok());
    let duration_seconds = value["format"]["duration"]
        .as_str()
        .and_then(|v| v.parse::<f32>().ok());
    let megapixels = width.zip(height).map(|(w, h)| (w * h) as f32 / 1_000_000.0);
    let scene_complexity =
        Some((megapixels.unwrap_or(2.0) * fps.unwrap_or(30.0) / 60.0).clamp(0.1, 10.0));

    Ok(MediaMetadata {
        width,
        height,
        fps,
        bitrate,
        duration_seconds,
        scene_complexity,
    })
}

async fn validate_playback_output(
    mp4: &Path,
    hls_dir: &Path,
) -> anyhow::Result<PlaybackValidation> {
    let output = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-print_format",
            "json",
            "-show_format",
            "-show_streams",
            &mp4.to_string_lossy(),
        ])
        .output()
        .await
        .context("failed to run ffprobe playback validation")?;
    if !output.status.success() {
        return Ok(PlaybackValidation {
            message: format!(
                "ffprobe falhou no output final: {}",
                String::from_utf8_lossy(&output.stderr)
            ),
            ..Default::default()
        });
    }

    let value: Value = serde_json::from_slice(&output.stdout)?;
    let streams = value["streams"].as_array().cloned().unwrap_or_default();
    let video = streams
        .iter()
        .find(|stream| stream["codec_type"].as_str() == Some("video"));
    let audio = streams
        .iter()
        .find(|stream| stream["codec_type"].as_str() == Some("audio"));

    let video_codec = video
        .and_then(|stream| stream["codec_name"].as_str())
        .map(str::to_string);
    let pixel_format = video
        .and_then(|stream| stream["pix_fmt"].as_str())
        .map(str::to_string);
    let audio_codec = audio
        .and_then(|stream| stream["codec_name"].as_str())
        .map(str::to_string);
    let sample_rate = audio
        .and_then(|stream| stream["sample_rate"].as_str())
        .and_then(|value| value.parse::<u32>().ok());
    let channels = audio
        .and_then(|stream| stream["channels"].as_u64())
        .map(|value| value as u32);
    let duration_seconds = value["format"]["duration"]
        .as_str()
        .and_then(|value| value.parse::<f32>().ok());
    let hls_segments = count_hls_segments(hls_dir).await?;

    let mut errors = Vec::new();
    if video_codec.as_deref() != Some("h264") {
        errors.push("video nao esta em H.264");
    }
    if pixel_format.as_deref() != Some("yuv420p") {
        errors.push("pixel format nao esta em yuv420p");
    }
    if audio.is_some() && audio_codec.as_deref() != Some("aac") {
        errors.push("audio nao esta em AAC compativel com browser");
    }
    if audio.is_some() && sample_rate != Some(48000) {
        errors.push("sample rate do audio nao esta em 48000 Hz");
    }
    if audio.is_some() && channels != Some(2) {
        errors.push("audio nao esta em stereo 2ch");
    }
    if !duration_seconds.is_some_and(|duration| duration > 0.0) {
        errors.push("duracao invalida");
    }
    if hls_segments == 0 {
        errors.push("nenhum segmento HLS foi gerado");
    }

    let playback_ready = errors.is_empty();
    Ok(PlaybackValidation {
        playback_ready,
        video_codec,
        pixel_format,
        audio_codec,
        sample_rate,
        channels,
        duration_seconds,
        hls_segments,
        message: if playback_ready {
            "Output web-compatible: H.264 yuv420p com audio AAC 48kHz stereo ou sem audio."
                .to_string()
        } else {
            errors.join("; ")
        },
    })
}

async fn count_hls_segments(hls_dir: &Path) -> anyhow::Result<usize> {
    let mut entries = fs::read_dir(hls_dir).await?;
    let mut count = 0;
    while let Some(entry) = entries.next_entry().await? {
        if entry
            .path()
            .extension()
            .and_then(|value| value.to_str())
            .is_some_and(|value| value == "ts")
        {
            count += 1;
        }
    }
    Ok(count)
}

async fn analyze_content(input: &str, metadata: &MediaMetadata) -> anyhow::Result<f32> {
    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner",
            "-v",
            "info",
            "-t",
            "8",
            "-i",
            input,
            "-vf",
            "select='not(mod(n,12))',signalstats,metadata=print:file=-",
            "-an",
            "-f",
            "null",
            "-",
        ])
        .stdin(Stdio::null())
        .output()
        .await
        .context("failed to run content analysis")?;

    let stderr = String::from_utf8_lossy(&output.stderr);
    let yavg_values = extract_metric_values(&stderr, "lavfi.signalstats.YAVG");
    let ydify_values = extract_metric_values(&stderr, "lavfi.signalstats.YDIF");
    let brightness_variance = variance(&yavg_values).sqrt() / 32.0;
    let motion = average(&ydify_values) / 18.0;
    let source = metadata.scene_complexity.unwrap_or(2.0) / 3.0;
    Ok((source + brightness_variance + motion).clamp(0.2, 10.0))
}

fn choose_profile(asset: &VideoAsset) -> CompressionProfile {
    let height = asset.metadata.height.unwrap_or(1080);
    let fps = asset.metadata.fps.unwrap_or(30.0);
    let bitrate = asset.metadata.bitrate.unwrap_or(0);
    let complexity = asset.metadata.scene_complexity.unwrap_or(2.0);
    let codec = Codec::H264;
    let crf = base_crf(codec, complexity);
    let preset = if complexity > 5.0 {
        "veryslow"
    } else if complexity > 2.5 {
        "slow"
    } else {
        "medium"
    };

    CompressionProfile {
        codec,
        crf,
        preset: match codec { Codec::Av1 => "cpu-used=4".to_string(), _ => preset.to_string() },
        two_pass: matches!(codec, Codec::Av1) || bitrate > 12_000_000,
        target_height: (height > 1080).then_some(1080),
        max_fps: (fps > 30.0).then_some(30.0),
        strip_metadata: true,
        audio_bitrate: "128k".to_string(),
        rationale: format!("UltraStream Pro: codec={codec:?}, CRF inicial={crf}, VMAF alvo={TARGET_VMAF}, complexidade={complexity:.2}, bitrate={:.2} Mbps", bitrate as f32 / 1_000_000.0),
    }
}

fn build_ladder(asset: &VideoAsset) -> Vec<RenditionPlan> {
    let source_height = asset.metadata.height.unwrap_or(1080);
    let source_width = asset.metadata.width.unwrap_or(1920);
    let complexity = asset.metadata.scene_complexity.unwrap_or(2.0);
    let codec = asset.profile.codec;
    LADDER_HEIGHTS
        .iter()
        .copied()
        .filter(|height| *height <= source_height.max(240))
        .map(|height| {
            let width = (((source_width as f32 / source_height.max(1) as f32) * height as f32)
                as u32)
                .max(2)
                & !1;
            let bitrate_kbps = ladder_bitrate(height, codec, complexity);
            RenditionPlan {
                height,
                width,
                bitrate_kbps,
                crf: ladder_crf(asset.profile.crf, height, complexity),
                preset: preset_for(codec, complexity),
                codec,
            }
        })
        .collect()
}

async fn run_ffmpeg_encode(
    input: &str,
    output: &Path,
    plan: &RenditionPlan,
    max_fps: Option<f32>,
    duration_seconds: Option<f32>,
    log_path: &Path,
    progress_base: f32,
    progress_span: f32,
    attempt: u32,
    job_id: &str,
) -> anyhow::Result<()> {
    let mut args = vec![
        "-y".to_string(),
        "-i".to_string(),
        input.to_string(),
        "-map".to_string(),
        "0:v:0".to_string(),
        "-map".to_string(),
        "0:a:0?".to_string(),
        "-nostats".to_string(),
    ];
    match plan.codec {
        Codec::H264 => args.extend([
            "-c:v".into(),
            "libx264".into(),
            "-preset".into(),
            plan.preset.clone(),
            "-crf".into(),
            plan.crf.to_string(),
            "-pix_fmt".into(),
            "yuv420p".into(),
            "-profile:v".into(),
            "high".into(),
            "-level".into(),
            "4.1".into(),
            "-g".into(),
            "48".into(),
            "-keyint_min".into(),
            "48".into(),
            "-sc_threshold".into(),
            "0".into(),
            "-force_key_frames".into(),
            "expr:gte(t,n_forced*2)".into(),
        ]),
        Codec::H265 => args.extend([
            "-c:v".into(),
            "libx265".into(),
            "-preset".into(),
            plan.preset.clone(),
            "-crf".into(),
            plan.crf.to_string(),
            "-g".into(),
            "48".into(),
            "-keyint_min".into(),
            "48".into(),
            "-sc_threshold".into(),
            "0".into(),
            "-force_key_frames".into(),
            "expr:gte(t,n_forced*2)".into(),
            "-tag:v".into(),
            "hvc1".into(),
        ]),
        Codec::Av1 => args.extend([
            "-c:v".into(),
            "libaom-av1".into(),
            "-crf".into(),
            plan.crf.to_string(),
            "-b:v".into(),
            "0".into(),
            "-cpu-used".into(),
            "4".into(),
            "-row-mt".into(),
            "1".into(),
            "-g".into(),
            "48".into(),
            "-keyint_min".into(),
            "48".into(),
            "-force_key_frames".into(),
            "expr:gte(t,n_forced*2)".into(),
        ]),
    }
    let mut filters = vec![format!("scale=-2:{}", plan.height)];
    if let Some(fps) = max_fps {
        filters.push(format!("fps={fps}"));
    }
    args.extend(["-vf".into(), filters.join(",")]);

    // -maxrate/-bufsize is the standard way to cap peak bitrate in x264/x265
    // CRF mode (gives HLS-friendly bursts). libaom-av1 in CQ mode (-crf with
    // -b:v 0) rejects this combination: it tries to switch to capped VBR but
    // needs a non-zero target bitrate, and aborts with "Error while opening
    // encoder - maybe incorrect parameters such as bit_rate, rate, width or
    // height". Keep AV1 in pure CQ — quality is governed by CRF + cpu-used.
    if !matches!(plan.codec, Codec::Av1) {
        args.extend([
            "-maxrate".into(),
            format!("{}k", plan.bitrate_kbps),
            "-bufsize".into(),
            format!("{}k", plan.bitrate_kbps * 2),
        ]);
    }

    args.extend([
        "-c:a".into(),
        "aac".into(),
        "-b:a".into(),
        "128k".into(),
        "-ac".into(),
        "2".into(),
        "-ar".into(),
        "48000".into(),
        "-movflags".into(),
        "+faststart".into(),
        "-map_metadata".into(),
        "-1".into(),
        "-sn".into(),
        "-dn".into(),
        "-progress".into(),
        "pipe:1".into(),
        output.to_string_lossy().to_string(),
    ]);
    run_ffmpeg_progress(
        "ffmpeg",
        &args,
        log_path,
        "encoding",
        duration_seconds,
        progress_base,
        progress_span,
        attempt,
        job_id,
    )
    .await
}

fn ffmpeg_encode_command_preview(
    input: &str,
    output: &Path,
    plan: &RenditionPlan,
    max_fps: Option<f32>,
) -> String {
    let fps = max_fps
        .map(|value| format!(",fps={value}"))
        .unwrap_or_default();
    format!(
        "ffmpeg -y -i '{}' -map 0:v:0 -map 0:a:0? -c:v {} -crf {} -pix_fmt yuv420p -profile:v high -level 4.1 -vf scale=-2:{}{} -c:a aac -b:a 128k -ac 2 -ar 48000 -movflags +faststart -map_metadata -1 '{}'",
        input,
        codec_encoder(plan.codec),
        plan.crf,
        plan.height,
        fps,
        output.display()
    )
}

fn codec_encoder(codec: Codec) -> &'static str {
    match codec {
        Codec::H264 => "libx264",
        Codec::H265 => "libx265",
        Codec::Av1 => "libaom-av1",
    }
}

async fn calculate_vmaf(
    original: &str,
    compressed: &Path,
    width: u32,
    height: u32,
) -> anyhow::Result<f32> {
    let log_path = compressed.with_extension("vmaf.json");
    let filter = format!("[0:v]scale={width}:{height}:flags=bicubic[dist];[1:v]scale={width}:{height}:flags=bicubic[ref];[dist][ref]libvmaf=log_fmt=json:log_path={}", log_path.display());
    run_command_owned(
        "ffmpeg",
        &vec![
            "-y".into(),
            "-i".into(),
            compressed.to_string_lossy().to_string(),
            "-i".into(),
            original.to_string(),
            "-lavfi".into(),
            filter,
            "-f".into(),
            "null".into(),
            "-".into(),
        ],
    )
    .await?;
    let json: Value = serde_json::from_slice(&fs::read(&log_path).await?)?;
    json["pooled_metrics"]["vmaf"]["mean"]
        .as_f64()
        .map(|v| v as f32)
        .ok_or_else(|| anyhow!("VMAF log did not contain pooled metric"))
}

async fn package_hls(
    input: &Path,
    hls_dir: &Path,
    plan: &RenditionPlan,
) -> anyhow::Result<PathBuf> {
    let playlist = hls_dir.join(format!("{}p.m3u8", plan.height));
    let segment = hls_dir.join(format!("{}p_%04d.ts", plan.height));
    run_command_owned(
        "ffmpeg",
        &vec![
            "-y".into(),
            "-i".into(),
            input.to_string_lossy().to_string(),
            "-map".into(),
            "0:v:0".into(),
            "-map".into(),
            "0:a:0?".into(),
            "-c:v".into(),
            "copy".into(),
            "-c:a".into(),
            "aac".into(),
            "-b:a".into(),
            "128k".into(),
            "-ac".into(),
            "2".into(),
            "-ar".into(),
            "48000".into(),
            "-hls_time".into(),
            "6".into(),
            "-hls_playlist_type".into(),
            "vod".into(),
            "-hls_flags".into(),
            "independent_segments".into(),
            "-hls_segment_type".into(),
            "mpegts".into(),
            "-hls_segment_filename".into(),
            segment.to_string_lossy().to_string(),
            playlist.to_string_lossy().to_string(),
        ],
    )
    .await?;
    Ok(playlist)
}

async fn write_master_playlist(
    hls_dir: &Path,
    asset_id: &str,
    metrics: &[RenditionMetric],
) -> anyhow::Result<PathBuf> {
    let mut body = "#EXTM3U\n#EXT-X-VERSION:3\n".to_string();
    for item in metrics {
        body.push_str(&format!(
            "#EXT-X-STREAM-INF:BANDWIDTH={},RESOLUTION={}x{},CODECS=\"{}\"\n{}p.m3u8\n",
            item.bitrate_kbps * 1000,
            item.width,
            item.height,
            hls_codec(item.codec),
            item.height
        ));
    }
    let path = hls_dir.join(format!("{asset_id}.m3u8"));
    fs::write(&path, body).await?;
    Ok(path)
}

async fn generate_thumbnail(input: &str, output: &Path) -> anyhow::Result<()> {
    run_command_owned(
        "ffmpeg",
        &vec![
            "-y".into(),
            "-ss".into(),
            "00:00:01".into(),
            "-i".into(),
            input.to_string(),
            "-frames:v".into(),
            "1".into(),
            "-q:v".into(),
            "3".into(),
            output.to_string_lossy().to_string(),
        ],
    )
    .await
}

async fn run_command_owned(program: &str, args: &[String]) -> anyhow::Result<()> {
    let output = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .output()
        .await
        .with_context(|| format!("failed to run {program}"))?;
    if output.status.success() {
        Ok(())
    } else {
        Err(anyhow!(
            "{program} failed: {}",
            String::from_utf8_lossy(&output.stderr)
        ))
    }
}

async fn run_ffmpeg_progress(
    program: &str,
    args: &[String],
    log_path: &Path,
    stage: &str,
    duration_seconds: Option<f32>,
    progress_base: f32,
    progress_span: f32,
    attempt: u32,
    job_id: &str,
) -> anyhow::Result<()> {
    let mut child = Command::new(program)
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .with_context(|| format!("failed to run {program}"))?;

    let stdout = child
        .stdout
        .take()
        .context("missing ffmpeg progress stdout")?;
    let stderr = child.stderr.take().context("missing ffmpeg stderr")?;
    let mut stdout = BufReader::new(stdout).lines();
    let mut stderr = BufReader::new(stderr).lines();
    let mut fields = HashMap::new();
    let mut stderr_tail = VecDeque::new();
    let mut max_progress = progress_base;

    loop {
        tokio::select! {
            line = stdout.next_line() => {
                match line? {
                    Some(line) => {
                        if let Some((key, value)) = line.split_once('=') {
                            fields.insert(key.to_string(), value.to_string());
                            if key == "progress" {
                                emit_progress_event(
                                    log_path,
                                    stage,
                                    &fields,
                                    duration_seconds,
                                    progress_base,
                                    progress_span,
                                    &mut max_progress,
                                    attempt,
                                    job_id,
                                )
                                .await
                                .ok();
                                fields.clear();
                            }
                        }
                    }
                    None => break,
                }
            }
            line = stderr.next_line() => {
                if let Some(line) = line? {
                    if !line.trim().is_empty() {
                        stderr_tail.push_back(line.clone());
                        while stderr_tail.len() > 20 {
                            stderr_tail.pop_front();
                        }
                        let level = ffmpeg_line_level(&line);
                        emit_log_context(
                            log_path,
                            level,
                            stage,
                            max_progress,
                            &line,
                            None,
                            None,
                            Some(attempt),
                            Some(job_id),
                        )
                        .await
                        .ok();
                    }
                }
            }
        }
    }

    let status = child.wait().await?;
    if status.success() {
        Ok(())
    } else {
        emit_error(
            log_path,
            stage,
            &format!("{program} exited with status {status}"),
            &stderr_tail.into_iter().collect::<Vec<_>>().join("\n"),
            attempt,
            job_id,
            max_progress,
        )
        .await
        .ok();
        Err(anyhow!("{program} failed with status {status}"))
    }
}

async fn emit_progress_event(
    log_path: &Path,
    stage: &str,
    fields: &HashMap<String, String>,
    duration_seconds: Option<f32>,
    progress_base: f32,
    progress_span: f32,
    max_progress: &mut f32,
    attempt: u32,
    job_id: &str,
) -> anyhow::Result<()> {
    let time = fields.get("out_time").or_else(|| fields.get("out_time_us"));
    let encoded_seconds = time.and_then(|value| parse_ffmpeg_time(value));
    let progress = match (encoded_seconds, duration_seconds) {
        (Some(done), Some(total)) if total > 0.0 => (progress_base
            + (done / total) * progress_span)
            .clamp(progress_base, progress_base + progress_span),
        _ => progress_base,
    };
    let progress = progress.max(*max_progress);
    *max_progress = progress;
    let message = format!(
        "frame={} fps={} time={} bitrate={} speed={}",
        fields.get("frame").map(String::as_str).unwrap_or("-"),
        fields.get("fps").map(String::as_str).unwrap_or("-"),
        fields.get("out_time").map(String::as_str).unwrap_or("-"),
        fields.get("bitrate").map(String::as_str).unwrap_or("-"),
        fields.get("speed").map(String::as_str).unwrap_or("-"),
    );
    emit_log_context(
        log_path,
        "INFO",
        stage,
        progress,
        &message,
        None,
        Some(fields.clone()),
        Some(attempt),
        Some(job_id),
    )
    .await
}

async fn emit_log(
    log_path: &Path,
    level: &str,
    stage: &str,
    progress: f32,
    message: &str,
    details: Option<&str>,
    fields: Option<HashMap<String, String>>,
) -> anyhow::Result<()> {
    emit_log_context(
        log_path, level, stage, progress, message, details, fields, None, None,
    )
    .await
}

async fn emit_log_context(
    log_path: &Path,
    level: &str,
    stage: &str,
    progress: f32,
    message: &str,
    details: Option<&str>,
    fields: Option<HashMap<String, String>>,
    attempt: Option<u32>,
    job_id: Option<&str>,
) -> anyhow::Result<()> {
    let event_type = if level == "ERROR" { "error" } else { "log" };
    let event = EncodingLogEvent {
        job_id: job_id.map(str::to_string),
        attempt,
        event_type: event_type.to_string(),
        level: level.to_string(),
        progress,
        stage: stage.to_string(),
        fps: fields
            .as_ref()
            .and_then(|values| values.get("fps"))
            .and_then(|value| value.parse::<f32>().ok()),
        bitrate: fields
            .as_ref()
            .and_then(|values| values.get("bitrate"))
            .cloned(),
        time: fields
            .as_ref()
            .and_then(|values| values.get("out_time"))
            .cloned(),
        speed: fields
            .as_ref()
            .and_then(|values| values.get("speed"))
            .cloned(),
        message: message.to_string(),
        details: details.map(str::to_string),
        timestamp: unix_now().to_string(),
        created_at: unix_now(),
    };
    let mut file = OpenOptions::new()
        .create(true)
        .append(true)
        .open(log_path)
        .await?;
    file.write_all(serde_json::to_string(&event)?.as_bytes())
        .await?;
    file.write_all(b"\n").await?;
    Ok(())
}

async fn emit_error(
    log_path: &Path,
    stage: &str,
    message: &str,
    details: &str,
    attempt: u32,
    job_id: &str,
    progress: f32,
) -> anyhow::Result<()> {
    emit_log_context(
        log_path,
        "ERROR",
        stage,
        progress,
        message,
        Some(details),
        None,
        Some(attempt),
        Some(job_id),
    )
    .await
}

fn ffmpeg_line_level(line: &str) -> &'static str {
    let lower = line.to_ascii_lowercase();
    if lower.contains("error")
        || lower.contains("failed")
        || lower.contains("invalid")
        || lower.contains("no such file")
        || lower.contains("unable")
    {
        "ERROR"
    } else if lower.contains("warning") || lower.contains("deprecated") {
        "WARN"
    } else {
        "INFO"
    }
}

fn parse_ffmpeg_time(value: &str) -> Option<f32> {
    if let Ok(micros) = value.parse::<f32>() {
        return Some(micros / 1_000_000.0);
    }
    let parts = value.split(':').collect::<Vec<_>>();
    if parts.len() != 3 {
        return None;
    }
    let hours = parts[0].parse::<f32>().ok()?;
    let minutes = parts[1].parse::<f32>().ok()?;
    let seconds = parts[2].parse::<f32>().ok()?;
    Some(hours * 3600.0 + minutes * 60.0 + seconds)
}

fn base_crf(codec: Codec, complexity: f32) -> u8 {
    match codec {
        Codec::H264 => {
            if complexity > 4.0 {
                20
            } else {
                22
            }
        }
        Codec::H265 => {
            if complexity > 4.0 {
                23
            } else {
                26
            }
        }
        Codec::Av1 => {
            if complexity > 4.0 {
                28
            } else {
                32
            }
        }
    }
}

fn ladder_crf(base: u8, height: u32, complexity: f32) -> u8 {
    let offset = match height {
        0..=360 => 4,
        361..=480 => 3,
        481..=720 => 1,
        _ => 0,
    };
    base.saturating_add(offset)
        .saturating_sub((complexity > 5.0) as u8)
}

fn ladder_bitrate(height: u32, codec: Codec, complexity: f32) -> u32 {
    let base = match height {
        240 => 350,
        360 => 650,
        480 => 1100,
        720 => 2400,
        _ => 4800,
    };
    let codec_factor = match codec {
        Codec::H264 => 1.0,
        Codec::H265 => 0.72,
        Codec::Av1 => 0.55,
    };
    ((base as f32 * codec_factor * (1.0 + complexity.min(6.0) * 0.045)) as u32).max(180)
}

fn preset_for(codec: Codec, complexity: f32) -> String {
    match codec {
        Codec::Av1 => "cpu-used=4".to_string(),
        _ if complexity > 5.0 => "veryslow".to_string(),
        _ if complexity > 2.5 => "slow".to_string(),
        _ => "medium".to_string(),
    }
}

fn minimum_crf(codec: Codec) -> u8 {
    match codec {
        Codec::H264 => 17,
        Codec::H265 => 20,
        Codec::Av1 => 24,
    }
}

fn estimate_vmaf(crf: u8, codec: Codec, height: u32) -> f32 {
    let base = match codec {
        Codec::H264 => 96.0,
        Codec::H265 => 97.0,
        Codec::Av1 => 97.5,
    };
    (base - (crf.saturating_sub(18) as f32 * 0.42) - if height <= 360 { 1.1 } else { 0.0 })
        .clamp(80.0, 98.5)
}

fn average_vmaf(metrics: &[RenditionMetric]) -> Option<f32> {
    let values = metrics
        .iter()
        .filter_map(|m| m.vmaf_score)
        .collect::<Vec<_>>();
    (!values.is_empty()).then(|| values.iter().sum::<f32>() / values.len() as f32)
}

async fn dir_size(path: &Path) -> anyhow::Result<u64> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || -> anyhow::Result<u64> {
        fn walk(path: &Path, total: &mut u64) -> anyhow::Result<()> {
            for entry in stdfs::read_dir(path)? {
                let entry = entry?;
                let meta = entry.metadata()?;
                if meta.is_dir() {
                    walk(&entry.path(), total)?;
                } else {
                    *total += meta.len();
                }
            }
            Ok(())
        }
        let mut total = 0;
        walk(&path, &mut total)?;
        Ok(total)
    })
    .await?
}

fn extract_metric_values(input: &str, key: &str) -> Vec<f32> {
    input
        .lines()
        .filter_map(|line| {
            line.split_once(key)
                .and_then(|(_, rest)| {
                    rest.split_once('=')
                        .map(|(_, v)| v.trim().parse::<f32>().ok())
                })
                .flatten()
        })
        .collect()
}

fn average(values: &[f32]) -> f32 {
    if values.is_empty() {
        0.0
    } else {
        values.iter().sum::<f32>() / values.len() as f32
    }
}
fn variance(values: &[f32]) -> f32 {
    if values.len() < 2 {
        0.0
    } else {
        let avg = average(values);
        values.iter().map(|v| (v - avg).powi(2)).sum::<f32>() / values.len() as f32
    }
}

fn parse_ratio(value: &str) -> Option<f32> {
    let (num, den) = value.split_once('/')?;
    let num = num.parse::<f32>().ok()?;
    let den = den.parse::<f32>().ok()?;
    (den != 0.0).then_some(num / den)
}

fn codec_slug(codec: Codec) -> &'static str {
    match codec {
        Codec::H264 => "h264",
        Codec::H265 => "h265",
        Codec::Av1 => "av1",
    }
}
fn hls_codec(codec: Codec) -> &'static str {
    match codec {
        Codec::H264 => "avc1.640028,mp4a.40.2",
        Codec::H265 => "hvc1.1.6.L120.90,mp4a.40.2",
        Codec::Av1 => "av01.0.08M.08,mp4a.40.2",
    }
}

fn quality_label(reduction: f32, vmaf: Option<f32>, codec: Codec) -> String {
    let codec_name = match codec {
        Codec::H264 => "H.264",
        Codec::H265 => "H.265",
        Codec::Av1 => "AV1",
    };
    match vmaf {
        Some(score) if score >= TARGET_VMAF => format!("{codec_name}: VMAF {score:.1}, visualmente preservado com ladder adaptativo"),
        Some(score) => format!("{codec_name}: VMAF {score:.1}, abaixo do alvo em alguma rendition; revisar visualmente"),
        None if reduction > 45.0 => format!("{codec_name}: reducao forte com estimativa perceptual; VMAF indisponivel neste FFmpeg"),
        None => format!("{codec_name}: compressao conservadora; VMAF indisponivel neste FFmpeg"),
    }
}

async fn write_asset(path: &Path, asset: &VideoAsset) -> anyhow::Result<()> {
    fs::write(path, serde_json::to_vec_pretty(asset)?).await?;
    Ok(())
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

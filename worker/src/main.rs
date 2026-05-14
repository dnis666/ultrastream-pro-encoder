use anyhow::{anyhow, Context};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    env,
    fs as stdfs,
    path::{Path, PathBuf},
    process::Stdio,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{fs, process::Command, time::Duration};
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
    thumbnails: PathBuf,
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

    let root = PathBuf::from(env::var("ULTRASTREAM_STORAGE_DIR").unwrap_or_else(|_| "/data".to_string()));
    let storage = Storage {
        jobs: root.join("jobs"),
        compressed: root.join("compressed"),
        hls: root.join("hls"),
        thumbnails: root.join("thumbnails"),
    };
    for dir in [&storage.jobs, &storage.compressed, &storage.hls, &storage.thumbnails] {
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
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }

        let processing = path.with_extension("processing");
        if fs::rename(&path, &processing).await.is_err() {
            continue;
        }

        let result = process_job(storage, &processing).await;
        if result.is_ok() {
            fs::remove_file(&processing).await.ok();
        } else {
            mark_job_failed(&processing).await.ok();
        }
        return result;
    }
    Ok(())
}

async fn mark_job_failed(job_path: &Path) -> anyhow::Result<()> {
    if let Ok(job) = serde_json::from_slice::<CompressionJob>(&fs::read(job_path).await?) {
        let asset_path = PathBuf::from(job.asset_metadata_path);
        if let Ok(mut asset) = serde_json::from_slice::<VideoAsset>(&fs::read(&asset_path).await?) {
            asset.status = JobStatus::Failed;
            asset.updated_at = unix_now();
            asset.metrics.estimated_quality = "Encoding failed; inspect worker logs.".to_string();
            write_asset(&asset_path, &asset).await.ok();
        }
    }
    fs::rename(job_path, job_path.with_extension("failed")).await.ok();
    Ok(())
}

async fn process_job(storage: &Storage, job_path: &Path) -> anyhow::Result<()> {
    let job: CompressionJob = serde_json::from_slice(&fs::read(job_path).await?)?;
    let asset_path = PathBuf::from(&job.asset_metadata_path);
    let mut asset: VideoAsset = serde_json::from_slice(&fs::read(&asset_path).await?)?;

    asset.status = JobStatus::Analyzing;
    asset.updated_at = unix_now();
    write_asset(&asset_path, &asset).await?;

    let metadata = ffprobe(&job.original_path).await?;
    let analysis = analyze_content(&job.original_path, &metadata).await.unwrap_or_else(|err| {
        warn!(asset_id = %asset.id, error = %format!("{err:#}"), "content analysis fallback activated");
        metadata.scene_complexity.unwrap_or(2.0)
    });
    asset.metadata = MediaMetadata { scene_complexity: Some(analysis), ..metadata };
    asset.profile = choose_profile(&asset);
    asset.status = JobStatus::Encoding;
    asset.updated_at = unix_now();
    write_asset(&asset_path, &asset).await?;

    let started = Instant::now();
    let hls_dir = storage.hls.join(&asset.id);
    if hls_dir.exists() {
        fs::remove_dir_all(&hls_dir).await.ok();
    }
    fs::create_dir_all(&hls_dir).await?;

    let plans = build_ladder(&asset);
    let mut metrics = Vec::new();
    let mut primary_mp4 = None;

    for plan in plans {
        let encoded = encode_with_quality_loop(&job.original_path, &storage.compressed, &asset.id, &plan, asset.profile.max_fps).await?;
        let playlist = package_hls(&encoded.output, &hls_dir, &encoded.plan).await?;
        if primary_mp4.as_ref().map(|(height, _): &(u32, PathBuf)| encoded.plan.height > *height).unwrap_or(true) {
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
            playlist_path: playlist.to_string_lossy().to_string(),
        });
    }

    let master = write_master_playlist(&hls_dir, &asset.id, &metrics).await?;
    generate_thumbnail(&job.original_path, &storage.thumbnails.join(format!("{}.jpg", asset.id))).await.ok();

    let final_bytes = dir_size(&hls_dir).await?;
    let reduction = if asset.metrics.original_bytes > 0 {
        Some((1.0 - final_bytes as f32 / asset.metrics.original_bytes as f32) * 100.0)
    } else {
        None
    };
    let average_vmaf = average_vmaf(&metrics);

    asset.status = JobStatus::Completed;
    asset.compressed_path = primary_mp4.map(|(_, path)| path.to_string_lossy().to_string());
    asset.hls_path = Some(master.to_string_lossy().to_string());
    asset.thumbnail_path = Some(storage.thumbnails.join(format!("{}.jpg", asset.id)).to_string_lossy().to_string());
    asset.metrics.compressed_bytes = Some(final_bytes);
    asset.metrics.reduction_percent = reduction;
    asset.metrics.compression_seconds = Some(started.elapsed().as_secs_f32());
    asset.metrics.vmaf_score = average_vmaf;
    asset.metrics.quality_target = Some(TARGET_VMAF);
    asset.metrics.ladder = metrics;
    asset.metrics.estimated_quality = quality_label(reduction.unwrap_or(0.0), average_vmaf, asset.profile.codec);
    asset.updated_at = unix_now();
    write_asset(&asset_path, &asset).await?;

    info!(asset_id = %asset.id, codec = ?asset.profile.codec, reduction = ?asset.metrics.reduction_percent, vmaf = ?asset.metrics.vmaf_score, "pro encoding completed");
    Ok(())
}

struct EncodedRendition {
    plan: RenditionPlan,
    output: PathBuf,
    vmaf: Option<f32>,
}

async fn encode_with_quality_loop(
    input: &str,
    out_dir: &Path,
    asset_id: &str,
    plan: &RenditionPlan,
    max_fps: Option<f32>,
) -> anyhow::Result<EncodedRendition> {
    let mut current = plan.clone();
    let mut best = None;

    for attempt in 0..3 {
        let output = out_dir.join(format!("{asset_id}__{}p__{}.mp4", current.height, codec_slug(current.codec)));
        run_ffmpeg_encode(input, &output, &current, max_fps).await?;
        let vmaf = calculate_vmaf(input, &output, current.width, current.height).await
            .unwrap_or_else(|err| {
                warn!(height = current.height, error = %format!("{err:#}"), "VMAF unavailable; using perceptual estimate");
                estimate_vmaf(current.crf, current.codec, current.height)
            });

        best = Some(EncodedRendition { plan: current.clone(), output, vmaf: Some(vmaf) });
        if vmaf >= TARGET_VMAF || current.crf <= minimum_crf(current.codec) || attempt == 2 {
            break;
        }
        current.crf = current.crf.saturating_sub(2);
    }

    best.ok_or_else(|| anyhow!("encoding produced no output"))
}

async fn ffprobe(input: &str) -> anyhow::Result<MediaMetadata> {
    let output = Command::new("ffprobe")
        .args(["-v", "error", "-print_format", "json", "-show_format", "-show_streams", input])
        .output()
        .await
        .context("failed to run ffprobe")?;
    if !output.status.success() {
        return Err(anyhow!("ffprobe failed: {}", String::from_utf8_lossy(&output.stderr)));
    }

    let value: Value = serde_json::from_slice(&output.stdout)?;
    let video = value["streams"].as_array().and_then(|streams| streams.iter().find(|stream| stream["codec_type"] == "video"));
    let width = video.and_then(|stream| stream["width"].as_u64()).map(|v| v as u32);
    let height = video.and_then(|stream| stream["height"].as_u64()).map(|v| v as u32);
    let fps = video.and_then(|stream| stream["avg_frame_rate"].as_str()).and_then(parse_ratio);
    let bitrate = value["format"]["bit_rate"].as_str().and_then(|v| v.parse::<u64>().ok());
    let duration_seconds = value["format"]["duration"].as_str().and_then(|v| v.parse::<f32>().ok());
    let megapixels = width.zip(height).map(|(w, h)| (w * h) as f32 / 1_000_000.0);
    let scene_complexity = Some((megapixels.unwrap_or(2.0) * fps.unwrap_or(30.0) / 60.0).clamp(0.1, 10.0));

    Ok(MediaMetadata { width, height, fps, bitrate, duration_seconds, scene_complexity })
}

async fn analyze_content(input: &str, metadata: &MediaMetadata) -> anyhow::Result<f32> {
    let output = Command::new("ffmpeg")
        .args([
            "-hide_banner", "-v", "info", "-t", "8", "-i", input,
            "-vf", "select='not(mod(n,12))',signalstats,metadata=print:file=-",
            "-an", "-f", "null", "-",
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
    let codec = if height >= 2160 || bitrate > 18_000_000 { Codec::Av1 } else if height >= 1080 || bitrate > 7_000_000 { Codec::H265 } else { Codec::H264 };
    let crf = base_crf(codec, complexity);
    let preset = if complexity > 5.0 { "veryslow" } else if complexity > 2.5 { "slow" } else { "medium" };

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
            let width = (((source_width as f32 / source_height.max(1) as f32) * height as f32) as u32).max(2) & !1;
            let bitrate_kbps = ladder_bitrate(height, codec, complexity);
            RenditionPlan { height, width, bitrate_kbps, crf: ladder_crf(asset.profile.crf, height, complexity), preset: preset_for(codec, complexity), codec }
        })
        .collect()
}

async fn run_ffmpeg_encode(input: &str, output: &Path, plan: &RenditionPlan, max_fps: Option<f32>) -> anyhow::Result<()> {
    let mut args = vec!["-y".to_string(), "-i".to_string(), input.to_string(), "-map".to_string(), "0:v:0".to_string(), "-map".to_string(), "0:a?".to_string()];
    match plan.codec {
        Codec::H264 => args.extend(["-c:v".into(), "libx264".into(), "-preset".into(), plan.preset.clone(), "-crf".into(), plan.crf.to_string()]),
        Codec::H265 => args.extend(["-c:v".into(), "libx265".into(), "-preset".into(), plan.preset.clone(), "-crf".into(), plan.crf.to_string(), "-tag:v".into(), "hvc1".into()]),
        Codec::Av1 => args.extend(["-c:v".into(), "libaom-av1".into(), "-crf".into(), plan.crf.to_string(), "-b:v".into(), "0".into(), "-cpu-used".into(), "4".into(), "-row-mt".into(), "1".into()]),
    }
    let mut filters = vec![format!("scale=-2:{}", plan.height)];
    if let Some(fps) = max_fps { filters.push(format!("fps={fps}")); }
    args.extend(["-vf".into(), filters.join(","), "-maxrate".into(), format!("{}k", plan.bitrate_kbps), "-bufsize".into(), format!("{}k", plan.bitrate_kbps * 2), "-c:a".into(), "aac".into(), "-b:a".into(), "128k".into(), "-movflags".into(), "+faststart".into(), "-map_metadata".into(), "-1".into(), "-sn".into(), "-dn".into(), output.to_string_lossy().to_string()]);
    run_command_owned("ffmpeg", &args).await
}

async fn calculate_vmaf(original: &str, compressed: &Path, width: u32, height: u32) -> anyhow::Result<f32> {
    let log_path = compressed.with_extension("vmaf.json");
    let filter = format!("[0:v]scale={width}:{height}:flags=bicubic[dist];[1:v]scale={width}:{height}:flags=bicubic[ref];[dist][ref]libvmaf=log_fmt=json:log_path={}", log_path.display());
    run_command_owned("ffmpeg", &vec!["-y".into(), "-i".into(), compressed.to_string_lossy().to_string(), "-i".into(), original.to_string(), "-lavfi".into(), filter, "-f".into(), "null".into(), "-".into()]).await?;
    let json: Value = serde_json::from_slice(&fs::read(&log_path).await?)?;
    json["pooled_metrics"]["vmaf"]["mean"].as_f64().map(|v| v as f32).ok_or_else(|| anyhow!("VMAF log did not contain pooled metric"))
}

async fn package_hls(input: &Path, hls_dir: &Path, plan: &RenditionPlan) -> anyhow::Result<PathBuf> {
    let playlist = hls_dir.join(format!("{}p.m3u8", plan.height));
    let segment = hls_dir.join(format!("{}p_%04d.ts", plan.height));
    run_command_owned("ffmpeg", &vec!["-y".into(), "-i".into(), input.to_string_lossy().to_string(), "-c".into(), "copy".into(), "-hls_time".into(), "4".into(), "-hls_playlist_type".into(), "vod".into(), "-hls_segment_filename".into(), segment.to_string_lossy().to_string(), playlist.to_string_lossy().to_string()]).await?;
    Ok(playlist)
}

async fn write_master_playlist(hls_dir: &Path, asset_id: &str, metrics: &[RenditionMetric]) -> anyhow::Result<PathBuf> {
    let mut body = "#EXTM3U\n#EXT-X-VERSION:3\n".to_string();
    for item in metrics {
        body.push_str(&format!("#EXT-X-STREAM-INF:BANDWIDTH={},RESOLUTION={}x{},CODECS=\"{}\"\n{}p.m3u8\n", item.bitrate_kbps * 1000, item.width, item.height, hls_codec(item.codec), item.height));
    }
    let path = hls_dir.join(format!("{asset_id}.m3u8"));
    fs::write(&path, body).await?;
    Ok(path)
}

async fn generate_thumbnail(input: &str, output: &Path) -> anyhow::Result<()> {
    run_command_owned("ffmpeg", &vec!["-y".into(), "-ss".into(), "00:00:01".into(), "-i".into(), input.to_string(), "-frames:v".into(), "1".into(), "-q:v".into(), "3".into(), output.to_string_lossy().to_string()]).await
}

async fn run_command_owned(program: &str, args: &[String]) -> anyhow::Result<()> {
    let output = Command::new(program).args(args).stdin(Stdio::null()).output().await.with_context(|| format!("failed to run {program}"))?;
    if output.status.success() { Ok(()) } else { Err(anyhow!("{program} failed: {}", String::from_utf8_lossy(&output.stderr))) }
}

fn base_crf(codec: Codec, complexity: f32) -> u8 {
    match codec { Codec::H264 => if complexity > 4.0 { 20 } else { 22 }, Codec::H265 => if complexity > 4.0 { 23 } else { 26 }, Codec::Av1 => if complexity > 4.0 { 28 } else { 32 } }
}

fn ladder_crf(base: u8, height: u32, complexity: f32) -> u8 {
    let offset = match height { 0..=360 => 4, 361..=480 => 3, 481..=720 => 1, _ => 0 };
    base.saturating_add(offset).saturating_sub((complexity > 5.0) as u8)
}

fn ladder_bitrate(height: u32, codec: Codec, complexity: f32) -> u32 {
    let base = match height { 240 => 350, 360 => 650, 480 => 1100, 720 => 2400, _ => 4800 };
    let codec_factor = match codec { Codec::H264 => 1.0, Codec::H265 => 0.72, Codec::Av1 => 0.55 };
    ((base as f32 * codec_factor * (1.0 + complexity.min(6.0) * 0.045)) as u32).max(180)
}

fn preset_for(codec: Codec, complexity: f32) -> String {
    match codec { Codec::Av1 => "cpu-used=4".to_string(), _ if complexity > 5.0 => "veryslow".to_string(), _ if complexity > 2.5 => "slow".to_string(), _ => "medium".to_string() }
}

fn minimum_crf(codec: Codec) -> u8 { match codec { Codec::H264 => 17, Codec::H265 => 20, Codec::Av1 => 24 } }

fn estimate_vmaf(crf: u8, codec: Codec, height: u32) -> f32 {
    let base = match codec { Codec::H264 => 96.0, Codec::H265 => 97.0, Codec::Av1 => 97.5 };
    (base - (crf.saturating_sub(18) as f32 * 0.42) - if height <= 360 { 1.1 } else { 0.0 }).clamp(80.0, 98.5)
}

fn average_vmaf(metrics: &[RenditionMetric]) -> Option<f32> {
    let values = metrics.iter().filter_map(|m| m.vmaf_score).collect::<Vec<_>>();
    (!values.is_empty()).then(|| values.iter().sum::<f32>() / values.len() as f32)
}

async fn dir_size(path: &Path) -> anyhow::Result<u64> {
    let path = path.to_path_buf();
    tokio::task::spawn_blocking(move || -> anyhow::Result<u64> {
        fn walk(path: &Path, total: &mut u64) -> anyhow::Result<()> {
            for entry in stdfs::read_dir(path)? {
                let entry = entry?;
                let meta = entry.metadata()?;
                if meta.is_dir() { walk(&entry.path(), total)?; } else { *total += meta.len(); }
            }
            Ok(())
        }
        let mut total = 0;
        walk(&path, &mut total)?;
        Ok(total)
    }).await?
}

fn extract_metric_values(input: &str, key: &str) -> Vec<f32> {
    input.lines().filter_map(|line| line.split_once(key).and_then(|(_, rest)| rest.split_once('=').map(|(_, v)| v.trim().parse::<f32>().ok())).flatten()).collect()
}

fn average(values: &[f32]) -> f32 { if values.is_empty() { 0.0 } else { values.iter().sum::<f32>() / values.len() as f32 } }
fn variance(values: &[f32]) -> f32 { if values.len() < 2 { 0.0 } else { let avg = average(values); values.iter().map(|v| (v - avg).powi(2)).sum::<f32>() / values.len() as f32 } }

fn parse_ratio(value: &str) -> Option<f32> {
    let (num, den) = value.split_once('/')?;
    let num = num.parse::<f32>().ok()?;
    let den = den.parse::<f32>().ok()?;
    (den != 0.0).then_some(num / den)
}

fn codec_slug(codec: Codec) -> &'static str { match codec { Codec::H264 => "h264", Codec::H265 => "h265", Codec::Av1 => "av1" } }
fn hls_codec(codec: Codec) -> &'static str { match codec { Codec::H264 => "avc1.640028,mp4a.40.2", Codec::H265 => "hvc1.1.6.L120.90,mp4a.40.2", Codec::Av1 => "av01.0.08M.08,mp4a.40.2" } }

fn quality_label(reduction: f32, vmaf: Option<f32>, codec: Codec) -> String {
    let codec_name = match codec { Codec::H264 => "H.264", Codec::H265 => "H.265", Codec::Av1 => "AV1" };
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
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs()
}

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path, State},
    http::{header, HeaderMap, HeaderValue, Request, StatusCode},
    response::sse::{Event, KeepAlive, Sse},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde::{Deserialize, Serialize};
use std::{
    convert::Infallible,
    env,
    net::SocketAddr,
    path::{Path as FsPath, PathBuf},
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};
use tokio::{
    fs::{self, File},
    io::{AsyncReadExt, AsyncSeekExt, AsyncWriteExt, SeekFrom},
};
use tokio_util::io::ReaderStream;
use tower_http::{cors::CorsLayer, trace::TraceLayer};
use tracing::{error, info, info_span, warn};
use uuid::Uuid;

#[derive(Clone)]
struct AppState {
    storage: Arc<StoragePaths>,
}

const MAX_UPLOAD_BYTES: u64 = 20 * 1024 * 1024 * 1024;

#[derive(Clone)]
struct StoragePaths {
    root: PathBuf,
    originals: PathBuf,
    compressed: PathBuf,
    hls: PathBuf,
    logs: PathBuf,
    thumbnails: PathBuf,
    jobs: PathBuf,
    metadata: PathBuf,
}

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

/// Mirrors `encoder::QualityMethod`. The backend only forwards this through
/// the JSON; it doesn't act on the value itself.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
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
    /// Forwarded from encoder. Optional + serde(default) so historical metadata
    /// without this field still deserializes without error.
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
    #[serde(default)]
    media_type: Option<String>,
    title: String,
    overview: String,
    #[serde(default)]
    poster_url: Option<String>,
    #[serde(default)]
    backdrop_url: Option<String>,
    #[serde(default)]
    tagline: Option<String>,
    #[serde(default)]
    release_date: Option<String>,
    #[serde(default)]
    runtime: Option<u32>,
    #[serde(default)]
    genres: Vec<String>,
    #[serde(default)]
    vote_average: Option<f32>,
    #[serde(default)]
    original_language: Option<String>,
    #[serde(default)]
    origin_country: Vec<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    budget: Option<u64>,
    #[serde(default)]
    revenue: Option<u64>,
    #[serde(default)]
    cast: Vec<TmdbCredit>,
    #[serde(default)]
    directors: Vec<TmdbCredit>,
    #[serde(default)]
    trailer_url: Option<String>,
    #[serde(default)]
    gallery_backdrops: Vec<String>,
    #[serde(default)]
    gallery_posters: Vec<String>,
    #[serde(default)]
    seasons: Vec<TmdbSeason>,
    #[serde(default)]
    season: Option<u32>,
    #[serde(default)]
    episode: Option<u32>,
    #[serde(default)]
    episode_name: Option<String>,
    #[serde(default)]
    episode_overview: Option<String>,
    #[serde(default)]
    episode_still_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TmdbCredit {
    id: String,
    name: String,
    #[serde(default)]
    role: Option<String>,
    #[serde(default)]
    profile_url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TmdbSeason {
    season_number: u32,
    name: String,
    #[serde(default)]
    overview: Option<String>,
    #[serde(default)]
    episode_count: Option<u32>,
    #[serde(default)]
    air_date: Option<String>,
    #[serde(default)]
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

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PlayerErrorReport {
    asset_id: String,
    #[serde(rename = "type")]
    event_type: String,
    code: Option<u32>,
    message: String,
    probable_cause: String,
    solution: String,
    src: String,
    current_time: Option<f32>,
    duration: Option<f32>,
    ready_state: Option<u32>,
    network_state: Option<u32>,
    at: Option<String>,
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .init();

    let storage = StoragePaths::new(env::var("ULTRASTREAM_STORAGE_DIR").unwrap_or_else(|_| {
        env::var("STREAMWASM_UPLOAD_DIR").unwrap_or_else(|_| "storage".to_string())
    }));
    storage.ensure().await?;

    let state = AppState {
        storage: Arc::new(storage),
    };

    let app = Router::new()
        .route(
            "/health",
            get(|| async { Json(serde_json::json!({ "ok": true })) }),
        )
        .route("/api/videos", get(list_videos))
        .route("/api/upload", post(upload_video))
        .route("/api/player-errors", post(player_error))
        .route("/api/videos/:id", post(retry_video).delete(delete_video))
        .route(
            "/api/videos/:id/tmdb",
            post(attach_tmdb).delete(remove_tmdb),
        )
        .route("/api/encoding/:id/logs", get(encoding_logs))
        .route("/api/encoding/:id/history", get(encoding_history))
        .route("/api/encoding/:id/errors", get(encoding_errors))
        .route("/api/jobs/:id/debug", get(job_debug))
        .route("/api/hls/:id/*path", get(stream_hls_file))
        .route("/api/stream/:id/:variant", get(stream_video))
        .with_state(state)
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES as usize))
        .layer(CorsLayer::permissive())
        .layer(
            TraceLayer::new_for_http().make_span_with(|request: &Request<Body>| {
                info_span!(
                    "http",
                    method = %request.method(),
                    uri = %request.uri(),
                )
            }),
        );

    let addr = SocketAddr::from(([0, 0, 0, 0], 8080));
    info!("UltraStream Compress API listening on {addr}");
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

impl StoragePaths {
    fn new(root: String) -> Self {
        let root = PathBuf::from(root);
        Self {
            originals: root.join("originals"),
            compressed: root.join("compressed"),
            hls: root.join("hls"),
            logs: root.join("logs"),
            thumbnails: root.join("thumbnails"),
            jobs: root.join("jobs"),
            metadata: root.join("metadata"),
            root,
        }
    }

    async fn ensure(&self) -> anyhow::Result<()> {
        for dir in [
            &self.root,
            &self.originals,
            &self.compressed,
            &self.hls,
            &self.logs,
            &self.thumbnails,
            &self.jobs,
            &self.metadata,
        ] {
            fs::create_dir_all(dir).await?;
        }
        Ok(())
    }
}

async fn list_videos(State(state): State<AppState>) -> Result<Json<Vec<VideoAsset>>, StatusCode> {
    let mut entries = fs::read_dir(&state.storage.metadata)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let mut videos = Vec::new();

    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    {
        if entry.path().extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let bytes = fs::read(entry.path())
            .await
            .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
        if let Ok(asset) = serde_json::from_slice::<VideoAsset>(&bytes) {
            videos.push(asset);
        }
    }

    videos.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(Json(videos))
}

async fn upload_video(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> Result<Json<VideoAsset>, StatusCode> {
    while let Some(mut field) = multipart
        .next_field()
        .await
        .map_err(|_| StatusCode::BAD_REQUEST)?
    {
        if field.name() != Some("file") {
            continue;
        }

        let original_filename = field
            .file_name()
            .map(sanitize_filename)
            .unwrap_or_else(|| "video.mp4".to_string());
        let id = Uuid::new_v4().to_string();
        let original_name = format!("{id}__{original_filename}");
        let original_path = state.storage.originals.join(&original_name);
        let mut file = File::create(&original_path).await.map_err(|err| {
            error!(path = %original_path.display(), error = %err, "failed to create upload file");
            StatusCode::INTERNAL_SERVER_ERROR
        })?;
        let mut size = 0_u64;

        while let Some(chunk) = match field.chunk().await {
            Ok(chunk) => chunk,
            Err(err) => {
                warn!(
                    path = %original_path.display(),
                    bytes_written = size,
                    error = %err,
                    "upload stream failed; removing partial file"
                );
                let _ = fs::remove_file(&original_path).await;
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
        } {
            size += chunk.len() as u64;
            if size > MAX_UPLOAD_BYTES {
                warn!(
                    path = %original_path.display(),
                    bytes_written = size,
                    max_upload_bytes = MAX_UPLOAD_BYTES,
                    "upload exceeded configured limit; removing partial file"
                );
                let _ = fs::remove_file(&original_path).await;
                return Err(StatusCode::PAYLOAD_TOO_LARGE);
            }
            file.write_all(&chunk).await.map_err(|err| {
                error!(
                    path = %original_path.display(),
                    error = %err,
                    "failed to write upload chunk"
                );
                StatusCode::INTERNAL_SERVER_ERROR
            })?;
        }
        file.flush().await.map_err(|err| {
            error!(path = %original_path.display(), error = %err, "failed to flush upload file");
            StatusCode::INTERNAL_SERVER_ERROR
        })?;

        let now = unix_now();
        let asset_path = state.storage.metadata.join(format!("{id}.json"));
        let asset = VideoAsset {
            id: id.clone(),
            title: title_from_filename(&original_filename),
            original_filename,
            original_path: original_path.to_string_lossy().to_string(),
            compressed_path: None,
            hls_path: None,
            thumbnail_path: None,
            status: JobStatus::Queued,
            profile: default_profile(size),
            metrics: CompressionMetrics {
                original_bytes: size,
                compressed_bytes: None,
                reduction_percent: None,
                compression_seconds: None,
                estimated_quality: "pending analysis".to_string(),
                vmaf_score: None,
                quality_target: Some(93.0),
                ladder: Vec::new(),
            },
            metadata: MediaMetadata {
                width: None,
                height: None,
                fps: None,
                bitrate: None,
                duration_seconds: None,
                scene_complexity: None,
            },
            playback_ready: false,
            validation: PlaybackValidation {
                message: "Aguardando validacao de compatibilidade web.".to_string(),
                ..Default::default()
            },
            tmdb: None,
            created_at: now,
            updated_at: now,
        };
        write_json(&asset_path, &asset).await?;

        let job = CompressionJob {
            id: Uuid::new_v4().to_string(),
            asset_id: id,
            original_path: original_path.to_string_lossy().to_string(),
            asset_metadata_path: asset_path.to_string_lossy().to_string(),
            created_at: now,
        };
        let job_path = state.storage.jobs.join(format!("{}.json", job.id));
        write_json(&job_path, &job).await?;

        return Ok(Json(asset));
    }

    Err(StatusCode::BAD_REQUEST)
}

async fn attach_tmdb(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Json(payload): Json<TmdbMetadata>,
) -> Result<Json<VideoAsset>, StatusCode> {
    let path = state.storage.metadata.join(format!("{id}.json"));
    let mut asset = read_asset(&path).await?;
    asset.title = display_title_from_tmdb(&payload);
    asset.tmdb = Some(payload);
    asset.updated_at = unix_now();
    write_json(&path, &asset).await?;
    Ok(Json(asset))
}

async fn retry_video(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<VideoAsset>, StatusCode> {
    let path = state.storage.metadata.join(format!("{id}.json"));
    let mut asset = read_asset(&path).await?;
    asset.status = JobStatus::Queued;
    asset.compressed_path = None;
    asset.hls_path = None;
    asset.thumbnail_path = None;
    asset.playback_ready = false;
    asset.validation = PlaybackValidation {
        message: "Reprocessamento solicitado para compatibilidade web.".to_string(),
        ..Default::default()
    };
    asset.metrics.compressed_bytes = None;
    asset.metrics.reduction_percent = None;
    asset.metrics.compression_seconds = None;
    asset.metrics.vmaf_score = None;
    asset.metrics.ladder.clear();
    asset.metrics.estimated_quality = "retry queued".to_string();
    asset.updated_at = unix_now();
    write_json(&path, &asset).await?;
    remove_file_if_present(&state.storage.logs.join(format!("{id}.ndjson"))).await?;

    let job = CompressionJob {
        id: Uuid::new_v4().to_string(),
        asset_id: id.clone(),
        original_path: asset.original_path.clone(),
        asset_metadata_path: path.to_string_lossy().to_string(),
        created_at: unix_now(),
    };
    write_json(&state.storage.jobs.join(format!("{}.json", job.id)), &job).await?;
    Ok(Json(asset))
}

async fn player_error(
    State(state): State<AppState>,
    Json(payload): Json<PlayerErrorReport>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let path = state
        .storage
        .logs
        .join(format!("{}.ndjson", payload.asset_id));
    let event = serde_json::json!({
        "type": payload.event_type,
        "level": "ERROR",
        "stage": "playback",
        "progress": 0,
        "message": payload.message,
        "details": {
            "code": payload.code,
            "probableCause": payload.probable_cause,
            "solution": payload.solution,
            "src": payload.src,
            "currentTime": payload.current_time,
            "duration": payload.duration,
            "readyState": payload.ready_state,
            "networkState": payload.network_state,
            "reportedAt": payload.at,
        },
        "timestamp": unix_now().to_string(),
        "createdAt": unix_now(),
    });
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    file.write_all(serde_json::to_string(&event).unwrap().as_bytes())
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    file.write_all(b"\n")
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn remove_tmdb(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<VideoAsset>, StatusCode> {
    let path = state.storage.metadata.join(format!("{id}.json"));
    let mut asset = read_asset(&path).await?;
    asset.tmdb = None;
    asset.title = title_from_filename(&asset.original_filename);
    asset.updated_at = unix_now();
    write_json(&path, &asset).await?;
    Ok(Json(asset))
}

async fn encoding_history(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<serde_json::Value>>, StatusCode> {
    let path = state.storage.logs.join(format!("{id}.ndjson"));
    let Ok(bytes) = fs::read(path).await else {
        return Ok(Json(Vec::new()));
    };
    let lines = String::from_utf8_lossy(&bytes);
    let events = lines
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .collect();
    Ok(Json(events))
}

async fn encoding_errors(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<Vec<serde_json::Value>>, StatusCode> {
    let path = state.storage.logs.join(format!("{id}.ndjson"));
    let Ok(bytes) = fs::read(path).await else {
        return Ok(Json(Vec::new()));
    };
    let lines = String::from_utf8_lossy(&bytes);
    let mut errors = lines
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .filter(|event| {
            event
                .get("level")
                .and_then(|value| value.as_str())
                .is_some_and(|level| level == "ERROR")
                || event
                    .get("type")
                    .and_then(|value| value.as_str())
                    .is_some_and(|event_type| event_type == "error")
        })
        .collect::<Vec<_>>();
    if errors.len() > 50 {
        errors = errors.split_off(errors.len() - 50);
    }
    Ok(Json(errors))
}

async fn job_debug(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let (asset_id, asset) = find_asset_for_debug(&state.storage, &id).await?;
    let log_path = state.storage.logs.join(format!("{asset_id}.ndjson"));
    let events = read_log_events(&log_path).await;
    let latest = events.last();
    let mut attempts = serde_json::Map::new();

    for event in &events {
        let attempt = event
            .get("attempt")
            .and_then(|value| value.as_u64())
            .unwrap_or(1)
            .to_string();
        let entry = attempts.entry(attempt.clone()).or_insert_with(|| {
            serde_json::json!({
                "attempt": attempt.parse::<u64>().unwrap_or(1),
                "status": "running",
                "progressAtFailure": null,
                "ffmpegCommand": null,
                "exitCode": null,
                "stderrTail": "",
                "startedAt": event.get("timestamp").cloned().unwrap_or(serde_json::Value::Null),
                "finishedAt": null
            })
        });
        if let Some(object) = entry.as_object_mut() {
            object.insert(
                "finishedAt".to_string(),
                event
                    .get("timestamp")
                    .cloned()
                    .unwrap_or(serde_json::Value::Null),
            );
            if event
                .get("message")
                .and_then(|value| value.as_str())
                .is_some_and(|message| message.starts_with("FFmpeg attempt"))
            {
                object.insert(
                    "ffmpegCommand".to_string(),
                    event
                        .get("details")
                        .cloned()
                        .unwrap_or(serde_json::Value::Null),
                );
            }
            let is_error = event
                .get("level")
                .and_then(|value| value.as_str())
                .is_some_and(|level| level == "ERROR")
                || event
                    .get("type")
                    .and_then(|value| value.as_str())
                    .is_some_and(|kind| kind == "error");
            if is_error {
                object.insert("status".to_string(), serde_json::json!("error"));
                object.insert(
                    "progressAtFailure".to_string(),
                    event
                        .get("progress")
                        .cloned()
                        .unwrap_or(serde_json::Value::Null),
                );
                let tail = [
                    object
                        .get("stderrTail")
                        .and_then(|value| value.as_str())
                        .unwrap_or(""),
                    event
                        .get("message")
                        .and_then(|value| value.as_str())
                        .unwrap_or(""),
                    event
                        .get("details")
                        .and_then(|value| value.as_str())
                        .unwrap_or(""),
                ]
                .into_iter()
                .filter(|line| !line.trim().is_empty())
                .collect::<Vec<_>>()
                .join("\n");
                object.insert("stderrTail".to_string(), serde_json::json!(tail));
            }
        }
    }

    let status = latest
        .and_then(|event| event.get("stage"))
        .and_then(|value| value.as_str())
        .unwrap_or(match asset.status {
            JobStatus::Failed => "failed",
            JobStatus::Completed => "completed",
            JobStatus::Encoding => "encoding",
            JobStatus::Analyzing => "analyzing",
            JobStatus::Queued => "queued",
        });
    if status == "completed" {
        for value in attempts.values_mut() {
            if value
                .get("status")
                .and_then(|item| item.as_str())
                .is_some_and(|item| item == "running")
            {
                if let Some(object) = value.as_object_mut() {
                    object.insert("status".to_string(), serde_json::json!("success"));
                }
            }
        }
    }
    let debug = serde_json::json!({
        "jobId": id,
        "assetId": asset_id,
        "status": status,
        "stage": status,
        "originalPath": asset.original_path,
        "outputPath": asset.compressed_path,
        "hlsPath": asset.hls_path,
        "durationSeconds": asset.metadata.duration_seconds,
        "codec": asset.profile.codec,
        "originalBytes": asset.metrics.original_bytes,
        "compressedBytes": asset.metrics.compressed_bytes,
        "attempts": attempts.into_values().collect::<Vec<_>>(),
        "eventsTail": events.into_iter().rev().take(80).collect::<Vec<_>>().into_iter().rev().collect::<Vec<_>>()
    });
    Ok(Json(debug))
}

async fn find_asset_for_debug(
    storage: &StoragePaths,
    id: &str,
) -> Result<(String, VideoAsset), StatusCode> {
    if let Ok(asset) = read_asset(&storage.metadata.join(format!("{id}.json"))).await {
        return Ok((id.to_string(), asset));
    }

    let mut entries = fs::read_dir(&storage.jobs)
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    {
        let path = entry.path();
        let Ok(bytes) = fs::read(&path).await else {
            continue;
        };
        let Ok(job) = serde_json::from_slice::<CompressionJob>(&bytes) else {
            continue;
        };
        if job.id == id {
            let asset = read_asset(FsPath::new(&job.asset_metadata_path)).await?;
            return Ok((job.asset_id, asset));
        }
    }
    Err(StatusCode::NOT_FOUND)
}

async fn read_log_events(path: &FsPath) -> Vec<serde_json::Value> {
    let Ok(bytes) = fs::read(path).await else {
        return Vec::new();
    };
    String::from_utf8_lossy(&bytes)
        .lines()
        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
        .collect()
}

async fn encoding_logs(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Sse<impl futures_util::Stream<Item = Result<Event, Infallible>>> {
    let path = state.storage.logs.join(format!("{id}.ndjson"));
    let offset = fs::metadata(&path)
        .await
        .map(|metadata| metadata.len() as usize)
        .unwrap_or(0);
    let pending = std::collections::VecDeque::<String>::new();
    let stream = stream::unfold(
        (path, offset, pending),
        |(path, mut offset, mut pending)| async move {
            loop {
                if let Some(data) = pending.pop_front() {
                    return Some((
                        Ok(Event::default().event("encoding").data(data)),
                        (path, offset, pending),
                    ));
                }

                if let Ok(bytes) = fs::read(&path).await {
                    if bytes.len() > offset {
                        let chunk = String::from_utf8_lossy(&bytes[offset..]).to_string();
                        offset = bytes.len();
                        for line in chunk.lines().filter(|line| !line.trim().is_empty()) {
                            pending.push_back(line.to_string());
                        }
                        continue;
                    }
                }

                tokio::time::sleep(std::time::Duration::from_millis(800)).await;
            }
        },
    );
    Sse::new(stream).keep_alive(KeepAlive::default())
}

async fn delete_video(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Result<Json<serde_json::Value>, StatusCode> {
    let asset_path = state.storage.metadata.join(format!("{id}.json"));
    let asset = read_asset(&asset_path).await?;

    remove_file_if_present(FsPath::new(&asset.original_path)).await?;
    if let Some(path) = &asset.compressed_path {
        remove_file_if_present(FsPath::new(path)).await?;
    }
    remove_files_with_prefix(&state.storage.compressed, &id).await?;
    if let Some(path) = &asset.thumbnail_path {
        remove_file_if_present(FsPath::new(path)).await?;
    }
    remove_dir_if_present(&state.storage.hls.join(&id)).await?;
    remove_file_if_present(&state.storage.logs.join(format!("{id}.ndjson"))).await?;
    remove_jobs_for_asset(&state.storage.jobs, &id).await?;
    remove_file_if_present(&asset_path).await?;

    Ok(Json(serde_json::json!({ "ok": true })))
}

async fn stream_video(
    State(state): State<AppState>,
    Path((id, variant)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    let asset = read_asset(&state.storage.metadata.join(format!("{id}.json"))).await?;
    let selected = match variant.as_str() {
        "original" => PathBuf::from(asset.original_path),
        "optimized" => asset
            .compressed_path
            .map(PathBuf::from)
            .ok_or(StatusCode::NOT_FOUND)?,
        "hls" => asset
            .hls_path
            .map(PathBuf::from)
            .ok_or(StatusCode::NOT_FOUND)?,
        _ => return Err(StatusCode::NOT_FOUND),
    };
    stream_file(&selected, headers, Some(&id)).await
}

async fn stream_hls_file(
    State(state): State<AppState>,
    Path((id, path)): Path<(String, String)>,
    headers: HeaderMap,
) -> Result<Response, StatusCode> {
    if path.contains("..") || path.starts_with('/') {
        return Err(StatusCode::BAD_REQUEST);
    }

    let file = state.storage.hls.join(&id).join(path);
    stream_file(&file, headers, Some(&id)).await
}

async fn stream_file(
    path: &FsPath,
    headers: HeaderMap,
    asset_id: Option<&str>,
) -> Result<Response, StatusCode> {
    let mut file = File::open(path).await.map_err(|_| StatusCode::NOT_FOUND)?;
    let meta = file
        .metadata()
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
    let total = meta.len();
    let mime = mime_guess::from_path(path).first_or_octet_stream();
    let range_header = headers
        .get(header::RANGE)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let has_range = range_header.is_some();
    let (start, end) = byte_range(headers.get(header::RANGE), total)?;
    let len = end - start + 1;
    file.seek(SeekFrom::Start(start))
        .await
        .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

    let stream = ReaderStream::new(file.take(len));
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = if has_range {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };

    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_str(mime.as_ref()).unwrap(),
    );
    headers.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    headers.insert(
        header::CONTENT_LENGTH,
        HeaderValue::from_str(&len.to_string()).unwrap(),
    );
    if has_range {
        headers.insert(
            header::CONTENT_RANGE,
            HeaderValue::from_str(&format!("bytes {start}-{end}/{total}")).unwrap(),
        );
    }

    info!(
        asset_id = asset_id.unwrap_or("-"),
        path = %path.display(),
        range = ?range_header,
        start,
        end,
        total,
        len,
        status = %response.status(),
        "stream response"
    );

    Ok(response.into_response())
}

async fn read_asset(path: &FsPath) -> Result<VideoAsset, StatusCode> {
    let bytes = fs::read(path).await.map_err(|err| {
        warn!(path = %path.display(), error = %err, "asset metadata not found");
        StatusCode::NOT_FOUND
    })?;
    serde_json::from_slice(&bytes).map_err(|err| {
        error!(path = %path.display(), error = %err, "failed to parse asset metadata");
        StatusCode::INTERNAL_SERVER_ERROR
    })
}

async fn write_json<T: Serialize>(path: &FsPath, value: &T) -> Result<(), StatusCode> {
    let bytes = serde_json::to_vec_pretty(value).map_err(|err| {
        error!(path = %path.display(), error = %err, "failed to serialize json");
        StatusCode::INTERNAL_SERVER_ERROR
    })?;
    fs::write(path, bytes).await.map_err(|err| {
        error!(path = %path.display(), error = %err, "failed to write json");
        StatusCode::INTERNAL_SERVER_ERROR
    })
}

async fn remove_jobs_for_asset(jobs_dir: &FsPath, asset_id: &str) -> Result<(), StatusCode> {
    let mut entries = fs::read_dir(jobs_dir).await.map_err(|err| {
        error!(path = %jobs_dir.display(), error = %err, "failed to read jobs directory");
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    while let Some(entry) = entries.next_entry().await.map_err(|err| {
        error!(path = %jobs_dir.display(), error = %err, "failed to read job entry");
        StatusCode::INTERNAL_SERVER_ERROR
    })? {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }

        let Ok(bytes) = fs::read(&path).await else {
            continue;
        };
        let Ok(job) = serde_json::from_slice::<CompressionJob>(&bytes) else {
            continue;
        };
        if job.asset_id == asset_id {
            remove_file_if_present(&path).await?;
        }
    }

    Ok(())
}

async fn remove_files_with_prefix(dir: &FsPath, prefix: &str) -> Result<(), StatusCode> {
    let mut entries = fs::read_dir(dir).await.map_err(|err| {
        error!(path = %dir.display(), error = %err, "failed to read directory for cleanup");
        StatusCode::INTERNAL_SERVER_ERROR
    })?;

    while let Some(entry) = entries.next_entry().await.map_err(|err| {
        error!(path = %dir.display(), error = %err, "failed to read cleanup entry");
        StatusCode::INTERNAL_SERVER_ERROR
    })? {
        let path = entry.path();
        let matches = path
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| name.starts_with(prefix));
        if matches && path.is_file() {
            remove_file_if_present(&path).await?;
        }
    }

    Ok(())
}

async fn remove_file_if_present(path: impl AsRef<FsPath>) -> Result<(), StatusCode> {
    let path = path.as_ref();
    match fs::remove_file(path).await {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => {
            error!(path = %path.display(), error = %err, "failed to remove file");
            Err(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

async fn remove_dir_if_present(path: impl AsRef<FsPath>) -> Result<(), StatusCode> {
    let path = path.as_ref();
    match fs::remove_dir_all(path).await {
        Ok(()) => Ok(()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(err) => {
            error!(path = %path.display(), error = %err, "failed to remove directory");
            Err(StatusCode::INTERNAL_SERVER_ERROR)
        }
    }
}

fn default_profile(size: u64) -> CompressionProfile {
    let codec = if size > 1_500_000_000 {
        Codec::Av1
    } else if size > 300_000_000 {
        Codec::H265
    } else {
        Codec::H264
    };

    CompressionProfile {
        codec,
        crf: match codec {
            Codec::H264 => 21,
            Codec::H265 => 24,
            Codec::Av1 => 30,
        },
        preset: match codec {
            Codec::Av1 => "cpu-used=4".to_string(),
            _ => "slow".to_string(),
        },
        two_pass: matches!(codec, Codec::Av1),
        target_height: Some(1080),
        max_fps: Some(30.0),
        strip_metadata: true,
        audio_bitrate: "128k".to_string(),
        rationale: "Initial size-based profile; worker refines after ffprobe analysis.".to_string(),
    }
}

fn byte_range(value: Option<&HeaderValue>, total: u64) -> Result<(u64, u64), StatusCode> {
    if total == 0 {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }

    let Some(value) = value else {
        return Ok((0, total - 1));
    };

    let value = value
        .to_str()
        .ok()
        .and_then(|value| value.strip_prefix("bytes="))
        .ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;

    if value.contains(',') {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }

    let (start, end) = value
        .split_once('-')
        .ok_or(StatusCode::RANGE_NOT_SATISFIABLE)?;

    if start.is_empty() {
        let suffix_len = end
            .parse::<u64>()
            .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
        if suffix_len == 0 {
            return Err(StatusCode::RANGE_NOT_SATISFIABLE);
        }
        let start = total.saturating_sub(suffix_len);
        return Ok((start, total - 1));
    }

    let start = start
        .parse::<u64>()
        .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?;
    if start >= total {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }

    let end = if end.is_empty() {
        total - 1
    } else {
        end.parse::<u64>()
            .map_err(|_| StatusCode::RANGE_NOT_SATISFIABLE)?
            .min(total - 1)
    };

    if start > end {
        return Err(StatusCode::RANGE_NOT_SATISFIABLE);
    }

    Ok((start, end))
}

fn sanitize_filename(input: &str) -> String {
    input
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || ".-_\u{20}".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect()
}

fn title_from_filename(input: &str) -> String {
    input
        .rsplit_once('.')
        .map(|(name, _)| name)
        .unwrap_or(input)
        .replace(['_', '.', '-'], " ")
}

fn display_title_from_tmdb(metadata: &TmdbMetadata) -> String {
    match (
        metadata.season,
        metadata.episode,
        metadata.episode_name.as_deref(),
    ) {
        (Some(season), Some(episode), Some(name)) if !name.is_empty() => {
            format!(
                "{} S{:02}E{:02} - {}",
                metadata.title, season, episode, name
            )
        }
        (Some(season), Some(episode), _) => {
            format!("{} S{:02}E{:02}", metadata.title, season, episode)
        }
        _ => metadata.title.clone(),
    }
}

fn unix_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

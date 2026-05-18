export type JobStatus = "queued" | "analyzing" | "encoding" | "completed" | "failed";
export type Codec = "h264" | "h265" | "av1";

export type VideoAsset = {
  id: string;
  title: string;
  originalFilename: string;
  compressedPath: string | null;
  hlsPath: string | null;
  thumbnailPath: string | null;
  status: JobStatus;
  profile: {
    codec: Codec;
    crf: number;
    preset: string;
    twoPass: boolean;
    targetHeight: number | null;
    maxFps: number | null;
    rationale: string;
  };
  metrics: {
    originalBytes: number;
    compressedBytes: number | null;
    reductionPercent: number | null;
    compressionSeconds: number | null;
    estimatedQuality: string;
    vmafScore: number | null;
    qualityTarget: number | null;
    ladder: RenditionMetric[];
  };
  metadata: {
    width: number | null;
    height: number | null;
    fps: number | null;
    bitrate: number | null;
    durationSeconds: number | null;
    sceneComplexity: number | null;
  };
  playbackReady?: boolean;
  validation?: {
    playbackReady: boolean;
    videoCodec: string | null;
    pixelFormat: string | null;
    audioCodec: string | null;
    sampleRate: number | null;
    channels: number | null;
    durationSeconds: number | null;
    hlsSegments: number;
    message: string;
  };
  tmdb: {
    tmdbId: string;
    mediaType?: string | null;
    title: string;
    overview: string;
    posterUrl: string | null;
    backdropUrl?: string | null;
    tagline?: string | null;
    releaseDate?: string | null;
    runtime?: number | null;
    genres?: string[];
    voteAverage?: number | null;
    originalLanguage?: string | null;
    originCountry?: string[];
    status?: string | null;
    budget?: number | null;
    revenue?: number | null;
    cast?: TmdbCredit[];
    directors?: TmdbCredit[];
    trailerUrl?: string | null;
    galleryBackdrops?: string[];
    galleryPosters?: string[];
    seasons?: TmdbSeason[];
    season?: number | null;
    episode?: number | null;
    episodeName?: string | null;
    episodeOverview?: string | null;
    episodeStillUrl?: string | null;
  } | null;
  createdAt: number;
  updatedAt: number;
};

export type TmdbCredit = {
  id: string;
  name: string;
  role?: string | null;
  profileUrl?: string | null;
};

export type TmdbSeason = {
  seasonNumber: number;
  name: string;
  overview?: string | null;
  episodeCount?: number | null;
  airDate?: string | null;
  posterUrl?: string | null;
};

export type TmdbMetadata = NonNullable<VideoAsset["tmdb"]>;

export type QualityMethod = "vmaf" | "perceptual";

export type RenditionMetric = {
  height: number;
  width: number;
  bitrateKbps: number;
  codec: Codec;
  crf: number;
  bytes: number;
  vmafScore: number | null;
  /** `vmaf` when libvmaf measured this rendition, `perceptual` when the
   *  encoder fell back to `estimate_vmaf`. Optional for backwards compatibility
   *  with older metadata. */
  vmafMethod?: QualityMethod | null;
  playlistPath: string;
};

export type EncodingLogEvent = {
  jobId?: string | null;
  attempt?: number | null;
  type?: "log" | "error" | string;
  level?: "INFO" | "WARN" | "ERROR" | string;
  progress: number;
  stage: "idle" | "uploading" | "analyzing" | "encoding" | "finalizing" | "completed" | "failed" | string;
  fps?: number | null;
  bitrate?: string | null;
  time?: string | null;
  speed?: string | null;
  message: string;
  details?: string | null;
  timestamp?: string | null;
  createdAt?: number;
};

export type JobDebug = {
  jobId: string;
  assetId: string;
  status: string;
  stage: string;
  attempts: Array<{
    attempt: number;
    status: string;
    progressAtFailure: number | null;
    ffmpegCommand: string | null;
    exitCode: number | null;
    stderrTail: string;
    startedAt: string | null;
    finishedAt: string | null;
  }>;
};

export const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";

export async function fetchVideos(): Promise<VideoAsset[]> {
  const response = await fetch(`${apiUrl}/api/videos`, { cache: "no-store" });
  if (!response.ok) throw new Error("Failed to load videos");
  return response.json();
}

export async function deleteVideo(videoId: string) {
  const response = await fetch(`${apiUrl}/api/videos/${videoId}`, { method: "DELETE" });
  if (!response.ok) throw new Error("Failed to delete video");
}

export async function retryVideo(videoId: string): Promise<VideoAsset> {
  const response = await fetch(`${apiUrl}/api/videos/${videoId}`, { method: "POST" });
  if (!response.ok) throw new Error("Failed to retry video");
  return response.json();
}

export async function attachTmdb(videoId: string, metadata: TmdbMetadata): Promise<VideoAsset> {
  const response = await fetch(`${apiUrl}/api/videos/${videoId}/tmdb`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(metadata),
  });
  if (!response.ok) throw new Error("Failed to attach TMDB metadata");
  return response.json();
}

export async function removeTmdb(videoId: string): Promise<VideoAsset> {
  const response = await fetch(`${apiUrl}/api/videos/${videoId}/tmdb`, { method: "DELETE" });
  if (!response.ok) throw new Error("Failed to remove TMDB metadata");
  return response.json();
}

export async function fetchEncodingHistory(videoId: string): Promise<EncodingLogEvent[]> {
  const response = await fetch(`${apiUrl}/api/encoding/${videoId}/history`, { cache: "no-store" });
  if (!response.ok) return [];
  return response.json();
}

export async function fetchEncodingErrors(videoId: string): Promise<EncodingLogEvent[]> {
  const response = await fetch(`${apiUrl}/api/encoding/${videoId}/errors`, { cache: "no-store" });
  if (!response.ok) return [];
  return response.json();
}

export async function fetchJobDebug(jobOrAssetId: string): Promise<JobDebug | null> {
  const response = await fetch(`${apiUrl}/api/jobs/${jobOrAssetId}/debug`, { cache: "no-store" });
  if (!response.ok) return null;
  return response.json();
}

export function streamUrl(asset: VideoAsset, variant: "original" | "optimized" = "optimized") {
  const selected = variant === "optimized" && asset.compressedPath ? "optimized" : "original";
  return `${apiUrl}/api/stream/${asset.id}/${selected}`;
}

export function hlsUrl(asset: VideoAsset) {
  return asset.hlsPath ? `${apiUrl}/api/hls/${asset.id}/${asset.id}.m3u8` : null;
}

export function formatBytes(bytes: number | null | undefined) {
  if (!bytes) return "-";
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
}

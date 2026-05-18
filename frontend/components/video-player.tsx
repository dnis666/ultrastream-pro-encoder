"use client";

import { apiUrl } from "@/lib/api";
import { AlertTriangle, Copy, Maximize, Pause, Play, RefreshCw, Terminal, Volume2 } from "lucide-react";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";

type VideoPlayerProps = {
  assetId?: string;
  src: string;
  hlsSrc?: string | null;
  poster?: string;
  title: string;
  renditions?: { height: number; bitrateKbps: number; codec: string }[];
  onReprocess?: () => void;
  onViewLogs?: () => void;
};

type PlayerDebug = {
  event: string;
  time: number;
  duration: number;
  buffered: string;
  src: string;
  networkState: number;
  readyState: number;
  playbackRate: number;
  droppedFrames: number | null;
  at: string;
  details?: string;
};

function VideoPlayerComponent({ assetId, src, hlsSrc, poster, title, renditions = [], onReprocess, onViewLogs }: VideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const hlsDestroyRef = useRef<(() => void) | null>(null);
  const attachedSourceRef = useRef<string | null>(null);
  const playerInstanceRef = useRef(Math.random().toString(36).slice(2));
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [volume, setVolume] = useState(0.8);
  const [quality, setQuality] = useState("auto");
  const [buffer, setBuffer] = useState(0);
  const [debug, setDebug] = useState<PlayerDebug | null>(null);
  const [debugLog, setDebugLog] = useState<PlayerDebug[]>([]);
  const [playbackError, setPlaybackError] = useState<PlayerDebug | null>(null);
  const retryCountRef = useRef(0);
  const tracks = useMemo(() => ["Português", "English", "Off"], []);
  const selectedSource = useMemo(() => hlsSrc ?? src, [hlsSrc, src]);

  const captureDebug = useCallback((eventName: string, details?: string) => {
    const video = videoRef.current;
    if (!video) return null;
    const item: PlayerDebug = {
      event: eventName,
      time: Number.isFinite(video.currentTime) ? video.currentTime : 0,
      duration: Number.isFinite(video.duration) ? video.duration : 0,
      buffered: bufferedRanges(video),
      src: video.currentSrc || video.src || selectedSource,
      networkState: video.networkState,
      readyState: video.readyState,
      playbackRate: video.playbackRate,
      droppedFrames: droppedFrames(video),
      at: new Date().toISOString(),
      details,
    };
    console.info("[PLAYER]", item);
    setDebug(item);
    setDebugLog((current) => [...current, item].slice(-80));
    if (eventName === "error") {
      setPlaybackError(item);
      if (assetId) void reportPlayerError(assetId, item);
    }
    return item;
  }, [assetId, selectedSource]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
  }, [volume]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !selectedSource) return;
    if (attachedSourceRef.current === selectedSource) return;

    const currentTime = video.currentTime;
    const wasPlaying = !video.paused && !video.ended;
    hlsDestroyRef.current?.();
    hlsDestroyRef.current = null;
    attachedSourceRef.current = selectedSource;

    if (hlsSrc && !video.canPlayType("application/vnd.apple.mpegurl")) {
      void import("hls.js").then(({ default: Hls }) => {
        if (attachedSourceRef.current !== selectedSource || !Hls.isSupported()) return;
        const hls = new Hls({
          capLevelToPlayerSize: true,
          enableWorker: true,
          lowLatencyMode: false,
          backBufferLength: 90,
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          captureDebug("hls-error", `${data.type}:${data.details}${data.fatal ? " fatal" : ""}`);
          if (data.fatal) {
            const item = captureDebug("error", `${data.type}:${data.details}`);
            if (item) setPlaybackError(item);
          }
        });
        hls.loadSource(hlsSrc);
        hls.attachMedia(video);
        hlsDestroyRef.current = () => hls.destroy();
      });
    } else if (video.src !== selectedSource) {
      video.src = selectedSource;
      video.load();
    }

    captureDebug("source-attached", `wasPlaying=${wasPlaying} currentTime=${currentTime.toFixed(2)}`);
    return () => {
    hlsDestroyRef.current?.();
    hlsDestroyRef.current = null;
    retryCountRef.current = 0;
    setPlaybackError(null);
    };
  }, [captureDebug, hlsSrc, selectedSource]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const events = ["play", "pause", "seeking", "seeked", "waiting", "stalled", "ended", "error", "loadedmetadata", "canplay", "durationchange", "emptied", "abort"] as const;
    const handlers = events.map((eventName) => {
      const handler = () => {
        const detail = eventName === "error" ? mediaError(video) : undefined;
        captureDebug(eventName, detail);
        if (eventName === "play") setPlaying(true);
        if (eventName === "pause" || eventName === "ended") setPlaying(false);
      };
      video.addEventListener(eventName, handler);
      return { eventName, handler };
    });
    let lastLoggedSecond = -1;
    const onTimeUpdate = () => {
      updateProgress();
      const second = Math.floor(video.currentTime);
      if (second !== lastLoggedSecond && second % 5 === 0) {
        lastLoggedSecond = second;
        captureDebug("timeupdate");
      }
    };
    video.addEventListener("timeupdate", onTimeUpdate);
    return () => {
      handlers.forEach(({ eventName, handler }) => video.removeEventListener(eventName, handler));
      video.removeEventListener("timeupdate", onTimeUpdate);
    };
  }, [captureDebug]);

  function updateProgress() {
    const video = videoRef.current;
    if (!video || !video.duration) return;
    setProgress((video.currentTime / video.duration) * 100);
    if (video.buffered.length) {
      setBuffer((video.buffered.end(video.buffered.length - 1) / video.duration) * 100);
    }
  }

  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      void video.play();
    } else {
      video.pause();
    }
  }

  function seek(value: number) {
    const video = videoRef.current;
    if (!video || !video.duration) return;
    video.currentTime = (value / 100) * video.duration;
    setProgress(value);
    captureDebug("manual-seek", `target=${video.currentTime.toFixed(2)}`);
  }

  async function copyLogs() {
    await navigator.clipboard.writeText(debugLog.map(formatDebug).join("\n"));
  }

  function retryPlayback() {
    const video = videoRef.current;
    if (!video) return;
    if (retryCountRef.current >= 1 || video.error?.code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
      captureDebug("retry-blocked", "max retry reached or unsupported media config");
      return;
    }
    retryCountRef.current += 1;
    setPlaybackError(null);
    const time = video.currentTime;
    video.load();
    video.currentTime = time;
    void video.play();
    captureDebug("retry", `resume=${time.toFixed(2)}`);
  }

  return (
    <section className="overflow-hidden rounded border border-line bg-black shadow-glow">
      <div className="relative aspect-video bg-black">
        <video
          ref={videoRef}
          className="h-full w-full object-contain"
          poster={poster}
          playsInline
          preload="metadata"
        />
        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/80 via-transparent to-black/20" />
        {playbackError ? (
          <div className="absolute inset-0 z-10 grid place-items-center bg-black/70 p-5">
            <div className="max-w-lg rounded border border-red-400/30 bg-slate-950/95 p-5 text-red-50 shadow-2xl">
              <p className="flex items-center gap-2 text-lg font-black"><AlertTriangle className="h-5 w-5" /> Playback error detected</p>
              <p className="mt-2 text-sm text-red-100/80">{playbackErrorMessage(playbackError)}</p>
              <pre className="mt-3 max-h-28 overflow-auto rounded bg-black/45 p-3 font-mono text-[11px] leading-5 text-red-100/80">
                {formatDebug(playbackError)}
              </pre>
              <div className="mt-4 flex flex-wrap gap-2">
                <button className="inline-flex items-center gap-2 rounded bg-red-500 px-3 py-2 text-sm font-black text-white disabled:cursor-not-allowed disabled:opacity-50" onClick={retryPlayback} disabled={retryCountRef.current >= 1 || playbackError.details?.includes("code=4")}>
                  <RefreshCw className="h-4 w-4" />
                  Retry
                </button>
                {onReprocess ? (
                  <button className="inline-flex items-center gap-2 rounded bg-white px-3 py-2 text-sm font-black text-black" onClick={onReprocess}>
                    <RefreshCw className="h-4 w-4" />
                    Reprocessar video
                  </button>
                ) : null}
                {onViewLogs ? (
                  <button className="inline-flex items-center gap-2 rounded border border-red-300/30 px-3 py-2 text-sm font-bold text-red-100" onClick={onViewLogs}>
                    <Terminal className="h-4 w-4" />
                    Ver logs
                  </button>
                ) : null}
                <button className="inline-flex items-center gap-2 rounded border border-red-300/30 px-3 py-2 text-sm font-bold text-red-100" onClick={() => void copyLogs()}>
                  <Copy className="h-4 w-4" />
                  Copiar logs
                </button>
              </div>
            </div>
          </div>
        ) : null}
        <div className="absolute bottom-0 left-0 right-0 space-y-3 p-4">
          <div>
            <div className="h-1 rounded bg-white/20">
              <div className="h-1 rounded bg-white/35" style={{ width: `${buffer}%` }} />
              <div className="-mt-1 h-1 rounded bg-signal" style={{ width: `${progress}%` }} />
            </div>
            <input
              aria-label="Seek"
              className="mt-[-14px] h-5 w-full cursor-pointer opacity-0"
              type="range"
              min={0}
              max={100}
              value={progress}
              onChange={(event) => seek(Number(event.target.value))}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <button className="grid h-10 w-10 place-items-center rounded bg-white text-black" onClick={togglePlay} aria-label="Play pause">
                {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5" />}
              </button>
              <div>
                <p className="text-sm font-semibold">{title}</p>
                <p className="text-xs text-slate-300">Player instance {playerInstanceRef.current} • {hlsSrc ? "HLS adaptativo" : "MP4 Range"}</p>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Volume2 className="h-4 w-4 text-slate-300" />
              <input aria-label="Volume" type="range" min={0} max={1} step={0.01} value={volume} onChange={(e) => setVolume(Number(e.target.value))} />
              <select className="h-9 rounded border border-line bg-panel px-2 text-sm" value={quality} onChange={(e) => setQuality(e.target.value)}>
                {["auto", ...(renditions.length ? renditions.map((item) => `${item.height}p`) : ["1080p", "720p", "480p"])].map((item) => <option key={item}>{item}</option>)}
              </select>
              <select className="h-9 rounded border border-line bg-panel px-2 text-sm" aria-label="Legenda">
                {tracks.map((item) => <option key={item}>{item}</option>)}
              </select>
              <button className="grid h-9 w-9 place-items-center rounded border border-line bg-panel" onClick={() => videoRef.current?.requestFullscreen()} aria-label="Fullscreen">
                <Maximize className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
      <PlaybackDebug debug={debug} logs={debugLog} onCopy={() => void copyLogs()} />
    </section>
  );
}

export const VideoPlayer = memo(VideoPlayerComponent, (prev, next) => (
  prev.src === next.src &&
  prev.hlsSrc === next.hlsSrc &&
  prev.assetId === next.assetId &&
  prev.poster === next.poster &&
  prev.title === next.title &&
  prev.renditions?.length === next.renditions?.length
));

function PlaybackDebug({ debug, logs, onCopy }: { debug: PlayerDebug | null; logs: PlayerDebug[]; onCopy: () => void }) {
  return (
    <div className="border-t border-line bg-[#05070b] p-3 text-xs text-slate-300">
      <div className="flex items-center justify-between gap-3">
        <p className="font-black uppercase tracking-[0.16em] text-cyan">Playback Debug</p>
        <button className="inline-flex items-center gap-2 rounded border border-line px-2 py-1 font-bold text-slate-200 hover:bg-white/5" onClick={onCopy}>
          <Copy className="h-3 w-3" />
          Copiar
        </button>
      </div>
      <div className="mt-2 grid gap-2 sm:grid-cols-4">
        <DebugItem label="currentTime" value={debug ? debug.time.toFixed(2) : "-"} />
        <DebugItem label="duration" value={debug?.duration ? debug.duration.toFixed(2) : "-"} />
        <DebugItem label="networkState" value={debug ? String(debug.networkState) : "-"} />
        <DebugItem label="readyState" value={debug ? String(debug.readyState) : "-"} />
        <DebugItem label="buffered" value={debug?.buffered || "-"} />
        <DebugItem label="playbackRate" value={debug ? String(debug.playbackRate) : "-"} />
        <DebugItem label="dropped" value={debug?.droppedFrames == null ? "-" : String(debug.droppedFrames)} />
        <DebugItem label="event" value={debug?.event ?? "-"} />
      </div>
      <pre className="mt-3 max-h-32 overflow-auto rounded bg-black/40 p-2 font-mono text-[11px] leading-5 text-slate-400">
        {logs.slice(-10).map(formatDebug).join("\n") || "Aguardando eventos do player..."}
      </pre>
    </div>
  );
}

function DebugItem({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-line bg-white/[0.03] p-2">
      <p className="text-slate-500">{label}</p>
      <p className="truncate font-mono text-slate-100">{value}</p>
    </div>
  );
}

function bufferedRanges(video: HTMLVideoElement) {
  const ranges = [];
  for (let index = 0; index < video.buffered.length; index++) {
    ranges.push(`${video.buffered.start(index).toFixed(2)}-${video.buffered.end(index).toFixed(2)}`);
  }
  return ranges.join(", ");
}

function droppedFrames(video: HTMLVideoElement) {
  const quality = video.getVideoPlaybackQuality?.();
  return quality ? quality.droppedVideoFrames : null;
}

function mediaError(video: HTMLVideoElement) {
  const error = video.error;
  if (!error) return undefined;
  return `code=${error.code} message=${error.message}`;
}

function formatDebug(item: PlayerDebug) {
  return `[PLAYER:${item.event}] time=${item.time.toFixed(2)} duration=${item.duration.toFixed(2)} buffered=${item.buffered || "-"} network=${item.networkState} ready=${item.readyState} dropped=${item.droppedFrames ?? "-"} src=${item.src}${item.details ? ` details=${item.details}` : ""}`;
}

function playbackErrorMessage(item: PlayerDebug) {
  if (item.details?.includes("code=4") || item.details?.toLowerCase().includes("not_supported")) {
    return "Este video foi gerado com audio ou codec incompativel com o navegador. Reencode necessario para H.264 + AAC 48kHz stereo.";
  }
  return item.details ?? item.event;
}

async function reportPlayerError(assetId: string, item: PlayerDebug) {
  const code = item.details?.match(/code=(\d+)/)?.[1];
  await fetch(`${apiUrl}/api/player-errors`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      assetId,
      type: "player_error",
      code: code ? Number(code) : null,
      message: item.details ?? item.event,
      probableCause: code === "4" ? "Unsupported audio codec or media configuration" : "Playback pipeline error",
      solution: "Reencode audio to AAC 48kHz stereo and video to H.264 yuv420p",
      src: item.src,
      currentTime: item.time,
      duration: item.duration,
      readyState: item.readyState,
      networkState: item.networkState,
      at: item.at,
    }),
  }).catch(() => undefined);
}

"use client";

import { apiUrl, deleteVideo, EncodingLogEvent, fetchEncodingHistory, fetchVideos, formatBytes, hlsUrl, retryVideo, streamUrl, VideoAsset } from "@/lib/api";
import { Activity, CheckCircle2, Database, Film, Loader2, Trash2, UploadCloud, X, Zap } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { EncodingMonitor } from "./encoding-monitor";
import { EncodingProcessTimeline } from "./encoding-process-timeline";
import { TmdbDetailsPanel } from "./tmdb-panel";
import { VideoPlayer } from "./video-player";

export function CompressDashboard() {
  const [videos, setVideos] = useState<VideoAsset[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [status, setStatus] = useState("Aguardando upload");
  const [confirmDelete, setConfirmDelete] = useState<VideoAsset | null>(null);
  const [deletingIds, setDeletingIds] = useState<Set<string>>(new Set());
  const [removingIds, setRemovingIds] = useState<Set<string>>(new Set());
  const [toast, setToast] = useState<string | null>(null);
  const selected = useMemo(
    () => videos.find((video) => video.id === selectedId) ?? videos[0],
    [selectedId, videos],
  );
  const selectedPlayable = Boolean(selected?.status === "completed" && selected.playbackReady === true && selected.validation?.videoCodec === "h264" && (selected.validation.audioCodec == null || selected.validation.audioCodec === "aac") && (selected.compressedPath || selected.hlsPath));

  const refresh = useCallback(async () => {
    const next = await fetchVideos();
    setVideos(next.filter((video) => !removingIds.has(video.id)));
    setSelectedId((current) => current ?? next[0]?.id ?? null);
  }, [removingIds]);

  useEffect(() => {
    const initial = window.setTimeout(() => void refresh(), 0);
    const id = window.setInterval(() => void refresh(), 3000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(id);
    };
  }, [refresh]);

  async function upload(file: File) {
    setStatus("Enviando original e criando job de compressao...");
    const form = new FormData();
    form.append("file", file);
    const response = await fetch(`${apiUrl}/api/upload`, { method: "POST", body: form });
    if (!response.ok) {
      setStatus("Falha no upload");
      return;
    }
    const asset = (await response.json()) as VideoAsset;
    setStatus("Job criado. Worker FFmpeg vai analisar e comprimir automaticamente.");
    setSelectedId(asset.id);
    await refresh();
  }

  async function handleDelete(videoId: string) {
    setDeletingIds((current) => new Set(current).add(videoId));
    try {
      await deleteVideo(videoId);
      setConfirmDelete(null);
      setToast("Video excluido com sucesso");
      window.setTimeout(() => setToast(null), 3200);
      setRemovingIds((current) => new Set(current).add(videoId));
      setSelectedId((current) => {
        if (current !== videoId) return current;
        return videos.find((video) => video.id !== videoId)?.id ?? null;
      });
      window.setTimeout(() => {
        setVideos((current) => current.filter((video) => video.id !== videoId));
        setRemovingIds((current) => {
          const next = new Set(current);
          next.delete(videoId);
          return next;
        });
      }, 220);
    } catch {
      setToast("Nao foi possivel excluir o video");
      window.setTimeout(() => setToast(null), 3200);
    } finally {
      setDeletingIds((current) => {
        const next = new Set(current);
        next.delete(videoId);
        return next;
      });
    }
  }

  async function handleRetry(videoId: string) {
    setToast("Reprocessamento para compatibilidade web iniciado");
    window.setTimeout(() => setToast(null), 3200);
    const asset = await retryVideo(videoId);
    setSelectedId(asset.id);
    await refresh();
  }

  return (
    <div className="mx-auto w-full max-w-[1500px] space-y-8 overflow-hidden">
      <section className="grid min-w-0 gap-5 xl:grid-cols-[minmax(320px,0.75fr)_minmax(0,1.25fr)]">
        <label
          className="flex min-h-72 min-w-0 cursor-pointer flex-col justify-between overflow-hidden rounded border border-dashed border-slate-600 bg-panel p-6 transition hover:border-cyan"
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            const file = event.dataTransfer.files.item(0);
            if (file) void upload(file);
          }}
        >
          <div>
            <UploadCloud className="h-11 w-11 text-cyan" />
            <h2 className="mt-5 text-2xl font-black">Ingest de video</h2>
            <p className="mt-3 leading-7 text-slate-400">
              Envie MP4, MKV, MOV ou qualquer formato que o FFmpeg suporte. O backend cria o asset e o worker escolhe CRF, codec, FPS e escala.
            </p>
          </div>
          <div>
            <span className="inline-flex rounded bg-white px-4 py-2 text-sm font-bold text-black">Selecionar arquivo</span>
            <p className="mt-4 text-sm text-slate-400">{status}</p>
          </div>
          <input className="hidden" type="file" accept="video/*,.mkv,.mov" onChange={(event) => {
            const file = event.target.files?.item(0);
            if (file) void upload(file);
          }} />
        </label>

        <div className="min-w-0 overflow-hidden rounded border border-line bg-panel p-5">
          <div className="grid min-w-0 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Metric icon={<Database className="h-4 w-4" />} label="Assets" value={videos.length.toString()} />
            <Metric icon={<CheckCircle2 className="h-4 w-4" />} label="Completos" value={videos.filter((v) => v.status === "completed").length.toString()} />
            <Metric icon={<Zap className="h-4 w-4" />} label="Reducao media" value={averageReduction(videos)} />
            <Metric icon={<Activity className="h-4 w-4" />} label="VMAF medio" value={averageVmaf(videos)} />
          </div>
          {selected ? (
            <div className="mt-5 min-w-0">
              {selectedPlayable ? (
                <VideoPlayer
                  assetId={selected.id}
                  src={streamUrl(selected)}
                  hlsSrc={hlsUrl(selected)}
                  title={selected.title}
                  renditions={selected.metrics.ladder}
                  onReprocess={() => void handleRetry(selected.id)}
                  onViewLogs={() => document.getElementById("encoding-monitor")?.scrollIntoView({ behavior: "smooth", block: "start" })}
                />
              ) : (
                <PlayerPlaceholder asset={selected} onReprocess={() => void handleRetry(selected.id)} />
              )}
              <EncodingProcessTimeline asset={selected} />
              <EncodingMonitor asset={selected} />
            </div>
          ) : (
            <div className="mt-5 grid aspect-video place-items-center rounded border border-line bg-black text-slate-500">
              Biblioteca vazia
            </div>
          )}
        </div>
      </section>

      <section className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1fr)_minmax(360px,0.8fr)]">
        <div className="min-w-0">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-2xl font-black">Biblioteca comprimida</h2>
            <button className="rounded border border-line px-3 py-2 text-sm text-slate-300" onClick={() => void refresh()}>Atualizar</button>
          </div>
          <div className="grid gap-3">
            {videos.map((video) => (
              <article
                key={video.id}
                className={`relative grid min-w-0 gap-4 overflow-hidden rounded border p-4 pr-14 text-left transition duration-200 sm:grid-cols-[minmax(0,1fr)_minmax(138px,auto)] ${selected?.id === video.id ? "border-cyan bg-cyan/10" : "border-line bg-panel hover:border-slate-500"} ${removingIds.has(video.id) ? "scale-[0.99] opacity-0" : "opacity-100"}`}
              >
                <button
                  className="absolute right-3 top-3 grid h-9 w-9 place-items-center rounded border border-red-400/20 bg-red-500/10 text-red-200 transition hover:border-red-300/40 hover:bg-red-500/25 hover:text-white disabled:cursor-wait disabled:opacity-70"
                  title="Excluir video"
                  aria-label="Excluir video"
                  disabled={deletingIds.has(video.id)}
                  onClick={() => setConfirmDelete(video)}
                >
                  {deletingIds.has(video.id) ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </button>

                <button className="grid min-w-0 gap-3 text-left sm:grid-cols-[58px_minmax(0,1fr)]" onClick={() => setSelectedId(video.id)}>
                  <div className="hidden sm:block">
                    {video.tmdb?.posterUrl ? (
                      <img className="aspect-[2/3] w-14 rounded object-cover shadow-lg" src={video.tmdb.posterUrl} alt="" />
                    ) : (
                      <div className="grid aspect-[2/3] w-14 place-items-center rounded bg-black/35">
                        <Film className="h-5 w-5 text-cyan" />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Film className="h-4 w-4 text-cyan sm:hidden" />
                      <p className="min-w-0 truncate font-bold text-white">{videoTitle(video)}</p>
                      <StatusBadge status={video.status} />
                    </div>
                    <p className="mt-2 max-h-12 overflow-hidden text-sm leading-6 text-slate-400">{video.tmdb?.overview ? video.tmdb.overview : video.profile.rationale}</p>
                    <div className="mt-3 grid gap-2 text-sm sm:grid-cols-4">
                      <Tiny label="Original" value={formatBytes(video.metrics.originalBytes)} />
                      <Tiny label="Comprimido" value={formatBytes(video.metrics.compressedBytes)} />
                      <Tiny label="Reducao" value={video.metrics.reductionPercent == null ? "-" : `${video.metrics.reductionPercent.toFixed(1)}%`} />
                      <Tiny label="Codec" value={video.profile.codec.toUpperCase()} />
                    </div>
                  </div>
                  {video.status !== "completed" ? <CardProgress video={video} /> : null}
                </button>
                <button className="min-w-0 rounded bg-black/30 p-3 text-left text-sm sm:min-w-36" onClick={() => setSelectedId(video.id)}>
                  <Tiny label="CRF" value={video.profile.crf.toString()} />
                  <Tiny label="VMAF" value={video.metrics.vmafScore == null ? "-" : video.metrics.vmafScore.toFixed(1)} />
                  <Tiny label="Tempo" value={video.metrics.compressionSeconds == null ? "-" : `${video.metrics.compressionSeconds.toFixed(1)}s`} />
                </button>
              </article>
            ))}
          </div>
        </div>
        <TmdbDetailsPanel key={selected?.id ?? "tmdb-empty"} asset={selected} onUpdated={refresh} />
      </section>
      {confirmDelete ? (
        <ConfirmDeleteModal
          asset={confirmDelete}
          loading={deletingIds.has(confirmDelete.id)}
          onCancel={() => setConfirmDelete(null)}
          onConfirm={() => void handleDelete(confirmDelete.id)}
        />
      ) : null}
      {toast ? (
        <div className="fixed bottom-5 right-5 z-50 rounded border border-cyan/30 bg-slate-950 px-4 py-3 text-sm font-semibold text-white shadow-2xl shadow-black/40">
          {toast}
        </div>
      ) : null}
    </div>
  );
}

function ConfirmDeleteModal({ asset, loading, onCancel, onConfirm }: { asset: VideoAsset; loading: boolean; onCancel: () => void; onConfirm: () => void }) {
  return (
    <div className="fixed inset-0 z-40 grid place-items-center bg-black/70 px-4 backdrop-blur-sm">
      <div className="w-full max-w-md rounded border border-line bg-panel p-5 shadow-2xl shadow-black/50">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-xl font-black text-white">Excluir video?</h2>
            <p className="mt-2 text-sm leading-6 text-slate-400">Essa acao nao pode ser desfeita.</p>
          </div>
          <button className="grid h-9 w-9 place-items-center rounded border border-line text-slate-300 hover:bg-white/5" onClick={onCancel} aria-label="Fechar confirmacao" disabled={loading}>
            <X className="h-4 w-4" />
          </button>
        </div>
        <p className="mt-4 rounded border border-line bg-black/25 p-3 text-sm font-semibold text-slate-200">{asset.title}</p>
        <div className="mt-5 flex justify-end gap-3">
          <button className="rounded border border-line px-4 py-2 text-sm font-semibold text-slate-300 hover:bg-white/5" onClick={onCancel} disabled={loading}>
            Cancelar
          </button>
          <button className="inline-flex items-center gap-2 rounded bg-red-500 px-4 py-2 text-sm font-black text-white transition hover:bg-red-400 disabled:cursor-wait disabled:bg-red-500/60" onClick={onConfirm} disabled={loading}>
            {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            Confirmar exclusao
          </button>
        </div>
      </div>
    </div>
  );
}

function Metric({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded border border-line bg-black/20 p-3">
      <div className="flex items-center gap-2 text-sm text-slate-400">{icon}{label}</div>
      <p className="mt-2 text-lg font-black text-white">{value}</p>
    </div>
  );
}

function PlayerPlaceholder({ asset, onReprocess }: { asset: VideoAsset; onReprocess: () => void }) {
  const invalidOutput = asset.status === "completed" && asset.playbackReady !== true;
  const statusText =
    invalidOutput
      ? asset.validation?.message || "Output ainda nao foi validado como compativel com browser."
      : asset.status === "failed"
      ? "Encoding falhou. Abra os logs abaixo para ver o erro e tentar novamente."
      : asset.status === "queued"
        ? "Asset criado. Aguardando o worker iniciar."
        : asset.status === "analyzing"
          ? "Analisando midia com ffprobe antes de liberar playback."
          : "Encoding em andamento. O player sera liberado quando houver uma versao final.";

  return (
    <div className="grid aspect-video min-h-0 place-items-center overflow-hidden rounded border border-line bg-[#05070b] p-6 text-center">
      <div className="max-w-lg">
        <Film className="mx-auto h-10 w-10 text-cyan/80" />
        <p className="mt-4 truncate text-lg font-black text-white">{videoTitle(asset)}</p>
        <p className="mt-2 text-sm leading-6 text-slate-400">{statusText}</p>
        {asset.status === "failed" || invalidOutput ? (
          <button className="mt-4 inline-flex items-center gap-2 rounded bg-white px-4 py-2 text-sm font-black text-black transition hover:bg-cyan" onClick={onReprocess}>
            <Loader2 className="h-4 w-4" />
            Reprocessar para compatibilidade web
          </button>
        ) : null}
      </div>
    </div>
  );
}

function Tiny({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-xs text-slate-500">{label}</p>
      <p className="font-semibold text-slate-100">{value}</p>
    </div>
  );
}

function videoTitle(video: VideoAsset) {
  if (video.tmdb?.mediaType === "tv" && video.tmdb.season && video.tmdb.episode) {
    const episode = `S${String(video.tmdb.season).padStart(2, "0")}E${String(video.tmdb.episode).padStart(2, "0")}`;
    return `${video.tmdb.title} · ${episode}${video.tmdb.episodeName ? ` - ${video.tmdb.episodeName}` : ""}`;
  }
  return video.tmdb?.title ?? video.title;
}

function StatusBadge({ status }: { status: string }) {
  const color = status === "completed" ? "bg-cyan/20 text-cyan" : status === "failed" ? "bg-signal/20 text-red-200" : "bg-amber/20 text-amber";
  return <span className={`rounded px-2 py-1 text-xs font-bold ${color}`}>{status}</span>;
}

function CardProgress({ video }: { video: VideoAsset }) {
  const [events, setEvents] = useState<EncodingLogEvent[]>([]);

  useEffect(() => {
    if (video.status === "completed" || video.status === "failed") return;
    let closed = false;
    void fetchEncodingHistory(video.id).then((history) => {
      if (!closed) setEvents(history.slice(-100));
    });
    const source = new EventSource(`${apiUrl}/api/encoding/${video.id}/logs`);
    source.addEventListener("encoding", (event) => {
      const next = JSON.parse((event as MessageEvent).data) as EncodingLogEvent;
      setEvents((current) => [...current, next].slice(-100));
    });
    return () => {
      closed = true;
      source.close();
    };
  }, [video.id, video.status]);

  const observed = events.reduce((max, event) => Math.max(max, Number(event.progress) || 0), 0);
  const fallback = video.status === "queued" ? 4 : video.status === "analyzing" ? 16 : video.status === "encoding" ? 35 : 0;
  const value = Math.round(Math.max(observed, fallback));
  const latest = events.at(-1);
  const latestAttempt = events.reduce((max, event) => Math.max(max, Number(event.attempt) || 0), 0);
  return (
    <div className="mt-3">
      <div className="flex items-center justify-between text-xs text-slate-500">
        <span>{latest?.stage === "encoding" ? `Encoding${latestAttempt ? ` · Attempt ${latestAttempt}` : ""}` : latest?.stage === "finalizing" ? "Finalizando HLS" : video.status === "queued" ? "Aguardando encoder" : video.status === "analyzing" ? "Analisando conteudo" : "Encoding em progresso"}</span>
        <span>{value}%</span>
      </div>
      <div className="mt-1 h-1.5 overflow-hidden rounded bg-white/10">
        <div className="h-full rounded bg-cyan" style={{ width: `${value}%` }} />
      </div>
    </div>
  );
}

function averageReduction(videos: VideoAsset[]) {
  const values = videos.map((video) => video.metrics.reductionPercent).filter((value): value is number => value != null);
  if (!values.length) return "-";
  return `${(values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1)}%`;
}

function averageVmaf(videos: VideoAsset[]) {
  const values = videos.map((video) => video.metrics.vmafScore).filter((value): value is number => value != null);
  if (!values.length) return "-";
  return (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1);
}

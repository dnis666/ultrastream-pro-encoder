"use client";

import { apiUrl, EncodingLogEvent, fetchEncodingErrors, fetchEncodingHistory, retryVideo, VideoAsset } from "@/lib/api";
import { AlertTriangle, Check, Clock, Copy, Loader2, RefreshCw, Terminal, XCircle } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

const stages = ["uploading", "analyzing", "encoding", "finalizing"] as const;

export function EncodingMonitor({ asset }: { asset?: VideoAsset }) {
  const [events, setEvents] = useState<EncodingLogEvent[]>([]);
  const [frozen, setFrozen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [expandedError, setExpandedError] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const consoleRef = useRef<HTMLDivElement>(null);
  const assetId = asset?.id;
  const assetStatus = asset?.status;

  useEffect(() => {
    if (!assetId) return;
    let closed = false;
    void fetchEncodingHistory(assetId).then((history) => {
      if (!closed) setEvents(history.slice(-100));
    });
    void fetchEncodingErrors(assetId).then((errors) => {
      if (!closed && errors.length) {
        setEvents((current) => [...current, ...errors].slice(-100));
        setFrozen(true);
      }
    });
    const source = new EventSource(`${apiUrl}/api/encoding/${assetId}/logs`);
    source.addEventListener("encoding", (event) => {
      const next = JSON.parse((event as MessageEvent).data) as EncodingLogEvent;
      if (isErrorEvent(next)) {
        setFrozen(true);
        setToast("Erro durante encoding — veja detalhes abaixo");
        window.setTimeout(() => setToast(null), 4200);
      }
      setEvents((current) => [...current, next].slice(-100));
    });
    source.onerror = () => {
      if (assetStatus === "completed" || assetStatus === "failed") source.close();
    };
    return () => {
      closed = true;
      source.close();
    };
  }, [assetId, assetStatus]);

  useEffect(() => {
    if (frozen) return;
    consoleRef.current?.scrollTo({ top: consoleRef.current.scrollHeight });
  }, [events, frozen]);

  const latest = events.at(-1);
  const latestError = [...events].reverse().find(isErrorEvent);
  const observedProgress = events.reduce((max, event) => Math.max(max, Number(event.progress) || 0), 0);
  const progress = Math.max(observedProgress, statusProgress(asset));
  const stage = latestError ? "failed" : latest?.stage ?? asset?.status ?? "idle";

  async function copyError() {
    if (!latestError) return;
    await navigator.clipboard.writeText(`${latestError.message}\n\n${latestError.details ?? ""}`);
  }

  async function retry() {
    if (!asset) return;
    setRetrying(true);
    try {
      await retryVideo(asset.id);
      setEvents([]);
      setFrozen(false);
    } finally {
      setRetrying(false);
    }
  }

  if (!asset) return null;

  return (
    <section className="mt-5 overflow-hidden rounded border border-line bg-black/35">
      <div className="flex items-center justify-between gap-4 border-b border-line px-4 py-3">
        <div>
          <p className="text-sm font-black text-white">{stageLabel(stage, progress)}</p>
          <p className="mt-1 text-xs text-slate-500">{latest?.message ?? "Aguardando eventos do encoder"}</p>
        </div>
        <div className="flex items-center gap-2">
          {latestError ? (
            <button className="inline-flex items-center gap-2 rounded border border-red-400/25 bg-red-500/10 px-3 py-2 text-xs font-bold text-red-100 hover:bg-red-500/20" onClick={() => void retry()} disabled={retrying}>
              {retrying ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              Tentar novamente
            </button>
          ) : null}
          <Terminal className="h-5 w-5 text-cyan" />
        </div>
      </div>
      <div className="p-4">
        <div className="h-2 overflow-hidden rounded bg-white/10">
          <div className={`h-full rounded transition-all duration-500 ${latestError ? "bg-red-500" : "bg-cyan"}`} style={{ width: `${Math.min(progress, 100)}%` }} />
        </div>
        <EncodingTimeline stage={stage} asset={asset} hasError={Boolean(latestError)} />
        {latestError ? (
          <div className="mt-4 rounded border border-red-400/25 bg-red-500/10 p-3 text-sm text-red-50">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="flex items-center gap-2 font-black"><XCircle className="h-4 w-4" /> Erro detectado</p>
                <p className="mt-1 text-xs text-red-100/80">{latestError.message}</p>
              </div>
              <button className="grid h-8 w-8 place-items-center rounded border border-red-300/20 hover:bg-red-500/20" onClick={() => void copyError()} title="Copiar erro">
                <Copy className="h-4 w-4" />
              </button>
            </div>
            {latestError.details ? (
              <button className="mt-3 text-xs font-bold text-red-100 underline-offset-4 hover:underline" onClick={() => setExpandedError((current) => !current)}>
                {expandedError ? "Ocultar detalhes" : "Ver detalhes"}
              </button>
            ) : null}
            {expandedError && latestError.details ? <pre className="mt-3 max-h-44 overflow-auto rounded bg-black/45 p-3 text-xs text-red-100">{latestError.details}</pre> : null}
          </div>
        ) : null}
        {frozen ? (
          <button className="mt-3 inline-flex items-center gap-2 rounded border border-amber/25 bg-amber/10 px-3 py-2 text-xs font-bold text-amber hover:bg-amber/20" onClick={() => setFrozen(false)}>
            <AlertTriangle className="h-4 w-4" />
            Retomar auto-scroll
          </button>
        ) : null}
        <div ref={consoleRef} className="mt-4 h-44 overflow-auto rounded border border-line bg-[#05070b] p-3 font-mono text-xs leading-5 text-cyan/90">
          {events.length ? events.map((event, index) => (
            <p key={`${event.createdAt}-${index}`} className={eventClass(event)}>
              <span className="text-slate-500">[{event.level ?? "INFO"}:{event.stage}]</span> {event.message}
            </p>
          )) : (
            <p className="text-slate-500">Waiting for encoder stream...</p>
          )}
        </div>
      </div>
      {toast ? <div className="fixed bottom-5 right-5 z-50 rounded border border-red-400/30 bg-slate-950 px-4 py-3 text-sm font-bold text-red-100 shadow-2xl">{toast}</div> : null}
    </section>
  );
}

function EncodingTimeline({ stage, asset, hasError }: { stage: string; asset: VideoAsset; hasError: boolean }) {
  const activeIndex = useMemo(() => {
    if (hasError) return 2;
    if (asset.status === "completed") return stages.length;
    if (asset.status === "failed") return 2;
    const index = stages.findIndex((item) => item === stage || asset.status === item);
    return index < 0 ? 0 : index;
  }, [asset.status, stage, hasError]);

  return (
    <div className="mt-4 grid grid-cols-4 gap-2 text-xs">
      {stages.map((item, index) => {
        const error = hasError && item === "encoding";
        const done = !error && (activeIndex > index || asset.status === "completed");
        const active = activeIndex === index && !done;
        return (
          <div key={item} className={`rounded border p-2 ${error ? "border-red-400/30 bg-red-500/10 text-red-100" : done ? "border-cyan/30 bg-cyan/10 text-cyan" : active ? "border-amber/30 bg-amber/10 text-amber" : "border-line bg-white/[0.03] text-slate-500"}`}>
            <span className="flex items-center gap-1">
              {error ? <XCircle className="h-3 w-3" /> : done ? <Check className="h-3 w-3" /> : active ? <Loader2 className="h-3 w-3 animate-spin" /> : <Clock className="h-3 w-3" />}
              {stageName(item)}
              {error ? " ERRO" : ""}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function statusProgress(asset?: VideoAsset) {
  if (!asset) return 0;
  if (asset.status === "queued") return 4;
  if (asset.status === "analyzing") return 15;
  if (asset.status === "encoding") return 35;
  if (asset.status === "completed") return 100;
  return 0;
}

function stageLabel(stage: string, progress: number) {
  if (stage === "failed") return `Encoding com erro (${Math.round(progress)}%)`;
  if (stage === "completed") return "Encoding finalizado (100%)";
  if (stage === "analyzing") return `Analisando (${Math.round(progress)}%)`;
  if (stage === "finalizing") return `Finalizando (${Math.round(progress)}%)`;
  if (stage === "encoding") return `Encoding (${Math.round(progress)}%)`;
  return `Aguardando (${Math.round(progress)}%)`;
}

function isErrorEvent(event: EncodingLogEvent) {
  return event.level === "ERROR" || event.type === "error";
}

function eventClass(event: EncodingLogEvent) {
  if (event.level === "ERROR" || event.type === "error") return "rounded bg-red-500/10 px-1 text-red-200";
  if (event.level === "WARN") return "text-amber";
  return "text-cyan/90";
}

function stageName(stage: string) {
  return stage === "uploading" ? "Upload" : stage === "analyzing" ? "Analise" : stage === "encoding" ? "Encoding" : "Finalizando";
}

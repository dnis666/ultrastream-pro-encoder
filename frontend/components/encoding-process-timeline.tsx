"use client";

import { apiUrl, EncodingLogEvent, fetchEncodingHistory, VideoAsset } from "@/lib/api";
import { Check, ChevronDown, Clock, Loader2, XCircle } from "lucide-react";
import { useEffect, useMemo, useState } from "react";

type StepState = "pending" | "running" | "success" | "error" | "skipped";

type Step = {
  id: string;
  label: string;
  state: StepState;
  startedAt?: number;
  finishedAt?: number;
  message: string;
  logs: EncodingLogEvent[];
};

const definitions = [
  ["selected", "Arquivo selecionado"],
  ["validation", "Validacao"],
  ["upload", "Upload"],
  ["asset", "Asset criado"],
  ["ffprobe", "Analise ffprobe"],
  ["strategy", "Estrategia definida"],
  ["encodingStart", "Encoding iniciado"],
  ["ffmpeg", "Progresso FFmpeg"],
  ["thumbnail", "Thumbnail gerada"],
  ["metadata", "Metadata salva"],
  ["library", "Biblioteca atualizada"],
  ["ready", "Pronto para reproduzir"],
] as const;

export function EncodingProcessTimeline({ asset }: { asset?: VideoAsset }) {
  const [events, setEvents] = useState<EncodingLogEvent[]>([]);
  const [open, setOpen] = useState<string | null>("ffmpeg");

  useEffect(() => {
    if (!asset) {
      setEvents([]);
      return;
    }
    let closed = false;
    void fetchEncodingHistory(asset.id).then((history) => {
      if (!closed) setEvents(history.slice(-220));
    });
    if (asset.status === "completed" || asset.status === "failed") {
      return () => {
        closed = true;
      };
    }

    const source = new EventSource(`${apiUrl}/api/encoding/${asset.id}/logs`);
    source.addEventListener("encoding", (event) => {
      const next = JSON.parse((event as MessageEvent).data) as EncodingLogEvent;
      setEvents((current) => [...current, next].slice(-220));
    });
    return () => {
      closed = true;
      source.close();
    };
  }, [asset]);

  const steps = useMemo(() => buildSteps(asset, events), [asset, events]);
  if (!asset) return null;

  return (
    <section className="mt-5 overflow-hidden rounded border border-line bg-black/25">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-4 py-3">
        <div>
          <p className="text-sm font-black text-white">Timeline do processamento</p>
          <p className="mt-1 text-xs text-slate-500">Do arquivo selecionado ate o video pronto na biblioteca.</p>
        </div>
        <span className="rounded border border-line bg-white/[0.03] px-3 py-1 text-xs font-bold text-slate-300">
          {asset.status}
        </span>
      </div>
      <div className="grid gap-2 p-4 md:grid-cols-2">
        {steps.map((step) => (
          <div key={step.id} className="min-w-0 rounded border border-line bg-white/[0.025]">
            <button
              className="flex w-full min-w-0 items-start justify-between gap-3 p-3 text-left"
              onClick={() => setOpen((current) => (current === step.id ? null : step.id))}
            >
              <span className="flex min-w-0 gap-3">
                <StepIcon state={step.state} />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-bold text-white">{step.label}</span>
                  <span className="mt-1 block truncate text-xs text-slate-500">{step.message}</span>
                </span>
              </span>
              <ChevronDown className={`mt-0.5 h-4 w-4 shrink-0 text-slate-500 transition ${open === step.id ? "rotate-180" : ""}`} />
            </button>
            <div className="border-t border-line px-3 py-2 text-[11px] text-slate-500">
              {formatRange(step.startedAt, step.finishedAt)}
            </div>
            {open === step.id ? (
              <div className="max-h-36 overflow-auto border-t border-line bg-[#05070b] p-3 font-mono text-[11px] leading-5 text-slate-300">
                {step.logs.length ? (
                  step.logs.slice(-16).map((event, index) => (
                    <p key={`${step.id}-${event.createdAt}-${index}`} className={event.level === "ERROR" ? "text-red-200" : event.level === "WARN" ? "text-amber" : "text-cyan/85"}>
                      <span className="text-slate-600">[{event.level ?? "INFO"}]</span> {event.message}
                    </p>
                  ))
                ) : (
                  <p className="text-slate-600">Sem logs tecnicos nesta etapa.</p>
                )}
              </div>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}

function buildSteps(asset: VideoAsset | undefined, events: EncodingLogEvent[]): Step[] {
  const hasError = asset?.status === "failed" || events.some((event) => event.level === "ERROR" || event.type === "error");
  const latest = events.at(-1);
  const byStage = (stage: string) => events.filter((event) => event.stage === stage || event.message.toLowerCase().includes(stage));
  const strategy = events.filter((event) => event.message.includes("Strategy selected"));
  const ffmpeg = events.filter((event) => event.stage === "encoding" && (event.time || event.message.includes("frame=") || event.message.includes("FFmpeg")));
  const thumb = events.filter((event) => event.message.toLowerCase().includes("thumbnail"));
  const completed = events.filter((event) => event.stage === "completed");
  const failedEvent = [...events].reverse().find((event) => event.level === "ERROR" || event.type === "error");

  const raw: Record<string, Partial<Step>> = {
    selected: fixed(asset, "success", "Arquivo recebido na UI/backend"),
    validation: fixed(asset, "success", "Formato aceito para FFmpeg"),
    upload: fixed(asset, "success", "Original salvo no storage local"),
    asset: fixed(asset, "success", asset ? `Asset ${asset.id.slice(0, 8)} criado` : "Aguardando asset"),
    ffprobe: fromEvents(byStage("analyzing"), asset?.status === "analyzing" ? "running" : asset ? "success" : "pending", "ffprobe em andamento"),
    strategy: fromEvents(strategy, strategy.length ? "success" : asset?.status === "encoding" || asset?.status === "completed" ? "success" : "pending", "Aguardando perfil CRF/codec"),
    encodingStart: fromEvents(byStage("encoding"), asset?.status === "encoding" ? "running" : asset?.status === "completed" ? "success" : hasError ? "error" : "pending", "Aguardando processo FFmpeg"),
    ffmpeg: fromEvents(ffmpeg, asset?.status === "encoding" ? "running" : asset?.status === "completed" ? "success" : hasError ? "error" : "pending", latest?.message ?? "Sem progresso FFmpeg ainda"),
    thumbnail: fromEvents(thumb, asset?.thumbnailPath ? "success" : asset?.status === "completed" ? "success" : "pending", "Poster ainda nao gerado"),
    metadata: fixed(asset, asset?.status === "completed" ? "success" : hasError ? "error" : asset ? "running" : "pending", "Metadata do asset atualizada"),
    library: fixed(asset, asset ? "success" : "pending", "Lista local sincronizada"),
    ready: fromEvents(completed, asset?.status === "completed" ? "success" : hasError ? "error" : "pending", asset?.status === "completed" ? "Playback liberado" : "Aguardando finalizacao"),
  };

  if (failedEvent) {
    raw.ffmpeg = {
      ...raw.ffmpeg,
      state: "error",
      message: failedEvent.message,
      logs: [...(raw.ffmpeg.logs ?? []), failedEvent],
    };
  }

  return definitions.map(([id, label]) => ({
    id,
    label,
    state: raw[id]?.state ?? "pending",
    startedAt: raw[id]?.startedAt,
    finishedAt: raw[id]?.finishedAt,
    message: raw[id]?.message ?? "Pendente",
    logs: raw[id]?.logs ?? [],
  }));
}

function fixed(asset: VideoAsset | undefined, state: StepState, message: string): Partial<Step> {
  const startedAt = asset?.createdAt;
  return { state: asset ? state : "pending", startedAt, finishedAt: state === "success" ? asset?.updatedAt : undefined, message, logs: [] };
}

function fromEvents(events: EncodingLogEvent[], fallback: StepState, fallbackMessage: string): Partial<Step> {
  const first = events[0];
  const last = events.at(-1);
  return {
    state: events.some((event) => event.level === "ERROR" || event.type === "error") ? "error" : events.length ? fallback : fallback,
    startedAt: first?.createdAt,
    finishedAt: fallback === "success" || fallback === "error" ? last?.createdAt : undefined,
    message: last?.message ?? fallbackMessage,
    logs: events,
  };
}

function StepIcon({ state }: { state: StepState }) {
  if (state === "success") return <span className="grid h-7 w-7 shrink-0 place-items-center rounded bg-cyan/15 text-cyan"><Check className="h-4 w-4" /></span>;
  if (state === "running") return <span className="grid h-7 w-7 shrink-0 place-items-center rounded bg-amber/15 text-amber"><Loader2 className="h-4 w-4 animate-spin" /></span>;
  if (state === "error") return <span className="grid h-7 w-7 shrink-0 place-items-center rounded bg-red-500/15 text-red-200"><XCircle className="h-4 w-4" /></span>;
  return <span className="grid h-7 w-7 shrink-0 place-items-center rounded bg-white/5 text-slate-500"><Clock className="h-4 w-4" /></span>;
}

function formatRange(start?: number, end?: number) {
  if (!start) return "sem horario";
  const startText = formatTime(start);
  const endText = end ? formatTime(end) : "em andamento";
  const duration = end ? ` · ${Math.max(0, end - start)}s` : "";
  return `${startText} -> ${endText}${duration}`;
}

function formatTime(value: number) {
  return new Date(value * 1000).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

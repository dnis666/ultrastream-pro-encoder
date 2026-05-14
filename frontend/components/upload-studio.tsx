"use client";

import { UploadCloud } from "lucide-react";
import { useMemo, useState } from "react";
import { VideoPlayer } from "./video-player";

const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8080";

export function UploadStudio() {
  const [file, setFile] = useState<File | null>(null);
  const [remoteUrl, setRemoteUrl] = useState<string | null>(null);
  const [status, setStatus] = useState("Aguardando arquivo");
  const previewUrl = useMemo(() => (file ? URL.createObjectURL(file) : null), [file]);

  async function upload(nextFile: File) {
    setFile(nextFile);
    setStatus("Enviando para API Rust...");
    const form = new FormData();
    form.append("file", nextFile);
    const res = await fetch(`${apiUrl}/api/upload`, { method: "POST", body: form });
    if (!res.ok) {
      setStatus("Falha no upload");
      return;
    }
    const json = await res.json();
    setRemoteUrl(`${apiUrl}${json.stream_url}`);
    setStatus(`Upload concluido: ${(json.size / 1024 / 1024).toFixed(2)} MB`);
  }

  return (
    <div className="grid gap-6 lg:grid-cols-[0.8fr_1.2fr]">
      <label
        className="flex min-h-80 cursor-pointer flex-col items-center justify-center rounded border border-dashed border-slate-600 bg-panel/80 p-8 text-center transition hover:border-cyan hover:bg-panel"
        onDragOver={(event) => event.preventDefault()}
        onDrop={(event) => {
          event.preventDefault();
          const nextFile = event.dataTransfer.files.item(0);
          if (nextFile) void upload(nextFile);
        }}
      >
        <UploadCloud className="h-12 w-12 text-cyan" />
        <p className="mt-4 text-xl font-semibold">Arraste um vídeo</p>
        <p className="mt-2 max-w-sm text-sm leading-6 text-slate-400">
          Preview local imediato no browser e upload multipart para o backend Rust com streaming via Range.
        </p>
        <input
          className="hidden"
          type="file"
          accept="video/*"
          onChange={(event) => {
            const nextFile = event.target.files?.item(0);
            if (nextFile) void upload(nextFile);
          }}
        />
        <span className="mt-5 rounded bg-white px-4 py-2 text-sm font-semibold text-black">Selecionar arquivo</span>
        <span className="mt-4 text-xs text-slate-500">{status}</span>
      </label>

      <div className="space-y-4">
        {previewUrl ? (
          <VideoPlayer src={remoteUrl ?? previewUrl} title={file?.name ?? "Preview local"} />
        ) : (
          <div className="grid aspect-video place-items-center rounded border border-line bg-black text-slate-500">
            Nenhum vídeo selecionado
          </div>
        )}
        <div className="rounded border border-line bg-panel p-4 text-sm leading-6 text-slate-300">
          O preview usa o elemento <code className="text-white">&lt;video&gt;</code>. O WASM entra depois, nas tarefas pesadas: filtros, thumbnails e compressão simples.
        </div>
      </div>
    </div>
  );
}

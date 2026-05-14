import { CompressDashboard } from "@/components/compress-dashboard";
import { Cpu, Database, Gauge, RadioTower } from "lucide-react";

export default function HomePage() {
  return (
    <div className="meter-grid">
      <section className="mx-auto grid min-h-[calc(100vh-4rem)] max-w-7xl items-center gap-8 px-4 py-8 sm:px-6 lg:grid-cols-[1.35fr_0.65fr]">
        <div className="space-y-5">
          <div className="flex items-center gap-2 text-sm font-medium text-cyan">
            <RadioTower className="h-4 w-4" />
            Streaming nativo + processamento pesado em Rust WASM
          </div>
          <h1 className="max-w-3xl text-4xl font-black tracking-normal text-white sm:text-6xl">UltraStream Compress</h1>
          <p className="max-w-2xl text-lg leading-8 text-slate-300">
            Biblioteca estilo streaming com upload, análise, worker FFmpeg em Rust e decisões automáticas de CRF, codec, FPS e escala para compressão visualmente sem perda.
          </p>
          <div className="grid gap-3 sm:grid-cols-3">
            {[
              ["Pipeline real", "Upload, ffprobe, strategy, encode, thumbnail e metadata"],
              ["Worker Rust", "FFmpeg isolado para jobs pesados e escala futura"],
              ["WASM preview", "Analise client-side para movimento e sugestao de CRF"],
            ].map(([title, body]) => (
              <div key={title} className="rounded border border-line bg-panel/85 p-4">
                <p className="font-semibold text-white">{title}</p>
                <p className="mt-1 text-sm leading-6 text-slate-400">{body}</p>
              </div>
            ))}
          </div>
        </div>
        <div className="space-y-4">
          <div className="rounded border border-line bg-panel p-5">
            <p className="text-sm font-semibold text-cyan">Meta do produto</p>
            <p className="mt-3 text-3xl font-black">40% a 80%</p>
            <p className="mt-2 leading-7 text-slate-400">Reducao possivel em muitos casos com H.265/AV1, CRF correto, escala adaptativa e remocao de metadata. Lossless real e raro; visualmente identico e a meta.</p>
          </div>
          <div className="grid grid-cols-3 gap-3 text-sm">
            <Metric icon={<Cpu className="h-4 w-4" />} label="Client" value="WASM" />
            <Metric icon={<Gauge className="h-4 w-4" />} label="Encode" value="FFmpeg" />
            <Metric icon={<Database className="h-4 w-4" />} label="Storage" value="S3-like" />
          </div>
        </div>
      </section>
      <section className="mx-auto max-w-7xl px-4 pb-10 sm:px-6">
        <CompressDashboard />
      </section>
    </div>
  );
}

function Metric({ icon, label, value }: { icon: React.ReactNode; label: string; value: string }) {
  return (
    <div className="rounded border border-line bg-panel p-3">
      <div className="flex items-center gap-2 text-slate-400">{icon}{label}</div>
      <p className="mt-2 text-lg font-bold text-white">{value}</p>
    </div>
  );
}

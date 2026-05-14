"use client";

import { BenchmarkSample, FilterKind } from "@/lib/media-processing";
import { Play, RotateCcw } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

export function BenchmarkLab() {
  const [filter, setFilter] = useState<FilterKind>("edge");
  const [samples, setSamples] = useState<BenchmarkSample[]>([]);
  const [status, setStatus] = useState("Pronto");
  const workerRef = useRef<Worker | null>(null);
  const speedup = useMemo(() => {
    const js = samples.find((s) => s.engine === "JavaScript");
    const wasm = samples.find((s) => s.engine === "Rust WASM");
    return js && wasm ? js.totalMs / wasm.totalMs : null;
  }, [samples]);

  function run() {
    workerRef.current?.terminate();
    const worker = new Worker(new URL("../workers/benchmark-worker.ts", import.meta.url));
    workerRef.current = worker;
    setSamples([]);
    setStatus("Executando em Web Worker...");
    worker.onmessage = (event) => {
      if (event.data.type === "sample") {
        setSamples((current) => [...current, event.data.sample]);
      }
      if (event.data.type === "wasm-missing") {
        setStatus("WASM ainda nao foi compilado. Rode npm run wasm:build ou docker compose up --build.");
      }
    };
    worker.postMessage({ type: "run", filter, width: 640, height: 360, frames: 24 });
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded border border-line bg-panel p-4">
        <div className="flex flex-wrap items-center gap-2">
          {(["grayscale", "blur", "edge"] as FilterKind[]).map((item) => (
            <button
              key={item}
              className={`h-10 rounded px-4 text-sm font-semibold ${filter === item ? "bg-signal text-white" : "bg-white/[0.08] text-slate-300"}`}
              onClick={() => setFilter(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <button className="grid h-10 w-10 place-items-center rounded border border-line" aria-label="Reset" onClick={() => setSamples([])}>
            <RotateCcw className="h-4 w-4" />
          </button>
          <button className="flex h-10 items-center gap-2 rounded bg-white px-4 text-sm font-bold text-black" onClick={run}>
            <Play className="h-4 w-4" />
            Run
          </button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <Stat label="Speedup" value={speedup ? `${speedup.toFixed(2)}x` : "-"} />
        <Stat label="Frames" value={samples[0]?.frames.toString() ?? "24"} />
        <Stat label="Status" value={status} />
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.2fr_0.8fr]">
        <div className="h-96 rounded border border-line bg-panel p-4">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={samples}>
              <CartesianGrid stroke="#273142" />
              <XAxis dataKey="engine" stroke="#94a3b8" />
              <YAxis stroke="#94a3b8" />
              <Tooltip contentStyle={{ background: "#111620", border: "1px solid #273142" }} />
              <Bar dataKey="avgFrameMs" name="ms/frame" fill="#43D6C9" />
              <Bar dataKey="totalMs" name="total ms" fill="#E50914" />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <div className="space-y-3">
          {samples.map((sample) => (
            <div key={sample.engine} className="rounded border border-line bg-panel p-4">
              <p className="text-lg font-bold">{sample.engine}</p>
              <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                <Metric label="Total" value={`${sample.totalMs.toFixed(1)} ms`} />
                <Metric label="Frame medio" value={`${sample.avgFrameMs.toFixed(2)} ms`} />
                <Metric label="FPS estimado" value={sample.fps.toFixed(1)} />
                <Metric label="CPU estimado" value={`${sample.cpuScore}%`} />
              </dl>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded border border-line bg-panel p-4">
      <p className="text-sm text-slate-400">{label}</p>
      <p className="mt-2 text-2xl font-black text-white">{value}</p>
    </div>
  );
}

function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-slate-500">{label}</dt>
      <dd className="font-semibold text-white">{value}</dd>
    </div>
  );
}

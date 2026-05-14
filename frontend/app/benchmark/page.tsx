import { BenchmarkLab } from "@/components/benchmark-lab";

export default function BenchmarkPage() {
  return (
    <section className="mx-auto max-w-7xl px-4 py-8 sm:px-6">
      <div className="mb-6">
        <p className="text-sm font-medium text-cyan">Mesma carga, duas engines</p>
        <h1 className="mt-2 text-3xl font-black text-white">Benchmark JS vs Rust WASM</h1>
        <p className="mt-3 max-w-3xl leading-7 text-slate-300">
          O teste gera frames RGBA sintéticos em 640x360 e executa filtros idênticos em JavaScript e no módulo Rust compilado para WebAssembly.
        </p>
      </div>
      <BenchmarkLab />
    </section>
  );
}

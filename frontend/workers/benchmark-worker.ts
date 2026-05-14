import { FilterKind, makeSyntheticFrame, processJs, summarize } from "@/lib/media-processing";

type RunMessage = {
  type: "run";
  filter: FilterKind;
  width: number;
  height: number;
  frames: number;
};

type WasmModule = {
  default: () => Promise<void>;
  grayscale: (input: Uint8ClampedArray) => Uint8Array;
  blur: (input: Uint8ClampedArray, width: number, height: number) => Uint8Array;
  edge_detection: (input: Uint8ClampedArray, width: number, height: number) => Uint8Array;
  compress_rle: (input: Uint8ClampedArray) => Uint8Array;
};

async function loadWasm(): Promise<WasmModule | null> {
  try {
    const mod = (await import("@/lib/wasm-pkg/streamwasm_media.js")) as WasmModule;
    await mod.default();
    return mod;
  } catch {
    return null;
  }
}

self.onmessage = async (event: MessageEvent<RunMessage>) => {
  if (event.data.type !== "run") return;
  const { filter, width, height, frames } = event.data;
  const sourceFrames = Array.from({ length: frames }, (_, i) => makeSyntheticFrame(width, height, i));

  const jsStart = performance.now();
  let jsBytes = 0;
  for (const frame of sourceFrames) {
    jsBytes += processJs(frame, width, height, filter).byteLength;
  }
  const jsTotal = performance.now() - jsStart;
  postMessage({ type: "sample", sample: summarize("JavaScript", filter, frames, jsTotal, jsBytes) });

  const wasm = await loadWasm();
  if (!wasm) {
    postMessage({ type: "wasm-missing" });
    return;
  }

  const wasmStart = performance.now();
  let wasmBytes = 0;
  for (const frame of sourceFrames) {
    const result =
      filter === "grayscale"
        ? wasm.grayscale(frame)
        : filter === "blur"
          ? wasm.blur(frame, width, height)
          : wasm.edge_detection(frame, width, height);
    wasmBytes += result.byteLength;
  }
  const wasmTotal = performance.now() - wasmStart;
  postMessage({ type: "sample", sample: summarize("Rust WASM", filter, frames, wasmTotal, wasmBytes) });
};

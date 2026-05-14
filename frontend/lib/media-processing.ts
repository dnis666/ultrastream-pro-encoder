export type FilterKind = "grayscale" | "blur" | "edge";

export type BenchmarkSample = {
  engine: "JavaScript" | "Rust WASM";
  filter: FilterKind;
  frames: number;
  totalMs: number;
  avgFrameMs: number;
  fps: number;
  cpuScore: number;
  outputBytes: number;
};

export function makeSyntheticFrame(width: number, height: number, seed = 1): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = (x * 3 + seed * 17) % 255;
      data[i + 1] = (y * 2 + seed * 29) % 255;
      data[i + 2] = ((x ^ y) + seed * 11) % 255;
      data[i + 3] = 255;
    }
  }
  return data;
}

export function processJs(input: Uint8ClampedArray, width: number, height: number, filter: FilterKind) {
  if (filter === "grayscale") return grayscaleJs(input);
  if (filter === "blur") return blurJs(input, width, height);
  return edgeJs(input, width, height);
}

function grayscaleJs(input: Uint8ClampedArray) {
  const out = new Uint8ClampedArray(input);
  for (let i = 0; i < out.length; i += 4) {
    const y = 0.299 * out[i] + 0.587 * out[i + 1] + 0.114 * out[i + 2];
    out[i] = y;
    out[i + 1] = y;
    out[i + 2] = y;
  }
  return out;
}

function blurJs(input: Uint8ClampedArray, width: number, height: number) {
  const out = new Uint8ClampedArray(input);
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const acc = [0, 0, 0];
      for (let ky = -1; ky <= 1; ky++) {
        for (let kx = -1; kx <= 1; kx++) {
          const i = ((y + ky) * width + x + kx) * 4;
          acc[0] += input[i];
          acc[1] += input[i + 1];
          acc[2] += input[i + 2];
        }
      }
      const i = (y * width + x) * 4;
      out[i] = acc[0] / 9;
      out[i + 1] = acc[1] / 9;
      out[i + 2] = acc[2] / 9;
    }
  }
  return out;
}

function edgeJs(input: Uint8ClampedArray, width: number, height: number) {
  const gray = grayscaleJs(input);
  const out = new Uint8ClampedArray(input);
  const gx = [-1, 0, 1, -2, 0, 2, -1, 0, 1];
  const gy = [-1, -2, -1, 0, 0, 0, 1, 2, 1];

  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      let sx = 0;
      let sy = 0;
      let k = 0;
      for (let ky = -1; ky <= 1; ky++) {
        for (let kx = -1; kx <= 1; kx++) {
          const i = ((y + ky) * width + x + kx) * 4;
          sx += gray[i] * gx[k];
          sy += gray[i] * gy[k];
          k++;
        }
      }
      const mag = Math.min(255, Math.abs(sx) + Math.abs(sy));
      const i = (y * width + x) * 4;
      out[i] = mag;
      out[i + 1] = mag;
      out[i + 2] = mag;
      out[i + 3] = 255;
    }
  }
  return out;
}

export function summarize(engine: BenchmarkSample["engine"], filter: FilterKind, frames: number, totalMs: number, bytes: number): BenchmarkSample {
  const avgFrameMs = totalMs / frames;
  return {
    engine,
    filter,
    frames,
    totalMs,
    avgFrameMs,
    fps: 1000 / avgFrameMs,
    cpuScore: Math.min(100, Math.round((avgFrameMs / 16.67) * 100)),
    outputBytes: bytes,
  };
}

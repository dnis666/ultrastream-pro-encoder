declare module "@/lib/wasm-pkg/streamwasm_media.js" {
  const init: () => Promise<void>;
  export default init;
  export function grayscale(input: Uint8ClampedArray): Uint8Array;
  export function blur(input: Uint8ClampedArray, width: number, height: number): Uint8Array;
  export function edge_detection(input: Uint8ClampedArray, width: number, height: number): Uint8Array;
  export function compress_rle(input: Uint8ClampedArray): Uint8Array;
  export function frame_luma_histogram(input: Uint8ClampedArray): Uint32Array;
  export function motion_score(previous: Uint8ClampedArray, current: Uint8ClampedArray): number;
  export function suggest_crf(motion: number, width: number, height: number, codec: string): number;
}

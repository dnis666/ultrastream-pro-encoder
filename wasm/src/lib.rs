use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn grayscale(input: &[u8]) -> Vec<u8> {
    let mut out = input.to_vec();
    for px in out.chunks_exact_mut(4) {
        let y = (0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32) as u8;
        px[0] = y;
        px[1] = y;
        px[2] = y;
    }
    out
}

#[wasm_bindgen]
pub fn blur(input: &[u8], width: u32, height: u32) -> Vec<u8> {
    let mut out = input.to_vec();
    let w = width as i32;
    let h = height as i32;

    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let mut acc = [0_u32; 3];
            for ky in -1..=1 {
                for kx in -1..=1 {
                    let idx = (((y + ky) * w + (x + kx)) * 4) as usize;
                    acc[0] += input[idx] as u32;
                    acc[1] += input[idx + 1] as u32;
                    acc[2] += input[idx + 2] as u32;
                }
            }
            let idx = ((y * w + x) * 4) as usize;
            out[idx] = (acc[0] / 9) as u8;
            out[idx + 1] = (acc[1] / 9) as u8;
            out[idx + 2] = (acc[2] / 9) as u8;
        }
    }

    out
}

#[wasm_bindgen]
pub fn edge_detection(input: &[u8], width: u32, height: u32) -> Vec<u8> {
    let gray = grayscale(input);
    let mut out = input.to_vec();
    let w = width as i32;
    let h = height as i32;
    let gx = [-1_i32, 0, 1, -2, 0, 2, -1, 0, 1];
    let gy = [-1_i32, -2, -1, 0, 0, 0, 1, 2, 1];

    for y in 1..(h - 1) {
        for x in 1..(w - 1) {
            let mut sx = 0_i32;
            let mut sy = 0_i32;
            let mut k = 0;
            for ky in -1..=1 {
                for kx in -1..=1 {
                    let idx = (((y + ky) * w + (x + kx)) * 4) as usize;
                    let v = gray[idx] as i32;
                    sx += v * gx[k];
                    sy += v * gy[k];
                    k += 1;
                }
            }
            let mag = ((sx.abs() + sy.abs()).min(255)) as u8;
            let idx = ((y * w + x) * 4) as usize;
            out[idx] = mag;
            out[idx + 1] = mag;
            out[idx + 2] = mag;
            out[idx + 3] = 255;
        }
    }

    out
}

#[wasm_bindgen]
pub fn compress_rle(input: &[u8]) -> Vec<u8> {
    if input.is_empty() {
        return Vec::new();
    }

    let mut out = Vec::with_capacity(input.len() / 2);
    let mut current = input[0];
    let mut count = 1_u8;

    for &byte in &input[1..] {
        if byte == current && count < u8::MAX {
            count += 1;
        } else {
            out.push(count);
            out.push(current);
            current = byte;
            count = 1;
        }
    }
    out.push(count);
    out.push(current);
    out
}

#[wasm_bindgen]
pub fn thumbnail(input: &[u8], width: u32, height: u32, target_width: u32) -> Vec<u8> {
    let target_height = ((height as f32) * (target_width as f32 / width as f32)).max(1.0) as u32;
    let mut out = vec![0_u8; (target_width * target_height * 4) as usize];

    for ty in 0..target_height {
        for tx in 0..target_width {
            let sx = tx * width / target_width;
            let sy = ty * height / target_height;
            let src = ((sy * width + sx) * 4) as usize;
            let dst = ((ty * target_width + tx) * 4) as usize;
            out[dst..dst + 4].copy_from_slice(&input[src..src + 4]);
        }
    }

    out
}

#[wasm_bindgen]
pub fn frame_luma_histogram(input: &[u8]) -> Vec<u32> {
    let mut histogram = vec![0_u32; 16];
    for px in input.chunks_exact(4) {
        let y = (0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32) as usize;
        histogram[(y / 16).min(15)] += 1;
    }
    histogram
}

#[wasm_bindgen]
pub fn motion_score(previous: &[u8], current: &[u8]) -> f32 {
    let len = previous.len().min(current.len());
    if len < 4 {
        return 0.0;
    }

    let mut diff = 0_u64;
    let mut samples = 0_u64;
    let mut i = 0;
    while i + 2 < len {
        let pr = previous[i] as i32;
        let pg = previous[i + 1] as i32;
        let pb = previous[i + 2] as i32;
        let cr = current[i] as i32;
        let cg = current[i + 1] as i32;
        let cb = current[i + 2] as i32;
        diff += ((pr - cr).abs() + (pg - cg).abs() + (pb - cb).abs()) as u64;
        samples += 1;
        i += 4;
    }

    (diff as f32 / samples as f32 / 765.0).clamp(0.0, 1.0)
}

#[wasm_bindgen]
pub fn suggest_crf(motion: f32, width: u32, height: u32, codec: &str) -> u8 {
    let pixels = width.saturating_mul(height);
    let complexity = motion.clamp(0.0, 1.0) + if pixels >= 3840 * 2160 { 0.25 } else { 0.0 };
    match codec {
        "av1" => {
            if complexity > 0.55 {
                28
            } else {
                32
            }
        }
        "h265" | "hevc" => {
            if complexity > 0.55 {
                23
            } else {
                26
            }
        }
        _ => {
            if complexity > 0.55 {
                20
            } else {
                22
            }
        }
    }
}

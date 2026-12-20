import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { InferenceSession } from 'onnxruntime-web';

export interface Pixels {
  width: number;
  height: number;
  pixels: Uint8Array;
}
export interface Detection {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}
export interface Face extends Detection {
  turn: number;
  tone: number[];
}
export interface Detector {
  detect(image: Pixels): Promise<{ faces: Face[]; palms: Detection[] }>;
  close(): Promise<void>;
}
const models = [
  ['face_detection_yunet_2026may.onnx', 'ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0'],
  [
    'palm_detection_mediapipe_2023feb.onnx',
    '78ff51c38496b7fc8b8ebdb6cc8c1abb02fa6c38427c6848254cdaba57fcce7c',
  ],
] as const;
export function suppressOverlaps<T extends Detection>(items: T[]): T[] {
  const result: T[] = [];
  for (const box of items.sort((a, b) => b.score - a.score)) {
    if (box.x < 0 || box.x > 1 || box.y < 0 || box.y > 1 || box.w <= 0 || box.h <= 0) continue;
    const collision = result.some((other) => {
      const overlap = (ca: number, wa: number, cb: number, wb: number) =>
        Math.max(0, Math.min(ca + wa / 2, cb + wb / 2) - Math.max(ca - wa / 2, cb - wb / 2));
      const area = overlap(box.x, box.w, other.x, other.w) * overlap(box.y, box.h, other.y, other.h);
      return area / (box.w * box.h + other.w * other.h - area) > 0.32;
    });
    if (!collision) result.push(box);
    if (result.length >= 16) break;
  }
  return result;
}

// Store only transient coarse colour samples, never biometric descriptors.
export function sampleColor(image: Pixels, x: number, y: number, w: number, h: number) {
  const { width, height, pixels } = image;
  const sums = [0, 0, 0];
  let count = 0;
  const right = Math.min(width, Math.round((x + w) * width)),
    bottom = Math.min(height, Math.round((y + h) * height));
  for (let row = Math.max(0, Math.floor(y * height)); row < bottom; row += 2) {
    for (let col = Math.max(0, Math.floor(x * width)); col < right; col += 2) {
      const i = (width * row + col) * 3;
      sums[0] += pixels[i];
      sums[1] += pixels[i + 1];
      sums[2] += pixels[i + 2];
      count++;
    }
  }
  return sums.map((value) => value / Math.max(1, count));
}

type Output = InferenceSession.OnnxValueMapType;
function faces(output: Output, img: Pixels) {
  const results: Face[] = [];
  const { width, height } = img;
  for (const stride of [8, 16, 32]) {
    const cols = width / stride;
    const cls = output['cls_' + stride].data as Float32Array;
    const obj = output['obj_' + stride].data as Float32Array;
    const bbox = output['bbox_' + stride].data as Float32Array;
    const marks = output['kps_' + stride].data as Float32Array;
    for (let i = 0; i < cls.length; i++) {
      const score = Math.sqrt(Math.max(0, cls[i] * obj[i]));
      if (score < 0.74) continue;
      const j = 4 * i;
      const x = (((i % cols) + bbox[j]) * stride) / width;
      const y = ((Math.floor(i / cols) + bbox[j + 1]) * stride) / height;
      const w = (Math.exp(bbox[j + 2]) * stride) / width,
        h = (Math.exp(bbox[j + 3]) * stride) / height;
      const k = i * 10,
        spacing = Math.abs(marks[k + 2] - marks[k]);
      const turn = (marks[k + 4] - (marks[k] + marks[k + 2]) / 2) / Math.max(0.06, spacing);
      const tone = sampleColor(img, x - w * 0.31, y + h * 0.83, w * 0.62, h * 0.4);
      results.push({ x, y, w, h, score, turn, tone });
    }
  }
  return suppressOverlaps(results).sort((a, b) => a.x - b.x);
}

// The 192px palm network expects a square, zero-padded RGB image and normalised [0,1] intensities.
const SIZE = 192;
function palmInput(img: Pixels) {
  const { width, height, pixels } = img;
  const edge = Math.max(width, height),
    scale = edge / SIZE;
  const buffer = new Float32Array(SIZE * SIZE * 3);
  for (let j = 0; j < SIZE; j++) {
    const y = Math.floor((j + 0.5) * scale - (edge - height) / 2);
    if (y < 0 || y >= height) continue;
    for (let i = 0; i < SIZE; i++) {
      const x = Math.floor((i + 0.5) * scale - (edge - width) / 2);
      if (x < 0 || x >= width) continue;
      const offset = (j * SIZE + i) * 3,
        s = (y * width + x) * 3;
      for (let c = 0; c < 3; c++) buffer[offset + c] = pixels[s + c] / 255;
    }
  }
  return buffer;
}

function palms(output: Output, img: Pixels) {
  const scores = output.Identity_1.data as Float32Array,
    coords = output.Identity.data as Float32Array;
  const edge = Math.max(img.width, img.height),
    sx = edge / img.width,
    sy = edge / img.height;
  const result: Detection[] = [];
  for (let i = 0; i < scores.length; i++) {
    const score = 1 / (1 + Math.exp(-scores[i]));
    if (score < 0.56) continue;
    const first = i < 1152,
      grid = first ? 24 : 12,
      cell = first ? Math.floor(i / 2) : Math.floor((i - 1152) / 6);
    const at = i * 18;
    const x = (((cell % grid) + 0.5) / grid + coords[at] / SIZE - 0.5) * sx + 0.5;
    const y = ((Math.floor(cell / grid) + 0.5) / grid + coords[at + 1] / SIZE - 0.5) * sy + 0.5;
    result.push({ x, y, w: (coords[at + 2] * sx) / SIZE, h: (coords[at + 3] * sy) / SIZE, score });
  }
  return suppressOverlaps(result);
}

export async function loadDetector(dir: string): Promise<Detector> {
  const ort = await import('onnxruntime-web');
  ort.env.wasm.numThreads = 1;
  const load = async ([file, expected]: (typeof models)[number]) => {
    const bytes = await readFile(join(dir, file));
    if (createHash('sha256').update(bytes).digest('hex') !== expected)
      throw new Error('本机场记检测文件校验失败，请修复安装');
    return ort.InferenceSession.create(bytes, { executionProviders: ['wasm'] });
  };
  const face = await load(models[0]);
  const hand = await load(models[1]).catch(async (error) => {
    await face.release();
    throw error;
  });
  return {
    async detect(img: Pixels) {
      const { width, height, pixels } = img;
      if (width % 32 || height % 32 || pixels.length !== width * height * 3)
        throw new Error('检测器画面格式错误');
      const plane = width * height,
        values = new Float32Array(plane * 3);
      for (let i = 0; i < plane; i++) {
        values[i] = pixels[i * 3 + 2];
        values[plane + i] = pixels[i * 3 + 1];
        values[plane * 2 + i] = pixels[i * 3];
      }
      const f = await face.run({ input: new ort.Tensor('float32', values, [1, 3, height, width]) });
      const found = faces(f, img);
      const detectHands = async (tile: Pixels) => {
        const h = await hand.run({ input_1: new ort.Tensor('float32', palmInput(tile), [1, SIZE, SIZE, 3]) });
        return palms(h, tile);
      };
      const hands = await detectHands(img);
      // The full-frame network often loses a foreground hand clipped by a portrait
      // frame. Inspect the lower edge at a second scale for conversation shots.
      if (found.length >= 2) {
        const size = Math.round(Math.min(width, height) * 0.4);
        for (const x of [0, Math.round((width - size) / 2), width - size]) {
          const y = height - size;
          const crop = new Uint8Array(size * size * 3);
          for (let row = 0; row < size; row++) {
            const base = ((row + y) * width + x) * 3;
            crop.set(pixels.subarray(base, base + size * 3), row * size * 3);
          }
          const detections = await detectHands({ width: size, height: size, pixels: crop });
          for (const box of detections) {
            const cy = (y + box.y * size) / height;
            if (cy >= 0.87)
              hands.push({
                ...box,
                x: (x + box.x * size) / width,
                y: cy,
                w: (box.w * size) / width,
                h: (box.h * size) / height,
              });
          }
        }
      }
      return { faces: found, palms: suppressOverlaps(hands) };
    },
    async close() {
      await Promise.all([face.release(), hand.release()]);
    },
  };
}

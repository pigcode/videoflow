import { spawn } from 'node:child_process';
import { probeMedia } from '../media/ffmpeg';
import { loadDetector, type Detector } from './vision';
import { signature, difference, analyzeSequence, sampleZones, type Observation } from './inspection';
import type { BlockingPlan } from '@shared/staging';
import type { Inspection } from '@shared/continuity';

export interface ScanSpec {
  source: string;
  reference?: string;
  background?: string;
  models: string;
  ffmpeg: string;
  ffprobe: string;
  plan?: BlockingPlan | null;
  image: boolean;
  start?: number;
  end?: number;
}
function frameSize(width: number, height: number) {
  const factor = 512 / Math.max(1, width, height);
  return [width, height].map((n) => Math.max(32, Math.round((n * factor) / 32) * 32));
}
async function sample(
  spec: ScanSpec,
  detector: Detector,
  source: string,
  width: number,
  height: number,
  start: number,
  length: number,
  offset: number,
  rate: number,
  image: boolean,
  signal?: AbortSignal,
) {
  const frameBytes = width * height * 3;
  const filters = [
    !image && `fps=${rate}:start_time=0:round=up`,
    `scale=${width}:${height}:flags=area`,
    'format=rgb24',
  ]
    .filter(Boolean)
    .join(',');
  const args = [
    '-nostdin',
    '-v',
    'error',
    ...(image ? [] : ['-ss', String(start), '-t', String(length)]),
    '-i',
    source,
    '-an',
    '-map',
    '0:v:0',
    '-vf',
    filters,
    '-frames:v',
    String(image ? 1 : Math.max(1, Math.ceil(length * rate))),
    '-f',
    'rawvideo',
    'pipe:1',
  ];
  const child = spawn(spec.ffmpeg, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, signal });
  let stderr = '';
  child.stderr.on('data', (b: Buffer) => {
    stderr = (stderr + b.toString()).slice(-500);
  });
  const finished = new Promise<number | null>((resolve, reject) => {
    child.once('close', resolve);
    child.once('error', reject);
  });
  // Consume synchronously with inference so pipe backpressure bounds memory on long clips.
  const collected: Observation[] = [];
  let previous: number[] | undefined;
  let filled = 0;
  const pixels = Buffer.alloc(frameBytes);
  try {
    for await (const chunk of child.stdout) {
      let cursor = 0;
      while (cursor < chunk.length) {
        const take = Math.min(frameBytes - filled, chunk.length - cursor);
        chunk.copy(pixels, filled, cursor, cursor + take);
        filled += take;
        cursor += take;
        if (filled !== frameBytes) continue;
        const image = { width, height, pixels };
        const { mean, contrast, bins } = signature(image);
        const result = await detector.detect(image);
        collected.push({
          ...result,
          time: offset + collected.length / rate,
          mean,
          contrast,
          zones: sampleZones(image, spec.plan),
          change: previous ? difference(bins, previous) : 0,
        });
        previous = bins;
        filled = 0;
      }
    }
    const exit = await finished;
    if (exit !== 0 || filled) throw new Error('场记解码失败 ' + stderr);
  } finally {
    if (child.exitCode === null) child.kill();
    await finished.catch(() => {});
  }
  return collected;
}

export async function scanMedia(
  spec: ScanSpec,
  signal?: AbortSignal,
  observe?: (frames: Observation[]) => void,
): Promise<Inspection> {
  const info = await probeMedia(spec.ffprobe, spec.source);
  if (!info.width || !info.height) throw new Error('没有可扫描的画面');
  if (
    spec.image &&
    spec.plan &&
    Math.abs(info.width / info.height / (spec.plan.view.width / spec.plan.view.height) - 1) > 0.06
  )
    throw new Error('关键帧与片场画幅不符，请先按本镜画幅裁剪或重新出图');
  const [width, height] = frameSize(info.width, info.height);
  const detector = await loadDetector(spec.models);
  const start = Math.max(0, spec.start ?? 0);
  const duration = spec.image ? 0 : Math.min(info.durationSec, spec.end ?? info.durationSec) - start;
  try {
    if (!spec.image && duration <= 0) throw new Error('所选片段没有可检查的视频，请核对入点和出点');
    const reference = spec.reference
      ? (await sample(spec, detector, spec.reference, width, height, 0, 0, 0, 1, true, signal))[0]
      : undefined;
    const background = spec.background
      ? (await sample(spec, detector, spec.background, width, height, 0, 0, 0, 1, true, signal))[0]
      : undefined;
    const tail = duration > 1.5 ? Math.floor((duration - 1) * 4) / 4 : 0;
    const frames = spec.image
      ? await sample(spec, detector, spec.source, width, height, 0, 0, 0, 1, true, signal)
      : [
          ...(tail > 0
            ? await sample(
                spec,
                detector,
                spec.source,
                width,
                height,
                start,
                tail,
                0,
                Math.min(4, 420 / tail),
                false,
                signal,
              )
            : []),
          ...(await sample(
            spec,
            detector,
            spec.source,
            width,
            height,
            start + tail,
            duration - tail,
            tail,
            8,
            false,
            signal,
          )),
        ];
    observe?.(frames);
    return analyzeSequence(frames, spec.plan, duration, reference, spec.image ? 0 : start, background);
  } finally {
    await detector.close();
  }
}

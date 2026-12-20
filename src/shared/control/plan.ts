import { z } from 'zod';
import { type Stage3DScene, type FilmAspect, aspectSchema } from '../staging';
import { ratio, clamp } from '../stage-tools';
import { takeAt } from './lens';
import { endOf, type Score } from '../acting/types';
import { tableAt } from '../acting/step';
import { validatePerformance } from '../acting/score';

export const frameRate = 24;
export const pixels = ['preview', 'detail'] as const;
export type Density = (typeof pixels)[number];
export function renderSize(aspect: FilmAspect, density: Density): [number, number] {
  const large = density === 'detail';
  if (aspect === '9:16') return large ? [864, 1536] : [576, 1024];
  if (aspect === '1:1') return large ? [1152, 1152] : [768, 768];
  if (aspect === '2.39:1') return large ? [1696, 704] : [1152, 480];
  return large ? [1536, 864] : [1024, 576];
}
const path = z.string().trim().min(1).max(512);
export const appearanceSchema = z.object({
  actorId: path,
  portrait: path.optional(),
  outfit: path.optional(),
  voice: path.optional(),
  description: z.string().max(300).default(''),
});
export type Appearance = z.infer<typeof appearanceSchema>;
export const styleSchema = z.object({
  cast: z.array(appearanceSchema).max(8),
  set: path.optional(),
  direction: z.string().max(1200),
});
export type LiveStyle = z.infer<typeof styleSchema>;
export const transferSettings = z.object({
  aspect: aspectSchema,
  density: z.enum(pixels),
  steps: z.union([z.literal(4), z.literal(8)]),
  seed: z.number().int().min(1).max(2147400000),
  strength: z.number().min(0.1).max(1.5),
  mode: z.enum(['auto', 'pose', 'depth']),
  sound: z.boolean(),
  style: styleSchema,
  shot: z.number().int().nonnegative().optional(),
});
export type TransferSettings = z.infer<typeof transferSettings>;

export interface ControlShot {
  index: number;
  key: string;
  name: string;
  /** All frame intervals are half-open and zero based. */
  start: number;
  end: number;
  offset: number;
  length: number;
  head: number;
  tail: number;
  mode: 'pose' | 'depth';
}
export function lensAt(scene: Stage3DScene, score: Score, i: number, aspect: FilmAspect) {
  const t = i / frameRate;
  return takeAt(scene, score, tableAt(scene, score, t), t, ratio(aspect));
}
function splitPoint(score: Score, lo: number, hi: number) {
  const n = hi - lo;
  const ideal = lo + Math.round(n / Math.ceil(n / 345));
  // Preserve a continuous pass and receive even in an extended take.
  for (let d = 0; d < 345; d++) {
    for (const split of [ideal - d, ideal + d]) {
      if (split - lo < 124 || split - lo > 345 || hi - split < 124) continue;
      const t = split / frameRate;
      if (
        !score.actions.some(
          (c) =>
            ['pick', 'sign', 'pass', 'receive', 'file', 'close'].includes(c.kind) &&
            c.start < t &&
            endOf(c) > t,
        )
      )
        return split;
    }
  }
  return ideal;
}
export function planShots(
  scene: Stage3DScene,
  score: Score,
  aspect: FilmAspect,
  mode: TransferSettings['mode'] = 'auto',
) {
  const invalid = validatePerformance(scene, score);
  if (invalid.length) throw new Error(invalid.join('，'));
  const count = Math.round(score.seconds * frameRate);
  const boundaries = [0];
  const manual = new Set(score.cuts.map((k) => Math.ceil(k.start * frameRate - 1e-6)));
  let last = lensAt(scene, score, 0, aspect).name;
  for (let i = 1; i < count; i++) {
    const name = lensAt(scene, score, i, aspect).name;
    if (manual.has(i) || name !== last) boundaries.push(i);
    last = name;
  }
  boundaries.push(count);
  const shots: ControlShot[] = [];
  for (let n = 1; n < boundaries.length; n++) {
    const until = boundaries[n];
    let start = boundaries[n - 1];
    while (start < until) {
      const end = until - start > 345 ? splitPoint(score, start, until) : until;
      const take = end - start;
      const length = Math.max(124, 5 + 17 * Math.ceil((take - 5) / 17));
      const offset = clamp(start - Math.floor((length - take) / 2), 0, Math.max(0, count - length));
      const head = start - offset,
        tail = length - take - head;
      const name = lensAt(scene, score, start, aspect).name;
      const contact = score.actions.some(
        (c) =>
          ['sign', 'pass', 'receive', 'file', 'close'].includes(c.kind) &&
          c.start * 24 < end &&
          endOf(c) * 24 > start,
      );
      const insert = /特写|交接|入夹|桌面|俯/.test(name);
      const key = 'S' + String(shots.length + 1).padStart(2, '0');
      shots.push({
        index: shots.length,
        key,
        name,
        start,
        end,
        head,
        tail,
        offset,
        length,
        // A skeleton alone cannot constrain the table or the empty chair in a reverse angle.
        mode:
          mode === 'auto' ? (scene.space || score.stationery || insert || contact ? 'depth' : 'pose') : mode,
      });
      start = end;
    }
  }
  return shots;
}
export function frameInShot(
  scene: Stage3DScene,
  score: Score,
  shot: ControlShot,
  i: number,
  aspect: FilmAspect,
) {
  if (!Number.isInteger(i) || i < 0 || i >= shot.length) throw new Error('控制帧越界');
  const frame = Math.min(Math.round(score.seconds * 24) - 1, shot.offset + i);
  const cam = lensAt(scene, score, clamp(frame, shot.start, shot.end - 1), aspect);
  return { frame, cam, keep: i >= shot.head && i < shot.length - shot.tail };
}

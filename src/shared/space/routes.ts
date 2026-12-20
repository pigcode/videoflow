import type { Vec3 } from '../staging';
import { fixtures, point, dist, chairAt, chairId, local } from './floor';
import type { FloorDraft, SpaceFixture, Seat } from './types';

export type Barrier = { id: string; label: string; x: number; z: number; w: number; d: number };
type Floor = Pick<FloorDraft, 'seats' | 'survey'>;
function obstacle(f: SpaceFixture): Barrier {
  let [w, , d] = f.size;
  const edge = Math.abs(Math.sin(f.yaw)) > 0.71;
  switch (f.kind) {
    case 'board':
      d = 0.44;
      break;
    case 'taskChair':
      w = d = 0.61;
      break;
    case 'lounge':
    case 'meeting':
      w = Math.max(0.6, w - 1.5);
      d = Math.max(0.75, d - 1.58);
      break;
    case 'pantry':
      d = 0.71;
      w -= 0.3;
      break;
  }
  const shift = f.kind === 'pantry' ? ((f.size[2] - 0.71) / 2) * Math.cos(f.yaw) : 0;
  return { id: f.key, label: f.name, x: f.pos[0], z: f.pos[2] + shift, w: edge ? d : w, d: edge ? w : d };
}
export function barriers(floor: Floor) {
  return fixtures(floor)
    .filter((f) => f.block)
    .map(obstacle);
}
export function gap(p: Vec3, b: Barrier) {
  const dx = Math.abs(p[0] - b.x) - b.w / 2,
    dz = Math.abs(p[2] - b.z) - b.d / 2;
  return Math.hypot(Math.max(0, dx), Math.max(0, dz)) + Math.min(0, Math.max(dx, dz));
}
export const bodyRadius = 0.255;
export function clearance(f: Floor, blocks: Barrier[], p: Vec3, ignore?: string) {
  let nearest = Math.min(f.survey.length / 2 - Math.abs(p[0]), f.survey.depth / 2 - Math.abs(p[2]));
  let label = '外墙';
  for (const b of blocks)
    if (b.id !== ignore) {
      const g = gap(p, b);
      if (g < nearest) {
        nearest = g;
        label = b.label;
      }
    }
  return { label, margin: nearest - bodyRadius };
}
function canPass(f: Floor, blocks: Barrier[], a: Vec3, b: Vec3) {
  const steps = Math.max(1, Math.ceil(dist(a, b) / 0.055));
  for (let n = 0; n <= steps; n++)
    if (
      clearance(f, blocks, point(a[0] + ((b[0] - a[0]) * n) / steps, a[2] + ((b[2] - a[2]) * n) / steps))
        .margin < 0.034
    )
      return false;
  return true;
}
// Visibility graph over inflated corners. Edges are checked against all fixtures,
// including glass panes on either side of a door. There is no straight-line fallback.
export function walkRoute(floor: Floor, start: Vec3, end: Vec3): Vec3[] {
  const blocks = barriers(floor);
  if (canPass(floor, blocks, start, end)) return [start, end];
  const points: Vec3[] = [start, end];
  const radius = bodyRadius + 0.086;
  for (const b of blocks)
    for (const i of [-1, 1])
      for (const j of [-1, 1]) {
        const p = point(b.x + i * (b.w / 2 + radius), b.z + j * (b.d / 2 + radius));
        if (clearance(floor, blocks, p).margin >= 0.045) points.push(p);
      }
  const score = points.map((_, i) => (i === 0 ? 0 : Infinity)),
    done = new Set<number>(),
    back = new Map<number, number>();
  while (done.size < points.length) {
    let current = -1,
      min = Infinity;
    for (let i = 0; i < points.length; i++)
      if (!done.has(i)) {
        const k = score[i] + dist(points[i], end);
        if (k < min) {
          current = i;
          min = k;
        }
      }
    if (current < 0) break;
    if (current === 1) {
      const path = [end];
      while (current !== 0) {
        current = back.get(current)!;
        path.unshift(points[current]);
      }
      return path;
    }
    done.add(current);
    for (let i = 1; i < points.length; i++) {
      if (done.has(i)) continue;
      const next = score[current] + dist(points[current], points[i]);
      if (next >= score[i] || !canPass(floor, blocks, points[current], points[i])) continue;
      score[i] = next;
      back.set(i, current);
    }
  }
  throw Error('通道被阻挡，未找到安全路线。请检查桌椅、房门和过道净宽。');
}
export function visitRoute(f: Floor, from: Seat, to: Seat, side: 'near' | 'far') {
  const blocks = barriers(f);
  const start = chairAt(from),
    end = chairAt(to);
  const exit =
    from.side === 'private' ? point(start[0] - 0.71, start[2]) : local(from, 0, -from.d / 2 - 0.46 - 0.69);
  if (clearance(f, blocks, exit, chairId(from.id)).margin < 0.04)
    throw Error(from.id + ' 椅后没有足够起身空间');
  for (const shift of [side === 'near' ? -1 : 1, side === 'near' ? 1 : -1, 0]) {
    const reception = to.side === 'private';
    const step = local(to, 0, reception ? to.d / 2 + 0.56 : -to.d / 2 - 0.46 - 0.92);
    const p = point(end[0] + shift * (reception ? 0.38 : 0.83), step[2]);
    if (clearance(f, blocks, p).margin < 0.06 || dist(start, p) < 0.8) continue;
    try {
      return [start, ...walkRoute(f, exit, p)];
    } catch {
      continue;
    }
  }
  throw Error('目标工位前没有可到达的对话区域，请检查通道或座位方向。');
}

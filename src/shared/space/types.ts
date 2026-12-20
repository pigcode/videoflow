import { z } from 'zod';
import type { Route } from '../director-choice';
import type { DeskScope } from '../stage-publish';

const id = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[a-zA-Z0-9_-]+$/);
const word = z.string().trim().min(1).max(100);
const owner = z.string().trim().max(56);
const metric = z.number().finite();
const frac = metric.min(0).max(1);
const observations = z.array(z.string().trim().max(480)).max(48);
export const surveySchema = z.object({
  title: word,
  length: metric.min(5).max(80),
  depth: metric.min(5).max(60),
  height: metric.min(2.1).max(8),
  aisle: metric.min(1.1).max(14),
  deskWidth: metric.min(0.7).max(3),
  deskDepth: metric.min(0.45).max(1.4),
  window: z.enum(['left', 'right']),
  rows: z
    .array(
      z.object({
        side: z.enum(['window', 'inside']),
        name: word,
        owners: z.array(owner).min(1).max(28),
        start: metric.min(0).max(80),
        pitch: metric.min(0.7).max(5),
      }),
    )
    .min(1)
    .max(2),
  rooms: z
    .array(
      z.object({
        kind: z.enum(['meeting', 'manager', 'lounge', 'pantry', 'other']),
        name: word,
        owner,
        weight: metric.positive().max(100),
      }),
    )
    .max(10),
  marks: z
    .array(
      z.object({
        kind: z.enum(['board', 'plant', 'column', 'door']),
        side: z.enum(['window', 'inside', 'end']),
        along: frac,
      }),
    )
    .max(40),
  camera: z.object({ vp: z.tuple([frac, frac]), eye: metric.min(0.5).max(4), fov: metric.min(18).max(95) }),
  evidence: observations,
  estimates: observations,
});
export type Survey = z.infer<typeof surveySchema>;
export const photoSchema = z.object({
  path: z.string().max(480),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  name: word,
  width: metric.min(64),
  height: metric.min(64),
});
export type SpacePhoto = z.infer<typeof photoSchema>;
export const wardrobeSchema = z.object({
  hair: z.enum(['short', 'long']),
  glasses: z.boolean(),
  badge: z.boolean(),
  cloth: z.string().regex(/^#[0-9a-f]{6}$/i),
});
export type Wardrobe = z.infer<typeof wardrobeSchema>;
export const seatSchema = z.object({
  id,
  name: word,
  owner,
  side: z.enum(['window', 'inside', 'private']),
  x: metric,
  z: metric,
  yaw: metric.min(-Math.PI).max(Math.PI),
  w: metric.min(0.7).max(3),
  d: metric.min(0.45).max(1.4),
  entityId: word.optional(),
  wardrobe: wardrobeSchema.optional(),
});
export type Seat = z.infer<typeof seatSchema>;
export const floorSchema = z.object({
  survey: surveySchema,
  seats: z.array(seatSchema).max(66),
  photos: z.array(photoSchema).max(12),
  description: z.string().max(6000),
  agent: z.string().max(120),
  model: z.string().max(250),
  calibration: z
    .object({ a: z.tuple([frac, frac]), b: z.tuple([frac, frac]), meters: metric.min(0.1).max(80) })
    .optional(),
});
export type FloorDraft = z.infer<typeof floorSchema>;
export const frozenFloorSchema = floorSchema.extend({
  id,
  version: z.number().int().positive(),
  signature: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: word,
});
export type FrozenFloor = z.infer<typeof frozenFloorSchema>;
export const visitSchema = z.object({
  from: id,
  to: id,
  approach: z.enum(['near', 'far']),
  leave: metric.min(0.08).max(0.25),
  arrive: metric.min(0.42).max(0.68),
  reverse: metric.min(0.72).max(0.9),
  speaker: id,
  visitorLine: z.string().max(600),
  hostLine: z.string().max(600),
  gesture: z.enum(['left', 'right', 'none']),
  note: z.string().max(640),
});
export type Visit = z.infer<typeof visitSchema>;
export const fixtureSchema = z.enum([
  'floor',
  'window',
  'wall',
  'front',
  'glass',
  'windowSill',
  'worktop',
  'executive',
  'taskChair',
  'corner',
  'board',
  'plant',
  'column',
  'meeting',
  'lounge',
  'pantry',
  'ceiling',
  'blinds',
  'door',
]);
export type Fixture = z.infer<typeof fixtureSchema>;
export const spatialSchema = z.object({
  floor: frozenFloorSchema,
  visit: visitSchema.optional(),
  route: z
    .array(z.tuple([metric, metric, metric]))
    .max(120)
    .optional(),
  director: z.string().max(180).optional(),
  model: z.string().max(250).optional(),
});
export type SpaceBinding = z.infer<typeof spatialSchema>;
export interface SpaceScope {
  seriesId: string;
  episodeId: string;
  canvasId: string;
}
export interface SurveyRequest extends SpaceScope {
  photos: SpacePhoto[];
  description: string;
  route: Route;
}
export interface FloorRequest extends SpaceScope {
  draft: FloorDraft;
  parent?: { id: string; version: number };
  use?: boolean;
}
export interface RehearsalRequest extends SpaceScope {
  floorId: string;
  version: number;
  route: Route;
  script: string;
  seconds: number;
  scriptNodeId?: string;
  from?: string;
  to?: string;
}
export interface SpaceResult extends DeskScope {
  nodeId: string;
  scriptNodeId?: string;
  floor: FrozenFloor;
}
export interface SpaceFixture {
  key: string;
  name: string;
  kind: Fixture;
  pos: [number, number, number];
  yaw: number;
  size: [number, number, number];
  color: string;
  seatId?: string;
  block?: boolean;
}
export const floorKey = (f: { id: string; version: number }) => f.id + '-v' + f.version;
export const seatLabel = (s: Seat) => s.id + ' · ' + (s.owner || '空席');
export function parseObject(text: string): unknown {
  const a = text.indexOf('{'),
    b = text.lastIndexOf('}');
  if (a < 0 || b <= a) throw Error('导演没有交付有效的结构化数据，请检查模型能力和输入。');
  try {
    return JSON.parse(text.slice(a, b + 1));
  } catch {
    throw Error('导演返回的布局格式有误，未改变片场。');
  }
}

export interface DirectorImage extends SpaceScope {
  characterCast?:import('../identity').CharacterUse[];
  expectedCast?:string;
  route: Route;
  targetId?: string;
  prompt: string;
  aspect: '16:9' | '9:16' | '1:1';
  sources: string[];
  photos: SpacePhoto[];
}
export type DirectorImageResult = {
  nodeId: string;
  path: string;
  agent: string;
  model: string;
  width: number;
  height: number;
  notice?: string;
};
export const normalizeSpaceError = (e: unknown) =>
  String(e)
    .replace(/^.*?Error: /, '')
    .replace(/^.*?Error: /, '')
    .slice(0, 480);

export type SpaceLaunch = {
  mode: 'space' | 'image';
  route?: Route;
  targetId?: string;
  prompt?: string;
  sources?: string[];
  scriptId?: string;
  floorId?: string;
  version?: number;
  thread?: string;
  seconds?: number;
  script?: string;
};
export function studioIntent(text: string): SpaceLaunch['mode'] | null {
  const q = text.trim();
  if (/^\/(空间|工位|还原|建场)/.test(q)) return 'space';
  if (/^\/(生图|出图|图片)/.test(q)) return 'image';
  if (
    /^(?:请问|怎么|如何|为什么|能否|解释|讨论|分析一下)|(?:只读|只做检查|仅检查|仅分析|只看|不要动|不执行|检查一下|studio_get_|哪些|是什么|有没有|是否|可以吗|怎么做|报出|给出建议)|(?:不要|不用|无需|不必|别).{0,6}(?:生成|生图|还原|排演|出图)/.test(
      q,
    )
  )
    return null;
  if (
    /(?:图|照片|参考|空间|场景).{0,16}(?:还原|搭建|重建|建模|三维片场|3D\s*导演台)|(?:还原|搭建|重建|打开|进入|复用|锁定|沿用).{0,16}(?:3D|三维|办公室|楼层|工位|空间|片场)|(?:走到|走向|来到|去).{0,12}(?:工位|座位|办公桌)|[工座]位.{0,10}(?:走位|排演)/i.test(
      q,
    )
  )
    return 'space';
  if (
    !/真人定帧|真人关键帧|生成视频|分镜表/.test(q) &&
    /(?:生图|出图|画一张|画一幅|生成.{0,9}(?:图片|图像|海报|定妆照|场景图|照片|角色图)|生成一张|做一张)/.test(
      q,
    )
  )
    return 'image';
  return null;
}

// A screenplay can mention a fixed location even when it isn't written as an imperative.
export function scriptSpace(text: string, floors: FrozenFloor[]) {
  if (!text.trim()) return;
  const candidates = floors
    .map((f) => ({
      f,
      count: f.seats.filter((a) => a.owner && (text.includes(a.owner) || text.includes(a.id))).length,
      named: text.includes(f.survey.title),
    }))
    .sort((a, b) => Number(b.named) - Number(a.named) || b.count - a.count);
  const best = candidates[0];
  if (!best) return;
  if (
    best.named ||
    /(?:工位|座位|办公桌|靠窗排|过道|办公室.*[桌椅])/.test(text) ||
    (best.count >= 2 && /(?:走到|走向|走近|起身|离座|来到|去找|旁边)/.test(text))
  )
    return best.f;
}

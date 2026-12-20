import { z } from 'zod';
import { fixtureSchema,spatialSchema,wardrobeSchema } from './space/types';
import { scoreSchema, rigSchema } from './acting/types';
import { uuidv7 } from './ids';

const id = z.string().min(1).max(256);
const label = z.string().trim().min(1).max(256);
const vec = z.tuple([z.number(), z.number(), z.number()]);
export type Vec3 = z.infer<typeof vec>;
export const cameraSchema = z.object({ pos: vec, target: vec, fov: z.number().min(1).max(170) });
export type Stage3DCamera = z.infer<typeof cameraSchema>;
export const aspectSchema = z.enum(['16:9', '9:16', '1:1', '2.39:1']);
export type FilmAspect = z.infer<typeof aspectSchema>;
export const presetSchema = cameraSchema.extend({ id, name: label, aspect: aspectSchema.optional() });
export type CameraPreset = z.infer<typeof presetSchema>;
const parts = z.object({
  neckYaw: z.number().min(-85).max(85),
  nod: z.number().min(-60).max(60),
  lean: z.number().min(-45).max(85),
  armL: z.number().min(-80).max(175),
  armR: z.number().min(-80).max(175),
  elbowL: z.number().min(0).max(150),
  elbowR: z.number().min(0).max(150),
  hipL: z.number().min(-85).max(125),
  hipR: z.number().min(-85).max(125),
});
export type StageJoints = z.infer<typeof parts>;
const performanceSchema = z.enum(['stand', 'walk', 'run', 'sit', 'talk', 'fight', 'crouch', 'point']);
export type PerformancePose = z.infer<typeof performanceSchema>;
const meshSchema = z.enum([
  'box',
  'tube',
  'ball',
  'wall',
  'floor',
  'desk',
  'chair',
  'column',
  'steps',
  'arch',
  'airlock',
  'pavilion',
  'street',
  'pedestal',
  'model',
]);
export type StageShape = z.infer<typeof meshSchema>;
export const environmentSchema = z.object({
  light: z.enum(['studio', 'neon', 'sunset']),
  azimuth: z.number(),
  ambient: z.number().min(0).max(3),
  panorama: z.string().min(1).optional(),
  grid: z.boolean(),
  thirds: z.boolean(),
  hideCameras: z.boolean().optional(),
});
export type StageEnvironment = z.infer<typeof environmentSchema>;
export const actorSchema = z.object({
  fixture:fixtureSchema.optional(),
  wardrobe:wardrobeSchema.optional(),
  seatId:id.optional(),
  rig: rigSchema.optional(),
  shape: meshSchema.optional(),
  asset: z.string().min(1).optional(),
  performance: performanceSchema.optional(),
  joints: parts.optional(),
  hidden: z.boolean().optional(),
  id,
  name: z.string(),
  kind: z.enum(['character', 'prop', 'plane']),
  pos: vec,
  rot: vec,
  scale: vec,
  color: z.string(),
  entityId: id.nullish(),
  pose: z.enum(['standing', 'seated']).optional(),
  gazeAt: id.nullish(),
  leftHand: id.nullish(),
  rightHand: id.nullish(),
  tracked: z.boolean().optional(),
  state: z.string().max(240).optional(),
});
export type Stage3DActor = z.infer<typeof actorSchema>;
export type Stage3DActorKind = Stage3DActor['kind'];
export const lightSchema = z.object({
  id,
  kind: z.enum(['key', 'fill', 'rim']),
  pos: vec,
  intensity: z.number(),
  color: z.string(),
});
export type Stage3DLight = z.infer<typeof lightSchema>;
export type Stage3DLightKind = Stage3DLight['kind'];
export const LENS = '$camera';
export const FREE = '$free';
export const CAM_MAIN = 'main';

const markSchema = z.object({
  id,
  name: z.string(),
  x: z.number(),
  y: z.number(),
  visible: z.boolean(),
  entityId: id.nullish(),
  pos: vec,
  rot: vec,
  scale: vec,
});
export const viewSchema = z.object({
  sceneId: id,
  sceneName: z.string(),
  camera: presetSchema,
  width: z.number().positive(),
  height: z.number().positive(),
  axis: z.tuple([id, id]).optional(),
  side: z.number().min(-1).max(1),
  referenceSide: z.number().min(-1).max(1),
  actors: z.array(
    markSchema.extend({
      gazeAt: id,
      pose: z.enum(['standing', 'seated']),
      leftHand: id.nullish(),
      rightHand: id.nullish(),
    }),
  ),
  props: z.array(markSchema.extend({ state: z.string() })),
});
export type StageView = z.infer<typeof viewSchema>;
export const snapshotSchema = z.object({
  id,
  label: z.string(),
  assetRelPath: id,
  createdAt: z.string(),
  view: viewSchema.optional(),
  layout: z
    .object({
      actors: z.array(actorSchema),
      lights: z.array(lightSchema),
      environment: environmentSchema.optional(),
    })
    .optional(),
});
export type Stage3DSnapshot = z.infer<typeof snapshotSchema>;
export const sceneSchema = z.object({
  space:spatialSchema.optional(),
  performance: scoreSchema.optional(),
  schemaVersion: z.literal(1),
  id,
  title: z.string(),
  camera: cameraSchema,
  actors: z.array(actorSchema),
  lights: z.array(lightSchema),
  snapshots: z.array(snapshotSchema),
  updatedAt: z.string(),
  cameras: z.array(presetSchema).optional(),
  activeCameraId: id.optional(),
  environment: environmentSchema.optional(),
  director: cameraSchema.optional(),
  move: z.object({ first: id, last: id, seconds: z.number().min(1).max(15) }).optional(),
  description: z.string().max(4000).optional(),
  axis: z.tuple([id, id]).optional(),
});
export type Stage3DScene = z.infer<typeof sceneSchema>;

export const handLabels = { left: '左手', right: '右手', both: '双手' } as const;
export const gestureLabels = {
  touch: '接触',
  take: '拿起',
  release: '放下',
  push: '推送',
  receive: '接住',
  point: '指向',
  sign: '签署',
} as const;
export const gestureSchema = z.object({
  actorId: id,
  hand: z.enum(['left', 'right', 'both']),
  verb: z.enum(['touch', 'take', 'release', 'push', 'receive', 'point', 'sign']),
  targetId: id,
});
export const beatSchema = z.object({
  startSec: z.number().nonnegative(),
  speakerId: id.nullable(),
  listenerId: id.nullish(),
  gesture: gestureSchema.nullish(),
  looks: z.record(z.string(), id),
  action: z.string().max(1000),
});
export type ActionBeat = z.infer<typeof beatSchema>;
const area = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().positive().max(1),
  height: z.number().positive().max(1),
});
export const planSchema = z.object({
  control:z.object({
    cast:z.array(z.object({entityId:id,use:z.enum(['both','face','voice']),version:z.number().int().positive()})).max(48).optional(),
    release:id,shot:id,length:z.number().int().positive().optional(),first:z.number().int().nonnegative(),last:z.number().int().positive(),
    moving:z.boolean(),pose:id,depth:id,matte:id,tracks:id,
  }).optional(),
  snapshotId: id,
  snapshotPath: id,
  view: viewSchema,
  entry: z.enum(['cut', 'continuous', 'insert', 'reset']),
  beats: z.array(beatSchema).min(1).max(100),
  props: z.array(z.object({ id, name: z.string(), start: z.string(), end: z.string() })),
  keyframePath: id.nullish(),
  tail: z.object({ nodeId: id, signature: id, path: id }).nullish(),
  backgroundFrom: id.nullish(),
  regions: z
    .array(area.extend({ label, kind: z.enum(['prop', 'set']) }))
    .max(12)
    .optional(),
});
export type BlockingPlan = z.infer<typeof planSchema>;
export type WatchRegion = NonNullable<BlockingPlan['regions']>[number];

export function stageFrameSize(width?: number, height?: number): [number, number] {
  if (!width || !height || !Number.isFinite(width + height) || width <= 0 || height <= 0) return [1280, 720];
  const factor = Math.min(1, 4096 / Math.max(width, height));
  return [Math.max(1, Math.round(width * factor)), Math.max(1, Math.round(height * factor))];
}

const copyCamera = (c: Stage3DCamera): Stage3DCamera => ({
  pos: [...c.pos],
  target: [...c.target],
  fov: c.fov,
});
export function cameraList(scene: Stage3DScene): CameraPreset[] {
  return scene.cameras?.length
    ? scene.cameras
    : [{ ...copyCamera(scene.camera), id: CAM_MAIN, name: '主机位' }];
}
export function currentCamera(scene: Stage3DScene): CameraPreset {
  const slots = cameraList(scene);
  const slot = slots.find((c) => c.id === scene.activeCameraId) ?? slots[0];
  return { ...slot, ...copyCamera(scene.camera) };
}
export function updateLiveCamera(scene: Stage3DScene, camera: Stage3DCamera): Stage3DScene {
  const active = currentCamera(scene);
  return {
    ...scene,
    camera: copyCamera(camera),
    activeCameraId: active.id,
    cameras: cameraList(scene).map((c) => (c.id === active.id ? { ...c, ...copyCamera(camera) } : c)),
  };
}
export function selectCamera(scene: Stage3DScene, cameraId: string): Stage3DScene {
  const saved = updateLiveCamera(scene, scene.camera);
  const next = saved.cameras!.find((c) => c.id === cameraId);
  if (!next) throw new Error('没有找到指定机位');
  return { ...saved, activeCameraId: next.id, camera: copyCamera(next) };
}
export function restoreStagePose(scene: Stage3DScene, snapshot: Stage3DSnapshot): Stage3DScene {
  const { layout, view } = snapshot;
  if (!layout || !view || view.sceneId !== scene.id) throw new Error('快照缺少可恢复的本场站位');
  const saved = updateLiveCamera(scene, scene.camera);
  const cams = saved.cameras!.filter((c) => c.id !== view.camera.id);
  const index = saved.cameras!.findIndex((c) => c.id === view.camera.id);
  cams.splice(index < 0 ? cams.length : index, 0, structuredClone(view.camera));
  return {
    ...saved,
    cameras: cams,
    camera: copyCamera(view.camera),
    activeCameraId: view.camera.id,
    axis: view.axis && [...view.axis],
    environment: layout.environment,
    ...structuredClone(layout),
  };
}

export function addCamera(scene: Stage3DScene, name: string): Stage3DScene {
  const saved = updateLiveCamera(scene, scene.camera);
  const slot = {
    ...copyCamera(scene.camera),
    aspect: currentCamera(saved).aspect,
    name: name.trim() || '机位 ' + (saved.cameras!.length + 1),
    id: 'cam-' + uuidv7().slice(-12),
  };
  return { ...saved, cameras: [...saved.cameras!, slot], activeCameraId: slot.id };
}
export function removeCamera(scene: Stage3DScene, cameraId: string): Stage3DScene {
  const cameras = cameraList(scene).filter((c) => c.id !== cameraId);
  if (!cameras.length) throw new Error('片场至少需要一个机位');
  const next = cameras.find((c) => c.id === scene.activeCameraId) ?? cameras[0];
  return { ...scene, cameras, activeCameraId: next.id, camera: copyCamera(next) };
}
export function renameCamera(scene: Stage3DScene, name: string): Stage3DScene {
  const active = currentCamera(scene);
  return {
    ...scene,
    cameras: cameraList(scene).map((c) => (c.id === active.id ? { ...c, name: name.trim() || c.name } : c)),
  };
}

export function eyeHeight(a: Stage3DActor) {
  return a.pose === 'seated' || a.performance === 'sit' ? 1.24 : a.performance === 'crouch' ? 0.99 : 1.48;
}
export function eyePoint(a: Stage3DActor): Vec3 {
  if(a.fixture==='worktop'||a.fixture==='executive')return [a.pos[0]+Math.sin(a.rot[1])*.16,1.085,a.pos[2]+Math.cos(a.rot[1])*.16];
  return [a.pos[0], a.pos[1] + a.scale[1] * (a.kind === 'character' ? eyeHeight(a) : 0.5), a.pos[2]];
}
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: Vec3): Vec3 => {
  const k = Math.hypot(...a) || 1;
  return [a[0] / k, a[1] / k, a[2] / k];
};
const round = (n: number) => Number(n.toFixed(4));
export function projectStagePoint(camera: Stage3DCamera, p: Vec3, width: number, height: number) {
  const forward = unit(sub(camera.target, camera.pos));
  const right = unit(cross(forward, Math.abs(forward[1]) > 0.99999 ? [0, 0, -1] : [0, 1, 0]));
  const up = cross(right, forward);
  const delta = sub(p, camera.pos),
    distance = dot(delta, forward);
  const f = 0.5 / (Math.tan((camera.fov * Math.PI) / 360) * Math.max(0.001, Math.abs(distance)));
  const x = 0.5 + (dot(right, delta) * f * height) / width,
    y = 0.5 - dot(up, delta) * f;
  return { x: round(x), y: round(y), visible: distance > 0 && x >= 0 && x <= 1 && y >= 0 && y <= 1 };
}
function axisSide(scene: Stage3DScene, camera: Stage3DCamera) {
  if (!scene.axis) return 0;
  const [a, b] = scene.axis.map((x) => scene.actors.find((n) => n.id === x)?.pos);
  if (!a || !b) return 0;
  const v = sub(b, a),
    w = sub(camera.pos, a),
    len = Math.hypot(v[0], v[2]);
  const side = v[0] * w[2] - v[2] * w[0];
  return Math.abs(side) <= len * 0.025 ? 0 : Math.sign(side);
}
export function stageView(scene: Stage3DScene, w?: number, h?: number): StageView {
  const [width, height] = stageFrameSize(w, h);
  const camera = currentCamera(scene);
  const mark = (a: Stage3DActor) => ({
    id: a.id,
    name: a.name,
    entityId: a.entityId,
    pos: a.pos,
    rot: a.rot,
    scale: a.scale,
    ...projectStagePoint(camera, eyePoint(a), width, height),
    ...(a.hidden ? { visible: false } : {}),
  });
  const actors = scene.actors
    .filter((a) => a.kind === 'character')
    .map((a) => ({
      ...mark(a),
      pose: a.pose ?? 'standing',
      gazeAt: a.gazeAt ?? FREE,
      leftHand: a.leftHand,
      rightHand: a.rightHand,
    }));
  const targets = new Set(actors.flatMap((a) => [a.gazeAt, a.leftHand, a.rightHand]));
  const props = scene.actors
    .filter((a) => a.kind !== 'character' && (a.tracked || targets.has(a.id)))
    .map((a) => ({ ...mark(a), state: a.state ?? '' }));
  return viewSchema.parse({
    sceneId: scene.id,
    sceneName: scene.title,
    camera,
    width,
    height,
    axis: scene.axis,
    side: axisSide(scene, camera),
    referenceSide: axisSide(scene, cameraList(scene)[0]),
    actors,
    props,
  });
}
export function cameraWarnings(scene: Stage3DScene, width?: number, height?: number): string[] {
  const v = stageView(scene, width, height),
    list: string[] = [];
  if (v.axis && v.side === 0) list.push('机位在轴线上，请确认是否有意使用中性机位');
  if (v.side * v.referenceSide < 0) list.push('机位越轴，人物的画面左右关系将反转');
  const shown = v.actors.filter((a) => a.visible);
  if (!shown.length && v.actors.length) list.push('人物均在画外，请确认是否拍摄道具特写');
  if (
    shown.some((a, i) =>
      shown.slice(i + 1).some((b) => Math.abs(a.x - b.x) < 0.1 && Math.abs(a.y - b.y) < 0.09),
    )
  )
    list.push('人物投影重叠，请检查遮挡');
  if (shown.some((a) => a.x < 0.08 || a.x > 0.92 || a.y < 0.08 || a.y > 0.92)) list.push('人脸靠近画幅边缘');
  return list;
}
export function stagePlan(snapshot: Stage3DSnapshot): BlockingPlan {
  if (!snapshot.view) throw new Error('旧快照没有机位数据，请在原片场重新拍摄一张');
  const v = snapshot.view;
  return {
    snapshotId: snapshot.id,
    snapshotPath: snapshot.assetRelPath,
    view: v,
    entry: v.actors.some((a) => a.visible) ? 'cut' : 'insert',
    beats: [
      {
        startSec: 0,
        speakerId: null,
        looks: Object.fromEntries(v.actors.map((a) => [a.id, a.gazeAt])),
        action: '',
      },
    ],
    props: v.props.map((p) => ({ id: p.id, name: p.name, start: p.state, end: p.state })),
    keyframePath: null,
  };
}

export function sameCamera(a: StageView, b: StageView) {
  const close = (left: number[], right: number[]) => left.every((n, i) => Math.abs(n - right[i]) < 1e-4);
  return (
    a.sceneId === b.sceneId &&
    a.camera.id === b.camera.id &&
    Math.abs(a.width / a.height - b.width / b.height) < 0.001 &&
    close(a.camera.pos, b.camera.pos) &&
    close(a.camera.target, b.camera.target) &&
    Math.abs(a.camera.fov - b.camera.fov) < 0.001
  );
}
export function screenLook(plan: BlockingPlan, actorId: string, targetId: string) {
  const actor = plan.view.actors.find((a) => a.id === actorId);
  if (!actor || targetId === FREE) return { label: '自由', direction: 0 };
  if (targetId === LENS) return { label: '镜头', direction: 0 };
  const target = [...plan.view.actors, ...plan.view.props].find((a) => a.id === targetId);
  if (!target) return { label: '对象缺失', direction: 0 };
  const delta = target.x - actor.x;
  const direction = Math.abs(delta) < 0.025 ? 0 : Math.sign(delta);
  return { label: target.name + (direction > 0 ? '（画右）' : direction < 0 ? '（画左）' : ''), direction };
}
export function blockingPrompt(plan: BlockingPlan): string {
  const { view } = plan;
  const visible = view.actors.filter((a) => a.visible).sort((a, b) => a.x - b.x);
  const roster = visible.map((a) => a.name + (a.pose === 'seated' ? '坐姿' : '站姿')).join('、');
  const lines = [
    `${plan.control?.moving?'按控制视频运动，':'固定'}${view.camera.name}机位，${visible.length ? '画面从左到右为' + roster : '道具特写，人物脸部在画外'}。保持座位、背景和画面轴线，不额外增加人物或手臂。`,
  ];
  const name = (key: string) => [...view.actors, ...view.props].find((o) => o.id === key)?.name;
  for (const beat of plan.beats) {
    const looks = visible.flatMap((a) => {
      const target = beat.looks[a.id] ?? a.gazeAt;
      return target === FREE ? [] : [a.name + '看向' + screenLook(plan, a.id, target).label];
    });
    const g = beat.gesture;
    const contact = g
      ? [name(g.actorId), handLabels[g.hand], gestureLabels[g.verb], name(g.targetId)].join('')
      : null;
    const listener = beat.listenerId ? name(beat.listenerId) + '听' : beat.speakerId ? '其他人听' : null;
    const directions = [
      beat.speakerId ? name(beat.speakerId) + '说话' : null,
      listener,
      ...looks,
      contact,
      beat.action,
    ].filter(Boolean);
    if (directions.length) lines.push(`从第${beat.startSec}秒起，${directions.join('，')}。`);
  }
  for (const a of visible) {
    const moves = plan.beats.filter((b) => b.gesture?.actorId === a.id).map((b) => b.gesture?.hand);
    if (!moves.includes('left') && !moves.includes('both') && a.leftHand && name(a.leftHand))
      lines.push(`${a.name}左手接触${name(a.leftHand)}。`);
    if (!moves.includes('right') && !moves.includes('both') && a.rightHand && name(a.rightHand))
      lines.push(`${a.name}右手接触${name(a.rightHand)}。`);
  }
  for (const p of plan.props)
    if (p.start || p.end)
      lines.push(
        [p.name, p.start, p.end && p.end !== p.start ? '最后' + p.end : ''].filter(Boolean).join('，') + '。',
      );
  return lines.join('\n');
}

/** One room, two seats and five cameras on the same side of the conversation axis. */
export function dialogueScene(
  sceneId: string,
  names = ['甲', '乙'],
  characters: (string | null)[] = [],
): Stage3DScene {
  const actors: Stage3DActor[] = [];
  const box = (id: string, name: string, pos: Vec3, scale: Vec3, color: string, state?: string) =>
    actors.push({
      id,
      name,
      kind: 'prop',
      pos,
      scale,
      color,
      rot: [0, 0, 0],
      ...(state !== undefined && { state, tracked: true }),
    });
  const actor = (id: string, target: string, side: number, index: number, color: string) => {
    const name = names[index] || '角色' + (index + 1);
    actors.push({
      id,
      name,
      kind: 'character',
      color,
      pos: [0.79 * side, 0, 0],
      rot: [0, (-side * Math.PI) / 2, 0],
      scale: [1, 1, 1],
      pose: 'seated',
      gazeAt: target,
      entityId: characters[index] ?? null,
    });
    box('seat-' + id, name + '的座位', [side * 0.84, 0.4, 0], [0.51, 0.064, 0.51], '#374854');
    box('back-' + id, name + '的椅背', [side * 1.06, 0.39, 0], [0.067, 0.61, 0.5], '#374854');
    box('post-' + id, '椅脚', [side * 0.86, 0, 0], [0.1, 0.4, 0.1], '#374854');
  };
  actor('actor-a', 'actor-b', -1, 0, '#218e9c');
  actor('actor-b', 'actor-a', 1, 1, '#d77945');
  box('floor', '地面', [0, -0.12, 0], [8, 0.12, 7], '#bcc1c4');
  box('desk', '谈话桌', [0, 0.68, 0], [1.04, 0.058, 1.74], '#d5af80');
  for (const side of [-1, 1]) {
    box('support-' + side, '桌腿', [0, 0, side * 0.74], [0.86, 0.68, 0.06], '#715741');
  }
  box('paper', '文件', [0, 0.74, -0.04], [0.3, 0.008, 0.21], '#fbf8f4', '桌中 · 未签字');
  box('pen', '黑笔', [-0.18, 0.74, 0.12], [0.018, 0.018, 0.15], '#181d27', '桌面左侧');
  box('folder', '文件夹', [0.26, 0.74, 0.44], [0.34, 0.018, 0.25], '#973f42', names[1] + '一侧');
  box('glass', '玻璃隔断', [0, 0, -2.1], [4.3, 4, 0.05], '#b0c6cb');
  for (const x of [-1.8, -0.8, 0.2, 1.2])
    box('frame-' + x, '隔断边框', [x, 0, -2.065], [0.034, 4, 0.046], '#40505a');
  box('door', '门', [-0.3, 0, -2.02], [0.93, 2.32, 0.05], '#a2bac4', '关');
  box('handle', '把手', [-0.66, 0.78, -1.98], [0.03, 0.38, 0.04], '#374854');
  box('slats', '木墙', [1.98, 0, -0.55], [0.05, 4, 3.4], '#9e765b');
  box('blinds', '百叶窗', [-1.98, 0, -0.55], [0.05, 4, 3.4], '#bdcdd2');
  for (let i = 0; i < 12; i++) {
    box('strip-' + i, '木饰条', [1.945, 0, -2 + i * 0.27], [0.029, 4, 0.24], '#d5a77e');
    box('shade-' + i, '百叶', [-1.946, 0.1 + i * 0.244, -0.55], [0.03, 0.012, 3.4], '#809ba1');
  }
  box('pot', '花盆', [1.5, 0, -0.92], [0.28, 0.5, 0.28], '#d7c8b4');
  box('plant', '绿植', [1.5, 0.5, -0.92], [0.39, 0.84, 0.37], '#568465');
  const cameras: CameraPreset[] = [
    { id: CAM_MAIN, name: '双人全景', pos: [2.46, 1.73, 3.16], target: [0.114, 0.934, 0], fov: 46 },
    {
      id: 'close-a',
      name: names[0] + '近景',
      pos: [1.44, 1.38, 1.33],
      target: [-0.655, 1.088, -0.05],
      fov: 30,
    },
    {
      id: 'close-b',
      name: names[1] + '近景',
      pos: [-1.44, 1.38, 1.33],
      target: [0.655, 1.088, -0.05],
      fov: 30,
    },
    { id: 'insert', name: '桌面特写', pos: [0.03, 1.96, 0.86], target: [0.022, 0.745, 0.035], fov: 61 },
    { id: 'plan', name: '俯视定位', pos: [0, 4.8, 0.14], target: [0, 0.68, 0], fov: 57 },
  ];
  return {
    schemaVersion: 1,
    id: sceneId,
    title: '隔桌对谈',
    actors,
    cameras,
    activeCameraId: CAM_MAIN,
    camera: copyCamera(cameras[0]),
    axis: ['actor-a', 'actor-b'],
    lights: [
      { id: 'key', kind: 'key', pos: [-3, 4, 3.3], intensity: 2.1, color: '#fefefe' },
      { id: 'fill', kind: 'fill', pos: [4, 2.9, 1.8], intensity: 1.86, color: '#fff2df' },
      { id: 'rim', kind: 'rim', pos: [0, 4, -3.7], intensity: 1.14, color: '#f5faff' },
    ],
    snapshots: [],
    updatedAt: new Date().toISOString(),
  };
}

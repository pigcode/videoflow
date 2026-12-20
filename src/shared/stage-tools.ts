import { uuidv7 } from './ids';
import {
  cameraList,
  currentCamera,
  dialogueScene,
  selectCamera,
  stageFrameSize,
  updateLiveCamera,
  type CameraPreset,
  type FilmAspect,
  type PerformancePose,
  type Stage3DActor,
  type Stage3DCamera,
  type Stage3DScene,
  type StageEnvironment,
  type StageJoints,
  type StageShape,
  type Vec3,
} from './staging';
export { eyeHeight } from './staging';
export const aspects: FilmAspect[] = ['16:9', '9:16', '1:1', '2.39:1'];
export const swatches = [
  '#22cce8',
  '#fb7185',
  '#f7b637',
  '#ab89f6',
  '#25cda0',
  '#fa913d',
  '#449cfa',
  '#ea71c7',
];
export const baseEnvironment: StageEnvironment = {
  light: 'studio',
  azimuth: 315,
  ambient: 0.82,
  grid: true,
  thirds: true,
};
export const baseDirector: Stage3DCamera = { pos: [4.27, 2.69, 4.62], target: [0, 0.88, 0], fov: 46 };
export const lenses = [16, 24, 35, 50, 85, 135];
export const lensAngle = (mm: number) => (Math.atan(12 / Math.max(1, mm)) * 360) / Math.PI;
export const lensMm = (angle: number) => 12 / Math.tan((angle * Math.PI) / 360);
export const uid = (prefix: string) => prefix + '-' + uuidv7().slice(-12);
export const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));
export const round = (n: number, precision = 4) => Number(n.toFixed(precision));
export function ratio(aspect: FilmAspect) {
  const [x, y] = aspect.split(':').map(Number);
  return x / y;
}
export function nearestRatio(w = 1280, h = 720) {
  return [...aspects].sort((a, b) => Math.abs(w / h - ratio(a)) - Math.abs(w / h - ratio(b)))[0];
}
export function frameFor(
  camera: Pick<CameraPreset, 'aspect'>,
  width?: number,
  height?: number,
  recording = false,
): [number, number] {
  const [w, h] = stageFrameSize(width, height);
  const r = camera.aspect ? ratio(camera.aspect) : w / h;
  if (!recording && Math.abs(r - w / h) < 0.0001) return [w, h];
  const long = recording ? (r === 1 ? 1024 : 1280) : Math.max(w, h);
  const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);
  return r >= 1 ? [even(long), even(long / r)] : [even(long * r), even(long)];
}
export function chooseAspect(scene: Stage3DScene, aspect: FilmAspect) {
  const active = currentCamera(scene);
  return { ...scene, cameras: cameraList(scene).map((c) => (c.id === active.id ? { ...c, aspect } : c)) };
}
export function setPin(scene: Stage3DScene, id: string, patch: Partial<CameraPreset>): Stage3DScene {
  const saved = updateLiveCamera(scene, scene.camera);
  const cams = cameraList(saved).map((c) => (c.id === id ? { ...c, ...patch, id } : c));
  const active = cams.find((c) => c.id === saved.activeCameraId)!;
  return { ...saved, cameras: cams, camera: { pos: active.pos, target: active.target, fov: active.fov } };
}
export function splitAction(scene: Stage3DScene) {
  const cameras = cameraList(scene);
  const a = cameras.find((n) => n.id === scene.move?.first) ?? cameras[0];
  const b =
    cameras.find((n) => n.id === scene.move?.last && n.id !== a.id) ??
    cameras.find((n) => n.id !== a.id) ??
    a;
  return { a, b, seconds: scene.move?.seconds ?? 3 };
}
// Follow the eased line segment for a dolly. Opposite cameras looking at a
// common point need an arc instead of passing through the subject.
export function moveAt(a: Stage3DCamera, b: Stage3DCamera, progress: number): Stage3DCamera {
  const u = clamp(progress, 0, 1),
    t = u * u * (3 - 2 * u);
  const tween = (x: number, y: number) => x * (1 - t) + y * t;
  const mix = (x: Vec3, y: Vec3): Vec3 => [tween(x[0], y[0]), tween(x[1], y[1]), tween(x[2], y[2])];
  const target = mix(a.target, b.target),
    pos = mix(a.pos, b.pos);
  const vector = (cam: Stage3DCamera) => cam.pos.map((v, i) => v - cam.target[i]);
  const va = vector(a),
    vb = vector(b);
  const alignment =
    va.reduce((n, x, i) => n + x * vb[i], 0) / Math.max(0.000001, Math.hypot(...va) * Math.hypot(...vb));
  if (alignment < -0.6 && u > 0 && u < 1) {
    const dist = Math.min(Math.hypot(...va), Math.hypot(...vb)) * Math.sin(t * Math.PI);
    const len = Math.hypot(va[0], va[2]);
    pos[0] += len > 1e-4 ? (-va[2] / len) * dist : dist;
    pos[2] += len > 1e-4 ? (va[0] / len) * dist : 0;
  }
  return { pos, target, fov: tween(a.fov, b.fov) };
}
export const poseLabels: Record<PerformancePose, string> = {
  stand: '站立',
  walk: '行走',
  run: '奔跑',
  sit: '坐姿',
  talk: '对话',
  fight: '动作',
  crouch: '蹲伏',
  point: '指引',
};
export const poseNames = Object.keys(poseLabels) as PerformancePose[];
export const jointControls: [keyof StageJoints, string, number, number][] = [
  ['neckYaw', '头部左右', -85, 85],
  ['nod', '头部俯仰', -60, 60],
  ['lean', '躯干前倾', -45, 85],
  ['armL', '左臂抬起', -80, 175],
  ['armR', '右臂抬起', -80, 175],
  ['elbowL', '左肘弯曲', 0, 150],
  ['elbowR', '右肘弯曲', 0, 150],
  ['hipL', '左腿摆动', -85, 125],
  ['hipR', '右腿摆动', -85, 125],
];
export const poseOf = (actor: Stage3DActor) =>
  actor.performance ?? (actor.pose === 'seated' ? 'sit' : 'stand');
export function articulation(pose: PerformancePose): StageJoints {
  const base = { neckYaw: 0, nod: 0, lean: 0, armL: -5, armR: -5, elbowL: 12, elbowR: 12, hipL: 0, hipR: 0 };
  switch (pose) {
    case 'talk':
      return { ...base, lean: 4, nod: -3, armL: 9, elbowL: 69, armR: -9, elbowR: 21 };
    case 'walk':
      return { ...base, lean: 6, armL: -28, armR: 22, elbowR: 29, hipL: 29, hipR: -22 };
    case 'run':
      return {
        ...base,
        lean: 22,
        armL: 41,
        elbowL: 86,
        armR: -61,
        elbowR: 65,
        hipL: -21,
        hipR: 65,
        nod: -14,
      };
    case 'sit':
      return { ...base, lean: 6, nod: -5, hipL: 90, hipR: 90, armL: 15, armR: 18, elbowL: 73, elbowR: 64 };
    case 'crouch':
      return { ...base, lean: 32, nod: -29, hipL: 95, hipR: 71, armL: 40, elbowL: 57, armR: -17, elbowR: 62 };
    case 'fight':
      return {
        ...base,
        lean: 15,
        nod: -13,
        armL: 33,
        armR: 1,
        elbowL: 100,
        elbowR: 127,
        hipL: 43,
        hipR: -12,
      };
    case 'point':
      return { ...base, armR: 84, elbowR: 5, neckYaw: -9, armL: -12, elbowL: 18 };
    default:
      return base;
  }
}
export function posePatch(performance: PerformancePose): Partial<Stage3DActor> {
  return {
    performance,
    pose: performance === 'sit' ? 'seated' : 'standing',
    joints: articulation(performance),
    leftHand: null,
    rightHand: null,
  };
}
type Primitive = Exclude<StageShape, 'model' | 'airlock' | 'street' | 'pavilion' | 'pedestal'>;
export const propLabels: Record<Primitive, string> = {
  box: '立方体',
  tube: '圆柱体',
  ball: '球体',
  wall: '墙体',
  floor: '地板',
  desk: '桌子',
  chair: '椅子',
  column: '立柱',
  steps: '阶梯',
  arch: '拱门',
};
export const propTypes = Object.keys(propLabels) as Primitive[];
export function makeProp(kind: StageShape, patch: Partial<Stage3DActor> = {}): Stage3DActor {
  return {
    id: uid('prop'),
    kind: 'prop',
    shape: kind,
    name: propLabels[kind as Primitive] ?? '模型',
    color:
      kind === 'model' ? '#ffffff' : kind === 'desk' ? '#998572' : kind === 'floor' ? '#354057' : '#74839c',
    pos: [0, 0, 0],
    rot: [0, 0, 0],
    scale: [1, 1, 1],
    ...patch,
  };
}
export function dropObject(s: Stage3DScene, id: string): Stage3DScene {
  return {
    ...s,
    axis: s.axis?.includes(id) ? undefined : s.axis,
    actors: s.actors
      .filter((a) => a.id !== id)
      .map((a) => ({
        ...a,
        ...(a.gazeAt === id ? { gazeAt: null } : {}),
        ...(a.leftHand === id ? { leftHand: null } : {}),
        ...(a.rightHand === id ? { rightHand: null } : {}),
      })),
  };
}
export type CastMember = { name: string; id?: string };
export function appendActor(scene: Stage3DScene, person?: CastMember): Stage3DScene {
  const cast = scene.actors.filter((a) => a.kind === 'character');
  if (cast.length >= 8) throw new Error('每个片场最多支持 8 名站位角色');
  const slots: Vec3[] = [];
  for (const z of [0, -1.25, 1.1]) for (const x of [-0.87, 0.87, 0, 1.83, -1.83]) slots.push([x, 0, z]);
  const pos = slots.find((p) => cast.every((q) => Math.hypot(p[0] - q.pos[0], p[2] - q.pos[2]) > 0.79)) ?? [
    0, 0, 2.4,
  ];
  const n = cast.length;
  const player: Stage3DActor = {
    id: uid('player'),
    name: person?.name ?? '角色 ' + String.fromCharCode(65 + n),
    kind: 'character',
    color: swatches[n],
    pos,
    rot: [0, pos[0] < 0 ? 0.49 : -0.49, 0],
    scale: [1, 1, 1],
    entityId: person?.id ?? null,
    ...posePatch('stand'),
  };
  return { ...scene, actors: [...scene.actors, player] };
}

export type Formation = 'dialogue' | 'pursuit' | 'duel' | 'circle';
export type SetTemplate = 'station' | 'alley' | 'garden' | 'room' | 'exhibit';
export const sets: Record<SetTemplate, string> = {
  station: '科幻舱门',
  alley: '赛博街巷',
  garden: '古风亭台',
  room: '室内分镜房',
  exhibit: '悬疑道具台',
};
export function withFormation(scene: Stage3DScene, id: Formation): Stage3DScene {
  let s = scene;
  const n = id === 'circle' ? 3 : 2;
  while (s.actors.filter((a) => a.kind === 'character').length < n) s = appendActor(s);
  const cast = s.actors.filter((a) => a.kind === 'character');
  const coords: Record<Formation, Array<[number, number, number, PerformancePose]>> = {
    dialogue: [
      [-0.83, 0.28, 0.65, 'talk'],
      [0.87, -0.3, -1.76, 'stand'],
    ],
    duel: [
      [-1.15, 0.02, 1.52, 'fight'],
      [1.15, 0.02, -1.54, 'fight'],
    ],
    pursuit: [
      [-0.62, -0.95, 0.35, 'run'],
      [0.62, 0.97, 0.35, 'run'],
    ],
    circle: [
      [-1.12, 0.42, 1.73, 'point'],
      [1.12, 0.45, -1.76, 'talk'],
      [0, -0.71, 0.2, 'stand'],
    ],
  };
  const actors = s.actors.map((a) => {
    const i = cast.indexOf(a);
    if (i < 0 || i >= n) return a;
    const [x, z, yaw, pose] = coords[id][i];
    return {
      ...a,
      ...posePatch(pose),
      hidden: false,
      rot: [0, yaw, 0] as Vec3,
      pos: [x, 0, z] as Vec3,
      gazeAt: id === 'pursuit' ? null : cast[(i + 1) % n].id,
    };
  });
  return { ...s, actors, axis: [cast[0].id, cast[1].id] };
}
function lens(
  id: string,
  name: string,
  pos: Vec3,
  target: Vec3,
  mm: number,
  aspect: FilmAspect,
): CameraPreset {
  return { id, name, pos, target, fov: lensAngle(mm), aspect };
}
export function starterStage(id: string, aspect: FilmAspect = '16:9', cast: CastMember[] = []): Stage3DScene {
  const vertical = aspect === '9:16';
  const cameras = [
    lens('wide', 'Cam 1 全景', [2.05, 1.9, vertical ? 6.9 : 4.85], [0, 0.88, 0], vertical ? 24 : 30, aspect),
    lens('ots', 'Cam 2 过肩', [-1.72, 1.62, 1.17], [0.65, 1.25, -0.22], 48, aspect),
    lens('low', 'Cam 3 低仰拍', [-0.68, 0.51, vertical ? 5.1 : 2.66], [0, 1.03, -0.12], 21, aspect),
    lens('high', 'Cam 4 俯拍', [0.1, vertical ? 6.75 : 4.55, 1.26], [0, 0.62, 0], 27, aspect),
  ];
  const empty: Stage3DScene = {
    schemaVersion: 1,
    id,
    title: '虚拟片场',
    actors: [],
    lights: [
      { id: 'sun', kind: 'key', pos: [-3, 6, 4], intensity: 2.4, color: '#fff6ee' },
      { id: 'sky', kind: 'fill', pos: [4, 2, 4], intensity: 1.1, color: '#d8e9ff' },
      { id: 'outline', kind: 'rim', pos: [0.3, 3, -4], intensity: 1.4, color: '#cee5ff' },
    ],
    camera: cameras[0],
    activeCameraId: cameras[0].id,
    cameras,
    director: structuredClone(baseDirector),
    environment: { ...baseEnvironment },
    snapshots: [],
    updatedAt: new Date().toISOString(),
  };
  const s = withFormation(appendActor(appendActor(empty, cast[0]), cast[1]), 'dialogue');
  return s;
}
export function decor(kind: SetTemplate): Stage3DActor[] {
  const floor = makeProp('floor', { name: '片场地面' });
  const prop = (
    shape: StageShape,
    name: string,
    pos: Vec3,
    color: string,
    rot = 0,
    scale: Vec3 = [1, 1, 1],
  ) => makeProp(shape, { name, pos, color, scale, rot: [0, rot, 0] });
  switch (kind) {
    case 'station':
      return [
        prop('airlock', '气闸与舱壁', [0, 0, -1.85], '#53617e'),
        prop('box', '左侧设备箱', [-2.09, 0, -0.72], '#495977', 0.12, [0.74, 0.75, 0.72]),
        prop('box', '右侧设备箱', [2.23, 0, -1.1], '#8b9bb5', -0.16, [0.76, 0.98, 0.68]),
        prop('box', '仪器箱', [-2.51, 0, 0.26], '#94a3bc', 0, [0.68, 0.52, 0.54]),
      ];
    case 'alley':
      return [
        prop('street', '雨巷与霓虹灯', [0, 0, -2.35], '#303951'),
        prop('tube', '路障', [-1.87, 0, 1.62], '#dd7242', 0, [0.3, 0.75, 0.3]),
        prop('box', '货箱', [2.12, 0, -0.84], '#474758', -0.2, [0.76, 0.79, 0.88]),
      ];
    case 'garden':
      return [
        prop('pavilion', '重檐亭台', [0, 0, -0.22], '#9e4334'),
        prop('steps', '石阶', [0, -0.64, 2.58], '#928d80', 0, [1.8, 0.7, 1]),
      ];
    case 'exhibit':
      return [
        floor,
        prop('pedestal', '陈列台', [0, 0, -0.26], '#5c6271'),
        prop('wall', '幕墙', [0, 0, -2.6], '#202534'),
        prop('ball', '展示品', [0, 1.12, -0.26], '#e0b469', 0, [0.56, 0.56, 0.56]),
      ];
    case 'room':
      return [
        floor,
        prop('wall', '背景墙', [0, 0, -2.8], '#9198a0'),
        prop('desk', '长桌', [0, 0, 0], '#a97b54', Math.PI / 2),
        prop('chair', '左椅', [-0.86, 0, 0], '#4b5563', Math.PI / 2),
        prop('chair', '右椅', [0.86, 0, 0], '#4b5563', -Math.PI / 2),
      ];
  }
}
export function installSet(scene: Stage3DScene, kind: SetTemplate): Stage3DScene {
  const cast = scene.actors.filter((a) => a.kind === 'character');
  const clean = cast.map((a) => ({
    ...a,
    leftHand: null,
    rightHand: null,
    gazeAt: a.gazeAt?.startsWith('$') || cast.some((b) => b.id === a.gazeAt) ? a.gazeAt : null,
  }));
  const environment = { ...baseEnvironment, ...scene.environment };
  if (kind === 'alley') environment.light = 'neon';
  if (kind === 'garden') environment.light = 'sunset';
  return {
    ...scene,
    environment,
    actors: [...clean, ...decor(kind)],
    director: { pos: [0.26, 2.38, 6.72], target: [0, 0.78, 0], fov: 44 },
  };
}
export function stageFromText(
  source: Stage3DScene,
  description: string,
  people: CastMember[] = [],
): Stage3DScene {
  const text = description.trim();
  if (!text) throw new Error('请输入场景和站位描述');
  const ratioHint: FilmAspect | undefined = /竖(屏|版)|9\s*[:：]\s*16|portrait/i.test(text)
    ? '9:16'
    : /宽银幕|2\.39/.test(text)
      ? '2.39:1'
      : /正方|1[:：]1/.test(text)
        ? '1:1'
        : /横(版|屏)|16[:：]9|landscape/i.test(text)
          ? '16:9'
          : undefined;
  const aspect = ratioHint ?? currentCamera(source).aspect ?? '16:9';
  const n = /单人|独自|一人|solo|single/i.test(text) ? 1 : /[三3]人|围合|trio|three/i.test(text) ? 3 : 2;
  const family: SetTemplate = /气闸|轨道站|舱|飞船|太空|科幻|实验室|space|sci[ -]?fi|airlock/i.test(text)
    ? 'station'
    : /霓虹|街|巷|赛博|雨夜|cyber|alley|neon/i.test(text)
      ? 'alley'
      : /亭|古风|江湖|庭院|宫殿|武侠|garden|pavilion/i.test(text)
        ? 'garden'
        : /悬疑|展示台|展厅|静物|展品|pedestal/i.test(text)
          ? 'exhibit'
          : 'room';
  const formation: Formation = /追|奔跑|逃|chase|run/i.test(text)
    ? 'pursuit'
    : n === 3
      ? 'circle'
      : /对峙|打斗|交锋|决斗|fight|standoff/i.test(text)
        ? 'duel'
        : 'dialogue';
  const roster = source.actors.filter((a) => a.kind === 'character');
  const named = people
    .filter((p) => text.includes(p.name))
    .sort((a, b) => text.indexOf(a.name) - text.indexOf(b.name));
  const cast: CastMember[] = [];
  for (const p of [
    ...named,
    ...roster.map((a) => ({ name: a.name, id: a.entityId ?? undefined })),
    ...people,
  ]) {
    if (cast.length >= Math.max(2, n)) break;
    if (!cast.some((a) => (p.id ? a.id === p.id : a.name === p.name))) cast.push(p);
  }
  while (cast.length < Math.max(2, n)) cast.push({ name: '角色 ' + String.fromCharCode(65 + cast.length) });
  let s = starterStage(source.id, aspect, cast);
  if (n === 3) s = appendActor(s, cast[2]);
  s = installSet(withFormation(s, formation), family);
  const seated =
    family === 'room' &&
    n === 2 &&
    formation === 'dialogue' &&
    /坐|隔桌|谈判|会议|咖啡|办公|办公室|桌|desk|cafe/i.test(text);
  if (seated) {
    const setup = dialogueScene(
      s.id,
      cast.map((p) => p.name),
      cast.map((p) => p.id ?? null),
    );
    s = {
      ...setup,
      cameras: setup.cameras?.map((c) => ({ ...c, aspect })),
      environment: { ...baseEnvironment },
      director: { pos: [1.15, 2.18, 4.34], target: [0, 0.94, 0], fov: 46 },
    };
  } else if (n === 1) {
    const role = s.actors.find((a) => a.kind === 'character')!;
    s = {
      ...s,
      axis: undefined,
      actors: [
        {
          ...role,
          pos: [0, 0, family === 'exhibit' ? 1 : 0],
          rot: [0, 0, 0],
          gazeAt: null,
          ...posePatch('stand'),
        },
        ...s.actors.filter((a) => a.kind !== 'character'),
      ],
    };
  }
  const players = s.actors.filter((a) => a.kind === 'character');
  const previous = players.map((a) =>
    roster.find((o) => (a.entityId ? o.entityId === a.entityId : o.name === a.name)),
  );
  const colors = new Set(previous.map((p) => p?.color));
  const mapping = new Map(players.map((a, i) => [a.id, previous[i]?.id ?? uid('player')]));
  if (s.axis) s.axis = [mapping.get(s.axis[0])!, mapping.get(s.axis[1])!];
  for (const [i, a] of players.entries()) {
    a.id = mapping.get(a.id)!;
    if (a.gazeAt) a.gazeAt = mapping.get(a.gazeAt) ?? a.gazeAt;
    a.color = previous[i]?.color ?? swatches.find((c) => !colors.has(c)) ?? a.color;
    colors.add(a.color);
    if (/蹲|潜伏|crouch/i.test(text)) Object.assign(a, posePatch('crouch'));
    if (!i && /指向|指引|指挥|point/i.test(text)) Object.assign(a, posePatch('point'));
    if (/步行|行走|walking/i.test(text)) Object.assign(a, posePatch('walk'));
  }
  if (!seated) {
    const slots = cameraList(s);
    const focus = players[0];
    slots[3] = lens(
      'close',
      'Cam 4 特写',
      [focus.pos[0] + 2.54, 1.48, focus.pos[2] + 1.27],
      [focus.pos[0], focus.pose === 'seated' ? 1.13 : 1.37, focus.pos[2]],
      73,
      aspect,
    );
    if (/俯拍|俯视|顶视|top.?down/i.test(text))
      slots[2] = lens('top', 'Cam 3 俯拍', [0, aspect === '9:16' ? 6.8 : 5, 0.28], [0, 0.3, 0], 23, aspect);
    s = selectCamera(
      s,
      /俯拍|俯视|顶视|仰拍|低机位|低仰|low.angle|top.?down/i.test(text)
        ? slots[2].id
        : /特写|近景|close.?up/i.test(text)
          ? slots[3].id
          : /过肩|正反打|ots/i.test(text)
            ? slots[1].id
            : slots[0].id,
    );
  }
  const light = /落日|夕阳|黄昏|晚霞|sunset|golden/i.test(text)
    ? 'sunset'
    : /赛博|霓虹|夜|neon|night/i.test(text)
      ? 'neon'
      : /白天|棚拍|日光|daylight|studio/i.test(text)
        ? 'studio'
        : s.environment!.light;
  return {
    ...s,
    environment: { ...s.environment!, light },
    title: source.title,
    description: text,
    snapshots: source.snapshots,
  };
}

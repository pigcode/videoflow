import { type Stage3DScene, type CameraPreset, type Stage3DActor, type Vec3, sceneSchema } from '../staging';
import { type Cue, type Score, scoreSchema } from '../acting/types';
import { castAt, mix3 } from '../acting/step';
import { type FrozenFloor, type Visit } from './types';
import {
  fixtureActors,
  plot,
  costume,
  chairAt,
  deskId,
  roleId,
  normYaw,
  roundM,
  dist,
  surveyCamera,
} from './floor';
import { barriers, clearance, visitRoute } from './routes';

const aim = (p: Vec3, to: Vec3) => normYaw(Math.atan2(to[0] - p[0], to[2] - p[2]));
const camera = (id: string, name: string, pos: Vec3, target: Vec3, fov: number): CameraPreset => ({
  id,
  name,
  pos,
  target,
  fov,
});
const face = (p: Vec3, h: number): Vec3 => [p[0], h, p[2]];
function corridorCameras(f: FrozenFloor) {
  const { survey: s } = f,
    g = plot(s);
  const front = surveyCamera(f, f.photos.length ? f.photos[0].width / f.photos[0].height : 16 / 9);
  const x = -s.length / 2 + 0.22;
  return [
    { id: 'reference', name: '主图 · 通道', ...front },
    camera('counter', '通道 · 回望', [s.length / 2 - 0.24, 1.55, g.center], [0, 1.15, g.center], 44),
    camera(
      'window-row',
      '靠窗排',
      [x, 1.52, g.center + 0.5 * g.sign],
      [-s.length * 0.17, 1.15, g.window],
      43,
    ),
    camera(
      'inside-row',
      '内侧排',
      [x, 1.55, g.center - 0.55 * g.sign],
      [-s.length * 0.17, 1.06, g.inside],
      43,
    ),
    camera('roof', '整层 · 俯视', [0, Math.max(s.length * 0.714, s.depth * 1.355), 0.001], [0, 0, 0], 49),
  ];
}
export function stageForFloor(f: FrozenFloor, id: string, roles?: string[]): Stage3DScene {
  const s = f.survey,
    cameras = corridorCameras(f);
  const ordered = roles ?? f.seats.filter((a) => a.owner).map((a) => a.id);
  const actors = ordered.map((code, i): Stage3DActor => {
    const seat = f.seats.find((a) => a.id === code);
    if (!seat?.owner) throw Error('请选择已绑定角色的工位 ' + code);
    return {
      id: roleId(code),
      name: seat.owner,
      pos: chairAt(seat),
      rot: [0, seat.yaw, 0],
      scale: [1, 1, 1],
      color: ['#21627a', '#c65d3a', '#458e69', '#906bbb', '#b68b3b'][i % 5],
      kind: 'character',
      pose: 'seated',
      seatId: code,
      wardrobe: seat.wardrobe ?? costume(seat),
      entityId: seat.entityId,
      gazeAt: deskId(code),
    };
  });
  const ref = cameras[0];
  return sceneSchema.parse({
    id,
    schemaVersion: 1,
    title: s.title + ' · V' + f.version,
    actors: [...actors, ...fixtureActors(f)],
    space: { floor: f },
    camera: ref,
    cameras,
    activeCameraId: ref.id,
    director: { pos: [-s.length * 0.4, s.depth * 0.99, s.depth * 0.79], target: [0, 0.1, 0], fov: 48 },
    lights: [
      { id: 'light-key', kind: 'key', pos: [-4, 6, -6], intensity: 1.42, color: '#fff8ed' },
      { id: 'light-fill', kind: 'fill', pos: [6, 5, 4], intensity: 0.68, color: '#d6e8f5' },
    ],
    environment: {
      light: 'studio',
      ambient: 1.35,
      azimuth: s.window === 'left' ? 208 : 326,
      grid: false,
      thirds: false,
      hideCameras: true,
    },
    snapshots: [],
    updatedAt: new Date().toISOString(),
    description: f.description.slice(0, 4000),
  });
}
export function spaceTake(
  f: FrozenFloor,
  v: Visit,
  script: string,
  seconds: number,
  sceneId: string,
  performanceId: string,
  agent: string,
  model: string,
) {
  if (v.from === v.to || ![v.from, v.to].includes(v.speaker))
    throw Error('到访与留守席位必须不同，说话人须在场');
  const scene = stageForFloor(f, sceneId, [v.from, v.to]);
  const [a, b] = scene.actors;
  const from = f.seats.find((s) => s.id === v.from)!,
    to = f.seats.find((s) => s.id === v.to)!;
  const route = visitRoute(f, from, to, v.approach);
  const dest = route.at(-1)!,
    axis = aim(dest, b.pos),
    opposite = aim(b.pos, dest);
  const G = plot(f.survey);
  const stage: Stage3DScene = {
    ...scene,
    axis: [a.id, b.id],
    title: from.owner + ' 到 ' + to.owner + ' · ' + f.survey.title,
    space: { floor: f, visit: v, route, director: agent, model },
  };
  const actions: Cue[] = [];
  const cue = (
    person: Stage3DActor,
    kind: Cue['kind'],
    start: number,
    end: number,
    data: Partial<Cue> = {},
  ) => {
    if (end - start < 0.012) return;
    actions.push({ actorId: person.id, kind, start: roundM(start), duration: roundM(end - start), ...data });
  };
  const t = seconds,
    leave = Math.max(1.12, t * v.leave),
    riseAt = Math.max(0.42, leave - 0.95);
  const lengths = route.slice(2).map((p, i) => dist(route[i + 1], p)),
    total = lengths.reduce((a, b) => a + b, 0);
  const arrive = Math.max(t * v.arrive, leave + total / 1.29 + 0.52);
  if (arrive > t * 0.71)
    throw Error(
      '走位长约 ' +
        total.toFixed(1) +
        ' 米，请把本段时长调至 ' +
        Math.ceil((total / 1.2 + 1.6) / (0.7 - v.leave)) +
        ' 秒以上再排演。',
    );
  const reverse = Math.max(arrive + 0.93, t * v.reverse);
  cue(a, 'pivot', riseAt * 0.1, riseAt, { yaw: aim(route[0], route[1]) });
  cue(a, 'gaze', 0.03, riseAt * 0.82, { targetId: b.id });
  cue(a, 'rise', riseAt, leave, { to: route[1] });
  let cursor = leave;
  for (let i = 0; i < lengths.length; i++) {
    const finish = cursor + ((arrive - 0.4 - leave) * lengths[i]) / total;
    cue(a, 'move', cursor, finish, { to: route[i + 2] });
    cursor = finish;
  }
  cue(a, 'pivot', arrive - 0.39, arrive + 0.05, { yaw: axis });
  cue(b, 'gaze', Math.max(leave, arrive - 1.42), arrive - 0.58, { targetId: a.id });
  cue(b, 'pivot', Math.max(leave, arrive - 1.45), arrive - 0.34, { yaw: opposite });
  cue(b, 'nod', arrive - 0.24, arrive + 0.29, { value: 6 });
  const hostFirst = v.speaker === v.to;
  const first = hostFirst ? b : a,
    last = hostFirst ? a : b;
  cue(first, 'speak', arrive + 0.07, reverse - 0.04, { note: hostFirst ? v.hostLine : v.visitorLine });
  cue(last, 'speak', reverse + 0.07, t - 0.42, { note: hostFirst ? v.visitorLine : v.hostLine });
  const pointAt = hostFirst ? reverse : arrive;
  if (v.gesture !== 'none') {
    const end = Math.min(t - 0.7, pointAt + 1.64);
    cue(a, 'point', pointAt + 0.1, Math.min(end, pointAt + 0.62), {
      targetId: deskId(to.id),
      hand: v.gesture,
    });
    cue(a, 'gaze', pointAt + 0.02, pointAt + 0.31, { targetId: deskId(to.id) });
    cue(a, 'gaze', pointAt + 0.72, pointAt + 1.04, { targetId: b.id });
    cue(a, 'relax', end, end + 0.42, { hand: v.gesture });
  }
  cue(a, 'lean', arrive - 0.17, arrive + 0.28, { value: 6 });
  cue(a, 'lean', t - 0.9, t - 0.34, { value: 0 });
  cue(last, 'nod', reverse + 0.06, reverse + 0.53, { value: 5 });
  const dx = (b.pos[0] - dest[0]) / dist(dest, b.pos),
    dz = (b.pos[2] - dest[2]) / dist(dest, b.pos);
  const orientation = dz > 0 ? -1 : 1;
  const nx = dz * orientation,
    nz = -dx * orientation;
  const mid = mix3(dest, b.pos, 0.5);
  const vantage = (p: Vec3, normal: number, along: number, h: number): Vec3 => [
    p[0] + nx * normal + along * dx,
    h,
    p[2] + nz * normal + along * dz,
  ];
  const establish = camera(
    'wide',
    '01 · 工位关系',
    [-f.survey.length / 2 - 1.02, 1.63, G.center],
    [Math.max(a.pos[0], b.pos[0]) + 2.4, 1.05, G.center],
    47,
  );
  const walk = camera('walk', '02 · 沿过道跟拍', vantage(route[1], 3.3, 0, 1.53), face(route[1], 1.05), 44);
  const pairPosition: Vec3 =
    Math.abs(dz) > 0.38 ? [mid[0] - 3.02, 1.62, mid[2] + 0.18 * G.sign] : vantage(mid, 2.85, 0.06, 1.56);
  const pairing = camera('pair', '03 · 停在工位外', pairPosition, face(mid, 1.12), 40);
  const host = camera('host', '04 · 留守人反打', vantage(dest, 0.83, -0.86, 1.48), face(b.pos, 1.19), 34);
  const visitor = camera(
    'visitor',
    '05 · 来访人反应',
    vantage(b.pos, 0.84, 0.36, 1.24),
    face(dest, 1.49),
    38,
  );
  const cams = [establish, walk, pairing, host, visitor];
  const cuts = [
    { start: 0, cameraId: 'wide' },
    { start: roundM(leave), cameraId: 'walk' },
    { start: roundM(arrive - 0.3), cameraId: 'pair' },
    { start: roundM(reverse), cameraId: hostFirst ? 'visitor' : 'host' },
    { start: roundM(t - 0.73), cameraId: hostFirst ? 'host' : 'visitor' },
  ];
  const score: Score = scoreSchema.parse({
    id: performanceId,
    script,
    seconds,
    actions: actions.sort((a, b) => a.start - b.start),
    cuts,
    style: 'clay',
    origin: 'assistant',
  });
  stage.performance = score;
  stage.cameras = [...cams, ...(scene.cameras ?? [])];
  stage.activeCameraId = 'wide';
  stage.camera = establish;
  return sceneSchema.parse(stage);
}

export function auditWalk(scene: Stage3DScene, score: Score) {
  const space = scene.space;
  if (!space) return null;
  const blocks = barriers(space.floor),
    people = scene.actors.filter((a) => a.kind === 'character' && !a.hidden);
  let distance = 0,
    minMargin = Infinity,
    frame = -1,
    reason = '',
    maxHostOffset = 0;
  const travel = space.visit?.from,
    host = space.visit?.to;
  const previous = new Map<string, Vec3>();
  const frames = Math.ceil(score.seconds * 24);
  for (let i = 0; i <= frames; i++) {
    const t = i / 24,
      positions = people.map((actor) => castAt(scene, score, actor, t));
    positions.forEach(({ pos }, n) => {
      const actor = people[n],
        prior = previous.get(actor.id);
      if (actor.seatId === travel && prior) distance += dist(pos, prior);
      if (actor.seatId === host) maxHostOffset = Math.max(maxHostOffset, dist(pos, actor.pos));
      const own =
        actor.seatId && (dist(pos, actor.pos) < 0.64 || actor.seatId === host)
          ? 'chair-' + actor.seatId
          : undefined;
      const { label, margin } = clearance(space.floor, blocks, pos, own);
      minMargin = Math.min(minMargin, margin);
      if (frame < 0 && margin < -0.001) {
        frame = i;
        reason = actor.name + ' 与 ' + label + ' 的安全范围重叠';
      }
      for (let j = 0; j < n; j++)
        if (frame < 0 && dist(pos, positions[j].pos) < 0.57) {
          frame = i;
          reason = '两名角色走位重叠';
        }
      previous.set(actor.id, pos);
    });
  }
  if (frame < 0 && maxHostOffset > 0.005) {
    frame = 0;
    reason = '留守人离开了锁定的工位';
  }
  return {
    frames,
    meters: roundM(distance),
    minMargin: roundM(minMargin),
    frame,
    reason,
    maxHostOffset: roundM(maxHostOffset),
  };
}

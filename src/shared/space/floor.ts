import type { StoryEntity } from '../studio-types';
import type { Stage3DActor, Stage3DCamera, Vec3 } from '../staging';
import type { FloorDraft, Survey, SpaceFixture, Seat, Fixture } from './types';
import { Vector3, PerspectiveCamera } from 'three';

export const roundM = (v: number) => Math.round(v * 1000) / 1000;
const pi = Math.PI;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
export const normYaw = (v: number) => Math.atan2(Math.sin(v), Math.cos(v));
export const dist = (a: Vec3, b: Vec3) => Math.hypot(b[0] - a[0], b[2] - a[2]);
export const point = (x: number, z: number): Vec3 => [roundM(x), 0, roundM(z)];
export const local = (s: { x: number; z: number; yaw: number }, x: number, z: number) =>
  point(s.x + x * Math.cos(s.yaw) + z * Math.sin(s.yaw), s.z + z * Math.cos(s.yaw) - x * Math.sin(s.yaw));
export const chairAt = (s: Seat) => local(s, 0, -s.d / 2 - 0.46);
export const chairId = (s: string) => 'chair-' + s;
export const deskId = (s: string) => 'table-' + s;
export const roleId = (s: string) => 'cast-' + s;
function code(prefix: string, n: number) {
  return prefix + String(n + 1).padStart(2, '0');
}
export function plot(s: Survey) {
  const sign = s.window === 'left' ? 1 : -1;
  const z = (near: number) => roundM((near - s.depth / 2) * sign);
  const left = 0.44 + s.deskDepth / 2;
  const seat = left + s.deskDepth / 2 + 0.46;
  const right = seat + 0.72 + s.aisle + 0.46 + s.deskDepth / 2;
  const center = seat + 0.36 + s.aisle / 2;
  const division = right + s.deskDepth / 2 + 1.12;
  return {
    sign,
    z,
    window: z(left),
    inside: z(right),
    center: z(center),
    division: z(division),
    roomDepth: s.depth - division,
  };
}
export function roomsOf(s: Survey) {
  const g = plot(s),
    total = s.rooms.reduce((n, r) => n + r.weight, 0);
  let x = -s.length / 2;
  return s.rooms.map((r, i) => {
    const w = roundM((s.length * r.weight) / total);
    const left = x;
    x += w;
    const door = s.marks.find(
      (m) =>
        m.kind === 'door' &&
        m.side === 'inside' &&
        m.along * s.length - s.length / 2 >= left &&
        m.along * s.length - s.length / 2 < x,
    );
    return {
      ...r,
      id: code('R', i),
      left: roundM(left),
      x: roundM(left + w / 2),
      z: roundM(g.division + (g.sign * g.roomDepth) / 2),
      w,
      d: g.roomDepth,
      door: roundM(clamp(door ? door.along * s.length - s.length / 2 : left + 0.72, left + 0.62, x - 0.62)),
    };
  });
}
export function costume(s: Seat, text = '') {
  const short = /(?:短发|寸头|剃短)/.test(text),
    long = /(?:长发|长卷发|刘海|马尾|盘发|齐肩)/.test(text);
  const hair: 'long' | 'short' = long && /齐肩|马尾|盘发/.test(text)
    ? 'long' : short ? 'short' : long ? 'long' : s.side === 'window' ? 'long' : 'short';
  const cloth = /军绿|橄榄绿/.test(text) ? '#526047'
    : /白商务衬衫|白衬衫/.test(text) ? '#e8ecec'
    : /燕麦|灰褐/.test(text) ? '#b59f8d'
    : /炭黑|深炭灰/.test(text) ? '#36383b'
    : /(?:深蓝|海军蓝|藏青|藏蓝)/.test(text)
    ? '#223a58'
    : /(?:奶油|米色|米杏|米白)/.test(text)
      ? '#ecdec2'
      : /驼|卡其/.test(text)
        ? '#b19777'
        : s.side === 'window'
          ? '#e8ddca'
          : s.side === 'private'
            ? '#d5e1e5'
            : '#284661';
  return {
    hair,
    cloth,
    glasses: /眼镜/.test(text) && !/(?:无(?!框)|不戴|没有|去掉).{0,3}眼镜/.test(text),
    badge: /工牌/.test(text) && !/(?:无|不戴|没有|去掉).{0,2}工牌/.test(text),
  };
}
type CastAppearance = Pick<StoryEntity, 'id' | 'name' | 'description' | 'faceAnchor' | 'wardrobe'>;

export function characterCostume(seat: Seat, actor?: CastAppearance) {
  return costume(seat, [actor?.faceAnchor, actor?.wardrobe?.[0], actor?.description].filter(Boolean).join(' '));
}

/** Apply only a matched character's appearance, keeping every desk and host at its authored position. */
export function dressSeats(seats: Seat[], cast: CastAppearance[]): Seat[] {
  return seats.map((seat) => {
    if (!seat.owner) return seat;
    const role = cast.find((r) => seat.entityId ? r.id === seat.entityId : r.name === seat.owner);
    if (!role) return seat;
    return { ...seat, entityId: role.id, wardrobe: characterCostume(seat, role) };
  });
}

export function seatsOf(s: Survey): Seat[] {
  const g = plot(s),
    seats: Seat[] = [];
  for (const row of s.rows) {
    const n = row.owners.length,
      spacing =
        n === 1
          ? row.pitch
          : Math.min(Math.max(s.deskWidth, row.pitch), (s.length - s.deskWidth - 0.3) / (n - 1));
    const start = clamp(
      row.start,
      s.deskWidth / 2 + 0.15,
      s.length - s.deskWidth / 2 - 0.15 - spacing * (n - 1),
    );
    const towardWindow = (row.side === 'window') === g.sign > 0;
    row.owners.forEach((owner, i) =>
      seats.push({
        id: code(row.side === 'window' ? 'W' : 'D', i),
        owner,
        name: row.name,
        side: row.side,
        x: roundM(start + i * spacing - s.length / 2),
        z: g[row.side],
        yaw: towardWindow ? pi : 0,
        w: s.deskWidth,
        d: s.deskDepth,
      }),
    );
  }
  for (const [i, r] of roomsOf(s)
    .filter((r) => r.owner || r.kind === 'manager')
    .entries()) {
    seats.push({
      id: code('P', i),
      name: r.name,
      owner: r.owner,
      side: 'private',
      x: r.x,
      z: roundM(r.z + g.sign * 0.07 * r.d),
      yaw: g.sign > 0 ? pi : 0,
      w: Math.min(1.85, r.w - 0.56),
      d: s.deskDepth,
    });
  }
  return seats;
}
export function fixtures(floor: Pick<FloorDraft, 'survey' | 'seats'>) {
  const s = floor.survey,
    g = plot(s),
    L = s.length,
    D = s.depth,
    H = s.height,
    out: SpaceFixture[] = [];
  const facing = g.sign > 0 ? 0 : pi;
  const add = (
    key: string,
    name: string,
    kind: Fixture,
    pos: Vec3,
    size: Vec3,
    yaw = 0,
    color = '#d6d6d1',
    block = false,
    seatId?: string,
  ) => {
    out.push({ key, name, kind, pos, size, yaw, color, block, seatId });
  };
  add('slab', '地毯', 'floor', [0, 0, 0], [L, 0.055, D], 0, '#8c8f91');
  add('sky', '吊顶', 'ceiling', [0, H, 0], [L, 0.085, D], 0, '#edeae1');
  add('windows', '外窗', 'window', [0, 0, g.z(0.02)], [L, H, 0.085], facing, '#e0e7ee');
  add('far-wall', '走廊尽端', 'window', [L / 2 - 0.02, 0, 0], [D, H, 0.08], -pi / 2);
  add('back', '背墙', 'wall', [0, 0, g.z(D - 0.02)], [L, H, 0.09], facing, '#d6d7d4');
  add('entrance', '入口', 'front', [-L / 2 + 0.02, 0, 0], [D, H, 0.08], pi / 2);
  const parts = roomsOf(s);
  for (const [i, r] of parts.entries()) {
    const section = (key: string, x: number, w: number) => {
      if (w < 0.07) return;
      add(
        r.id + key,
        r.name + ' · 玻璃隔断',
        r.kind === 'manager' ? 'blinds' : 'glass',
        point(x, g.division),
        [w, H, 0.085],
        facing,
        '#b5c8ca',
        true,
      );
    };
    const leftEnd = r.door - 0.54,
      rightStart = r.door + 0.54;
    section('a', (leftEnd + r.left) / 2, leftEnd - r.left);
    section('b', (r.left + r.w + rightStart) / 2, r.left + r.w - rightStart);
    add(r.id + 'door', r.name + ' · 门洞', 'door', point(r.door, g.division), [1.08, H, 0.087], facing);
    if (i > 0)
      add(
        r.id + 'wall',
        r.name + ' · 侧墙',
        'wall',
        point(r.left, r.z),
        [r.d, H, 0.09],
        pi / 2,
        '#deded8',
        true,
      );
    if (r.kind === 'meeting' || r.kind === 'lounge' || r.kind === 'pantry') {
      const name = r.kind === 'meeting' ? '会议长桌' : r.kind === 'lounge' ? '双人谈话区' : '茶水台';
      add(r.id + 'suite', name, r.kind, point(r.x, r.z), [r.w, 1, r.d], g.sign > 0 ? 0 : pi, '#b4a191', true);
    }
  }
  for (const a of floor.seats) {
    add(
      deskId(a.id),
      a.id + ' · ' + (a.owner || '空位') + '桌',
      a.side === 'private' ? 'executive' : 'worktop',
      point(a.x, a.z),
      [a.w, 1, a.d],
      a.yaw,
      '#d8b88d',
      true,
      a.id,
    );
    add(
      chairId(a.id),
      a.id + ' · 工位椅',
      'taskChair',
      chairAt(a),
      [0.61, 1, 0.6],
      a.yaw,
      a.side === 'window' ? '#435057' : a.side === 'private' ? '#353b3f' : '#a6adae',
      true,
      a.id,
    );
  }
  for (const [i, m] of s.marks.entries()) {
    if (m.kind === 'door') continue;
    const w = m.kind === 'board' ? 1.24 : m.kind === 'column' ? 0.34 : 0.42;
    let x = clamp(m.along * L - L / 2, -L / 2 + w / 2 + 0.1, L / 2 - w / 2 - 0.1);
    let z =
      m.side === 'window'
        ? g.z(0.215)
        : m.side === 'inside'
          ? g.division - g.sign * 0.5
          : g.center - g.sign * 1.09;
    if (m.kind === 'board') {
      const end = Math.max(
        ...floor.seats.filter((a) => a.side === 'inside').map((a) => a.x + a.w / 2),
        -L / 2,
      );
      x = clamp(Math.max(x, end + 0.57), -L / 2 + 0.3, L / 2 - 0.41);
      z = g.inside - 0.52 * g.sign;
    }
    if (m.side === 'end') x = L / 2 - 0.36;
    if (m.kind === 'plant' && m.side === 'inside' && parts.some((r) => Math.abs(r.door - x) < 0.81))
      x = clamp(x + 0.96, -L / 2 + 0.3, L / 2 - 0.3);
    add(
      'mark-' + i,
      { board: '移动白板', column: '立柱', plant: '绿植' }[m.kind],
      m.kind,
      point(x, z),
      [w, m.kind === 'column' ? H : 1, w],
      m.kind === 'board' ? -pi / 2 : 0,
      '#e8e9e4',
      true,
    );
  }
  return out;
}
export function fixtureActors(d: Pick<FloorDraft, 'survey' | 'seats'>): Stage3DActor[] {
  return fixtures(d).map((b) => ({
    id: b.key,
    name: b.name,
    kind: 'prop',
    shape: 'box',
    pos: b.pos,
    rot: [0, b.yaw, 0],
    scale: b.size,
    color: b.color,
    fixture: b.kind,
    seatId: b.seatId,
    tracked: b.kind === 'worktop' || b.kind === 'executive',
    state: b.seatId ? '固定工位 ' + b.seatId : undefined,
  }));
}
export function validateFloor(d: FloorDraft) {
  const s = d.survey,
    g = plot(s),
    errors = new Set<string>();
  if (new Set(s.rows.map((r) => r.side)).size !== s.rows.length)
    errors.add('一侧只保留一排，反打照片请合并到同一排');
  if (s.rooms.length && g.roomDepth < 2.6) errors.add('独立房间进深不足 2.6 米，请调大楼层进深或校准通道');
  if (g.sign * (g.inside + (g.sign * s.deskDepth) / 2) > s.depth / 2 - 0.2) errors.add('内侧排超出地毯边界');
  if (roomsOf(s).some((r) => r.w < 1.92)) errors.add('房间过窄，请增大长度或按照片调整房间占比');
  const ids = new Set<string>(),
    owners = new Set<string>();
  const legit = new Set(seatsOf(s).map((a) => a.id));
  if (legit.size !== d.seats.length) errors.add('席位数量与新布局不符');
  for (const a of d.seats) {
    if (ids.has(a.id) || !legit.has(a.id)) errors.add('工位编号无效或重复');
    ids.add(a.id);
    if (a.owner && owners.has(a.owner)) errors.add(a.owner + ' 同时占用多个工位');
    if (a.owner) owners.add(a.owner);
    const [x, , z] = chairAt(a);
    if (
      Math.abs(a.x) + a.w / 2 > s.length / 2 - 0.035 ||
      Math.abs(a.z) + a.d / 2 > s.depth / 2 - 0.035 ||
      Math.abs(x) + 0.32 > s.length / 2 ||
      Math.abs(z) + 0.32 > s.depth / 2
    )
      errors.add(a.id + ' 超出楼层边界');
    if (a.side !== 'private' && Math.abs(z - g.center) < s.aisle / 2 + 0.32)
      errors.add(a.id + ' 挤占中央通道');
    if (s.rooms.length && a.side !== 'private' && (a.z - g.division) * g.sign + a.d / 2 > -0.25)
      errors.add(a.id + ' 穿过玻璃隔断');
    if (a.side === 'private' && (a.z - g.division) * g.sign - a.d / 2 < 0.5)
      errors.add(a.id + ' 不在办公室内');
    for (const b of d.seats)
      if (a.id < b.id) {
        if (Math.abs(a.x - b.x) < (a.w + b.w) / 2 - 0.006 && Math.abs(a.z - b.z) < (a.d + b.d) / 2 - 0.006)
          errors.add(a.id + ' 和 ' + b.id + ' 桌面重叠');
        if (dist(chairAt(a), chairAt(b)) < 0.68) errors.add(a.id + ' 和 ' + b.id + ' 椅子重叠');
      }
  }
  return [...errors];
}

// +X points along the central aisle. Three.js camera right is +Z when looking down +X.
export function surveyCamera(d: FloorDraft, aspect = 16 / 9): Stage3DCamera {
  const s = d.survey,
    g = plot(s),
    { vp, eye, fov } = s.camera;
  const scale = 2 * Math.tan((fov * pi) / 360);
  const pitch = Math.atan((0.5 - vp[1]) * scale);
  const angle = Math.atan((0.5 - vp[0]) * scale * aspect * Math.cos(pitch));
  const x = -s.length / 2 - 1.18;
  return {
    pos: [x, eye, g.center],
    target: [x + 8 * Math.cos(angle), eye - 8 * Math.tan(pitch), g.center + 8 * Math.sin(angle)],
    fov,
  };
}
export function photoGround(d: FloorDraft, uv: [number, number], aspect: number) {
  const p = surveyCamera(d, aspect),
    camera = new PerspectiveCamera(p.fov, aspect, 0.01, 180);
  camera.position.set(...p.pos);
  camera.lookAt(...p.target);
  camera.updateMatrixWorld(true);
  const ray = new Vector3(uv[0] * 2 - 1, 1 - uv[1] * 2, 0.5)
    .unproject(camera)
    .sub(camera.position)
    .normalize();
  if (ray.y >= -0.015) throw Error('请选择地平线下方、同一地面上的点。');
  const hit = camera.position.clone().addScaledVector(ray, -p.pos[1] / ray.y);
  return point(hit.x, hit.z);
}
export function calibrate(d: FloorDraft, mark: NonNullable<FloorDraft['calibration']>): FloorDraft {
  const photo = d.photos[0],
    ratio = photo.width / photo.height;
  const measured = dist(photoGround(d, mark.a, ratio), photoGround(d, mark.b, ratio));
  if (measured < 0.1) throw Error('两点过近，无法定标。');
  const factor = mark.meters / measured;
  const eye = roundM(d.survey.camera.eye * factor);
  if (eye < 0.5 || eye >= Math.min(4, d.survey.height))
    throw Error('标定推算出的相机高度不合理，请复核选点和长度。');
  return { ...d, calibration: mark, survey: { ...d.survey, camera: { ...d.survey.camera, eye } } };
}

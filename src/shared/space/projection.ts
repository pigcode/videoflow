import { projectStagePoint, type Stage3DScene, type Vec3 } from '../staging';
import type { ControlFrame } from '../control/tracks';
import { local, dist, chairAt } from './floor';
export interface Marker {
  key: string;
  name: string;
  kind: 'desk' | 'monitor' | 'head' | 'board';
  x: number;
  y: number;
  line?: [number, number][];
}
export interface Projection {
  title: string;
  version: number;
  hash: string;
  markers: Marker[];
  summary: string;
}
export function spatialProjection(scene: Stage3DScene, frame: ControlFrame): Projection | undefined {
  const space = scene.space;
  if (!space) return;
  const f = space.floor,
    markers: Marker[] = [];
  const project = (p: Vec3) => projectStagePoint(frame.camera, p, frame.canvas_width, frame.canvas_height);
  const roles: string[] = [];
  for (const person of frame.people) {
    const actor = scene.actors.find((a) => a.id === person.id);
    const seat = f.seats.find((a) => a.id === actor?.seatId);
    if (!actor || !seat) continue;
    const head = project(person.eyes.origin);
    const atHome = dist(person.root, chairAt(seat)) < 0.13;
    const current = atHome
      ? '坐在自己工位'
      : dist(person.root, chairAt(f.seats.find((a) => a.id === space.visit?.to) ?? seat)) < 1.5
        ? '站在留守人的桌外'
        : '离开座位，站在过道内';
    if (head.visible) markers.push({ key: seat.id, name: actor.name, kind: 'head', x: head.x, y: head.y });
    roles.push(
      actor.name +
        ' 绑定 ' +
        seat.id +
        '，' +
        current +
        '，' +
        (head.visible ? '头部中心 ' + percent(head.x, head.y) : '保留原裁切，不补齐人物'),
    );
  }
  const participants = frame.people.map((p) => scene.actors.find((n) => n.id === p.id)?.seatId);
  for (const a of f.seats.filter((n) => participants.includes(n.id))) {
    const pts = [
      [-1, -1],
      [1, -1],
      [1, 1],
      [-1, 1],
    ].map(([dx, dz]) => {
      const p = local(a, (dx * a.w) / 2, (dz * a.d) / 2);
      p[1] = 0.746;
      return project(p);
    });
    const c = project([a.x, 0.746, a.z]);
    if (c.visible)
      markers.push({
        key: a.id,
        name: a.id + ' 桌',
        kind: 'desk',
        x: c.x,
        y: c.y,
        line: pts.every((p) => p.visible) ? pts.map((p) => [p.x, p.y]) : undefined,
      });
    const m = local(a, 0, 0.135);
    m[1] = 1.096;
    const screen = project(m);
    if (screen.visible)
      markers.push({ key: a.id, name: a.id + ' 屏幕', kind: 'monitor', x: screen.x, y: screen.y });
  }
  for (const b of scene.actors.filter((a) => a.fixture === 'board')) {
    const p = project([b.pos[0], 1.26, b.pos[2]]);
    if (p.visible) markers.push({ key: b.id, name: '白板', kind: 'board', x: p.x, y: p.y });
  }
  const landmarks = markers.filter((m) => m.kind !== 'head').map((m) => m.name + '中心 ' + percent(m.x, m.y));
  const summary = [
    '固定场景 ' +
      f.survey.title +
      ' V' +
      f.version +
      '。以下坐标从左上角起算，仅供空间定位，不能把编号或标记画在图上。',
    '保留图中可见家具的透视与数量。桌椅只准原位，椅面可以随人体转向。角色离开后原座必须空着，禁止克隆人物、挪桌、左右翻转或重新布局。',
    roles.join('。'),
    landmarks.length
      ? '可见范围内的投影参考：' + landmarks.join('，') + '。若被人遮挡，维持遮挡。'
      : '不要把画外的桌子移进画面。',
    '只以当前镜头的图像几何和相机方向为准。主参考照片提供光线与材质，反打时不要复刻全景的左右位置。',
  ].join('\n');
  return { title: f.survey.title, version: f.version, hash: f.signature, markers, summary };
}
const percent = (x: number, y: number) => '(' + Math.round(x * 100) + '%, ' + Math.round(y * 100) + '%)';

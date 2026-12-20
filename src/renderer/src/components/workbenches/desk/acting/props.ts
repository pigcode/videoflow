import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { strokes } from '@shared/acting/ink';
import type { Score } from '@shared/acting/types';
import { secondarySheet, type TableSample } from '@shared/acting/step';
import type { Vec3 } from '@shared/staging';

export function surface(color: string, metalness = 0) {
  return new T.MeshStandardMaterial({ color, roughness: metalness ? 0.31 : 0.68, metalness });
}
export function mesh(
  parent: T.Object3D,
  shape: T.BufferGeometry,
  material: T.Material,
  center: Vec3 = [0, 0, 0],
) {
  const o = new T.Mesh(shape, material);
  o.position.set(...center);
  o.castShadow = o.receiveShadow = true;
  parent.add(o);
  return o;
}
export function box(parent: T.Object3D, size: Vec3, center: Vec3, color: string | T.Material, round = 0) {
  return mesh(
    parent,
    round ? new RoundedBoxGeometry(...size, 2, round) : new T.BoxGeometry(...size),
    typeof color === 'string' ? surface(color) : color,
    center,
  );
}
export function canvasMap(width: number, height: number, draw: (ctx: CanvasRenderingContext2D) => void) {
  const sheet = document.createElement('canvas');
  sheet.width = width;
  sheet.height = height;
  draw(sheet.getContext('2d')!);
  const map = new T.CanvasTexture(sheet);
  map.colorSpace = T.SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}
function form(heading: string, secondary = false, subject = '项目交接') {
  const map = canvasMap(1100, 1485, (c) => {
    const accent = secondary ? '#385f8d' : '#9f2331',
      text = '#36434b';
    const bar = (x: number, y: number, w: number, h: number, color: string) => {
      c.fillStyle = color;
      c.fillRect(x, y, w, h);
    };
    const label = (
      str: string,
      x: number,
      y: number,
      size: number,
      weight: number,
      color: string,
      width = 935,
    ) => {
      c.fillStyle = color;
      c.font = weight + ' ' + size + 'px "PingFang SC", "Noto Sans CJK SC", sans-serif';
      c.fillText(str, x, y, width);
    };
    bar(0, 0, 1100, 1485, '#fffef9');
    bar(65, 63, 16, 34, accent);
    label(
      secondary ? '人事管理部    /    交接用表' : '项目管理部    /    责任文件',
      103,
      90,
      27,
      590,
      accent,
    );
    label(secondary ? 'HR   12 — B' : 'PM   12 — A', 864, 90, 25, 540, accent);
    bar(65, 122, 970, 4, accent);
    c.textAlign = 'center';
    label(
      heading
        .replace(/^[红蓝]头/, '')
        .split('')
        .join(' '),
      550,
      266,
      86,
      700,
      accent,
    );
    c.textAlign = 'start';
    bar(65, 324, 970, 9, accent);
    bar(65, 340, 970, 2, accent);
    label(secondary ? '岗位变更登记' : '项目名称', 79, 428, 31, 620, text);
    label(secondary ? '人事备案' : subject, 332, 428, 35, 500, text);
    label('内部资料', 876, 427, 30, 450, text);
    bar(65, 474, 970, 2, '#858e91');
    bar(65, 530, 970, 73, secondary ? '#e4ecf5' : '#f6eeeb');
    label(secondary ? '变更事项' : '责任范围', 83, 580, 31, 600, text);
    label(secondary ? '审批记录' : '本人已知悉并确认以下事项', 316, 580, 31, 600, text);
    const rows = secondary ? ['姓名', '所属部门', '复核结果'] : ['权限确认', '责任确认', '生效条件'];
    const checks = secondary
      ? ['待填', '待填', '待审批']
      : ['本人确认接收项目权限。', '本人对签署内容及操作结果负责。', '签字确认后，本承诺书生效。'];
    for (let i = 0; i < 3; i++) {
      const y = 686 + i * 121;
      label(rows[i], 83, y, 32, 500, text);
      label(checks[i], 316, y, 32, 420, text);
      bar(65, y + 42, 970, 2, '#c1c9cd');
    }
    bar(273, 530, 2, 442, '#c1c9cd');
    label(secondary ? '经办人' : '签署人', 73, 1215, 41, 620, text);
    bar(289, 1268, 666, 3, '#697276');
    bar(65, 1367, 970, 2, accent);
    label('内部存档     ·     请于签署后交回', 70, 1415, 24, 450, text);
    label('01   /   01', 930, 1415, 23, 520, accent);
  });
  const material = new T.MeshStandardMaterial({ map, roughness: 0.74, side: T.DoubleSide });
  const o = new T.Group();
  box(o, [0.22, 0.297, 0.002], [0, 0, -0.0016], '#e9e6d8', 0.001);
  const front = mesh(o, new T.PlaneGeometry(0.22, 0.297), material);
  front.castShadow = false;
  return o;
}
function fountainPen() {
  const o = new T.Group();
  const band = surface('#e3be76', 0.5),
    black = surface('#152534', 0.24),
    tip = surface('#28242c', 0.45);
  const section = (a: number, b: number, top: number, bottom: number, m: T.Material) => {
    mesh(o, new T.CylinderGeometry(top, bottom, b - a, 24), m, [0, (a + b) / 2, 0]);
  };
  section(0, 0.004, 0.0015, 0.0007, tip);
  section(0.004, 0.018, 0.0059, 0.0015, band);
  section(0.018, 0.054, 0.006, 0.0058, black);
  section(0.054, 0.056, 0.0064, 0.0064, band);
  section(0.056, 0.143, 0.0066, 0.0061, black);
  section(0.112, 0.116, 0.0068, 0.0068, band);
  section(0.143, 0.15, 0.0045, 0.0067, band);
  section(0.15, 0.154, 0.0035, 0.0046, black);
  box(o, [0.003, 0.042, 0.002], [0, 0.129, 0.0067], band, 0.0007);
  o.name = 'FountainPen';
  return o;
}
function fileSet(q: TableSample) {
  const o = new T.Group(),
    cover = new T.Group(),
    s = q.foldSide;
  const red = surface('#932b40'),
    edge = surface('#621d37'),
    gold = surface('#e7c087', 0.42);
  // The lower file is navy. The hinge of the burgundy cover is on the outer edge.
  box(o, [0.345, 0.012, 0.271], [0.26, 0.007, 0.315 * s], '#243d5f', 0.005);
  box(o, [0.328, 0.006, 0.252], [0.257, 0.016, 0.315 * s], '#e7dece', 0.003);
  box(o, [0.34, 0.004, 0.262], [0.258, 0.021, 0.312 * s], edge, 0.002);
  box(o, [0.34, 0.01, 0.008], [0.258, 0.025, 0.443 * s], red, 0.003);
  box(o, [0.312, 0.002, 0.009], [0.258, 0.024, 0.424 * s], gold, 0.0007);
  cover.position.set(...q.hinge);
  box(cover, [0.34, 0.005, 0.262], [0, 0, -0.13 * s], red, 0.002);
  box(cover, [0.34, 0.0008, 0.007], [0, 0.0029, -0.023 * s], edge);
  box(cover, [0.111, 0.0009, 0.027], [0.077, 0.0029, -0.091 * s], '#f4dcc2');
  box(cover, [0.052, 0.001, 0.004], [0.092, 0.0031, -0.091 * s], gold);
  box(cover, [0.318, 0.0006, 0.0013], [0, 0.0029, -0.25 * s], gold);
  cover.name = 'FileCover';
  o.add(cover);
  o.position.set(...q.origin);
  o.rotation.y = q.rotation;
  return { o, cover };
}
const vec = (v: Vec3) => new T.Vector3(...v);
export class Stationery {
  readonly root = new T.Group();
  private sheet: T.Group;
  private pen = fountainPen();
  private cover: T.Group;
  private lines: { draw: T.Mesh; start: number; end: number }[] = [];
  constructor(score: Score, q: TableSample) {
    const prop = score.stationery!;
    this.sheet = form(prop.heading || '签署文件', false, prop.subject);
    this.sheet.name = 'OriginalDocument';
    const f = fileSet(q);
    this.cover = f.cover;
    this.root.add(f.o, this.sheet, this.pen);
    if (prop.second) {
      const second = form(prop.secondTitle ?? '人员变更表', true);
      const offset = new T.Group();
      const sheet = secondarySheet(q);
      offset.position.set(...sheet.origin);
      offset.rotation.y = sheet.rotation;
      second.rotation.order = 'YXZ';
      second.rotation.set(-Math.PI / 2, -Math.PI / 2, 0);
      offset.add(second);
      this.root.add(offset);
    }
    const ink = surface('#112136');
    for (const [index, p] of strokes(score).entries()) {
      if (!p.write) continue;
      const dx = p.end[0] - p.start[0],
        dy = p.end[1] - p.start[1];
      const length = Math.hypot(dx, dy);
      const g = new T.CapsuleGeometry(0.00082, length, 3, 7).translate(0, length / 2, 0);
      const draw = mesh(this.sheet, g, ink, [...p.start, 0.0005]);
      draw.rotation.z = -Math.atan2(dx, dy);
      draw.castShadow = false;
      draw.name = 'Ink' + index;
      this.lines.push({ draw, start: p.begin, end: p.finish });
    }
    this.update(q);
  }
  update(q: TableSample) {
    const p = vec(q.page);
    const u = vec(q.onPage(1, 0)).sub(p).normalize(),
      v = vec(q.onPage(0, 1)).sub(p).normalize();
    const normal = u.clone().cross(v).normalize();
    this.sheet.position.copy(p);
    this.sheet.quaternion.setFromRotationMatrix(new T.Matrix4().makeBasis(u, v, normal));
    this.cover.rotation.x = q.lidAngle;
    this.pen.position.set(...q.nib);
    this.pen.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), vec(q.penVector));
    for (const { draw, start, end } of this.lines) {
      const k = T.MathUtils.clamp((q.ink - start) / (end - start), 0.00001, 1);
      draw.scale.set(Math.min(1, k * 5), k, Math.min(1, k * 5));
    }
  }
}

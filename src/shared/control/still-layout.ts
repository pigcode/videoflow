import { Matrix4, Vector4 } from 'three';
import { add3, secondarySheet, tableAt, vecScale } from '../acting/step';
import type { Stage3DScene, Vec3 } from '../staging';
import type { ControlFrame } from './tracks';

export function pointLabel(x: number, y: number, w: number, h: number) {
  return Math.round((x / w) * 100) + '% 宽、' + Math.round((y / h) * 100) + '% 高';
}
type Point = number[];
function region(points: Point[], w: number, h: number) {
  const pts = points.filter((p) => p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0] / w),
    ys = pts.map((p) => p[1] / h);
  const x = Math.min(...xs),
    y = Math.min(...ys),
    right = Math.max(...xs),
    bottom = Math.max(...ys);
  if (right < 0 || bottom < 0 || x >= 1 || y >= 1) return null;
  const part = x < 0 || y < 0 || right > 1 || bottom > 1;
  const center = pointLabel(
    (Math.max(0, x) + Math.min(1, right)) / 2,
    (Math.max(0, y) + Math.min(1, bottom)) / 2,
    1,
    1,
  );
  return { part, center };
}
function orientation(corners: Point[]) {
  if (corners.length !== 4 || corners.some((p) => p.length < 2)) return '';
  const [a, b, c, d] = corners;
  const dx = a[0] + b[0] - c[0] - d[0],
    dy = a[1] + b[1] - c[1] - d[1];
  if (Math.abs(dx) + Math.abs(dy) < 2) return '';
  return (
    '表头朝画面' +
    (Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? '右' : '左') : dy > 0 ? '下' : '上') +
    '方，禁止转正或镜像'
  );
}

/** Use the frozen camera and tracked sheet corners, including off-frame positions.
 *  Other props must use the same table pose as the clay renderer. */
export function stationeryGuide(scene: Stage3DScene, first: ControlFrame) {
  const score = scene.performance,
    doc = score?.stationery,
    prop = first.props;
  if (!score || !prop || !doc) return '';
  const q = tableAt(scene, score, first.frame / 24);
  if (!q) return '';
  const w = first.canvas_width,
    h = first.canvas_height;
  const matrix = new Matrix4().fromArray(first.projection).multiply(new Matrix4().fromArray(first.view));
  const project = (v: Vec3): Point => {
    const p = new Vector4(...v, 1).applyMatrix4(matrix);
    return p.w <= 0 ? [] : [((1 + p.x / p.w) * w) / 2, ((1 - p.y / p.w) * h) / 2];
  };
  const corners = (onPage: (u: number, v: number) => Vec3) =>
    [
      [-1, 1],
      [1, 1],
      [1, -1],
      [-1, -1],
    ].map(([x, y]) => project(onPage(x * 0.11, y * 0.1485)));
  const describe = (bounds: NonNullable<ReturnType<typeof region>>) =>
    (bounds.part ? '，只保留白模露出的部分，不补全' : '') + '，可见区域中心约' + bounds.center;
  const notes: string[] = [];
  const clipped: string[] = [];
  const sheet = region(prop.corners, w, h);
  const title = (doc.heading || '签署文件').replace(/^[红蓝]头/, '');
  const signer = scene.actors.find((a) => a.id === doc.writer)?.name;
  if (prop.stowed === 1 && prop.open < 0.08) notes.push('文件已装入合上的夹内，桌面没有这张散页');
  else if (sheet) {
    const signature =
      prop.ink === 0
        ? '签名栏完全空白'
        : prop.ink >= 1
          ? '已签名' + (signer ? '「' + signer + '」' : '')
          : '签名只写了一部分';
    notes.push(
      [
        '红字标题「' + title + '」' + describe(sheet),
        orientation(prop.corners),
        doc.subject ? '仅在项目名称可见时写「' + doc.subject + '」' : '',
        signature,
      ]
        .filter(Boolean)
        .join('，'),
    );
  } else clipped.push('主文件');
  if (doc.second) {
    const other = corners(secondarySheet(q).point),
      inView = region(other, w, h);
    if (inView)
      notes.push(
        '蓝字标题「' +
          (doc.secondTitle || '人员变更表') +
          '」' +
          describe(inView) +
          '，' +
          orientation(other),
      );
    else clipped.push('蓝表');
  }
  const nib = project(q.nib),
    end = project(add3(q.nib, vecScale(q.penVector, 0.154)));
  const pen = region([nib, end], w, h);
  if (pen)
    notes.push(
      '仅一支黑金笔' +
        (prop.penHeld ? '，还在手中' : '，已落桌') +
        (prop.pen[2] ? '，笔尖位于' + pointLabel(prop.pen[0], prop.pen[1], w, h) : describe(pen)),
    );
  else clipped.push('笔');
  const folder = [-1, 1].flatMap((i) =>
    [-1, 1].flatMap((j) => [
      project(q.world(0.258 + i * 0.17, 0.021, (0.312 + j * 0.131) * q.foldSide)),
      project(
        q.world(
          0.258 + i * 0.17,
          0.029 + 0.131 * (j + 1) * Math.sin(q.lidAngle) * q.foldSide,
          (0.443 - 0.131 * (j + 1) * Math.cos(q.lidAngle)) * q.foldSide,
        ),
      ),
    ]),
  );
  const cover = region(folder, w, h);
  if (cover)
    notes.push(
      '酒红色文件夹位于藏蓝夹上' +
        describe(cover) +
        '，' +
        (prop.open < 0.08 ? '合着' : prop.open > 0.95 ? '完全打开' : '半打开'),
    );
  else clipped.push('文件夹');
  if (clipped.length) notes.push('画外禁止补入' + clipped.join('、'));
  return notes.join('。');
}

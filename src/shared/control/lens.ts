import { cameraList, type Stage3DCamera, type Stage3DScene, type Vec3 } from '@shared/staging';
import { add3, findCue, mix3, ramp, yawed, type TableSample } from '@shared/acting/step';
import { endOf, type Score } from '@shared/acting/types';

export type Take = Stage3DCamera & { name: string; up?: Vec3 };
export function masterShot(scene: Stage3DScene, q: TableSample | null): Take {
  if (!q) return { ...scene.camera, name: '当前机位' };
  const front = q.rotation + (Math.cos(q.rotation) < 0 ? Math.PI : 0);
  return {
    name: '固定全景',
    pos: add3(q.origin, yawed(front, [0, 0.79, 2.68])),
    target: add3(q.origin, [0, 0.105, 0]),
    fov: 32,
  };
}
export function takeAt(
  scene: Stage3DScene,
  score: Score,
  q: TableSample | null,
  t: number,
  aspect: number,
): Take {
  if (score.cuts.length) {
    const cut = score.cuts.filter((k) => k.start <= t).sort((a, b) => b.start - a.start)[0];
    const cam = cameraList(scene).find((c) => c.id === cut?.cameraId);
    if (cam) return { ...cam, name: cut.label || cam.name };
  }
  if (!q || score.cuts.length) return { ...scene.camera, name: '场景机位' };
  const side = Math.cos(q.rotation) < 0 ? -1 : 1;
  const shot = (name: string, pos: Vec3, at: Vec3, fov: number): Take => ({
    pos: q.world(pos[0], pos[1], side * pos[2]),
    target: q.world(at[0], at[1], side * at[2]),
    name,
    fov,
  });
  const portrait = aspect < 0.84,
    unit = score.seconds / 16;
  const sign = findCue(score, 'sign'),
    pass = findCue(score, 'pass'),
    file = findCue(score, 'file'),
    close = findCue(score, 'close');
  if (sign && t < sign.start * 0.43)
    return portrait ? shot('双人起幅', [0.54, 1.31, 3.78], [0, 0.164, 0], 53) : masterShot(scene, q);
  if (sign && t < sign.start - 0.28 * unit)
    return shot('低头执笔', [0.58, 0.63, 0.87], [-0.61, 0.31, 0.03], portrait ? 37 : 35);
  if (sign && t < endOf(sign) + 0.18 * unit) {
    const k = ramp(t, sign.start - 0.26 * unit, endOf(sign) + 0.18 * unit);
    const inkAngle = side * q.side;
    const detail = shot(
      '签字特写',
      mix3([-0.298, 0.465, -0.215 * inkAngle], [-0.191, 0.312, -0.311 * inkAngle], k),
      [-0.246, 0.004, (-0.008 + k * 0.032) * inkAngle],
      portrait ? 52 : 48,
    );
    return { ...detail, up: yawed(q.rotation, [1, 0, 0]) };
  }
  if (!pass) return masterShot(scene, q);
  if (t < pass.start + 0.24 * unit)
    return shot('放笔抬眼', [0.51, 0.63, 0.83], [-0.614, 0.36, 0.008], portrait ? 38 : 33);
  if (!file || t < file.start - 0.7 * unit) {
    const follow = q.carried * 0.285 + q.drawn * 0.065;
    return shot(
      '交接 · 连续镜头',
      [-0.205 + follow, 1.21, 0.602],
      [-0.166 + follow, 0.024, 0.037],
      portrait ? 59 : 42,
    );
  }
  if (t < file.start + 0.37 * unit)
    return shot('接表回话', [-0.532, 0.604, 1.08], [0.598, 0.277, 0.035], portrait ? 43 : 42);
  if (close && t < endOf(close) + 0.03 * unit) {
    const k = ramp(t, file.start - 0.25 * unit, endOf(close));
    return shot(
      '收表入夹',
      [0.229, 0.98 - k * 0.064, 0.69],
      [0.23, 0.045, (0.158 + k * 0.174) * side * q.foldSide],
      portrait ? 55 : 53,
    );
  }
  if (t < score.seconds - 0.97 * unit)
    return shot('回看对方', [-0.52, 0.625, 0.89], [0.682, 0.39, -0.025], portrait ? 31 : 29);
  return portrait ? shot('双人落幅', [-0.38, 1.17, 3.81], [0, 0.166, 0], 53) : masterShot(scene, q);
}

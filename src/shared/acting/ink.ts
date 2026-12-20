import type { Score } from './types';
type Point2 = [number, number];
// Unit coordinates relative to the signature box. The generic mark is
// deliberately abstract. A prop can carry its own storyboard stroke guide.
const flourish: Point2[][] = [
  [
    [0, 0.46],
    [0.13, 0.33],
    [0.35, 0.06],
    [0.43, 0.17],
    [0.14, 0.88],
    [0.49, 0.5],
    [0.77, 0.23],
    [0.67, 0.69],
    [0.94, 0.57],
  ],
  [
    [0.82, 0.07],
    [1.07, 0.09],
    [0.99, 0.73],
    [1.28, 0.28],
    [1.21, 0.64],
    [1.41, 0.46],
    [1.55, 0.63],
    [1.72, 0.53],
  ],
  [
    [1.98, 0.19],
    [1.82, 0.74],
    [2.02, 0.65],
    [2.35, 0.17],
    [2.12, 0.06],
    [1.84, 0.16],
    [2.29, 0.6],
    [2.45, 0.7],
    [2.61, 0.52],
    [2.84, 0.41],
    [2.7, 0.71],
    [3.06, 0.51],
  ],
  [
    [0.5, 0.95],
    [1.51, 0.88],
    [3.1, 0.8],
  ],
];
function compile(marks: Point2[][]) {
  const trace = marks.flatMap((path, i) =>
    path.flatMap(([x, y], k) => {
      const pt = (a: number, b: number): Point2 => [-0.032 + a * 0.03, -0.074 - b * 0.029];
      const start = pt(x, y);
      if (k < path.length - 1) return [{ start, end: pt(...path[k + 1]), write: true }];
      if (i + 1 < marks.length) return [{ start, end: pt(...marks[i + 1][0]), write: false }];
      return [];
    }),
  );
  const times = trace.map(
    (p) => Math.max(0.004, Math.hypot(p.end[0] - p.start[0], p.end[1] - p.start[1])) * (p.write ? 1 : 0.51),
  );
  const length = times.reduce((a, b) => a + b, 0);
  let cursor = 0;
  return trace.map((p, i) => {
    const begin = cursor;
    cursor += times[i] / length;
    return { ...p, begin, finish: cursor };
  });
}
const drafts = new WeakMap<Point2[][], ReturnType<typeof compile>>();
export function strokes(score: Score) {
  const points = score.stationery?.strokes ?? flourish;
  if (!drafts.has(points)) drafts.set(points, compile(points));
  return drafts.get(points)!;
}
export function tipOnPage(score: Score, t: number) {
  const ink = strokes(score);
  const k = ink.find((p) => t <= p.finish) ?? ink.at(-1)!;
  const p = Math.min(1, Math.max(0, (t - k.begin) / (k.finish - k.begin)));
  return {
    u: k.start[0] + p * (k.end[0] - k.start[0]),
    v: k.start[1] + p * (k.end[1] - k.start[1]),
    lift: k.write ? 0 : 0.008 * Math.sin(p * Math.PI),
  };
}

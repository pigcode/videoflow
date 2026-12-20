import type { AlertKind, ContinuityAlert, Inspection } from '@shared/continuity';
import { FREE, LENS, screenLook, type BlockingPlan } from '@shared/staging';
import type { Detection, Face, Pixels } from './vision';
import { sampleColor } from './vision';

export interface Observation {
  time: number;
  faces: Face[];
  palms: Detection[];
  zones: number[][];
  mean: number;
  contrast: number;
  change?: number;
}
export function signature(image: Pixels) {
  const { pixels, width, height } = image;
  const bins: number[] = [];
  for (let y = 0; y < height; y += 8)
    for (let x = 0; x < width; x += 8) {
      const k = (y * width + x) * 3;
      bins.push((pixels[k] * 3 + pixels[k + 1] * 6 + pixels[k + 2]) / 10);
    }
  const mean = bins.reduce((a, b) => a + b, 0) / bins.length;
  const contrast = Math.sqrt(bins.reduce((r, x) => r + (x - mean) ** 2, 0) / bins.length);
  return { mean, contrast, bins };
}
export function sampleZones(image: Pixels, plan?: BlockingPlan | null) {
  return (
    plan?.regions?.map((r) => {
      const cells = [];
      for (let y = 0; y < 3; y++)
        for (let x = 0; x < 3; x++) {
          cells.push(
            ...sampleColor(
              image,
              r.x + (r.width * x) / 3,
              r.y + (r.height * y) / 3,
              r.width / 3,
              r.height / 3,
            ),
          );
        }
      return cells;
    }) ?? []
  );
}

export function difference(a: number[], b: number[]) {
  if (a.length !== b.length || !a.length) return 0;
  return a.reduce((r, x, i) => r + Math.abs(x - b[i]), 0) / a.length;
}

interface Hit {
  kind: AlertKind;
  message: string;
  key: string;
}
const sec = (t: number) => Number(t.toFixed(3));
/** A warning is a cue for a human, not an identity or eye-tracking result. */
export function analyzeSequence(
  frames: Observation[],
  plan: BlockingPlan | null | undefined,
  durationSec: number,
  reference?: Observation,
  sourceStart = 0,
  background?: Observation,
): Inspection {
  if (!frames.length) throw new Error('没有解码到画面，请核对入点和素材时长');
  const still = frames.length === 1;
  const cast = plan?.view.actors.filter((a) => a.visible).sort((a, b) => a.x - b.x);
  const expected = cast?.length;
  const first = reference ?? frames[0];
  const baseline = first.faces.length === expected ? first : frames.find((f) => f.faces.length === expected);
  const alerts: ContinuityAlert[] = [];
  const pending = new Map<string, { hit: Hit; from: number; until: number; count: number }>();
  const report = (key: string) => {
    const item = pending.get(key);
    if (!item) return;
    pending.delete(key);
    const { hit, from, until, count } = item;
    if (
      still ||
      hit.kind === 'cut' ||
      (count >= 2 && until - from >= 0.35) ||
      (count >= 2 && durationSec - until < 0.1)
    ) {
      const last = [...alerts].reverse().find((a) => a.kind === hit.kind && a.message === hit.message);
      if (last && from - last.untilSec <= 0.36 && hit.kind !== 'cut') last.untilSec = sec(until);
      else alerts.push({ kind: hit.kind, message: hit.message, atSec: sec(from), untilSec: sec(until) });
    }
  };
  let priorFaces: Face[] = [];
  let peak = 0,
    hands = 0;
  for (const [i, frame] of frames.entries()) {
    const hits: Hit[] = [];
    const add = (kind: AlertKind, message: string, key: string = kind) => hits.push({ kind, message, key });
    const { time, faces, palms } = frame;
    const beat = plan?.beats.filter((b) => b.startSec <= time + sourceStart + 0.0001).at(-1);
    peak = Math.max(peak, faces.length);
    hands = Math.max(hands, palms.length);
    if (frame.contrast < 3.2 && (frame.mean < 14 || frame.mean > 244)) add('empty', '画面接近全黑或全白');
    const cut = (frame.change ?? 0) > 45;
    if (cut) {
      priorFaces = [];
      if (plan) add('cut', '同镜内画面突变，检查机位或背景');
    }
    if (expected !== undefined && faces.length !== expected) {
      add('people', `预计 ${expected} 张脸，检测到 ${faces.length} 张。请检查遮挡、画外人物或多人串位`);
    } else if (cast && plan) {
      for (const [j, a] of cast.entries()) {
        const face = faces[j];
        const look = beat?.looks[a.id] ?? a.gazeAt;
        if (Math.abs(face.x - a.x) > 0.225 || Math.abs(face.y - a.y) > 0.25)
          add('position', a.name + ' 的画面位置与预演相差较大', 'loc:' + a.id);
        const other = plan.view.actors.find((b) => b.id === look);
        if (other && look !== FREE && look !== LENS) {
          const { direction } = screenLook(plan, a.id, look);
          if (direction && face.turn * direction < (other.visible ? 0.105 : 0.025))
            add('gaze', a.name + ' 可能没有朝向' + other.name + '，请复核脸部朝向与视线', 'eye:' + a.id);
        }
      }
      if (baseline && faces.length === 2) {
        const diff = (i: number, j: number) => difference(faces[i].tone, baseline.faces[j].tone);
        if (diff(0, 0) + diff(1, 1) > diff(0, 1) + diff(1, 0) + 60)
          add('position', '左右衣着配色与起始画面对调，请复核座位', 'swap');
      }
    } else if (faces.length === 2) {
      if (!priorFaces.length && faces[0].turn > 0.1 && faces[1].turn < -0.04) priorFaces = faces;
      if (priorFaces.length) {
        if (faces[0].turn < 0.095) add('gaze', '左侧人物从朝右转向前方，请确认台词对象', 'turn-left');
        if (faces[1].turn > -0.095) add('gaze', '右侧人物从朝左转向前方，请确认台词对象', 'turn-right');
      }
    } else priorFaces = [];
    const maxHands = 2 * (expected ?? faces.length);
    if (maxHands > 0 && palms.length > maxHands) add('hands', '手掌数量超过预计，请检查额外手臂');
    if (
      (expected ?? faces.length) >= 2 &&
      palms.some((hand) => hand.y > 0.88 && hand.score > 0.61 && faces.every((f) => f.y < 0.64))
    )
      add('hands', '画面下沿有手掌，请确认是否属于画外人物', 'edge');
    for (const [idx, zone] of (plan?.regions ?? []).entries()) {
      const delta = difference(frame.zones[idx] ?? [], first.zones[idx] ?? []);
      if (
        zone.kind === 'set' &&
        background &&
        difference(frame.zones[idx] ?? [], background.zones[idx] ?? []) > 42
      )
        add('background', zone.label + '与同机位参考差异较大，请检查布景、灯光和遮挡', 'matched:' + idx);
      else if (delta > (zone.kind === 'prop' ? 36 : 42))
        add(
          zone.kind === 'prop' ? 'prop' : 'background',
          zone.label + ' 区域明显改变，请核对摆位或遮挡',
          'zone:' + idx,
        );
    }
    for (const key of [...pending.keys()]) if (!hits.some((h) => h.key === key)) report(key);
    for (const hit of hits) {
      const x = pending.get(hit.key) ?? { hit, from: time, until: time, count: 0 };
      x.count++;
      x.until = frames[i + 1]?.time ?? durationSec;
      pending.set(hit.key, x);
    }
  }
  for (const key of pending.keys()) report(key);
  alerts.sort((a, b) => a.atSec - b.atSec);
  const tail = alerts.filter(
    (a) => a.untilSec >= durationSec - 0.25 && a.kind !== 'prop' && a.kind !== 'background',
  );
  const rollback = tail.length ? Math.min(...tail.map((a) => a.atSec)) : 0;
  const suggestedEndSec = !still && rollback >= 0.45 ? sec(rollback - 0.45) : undefined;
  const summary = `抽检 ${frames.length} 帧 · 最多 ${peak} 张脸、${hands} 只手 · ${alerts.length} 处待核对`;
  return {
    checkedAt: new Date().toISOString(),
    samples: frames.length,
    durationSec: sec(durationSec),
    alerts: alerts.slice(0, 120),
    suggestedEndSec,
    summary,
  };
}

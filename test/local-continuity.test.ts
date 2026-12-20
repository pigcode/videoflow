import { expect, it } from 'vitest';
import { join } from 'node:path';
import { loadDetector, suppressOverlaps } from '../src/main/continuity/vision';
import { analyzeSequence, type Observation } from '../src/main/continuity/inspection';
import { dialogueScene, stagePlan, stageView } from '../src/shared/staging';
it('本地 CPU 推理能运行两个检测器，全黑帧无人物或手掌', async () => {
  const engine = await loadDetector(join(process.cwd(), 'resources', 'continuity'));
  try {
    const result = await engine.detect({ pixels: new Uint8Array(256 * 448 * 3), width: 256, height: 448 });
    expect(result).toEqual({ faces: [], palms: [] });
  } finally {
    await engine.close();
  }
}, 15000);
it('合并重复框，保留分离物体', () => {
  const box = { x: 0.25, y: 0.2, w: 0.16, h: 0.22, score: 0.8 };
  const filtered = suppressOverlaps([box, { ...box, x: 0.26, score: 0.9 }, { ...box, x: 0.7 }]);
  expect(filtered.map((b) => b.x)).toEqual([0.26, 0.7]);
});
const plan = stagePlan({
  id: 's',
  label: '双人',
  assetRelPath: '1.png',
  createdAt: '',
  view: stageView(dialogueScene('duo'), 1080, 1920),
});
function sample(i: number, turn: number): Observation {
  const face = { x: 0.21, y: 0.36, w: 0.15, h: 0.12, turn, score: 0.98, tone: [50, 70, 80] };
  return {
    time: i * 0.25,
    faces: [face, { ...face, x: 0.81, turn: -0.24, tone: [200, 210, 220] }],
    palms: [],
    zones: [],
    mean: 132,
    contrast: 30,
  };
}
it('持续转向镜头时给出证据区间及可退回出点，不把瞬间转头判成废片', () => {
  const frames = Array.from({ length: 24 }, (_, i) => sample(i, i === 6 || i >= 15 ? 0 : 0.28));
  const result = analyzeSequence(frames, plan, 6);
  expect(result.alerts.filter((a) => a.kind === 'gaze')).toHaveLength(1);
  expect(result.alerts[0]).toMatchObject({ kind: 'gaze', atSec: 3.75 });
  expect(result.suggestedEndSec).toBeGreaterThan(3);
  expect(result.suggestedEndSec).toBeLessThanOrEqual(3.75);
  const changed = structuredClone(plan);
  changed.beats.push({
    ...changed.beats[0],
    startSec: 3.5,
    looks: { 'actor-a': 'paper', 'actor-b': 'actor-a' },
  });
  expect(analyzeSequence(frames, changed, 6).alerts).toEqual([]);
});
it('识别画外手、人数异常、左右衣着变化及道具区域突变', () => {
  const frames = Array.from({ length: 16 }, (_, i) => sample(i, 0.29));
  const watch = structuredClone(plan);
  watch.regions = [{ label: '签名处', kind: 'prop', x: 0.38, y: 0.74, width: 0.28, height: 0.08 }];
  for (const [i, f] of frames.entries()) {
    f.zones = [[i >= 6 ? 225 : 23, 15, 10]];
    if (i >= 4 && i < 8) f.faces.pop();
    if (i >= 10) {
      const [a, b] = f.faces;
      [a.tone, b.tone] = [b.tone, a.tone];
      f.palms = [{ x: 0.32, y: 0.92, w: 0.12, h: 0.15, score: 0.92 }];
    }
  }
  const issues = analyzeSequence(frames, watch, 4).alerts;
  expect(issues.map((i) => i.kind)).toEqual(expect.arrayContaining(['people', 'position', 'hands', 'prop']));
});
it('同机位静帧也能对照先前镜头的固定背景，检查标记区域，允许动作道具变化', () => {
  const anchor = sample(0, 0.26),
    newFrame = sample(0, 0.26);
  const watch = structuredClone(plan);
  const area = { x: 0.75, y: 0.03, width: 0.15, height: 0.16 };
  watch.regions = [
    { label: '木墙', kind: 'set', ...area },
    { label: '桌面', kind: 'prop', ...area },
  ];
  anchor.zones = [
    [86, 75, 40],
    [255, 255, 255],
  ];
  newFrame.zones = [
    [224, 230, 233],
    [32, 18, 48],
  ];
  const alerts = analyzeSequence([newFrame], watch, 0, undefined, 0, anchor).alerts;
  expect(alerts).toHaveLength(1);
  expect(alerts[0]).toMatchObject({ kind: 'background', atSec: 0 });
  expect(alerts[0].message).toContain('同机位');
});

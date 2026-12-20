import { expect, it, describe } from 'vitest';
import { dialogueScene, sceneSchema } from '../src/shared/staging';
import { starterStage } from '../src/shared/stage-tools';
import { directScript, validatePerformance, resolveAction } from '../src/shared/acting/score';
import { scoreSchema } from '../src/shared/acting/types';
import { tableAt, castAt } from '../src/shared/acting/step';

const stage = dialogueScene('suite', ['林墨', '周荷']);
const line = '林墨低头签字，把表递给周荷。周荷接过签好的表，收进文件夹。';
describe('剧本到三维表演', () => {
  it('提取交接顺序，区分角色、双手和注视对象，保存后能按任意时间回放', () => {
    const score = directScript(stage, line);
    expect(
      score.actions
        .filter((k) => ['sign', 'pass', 'receive', 'file'].includes(k.kind))
        .map((k) => [k.actorId, k.kind]),
    ).toEqual([
      ['actor-a', 'sign'],
      ['actor-a', 'pass'],
      ['actor-b', 'receive'],
      ['actor-b', 'file'],
    ]);
    expect(score.actions.some((k) => k.kind === 'gaze' && k.targetId === 'paper')).toBe(true);
    expect(score.actions.some((k) => k.kind === 'gaze' && k.targetId === '$camera')).toBe(false);
    expect(validatePerformance(stage, score)).toEqual([]);
    expect(sceneSchema.parse({ ...stage, performance: score }).performance).toEqual(score);
    const start = tableAt(stage, score, 0)!,
      end = tableAt(stage, score, score.seconds)!;
    expect(start.ink).toBe(0);
    expect(end.ink).toBe(1);
    expect(start.owner).toBe('actor-a');
    expect(end.owner).toBe('folder');
    expect(end.penHeld).toBe(false);
    expect(end.open).toBeCloseTo(0);
    expect(JSON.stringify(tableAt(stage, score, 0))).toEqual(JSON.stringify(start));
    expect(end.page[0]).toBeGreaterThan(start.page[0] + 0.34);
  });
  it('角色由台本决定，可以互换而不会拿错人，先后关系冲突应阻止录制', () => {
    const s = directScript(stage, '周荷先签下大名，把文件推给林墨，林墨接过文件放入红夹。');
    expect(s.actions.find((k) => k.kind === 'sign')?.actorId).toBe('actor-b');
    expect(tableAt(stage, s, 15)?.page[0]).toBeLessThan(0);
    expect(validatePerformance(stage, s)).toEqual([]);
    const broken = structuredClone(s);
    broken.actions.find((k) => k.kind === 'receive')!.start = 0;
    expect(validatePerformance(stage, broken).join()).toContain('交接');
    expect(() => scoreSchema.parse({ ...broken, seconds: NaN })).toThrow();
  });
  it('可单独编排自由走位，模型可使用名称或 ID，起步和停步都有缓动', () => {
    const set = starterStage('studio', '16:9', [{ name: '甲' }, { name: '乙' }]);
    const who = set.actors[0],
      next = set.actors[1];
    const move = resolveAction(set, {
      actorId: '甲',
      kind: 'move',
      start: 1,
      duration: 2,
      to: [0.2, 0, 1.4],
    });
    const look = resolveAction(set, {
      actorId: '甲',
      kind: 'gaze',
      start: 0.75,
      duration: 0.35,
      targetId: '乙',
    });
    const score = directScript(set, '甲走到指定位置看向乙。', { actions: [move, look], seconds: 5 });
    expect(move.actorId).toBe(who.id);
    expect(look.targetId).toBe(next.id);
    const sample = (t: number) => castAt(set, score, who, t);
    expect(sample(0).pos).toEqual(who.pos);
    expect(sample(2).pos[0]).toBeGreaterThan(who.pos[0]);
    expect(sample(3.5).pos).toEqual(move.to);
    expect(sample(3.5).gaze).toBe(next.id);
    expect(() => resolveAction(set, { ...move, actorId: '路人' })).toThrow();
  });
  it('不会在未写收表的段落擅自加入归档，也不接受无道具的签字动作', () => {
    const score = directScript(stage, '林墨低头，签字。');
    expect(score.actions.some((x) => x.kind === 'file')).toBe(false);
    expect(
      validatePerformance({ ...stage, actors: stage.actors.filter((a) => a.id !== 'pen') }, score).join(),
    ).toContain('笔');
  });
});

it('每个骨架由真实蒙皮驱动。逐帧验证双臂长度、指尖接物及文件交接', async () => {
  const { Performer } = await import('../src/shared/acting/body');
  const s = directScript(stage, line);
  const rigs = stage.actors.filter((a) => a.kind === 'character').map((a, i) => new Performer(a, i, true));
  let worst = 0,
    worstWhen = '',
    visibleMotion = 0;
  for (const r of rigs) {
    expect(r.skeleton.bones.length).toBeGreaterThanOrEqual(48);
    const skin = r.skin;
    expect(skin.isSkinnedMesh).toBe(true);
    const weights = skin.geometry.getAttribute('skinWeight');
    let mixed = 0;
    for (let j = 0; j < weights.count; j++) {
      if (weights.getY(j) > 0.001) mixed++;
      if (Math.abs(weights.getX(j) + weights.getY(j) + weights.getZ(j) + weights.getW(j) - 1) > 1e-5)
        throw Error('权重未归一');
    }
    expect(mixed).toBeGreaterThan(60);
  }
  let prev = 0;
  for (let i = 0; i <= 384; i++) {
    const time = i / 24;
    const table = tableAt(stage, s, time)!;
    if (table.ink + 1e-6 < prev) throw Error('签字回退');
    prev = table.ink;
    for (const rig of rigs) {
      const report = rig.solve(stage, s, time, table);
      for (const item of report.contacts) {
        if (item.error > worst) {
          worst = item.error;
          worstWhen = [rig.actor.name, item.label, time].join(' ');
        }
        visibleMotion++;
      }
      expect(Number.isFinite(rig.bones.Head.position.y)).toBe(true);
    }
  }
  expect(visibleMotion).toBeGreaterThan(200);
  expect(worst, '指尖目标 ' + worstWhen).toBeLessThan(0.012);
});

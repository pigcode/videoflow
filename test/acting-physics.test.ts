import { describe, it, expect } from 'vitest';
import { Vector3 } from 'three';
import { directScript, validatePerformance } from '../src/shared/acting/score';
import { Performer } from '../src/shared/acting/body';
import { endOf } from '../src/shared/acting/types';
import { castAt, tableAt, yawed } from '../src/shared/acting/step';
import { dialogueScene } from '../src/shared/staging';
import { starterStage } from '../src/shared/stage-tools';
import { interpretMovement } from '../src/main/stage3d/local-director';
const room = dialogueScene('room', ['甲', '乙']);
const player = room.actors[0];
const line = '甲说话，低头签字，把表递给乙。乙接过纸张收进文件夹。';

describe('骨架运动与道具接触', () => {
  it('递出与接收有接触重叠，手臂不伸长，双袖和手指不穿桌，签字时笔尖随纸面', () => {
    const score = directScript(room, line);
    const rigs = room.actors.filter((a) => a.kind === 'character').map((a, i) => new Performer(a, i));
    const sign = score.actions.find((a) => a.kind === 'sign')!;
    let shared = 0,
      tableGap = Infinity,
      drift = 0,
      handGap = Infinity,
      tip = 0,
      jump = 0;
    const last = new Map<string, Vector3>();
    for (let frame = 0; frame < 384; frame++) {
      const t = frame / 24,
        q = tableAt(room, score, t)!;
      const labels: string[] = [];
      if (t >= sign.start && t < endOf(sign))
        tip = Math.max(tip, new Vector3(...q.nib).distanceTo(new Vector3(...q.inkPoint)));
      for (const rig of rigs) {
        const p = rig.solve(room, score, t, q);
        labels.push(...p.contacts.map((c) => c.label));
        const get = (name: string, len = 0) => rig.bones[name].localToWorld(new Vector3(0, 0, len));
        for (const side of ['Left', 'Right']) {
          const elbow = get(side + 'ForeArm'),
            wrist = get(side + 'Hand');
          drift = Math.max(
            drift,
            Math.abs(elbow.distanceTo(wrist) - 0.284),
            Math.abs(get(side + 'Arm').distanceTo(elbow) - 0.308),
          );
          tableGap = Math.min(tableGap, elbow.y - 0.056 - q.origin[1], wrist.y - 0.034 - q.origin[1]);
          for (const [digit, len] of Object.entries({
            Thumb: 0.023,
            Index: 0.019,
            Middle: 0.021,
            Ring: 0.019,
            Pinky: 0.016,
          })) {
            const marker = get(side + 'Hand' + digit + '3', len);
            handGap = Math.min(handGap, marker.y - q.origin[1] - (digit === 'Thumb' ? 0.011 : 0.009));
          }
          const key = rig.index + side;
          if (last.has(key)) jump = Math.max(jump, wrist.distanceTo(last.get(key)!));
          last.set(key, wrist);
        }
      }
      if (labels.includes('push') && labels.includes('receive')) shared++;
    }
    expect(shared).toBeGreaterThanOrEqual(6);
    expect(drift).toBeLessThan(1e-5);
    expect(tip).toBeLessThan(1e-5);
    expect(handGap).toBeGreaterThan(-0.001);
    expect(tableGap).toBeGreaterThan(0);
    expect(jump).toBeLessThan(0.077);
  });
  it('旋转整套桌椅后，左手写字与右手递出共用同一份道具坐标', () => {
    const rot = 1.07;
    const moved = {
      ...room,
      actors: room.actors.map((a) => ({
        ...a,
        pos: yawed(rot, a.pos),
        rot: [a.rot[0], rot + a.rot[1], a.rot[2]] as [number, number, number],
      })),
    };
    const opts = {
      decision: {
        writer: '乙',
        receiver: '甲',
        document: '文件',
        sign: 'left',
        pass: 'right',
        receive: 'left',
        file: 'left',
      } as const,
    };
    const score = directScript(room, line, opts);
    const other = directScript(moved, line, opts);
    const cast = moved.actors.filter((a) => a.kind === 'character').map((a, i) => new Performer(a, i));
    let max = 0;
    for (let i = 0; i <= 96; i++) {
      const t = i / 6,
        p = tableAt(room, score, t)!,
        q = tableAt(moved, other, t)!;
      for (const key of ['nib', 'page', 'handle', 'coverEdge', 'catchPoint'] as const) {
        const destination = yawed(rot, p[key]);
        expect(new Vector3(...destination).distanceTo(new Vector3(...q[key]))).toBeLessThan(0.00001);
      }
      for (const rig of cast)
        for (const c of rig.solve(moved, other, t, q).contacts) max = Math.max(max, c.error);
    }
    expect(max).toBeLessThan(0.01);
  });
  it('文件交接或演员位置无效时阻止误录，姿态采样不依赖上次进度', () => {
    const score = directScript(room, line);
    const rig = new Performer(player, 0);
    const at = (t: number) => {
      rig.solve(room, score, t, tableAt(room, score, t));
      return rig.bones.RightHand.matrixWorld.elements.slice();
    };
    const first = at(7.9);
    at(12.31);
    at(1.52);
    expect(at(7.9)).toEqual(first);
    score.actions.push({ ...score.actions.find((a) => a.kind === 'pass')!, start: 14 });
    expect(validatePerformance(room, score).join()).toContain('一次文件交接');
    expect(() =>
      directScript(room, line, {
        actions: [{ actorId: '甲', kind: 'move', to: [0, 0, 0], start: 0, duration: 2 }],
      }),
    ).toThrow('坐姿');
  });
  it('走位优先服从台本坐标，落地后指向目标并逐渐收手', () => {
    const stage = starterStage('s', '16:9', [{ name: '甲' }, { name: '乙' }]);
    const text = '甲走向(0.18, 0.63)，看向乙。甲右手指向乙，然后收回右手。乙点头。';
    const actions = [
      ['甲', 'move', 'left'],
      ['甲', 'gaze', '乙'],
      ['甲', 'point', '乙', 'right'],
      ['甲', 'relax', 'right'],
      ['乙', 'nod'],
    ];
    const local = interpretMovement(stage, text, { actions }, 12);
    for (const track of [local, directScript(stage, text)]) {
      expect(track.actions.map((c) => c.kind)).toEqual(['move', 'gaze', 'point', 'relax', 'nod']);
      const actor = stage.actors[0],
        rig = new Performer(actor, 0);
      expect(castAt(stage, track, actor, track.seconds).pos).toEqual([0.18, actor.pos[1], 0.63]);
      const relief = track.actions.find((c) => c.kind === 'relax')!;
      const y = (t: number) => {
        rig.solve(stage, track, t, null);
        return rig.bones.RightHand.getWorldPosition(new Vector3()).y;
      };
      expect(y(relief.start) - y(endOf(relief))).toBeGreaterThan(0.38);
      expect(Math.abs(y(relief.start - 0.001) - y(relief.start + 0.001))).toBeLessThan(0.01);
    }
  });
});

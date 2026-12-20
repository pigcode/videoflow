import { describe, expect, it } from 'vitest';
import { dialogueScene } from '../src/shared/staging';
import { directScript, meetingExample } from '../src/shared/acting/score';
import { planShots, frameInShot, renderSize } from '../src/shared/control/plan';
import { takeAt } from '../src/shared/control/lens';
import { tableAt } from '../src/shared/acting/step';
const room = dialogueScene('room', ['甲', '乙']);
const score = directScript(room, meetingExample);
describe('预演转绘，按原帧号回剪', () => {
  it('竖屏九个镜头不变速、无重帧，笔尖机位保留 up，交接七帧完整落在同一镜头', () => {
    const shots = planShots(room, score, '9:16');
    expect(shots.every((shot) => shot.mode === 'depth')).toBe(true);
    expect(planShots(room, score, '9:16', 'pose').every((shot) => shot.mode === 'pose')).toBe(true);
    expect(shots.map((s) => s.end - s.start)).toEqual([25, 25, 79, 29, 54, 25, 80, 44, 23]);
    const indexes: number[] = [];
    for (const s of shots) {
      expect(s.length).toBe(124);
      expect(s.length % 17).toBe(5);
      expect(s.head + s.end - s.start + s.tail).toBe(s.length);
      for (let f = 0; f < s.length; f++) {
        const x = frameInShot(room, score, s, f, '9:16');
        expect(x.cam.name).toBe(s.name);
        if (!x.keep) continue;
        const t = x.frame / 24;
        indexes.push(x.frame);
        expect(x.cam).toEqual(takeAt(room, score, tableAt(room, score, t), t, 9 / 16));
      }
    }
    expect(indexes).toEqual(Array.from({ length: 384 }, (_, i) => i));
    expect(shots[4]).toMatchObject({ start: 158, end: 212, head: 35, tail: 35, mode: 'depth' });
    expect(shots.filter((x) => x.start <= 192 && x.end > 186)).toHaveLength(1);
    expect(frameInShot(room, score, shots[2], 49, '9:16').cam.up).toBeTruthy();
  });
  it('短片只在缺帧处保持动作，长镜头切在有效范围，人工同名切点不丢失', () => {
    const short = directScript(room, meetingExample, {
      seconds: 2,
      cuts: [
        { start: 0, cameraId: 'main', label: '重名' },
        { start: 0.87, cameraId: 'close-a', label: '重名' },
      ],
    });
    const parts = planShots(room, short, '9:16');
    expect(parts).toHaveLength(2);
    expect(frameInShot(room, short, parts[1], 123, '9:16').frame).toEqual(47);
    const long = directScript(room, meetingExample, { seconds: 48, cuts: [{ start: 0, cameraId: 'main' }] });
    const list = planShots(room, long, '9:16');
    expect(list.every((s) => s.length <= 345 && s.length >= 124 && s.length % 17 === 5)).toBe(true);
    expect(list.reduce((n, s) => n + s.end - s.start, 0)).toBe(48 * 24);
    expect(renderSize('9:16', 'preview')).toEqual([576, 1024]);
    expect(renderSize('9:16', 'detail')).toEqual([864, 1536]);
  });
});

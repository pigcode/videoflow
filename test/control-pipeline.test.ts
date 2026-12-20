import { expect, describe, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dialogueScene } from '../src/shared/staging';
import { planShots, type TransferSettings } from '../src/shared/control/plan';
import { directScript, meetingExample } from '../src/shared/acting/score';
import { checkGraph, dualControl, jobGraph, documentComposite } from '../src/main/control/graph';
import type { ControlFrame } from '../src/shared/control/tracks';
import type { ShotFiles, TransferRecord } from '../src/shared/control/types';
import { buildMinimaxH3Ref2vaWorkflow } from '../src/main/providers/comfyui';
import { catalog, freezeAssets, indexVersion, infoOf, releasePath, vault } from '../src/main/control/library';
import { deviations, samples } from '../src/main/control/compare';
import { restage } from '../src/shared/control/reuse';
import { orderFingerprint } from '../src/main/orders/dependencies';

const scene = dialogueScene('room', ['甲', '乙']);
scene.performance = directScript(scene, meetingExample);
const settings: TransferSettings = {
  steps: 8,
  aspect: '9:16',
  mode: 'auto',
  density: 'preview',
  seed: 33,
  strength: 1,
  sound: true,
  style: { cast: [], direction: '' },
};
const handoff = planShots(scene, scene.performance, '9:16')[4];
const shot: ShotFiles = {
  ...handoff,
  clips: { depth: 'd.mp4', pose: 'p.mp4', clay: 'c.mp4', matte: 'm.mp4' },
  refs: ['a.jpg'],
  voices: ['a.wav'],
  sound: 'line.wav',
  workflow: '',
  seed: 33,
  prompt: '交接',
  tracks: '',
  repairs: {},
  check: '',
  still: 'x.jpg',
};
describe('本地转绘工作流', () => {
  it('原对白按帧注入，首个保留帧锚在预留区间之后，采样器用同一个受控模型', () => {
    const wf = jobGraph(shot, settings, undefined, 'approved.png');
    expect(wf['110'].inputs).toMatchObject({ frame_idx: 35, image: ['21', 0] });
    expect(wf['112'].inputs).toMatchObject({ positive: ['110', 0], audio: ['111', 0], frame_idx: 0 });
    expect(wf['16'].inputs.audio).toEqual(['111', 0]);
    expect(wf['9'].inputs.conditioning).toEqual(['112', 0]);
    expect(wf['9'].inputs.model).toEqual(wf['12'].inputs.model);
    expect(wf['101'].inputs.file).toBe(shot.clips.depth);
    expect(wf['8'].inputs.length).toBe(124);
    const silent = jobGraph({ ...shot, sound: undefined }, settings);
    expect(silent['112']).toBeUndefined();
    expect(silent['16'].inputs.audio).toEqual(['15', 0]);
    expect(() =>
      buildMinimaxH3Ref2vaWorkflow({
        prompt: '',
        refAudios: [],
        refImages: [],
        steps: 8,
        seed: 1,
        width: 576,
        height: 1024,
        length: 124,
        motion: { kind: 'pose', path: 'a.mp4', strength: 1, anchorFrame: 124 },
      }),
    ).toThrow('定帧');
  });
  it('主定帧和动作完成图依次作为引导，保留声音并拒绝无效帧号', () => {
    const build = (frame: number, anchorIndex?: number) =>
      buildMinimaxH3Ref2vaWorkflow({
        refImages: ['before.png'],
        prompt: '',
        refAudios: [],
        steps: 8,
        seed: 7,
        width: 576,
        height: 1024,
        length: 124,
        anchorIndex,
        motion: {
          path: 'depth.mp4',
          kind: 'depth',
          anchorFrame: 22,
          strength: 1,
          audioPath: 'voice.wav',
          actionGuide: { path: 'signed.png', frame },
        },
      });
    const g = build(96, 0);
    expect(g['110'].inputs.frame_idx).toBe(22);
    expect(g['114']).toMatchObject({ class_type: 'LoadImage', inputs: { image: 'signed.png' } });
    expect(g['115']).toMatchObject({
      class_type: 'MiniMaxH3AddGuide',
      inputs: { image: ['114', 0], positive: ['110', 0], frame_idx: 96 },
    });
    expect(g['112'].inputs.positive).toEqual(['115', 0]);
    expect(g['9'].inputs.conditioning).toEqual(['112', 0]);
    for (const f of [1, 22, 124, 34.5]) expect(() => build(f, 0)).toThrow('动作完成帧');
    expect(() => build(96)).toThrow('动作完成帧');
  });
  it('检查图无需模型，双控图连接两个补丁，局部修复使用真人底片并在解码后恢复遮罩外像素', () => {
    const graph = checkGraph(shot);
    expect(graph['42'].inputs).toMatchObject({ batch_index: 35, length: 54 });
    expect(Object.values(graph).some((o) => o.class_type.includes('Sampler'))).toBe(false);
    const both = dualControl(shot, settings);
    expect(both['153'].inputs.model).toEqual(['104', 0]);
    expect(both['9'].inputs.model).toEqual(['153', 0]);
    expect(both['150'].inputs.file).toBe('p.mp4');
    for (const [kind, c] of [
      ['hands', 'red'],
      ['face', 'blue'],
      ['paper', 'green'],
    ] as const) {
      const r = jobGraph(shot, settings, kind);
      expect(r['130'].inputs.file).toBe('S05_candidate.mp4');
      expect(r['134'].inputs.channel).toBe(c);
      expect(r['104'].inputs.source_video).toEqual(['131', 0]);
      expect(r['136'].inputs).toMatchObject({ destination: ['131', 0], source: ['14', 0], mask: ['135', 0] });
    }
    const plate = documentComposite(shot);
    expect(plate['134'].inputs.channel).toBe('green');
    expect(plate['136'].inputs.source).toEqual(['141', 0]);
    expect(plate['104']).toBeUndefined();
  });
  it('沿用动作时不复用旧演员签名或声轨，保留新片场演员', () => {
    const original = structuredClone(scene),
      other = dialogueScene('b', ['丙', '丁']);
    original.performance!.stationery!.strokes = [
      [
        [0.1, 0.3],
        [0.5, 0.7],
      ],
    ];
    original.performance!.dialogue = 'dialogue.wav';
    const copy = restage(original, other);
    expect(copy.stationery?.strokes).toBeUndefined();
    expect(copy.dialogue).toBeUndefined();
    expect(copy.actions).toHaveLength(original.performance!.actions.length);
    expect(copy.id).not.toBe(original.performance!.id);
  });
  it('采样强制覆盖七帧交接，手部偏移只提示复核', () => {
    const frames = Array.from({ length: 124 }, (_, i) => ({
      index: i,
      people: [{ contacts: i >= 63 && i < 70 ? [{ action: 'push' }, { action: 'receive' }] : [] }],
    })) as unknown as ControlFrame[];
    expect(samples(shot, frames).filter((f) => f.index >= 63 && f.index < 70)).toHaveLength(7);
    const f = {
      index: 64,
      canvas_width: 576,
      canvas_height: 1024,
      people: [
        {
          pose_keypoints_2d: [],
          hand_left_keypoints_2d: [],
          hand_right_keypoints_2d: Array(21).fill([106, 244, 1]).flat(),
        },
      ],
    } as unknown as ControlFrame;
    expect(
      deviations(f, { faces: [], palms: [{ x: 0.9, y: 0.92, w: 0.1, h: 0.1, score: 1 }] }).flags,
    ).toContain('手部位置偏移');
  });
  it('角色参考按内容去重，改素材、对白或锚定帧都会触发新版本', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vf-shelf-'));
    try {
      const write = (name: string, v: string) => writeFileSync(join(root, name), v);
      write('a.jpg', 'same');
      write('b.jpg', 'same');
      write('voice.wav', 'abc');
      write('p.mp4', 'video');
      const a = await vault(root, 'portrait', '甲', 'a.jpg'),
        b = await vault(root, 'portrait', '乙', 'b.jpg');
      expect(a.path).toBe(b.path);
      write('b.jpg', 'changed');
      expect((await vault(root, 'portrait', '乙', 'b.jpg')).path).not.toBe(a.path);
      expect(readFileSync(join(root, a.path), 'utf8')).toBe('same');
      const key = (frame: number) =>
        orderFingerprint(root, 'comfy', 'H3', {
          motion: { kind: 'pose', path: 'p.mp4', strength: 1, audioPath: 'voice.wav', anchorFrame: frame },
        });
      const before = await key(1);
      expect(await key(2)).not.toEqual(before);
      write('voice.wav', 'def');
      expect(await key(1)).not.toEqual(before);
      const folder = join(root, 'test');
      mkdirSync(join(folder, 'inputs'), { recursive: true });
      const assets = await freezeAssets(
        root,
        scene,
        { cast: [{ actorId: 'actor-a', portrait: 'a.jpg', description: '' }], set: 'a.jpg', direction: '' },
        folder,
      );
      const entry = {
        ...assets,
        id: 'control-deadbeef',
        episodeId: 'episode',
        path: releasePath('episode', 'control-deadbeef'),
      } as TransferRecord;
      await indexVersion(root, infoOf(entry));
      expect((await catalog(root)).unique).toEqual(1);
      await expect(vault(root, 'portrait', '甲', '../a.jpg')).rejects.toThrow();
    } finally {
      rmSync(root, { force: true, recursive: true });
    }
  });
});

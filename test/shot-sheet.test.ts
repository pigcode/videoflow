import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { requiredFiles, sheetNodes, sheetSchema } from '../src/shared/shot-sheet';
import { resolveNodeInputs } from '../src/main/orders/fingerprint';
import type { CanvasNode } from '@shared/studio-types';
import { buildMinimaxH3Ref2vaWorkflow } from '../src/main/providers/comfyui';
import { chooseWebA100 } from '../src/main/compute/a100';
import weights from '../src/main/control/weights.json';

const plan = {
  format: 'videoflow-shots-v1',
  title: '谈话',
  shots: [
    {
      id: 'A01',
      scene: '会议室',
      title: '抬头',
      frames: 124,
      start: 12,
      end: 96,
      seed: 100,
      prompt: '看向对面',
      audio: 'speech.wav',
      images: ['room.jpg'],
      subtitles: [{ start: 0, end: 84, text: '早上好' }],
    },
  ],
};

it('接镜首帧跟随参考图而非位序，不能自动使用共享库人脸或已缺失的文件', () => {
  const input = { ...plan.shots[0], images:['room.jpg','last.png'], anchorImage:'last.png' };
  const sheet = sheetSchema.parse({ ...plan, shots:[input] });
  const files = new Map(requiredFiles(sheet).map(f=>[f,'ep/'+f]));
  const [op]=sheetNodes(sheet,[],files);
  if (op.type !== 'addNode') throw Error('需要镜头');
  const node = { ...op.node, id:'A', takes:[] } as CanvasNode;
  expect(resolveNodeInputs(node,null).anchorIndex).toBe(1);
  node.video!.refImages.reverse();
  expect(resolveNodeInputs(node,null).anchorIndex).toBe(0);
  node.video!.anchorImage=null;
  expect(resolveNodeInputs(node,null).anchorIndex).toBeUndefined();
  for (const patch of [{anchorImage:'orphan.jpg'},{images:['last.png','last.png']}]){
    expect(sheetSchema.safeParse({...plan,shots:[{...input,...patch}]}).success).toBe(false);
  }
});

it('单独对白进入 H3 时间引导，不调用姿态或深度模型', () => {
  const g = buildMinimaxH3Ref2vaWorkflow({
    prompt: '室内',
    steps: 8,
    width: 576,
    height: 1024,
    length: 124,
    seed: 75,
    refImages: ['speaker.png'],
    refAudios: ['actor.wav'],
    motion: { kind: 'dialogue', path: 'words.wav', strength: 1 },
  });
  expect(g['111'].inputs.audio).toBe('words.wav');
  expect(g['16'].inputs.audio).toEqual(['111', 0]);
  expect(g['9'].inputs.conditioning).toEqual(['112', 0]);
  expect(g['104']).toBeUndefined();
  expect(g['101']).toBeUndefined();
  expect(g['15']).toBeUndefined();
});
it('保留独立入出点与相对字幕时间，拒绝目录穿越、错帧和重复镜号', () => {
  const sheet = sheetSchema.parse(plan);
  expect(requiredFiles(sheet).sort()).toEqual(['room.jpg', 'speech.wav']);
  const files = new Map(requiredFiles(sheet).map((f) => [f, 'episode/' + f]));
  expect(sheetNodes(sheet, [], files)).toMatchObject([
    {
      type: 'addNode',
      node: {
        video: { mode: 'Ref2va', motion: { kind: 'dialogue', path: 'episode/speech.wav' } },
        shotMeta: { trimStartSec: 0.5, trimEndSec: 4, subtitles: [{ startSec: 0, endSec: 3.5 }] },
      },
    },
  ]);
  expect(() => sheetNodes(sheet, [], new Map())).toThrow('缺少');
  for (const patch of [
    { id: './X' },
    { audio: '../a.wav' },
    { images: ['/a.jpg'] },
    { frames: 125 },
    { end: 1240 },
    { end: 95 },
  ])
    expect(sheetSchema.safeParse({ ...plan, shots: [{ ...plan.shots[0], ...patch }] }).success).toBe(false);
  expect(sheetSchema.safeParse({ ...plan, shots: [...plan.shots, ...plan.shots] }).success).toBe(false);
  sheet.shots[0].people.push({ name: '未锁角色', use: 'face' });
  expect(() => sheetNodes(sheet, [], files)).toThrow('需先');
});
it('只认网页 A100，避免多卡误选和型号降级', () => {
  const web = '[?] current-vm | Hardware: A100 | Shape: High-RAM | Variant: GPU';
  const other = '[?] other-vm | Hardware: A100 | Shape: Standard | Variant: GPU';
  const named = '[work] existing-cli | Hardware: A100 | Shape: Standard | Variant: GPU';
  const listing = [web, other, named].join('\n');
  expect(chooseWebA100(named)).toBeUndefined();
  expect(chooseWebA100(web.replace('A100', 'T4'))).toBeUndefined();
  expect(() => chooseWebA100(listing)).toThrow('多台');
  const match = chooseWebA100(web)!;
  expect(chooseWebA100(listing, match.name)).toEqual(match);
  expect(() => chooseWebA100(other, match.name)).toThrow('断开');
  expect(() => chooseWebA100(listing, 'vf-a100')).toThrow('网页');
});
it('内置脚本与单元笔记本一致，所有模型沿用已核对的修订版、字节数和哈希', () => {
  const root = resolve('resources/templates');
  const source = readFileSync(resolve(root, 'colab_web_a100.py'), 'utf8').replaceAll('\r\n', '\n');
  const book = JSON.parse(readFileSync(resolve(root, 'colab_web_a100.ipynb'), 'utf8'));
  expect(book.metadata.colab.gpuType).toBe('A100');
  expect(book.cells[1].source.join('')).toBe(source);
  expect(source.indexOf('require_a100(name)')).toBeLessThan(source.indexOf('"git", "clone"'));
  expect(source).toContain('--without-pip');
  for (const item of weights)
    for (const part of [item.revision, item.target, item.sha256, item.bytes])
      expect(source).toContain(String(part));
});

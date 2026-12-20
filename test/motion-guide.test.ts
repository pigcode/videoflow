import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import { buildMinimaxH3Fl2vaWorkflow, buildMinimaxH3Ref2vaWorkflow } from '../src/main/providers/comfyui';
import { orderFingerprint } from '../src/main/orders/dependencies';
import { exportBatchPackage } from '../src/main/orders/batch';
import { VideoFlowDb } from '../src/main/db';
import { StudioStore } from '../src/main/studio/store';
import type { VideoNodeParams } from '../src/shared/studio-types';

const args = { width: 768, height: 1344, steps: 8, length: 175, prompt: '对谈', seed: 12 };
const motion = { kind: 'pose' as const, path: 'take-pose.mp4', strength: 0.75 };

it('姿态和深度引导连接到参考与首尾帧工作流，保留原来的图片、声音和采样配置', () => {
  const ref = buildMinimaxH3Ref2vaWorkflow({
    ...args,
    refImages: ['room.png', 'role.png'],
    refAudios: ['voice.wav'],
    motion,
  });
  const pair = buildMinimaxH3Fl2vaWorkflow({
    ...args,
    firstFrame: 'first.png',
    lastFrame: 'last.png',
    motion: { ...motion, kind: 'depth' },
  });
  for (const graph of [ref, pair]) {
    const patch = Object.entries(graph).find(([, n]) => n.class_type === 'MiniMaxH3FunControlNetApply');
    expect(patch).toBeDefined();
    expect(patch![1].inputs).toMatchObject({
      model: ['2', 0],
      vae: ['4', 0],
      strength: 0.75,
      start_percent: 0,
      end_percent: 1,
    });
    const components = graph[(patch![1].inputs.control_video as [string, number])[0]];
    expect(components.class_type).toBe('GetVideoComponents');
    expect(graph[(components.inputs.video as [string, number])[0]].inputs.file).toBe(motion.path);
    for (const step of Object.values(graph).filter(
      (n) => n.class_type === 'BasicGuider' || n.class_type === 'BasicScheduler',
    )) {
      expect(step.inputs.model).toEqual([patch![0], 0]);
    }
  }
  expect(ref['8'].inputs['ref_audios.ref_audio_0']).toBeTruthy();
  expect(ref['8'].inputs['ref_images.ref_image_1']).toBeTruthy();
  expect(pair['7'].inputs.last_frame).toBeTruthy();
});
it('排练视频先按人检测再逐帧绘制骨架，保留原构图和声音参考', () => {
  const wf = buildMinimaxH3Ref2vaWorkflow({
    ...args,
    refImages: ['frame.png'],
    refAudios: ['speaker.wav'],
    motion: { ...motion, kind: 'rehearsal' },
  });
  const node = (link: unknown) => wf[(link as [string, number])[0]];
  const control = Object.values(wf).find((n) => n.class_type === 'MiniMaxH3FunControlNetApply')!;
  const draw = node(control.inputs.control_video);
  expect(draw.class_type).toBe('SDPoseDrawKeypoints');
  const pose = node(draw.inputs.keypoints);
  expect(pose.class_type).toBe('SDPoseKeypointExtractor');
  expect(node(pose.inputs.vae).class_type).toBe('CheckpointLoaderSimple');
  expect(pose.inputs.vae).toEqual([expect.any(String), 2]);
  const detector = node(pose.inputs.bboxes);
  expect(detector.inputs.class_name).toBe('person');
  expect(detector.inputs.image).toEqual(pose.inputs.image);
  expect(node(pose.inputs.image).class_type).toBe('GetVideoComponents');
  expect(wf['8'].inputs['ref_audios.ref_audio_0']).toBeTruthy();
});
it('已核对尾帧用作第 0 帧引导，引用原图片节点并保留人物、声音和姿态控制', () => {
  const graph = buildMinimaxH3Ref2vaWorkflow({
    ...args,
    refImages: ['face.png', 'tail.png'],
    refAudios: ['speaker.wav'],
    anchorIndex: 1,
    motion,
  });
  const guide = graph[(graph['9'].inputs.conditioning as string[])[0]];
  expect(guide.class_type).toBe('MiniMaxH3AddGuide');
  expect(guide.inputs).toMatchObject({
    positive: ['8', 0],
    latent: ['8', 1],
    vae: ['4', 0],
    image: ['21', 0],
    frame_idx: 0,
  });
  expect(graph['21'].inputs.image).toBe('tail.png');
  expect(graph['9'].inputs.model).toEqual(['104', 0]);
  expect(graph['8'].inputs['ref_audios.ref_audio_0']).toBeTruthy();
  expect(() =>
    buildMinimaxH3Ref2vaWorkflow({ ...args, refImages: [], refAudios: [], anchorIndex: 0 }),
  ).toThrow('尾帧');
});
it('引导视频进入离线包与防重计算，修改深度强度不复用旧订单', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vf-motion-'));
  const db = new VideoFlowDb(':memory:');
  try {
    const store = new StudioStore(db);
    const {
      series: { id: s },
      index: { rootPath },
    } = await store.createSeries({ name: '片场', parentDir: root });
    const {
      episode: { id: e },
      canvas,
    } = await store.createEpisode(s, '单集');
    mkdirSync(join(rootPath, 'library'), { recursive: true });
    const guide = { ...motion, path: 'library/guide.mp4' };
    writeFileSync(join(rootPath, guide.path), 'control-video');
    const key = (strength: number) =>
      orderFingerprint(rootPath, 'comfy', 'h3', { motion: { ...guide, strength } });
    const one = await key(0.5);
    expect(await key(0.75)).not.toBe(one);
    writeFileSync(join(rootPath, guide.path), 'different-video');
    expect(await key(0.5)).not.toBe(one);
    await store.mutateCanvas(s, e, canvas.revision, [
      {
        type: 'addNode',
        node: {
          kind: 'Video',
          id: 'shot',
          title: '双人',
          prompt: '同室',
          video: { mode: 'Ref2va', motion: guide } as VideoNodeParams,
        },
      },
    ]);
    const pack = await exportBatchPackage(store, s, e, { nodeIds: ['shot'] });
    const [job] = JSON.parse(readFileSync(join(pack.batchDir, 'batch_jobs.json'), 'utf8'));
    const wf = JSON.parse(readFileSync(join(pack.batchDir, 'workflows', job.id + '.json'), 'utf8'));
    expect(job.controls).toHaveLength(1);
    expect(readFileSync(join(pack.batchDir, 'inputs', job.controls[0]), 'utf8')).toBe('different-video');
    expect(Object.values(wf)).toContainEqual(
      expect.objectContaining({ class_type: 'LoadVideo', inputs: { file: job.controls[0] } }),
    );
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

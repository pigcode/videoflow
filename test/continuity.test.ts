import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import { dialogueScene, stageView, stagePlan, selectCamera, type BlockingPlan } from '../src/shared/staging';
import {
  assessShot,
  decideReview,
  gateForGeneration,
  gateForOutput,
  takeSignature,
} from '../src/main/continuity/gate';
import { batchChoices } from '../src/shared/continuity';
import { preflightShot, resolveNodeInputs } from '../src/main/orders/fingerprint';
import type { StudioStore } from '../src/main/studio/store';
import type { CanvasNode, CanvasDocument, StoryEntity, NodeTake } from '../src/shared/studio-types';

const folders: string[] = [];
afterEach(() => {
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function setup() {
  const root = mkdtempSync(join(tmpdir(), 'vf-cues-'));
  folders.push(root);
  for (const f of ['key.png', 'next.png', 'prop.png', 'take.mp4', 'layout.png'])
    writeFileSync(join(root, f), f);
  const scene = dialogueScene('test', ['甲', '乙']);
  const plan = (cam: string) =>
    stagePlan({
      id: 'snap' + cam,
      label: '构图',
      assetRelPath: 'layout.png',
      createdAt: '',
      view: stageView(selectCamera(scene, cam), 1080, 1920),
    });
  const shot = (id: string, i: number, blocking: BlockingPlan): CanvasNode => ({
    id,
    kind: 'Video',
    title: id,
    position: { x: 0, y: 0 },
    prompt: '对话',
    takes: [],
    status: 'idle',
    stale: false,
    video: {
      mode: 'Ref2va',
      fps: 24,
      lengthFrames: 124,
      width: 768,
      height: 1344,
      steps: 4,
      seed: 1,
      refImages: [],
      refAudios: [],
      nativeAudio: true,
    },
    shotMeta: { shotIndex: i, sceneLabel: '房间', dialogue: '', subtitles: [], audioDuckBgm: true, blocking },
  });
  const left = shot('one', 1, plan('main')),
    right = shot('two', 2, plan('close-a'));
  const canvas: CanvasDocument = {
    schemaVersion: 1,
    id: 'main',
    seriesId: 's',
    episodeId: 'e',
    revision: 'v',
    updatedAt: '',
    nodes: [left, right],
    edges: [],
  };
  return { root, canvas, left, right, plan };
}

describe('分镜审核与场记', () => {
  it('调度按可见角色取正脸，只有发言人注入声线，参考变更要重审', () => {
    const { root, left, right, canvas } = setup();
    const context: Awaited<ReturnType<StudioStore['generationContext']>> = {
      seriesLock: null,
      bible: '',
      entities: ['a', 'b'].map(
        (id) =>
          ({
            id,
            kind: 'Character',
            name: id,
            images: [{ role: 'Primary', assetPath: id + '.png' }],
            voiceAnchors: [{ isDefault: true, assetPath: id + '.wav' }],
          }) as StoryEntity,
      ),
    };
    for (const n of [left, right]) {
      const p = n.shotMeta!.blocking!;
      p.view.actors[0].entityId = 'a';
      p.view.actors[1].entityId = 'b';
      p.beats[0].speakerId = 'actor-b';
      p.keyframePath = 'key.png';
      n.shotMeta!.dialogue = '新的承诺书。';
    }
    const refs = resolveNodeInputs(left, canvas, context);
    expect(refs.refImages).toEqual(['a.png', 'b.png', 'key.png']);
    expect(refs.refAudios).toEqual(['b.wav']);
    expect(refs.effectivePrompt).toContain('<Audio 1>');
    expect(refs.effectivePrompt).toContain('新的承诺书');
    right.shotMeta!.blocking!.keyframePath = 'next.png';
    const offscreen = resolveNodeInputs(right, canvas, context);
    expect(offscreen.refImages).toEqual(['a.png', 'next.png']);
    expect(offscreen.refAudios).toEqual(['b.wav']);
    right.review = decideReview(right, canvas, root, 'keyframe', 'approved', '', context);
    expect(gateForGeneration(right, canvas, root, context)).toHaveLength(0);
    context.entities[0].images[0].assetPath = 'new.png';
    expect(gateForGeneration(right, canvas, root, context).join()).toContain('变更');
  });
  it('同机位续拍要核对实际相机位置、尾段所选版本和裁剪，改名不改变构图', () => {
    const { root, left, right, canvas, plan } = setup();
    left.outputPath = 'take.mp4';
    left.review = decideReview(left, canvas, root, 'take', 'approved', '已确认');
    const next = (right.shotMeta!.blocking = plan('main'));
    next.entry = 'continuous';
    next.tail = { nodeId: left.id, signature: takeSignature(left, canvas, root), path: 'key.png' };
    next.keyframePath = 'key.png';
    next.view.camera.name = '改名';
    expect(assessShot(right, canvas, root).errors).toEqual([]);
    next.view.camera.pos[1] += 0.2;
    expect(assessShot(right, canvas, root).errors.join()).toContain('机位');
    next.view.camera.pos[1] -= 0.2;
    left.shotMeta!.trimEndSec = 1;
    expect(assessShot(right, canvas, root).errors.join()).toContain('尾帧');
  });
  it('不同视频版本分别保留结论和意见，替换同名素材会失效，自由镜头退回后也禁用', () => {
    const { root, canvas, left } = setup();
    left.takes = ['v1', 'v2'].map((takeId) => ({ takeId, outputAssets: ['take.mp4'] }) as NodeTake);
    left.selectedTakeId = 'v1';
    left.review = decideReview(left, canvas, root, 'take', 'approved', '第一版');
    left.selectedTakeId = 'v2';
    left.review = decideReview(left, canvas, root, 'take', 'rejected', '第二版');
    left.selectedTakeId = 'v1';
    expect(assessShot(left, canvas, root).take.note).toBe('第一版');
    expect(gateForOutput(left, canvas, root)).toBeNull();
    writeFileSync(join(root, 'take.mp4'), '新视频');
    expect(gateForOutput(left, canvas, root)).toContain('复核');
    left.shotMeta!.blocking = null;
    left.review = decideReview(left, canvas, root, 'take', 'rejected', '多了一只手');
    expect(gateForOutput(left, canvas, root)).toContain('重拍');
  });
  it('同一张参考图被挪给反打机位或另一个道具状态时，在关键帧环节提出复核', () => {
    const { root, canvas, left, right, plan } = setup();
    left.shotMeta!.blocking!.keyframePath = 'key.png';
    right.shotMeta!.blocking!.keyframePath = 'next.png';
    writeFileSync(join(root, 'next.png'), 'key.png');
    expect(assessShot(right, canvas, root).notes.join()).toContain('另一机位');
    const second = (right.shotMeta!.blocking = plan('main'));
    second.keyframePath = 'next.png';
    second.props[0].start = '已签名';
    left.shotMeta!.blocking!.props[0].end = '已签名';
    expect(assessShot(right, canvas, root).notes.join()).toContain('同图');
  });
  it('离线包默认只选择可拍的镜头，未通过审核和已有成片的镜头不占用生成额度', () => {
    const { left, right, root, canvas } = setup();
    const choices = () =>
      batchChoices(
        canvas,
        canvas.nodes.map((n) => assessShot(n, canvas, root)),
      );
    expect(choices().map((c) => c.enabled)).toEqual([false, false]);
    left.shotMeta!.blocking!.keyframePath = 'key.png';
    left.review = decideReview(left, canvas, root, 'keyframe', 'approved', '');
    expect(choices().map((c) => c.checked)).toEqual([true, false]);
    left.outputPath = 'take.mp4';
    expect(choices()[0]).toMatchObject({ enabled: true, checked: false });
    right.shotMeta!.blocking = null;
    expect(choices()[1]).toMatchObject({ enabled: true, checked: true });
  });
  it('缺关键帧时阻止排队，审批绑定快照、镜头调度和图像内容，保持已有图片编号', () => {
    const { root, canvas, left } = setup();
    const plan = left.shotMeta!.blocking!;
    expect(preflightShot(left, root, 1, canvas).ok).toBe(false);
    plan.keyframePath = 'key.png';
    left.video!.refImages = ['prop.png'];
    expect(gateForGeneration(left, canvas, root).join()).toContain('审核');
    const resolved = resolveNodeInputs(left, canvas);
    expect(resolved.refImages).toEqual(['prop.png', 'key.png']);
    expect(resolved.effectivePrompt).toContain('<Picture 2>');
    expect(resolved.effectivePrompt).toContain('画右');
    left.review = decideReview(left, canvas, root, 'keyframe', 'approved', '');
    expect(preflightShot(left, root, 1, canvas).ok).toBe(true);
    left.video!.seed++;
    expect(preflightShot(left, root, 1, canvas).ok).toBe(true);
    plan.beats[0].action = '推表';
    expect(preflightShot(left, root, 1, canvas).ok).toBe(false);
    left.review = decideReview(left, canvas, root, 'keyframe', 'approved', '');
    writeFileSync(join(root, 'key.png'), 'replaced');
    expect(gateForGeneration(left, canvas, root).join()).toContain('变更');
  });
  it('相邻镜头检查道具交接、机位越轴和目标丢失，明确设计的反侧机位允许人工说明', () => {
    const { root, canvas, left, right } = setup();
    const plan = right.shotMeta!.blocking!;
    left.shotMeta!.blocking!.props[0].end = '已签字，放在桌中';
    plan.view.side = -plan.view.side;
    plan.keyframePath = 'key.png';
    const result = assessShot(right, canvas, root);
    expect(result.notes.join()).toContain('越轴');
    expect(result.notes.join()).toContain('已签字');
    expect(() => decideReview(right, canvas, root, 'keyframe', 'approved', '')).toThrow('说明');
    right.review = decideReview(right, canvas, root, 'keyframe', 'approved', '跨轴用于时间跳转');
    expect(gateForGeneration(right, canvas, root)).toHaveLength(0);
    plan.beats[0].looks['actor-a'] = 'wrong';
    expect(assessShot(right, canvas, root).errors.join()).toContain('视线');
  });
  it('分开审核定帧与视频，裁剪后旧审核失效，旧项目照常工作', () => {
    const { root, canvas, left, right } = setup();
    left.shotMeta!.blocking!.keyframePath = 'key.png';
    left.review = decideReview(left, canvas, root, 'keyframe', 'approved', '');
    left.outputPath = 'take.mp4';
    expect(gateForOutput(left, canvas, root)).toContain('复核');
    left.review = decideReview(left, canvas, root, 'take', 'approved', '逐帧确认');
    expect(gateForOutput(left, canvas, root)).toBeNull();
    left.shotMeta!.trimEndSec = 3;
    expect(gateForOutput(left, canvas, root)).toContain('复核');
    right.shotMeta!.blocking = null;
    expect(gateForGeneration(right, canvas, root)).toEqual([]);
    expect(gateForOutput(right, canvas, root)).toBeNull();
  });
});

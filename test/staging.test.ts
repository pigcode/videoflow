import { describe, expect, it } from 'vitest';
import { createDefaultStage3DScene } from '../src/main/stage3d/service';
import {
  dialogueScene,
  stageView,
  selectCamera,
  addCamera,
  updateLiveCamera,
  stagePlan,
  cameraWarnings,
  stageFrameSize,
  blockingPrompt,
  removeCamera,
} from '../src/shared/staging';
import type { Stage3DScene } from '../src/shared/staging';

describe('多机位调度', () => {
  it('旧场景的镜头可编辑、另存与切换，修改机位不会移动人物或改动之前的构图', () => {
    const legacy = createDefaultStage3DScene('stage');
    const one = addCamera(legacy, '特写');
    expect(one.cameras).toHaveLength(2);
    const newCam = { ...one.camera, fov: 28 };
    const two = updateLiveCamera(one, newCam);
    const a = selectCamera(two, two.cameras![0].id);
    expect(a.camera.fov).toBe(legacy.camera.fov);
    expect(selectCamera(a, one.activeCameraId!).camera.fov).toBe(28);
    expect(a.actors).toEqual(legacy.actors);
    expect(removeCamera(two, one.activeCameraId!).camera.fov).toBe(legacy.camera.fov);
    expect(() => removeCamera(legacy, 'main')).toThrow();
  });
  it('拍摄按成片比例构图，切换正反打时保持座位、朝向与机位侧别', () => {
    const stage = dialogueScene('room', ['赵', '乔']);
    expect(stageFrameSize(1080, 1920)).toEqual([1080, 1920]);
    expect(stageFrameSize(0, 0)).toEqual([1280, 720]);
    const a = stageView(stage, 1080, 1920);
    const b = stageView(selectCamera(stage, 'close-a'), 1080, 1920);
    const c = stageView(selectCamera(stage, 'close-b'), 1080, 1920);
    expect(a.actors.filter((n) => n.visible).map((n) => n.name)).toEqual(['赵', '乔']);
    expect(b.actors.filter((n) => n.visible).map((n) => n.name)).toEqual(['赵']);
    expect(c.actors.filter((n) => n.visible).map((n) => n.name)).toEqual(['乔']);
    expect(a.actors[0].x).toBeLessThan(a.actors[1].x);
    expect(a.side).not.toBe(0);
    expect(a.side).toBe(b.side);
    expect(c.side).toBe(b.side);
    expect(cameraWarnings(stage, 1080, 1920)).toEqual([]);
    const beyond: Stage3DScene = { ...stage, camera: { ...stage.camera, pos: [0, 1.5, -3] } };
    expect(cameraWarnings(beyond, 1080, 1920).join()).toContain('越轴');
    const photo = { label: 'A', id: 'take-1', assetRelPath: 'a.png', createdAt: '', view: a };
    const plan = stagePlan(photo);
    expect(blockingPrompt(plan)).toContain('赵');
    expect(blockingPrompt(plan)).toContain('画右');
    expect(blockingPrompt(plan)).toContain('画左');
    plan.beats[0].speakerId = 'actor-a';
    plan.beats[0].listenerId = 'actor-b';
    plan.beats[0].gesture = { actorId: 'actor-a', hand: 'right', verb: 'release', targetId: 'pen' };
    expect(blockingPrompt(plan)).toContain('乔听');
    expect(blockingPrompt(plan)).toContain('赵右手放下黑笔');
    expect(plan.props.map((p) => p.id)).toContain('paper');
  });
});

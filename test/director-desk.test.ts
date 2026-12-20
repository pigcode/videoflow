import { describe, it, expect } from 'vitest';
import {
  cameraList,
  currentCamera,
  dialogueScene,
  stageView,
  sceneSchema,
  selectCamera,
} from '../src/shared/staging';
import {
  starterStage,
  stageFromText,
  withFormation,
  appendActor,
  moveAt,
  frameFor,
  lensMm,
  lensAngle,
  chooseAspect,
  propTypes,
  poseNames,
  makeProp,
  dropObject,
  eyeHeight,
  splitAction,
} from '../src/shared/stage-tools';

describe('3D 导演台', () => {
  it('四个机位共享同一片场，独立保存焦段、画幅和导演视角', () => {
    const scene = starterStage('s');
    expect(cameraList(scene)).toHaveLength(4);
    expect(scene.actors.filter((a) => a.kind === 'character')).toHaveLength(2);
    expect(poseNames).toHaveLength(8);
    expect(propTypes).toHaveLength(10);
    const vertical = chooseAspect(scene, '9:16');
    expect(frameFor(currentCamera(vertical), 1920, 1080)).toEqual([1080, 1920]);
    const second = selectCamera(vertical, cameraList(scene)[1].id);
    expect(frameFor(currentCamera(second), 1920, 1080)).toEqual([1920, 1080]);
    expect(second.director).toEqual(scene.director);
    for (const mm of [16, 24, 35, 50, 85, 135]) expect(lensMm(lensAngle(mm))).toBeCloseTo(mm, 3);
    const legacy = dialogueScene('old');
    expect(frameFor(currentCamera(legacy), 576, 1024)).toEqual([576, 1024]);
    expect(frameFor(currentCamera(chooseAspect(legacy, '2.39:1')), 1920, 1080, true)).toEqual([1280, 536]);
  });
  it('按自然语言安排人物、布景、光线与镜头，保留用户的人物绑定和历史', () => {
    const source = dialogueScene('s', ['陈', '魏'], ['a', 'b']);
    source.snapshots.push({ id: 'saved', label: '旧机位', createdAt: '', assetRelPath: 'old.png' });
    const stage = stageFromText(source, '轨道站的科幻气闸门前，三人会合，低机位，竖屏');
    const cast = stage.actors.filter((a) => a.kind === 'character');
    expect(cast).toHaveLength(3);
    expect(cast[0].entityId).toBe('a');
    expect(stage.actors.some((a) => a.shape === 'airlock')).toBeTruthy();
    expect(stage.snapshots).toEqual(source.snapshots);
    expect(currentCamera(stage).name).toContain('低');
    expect(currentCamera(stage).aspect).toBe('9:16');
    const fight = stageFromText(source, '霓虹雨巷，两人前后追逐');
    expect(fight.environment?.light).toBe('neon');
    expect(fight.actors.filter((a) => a.performance === 'run')).toHaveLength(2);
    const trio = withFormation(fight, 'circle');
    expect(trio.actors.filter((a) => a.kind === 'character')).toHaveLength(3);
    expect(sceneSchema.parse(trio).actors).toEqual(trio.actors);
    expect(stageFromText(source, '黄昏古风亭台，单人蹲伏').environment?.light).toBe('sunset');
    expect(stageFromText(source, '室内隔桌对谈').actors.filter((a) => a.pose === 'seated')).toHaveLength(2);
  });
  it('隐藏、删除和恢复时场记人数与注视关系正确，自动避开已有角色', () => {
    let scene = starterStage('s');
    for (let i = 0; i < 6; i++) scene = appendActor(scene);
    const actors = scene.actors.filter((a) => a.kind === 'character');
    expect(actors).toHaveLength(8);
    expect(() => appendActor(scene)).toThrow(/8/);
    for (const [i, a] of actors.entries())
      for (const b of actors.slice(i + 1))
        expect(Math.hypot(a.pos[0] - b.pos[0], a.pos[2] - b.pos[2])).toBeGreaterThan(0.6);
    const first = actors[0];
    first.hidden = true;
    expect(stageView(scene, 1920, 1080).actors.find((a) => a.id === first.id)?.visible).toBe(false);
    const prop = makeProp('desk');
    first.rightHand = prop.id;
    scene.actors.push(prop);
    expect(dropObject(scene, prop.id).actors.find((a) => a.id === first.id)?.rightHand).toBeFalsy();
    expect(eyeHeight({ ...first, performance: 'crouch' })).toBeLessThan(1.15);
  });
  it('A→B 运镜首尾不跳，重叠相机与焦点不产生非数值，片头片尾包含实际机位', () => {
    const scene = starterStage('s');
    const [a, b] = cameraList(scene);
    expect(moveAt(a, b, 0)).toMatchObject({ pos: a.pos, target: a.target, fov: a.fov });
    expect(moveAt(a, b, 1)).toMatchObject({ pos: b.pos, target: b.target, fov: b.fov });
    const mid = moveAt(
      { ...a, pos: [2, 0, 0], target: [0, 0, 0] },
      { ...b, pos: [-2, 0, 0], target: [0, 0, 0] },
      0.5,
    );
    expect(mid.pos.every(Number.isFinite)).toBe(true);
    expect(Math.hypot(...mid.pos)).toBeGreaterThan(0.1);
    expect(splitAction(scene).a.id).not.toEqual(splitAction(scene).b.id);
  });
});

it('从一句描述重新搭景时，同一个人保持原 ID，角色情绪不互换，提到的角色优先', () => {
  const known = ['陈', '魏', '周'].map((name) => ({ name, id: 'role-' + name }));
  const previous = starterStage('office', '9:16', known);
  const old = previous.actors.find((a) => a.entityId === 'role-魏')!;
  const rebuilt = stageFromText(previous, '魏和周站在气闸前，低机位', known);
  const next = rebuilt.actors.filter((a) => a.kind === 'character');
  expect(next.map((a) => a.entityId)).toEqual(['role-魏', 'role-周']);
  expect(next[0].id).toEqual(old.id);
  expect(new Set(next.map((a) => a.color)).size).toBe(2);
  expect(rebuilt.axis).toEqual(next.map((a) => a.id));
  expect(next[0].gazeAt).toBe(next[1].id);
  expect(
    stageFromText(previous, '魏在雨夜追逐', known)
      .actors.filter((a) => a.kind === 'character')
      .map((a) => a.entityId),
  ).toEqual(['role-魏', 'role-陈']);
});

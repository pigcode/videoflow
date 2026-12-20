import { describe, expect, it } from 'vitest';
import * as T from 'three';
import { Performer } from '../src/shared/acting/body';
import { bindCostume } from '../src/shared/acting/bind';
import { directScript } from '../src/shared/acting/score';
import { tableAt } from '../src/shared/acting/step';
import { dialogueScene } from '../src/shared/staging';
const room = dialogueScene('stage', ['甲', '乙']);
const a = room.actors[0];
const config = { path: 'actor.glb', mode: 'humanoid', facing: 'forward' } as const;
describe('外部单人 T 姿绑定', () => {
  it('保留原人形骨架的多权重并映射到新角色，原角色不被修改', () => {
    const src = new Performer(a, 4),
      destination = new Performer(a, 6);
    src.root.updateMatrixWorld(true);
    const binding = bindCostume(destination, src.root, config);
    expect(binding.bones).toBe(54);
    const skin = destination.root.getObjectByName('Cast7_Costume0') as T.SkinnedMesh;
    expect(skin.isSkinnedMesh).toBe(true);
    expect(src.skin.visible).toBe(true);
    expect(destination.skin.visible).toBe(false);
    expect(skin.skeleton).toBe(destination.skeleton);
    const g = skin.geometry;
    let mixed = 0,
      delta = 0;
    for (let i = 0; i < g.attributes.position.count; i += 4) {
      const v = new T.Vector3().fromBufferAttribute(g.attributes.position, i);
      delta = Math.max(
        delta,
        v.distanceTo(new T.Vector3().fromBufferAttribute(src.skin.geometry.attributes.position, i)),
      );
      if (g.attributes.skinWeight.getY(i) > 0.01) mixed++;
    }
    expect(mixed).toBeGreaterThan(10);
    expect(delta).toBeLessThan(0.00002);
    const score = directScript(room, '甲签字，递给乙。乙收表。');
    const sample = (t: number) => {
      destination.solve(room, score, t, tableAt(room, score, t));
      return skin.getVertexPosition(0, new T.Vector3());
    };
    expect(sample(0).distanceTo(sample(7.8))).toBeGreaterThan(0.012);
  });
  it('对无骨架网格生成归一化线性蒙皮，拒绝错误姿态和多个骨架', () => {
    const actor = new Performer(a, 1);
    const root = new T.Group();
    root.add(new T.Mesh(new T.BoxGeometry(1.66, 1.72, 0.21, 12, 19, 3), new T.MeshBasicMaterial()));
    expect(() => bindCostume(actor, root, config)).toThrow('蒙皮');
    const obj = { ...config, mode: 'auto' } as const;
    root.scale.x = 0.3;
    expect(() => bindCostume(actor, root, obj)).toThrow('平举');
    root.scale.x = 1;
    const n = bindCostume(actor, root, obj);
    expect(n.vertices).toBeGreaterThan(100);
    const skin = actor.root.getObjectByName('Cast2_Costume0') as T.SkinnedMesh;
    const weights = skin.geometry.attributes.skinWeight;
    for (let i = 0; i < weights.count; i += 20)
      expect(weights.getX(i) + weights.getY(i) + weights.getZ(i) + weights.getW(i)).toBeCloseTo(1, 5);
    const crowd = new T.Group();
    crowd.add(new Performer(a, 2).root, new Performer(a, 3).root);
    expect(() => bindCostume(new Performer(a, 4), crowd, config)).toThrow('多个独立骨架');
  });
});

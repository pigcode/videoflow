import * as T from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { takeAt } from '@shared/control/lens';
import { tableAt } from '@shared/acting/step';
import type { Theater } from './theater';
import type { FrozenFloor } from '@shared/space/types';
import { stageForFloor } from '@shared/space/take';
import { officeObject } from '../../../space/geometry';
import { disposeMeshes } from '../sets';

type Part = 'position' | 'scale' | 'quaternion';
type Channel = { key: Part; node: T.Object3D; values: Float32Array; changed: boolean };
function collect(root: T.Object3D, frames: number) {
  const all: Channel[] = [];
  root.traverseVisible((node) => {
    if (!(node instanceof T.Bone) && !(node instanceof T.Group) && !node.name.startsWith('Ink')) return;
    for (const key of ['position', 'scale', 'quaternion'] as const) {
      if (node instanceof T.Mesh && key !== 'scale') continue;
      if (node instanceof T.Bone && key === 'position' && !node.name.endsWith('_Hips')) continue;
      if (node instanceof T.Bone && key === 'scale' && !/Eye|Jaw/.test(node.name)) continue;
      if ((all.length + 1) * frames > 3400000) throw new Error('动画数据过大，请拆分时长或减少演员');
      all.push({
        key,
        node,
        changed: false,
        values: new Float32Array((key === 'quaternion' ? 4 : 3) * frames),
      });
    }
  });
  return all;
}
function sample({ node, key, values }: Channel, i: number) {
  const width = key === 'quaternion' ? 4 : 3,
    k = i * width;
  node[key].toArray(values, k);
  if (!i) return false;
  // Align the quaternion hemispheres. Interchange applications can otherwise
  // interpolate an unintended 360-degree turn across a change of sign.
  if (key === 'quaternion' && node.quaternion.dot(new T.Quaternion().fromArray(values, k - 4)) < 0) {
    for (let n = k; n < k + 4; n++) values[n] = -values[n];
  }
  for (let n = 0; n < width; n++) if (Math.abs(values[k + n] - values[n]) > 1e-6) return true;
  return false;
}
async function write(root: T.Object3D, animations: T.AnimationClip[]) {
  const data = await new GLTFExporter().parseAsync(root, {
    binary: true,
    trs: true,
    animations,
    onlyVisible: true,
    maxTextureSize: 2048,
  });
  if (!(data instanceof ArrayBuffer)) throw new Error('未生成二进制 GLB 动画');
  return new Uint8Array(data);
}
// Keep each fixture at its surveyed pivot. The view-dependent camera bay and
// far skyline are shooting aids, outside the measured bounds of the room.
function forExport(root: T.Object3D) {
  root.visible = true;
  root.traverse((node) => {
    if (node.userData.exterior) node.visible = false;
    if (node.userData.interior || node.userData.glazing) node.visible = true;
  });
  return root;
}
function identifyFloor(stage: T.Scene, f: FrozenFloor) {
  stage.userData = {
    unit: 'm',
    version: f.version,
    signature: f.signature,
    length: f.survey.length,
    depth: f.survey.depth,
    height: f.survey.height,
  };
}
export async function exportFloor(floor: FrozenFloor) {
  const set = stageForFloor(floor, 'office', []);
  const stage = new T.Scene();
  stage.name = 'VideoFlow_Office_V' + floor.version;
  identifyFloor(stage, floor);
  try {
    for (const actor of set.actors) stage.add(forExport(officeObject(actor, set)));
    stage.updateMatrixWorld(true);
    return await write(stage, []);
  } finally {
    disposeMeshes(stage);
  }
}

export async function exportPlay(
  play: Theater,
  progress: (p: number) => void,
  aborted: () => boolean,
  aspect = 9 / 16,
) {
  await play.ready;
  const count = Math.ceil(play.score.seconds * 24) + 1;
  const channels = collect(play.live, count);
  const times = new Float32Array(count);
  const pose = (t: number) =>
    play.evaluate(t, takeAt(play.state, play.score, tableAt(play.state, play.score, t), t, aspect));
  for (let i = 0; i < count; i++) {
    if (aborted()) throw new Error('已取消骨骼导出');
    const t = (times[i] = Math.min(i / 24, play.score.seconds));
    play.checkFrame(pose(t).reports, Math.min(i + 1, count - 1));
    for (const track of channels) if (sample(track, i)) track.changed = true;
    if (i % 18 === 0) {
      progress((i / count) * 0.92);
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }
  const tracks = channels
    .filter((v) => v.changed)
    .map(({ node, key, values }) => {
      const path = node.uuid + '.' + key;
      return key === 'quaternion'
        ? new T.QuaternionKeyframeTrack(path, times, values)
        : new T.VectorKeyframeTrack(path, times, values);
    });
  const stage = new T.Scene();
  stage.name = 'VideoFlow';
  const clip = new T.AnimationClip('Performance', play.score.seconds, tracks);
  pose(0);
  // Export a stock glTF without editor helpers, instancing or private asset
  // URLs. Use a separate scene so only the active cast and set are included.
  stage.add(play.live, play.scenery);
  if (play.state.space) identifyFloor(stage, play.state.space.floor);
  const pieces = [...play.world.pieces.values()]
    .map((p) => p.root)
    .filter((r) => (r.visible || r.userData.fixture) && r.parent !== play.live);
  const temporary: T.Material[] = [];
  const skins: { mesh: T.SkinnedMesh; parent: T.Object3D }[] = [];
  play.live.traverseVisible((o) => {
    if (o instanceof T.SkinnedMesh) skins.push({ mesh: o, parent: o.parent! });
  });
  // glTF places the skin at the scene root; animation of the skeleton's
  // ancestors already contains locomotion. Do not apply it a second time.
  for (const { mesh } of skins) stage.add(mesh);
  try {
    for (const r of pieces) {
      if (r.userData.fixture && play.state.space) {
        stage.add(forExport(r.clone(true)));
        continue;
      }
      r.updateWorldMatrix(true, true);
      r.traverseVisible((src) => {
        if (!(src instanceof T.Mesh)) return;
        if (src instanceof T.InstancedMesh) {
          for (let i = 0; i < src.count; i++) {
            const x = new T.Matrix4();
            src.getMatrixAt(i, x);
            x.premultiply(src.matrixWorld);
            const mat = src.material.clone();
            if (src.instanceColor) src.getColorAt(i, mat.color);
            temporary.push(mat);
            const box = new T.Mesh(src.geometry, mat);
            x.decompose(box.position, box.quaternion, box.scale);
            stage.add(box);
          }
        } else {
          const mesh = new T.Mesh(src.geometry, src.material);
          src.matrixWorld.decompose(mesh.position, mesh.quaternion, mesh.scale);
          stage.add(mesh);
        }
      });
    }
    stage.updateMatrixWorld(true);
    const data = await write(stage, [clip]);
    progress(1);
    return data;
  } finally {
    for (const { mesh, parent } of skins) parent.add(mesh);
    play.world.scene.add(play.live, play.scenery);
    for (const m of temporary) m.dispose();
  }
}

import * as T from 'three';
import type { RigBinding } from './types';
import type { Performer } from './body';

const V = T.Vector3;
type Link = { id: number; key: string; from: T.Vector3; to: T.Vector3 };
const joint = (matrix: T.Matrix4) => new V().setFromMatrixPosition(matrix.clone().invert());
function segments(rig: Performer) {
  const list = rig.skeleton.bones;
  const rest = rig.skeleton.boneInverses.map(joint);
  return Object.entries(rig.bones).map(([key, bone], id): Link => {
    const from = rest[id];
    const child = bone.children.find((c) => c instanceof T.Bone);
    const to = child ? rest[list.indexOf(child as T.Bone)] : from;
    return { id, key, from, to };
  });
}
const smooth = T.MathUtils.smoothstep;
function automatic(links: Link[], meshes: T.Mesh[], bounds: T.Box3, facing: T.Quaternion) {
  const ids = Object.fromEntries(links.map((s) => [s.key, s.id]));
  const origin = bounds.getCenter(new V());
  const size = bounds.getSize(new V());
  origin.y = bounds.min.y;
  const slice = new T.Box3(),
    edge = new T.Box3(),
    v = new V();
  for (const m of meshes) {
    const xyz = m.geometry.getAttribute('position');
    for (let i = 0; i < xyz.count; i++) {
      v.fromBufferAttribute(xyz, i).applyMatrix4(m.matrixWorld);
      const x = Math.abs(v.x - origin.x) / size.x;
      if (x > 0.173 && x < 0.332 && v.y - origin.y > size.y * 0.52) slice.expandByPoint(v);
      if (x > 0.42) edge.expandByPoint(v);
    }
  }
  // Fit to the two forearms instead of centering toes and hair. Endpoints
  // follow the source's neutral pose; y is set from the average shoulder line.
  const center = slice.getCenter(new V());
  if (!slice.isEmpty()) origin.z = center.z;
  const shoulder = links[ids.LeftArm].from.y;
  const tall = slice.isEmpty() ? 1.74 / size.y : shoulder / (center.y - origin.y);
  const forward = (facing.w > 0.5 ? edge.max.z - origin.z : origin.z - edge.min.z) * tall > 0.115;
  const scaleX = (forward ? 0.826 : 0.947) / (size.x * 0.5);
  const align = (pt: T.Vector3) => {
    pt.sub(origin).applyQuaternion(facing).multiplyScalar(tall);
    if (pt.y < 1.112) return;
    const x = Math.abs(pt.x),
      sign = Math.sign(pt.x);
    const arm = smooth(x, 0.13, 0.31) * smooth(pt.y, 1.112, 1.246);
    pt.x *= T.MathUtils.lerp(1, scaleX / tall, arm);
    if (!forward && Math.abs(pt.x) > 0.751) {
      const u = pt.x - sign * 0.783,
        w = pt.z,
        r = sign * Math.PI * 0.5 * smooth(Math.abs(pt.x), 0.751, 0.813);
      pt.x = sign * 0.783 + u * Math.cos(r) - w * Math.sin(r);
      pt.z = w * Math.cos(r) + u * Math.sin(r);
    }
  };
  const finger = links
    .filter((s) => /Hand[A-Z]/.test(s.key))
    .map((l) => ({ id: l.id, key: l.key, line: new T.Line3(l.from, l.to) }));
  const fingerTip = new V();
  function mix(a: string, b: string, k: number) {
    return { indices: [k < 1 ? ids[a] : 0, k > 0 ? ids[b] : 0, 0, 0], weights: [1 - k, k, 0, 0] };
  }
  const weightFor = (pt: T.Vector3) => {
    const side = pt.x > 0 ? 'Left' : 'Right',
      arm = side + 'Arm',
      fore = side + 'ForeArm',
      hand = side + 'Hand';
    const x = Math.abs(pt.x),
      y = pt.y;
    if (x > 0.129 && y > 1.193 && y < 1.493) {
      if (x > 0.703 && pt.z > 0.044 && Math.abs(y - shoulder) < 0.035) {
        const inner = pt.x > 0 ? pt.x - 0.783 : 0.783 + pt.x;
        const thumb = inner < -0.026 && pt.z < 0.08;
        const k = thumb ? smooth(pt.z, 0.026, 0.049) : smooth(pt.z, 0.062, 0.095);
        if (k > 0.001) {
          let best = Infinity,
            next = Infinity,
            i = 0,
            j = 0;
          for (const d of finger) {
            if (!d.key.startsWith(side)) continue;
            const distance = d.line.closestPointToPoint(pt, true, fingerTip).distanceToSquared(pt);
            if (distance < best) {
              next = best;
              j = i;
              best = distance;
              i = d.id;
            } else if (distance < next) {
              next = distance;
              j = d.id;
            }
          }
          const a = Math.pow((best + 0.000012) / (next + 0.000012), 2);
          return {
            indices: [k < 1 ? ids[hand] : 0, i, j, 0],
            weights: [1 - k, k / (1 + a), (k * a) / (1 + a), 0],
          };
        }
        return mix(hand, hand, 0);
      }
      if (x > 0.651) return mix(fore, hand, smooth(x, 0.753, 0.802));
      if (x > 0.328) return mix(arm, fore, smooth(x, 0.449, 0.548));
      const f = smooth(x, 0.133, 0.236) * smooth(y, 1.193, 1.298);
      return mix('Chest', arm, f);
    }
    if (y > 1.446) return mix('Neck', 'Head', smooth(y, 1.446, 1.489));
    if (y > 1.311) return mix('Chest', 'Neck', smooth(y, 1.389, 1.445));
    if (y > 1.103) return mix('Spine', 'Chest', smooth(y, 1.108, 1.27));
    if (y > 0.923) return mix('Hips', 'Spine', smooth(y, 0.929, 1.03));
    if (y > 0.698) return mix(side + 'UpLeg', 'Hips', smooth(y, 0.815, 0.925));
    if (y > 0.272) return mix(side + 'Leg', side + 'UpLeg', smooth(y, 0.427, 0.53));
    return mix(side + 'Foot', side + 'Leg', smooth(y, 0.094, 0.156));
  };
  return (pt: T.Vector3) => {
    align(pt);
    return weightFor(pt);
  };
}
const tidy = (name: string) =>
  name
    .replace(/^(?:.*:|mixamorig\d*|cast\d+_)/i, '')
    .replace(/[_ .-]/g, '')
    .toLowerCase();
const aliases: Record<string, string> = {
  pelvis: 'hips',
  spine1: 'chest',
  spine2: 'chest',
  upperchest: 'chest',
  leftupperarm: 'leftarm',
  rightupperarm: 'rightarm',
  leftlowerarm: 'leftforearm',
  rightlowerarm: 'rightforearm',
  leftupperleg: 'leftupleg',
  rightupperleg: 'rightupleg',
  leftlowerleg: 'leftleg',
  rightlowerleg: 'rightleg',
};
function mapSkeleton(mesh: T.SkinnedMesh, links: Link[], facing: T.Quaternion) {
  const sk = mesh.skeleton;
  const canonical = sk.bones.map((b) => aliases[tidy(b.name)] ?? tidy(b.name));
  const names = links.map((l) => l.key.toLowerCase());
  const source = (key: string) => {
    const index = canonical.lastIndexOf(key);
    if (index < 0) throw new Error('外部骨架缺少 ' + key + '，请改用标准人形 T 姿或静态模型');
    return joint(sk.boneInverses[index]).applyQuaternion(facing);
  };
  const base = source('hips'),
    top = source('head');
  const tall = top.y - base.y;
  const l = source('lefthand'),
    r = source('righthand');
  for (const k of ['arm', 'forearm', 'upleg', 'leg', 'foot'])
    for (const side of ['left', 'right']) source(side + k);
  if (tall < 0.00001 || l.x - r.x < 1.4 * tall || Math.abs(l.y - r.y) > 0.5 * tall)
    throw new Error('模型不是面向 +Z 的标准人形 T 姿。请检查朝向、双臂和上下轴');
  const scale = links[names.indexOf('head')].from.clone().sub(links[0].from).y / tall;
  const map = sk.bones.map((_bone, i) => {
    let n = i;
    while (n >= 0 && !names.includes(canonical[n])) n = sk.bones.indexOf(sk.bones[n].parent as T.Bone);
    if (n === -1) return { link: links[0], point: base };
    const match = links[names.indexOf(canonical[n])];
    return { link: match, point: joint(sk.boneInverses[n]).applyQuaternion(facing) };
  });
  const ids = mesh.geometry.getAttribute('skinIndex'),
    weights = mesh.geometry.getAttribute('skinWeight');
  if (!ids || !weights) throw new Error('模型缺少关节编号或蒙皮权重');
  const v = new V(),
    offset = new V();
  return (pt: T.Vector3, i: number) => {
    pt.applyMatrix4(mesh.bindMatrix).applyQuaternion(facing);
    const index: number[] = [],
      weight: number[] = [];
    v.setScalar(0);
    for (let k = 0; k < 4; k++) {
      const info = map[ids.getComponent(i, k)];
      const blend = weights.getComponent(i, k);
      if (!info && blend > 0) throw new Error('模型包含无效的蒙皮索引');
      index.push(info?.link.id ?? 0);
      weight.push(blend);
      if (blend > 0)
        v.addScaledVector(offset.copy(pt).sub(info.point).multiplyScalar(scale).add(info.link.from), blend);
    }
    pt.copy(v);
    return { indices: index, weights: weight };
  };
}
// The source is a single character in Y-up T pose. Never modify an imported
// geometry, material or the stored rig when a proposed binding fails validation.
export function bindCostume(rig: Performer, source: T.Object3D, config: RigBinding) {
  source.updateMatrixWorld(true);
  const links = segments(rig);
  const facing = new T.Quaternion().setFromAxisAngle(
    new V(0, 1, 0),
    config.facing === 'backward' ? Math.PI : 0,
  );
  const list: T.Mesh[] = [];
  source.traverseVisible((o) => {
    if (o instanceof T.Mesh && o.geometry.getAttribute('position')) list.push(o);
  });
  const meshes = list.filter((m): m is T.SkinnedMesh => m instanceof T.SkinnedMesh);
  if (!list.length) throw new Error('模型中没有网格');
  if (config.mode === 'humanoid' && !meshes.length)
    throw new Error('没有找到蒙皮。无骨架的人形 T 姿请选自动绑定');
  if (config.mode === 'auto' && meshes.length) throw new Error('模型已含蒙皮，请改用人形骨架映射');
  if (list.reduce((n, m) => n + m.geometry.getAttribute('position').count, 0) > 500000)
    throw new Error('请先将演员模型精简到 50 万顶点以内');
  if (meshes.length > 1 && !meshes.every((m) => m.skeleton.bones[0] === meshes[0].skeleton.bones[0]))
    throw new Error('请只导入一位演员，不能包含多个独立骨架');
  const bounds = new T.Box3().setFromObject(source);
  const size = bounds.getSize(new V());
  if (
    config.mode === 'auto' &&
    (size.y <= 1e-6 || size.x < 0.61 * size.y || size.x > 1.52 * size.y || size.z > 0.49 * size.y)
  )
    throw new Error('请用两臂平举、面向 +Z 的单人 T 姿网格');
  const weightFor = config.mode === 'auto' ? automatic(links, list, bounds, facing) : undefined;
  const result: T.SkinnedMesh[] = [];
  let count = 0;
  for (const m of [...meshes, ...list.filter((o) => !(o instanceof T.SkinnedMesh))]) {
    const remap = m instanceof T.SkinnedMesh ? mapSkeleton(m, links, facing) : undefined;
    let parent = m.parent;
    while (parent && !(parent instanceof T.Bone)) parent = parent.parent;
    const anchor =
      parent instanceof T.Bone ? links.find((x) => x.key.toLowerCase() === tidy(parent!.name)) : undefined;
    if (meshes.length && !remap && !anchor) continue;
    const g = m.geometry.clone();
    g.morphAttributes = {};
    if (!remap) {
      if (anchor) {
        const local = parent!.matrixWorld.clone().invert().multiply(m.matrixWorld);
        g.applyMatrix4(local);
        g.translate(...anchor.from.toArray());
      } else {
        g.applyMatrix4(m.matrixWorld);
      }
    }
    const points = g.getAttribute('position'),
      ids = new Uint16Array(points.count * 4),
      w = new Float32Array(points.count * 4);
    const vertex = new V();
    for (let i = 0; i < points.count; i++) {
      vertex.fromBufferAttribute(points, i);
      const data = remap
        ? remap(vertex, i)
        : anchor
          ? { indices: [anchor.id, 0, 0, 0], weights: [1, 0, 0, 0] }
          : weightFor!(vertex);
      points.setXYZ(i, vertex.x, vertex.y, vertex.z);
      ids.set(
        data.indices.map((index, k) => (data.weights[k] === 0 ? 0 : index)),
        i * 4,
      );
      w.set(data.weights, i * 4);
    }
    if (remap || !g.getAttribute('normal')) g.computeVertexNormals();
    g.setAttribute('skinIndex', new T.Uint16BufferAttribute(ids, 4));
    g.setAttribute('skinWeight', new T.Float32BufferAttribute(w, 4));
    g.computeBoundingSphere();
    const actor = new T.SkinnedMesh(g, m.material);
    actor.name = rig.root.name + '_Costume' + result.length;
    actor.frustumCulled = false;
    actor.receiveShadow = actor.castShadow = true;
    actor.normalizeSkinWeights();
    actor.bind(rig.skeleton, new T.Matrix4());
    result.push(actor);
    count += points.count;
  }
  if (!result.length) throw new Error('没有找到可绑定的网格');
  rig.root.traverse((node) => {
    if (node instanceof T.Mesh) node.visible = false;
  });
  rig.root.add(...result);
  return { meshes: result.length, vertices: count, bones: rig.skeleton.bones.length };
}

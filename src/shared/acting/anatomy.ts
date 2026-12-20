import * as T from 'three';
import type { Vec3 } from '../staging';

export type Bones = Record<string, T.Bone>;
export const SIDES = ['Left', 'Right'] as const;
export type Limb = (typeof SIDES)[number];
export const fingerLengths = {
  Thumb: [0.032, 0.026, 0.023],
  Index: [0.034, 0.021, 0.019],
  Middle: [0.036, 0.025, 0.021],
  Ring: [0.033, 0.022, 0.019],
  Pinky: [0.028, 0.017, 0.016],
} satisfies Record<string, Vec3>;
export const digits = Object.keys(fingerLengths) as (keyof typeof fingerLengths)[];
export const upper = 0.308,
  lower = 0.284;
export function armature(root: T.Group, prefix: string) {
  const b: Bones = {};
  function bone(key: string, parent: string, x: number, y: number, z: number) {
    const link = new T.Bone();
    link.name = prefix + '_' + key;
    link.position.set(x, y, z);
    (parent ? b[parent] : root).add(link);
    b[key] = link;
  }
  bone('Hips', '', 0, 0.909, 0);
  bone('Spine', 'Hips', 0, 0.103, 0);
  bone('Chest', 'Spine', 0, 0.207, 0);
  bone('Neck', 'Chest', 0, 0.212, 0);
  bone('Head', 'Neck', 0, 0.155, 0.013);
  bone('Jaw', 'Head', 0, -0.051, 0.069);
  for (const s of SIDES) {
    const side = s === 'Left' ? 1 : -1;
    bone(s + 'Eye', 'Head', side * 0.044, 0.009, 0.112);
    bone(s + 'Shoulder', 'Chest', side * 0.052, 0.144, 0);
    bone(s + 'Arm', s + 'Shoulder', side * 0.139, 0, 0);
    bone(s + 'ForeArm', s + 'Arm', side * upper, 0, 0);
    bone(s + 'Hand', s + 'ForeArm', side * lower, 0, 0);
    for (const [i, digit] of digits.entries()) {
      const name = s + 'Hand' + digit;
      const u = i === 0 ? -0.04 : (i - 2.5) * 0.02;
      bone(name + '1', s + 'Hand', side * u, i === 0 ? -0.009 : 0, [0.02, 0.078, 0.085, 0.081, 0.073][i]);
      bone(name + '2', name + '1', 0, 0, fingerLengths[digit][0]);
      bone(name + '3', name + '2', 0, 0, fingerLengths[digit][1]);
    }
    bone(s + 'UpLeg', 'Hips', side * 0.097, -0.015, 0);
    bone(s + 'Leg', s + 'UpLeg', 0, -0.413, 0);
    bone(s + 'Foot', s + 'Leg', 0, -0.399, 0);
    bone(s + 'ToeBase', s + 'Foot', 0, -0.033, 0.125);
  }
  root.updateMatrixWorld(true);
  return b;
}

type CrossSection = [y: number, halfWidth: number, halfDepth: number, forward?: number];
export function contour(rows: CrossSection[]) {
  const segments = 32,
    vertices: number[] = [],
    faces: number[] = [];
  for (const [i, [y, xr, zr, shift = 0]] of rows.entries()) {
    for (let j = 0; j < segments; j++) {
      const t = (2 * Math.PI * j) / segments;
      vertices.push(xr * Math.cos(t), y, shift + zr * Math.sin(t));
      const a = i * segments + j,
        b = i * segments + ((j + 1) % segments);
      if (i) faces.push(a - segments, a, b, b, b - segments, a - segments);
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(vertices, 3));
  g.setIndex(faces);
  g.computeVertexNormals();
  return g;
}
export const dressMaterials = {
  warm: { cloth: '#f2e6d4', edge: '#a2755b', dark: '#8c6656', accent: '#b5753c' },
  cool: { cloth: '#e0eee9', edge: '#327579', dark: '#284754', accent: '#438d96' },
};
export function dress(b: Bones, style: typeof dressMaterials.warm, face: string) {
  const geometry = new T.BufferGeometry(),
    array = Object.values(b);
  const xyz: number[] = [],
    rgb: number[] = [],
    normal: number[] = [],
    indices: number[] = [],
    boneIds: number[] = [],
    weights: number[] = [];
  const rest = (name: string) => b[name].getWorldPosition(new T.Vector3());
  const vertex = new T.Vector3();
  function piece(
    g: T.BufferGeometry,
    tint: string,
    key: string,
    other?: string,
    weight?: (v: T.Vector3) => number,
  ) {
    const start = xyz.length / 3,
      p = g.getAttribute('position'),
      n = g.getAttribute('normal');
    const color = new T.Color(tint);
    const bi = array.indexOf(b[key]),
      bj = other ? array.indexOf(b[other]) : 0;
    if (bi < 0 || bj < 0) throw Error('无效蒙皮骨骼 ' + key);
    for (let i = 0; i < p.count; i++) {
      vertex.fromBufferAttribute(p, i);
      xyz.push(vertex.x, vertex.y, vertex.z);
      rgb.push(color.r, color.g, color.b);
      normal.push(n.getX(i), n.getY(i), n.getZ(i));
      const blend = weight ? T.MathUtils.clamp(weight(vertex), 0, 1) : 0;
      boneIds.push(blend < 1 ? bi : 0, blend > 0 ? bj : 0, 0, 0);
      weights.push(1 - blend, blend, 0, 0);
    }
    if (g.index) for (let i = 0; i < g.index.count; i++) indices.push(start + g.index.getX(i));
    else for (let i = 0; i < p.count; i++) indices.push(start + i);
    g.dispose();
  }
  function ellipsoid(key: string, color: string, size: Vec3, center: Vec3 = [0, 0, 0], smooth = 16) {
    const pt = rest(key).add(new T.Vector3(...center));
    piece(
      new T.SphereGeometry(1, smooth, Math.max(8, smooth * 0.65)).scale(...size).translate(...pt.toArray()),
      color,
      key,
    );
  }
  function shaft(key: string, end: string | number, color: string, rad1: number, rad2: number, blend = true) {
    const a = rest(key),
      c = typeof end === 'string' ? rest(end) : a.clone().add(new T.Vector3(0, 0, end));
    const len = a.distanceTo(c),
      axis = c.clone().sub(a).normalize();
    const m = new T.CylinderGeometry(rad2, rad1, len, rad1 > 0.03 ? 18 : 10, 7);
    m.applyQuaternion(new T.Quaternion().setFromUnitVectors(new T.Vector3(0, 1, 0), axis));
    const mid = a.clone().lerp(c, 0.5);
    m.translate(mid.x, mid.y, mid.z);
    const next = typeof end === 'string' ? end : undefined;
    const base = a.dot(axis);
    piece(
      m,
      color,
      key,
      next,
      next && blend ? (v) => 0.45 * T.MathUtils.smoothstep((v.dot(axis) - base) / len, 0.72, 1) : undefined,
    );
  }
  const { cloth, edge, dark } = style;
  ellipsoid('Hips', dark, [0.18, 0.106, 0.133]);
  piece(
    contour([
      [0.894, 0.165, 0.115],
      [0.94, 0.167, 0.126],
      [1.04, 0.144, 0.105],
      [1.145, 0.151, 0.114],
      [1.257, 0.182, 0.125],
      [1.317, 0.194, 0.125],
      [1.363, 0.19, 0.105],
      [1.402, 0.132, 0.081],
      [1.422, 0.077, 0.066],
      [1.425, 0.02, 0.024],
    ]),
    cloth,
    'Spine',
    'Chest',
    (v) => T.MathUtils.smoothstep(v.y, 1.03, 1.3),
  );
  ellipsoid('Spine', cloth, [0.156, 0.081, 0.118]);
  shaft('Neck', 'Head', face, 0.069, 0.061, false);
  for (const s of SIDES) {
    const sign = s === 'Left' ? 1 : -1;
    ellipsoid(s + 'Arm', cloth, [0.078, 0.08, 0.093]);
    shaft(s + 'Arm', s + 'ForeArm', cloth, 0.076, 0.051);
    ellipsoid(s + 'ForeArm', edge, [0.059, 0.055, 0.057]);
    shaft(s + 'ForeArm', s + 'Hand', cloth, 0.058, 0.029, false);
    ellipsoid(s + 'Hand', face, [0.043, 0.021, 0.057], [0, -0.002, 0.042]);
    ellipsoid(s + 'Hand', face, [0.036, 0.033, 0.041]);
    const cuff = rest(s + 'Hand').add(new T.Vector3(-sign * 0.034, 0, 0));
    piece(
      new T.CylinderGeometry(0.046, 0.046, 0.038, 22).rotateZ(Math.PI / 2).translate(...cuff.toArray()),
      edge,
      s + 'ForeArm',
    );
    for (const digit of digits) {
      const prefix = s + 'Hand' + digit;
      const r = digit === 'Thumb' ? 0.012 : digit === 'Pinky' ? 0.008 : 0.0095;
      for (let i = 1; i <= 3; i++) {
        const bone = prefix + i;
        ellipsoid(bone, face, [r, r, r], [0, 0, 0], 10);
        shaft(bone, i === 3 ? fingerLengths[digit][2] : prefix + (i + 1), face, r, r * 0.91, false);
        if (i === 3)
          ellipsoid(bone, face, [r * 0.91, r * 0.9, r * 0.91], [0, 0, fingerLengths[digit][2]], 10);
      }
    }
    ellipsoid(s + 'UpLeg', dark, [0.085, 0.083, 0.09]);
    shaft(s + 'UpLeg', s + 'Leg', dark, 0.082, 0.06);
    ellipsoid(s + 'Leg', dark, [0.063, 0.067, 0.069]);
    shaft(s + 'Leg', s + 'Foot', dark, 0.061, 0.043);
    ellipsoid(s + 'Foot', '#303a41', [0.065, 0.065, 0.125], [0, -0.016, 0.05]);
    ellipsoid(s + 'ToeBase', '#303a41', [0.065, 0.034, 0.08]);
  }
  geometry.setIndex(indices);
  geometry.setAttribute('position', new T.Float32BufferAttribute(xyz, 3));
  geometry.setAttribute('normal', new T.Float32BufferAttribute(normal, 3));
  geometry.setAttribute('color', new T.Float32BufferAttribute(rgb, 3));
  geometry.setAttribute('skinIndex', new T.Uint16BufferAttribute(boneIds, 4));
  geometry.setAttribute('skinWeight', new T.Float32BufferAttribute(weights, 4));
  const skin = new T.SkinnedMesh(
    geometry,
    new T.MeshStandardMaterial({ vertexColors: true, roughness: 0.66, side: T.DoubleSide }),
  );
  skin.frustumCulled = false;
  skin.castShadow = true;
  skin.receiveShadow = true;
  return skin;
}

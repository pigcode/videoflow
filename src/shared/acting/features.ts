import * as T from 'three';
import type { Vec3 } from '../staging';
import { contour, type Bones } from './anatomy';
function add(o: T.Object3D, shape: T.BufferGeometry, color: string, center: Vec3) {
  const m = new T.Mesh(shape, new T.MeshStandardMaterial({ color, roughness: 0.61 }));
  m.position.set(...center);
  m.castShadow = true;
  m.receiveShadow = true;
  o.add(m);
  return m;
}
function sphere(o: T.Object3D, color: string, center: Vec3, scale: Vec3) {
  return add(o, new T.SphereGeometry(1, 28, 20).scale(...scale), color, center);
}
function line(o: T.Object3D, color: string, a: Vec3, b: Vec3, r: number) {
  const dir = new T.Vector3(...b).sub(new T.Vector3(...a));
  const bar = add(o, new T.CylinderGeometry(r, r, dir.length(), 10), color, [
    (a[0] + b[0]) / 2,
    (a[1] + b[1]) / 2,
    (a[2] + b[2]) / 2,
  ]);
  bar.quaternion.setFromUnitVectors(new T.Vector3(0, 1, 0), dir.normalize());
}
function arc(parent: T.Object3D, tint: string, coords: Vec3[], width: number) {
  const spine = new T.CatmullRomCurve3(coords.map((v) => new T.Vector3(...v)));
  return add(parent, new T.TubeGeometry(spine, 16, width, 9, false), tint, [0, 0, 0]);
}
function hairline(short: boolean) {
  const g = new T.BufferGeometry(),
    pos: number[] = [],
    tris: number[] = [];
  const n = 72;
  for (let k = 0; k <= 22; k++)
    for (let i = 0; i < n; i++) {
      const t = (2 * Math.PI * i) / n;
      const front = Math.cos(t),
        side = Math.sin(t);
      const fringe = 1.06 + 0.105 * Math.sin(t * 3 - 0.2);
      const low = (short ? 1.69 : 2.22) + 0.39 * Math.max(0, -front);
      const end = T.MathUtils.lerp(low, fringe, T.MathUtils.smoothstep(front, 0.06, 0.68));
      const phi = 0.0001 + (end * k) / 22;
      const f = Math.sin(phi);
      pos.push(0.135 * f * side, 0.012 + 0.154 * Math.cos(phi), 0.142 * f * front - 0.006);
      const a = k * n + i,
        b = k * n + ((i + 1) % n);
      if (k) tris.push(a - n, a, b, b, b - n, a - n);
    }
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setIndex(tris);
  g.computeVertexNormals();
  return g;
}
function lapel(parent: T.Object3D, color: string, v: Vec3[]) {
  const g = new T.BufferGeometry().setFromPoints(v.map((p) => new T.Vector3(p[0], p[1], p[2] + 0.012)));
  const indices: number[] = [];
  for (let k = 2; k < v.length; k++) indices.push(0, k - 1, k);
  g.setIndex(indices);
  g.computeVertexNormals();
  const m = add(parent, g, color, [0, 0, 0]);
  m.castShadow = false;
  m.material.side = T.DoubleSide;
}
export function addFeatures(b: Bones, first: boolean, tint: string, edge: string, decorated: boolean,outfit?:{glasses:boolean;badge:boolean}) {
  const skull = b.Head,
    dark = '#283038',
    hair = first ? '#39464c' : '#62483e';
  const face = contour([
    [-0.136, 0.002, 0.006, 0.026],
    [-0.134, 0.033, 0.047, 0.026],
    [-0.128, 0.054, 0.068, 0.025],
    [-0.112, 0.074, 0.087, 0.019],
    [-0.089, 0.093, 0.101, 0.013],
    [-0.055, 0.111, 0.113, 0.007],
    [-0.015, 0.122, 0.119, 0.003],
    [0.015, 0.124, 0.12, 0],
    [0.054, 0.118, 0.118, -0.001],
    [0.09, 0.1, 0.103, -0.003],
    [0.113, 0.081, 0.084, -0.004],
    [0.132, 0.053, 0.055, -0.004],
    [0.143, 0.021, 0.022, -0.004],
    [0.145, 0.003, 0.003, -0.004],
  ]);
  add(skull, face, tint, [0, 0, 0]);
  sphere(skull, tint, [0, -0.018, 0.118], [0.013, 0.016, 0.013]);
  const lips = first ? '#533b34' : '#8d4f43';
  arc(
    skull,
    lips,
    [
      [-0.022, -0.051, 0.117],
      [0, -0.055, 0.122],
      [0.022, -0.051, 0.117],
    ],
    0.0023,
  );
  const lip = sphere(b.Jaw, lips, [0, -0.004, 0.053], [0.019, 0.003, 0.002]);
  lip.name = first ? 'MouthA' : 'MouthB';
  for (const sign of [-1, 1]) {
    const eye = b[sign > 0 ? 'LeftEye' : 'RightEye'];
    // Slightly recessed eyes, with a separate iris that follows the gaze bone.
    sphere(eye, '#f7f2e6', [0, 0, 0], [0.0185, 0.012, 0.0045]);
    sphere(eye, dark, [0, 0, 0.0045], [0.0098, 0.012, 0.0057]);
    sphere(eye, '#fbfdfd', [-0.0029, 0.0045, 0.0094], [0.0023, 0.0023, 0.0018]);
    arc(
      skull,
      hair,
      [
        [sign * 0.023, 0.039, 0.115],
        [sign * 0.047, 0.0435, 0.107],
        [sign * 0.066, 0.04, 0.098],
      ],
      first ? 0.0036 : 0.0026,
    );
    sphere(skull, tint, [sign * 0.121, -0.018, 0], [0.017, 0.03, 0.022]);
    if (!decorated) continue;
    if (outfit?.glasses??first) {
      const frame = add(skull, new T.TorusGeometry(0.038, 0.0038, 9, 36), dark, [sign * 0.045, 0.01, 0.14]);
      frame.scale.y = 0.774;
      line(skull, dark, [sign * 0.082, 0.016, 0.14], [sign * 0.127, 0.021, -0.012], 0.0033);
    } else if(!first) sphere(skull, '#d4a04a', [sign * 0.126, -0.05, 0.01], [0.008, 0.008, 0.008]);
    if (first&&outfit&&!outfit.badge)continue;
    if (first)
      lapel(b.Chest, '#c9ddd8', [
        [sign * 0.018, 0.113, 0.13],
        [sign * 0.071, 0.187, 0.065],
        [sign * 0.1, 0.14, 0.084],
        [sign * 0.056, 0.078, 0.128],
      ]);
    else {
      lapel(b.Chest, '#d1b497', [
        [sign * 0.013, -0.043, 0.133],
        [sign * 0.105, 0.081, 0.111],
        [sign * 0.087, 0.116, 0.102],
        [sign * 0.071, 0.19, 0.062],
      ]);
      lapel(b.Chest, '#dcc4a6', [
        [sign * 0.069, 0.192, 0.063],
        [sign * 0.12, 0.143, 0.073],
        [sign * 0.083, 0.107, 0.113],
      ]);
    }
  }
  if (!decorated) return;
  if (outfit?.glasses??first)
    arc(
      skull,
      dark,
      [
        [-0.012, 0.018, 0.14],
        [0, 0.022, 0.14],
        [0.012, 0.018, 0.14],
      ],
      0.0035,
    );
  const cap = add(skull, hairline(first), hair, [0, 0, 0]);
  cap.material.side = T.DoubleSide;
  if (!first) {
    sphere(skull, hair, [0, 0.002, -0.08], [0.124, 0.126, 0.078]);
    sphere(skull, hair, [0, -0.064, -0.155], [0.067, 0.062, 0.071]);
    sphere(skull, hair, [0, -0.141, -0.18], [0.052, 0.119, 0.045]).rotation.x = 0.27;
    lapel(b.Chest, '#fffaf1', [
      [0, -0.051, 0.134],
      [-0.051, 0.082, 0.126],
      [-0.061, 0.144, 0.109],
      [0, 0.108, 0.126],
      [0.061, 0.144, 0.109],
      [0.051, 0.082, 0.126],
    ]);
    arc(
      b.Chest,
      '#c79b55',
      [
        [-0.048, 0.171, 0.096],
        [0, 0.114, 0.143],
        [0.048, 0.171, 0.096],
      ],
      0.002,
    );
    sphere(b.Chest, '#c79b55', [0, 0.104, 0.145], [0.007, 0.012, 0.004]);
  } else if(outfit?.badge??true) {
    for (const sign of [-1, 1]) {
      line(b.Chest, '#213542', [sign * 0.078, 0.182, 0.091], [sign * 0.053, 0.105, 0.14], 0.0055);
      line(b.Chest, '#213542', [sign * 0.053, 0.105, 0.14], [0, -0.06, 0.137], 0.0055);
    }
    for (let i = 0; i < 3; i++)
      sphere(b.Chest, '#6d9d97', [0, 0.063 - i * 0.045, 0.125], [0.005, 0.005, 0.003]);
    add(b.Chest, new T.BoxGeometry(0.068, 0.096, 0.008), '#f7f5ef', [0, -0.108, 0.136]);
    add(b.Chest, new T.BoxGeometry(0.061, 0.012, 0.009), edge, [0, -0.072, 0.137]);
    add(b.Chest, new T.BoxGeometry(0.037, 0.005, 0.008), '#4f686b', [0, -0.13, 0.138]);
  }
}

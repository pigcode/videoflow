import * as T from 'three';
import {officeObject} from '../../space/geometry';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import type { Stage3DActor, Stage3DScene, Vec3 } from '@shared/staging';
import { placeCharacter } from '../stage-rig';

type Solid = { color: string; matrix: T.Matrix4 };
const yAxis = new T.Vector3(0, 1, 0);
class Architecture {
  elements: Solid[] = [];
  bright: Solid[] = [];
  group = new T.Group();
  block(color: string, position: Vec3, size: Vec3, euler: Vec3 = [0, 0, 0], glow = false) {
    const q = new T.Quaternion().setFromEuler(new T.Euler(...euler));
    (glow ? this.bright : this.elements).push({
      color,
      matrix: new T.Matrix4().compose(new T.Vector3(...position), q, new T.Vector3(...size)),
    });
  }
  beam(color: string, from: Vec3, to: Vec3, w: number, depth = w, glow = false) {
    const a = new T.Vector3(...from),
      b = new T.Vector3(...to),
      vector = b.clone().sub(a);
    const q = new T.Quaternion().setFromUnitVectors(yAxis, vector.clone().normalize());
    (glow ? this.bright : this.elements).push({
      color,
      matrix: new T.Matrix4().compose(a.lerp(b, 0.5), q, new T.Vector3(w, vector.length() + w * 0.25, depth)),
    });
  }
  round(color: string, position: Vec3, top: number, bottom: number, height: number, sides = 20) {
    const mesh = new T.Mesh(
      new T.CylinderGeometry(top, bottom, height, sides),
      new T.MeshStandardMaterial({ color, roughness: 0.57 }),
    );
    mesh.position.set(...position);
    this.group.add(mesh);
  }
  done() {
    const add = (items: Solid[], material: T.Material) => {
      const mesh = new T.InstancedMesh(new T.BoxGeometry(1, 1, 1), material, items.length);
      for (const [i, item] of items.entries()) {
        mesh.setMatrixAt(i, item.matrix);
        mesh.setColorAt(i, new T.Color(item.color));
      }
      mesh.computeBoundingSphere();
      this.group.add(mesh);
    };
    if (this.elements.length)
      add(this.elements, new T.MeshStandardMaterial({ roughness: 0.7, metalness: 0.05 }));
    if (this.bright.length) add(this.bright, new T.MeshBasicMaterial());
    return this.group;
  }
}

function station(g: Architecture, color: string) {
  const shadow = '#172137',
    metal = '#354461',
    silver = '#99afc9',
    lamp = '#bcefff';
  g.block(shadow, [0, 1.93, -0.17], [8.8, 4, 0.32]);
  g.block(metal, [0, 2, 0.005], [3.64, 4, 0.09]);
  for (const k of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const x = k * (2.11 + i * 0.89);
      g.block(color, [x, 1.98, 0.028], [0.81, 3.96, 0.18]);
      g.block(metal, [x, 1.88, 0.13], [0.69, 3.27, 0.08]);
      g.block(shadow, [x + 0.34 * k, 1.99, 0.17], [0.081, 3.92, 0.1]);
      g.block(silver, [x, 3.46, 0.1], [0.81, 0.13, 0.14]);
      for (let j = 0; j < 4; j++) g.block(color, [x, 0.43 + j * 0.067, 0.195], [0.51, 0.025, 0.04]);
      g.block(shadow, [x, 2.085, 0.19], [0.15, 2.13, 0.08]);
      g.block(lamp, [x, 2.23, 0.24], [0.056, 1.56, 0.02], [0, 0, 0], true);
      g.block('#fdb772', [x, 1.323, 0.24], [0.056, 0.125, 0.023], [0, 0, 0], true);
    }
    g.block('#394b68', [0.716 * k, 1.26, 0.135], [1.415, 2.52, 0.075]);
    g.block(shadow, [0.017 * k, 1.34, 0.188], [0.021, 2.68, 0.046]);
    g.block('#495b77', [0.718 * k, 1.32, 0.2], [1.34, 1.89, 0.047]);
    g.block(shadow, [0.85 * k, 1.59, 0.25], [0.44, 0.34, 0.05]);
    for (let i = 0; i < 5; i++) g.block(metal, [0.85 * k, 1.464 + i * 0.065, 0.29], [0.375, 0.03, 0.028]);
    g.block('#fba854', [0.7 * k, 1.821, 0.276], [0.097, 0.051, 0.04], [0, 0, 0], true);
    const rim = (r: number, z: number, width: number, tint: string, lit = false) => {
      const x = 1.4 + r,
        top = 2.72 + r;
      const pts: Vec3[] = [
        [k * (x - 0.34), 0.02, z],
        [k * x, 0.36, z],
        [k * x, 2.25, z],
        [k * (x - 0.47), top, z],
        [0, top, z],
      ];
      for (let j = 1; j < pts.length; j++) g.beam(tint, pts[j - 1], pts[j], width, 0.075, lit);
    };
    rim(0.24, 0.255, 0.28, shadow);
    rim(0.155, 0.345, 0.124, silver);
    rim(0.07, 0.362, 0.07, shadow);
    rim(0.015, 0.378, 0.033, lamp, true);
    g.block(shadow, [1.75 * k, 0.5, 0.53], [0.205, 0.992, 0.667]);
    g.block(silver, [1.75 * k, 0.997, 0.53], [0.24, 0.065, 0.71]);
    for (let i = 0; i < 3; i++) g.block(metal, [1.75 * k, 0.3 + i * 0.185, 0.875], [0.15, 0.112, 0.03]);
  }
  g.block(shadow, [0, 2.971, 0.402], [1.24, 0.232, 0.12]);
  g.block(lamp, [0, 2.976, 0.48], [0.965, 0.075, 0.03], [0, 0, 0], true);
  g.block('#152036', [0, -0.112, 2.93], [9, 0.16, 7.18]);
  for (let i = -4; i < 5; i++)
    for (let j = 0; j < 7; j++)
      g.block((j + i) % 3 ? '#374463' : '#354362', [i, -0.045, j + 0.15], [0.991, 0.09, 0.99]);
  for (const k of [-1, 1]) {
    for (let j = 0; j < 5; j++) {
      g.block(shadow, [k * 2.76, 0.001, j + 0.605], [0.185, 0.009, 0.975]);
      g.block(j % 2 ? silver : lamp, [k * 2.76, 0.008, j + 0.605], [0.047, 0.008, 0.796], [0, 0, 0], true);
    }
    for (let i = 0; i < 10; i++)
      g.block(
        i === 5 ? '#ef9e5c' : silver,
        [k * (0.16 + 0.214 * i), 0.009, 4.22],
        [0.105, 0.01, 0.285],
        [0, 0.22 * k, 0],
      );
    for (let i = 0; i < 12; i++)
      g.block('#8b9ab5', [k * 1.95, 0.012, i * 0.31 + 0.31], [0.028, 0.007, 0.144]);
  }
}

function garden(g: Architecture, color: string) {
  g.block('#a69f91', [0, -0.2, 0], [5.4, 0.4, 4.48]);
  g.block('#e0d5bb', [0, -0.044, 0], [5.52, 0.087, 4.62]);
  for (const k of [-1, 1]) {
    for (const side of [-1, 1]) {
      const x = 2.07 * k,
        z = 1.74 * side;
      g.round('#aaa197', [x, 0.138, z], 0.218, 0.245, 0.276);
      g.round(color, [x, 1.46, z], 0.102, 0.139, 2.568, 28);
      for (const h of [0.29, 2.44, 2.52]) g.round('#e6ae65', [x, h, z], 0.153, 0.153, 0.064);
      g.block('#9f3027', [x, 2.57, z], [0.354, 0.102, 0.59]);
      g.block('#694535', [x, 2.68, z], [0.7, 0.13, 0.435]);
      if (side < 0) {
        g.round('#f45537', [x * 0.8, 2.192, z], 0.136, 0.157, 0.311, 12);
        g.round('#f0b14c', [x * 0.8, 1.95, z], 0.018, 0.032, 0.18);
      }
    }
    g.block('#873128', [0, 2.74, k * 1.74], [5.01, 0.217, 0.212]);
    g.block('#883729', [k * 2.07, 2.76, 0], [0.254, 0.22, 4.49]);
    for (let i = 0; i < 13; i++) {
      const x = (i - 6) * 0.33;
      g.block('#8d382a', [x, 0.425, -1.85], [0.1, 0.85, 0.11]);
    }
    g.block(color, [0, 0.898, -1.85], [4.37, 0.145, 0.144]);
  }
  for (let i = 0; i < 12; i++) {
    const t = i / 12;
    const r = 3.75 - 2.5 * t;
    g.round(i % 2 ? '#2d475c' : '#375062', [0, 2.875 + t * 0.96, 0], r - 0.19, r, 0.149, 4);
    const roof = g.group.children.at(-1)!;
    roof.rotation.y = Math.PI / 4;
    roof.scale.z = 0.88;
  }
  g.round('#c5994a', [0, 4.006, 0], 0.01, 0.23, 0.63);
  g.block('#484f4f', [0, -0.74, 0], [25, 0.06, 24]);
  for (const side of [-1, 1])
    for (let i = 0; i < 28; i++) {
      const h = 3 + 1.6 * Math.sin(i * 13);
      g.round(
        '#52685b',
        [side * (2.98 + (i % 8) * 0.3), h * 0.5 - 0.54, -2.52 + (i % 6) * 0.584],
        0.035,
        0.059,
        h,
      );
    }
}
function alley(g: Architecture, color: string) {
  g.block('#283449', [0, -0.055, 2], [15, 0.11, 23]);
  for (const k of [-1, 1]) {
    for (let j = 0; j < 8; j++) {
      const z = 6 - j * 2.8,
        x = k * 3.44;
      const neon = j % 2 ? '#67ecff' : '#fc639e';
      g.block(color, [x, 2.7, z], [2, 5.4, 2.65]);
      g.block('#141e32', [x - k * 1.02, 1.29, z], [0.093, 2.43, 2.23]);
      g.block(neon, [x - k * 1.08, 2.49, z], [0.15, 0.065, 2.51], [0, 0, 0], true);
      g.block('#1a2336', [x - k * 1.09, 2.7, z], [0.56, 0.183, 2.73]);
      for (let i = 0; i < 7; i++) g.block('#26334d', [x - k * 1.14, 0.25 + 0.27 * i, z], [0.09, 0.07, 1.82]);
      g.block('#10162a', [x - k * 1.35, 3.49, z + 0.81], [0.58, 1.44, 0.168]);
      for (let i = 0; i < 4; i++)
        g.block(neon, [x - k * 1.35, 3.06 + i * 0.3, z + 0.905], [0.36, 0.107, 0.024], [0, 0, 0], true);
      g.block('#526076', [k * 2.26, 0.071, z], [0.43, 0.142, 2.79]);
      g.block(neon, [k * 1.96, 0.012, z], [0.019, 0.015, 2.79], [0, 0, 0], true);
      g.block('#d5cb99', [k * 0.15, 0.012, z], [0.042, 0.013, 1.48]);
    }
    g.round('#4c6075', [k * 1.97, 1.63, 0.5], 0.045, 0.081, 3.26);
    g.block('#97b6cd', [k * 1.65, 3.28, 0.5], [0.77, 0.07, 0.13]);
    g.block('#8cefff', [k * 1.39, 3.21, 0.5], [0.47, 0.05, 0.12], [0, 0, 0], true);
  }
}

export function solidGroup(a: Stage3DActor, scene: Stage3DScene) {
  if(a.fixture&&scene.space)return officeObject(a,scene);
  const root = new T.Group();
  root.position.set(...a.pos);
  root.rotation.set(...a.rot);
  root.scale.set(...a.scale);
  const g = new Architecture(),
    color = a.color;
  const add = (geometry: T.BufferGeometry, y: number) => {
    const mesh = new T.Mesh(
      geometry,
      new T.MeshStandardMaterial({
        color,
        roughness: 0.61,
        side: a.kind === 'plane' ? T.DoubleSide : T.FrontSide,
      }),
    );
    mesh.position.y = y;
    root.add(mesh);
  };
  if (a.kind === 'character')
    placeCharacter(root, a, scene, new T.MeshStandardMaterial({ color, roughness: 0.445, metalness: 0.04 }));
  else if (a.kind === 'plane') add(new T.PlaneGeometry(1, 1), 0);
  else
    switch (a.shape) {
      case 'model':
        break;
      case 'airlock':
        station(g, color);
        break;
      case 'street':
        alley(g, color);
        break;
      case 'pavilion':
        garden(g, color);
        break;
      case 'pedestal':
        for (const [h, r, d, tint] of [
          [0.06, 0.87, 0.12, color],
          [0.55, 0.64, 0.9, '#424957'],
          [1.045, 0.77, 0.15, color],
          [0.94, 0.675, 0.024, '#54cff2'],
        ] as const)
          g.round(tint, [0, h, 0], r, r, d, 8);
        break;
      case 'ball':
        add(new T.SphereGeometry(0.5, 36, 24), 0.5);
        break;
      case 'tube':
        g.round(color, [0, 0.5, 0], 0.5, 0.5, 1, 32);
        break;
      case 'wall':
        g.block(color, [0, 1.57, 0], [6.8, 3.14, 0.13]);
        break;
      case 'floor':
        g.block(color, [0, -0.044, 0], [10, 0.085, 10]);
        break;
      case 'column':
        g.round(color, [0, 1.47, 0], 0.14, 0.16, 2.94);
        for (const h of [0.09, 2.86]) g.block(color, [0, h, 0], [0.46, 0.18, 0.46]);
        break;
      case 'steps':
        for (let i = 0; i < 5; i++)
          g.block(color, [0, 0.079 * (i + 1), 0.55 - 0.281 * i], [1.78, 0.158 * (i + 1), 0.29]);
        break;
      case 'arch': {
        for (const k of [-1, 1]) g.block(color, [k * 1.05, 1.02, 0], [0.21, 2.04, 0.3]);
        add(new T.TorusGeometry(1.05, 0.111, 10, 42, Math.PI), 2.04);
        break;
      }
      case 'desk':
        g.block(color, [0, 0.725, 0], [1.74, 0.066, 1.03]);
        for (const i of [-1, 1])
          for (const k of [-1, 1]) g.block('#403b3b', [i * 0.78, 0.35, k * 0.424], [0.075, 0.7, 0.08]);
        break;
      case 'chair':
        g.block(color, [0, 0.405, 0], [0.536, 0.088, 0.52]);
        g.block(color, [0, 0.69, -0.24], [0.55, 0.592, 0.069]);
        for (const i of [-1, 1])
          for (const k of [-1, 1]) g.block('#363b40', [i * 0.217, 0.192, k * 0.2], [0.047, 0.39, 0.047]);
        break;
      default:
        g.block(color, [0, 0.5, 0], [1, 1, 1]);
    }
  root.add(g.done());
  root.traverse((n) => {
    if (n instanceof T.Mesh) {
      n.castShadow = true;
      n.receiveShadow = true;
    }
  });
  return root;
}
export async function loadMesh(seriesId: string, path: string) {
  const bytes = await window.videoflow.readSetModel(seriesId, path);
  const checkpoint = new T.LoadingManager();
  checkpoint.setURLModifier((url) => {
    if (!url.startsWith('blob:') && !url.startsWith('data:'))
      throw new Error('当前模型包含未打包的外部资源，请改用自包含 GLB');
    return url;
  });
  const root = path.toLowerCase().endsWith('.obj')
    ? new OBJLoader(checkpoint).parse(new TextDecoder().decode(bytes))
    : (await new GLTFLoader(checkpoint).parseAsync(new Uint8Array(bytes).buffer, '')).scene;
  const bounds = new T.Box3().setFromObject(root);
  if (bounds.isEmpty()) throw new Error('模型中没有可显示的几何体');
  const size = bounds.getSize(new T.Vector3()),
    span = Math.max(size.x, size.y, size.z);
  const center = bounds.getCenter(new T.Vector3());
  center.y = bounds.min.y;
  const scale = span > 16 || span < 0.2 ? 3.5 / span : 1;
  root.traverse((o) => {
    if (o instanceof T.Mesh) {
      o.castShadow = true;
      o.receiveShadow = true;
    }
  });
  root.position.sub(center);
  const holder = new T.Group();
  holder.scale.setScalar(scale);
  holder.add(root);
  return holder;
}
export function disposeMeshes(root: T.Object3D) {
  const seen = new Set<T.Material | T.BufferGeometry | T.Texture>();
  root.traverse((o) => {
    const shape = o as T.Mesh;
    if (shape.geometry) seen.add(shape.geometry);
    if (o instanceof T.InstancedMesh) o.dispose();
    if (!shape.material) return;
    for (const m of Array.isArray(shape.material) ? shape.material : [shape.material]) {
      seen.add(m);
      for (const value of Object.values(m)) if (value instanceof T.Texture) seen.add(value);
    }
  });
  for (const r of seen) r.dispose();
}

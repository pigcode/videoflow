import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Stage3DActor, Stage3DScene, Vec3 } from '@shared/staging';
const paper = '#ebede9',
  ash = '#adb0ae',
  steel = '#7b888d',
  ink = '#283339',
  oak = '#d9b588';
const pi = Math.PI,
  zero: Vec3 = [0, 0, 0];
class Kit {
  readonly root = new T.Group();
  private readonly items: T.BufferGeometry[] = [];
  shape(input: T.BufferGeometry, c: string, p: Vec3, r: Vec3 = zero) {
    const geo = input.index ? input.toNonIndexed() : input;
    if (input !== geo) input.dispose();
    geo.applyMatrix4(new T.Matrix4().makeRotationFromEuler(new T.Euler(...r)));
    geo.translate(...p);
    const tint = new T.Color(c),
      colors = new Float32Array(geo.getAttribute('position').count * 3);
    for (let i = 0; i < colors.length; i += 3) tint.toArray(colors, i);
    geo.setAttribute('color', new T.BufferAttribute(colors, 3));
    this.items.push(geo);
  }
  box(c: string, p: Vec3, sz: Vec3, rot: Vec3 = zero, radius = 0) {
    this.shape(radius ? new RoundedBoxGeometry(...sz, 1, radius) : new T.BoxGeometry(...sz), c, p, rot);
  }
  tube(c: string, p: Vec3, top: number, low: number, h: number, rot: Vec3 = zero, n = 12) {
    this.shape(new T.CylinderGeometry(top, low, h, n), c, p, rot);
  }
  dot(c: string, p: Vec3, sz: Vec3, rot: Vec3 = zero) {
    this.shape(new T.SphereGeometry(1, 8, 6).scale(...sz), c, p, rot);
  }
  panel(c: string, p: Vec3, w: number, h: number, alpha: number, yaw = 0) {
    const m = new T.Mesh(
      new T.PlaneGeometry(w, h),
      new T.MeshBasicMaterial({
        color: c,
        transparent: alpha < 1,
        opacity: alpha,
        depthWrite: alpha === 1,
        side: T.DoubleSide,
      }),
    );
    m.position.set(...p);
    m.rotation.y = yaw;
    if (alpha < 1) m.userData.glazing = true;
    this.root.add(m);
    return m;
  }
  canvas(
    p: Vec3,
    w: number,
    h: number,
    yaw: number,
    paint: (ctx: CanvasRenderingContext2D) => void,
    lit = true,
  ) {
    const c = document.createElement('canvas');
    c.width = 768;
    c.height = 512;
    const ctx = c.getContext('2d')!;
    paint(ctx);
    const map = new T.CanvasTexture(c);
    map.colorSpace = T.SRGBColorSpace;
    map.anisotropy = 4;
    const m = new T.Mesh(
      new T.PlaneGeometry(w, h),
      lit ? new T.MeshBasicMaterial({ map }) : new T.MeshStandardMaterial({ map, roughness: 0.8 }),
    );
    m.position.set(...p);
    m.rotation.y = yaw;
    this.root.add(m);
    return m;
  }
  finish() {
    if (!this.items.length) return;
    const merged = mergeGeometries(this.items, false);
    this.items.forEach((b) => b.dispose());
    const obj = new T.Mesh(
      merged,
      new T.MeshStandardMaterial({ vertexColors: true, metalness: 0.05, roughness: 0.73 }),
    );
    obj.castShadow = true;
    obj.receiveShadow = true;
    this.root.add(obj);
  }
}
function wood(k: Kit, p: Vec3, w: number, d: number) {
  k.box(oak, [p[0], p[1] - 0.022, p[2]], [w, 0.043, d], zero, 0.009);
  const surface = k.canvas(
    p,
    w - 0.013,
    d - 0.013,
    0,
    (c) => {
      c.fillStyle = '#dcb88b';
      c.fillRect(0, 0, 768, 512);
      for (let i = 0; i < 370; i++) {
        c.strokeStyle = i % 2 ? 'rgba(89,51,17,.075)' : 'rgba(255,237,214,.3)';
        const y = (i * 31.83) % 511;
        c.beginPath();
        c.moveTo(0, y);
        c.bezierCurveTo(
          240,
          y + 2.6 * Math.sin(i),
          551,
          y - 6 * Math.sin(i * 0.23),
          768,
          y + 2 * Math.cos(i * 0.093),
        );
        c.stroke();
      }
    },
    false,
  );
  surface.rotation.x = -pi / 2;
  surface.receiveShadow = true;
}
function chair(k: Kit, x: number, z: number, c: string, turn = 0, small = false) {
  const sin = Math.sin(turn),
    cos = Math.cos(turn);
  const at = (r: number, y: number, f: number): Vec3 => [x + cos * r + sin * f, y, z + cos * f - sin * r];
  k.tube(steel, at(0, 0.255, 0), 0.034, 0.041, 0.36);
  k.tube(ink, at(0, 0.325, 0), 0.058, 0.049, 0.19);
  for (let i = 0; i < 5; i++) {
    const a = (i * 2 * pi) / 5;
    k.box(steel, at(0.144 * Math.sin(a), 0.079, 0.144 * Math.cos(a)), [0.038, 0.034, 0.29], [0, turn + a, 0]);
    k.tube(
      ink,
      at(0.26 * Math.sin(a), 0.04, 0.26 * Math.cos(a)),
      0.037,
      0.037,
      0.047,
      [pi / 2, 0, a + turn],
      8,
    );
  }
  k.box(ink, at(0, 0.392, 0.012), [0.445, 0.065, 0.395], [0, turn, 0], 0.034);
  k.box(c, at(0, 0.438, 0.015), [0.5, 0.09, 0.46], [0, turn, 0], 0.041);
  k.box(
    c,
    at(0, small ? 0.683 : 0.755, -0.255),
    [0.436, small ? 0.35 : 0.51, 0.051],
    [-0.08, turn, 0],
    0.024,
  );
  for (let i = 0; i < (small ? 9 : 14); i++)
    k.box(
      c === ink ? '#435157' : '#657274',
      at(0, 0.561 + i * 0.03, -0.286 - i * 0.002),
      [0.37, 0.008, 0.013],
      [0, turn, 0],
    );
  for (const s of [-1, 1]) {
    k.box(c, at(s * 0.217, 0.663, -0.247), [0.035, 0.452, 0.055], [0, turn, 0], 0.016);
    if (!small) {
      k.box(ink, at(s * 0.264, 0.527, -0.04), [0.025, 0.21, 0.04], [0, turn, 0]);
      k.box('#45545c', at(s * 0.264, 0.63, -0.026), [0.052, 0.027, 0.198], [0, turn, 0], 0.011);
    }
  }
}
function desk(k: Kit, w: number, d: number, id: string, owned: boolean, privateOffice: boolean) {
  const edge = w / 2,
    side = d / 2,
    seed = parseInt(id.slice(1)) || 1,
    dual = id.startsWith('D') && owned;
  wood(k, [0, 0.748, 0], w, d);
  for (const s of [-1, 1]) {
    const x = s * (edge - 0.058);
    k.box(paper, [x, 0.685, 0], [0.083, 0.05, d - 0.047]);
    for (const j of [-1, 1]) k.box(paper, [x, 0.331, j * (side - 0.058)], [0.061, 0.676, 0.061]);
  }
  k.box(ash, [0, 0.639, side - 0.12], [w - 0.12, 0.075, 0.065]);
  if (privateOffice) k.box('#a47956', [0, 0.432, 0.025], [w - 0.15, 0.52, 0.04]);
  const drawer = edge - 0.311;
  k.box('#e4e5e1', [drawer, 0.343, 0.066], [0.39, 0.627, 0.52], zero, 0.012);
  for (let i = 0; i < 3; i++) {
    k.box(paper, [drawer, 0.152 + i * 0.188, -0.201], [0.38, 0.18, 0.019]);
    k.box(steel, [drawer, 0.195 + i * 0.188, -0.215], [0.091, 0.013, 0.019]);
  }
  if (!owned && seed % 3 === 1) return;
  const flip = seed % 2 ? -1 : 1;
  for (const n of dual ? [-1, 1] : [0]) {
    const x = n * Math.min(w * 0.183, 0.281),
      z = 0.135;
    k.box(ink, [x, 0.761, z], [0.198, 0.016, 0.176]);
    k.box(ink, [x, 0.922, z + 0.025], [0.038, 0.326, 0.046]);
    k.box('#2d3438', [x, 1.096, z], [0.541, 0.322, 0.041], zero, 0.012);
    k.canvas([x, 1.098, z - 0.0218], 0.519, 0.296, pi, (c) => {
      c.fillStyle = owned ? (dual ? '#182732' : '#e1e5e7') : '#20292d';
      c.fillRect(0, 0, 768, 512);
      if (!owned) return;
      c.fillStyle = dual ? '#293748' : '#3d5d74';
      c.fillRect(0, 0, 768, 38);
      c.fillStyle = dual ? '#243447' : '#c7d2d4';
      c.fillRect(0, 38, 153, 474);
      if (dual) {
        for (let i = 0; i < 28; i++) {
          c.fillStyle = ['#6098b2', '#b8d6c1', '#eeb977', '#9fabbb'][(i + seed) % 4];
          c.fillRect(171 + (i % 6) * 9, 62 + i * 15, 69 + ((127 * i + 18 * seed) % 363), 5);
        }
      } else {
        for (let i = 0; i < 6; i++)
          for (let j = 0; j < 6; j++) {
            c.fillStyle = ['#99b8c0', '#bccece', '#e2c19c', '#accdb6'][(i + j * 3 + seed) % 4];
            c.fillRect(174 + i * 94, 74 + j * 63, 81, 19 + (((j + 1) * i * 7) % 30));
          }
      }
    });
  }
  k.box('#414c4e', [0.012, 0.764, -d * 0.248], [0.43, 0.025, 0.14], zero, 0.008);
  for (let i = 0; i < 4; i++)
    k.box('#6e7779', [0.01, 0.778, -d * 0.248 + (i - 1.5) * 0.03], [0.395, 0.003, 0.013]);
  k.dot('#495253', [-0.325, 0.77, -0.175], [0.036, 0.021, 0.056]);
  if (!owned) return;
  const x = Math.min(edge - 0.093, 0.645) * flip;
  const palette = ['#ae664d', '#2d7074', '#a38a60', '#385173'];
  k.tube(palette[seed % 4], [x, 0.81, -0.085], 0.042, 0.038, 0.119);
  k.tube('#64472c', [x, 0.871, -0.085], 0.034, 0.034, 0.004);
  k.box('#c7bdaa', [-x, 0.77, -0.08], [0.179, 0.04, 0.222], [0, -0.113, 0]);
  k.box(paper, [-x, 0.794, -0.08], [0.171, 0.008, 0.213], [0, -0.113, 0]);
  if (!dual && seed % 2)
    for (let i = 0; i < 3; i++)
      k.box([ash, paper, '#8f9a99'][i], [x - i * 0.06 * flip, 0.897, 0.24], [0.052, 0.3, 0.16]);
}
function plant(k: Kit) {
  k.tube('#d4d3cd', [0, 0.205, 0], 0.202, 0.163, 0.41);
  k.tube('#69533f', [0, 0.409, 0], 0.183, 0.18, 0.019);
  for (let i = 0; i < 27; i++) {
    const a = i * 2.4,
      d = 0.15 + Math.sin(i * 0.5) * 0.095,
      y = 0.731 + i * 0.032;
    k.tube(
      '#3d604f',
      [Math.sin(a) * d * 0.5, 0.4 + (y - 0.4) / 2, Math.cos(a) * d * 0.5],
      0.006,
      0.009,
      Math.hypot(d, y - 0.4),
      [Math.atan2(d, y - 0.4), a, 0],
      5,
    );
    k.dot(
      ['#426849', '#638658', '#376352', '#5c8859'][i % 4],
      [Math.sin(a) * d, y, Math.cos(a) * d],
      [0.063, 0.22, 0.035],
      [0.88 + 0.32 * Math.sin(i * 0.28), a, 0],
    );
  }
}

function shell(k: Kit, w: number, h: number, far: boolean) {
  const frame = '#7e8b90';
  k.box('#ebebea', [0, 0.174, 0], [w, 0.348, 0.18]);
  k.box('#dbdfe2', [0, h - 0.126, 0], [w, 0.252, 0.182]);
  const n = Math.max(1, Math.round(w / 1.46));
  for (let i = 0; i <= n; i++) k.box(frame, [-w / 2 + (w * i) / n, h / 2, 0], [0.052, h, 0.082]);
  k.box(frame, [0, 1.044, 0], [w, 0.041, 0.095]);
  k.box('#dbe0de', [0, 0.36, 0.055], [w, 0.045, 0.235]);
  k.panel('#cadeed', [0, h / 2, 0], w, h, 0.14);
  // A real depth-separated skyline outside the glass. It stays still as the camera moves.
  const sky = k.panel('#eef7fb', [0, 4, -13], w * 5, 34, 1);
  sky.userData.exterior = true;
  const skyline = new Kit();
  for (let i = 0; i < 39; i++) {
    const x = i * 1.84 - 35,
      y = 0.1 + 2.91 * Math.sin(i * 2.47) + (far ? 0.55 : 0),
      d = -4.8 - (i % 5) * 1.34;
    const tint = ['#a9bdcc', '#c2cdd3', '#d1dddf', '#9facbc', '#b9cad1'][i % 5];
    skyline.box(tint, [x, y - 5, d], [1.635, 10, 1.381]);
    for (let j = 0; j < 17; j++)
      skyline.box('#d3e2e9', [x, y - 0.16 - j * 0.344, d + 0.701], [1.54, 0.197, 0.025]);
    for (let j = -1; j <= 1; j++)
      skyline.box(tint, [x + j * 0.368, y - 2.94, d + 0.719], [0.032, 5.86, 0.034]);
    skyline.box('#bacdd6', [x - 0.15, y + 0.12, d], [0.81, 0.24, 0.775]);
  }
  skyline.finish();
  skyline.root.userData.exterior = true;
  skyline.root.traverse((n) => {
    if (n instanceof T.Mesh) n.castShadow = false;
  });
  k.root.add(skyline.root);
}
function furnished(k: Kit, w: number, d: number, kind: string) {
  if (kind === 'meeting') {
    const half = Math.min(1.91, w * 0.313),
      halfWidth = Math.min(0.615, d * 0.18);
    wood(k, [0, 0.74, 0], half * 2, halfWidth * 2);
    for (const i of [-1, 1]) {
      k.box(steel, [i * half * 0.68, 0.35, 0], [0.125, 0.7, 0.77]);
      for (let j = 0; j < 4; j++)
        chair(k, (j - 1.5) * half * 0.481, i * (halfWidth + 0.391), '#5f696a', i > 0 ? pi : 0, true);
    }
    k.box(ink, [0, 1.43, d * 0.5 - 0.088], [1.85, 1.026, 0.078]);
    k.box('#598099', [0, 1.43, d * 0.5 - 0.14], [1.77, 0.95, 0.031]);
    k.box(paper, [1.79, 1.41, d * 0.5 - 0.101], [1.48, 1.13, 0.065]);
  } else if (kind === 'lounge') {
    const x = Math.min(0.783, w * 0.26);
    for (const s of [-1, 1]) {
      k.box('#b9a48f', [s * x, 0.333, 0.134], [0.72, 0.365, 0.74], zero, 0.083);
      k.box('#c7b9a6', [s * (x + 0.312), 0.603, 0.134], [0.13, 0.69, 0.767], zero, 0.049);
      for (const i of [-1, 1])
        k.box('#cabba7', [s * x, 0.513, 0.134 + i * 0.349], [0.705, 0.248, 0.103], zero, 0.035);
    }
    k.tube(oak, [0, 0.465, 0.113], 0.265, 0.265, 0.065);
    k.tube(ink, [0, 0.222, 0.113], 0.039, 0.102, 0.443);
    for (let i = 0; i < w * 14; i++)
      k.box(oak, [-w * 0.5 + 0.036 + i * 0.071, 1.412, d / 2 - 0.081], [0.056, 2.8, 0.055]);
    k.box('#bb9067', [0, 0.459, d / 2 - 0.324], [w * 0.632, 0.913, 0.479]);
  } else {
    const z = d * 0.5 - 0.385;
    k.box('#cec6b8', [0, 0.464, z], [w - 0.1, 0.921, 0.62]);
    k.box('#fafafa', [0, 0.937, z], [w - 0.096, 0.04, 0.68]);
    k.box(paper, [0, 2.114, z + 0.124], [w - 0.06, 0.711, 0.431]);
    k.box('#a8afad', [w * 0.5 - 0.371, 0.964, z], [0.62, 1.924, 0.658]);
    k.box(ink, [w * 0.5 - 0.65, 1.381, z - 0.346], [0.021, 0.45, 0.063]);
    k.box(ink, [-w * 0.29, 1.19, z], [0.319, 0.474, 0.403]);
    k.box('#adaba0', [-w * 0.29, 1.279, z - 0.23], [0.304, 0.149, 0.069]);
    k.tube(steel, [0, 1.106, z], 0.092, 0.123, 0.347);
  }
}
export function officeObject(a: Stage3DActor, scene: Stage3DScene) {
  const root = new T.Group(),
    k = new Kit(),
    [w, h, d] = a.scale;
  root.name = 'Office_' + a.id;
  root.userData = { fixture: a.fixture, ...(a.seatId ? { seatId: a.seatId } : {}) };
  root.position.set(...a.pos);
  root.rotation.set(...a.rot);
  root.scale.set(...a.scale);
  k.root.scale.set(1 / w, 1 / h, 1 / d);
  root.add(k.root);
  const owned = scene.space?.floor.seats.some((s) => s.id === a.seatId && s.owner) ?? false;
  switch (a.fixture) {
    case 'floor': {
      k.box('#777779', [0, -0.032, 0], [w, 0.058, d]);
      const floor = k.canvas(
        [0, 0, 0],
        w,
        d,
        0,
        (c) => {
          c.fillStyle = '#969590';
          c.fillRect(0, 0, 768, 512);
          for (let y = 0; y < 512; y += 24)
            for (let x = 0; x < 768; x += 24) {
              c.fillStyle = 'rgba(57,54,46,' + (0.025 + 0.023 * Math.sin(x * 21 + y * 8)) + ')';
              c.fillRect(x, y, 23.7, 23.7);
            }
          for (let i = 0; i < 42000; i++) {
            c.fillStyle = i % 2 ? '#55596235' : '#ffffff2e';
            c.fillRect((i * 2.618 * 79) % 768, Math.abs(Math.sin(i * 0.75167) * 514), 1.4, 0.66);
          }
        },
        false,
      );
      floor.receiveShadow = true;
      floor.rotation.x = -pi / 2;
      break;
    }
    case 'ceiling': {
      k.box('#dedcd6', [0, 0.053, 0], [w, 0.091, d]);
      for (let i = 0; i <= w; i += 1.2) k.box('#acada8', [-w / 2 + i, 0.011, 0], [0.012, 0.021, d]);
      for (let i = 0; i <= d; i += 0.6) k.box('#acada8', [0, 0.011, -d / 2 + i], [w, 0.02, 0.012]);
      for (let z = -d / 2 + 1; z < d / 2; z += 2.4)
        for (let x = -w / 2 + 1.3; x < w / 2; x += 2.4) {
          k.box('#b3b7b7', [x, 0.004, z], [1.15, 0.033, 0.248]);
          k.panel('#fffef9', [x, -0.018, z], 1.103, 0.206, 1).rotation.x = pi / 2;
          if (x > 0 && x < 2.4)
            for (let i = 0; i < 7; i++) k.box(steel, [x + 0.74, 0, z + i * 0.04], [0.175, 0.016, 0.014]);
        }
      break;
    }
    case 'window':
      shell(k, w, h, a.id === 'far-wall');
      break;
    case 'front': {
      for (const s of [-1, 1]) k.box(ink, [s * (w / 2 - 0.045), h / 2, 0], [0.09, h, 0.13]);
      // The operator can back through the open entry. Continue the floor and ceiling
      // into the camera bay, without extending the walkable, calibrated footprint.
      const bay = new Kit();
      bay.box('#969590', [0, -0.029, -4.52], [w + 1, 0.056, 9.05]);
      bay.box('#dcdad2', [0, h + 0.04, -4.52], [w + 1, 0.07, 9.05]);
      for (let i = 0; i < 16; i++) bay.box('#b3b6b1', [0, h - 0.003, -0.6 * i], [w + 0.4, 0.009, 0.017]);
      for (let i = -w / 2; i < w / 2; i += 1.2)
        bay.box('#b3b6b1', [i, h - 0.003, -4.52], [0.015, 0.01, 9.04]);
      for (let i = 0.9; i < 9; i += 2.4)
        for (let j = -w / 2 + 1; j < w / 2; j += 2.4)
          bay.box('#fafaf5', [j, h - 0.015, -i], [0.228, 0.034, 1.1]);
      bay.finish();
      bay.root.userData.exterior = true;
      bay.root.traverse((n) => {
        if (n instanceof T.Mesh) {
          n.castShadow = false;
          const old = n.material;
          n.material = new T.MeshBasicMaterial({ vertexColors: true });
          old.dispose();
        }
      });
      k.root.add(bay.root);
      const entry = k.canvas([0, h / 2, -0.032], w + 0.09, h + 0.035, 0, (c) => {
        c.fillStyle = '#dedbd6';
        c.fillRect(0, 0, 768, 512);
        c.fillStyle = '#859195';
        c.fillRect(0, 490, 768, 22);
        c.fillStyle = '#32474c';
        c.fillRect(397, 45, 159, 467);
        c.fillStyle = '#b2c6c8';
        c.fillRect(403, 57, 70, 439);
        c.fillRect(480, 57, 70, 439);
        c.fillStyle = '#f6f3ed';
        c.fillRect(403, 230, 147, 52);
        c.fillStyle = '#747e80';
        c.fillRect(464, 206, 3, 123);
        c.fillRect(485, 206, 3, 123);
      });
      entry.userData.interior = true;
      break;
    }
    case 'wall':
      k.box(a.color, [0, h / 2, 0], [w, h, d]);
      k.box(steel, [0, 0.063, 0], [w, 0.125, d + 0.06]);
      break;
    case 'door':
      for (const s of [-1, 1]) k.box('#354049', [s * (w / 2 - 0.019), h / 2, 0], [0.045, h, d]);
      k.box(ink, [0, 2.27, 0], [w, 0.068, d]);
      k.panel('#a4b8bc', [0, 2.27 + (h - 2.27) * 0.5, 0], w, h - 2.27, 0.26);
      break;
    case 'glass':
    case 'blinds': {
      const n = Math.max(1, Math.round(w / 1.44));
      for (let i = 0; i <= n; i++) k.box(ink, [-w / 2 + (i * w) / n, h * 0.5, 0], [0.039, h, d]);
      for (const y of [0.042, h - 0.042]) k.box(ink, [0, y, 0], [w, 0.08, d]);
      k.panel('#9bb5b9', [0, h / 2, 0], w, h, 0.18);
      if (a.fixture === 'blinds')
        for (let i = 0; i < 39; i++)
          k.box('#9ba39e', [0, 0.3 + (i * (h - 0.49)) / 39, 0], [w, 0.014, 0.024], [0.31, 0, 0]);
      else k.panel('#dce4e5', [0, 1.22, 0.005], w, 0.183, 0.3);
      break;
    }
    case 'column':
      k.box('#eeeae0', [0, h / 2, 0], [w, h, d]);
      break;
    case 'plant':
      plant(k);
      break;
    case 'board':
      k.box('#d1d6d1', [0, 1.258, 0], [1.182, 0.872, 0.054]);
      k.canvas([0, 1.26, 0.029], 1.144, 0.826, 0, (c) => {
        c.fillStyle = '#f5f6f1';
        c.fillRect(0, 0, 768, 512);
        for (let i = 0; i < 24; i++) {
          if (i % 7 === 1 || i === 15) continue;
          c.fillStyle = ['#dfa4a8', '#ebd578', '#97c1ce', '#94c7b3'][i % 4];
          c.fillRect(80 + 105 * (i % 6), 74 + Math.floor(i / 6) * 99, 69, 64);
        }
      });
      for (const i of [-1, 1]) {
        k.tube(steel, [0.48 * i, 0.783, 0], 0.017, 0.017, 1.451);
        k.box(steel, [0.48 * i, 0.051, 0], [0.054, 0.066, 0.432]);
      }
      break;
    case 'worktop':
    case 'executive':
      desk(k, w, d, a.seatId || 'U1', owned, a.fixture === 'executive');
      break;
    case 'taskChair':
      chair(k, 0, 0, a.color);
      break;
    case 'pantry':
    case 'meeting':
    case 'lounge':
      furnished(k, w, d, a.fixture);
      break;
  }
  k.finish();
  if (a.fixture === 'ceiling')
    k.root.traverse((o) => {
      if (o instanceof T.Mesh && o.material instanceof T.MeshStandardMaterial) {
        const previous = o.material;
        o.material = new T.MeshBasicMaterial({ vertexColors: true });
        previous.dispose();
      }
    });
  root.traverse((o) => {
    if (o instanceof T.Mesh && (a.fixture === 'ceiling' || a.fixture === 'window')) o.castShadow = false;
  });
  return root;
}

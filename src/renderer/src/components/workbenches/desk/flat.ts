import type { Stage3DScene, Stage3DCamera, Stage3DActor, Stage3DActorKind, Vec3 } from '@shared/staging';
type ResolvedTheme = 'dark' | 'light';

// Three.js / Canvas2D viewport & 3D scene-object data colors (never applied to UI chrome)
export const STAGE3D_CLEAR_HEX: Record<ResolvedTheme, string> = {
  dark: '#191919',
  light: '#ededf0',
};

const STAGE3D_GRID_HEX: Record<ResolvedTheme, { center: string; line: string }> = {
  dark: { center: '#45454a', line: '#2b2b2e' },
  light: { center: '#a1a1aa', line: '#d4d4da' },
};

const DEFAULT_ACTOR_COLOR: Record<Stage3DActorKind, string> = {
  character: '#5ca8f6',
  prop: '#e2b14c',
  plane: '#52525b',
};

const SELECTED_OUTLINE_HEX = '#5ca8f6';
const FALLBACK_LIGHT_HEX = '#ffffff';
const HEX6_RE = /^#[0-9a-fA-F]{6}$/;

export const DEFAULT_STAGE3D_CAMERA: Stage3DCamera = {
  pos: [0, 1.8, 5.2],
  target: [0, 1.0, 0],
  fov: 45,
};

const MIN_ORBIT_DIST = 1.2;
const MAX_ORBIT_DIST = 40;
const MIN_POLAR = 0.08;
const MAX_POLAR = Math.PI - 0.08;
const ORBIT_SENSITIVITY = 0.0075;
const ZOOM_SENSITIVITY = 0.0014;

function round3(value: number): number {
  const r = Number(value.toFixed(3));
  return Object.is(r, -0) ? 0 : r;
}

function round1(value: number): number {
  const r = Number(value.toFixed(1));
  return Object.is(r, -0) ? 0 : r;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function normalizeHexColor(value: string, fallback: string): string {
  return HEX6_RE.test(value) ? value : fallback;
}

export function radToDeg(rad: number): number {
  return round1((rad * 180) / Math.PI);
}

export function degToRad(deg: number): number {
  const r = Number(((deg * Math.PI) / 180).toFixed(6));
  return Object.is(r, -0) ? 0 : r;
}

export function orbitCamera(camera: Stage3DCamera, deltaX: number, deltaY: number): Stage3DCamera {
  const ox = camera.pos[0] - camera.target[0];
  const oy = camera.pos[1] - camera.target[1];
  const oz = camera.pos[2] - camera.target[2];
  const radius = Math.max(0.001, Math.hypot(ox, oy, oz));

  const theta = Math.atan2(ox, oz) - deltaX * ORBIT_SENSITIVITY;
  const phi = clamp(Math.acos(clamp(oy / radius, -1, 1)) - deltaY * ORBIT_SENSITIVITY, MIN_POLAR, MAX_POLAR);

  const sinPhi = Math.sin(phi);
  return {
    fov: camera.fov,
    target: [...camera.target] as Vec3,
    pos: [
      round3(camera.target[0] + radius * sinPhi * Math.sin(theta)),
      round3(camera.target[1] + radius * Math.cos(phi)),
      round3(camera.target[2] + radius * sinPhi * Math.cos(theta)),
    ],
  };
}

export function zoomCamera(camera: Stage3DCamera, deltaY: number): Stage3DCamera {
  const ox = camera.pos[0] - camera.target[0];
  const oy = camera.pos[1] - camera.target[1];
  const oz = camera.pos[2] - camera.target[2];
  const current = Math.max(0.001, Math.hypot(ox, oy, oz));
  const factor = Math.exp(clamp(deltaY, -1000, 1000) * ZOOM_SENSITIVITY);
  const next = clamp(current * factor, MIN_ORBIT_DIST, MAX_ORBIT_DIST);
  const scale = next / current;
  return {
    fov: camera.fov,
    target: [...camera.target] as Vec3,
    pos: [
      round3(camera.target[0] + ox * scale),
      round3(camera.target[1] + oy * scale),
      round3(camera.target[2] + oz * scale),
    ],
  };
}

export function projectPointToCanvas(
  point: Vec3,
  camera: Stage3DCamera,
  width: number,
  height: number,
): { x: number; y: number; depth: number } | null {
  if (width <= 0 || height <= 0) return null;
  let fx = camera.target[0] - camera.pos[0];
  let fy = camera.target[1] - camera.pos[1];
  let fz = camera.target[2] - camera.pos[2];
  const flen = Math.hypot(fx, fy, fz);
  if (flen < 1e-6) return null;
  fx /= flen;
  fy /= flen;
  fz /= flen;

  // World up [0, 1, 0] (fallback [0, 0, -1] if looking straight up/down)
  let upX = 0;
  let upY = 1;
  let upZ = 0;
  if (Math.abs(fy) > 0.995) {
    upX = 0;
    upY = 0;
    upZ = -1;
  }

  let rx = fy * upZ - fz * upY;
  let ry = fz * upX - fx * upZ;
  let rz = fx * upY - fy * upX;
  const rlen = Math.hypot(rx, ry, rz);
  if (rlen < 1e-6) return null;
  rx /= rlen;
  ry /= rlen;
  rz /= rlen;

  const ux = ry * fz - rz * fy;
  const uy = rz * fx - rx * fz;
  const uz = rx * fy - ry * fx;

  const dx = point[0] - camera.pos[0];
  const dy = point[1] - camera.pos[1];
  const dz = point[2] - camera.pos[2];

  const depth = dx * fx + dy * fy + dz * fz;
  if (depth <= 0.05) return null;

  const cx = dx * rx + dy * ry + dz * rz;
  const cy = dx * ux + dy * uy + dz * uz;
  const fovRad = (clamp(camera.fov, 15, 120) * Math.PI) / 180;
  const focal = (height * 0.5) / Math.tan(fovRad * 0.5);

  return {
    x: width * 0.5 + (cx * focal) / depth,
    y: height * 0.5 - (cy * focal) / depth,
    depth,
  };
}

function transformActorPoint(local: Vec3, actor: Stage3DActor): Vec3 {
  let x = local[0] * actor.scale[0];
  let y = local[1] * actor.scale[1];
  let z = local[2] * actor.scale[2];

  const [rx, ry, rz] = actor.rot;
  const cx = Math.cos(rx);
  const sx = Math.sin(rx);
  const cy = Math.cos(ry);
  const sy = Math.sin(ry);
  const cz = Math.cos(rz);
  const sz = Math.sin(rz);

  // Rotate X -> Y -> Z (matches Three.js default Euler XYZ)
  const y1 = y * cx - z * sx;
  const z1 = y * sx + z * cx;
  y = y1;
  z = z1;

  const x2 = x * cy + z * sy;
  const z2 = -x * sy + z * cy;
  x = x2;
  z = z2;

  const x3 = x * cz - y * sz;
  const y3 = x * sz + y * cz;
  x = x3;
  y = y3;

  return [x + actor.pos[0], y + actor.pos[1], z + actor.pos[2]];
}

function getActorWireframeSegments(actor: Stage3DActor): Array<[Vec3, Vec3]> {
  const boxSegments = (hw: number, y0: number, y1: number, hd: number): Array<[Vec3, Vec3]> => {
    const v: Vec3[] = [
      [-hw, y0, -hd],
      [hw, y0, -hd],
      [hw, y0, hd],
      [-hw, y0, hd],
      [-hw, y1, -hd],
      [hw, y1, -hd],
      [hw, y1, hd],
      [-hw, y1, hd],
    ];
    const edges: Array<[number, number]> = [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 0],
      [4, 5],
      [5, 6],
      [6, 7],
      [7, 4],
      [0, 4],
      [1, 5],
      [2, 6],
      [3, 7],
    ];
    return edges.map(([a, b]) => [transformActorPoint(v[a], actor), transformActorPoint(v[b], actor)]);
  };

  if (actor.kind === 'character') {
    return [...boxSegments(0.24, 0, 1.24, 0.2), ...boxSegments(0.18, 1.3, 1.66, 0.18)];
  }
  if (actor.kind === 'prop') {
    return boxSegments(0.5, 0, 1, 0.5);
  }
  const corners: Vec3[] = [
    [-0.5, -0.5, 0],
    [0.5, -0.5, 0],
    [0.5, 0.5, 0],
    [-0.5, 0.5, 0],
  ].map((p) => transformActorPoint(p as Vec3, actor));
  return [
    [corners[0], corners[1]],
    [corners[1], corners[2]],
    [corners[2], corners[3]],
    [corners[3], corners[0]],
    [corners[0], corners[2]],
    [corners[1], corners[3]],
  ];
}

export function drawCanvas2DWireframe(
  canvas: HTMLCanvasElement,
  scene: Stage3DScene,
  camera: Stage3DCamera,
  selectedActorId: string | null,
  theme: ResolvedTheme,
  width: number,
  height: number,
  capture = false,
): void {
  const ctx = canvas.getContext('2d');
  if (!ctx || width <= 0 || height <= 0) return;

  const dpr = !capture && typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const targetW = Math.max(1, Math.floor(width * dpr));
  const targetH = Math.max(1, Math.floor(height * dpr));
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  ctx.save();
  ctx.scale(dpr, dpr);
  ctx.fillStyle = STAGE3D_CLEAR_HEX[theme];
  ctx.fillRect(0, 0, width, height);

  const drawSeg = (a: Vec3, b: Vec3) => {
    const pa = projectPointToCanvas(a, camera, width, height);
    const pb = projectPointToCanvas(b, camera, width, height);
    if (!pa || !pb) return;
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
  };

  // Ground grid
  const grid = STAGE3D_GRID_HEX[theme];
  ctx.lineWidth = 1;
  for (let i = -6; !capture && i <= 6; i += 1) {
    ctx.strokeStyle = i === 0 ? grid.center : grid.line;
    drawSeg([i, 0, -6], [i, 0, 6]);
    drawSeg([-6, 0, i], [6, 0, i]);
  }

  // Actors
  for (const actor of scene.actors) {
    if (actor.hidden) continue;
    const isSel = actor.id === selectedActorId;
    ctx.strokeStyle = isSel
      ? SELECTED_OUTLINE_HEX
      : normalizeHexColor(actor.color, DEFAULT_ACTOR_COLOR[actor.kind]);
    ctx.lineWidth = isSel ? 2.2 : actor.kind === 'plane' ? 1 : 1.4;
    for (const [a, b] of getActorWireframeSegments(actor)) {
      drawSeg(a, b);
    }
  }

  // Lights
  for (const light of capture ? [] : scene.lights) {
    const p = projectPointToCanvas(light.pos, camera, width, height);
    if (!p) continue;
    ctx.fillStyle = normalizeHexColor(light.color, FALLBACK_LIGHT_HEX);
    ctx.beginPath();
    ctx.arc(p.x, p.y, 4, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.restore();
}

import { randomUUID } from 'node:crypto';
import {verifyBinding} from '../space/library';
import { constants, existsSync } from 'node:fs';
import { access, mkdir, open, readFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  sceneSchema,
  stageView,
  selectCamera,
  updateLiveCamera,
  presetSchema,
  type CameraPreset,
  type Stage3DScene,
  type Stage3DSnapshot,
} from '@shared/staging';
export type {
  Vec3,
  Stage3DActorKind,
  Stage3DLightKind,
  Stage3DActor,
  Stage3DLight,
  Stage3DSnapshot,
  Stage3DCamera,
  Stage3DScene,
} from '@shared/staging';

export interface SaveStage3DSnapshotOptions {
  seriesRoot: string;
  episodeId: string;
  sceneId: string;
  label: string;
  pngDataUrl: string;
  scene?: Stage3DScene;
  cameraId?: string;
  framing?: CameraPreset;
}

export interface BuildScultaArgsOptions {
  inputImage: string;
  outDir: string;
  views?: number;
}

export interface ScultaProbeResult {
  available: boolean;
  command: string | null;
}

export interface ProbeScultaOptions {
  pathEnv?: string;
  homeDir?: string;
  platform?: NodeJS.Platform;
}

const SCENE_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const PNG_DATA_URL_PREFIX = 'data:image/png;base64,';
const BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

function assertValidSceneId(sceneId: string): string {
  if (!SCENE_ID_RE.test(sceneId)) {
    throw new Error('场景 ID 仅允许字母、数字、下划线或短横线（1–64 字符）');
  }
  return sceneId;
}

function assertSafePathSegment(value: string, label: string): string {
  if (
    !value ||
    value === '.' ||
    value === '..' ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\0')
  ) {
    throw new Error(`非法的${label}：${value}`);
  }
  return value;
}

async function writeFileAtomic(filePath: string, data: string | Uint8Array): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  const fh = await open(tmpPath, 'w');
  try {
    await fh.writeFile(data);
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => {});
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  await fh.close();
  try {
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

async function isExecutableFile(filePath: string, platform: NodeJS.Platform): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) {
      return false;
    }
    if (platform !== 'win32') {
      await access(filePath, constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

function sceneFilePath(episodeDir: string, sceneId: string): string {
  return join(episodeDir, 'stage3d', `${assertValidSceneId(sceneId)}.json`);
}

export function createDefaultStage3DScene(id: string, title?: string): Stage3DScene {
  const validId = assertValidSceneId(id);
  return {
    schemaVersion: 1,
    id: validId,
    title: title?.trim() || '虚拟片场 1',
    camera: {
      pos: [0, 1.8, 5.2],
      target: [0, 1.0, 0],
      fov: 45,
    },
    actors: [
      {
        id: 'actor-ground',
        name: '地面',
        kind: 'plane',
        pos: [0, 0, 0],
        rot: [-Math.PI / 2, 0, 0],
        scale: [12, 12, 1],
        color: '#262626',
        entityId: null,
      },
      {
        id: 'actor-hero',
        name: '主角站位',
        kind: 'character',
        pos: [0, 0, 0],
        rot: [0, 0, 0],
        scale: [1, 1, 1],
        color: '#5ca8f6',
        entityId: null,
      },
    ],
    lights: [
      {
        id: 'light-key',
        kind: 'key',
        pos: [4, 6, 4],
        intensity: 1.4,
        color: '#fff4e6',
      },
      {
        id: 'light-fill',
        kind: 'fill',
        pos: [-4, 3, 3],
        intensity: 0.65,
        color: '#dbeafe',
      },
      {
        id: 'light-rim',
        kind: 'rim',
        pos: [0, 4, -5],
        intensity: 0.9,
        color: '#e0f2fe',
      },
    ],
    snapshots: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function listStage3DScenes(episodeDir: string) {
  const dir = join(episodeDir, 'stage3d');
  if (!existsSync(dir)) return [];
  const files = await readdir(dir, { withFileTypes: true });
  const list = [];
  for (const file of files) {
    if (!file.isFile() || !file.name.endsWith('.json')) continue;
    const id = file.name.slice(0, -5);
    if (!SCENE_ID_RE.test(id)) continue;
    const scene = await loadStage3DScene(episodeDir, id).catch(() => null);
    if (scene) list.push({ id, title: scene.title });
  }
  return list;
}

export async function loadStage3DScene(episodeDir: string, sceneId: string): Promise<Stage3DScene> {
  const filePath = sceneFilePath(episodeDir, sceneId);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return createDefaultStage3DScene(sceneId);
    }
    throw err;
  }
  const parsed = JSON.parse(raw) as Partial<Stage3DScene>;
  const fallback = createDefaultStage3DScene(sceneId, parsed.title);
  return sceneSchema.parse({
    ...parsed,
    schemaVersion: 1,
    id: sceneId,
    title: typeof parsed.title === 'string' ? parsed.title : fallback.title,
    camera: parsed.camera ?? fallback.camera,
    actors: Array.isArray(parsed.actors) ? parsed.actors : fallback.actors,
    lights: Array.isArray(parsed.lights) ? parsed.lights : fallback.lights,
    snapshots: Array.isArray(parsed.snapshots) ? parsed.snapshots : [],
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : fallback.updatedAt,
  });
}

export async function saveStage3DScene(episodeDir: string, scene: Stage3DScene): Promise<Stage3DScene> {
  const validId = assertValidSceneId(scene.id);
  const previous = await loadStage3DScene(episodeDir, validId);
  // The editor can be holding an older draft while a capture is being saved.
  // Only saveStage3DSnapshot appends to the immutable history.
  const draft = sceneSchema.parse({
    ...scene,
    snapshots: previous.snapshots,
    updatedAt: new Date().toISOString(),
  });
  const next = updateLiveCamera(draft, draft.camera);
  verifyBinding(next,previous);
  if (
    new Set(next.cameras?.map((c) => c.id)).size !== next.cameras?.length ||
    new Set(next.actors.map((a) => a.id)).size !== next.actors.length
  )
    throw new Error('机位或场景对象 ID 重复');
  await writeFileAtomic(sceneFilePath(episodeDir, validId), `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

export async function saveStage3DSnapshot(opts: SaveStage3DSnapshotOptions): Promise<Stage3DSnapshot> {
  const episodeId = assertSafePathSegment(opts.episodeId, '单集 ID');
  const sceneId = assertValidSceneId(opts.sceneId);

  if (typeof opts.pngDataUrl !== 'string' || !opts.pngDataUrl.startsWith(PNG_DATA_URL_PREFIX)) {
    throw new Error('快照必须是以 data:image/png;base64, 开头的 PNG Data URL');
  }
  const base64Payload = opts.pngDataUrl.slice(PNG_DATA_URL_PREFIX.length).replace(/\s+/g, '');
  if (!base64Payload || base64Payload.length % 4 !== 0 || !BASE64_RE.test(base64Payload)) {
    throw new Error('快照 PNG Base64 数据无效');
  }
  const pngBytes = Buffer.from(base64Payload, 'base64');
  if (pngBytes.byteLength === 0) {
    throw new Error('快照 PNG 数据为空');
  }

  if (pngBytes.length < 24 || !pngBytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
    throw new Error('无法读取快照 PNG');
  const width = pngBytes.readUInt32BE(16),
    height = pngBytes.readUInt32BE(20);
  if (!width || !height || width > 8192 || height > 8192) throw new Error('快照尺寸无效');
  const episodeDir = join(opts.seriesRoot, 'episodes', episodeId);
  if (opts.scene && opts.scene.id !== sceneId) throw new Error('场景与快照不匹配');
  const scene = opts.scene
    ? await saveStage3DScene(episodeDir, opts.scene)
    : await loadStage3DScene(episodeDir, sceneId);
  const free = opts.framing ? presetSchema.parse(opts.framing) : undefined;
  const state = free
    ? {
        ...scene,
        camera: free,
        cameras: [...(scene.cameras ?? []).filter((c) => c.id !== free.id), free],
        activeCameraId: free.id,
      }
    : opts.cameraId
      ? selectCamera(scene, opts.cameraId)
      : scene;
  const view = stageView(state, width, height);
  const keyframesDir = join(episodeDir, 'assets', 'keyframes');
  let ts = Date.now();
  let fileName = `stage3d-${sceneId}-${ts}.png`;
  let absPath = join(keyframesDir, fileName);
  while (existsSync(absPath)) {
    ts += 1;
    fileName = `stage3d-${sceneId}-${ts}.png`;
    absPath = join(keyframesDir, fileName);
  }

  await writeFileAtomic(absPath, pngBytes);

  const assetRelPath = `episodes/${episodeId}/assets/keyframes/${fileName}`;
  const snapshot: Stage3DSnapshot = {
    id: `snap-${randomUUID().slice(0, 12)}`,
    label: opts.label.trim() || fileName,
    view,
    layout: { actors: scene.actors, lights: scene.lights, environment: scene.environment },
    assetRelPath,
    createdAt: new Date().toISOString(),
  };
  const updated = { ...scene, snapshots: [...scene.snapshots, snapshot], updatedAt: snapshot.createdAt };
  try {
    await writeFileAtomic(sceneFilePath(episodeDir, sceneId), JSON.stringify(updated, null, 2) + '\n');
  } catch (error) {
    await rm(absPath, { force: true }).catch(() => {});
    throw error;
  }
  return snapshot;
}

export function buildScultaArgs(opts: BuildScultaArgsOptions): string[] {
  if (!opts.inputImage.trim()) {
    throw new Error('inputImage 不能为空');
  }
  if (!opts.outDir.trim()) {
    throw new Error('outDir 不能为空');
  }
  const args = ['--input', opts.inputImage, '--output', opts.outDir];
  if (opts.views !== undefined) {
    const views = Math.max(1, Math.min(64, Math.round(opts.views)));
    args.push('--views', String(views));
  }
  return args;
}

export async function probeSculta(opts?: ProbeScultaOptions): Promise<ScultaProbeResult> {
  const platform = opts?.platform ?? process.platform;
  const binName = platform === 'win32' ? 'sculta.exe' : 'sculta';
  const pathDelim = platform === 'win32' ? ';' : ':';
  const rawPath = opts?.pathEnv ?? process.env.PATH ?? '';
  const home = opts?.homeDir ?? homedir();

  const searchDirs = [
    ...rawPath.split(pathDelim).filter(Boolean),
    join(home, '.local', 'bin'),
    join(home, '.cargo', 'bin'),
    ...(!opts?.pathEnv && platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : []),
  ];
  const seen = new Set<string>();

  for (const dir of searchDirs) {
    if (seen.has(dir)) {
      continue;
    }
    seen.add(dir);
    const candidate = join(dir, binName);
    if (await isExecutableFile(candidate, platform)) {
      return { available: true, command: candidate };
    }
  }

  return { available: false, command: null };
}

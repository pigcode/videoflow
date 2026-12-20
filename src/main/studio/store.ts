import { createHash } from 'node:crypto';
import {editCharacters,assertUniqueNames,verifyProfile} from './identity';
import {castSchema,normalName,namesFor} from '@shared/identity';
import { createReadStream, existsSync, lstatSync, realpathSync } from 'node:fs';
import {
  copyFile,
  cp,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, join, relative, resolve, sep } from 'node:path';
import { saveStage3DScene, type Stage3DScene } from '../stage3d/service';
import type { ContinuityReview } from '@shared/continuity';
import { frameSlots } from '@shared/frames';
import { slugify, stableStringify, uuidv7 } from '@shared/ids';
import {
  CanvasDocumentSchema,
  getDynamicInputPorts,
  inputPortForEdge,
  type CanvasDocument,
  type CanvasEdge,
  type CanvasMutationOp,
  type CanvasNode,
  type CanvasSummary,
  type CastBatch,
  type CastBatchStatus,
  type DynamicInputPort,
  type EntitiesDocument,
  type EntityImageRole,
  type EntityMutationOp,
  type EpisodeRecord,
  type ExportArtifact,
  type NodeKind,
  type NodeTake,
  type PortChannel,
  type SeriesDefaults,
  type SeriesDetail,
  type SeriesIndexRow,
  type SeriesRecord,
  type StoryEntity,
  type TrashedEpisodeRecord,
  type VoiceAnchor,
} from '@shared/studio-types';

export { getDynamicInputPorts, type DynamicInputPort };
import {isStoryboardShot, storyboardOrder } from '@shared/storyboard';
import type { VideoFlowDb } from '../db';

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif']);
const AUDIO_EXTS = new Set(['.wav', '.mp3', '.m4a', '.ogg', '.flac']);
const VIDEO_EXTS = new Set(['.mp4', '.m4v', '.mov', '.webm']);
const CANVAS_ID_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const EPISODE_ID_RE = /^[a-zA-Z0-9._-]{1,128}$/;

function assertValidCanvasId(canvasId: string): string {
  if (!CANVAS_ID_RE.test(canvasId)) {
    throw new Error(`非法画布 ID：${canvasId}`);
  }
  return canvasId;
}

function assertSafeEpisodeId(episodeId: string): string {
  if (!EPISODE_ID_RE.test(episodeId) || episodeId === '.' || episodeId === '..') {
    throw new Error(`非法单集 ID：${episodeId}`);
  }
  return episodeId;
}

function normalizeRelAssetPath(relPath: string): string {
  return relPath.replace(/\\/g, '/').replace(/^\/+/, '');
}

function nodeReferencesAsset(node: CanvasNode, normalizedTarget: string): boolean {
  const matches = (candidate?: string | null): boolean =>
    Boolean(candidate) && normalizeRelAssetPath(candidate!) === normalizedTarget;

  if (matches(node.outputPath) || matches(node.stage3d?.depthPath) || matches(node.stage3d?.thumb))
    return true;
  if (
    matches(node.stage3d?.snapshotPath) ||
    matches(node.video?.motion?.path) ||
    matches(node.video?.motion?.audioPath) ||
    matches(node.video?.motion?.actionGuide?.path) ||
    matches(node.shotMeta?.blocking?.keyframePath) ||
    matches(node.shotMeta?.blocking?.snapshotPath)
  )
    return true;
  if (matches(node.plugin?.scriptPath)) return true;
  if (node.video) {
    if (matches(node.video.firstFrame) || matches(node.video.lastFrame)) return true;
    if (Array.isArray(node.video.refImages) && node.video.refImages.some(matches)) return true;
    if (Array.isArray(node.video.refAudios) && node.video.refAudios.some(matches)) return true;
  }
  if (Array.isArray(node.takes)) {
    for (const take of node.takes) {
      if (
        matches(take.inputs?.motion?.actionGuide?.path) ||
        matches(take.inputs?.motion?.path) ||
        matches(take.inputs?.motion?.audioPath) ||
        matches(take.repair?.sourcePath)
      )
        return true;
      if (take.inputs?.refImages.some(matches) || take.inputs?.refAudios.some(matches)) return true;
      if (Array.isArray(take.outputAssets) && take.outputAssets.some(matches)) {
        return true;
      }
    }
  }
  return false;
}

export interface AssetUsageRecord {
  episodeId: string;
  episodeTitle: string;
  canvasId: string;
  nodeId: string;
  nodeTitle: string;
}

function normalizeEpisodeCanvases(episode: EpisodeRecord): CanvasSummary[] {
  if (Array.isArray(episode.canvases) && episode.canvases.length > 0) {
    return episode.canvases;
  }
  return [{ id: 'main', title: '画布 1', updatedAt: episode.updatedAt }];
}

const ALLOWED_CHANNELS_BY_KIND: Record<string, { out: PortChannel[]; in: PortChannel[] }> = {
  Text: { out: ['Text'], in: ['Text'] },
  Script: { out: ['Text'], in: ['Text'] },
  Image: { out: ['Image'], in: ['Text', 'Image'] },
  Video: { out: ['Video'], in: ['Text', 'Image', 'Audio', 'Video'] },
  Audio: { out: ['Audio'], in: ['Text', 'Audio'] },
  Editor: { out: ['Video'], in: ['Video', 'Audio', 'Image', 'Text'] },
  ColabPlugin: { out: ['Text', 'Image', 'Video', 'Audio'], in: ['Text', 'Image', 'Video', 'Audio'] },
  Frame: { out: [], in: [] },
  Director: { out: ['Text'], in: ['Text'] },
  Stage3D: { out: ['Image'], in: ['Text', 'Image'] },
};

export class CanvasRevisionConflictError extends Error {
  readonly code = 'CanvasRevisionConflict';
  readonly expectedRevision: string;
  readonly actualRevision: string;
  readonly summary: string;

  constructor(expectedRevision: string, actualRevision: string, summary: string) {
    super(`画布版本冲突：期望 ${expectedRevision.slice(0, 8)}，当前 ${actualRevision.slice(0, 8)}（${summary}）`);
    this.name = 'CanvasRevisionConflictError';
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
    this.summary = summary;
  }
}

export function sha256String(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export async function sha256File(filePath: string): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', rejectPromise);
    stream.on('end', () => resolvePromise(hash.digest('hex')));
  });
}

export async function writeFileAtomic(
  filePath: string,
  data: string | Uint8Array,
): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${uuidv7()}.tmp`;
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
  await rename(tmpPath, filePath);
}

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await writeFileAtomic(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

async function readJsonFile<T>(filePath: string): Promise<T> {
  const raw = await readFile(filePath, 'utf8');
  return JSON.parse(raw) as T;
}

export function computeCanvasRevision(doc: CanvasDocument): string {
  const canonicalNodes = doc.nodes.map((node) => {
    const clone: Record<string, unknown> = { ...node };
    delete clone.status;
    delete clone.lastJobId;
    delete clone.errorMessage;
    delete clone.stale;
    delete clone.staleReason;
    return clone;
  });
  const payload = {
    schemaVersion: doc.schemaVersion,
    id: doc.id,
    seriesId: doc.seriesId,
    episodeId: doc.episodeId,
    consistencyLock: doc.consistencyLock ?? null,
    ...(doc.dialoguePath ? { dialoguePath: doc.dialoguePath } : {}),
    ...(doc.storyboardOrder ? { storyboardOrder: doc.storyboardOrder } : {}),
    nodes: canonicalNodes,
    edges: doc.edges,
  };
  return sha256String(stableStringify(payload));
}

export function isConnectionAllowed(
  fromChannel: PortChannel,
  toChannel: PortChannel,
  fromKind: NodeKind,
  toKind: NodeKind,
): boolean {
  if (fromChannel !== toChannel) {
    return false;
  }
  const fromSpec = ALLOWED_CHANNELS_BY_KIND[fromKind];
  const toSpec = ALLOWED_CHANNELS_BY_KIND[toKind];
  if (fromSpec && !fromSpec.out.includes(fromChannel)) {
    return false;
  }
  if (toSpec && !toSpec.in.includes(toChannel)) {
    return false;
  }
  return true;
}

export function hasCycle(edges: CanvasEdge[], candidate?: CanvasEdge): boolean {
  const adj = new Map<string, string[]>();
  const allEdges = candidate ? [...edges, candidate] : edges;
  for (const edge of allEdges) {
    const list = adj.get(edge.fromNodeId) ?? [];
    list.push(edge.toNodeId);
    adj.set(edge.fromNodeId, list);
  }
  const visiting = new Set<string>();
  const visited = new Set<string>();

  const dfs = (nodeId: string): boolean => {
    if (visiting.has(nodeId)) {
      return true;
    }
    if (visited.has(nodeId)) {
      return false;
    }
    visiting.add(nodeId);
    for (const next of adj.get(nodeId) ?? []) {
      if (dfs(next)) {
        return true;
      }
    }
    visiting.delete(nodeId);
    visited.add(nodeId);
    return false;
  };

  for (const nodeId of adj.keys()) {
    if (dfs(nodeId)) {
      return true;
    }
  }
  return false;
}

export function topologicalOrder(nodes: CanvasNode[], edges: CanvasEdge[]): string[] {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const id of nodeIds) {
    inDegree.set(id, 0);
    adj.set(id, []);
  }
  for (const e of edges) {
    if (!nodeIds.has(e.fromNodeId) || !nodeIds.has(e.toNodeId)) {
      continue;
    }
    adj.get(e.fromNodeId)!.push(e.toNodeId);
    inDegree.set(e.toNodeId, (inDegree.get(e.toNodeId) ?? 0) + 1);
  }
  const queue: string[] = [];
  for (const [id, deg] of inDegree.entries()) {
    if (deg === 0) {
      queue.push(id);
    }
  }
  const result: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    result.push(curr);
    for (const next of adj.get(curr) ?? []) {
      const nextDeg = (inDegree.get(next) ?? 1) - 1;
      inDegree.set(next, nextDeg);
      if (nextDeg === 0) {
        queue.push(next);
      }
    }
  }
  for (const id of nodeIds) {
    if (!result.includes(id)) {
      result.push(id);
    }
  }
  return result;
}

export function propagateStale(
  doc: CanvasDocument,
  changedNodeIds: string[],
  reason: string,
): string[] {
  const adj = new Map<string, string[]>();
  for (const edge of doc.edges) {
    const list = adj.get(edge.fromNodeId) ?? [];
    list.push(edge.toNodeId);
    adj.set(edge.fromNodeId, list);
  }
  const nodeMap = new Map(doc.nodes.map((n) => [n.id, n]));
  const visited = new Set<string>(changedNodeIds);
  const queue = [...changedNodeIds];
  const marked: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    for (const next of adj.get(curr) ?? []) {
      if (visited.has(next)) {
        continue;
      }
      visited.add(next);
      const target = nodeMap.get(next);
      if (target) {
        target.stale = true;
        target.staleReason = reason;
        marked.push(next);
      }
      queue.push(next);
    }
  }
  return marked;
}

export function resolveAssetAbsPath(seriesRoot: string, relPath: string): string {
  const cleanRel = relPath.replace(/\\/g, '/');
  if (/^(?:\/|[a-z]:)/i.test(cleanRel)) throw new Error('需要系列内相对路径');
  if (cleanRel.includes('\0') || cleanRel.split('/').includes('..')) {
    throw new Error(`非法相对路径：${relPath}`);
  }
  const resolvedRoot = resolve(seriesRoot);
  const resolvedTarget = resolve(resolvedRoot, cleanRel);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + sep)) {
    throw new Error(`路径越界：${relPath}`);
  }
  // Check each existing ancestor so a new output cannot escape through a linked directory.
  let current = resolvedRoot;
  for (const part of cleanRel.split('/')) {
    current = join(current, part);
    const stat = lstatSync(current, { throwIfNoEntry: false });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      const base = realpathSync(resolvedRoot);
      const target = realpathSync(current);
      if (target !== base && !target.startsWith(base + sep)) throw new Error('符号链接指向系列外部');
    }
  }
  return resolvedTarget;
}

function defaultSeriesDefaults(aspectRatio: '16:9' | '9:16' | '1:1' = '16:9'): SeriesDefaults {
  if (aspectRatio === '9:16') {
    return { width: 768, height: 1344, fps: 24, aspectRatio, defaultSteps: 4, defaultLengthFrames: 120 };
  }
  if (aspectRatio === '1:1') {
    return { width: 1024, height: 1024, fps: 24, aspectRatio, defaultSteps: 4, defaultLengthFrames: 120 };
  }
  return { width: 1344, height: 768, fps: 24, aspectRatio, defaultSteps: 4, defaultLengthFrames: 192 };
}

async function listRelFiles(baseDir: string, subDir: string, allowedExts: Set<string>): Promise<string[]> {
  const full = join(baseDir, subDir);
  if (!existsSync(full)) {
    return [];
  }
  const results: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue;
      }
      const p = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(p);
      } else if (entry.isFile() && allowedExts.has(extname(entry.name).toLowerCase())) {
        results.push(relative(baseDir, p).replace(/\\/g, '/'));
      }
    }
  };
  await walk(full);
  return results.sort();
}

export class StudioStore {
  readonly db: VideoFlowDb;
  onStagedVideoSaved?: (request:{seriesId:string;episodeId:string;canvasId:string;nodeId:string;expectedRevision:string})=>void;
  private readonly locks = new Map<string, Promise<unknown>>();

  constructor(db: VideoFlowDb) {
    this.db = db;
  }

  getDefaultSeriesRoot(): string {
    return this.db.getSetting<string>('studio.defaultRoot') ?? join(homedir(), 'VideoFlow');
  }

  setDefaultSeriesRoot(rootPath: string): void {
    this.db.setSetting('studio.defaultRoot', resolve(rootPath));
  }

  withSeriesLock<T>(seriesId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(seriesId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const safe = next.catch(() => {});
    this.locks.set(seriesId, safe);
    void safe.finally(() => {
      if (this.locks.get(seriesId) === safe) {
        this.locks.delete(seriesId);
      }
    });
    return next;
  }

  requireSeriesRoot(seriesId: string): string {
    const row = this.db.getSeries(seriesId);
    if (!row) {
      throw new Error(`未找到系列：${seriesId}`);
    }
    if (!existsSync(row.rootPath)) {
      this.db.updateSeriesStatus(seriesId, 'missing');
      throw new Error(`系列目录已丢失或移动：${row.rootPath}`);
    }
    return row.rootPath;
  }

  getInboxSeriesId(): string | null {
    return this.db.getSetting<string>('studio.inboxSeriesId');
  }

  refreshSeriesStatuses(): SeriesIndexRow[] {
    const inboxId = this.getInboxSeriesId();
    const rows = this.db.listSeries();
    for (const row of rows) {
      const nextStatus = existsSync(row.rootPath) ? 'ok' : 'missing';
      if (nextStatus !== row.status) {
        this.db.updateSeriesStatus(row.seriesId, nextStatus);
        row.status = nextStatus;
      }
      row.isInbox = row.seriesId === inboxId;
    }
    return rows;
  }

  async ensureInboxSeries(): Promise<SeriesDetail> {
    return this.withSeriesLock('__inbox__', async () => {
      const existingId = this.getInboxSeriesId();
      if (existingId) {
        const row = this.db.getSeries(existingId);
        if (row && existsSync(row.rootPath)) {
          return this.getSeriesDetail(existingId);
        }
      }

      const inboxPath = join(resolve(this.getDefaultSeriesRoot()), '_inbox');
      if (existsSync(join(inboxPath, 'series.json'))) {
        const linked = await this.linkSeries(inboxPath, '未归类');
        if (!linked.series.isInbox) {
          const updated: SeriesRecord = { ...linked.series, isInbox: true };
          await writeJsonAtomic(join(inboxPath, 'series.json'), updated);
        }
        this.db.setSetting('studio.inboxSeriesId', linked.series.id);
        return this.getSeriesDetail(linked.series.id);
      }

      await this.ensureSeriesScaffold(inboxPath);
      const now = new Date().toISOString();
      const seriesId = uuidv7();
      const series: SeriesRecord = {
        schemaVersion: 1,
        id: seriesId,
        name: '未归类',
        slug: '_inbox',
        isInbox: true,
        defaults: defaultSeriesDefaults('16:9'),
        consistencyLock: null,
        episodes: [],
        createdAt: now,
        updatedAt: now,
      };
      const entitiesDoc: EntitiesDocument = {
        schemaVersion: 1,
        entities: [],
        batches: [],
        updatedAt: now,
      };
      await writeJsonAtomic(join(inboxPath, 'series.json'), series);
      await writeJsonAtomic(join(inboxPath, 'library', 'entities.json'), entitiesDoc);
      await writeFileAtomic(
        join(inboxPath, 'series-bible.md'),
        '# 未归类独立剧集\n\n移入系列文件夹后即可自动继承该文件夹的角色、声线、场景与视觉圣经。\n',
      );
      const nowMs = Date.now();
      this.db.upsertSeries({
        seriesId,
        name: series.name,
        rootPath: inboxPath,
        status: 'ok',
        lastOpenedAt: nowMs,
        createdAt: nowMs,
      });
      this.db.setSetting('studio.inboxSeriesId', seriesId);
      return this.getSeriesDetail(seriesId);
    });
  }

  private async ensureSeriesScaffold(rootPath: string): Promise<void> {
    await Promise.all([
      mkdir(join(rootPath, 'library', 'cast'), { recursive: true }),
      mkdir(join(rootPath, 'library', 'cast-batches'), { recursive: true }),
      mkdir(join(rootPath, 'library', 'scenes'), { recursive: true }),
      mkdir(join(rootPath, 'library', 'broll'), { recursive: true }),
      mkdir(join(rootPath, 'library', 'voices'), { recursive: true }),
      mkdir(join(rootPath, 'episodes'), { recursive: true }),
      mkdir(join(rootPath, 'batches'), { recursive: true }),
    ]);
  }

  async createSeries(opts: {
    name: string;
    parentDir?: string;
    aspectRatio?: '16:9' | '9:16' | '1:1';
    bibleText?: string;
  }): Promise<SeriesDetail> {
    const parent = resolve(opts.parentDir ?? this.getDefaultSeriesRoot());
    const slug = slugify(opts.name, 'series');
    let rootPath = join(parent, slug);
    let suffix = 2;
    while (existsSync(rootPath)) {
      rootPath = join(parent, `${slug}-${suffix++}`);
    }
    await this.ensureSeriesScaffold(rootPath);
    const now = new Date().toISOString();
    const seriesId = uuidv7();
    const series: SeriesRecord = {
      schemaVersion: 1,
      id: seriesId,
      name: opts.name.trim(),
      slug: basename(rootPath),
      defaults: defaultSeriesDefaults(opts.aspectRatio ?? '16:9'),
      consistencyLock: null,
      episodes: [],
      createdAt: now,
      updatedAt: now,
    };
    const entitiesDoc: EntitiesDocument = {
      schemaVersion: 1,
      entities: [],
      batches: [],
      updatedAt: now,
    };
    await writeJsonAtomic(join(rootPath, 'series.json'), series);
    await writeJsonAtomic(join(rootPath, 'library', 'entities.json'), entitiesDoc);
    await writeFileAtomic(
      join(rootPath, 'series-bible.md'),
      opts.bibleText ?? `# ${series.name} 视觉与声音圣经\n\n- 基调与画风：\n- 场景与光影：\n- 角色声线基调：\n`,
    );

    const nowMs = Date.now();
    this.db.upsertSeries({
      seriesId,
      name: series.name,
      rootPath,
      status: 'ok',
      lastOpenedAt: nowMs,
      createdAt: nowMs,
    });
    return this.getSeriesDetail(seriesId);
  }

  async linkSeries(rootPath: string, fallbackName?: string): Promise<SeriesDetail> {
    const absRoot = resolve(rootPath);
    if (!existsSync(absRoot)) {
      throw new Error(`目录不存在：${absRoot}`);
    }
    const existingByPath = this.db.getSeriesByRootPath(absRoot);
    if (existingByPath) {
      this.db.updateSeriesStatus(existingByPath.seriesId, 'ok');
      this.db.touchSeries(existingByPath.seriesId);
      return this.getSeriesDetail(existingByPath.seriesId);
    }

    await this.ensureSeriesScaffold(absRoot);
    const seriesJsonPath = join(absRoot, 'series.json');
    let series: SeriesRecord;
    if (existsSync(seriesJsonPath)) {
      series = await readJsonFile<SeriesRecord>(seriesJsonPath);
    } else {
      const now = new Date().toISOString();
      series = {
        schemaVersion: 1,
        id: uuidv7(),
        name: fallbackName?.trim() || basename(absRoot),
        slug: slugify(basename(absRoot)),
        defaults: defaultSeriesDefaults('16:9'),
        consistencyLock: null,
        episodes: [],
        createdAt: now,
        updatedAt: now,
      };
      await writeJsonAtomic(seriesJsonPath, series);
    }

    const entitiesPath = join(absRoot, 'library', 'entities.json');
    if (!existsSync(entitiesPath)) {
      await writeJsonAtomic(entitiesPath, {
        schemaVersion: 1,
        entities: [],
        batches: [],
        updatedAt: new Date().toISOString(),
      } satisfies EntitiesDocument);
    }
    const biblePath = join(absRoot, 'series-bible.md');
    if (!existsSync(biblePath)) {
      await writeFileAtomic(biblePath, `# ${series.name} 视觉与声音圣经\n\n`);
    }

    const nowMs = Date.now();
    this.db.upsertSeries({
      seriesId: series.id,
      name: series.name,
      rootPath: absRoot,
      status: 'ok',
      lastOpenedAt: nowMs,
      createdAt: nowMs,
    });
    return this.getSeriesDetail(series.id);
  }

  async relocateSeries(seriesId: string, newRootPath: string): Promise<SeriesDetail> {
    const absRoot = resolve(newRootPath);
    if (!existsSync(absRoot)) {
      throw new Error(`新目录不存在：${absRoot}`);
    }
    const row = this.db.getSeries(seriesId);
    if (!row) {
      throw new Error(`未找到系列：${seriesId}`);
    }
    const seriesJsonPath = join(absRoot, 'series.json');
    let name = row.name;
    if (existsSync(seriesJsonPath)) {
      const s = await readJsonFile<SeriesRecord>(seriesJsonPath);
      name = s.name;
    }
    this.db.updateSeriesRootPath(seriesId, absRoot, name);
    return this.getSeriesDetail(seriesId);
  }

  async getSeriesDetail(seriesId: string): Promise<SeriesDetail> {
    this.db.touchSeries(seriesId);
    const index = this.db.getSeries(seriesId);
    if (!index) {
      throw new Error(`未找到系列：${seriesId}`);
    }
    const rootPath = index.rootPath;
    if (!existsSync(rootPath)) {
      this.db.updateSeriesStatus(seriesId, 'missing');
      throw new Error(`系列目录已丢失或移动：${rootPath}`);
    }
    const series = await readJsonFile<SeriesRecord>(join(rootPath, 'series.json'));
    const entitiesDoc = await this.readEntitiesDoc(rootPath);
    const bibleText = existsSync(join(rootPath, 'series-bible.md'))
      ? await readFile(join(rootPath, 'series-bible.md'), 'utf8')
      : '';
    const [brollAssets, sceneAssets, voiceAssets] = await Promise.all([
      listRelFiles(rootPath, 'library/broll', VIDEO_EXTS),
      listRelFiles(rootPath, 'library/scenes', IMAGE_EXTS),
      listRelFiles(rootPath, 'library/voices', AUDIO_EXTS),
    ]);
    return {
      index: {
        ...index,
        status: 'ok',
        isInbox: index.seriesId === this.getInboxSeriesId() || Boolean(series.isInbox),
      },
      series,
      entities: entitiesDoc.entities,
      batches: entitiesDoc.batches,
      brollAssets,
      sceneAssets,
      voiceAssets,
      bibleExcerpt: bibleText.slice(0, 1200),
    };
  }

  async readBible(seriesId: string): Promise<string> {
    const root = this.requireSeriesRoot(seriesId);
    const p = join(root, 'series-bible.md');
    return existsSync(p) ? readFile(p, 'utf8') : '';
  }

  async writeBible(seriesId: string, content: string): Promise<void> {
    await this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      await writeFileAtomic(join(root, 'series-bible.md'), content);
    });
  }

  private async readEntitiesDoc(rootPath: string): Promise<EntitiesDocument> {
    const p = join(rootPath, 'library', 'entities.json');
    if (!existsSync(p)) {
      return {
        schemaVersion: 1,
        entities: [],
        batches: [],
        updatedAt: new Date().toISOString(),
      };
    }
    return readJsonFile<EntitiesDocument>(p);
  }

  async generationContext(seriesId: string) {
    const root = this.requireSeriesRoot(seriesId);
    const [series, entities, bible] = await Promise.all([
      readJsonFile<SeriesRecord>(join(root, 'series.json')),
      this.listEntities(seriesId), this.readBible(seriesId),
    ]);
    const identityErrors:Record<string,string>={};
    for(const role of entities.filter(e=>e.identity)){
      for(const part of ['face','voice'] as const)try{await verifyProfile(root,role,[part])}catch(e){
        identityErrors[role.name+'.'+part]=e instanceof Error?e.message:'角色参考失效';
      }
    }
    return { seriesLock: series.consistencyLock, entities, bible, identityErrors:Object.keys(identityErrors).length?identityErrors:undefined } as
      {seriesLock:typeof series.consistencyLock;entities:StoryEntity[];bible:string;identityErrors?:Record<string,string>};
  }

  async listEntities(seriesId: string): Promise<StoryEntity[]> {
    const root = this.requireSeriesRoot(seriesId);
    return (await this.readEntitiesDoc(root)).entities;
  }

  async listCastBatches(seriesId: string): Promise<CastBatch[]> {
    const root = this.requireSeriesRoot(seriesId);
    return (await this.readEntitiesDoc(root)).batches;
  }

  async acceptPortrait(draft: import('../media/portrait').PortraitDraft) {
    const {seriesId,request,sourceHash,bytes}=draft;
    return this.withSeriesLock(seriesId,async()=>{
      const root=this.requireSeriesRoot(seriesId);
      let doc=await this.readEntitiesDoc(root);
      const role=doc.entities.find(r=>r.kind==='Character'&&r.id===request.id);
      if(!role||role.updatedAt!==request.updatedAt)throw Error('角色档案已变化，请重新预览');
      const source=role.images.find(i=>i.id===request.image);
      if(!source||await sha256File(resolveAssetAbsPath(root,source.assetPath))!==sourceHash)
        throw Error('源图已变化，请重新预览');
      const id=uuidv7();
      const portraitPath='library/cast/'+role.id+'/portrait-'+id+'.png';
      const file=resolveAssetAbsPath(root,portraitPath);
      await writeFileAtomic(file,bytes);
      try {
        if(role.identity){
          doc=await editCharacters(root,doc,[{id:role.id,updatedAt:role.updatedAt,action:'replacePortrait',portraitPath}]);
        }else{
          const now=new Date(Math.max(Date.now(),(Date.parse(role.updatedAt)||0)+1)).toISOString();
          role.images.push({id,assetPath:portraitPath,role:'Candidate',label:'去背景定型',starred:false,createdAt:now});
          role.updatedAt=doc.updatedAt=now;
        }
        await writeJsonAtomic(join(root,'library','entities.json'),doc);
        return {role:doc.entities.find(e=>e.id===request.id)!,portraitPath};
      }catch(e){
        await rm(file,{force:true}).catch(()=>{});
        throw e;
      }
    });
  }

  async editCharacters(seriesId:string,changes:unknown){
    return this.withSeriesLock(seriesId,async()=>{
      const root=this.requireSeriesRoot(seriesId);
      const next=await editCharacters(root,await this.readEntitiesDoc(root),changes);
      await writeJsonAtomic(join(root,'library','entities.json'),next);
      return next;
    })
  }

  async mutateEntity(seriesId: string, op: EntityMutationOp): Promise<EntitiesDocument> {
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const doc = await this.readEntitiesDoc(root);
      const now = new Date().toISOString();

      const protectedId=op.type==='upsert'?op.entity.id:op.entityId;
      const prevRole=doc.entities.find(e=>e.id===protectedId);
      if(prevRole?.identity)throw Error(prevRole.name+' 的角色档案已锁定，请在共享库解锁后再改动');
      if(op.type==='upsert'){
        if(op.entity.identity||op.entity.identityVersion!==undefined)throw Error('请通过共享库管理角色锁定版本');
        if(op.entity.kind==='Character'){
          const aliases=op.entity.aliases??prevRole?.aliases??[];
          if(!Array.isArray(aliases)||aliases.some(a=>typeof a!=='string'||!a.trim()))throw Error('别名无效');
          assertUniqueNames(doc.entities,{...op.entity,id:op.entity.id??'',aliases} as StoryEntity)
        }
      }
      switch (op.type) {
        case 'upsert': {
          const existingIdx = op.entity.id
            ? doc.entities.findIndex((e) => e.id === op.entity.id)
            : -1;
          if (existingIdx >= 0) {
            const prev = doc.entities[existingIdx];
            doc.entities[existingIdx] = {
              ...prev,
              ...op.entity,
              id: prev.id,
              slug: op.entity.slug ?? prev.slug,
              images: op.entity.images ?? prev.images,
              voiceAnchors: op.entity.voiceAnchors ?? prev.voiceAnchors,
              tags: op.entity.tags ?? prev.tags,
              updatedAt: now,
            };
          } else {
            const id = op.entity.id ?? uuidv7();
            doc.entities.push({
              id,
              kind: op.entity.kind,
              name: op.entity.name.trim(),
              aliases:op.entity.aliases,castMode:op.entity.castMode,
              slug: op.entity.slug ?? slugify(op.entity.name, id.slice(0, 8)),
              description: op.entity.description ?? '',
              faceAnchor: op.entity.faceAnchor ?? null,
              voiceTarget: op.entity.voiceTarget ?? null,
              wardrobe: op.entity.wardrobe ?? [],
              images: op.entity.images ?? [],
              voiceAnchors: op.entity.voiceAnchors ?? [],
              tags: op.entity.tags ?? [],
              updatedAt: now,
            });
          }
          break;
        }
        case 'delete': {
          doc.entities = doc.entities.filter((e) => e.id !== op.entityId);
          break;
        }
        case 'bindImage': {
          const entity = doc.entities.find((e) => e.id === op.entityId);
          if (!entity) {
            throw new Error(`未找到实体：${op.entityId}`);
          }
          if (op.role === 'Primary') {
            for (const img of entity.images) {
              if (img.role === 'Primary') {
                img.role = 'Candidate';
              }
            }
          }
          const existing = entity.images.find((i) => i.assetPath === op.assetPath);
          if (existing) {
            existing.role = op.role;
            if (op.starred !== undefined) {
              existing.starred = op.starred;
            }
            if (op.label !== undefined) {
              existing.label = op.label;
            }
          } else {
            entity.images.push({
              id: uuidv7(),
              assetPath: op.assetPath,
              role: op.role,
              starred: op.starred ?? op.role === 'Primary',
              batchId: op.batchId ?? null,
              label: op.label ?? null,
              createdAt: now,
            });
          }
          if (op.batchId) {
            const batch = doc.batches.find((b) => b.id === op.batchId);
            const item = batch?.items.find((i) => i.assetPath === op.assetPath);
            if (item) {
              item.boundEntityId = entity.id;
              item.boundRole = op.role;
              item.starred = op.starred ?? item.starred;
            }
          }
          entity.updatedAt = now;
          break;
        }
        case 'updateImage': {
          const entity = doc.entities.find((e) => e.id === op.entityId);
          if (!entity) {
            throw new Error(`未找到实体：${op.entityId}`);
          }
          if (op.remove) {
            entity.images = entity.images.filter((i) => i.id !== op.imageId);
          } else {
            const img = entity.images.find((i) => i.id === op.imageId);
            if (!img) {
              throw new Error(`未找到图片：${op.imageId}`);
            }
            if (op.role === 'Primary') {
              for (const other of entity.images) {
                if (other.role === 'Primary' && other.id !== img.id) {
                  other.role = 'Candidate';
                }
              }
            }
            if (op.role !== undefined) {
              img.role = op.role;
            }
            if (op.starred !== undefined) {
              img.starred = op.starred;
            }
          }
          entity.updatedAt = now;
          break;
        }
        case 'addVoiceAnchor': {
          const entity = doc.entities.find((e) => e.id === op.entityId);
          if (!entity) {
            throw new Error(`未找到实体：${op.entityId}`);
          }
          const makeDefault = op.isDefault ?? entity.voiceAnchors.length === 0;
          if (makeDefault) {
            for (const v of entity.voiceAnchors) {
              v.isDefault = false;
            }
          }
          const anchor: VoiceAnchor = {
            id: uuidv7(),
            assetPath: op.assetPath,
            durationSec: op.durationSec,
            refText: op.refText ?? null,
            source: op.source,
            isDefault: makeDefault,
            label: op.label ?? null,
            createdAt: now,
          };
          entity.voiceAnchors.push(anchor);
          entity.updatedAt = now;
          break;
        }
        case 'setDefaultVoice': {
          const entity = doc.entities.find((e) => e.id === op.entityId);
          if (!entity) {
            throw new Error(`未找到实体：${op.entityId}`);
          }
          for (const v of entity.voiceAnchors) {
            v.isDefault = v.id === op.voiceId;
          }
          entity.updatedAt = now;
          break;
        }
        case 'removeVoice': {
          const entity = doc.entities.find((e) => e.id === op.entityId);
          if (!entity) {
            throw new Error(`未找到实体：${op.entityId}`);
          }
          entity.voiceAnchors = entity.voiceAnchors.filter((v) => v.id !== op.voiceId);
          if (entity.voiceAnchors.length > 0 && !entity.voiceAnchors.some((v) => v.isDefault)) {
            entity.voiceAnchors[0].isDefault = true;
          }
          entity.updatedAt = now;
          break;
        }
      }

      doc.updatedAt = now;
      await writeJsonAtomic(join(root, 'library', 'entities.json'), doc);
      return doc;
    });
  }

  async setCastBatchStatus(
    seriesId: string,
    batchId: string,
    status: CastBatchStatus,
  ): Promise<CastBatch> {
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const doc = await this.readEntitiesDoc(root);
      const batch = doc.batches.find((b) => b.id === batchId);
      if (!batch) {
        throw new Error(`未找到选角批次：${batchId}`);
      }
      batch.status = status;
      batch.updatedAt = new Date().toISOString();
      doc.updatedAt = batch.updatedAt;
      await writeJsonAtomic(join(root, 'library', 'entities.json'), doc);
      return batch;
    });
  }

  async toggleBatchItemStar(
    seriesId: string,
    batchId: string,
    itemId: string,
    starred: boolean,
  ): Promise<CastBatch> {
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const doc = await this.readEntitiesDoc(root);
      const batch = doc.batches.find((b) => b.id === batchId);
      if (!batch) {
        throw new Error(`未找到选角批次：${batchId}`);
      }
      const item = batch.items.find((i) => i.id === itemId);
      if (!item) {
        throw new Error(`未找到素材：${itemId}`);
      }
      item.starred = starred;
      batch.updatedAt = new Date().toISOString();
      doc.updatedAt = batch.updatedAt;
      await writeJsonAtomic(join(root, 'library', 'entities.json'), doc);
      return batch;
    });
  }

  private async importStructuredCharacterDir(
    root: string,
    doc: EntitiesDocument,
    charDir: string,
    batch: CastBatch,
  ): Promise<StoryEntity | null> {
    const profilePath = join(charDir, 'profile.json');
    if (!existsSync(profilePath)) {
      return null;
    }
    const profile = await readJsonFile<Record<string, unknown>>(profilePath);
    const name = typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim() : basename(charDir);
    const slug = slugify(typeof profile.id === 'string' ? profile.id : name, 'char');
    const key=normalName(name);
    const matches=doc.entities.filter(e=>e.kind==='Character'&&(e.slug===slug||normalName(e.name)===key));
    if(matches.length>1)throw Error(name+' 对应多个档案，请先核对共享库');
    let entity=matches[0];
    if(entity&&normalName(entity.name)!==key)throw Error('编号已被其他角色使用，请核对 '+name);
    if(entity?.identity)return null;
    if(doc.entities.some(e=>e!==entity&&e.kind==='Character'&&namesFor(e).some(n=>normalName(n)===key)))throw Error('「'+name+'」已作为别名使用');
    const destDir = resolveAssetAbsPath(root,'library/cast/'+slug);
    const sourceRoot=realpathSync(charDir);
    await mkdir(destDir, { recursive: true });
    const now = new Date().toISOString();

    const copyAssetSafe = async (
      srcPathOrRel: string | undefined,
      subDir: string,
    ): Promise<string | null> => {
      if (!srcPathOrRel || typeof srcPathOrRel !== 'string') {
        return null;
      }
      const name=basename(srcPathOrRel.replace(/\\/g,'/'));
      const candidates=[resolve(charDir,srcPathOrRel),join(charDir,subDir,name),join(charDir,name)];
      const candidate=candidates.find(p=>existsSync(p)&&lstatSync(p).isFile()&&realpathSync(p).startsWith(sourceRoot+sep));
      if(!candidate)return null;
      const ext=extname(candidate).toLowerCase();
      if(!IMAGE_EXTS.has(ext)&&!AUDIO_EXTS.has(ext))return null;
      const targetDir = join(destDir, subDir);
      await mkdir(targetDir, { recursive: true });
      let dest=join(targetDir,basename(candidate));
      if(existsSync(dest)&&await sha256File(candidate)!==await sha256File(dest)){
        dest=join(targetDir,(await sha256File(candidate))+ext);
      }
      if(!existsSync(dest))await copyFile(candidate,dest);
      return relative(root,dest).replace(/\\/g,'/');
    };

    if (!entity) {
      entity = {
        id: uuidv7(),
        kind: 'Character',
        name,
        slug,
        description: typeof profile.role === 'string' ? profile.role : '',
        faceAnchor: typeof profile.face_anchor === 'string' ? profile.face_anchor : null,
        voiceTarget: typeof profile.voice_target === 'string' ? profile.voice_target : null,
        wardrobe: Array.isArray(profile.wardrobe_rotation)
          ? profile.wardrobe_rotation.filter((x): x is string => typeof x === 'string')
          : [],
        images: [],
        voiceAnchors: [],
        tags: [],
        updatedAt: now,
      };
      doc.entities.push(entity);
    }

    if(!entity.description&&typeof profile.role==='string')entity.description=profile.role;
    if(!entity.faceAnchor&&typeof profile.face_anchor==='string')entity.faceAnchor=profile.face_anchor;
    if(!entity.voiceTarget&&typeof profile.voice_target==='string')entity.voiceTarget=profile.voice_target;
    if(!entity.wardrobe?.length&&Array.isArray(profile.wardrobe_rotation))entity.wardrobe=profile.wardrobe_rotation.filter((v):v is string=>typeof v==='string');
    const aliases=[profile.nickname,...(Array.isArray(profile.aliases)?profile.aliases:[])];
    for(const raw of aliases){
      if(typeof raw!=='string'||!raw.trim())continue;
      if(namesFor(entity).some(a=>normalName(a)===normalName(raw)))continue;
      entity.aliases=[...(entity.aliases??[]),raw.trim()];
    }
    if(!entity.castMode&&profile.status==='voice_locked_offscreen')entity.castMode='voice';
    assertUniqueNames(doc.entities,entity);
    const pushImage = (relPath: string, role: EntityImageRole, label: string): void => {
      if(!IMAGE_EXTS.has(extname(relPath).toLowerCase()))throw Error(name+' 的参考图格式不正确');
      if(role==='Primary'&&entity!.images.some(i=>i.role==='Primary'&&i.assetPath!==relPath))role='Candidate';
      if (!entity!.images.some((i) => i.assetPath === relPath)) {
        entity!.images.push({
          id: uuidv7(),
          assetPath: relPath,
          role,
          starred: role === 'Primary',
          batchId: batch.id,
          label,
          createdAt: now,
        });
      }
      if (!batch.items.some((i) => i.assetPath === relPath)) {
        batch.items.push({
          id: uuidv7(),
          assetPath: relPath,
          fileName: basename(relPath),
          starred: role === 'Primary',
          boundEntityId: entity!.id,
          boundRole: role,
        });
      }
    };

    // Hero locked image
    const heroRel = await copyAssetSafe(
      typeof profile.hero_locked === 'string' ? profile.hero_locked : join(charDir, 'hero_locked.jpg'),
      '',
    );
    if (heroRel) {
      pushImage(heroRel, 'Primary', `${name} 定妆`);
    }

    // Sheets
    if (profile.sheets && typeof profile.sheets === 'object' && !Array.isArray(profile.sheets)) {
      for (const [sheetKey, val] of Object.entries(profile.sheets as Record<string, unknown>)) {
        if (typeof val === 'string') {
          const rel = await copyAssetSafe(val, 'sheets');
          if (rel) {
            pushImage(rel, 'Sheet', `${name} ${sheetKey}`);
          }
        }
      }
    }

    // Candidates folder if present
    const candidatesDir = join(charDir, 'candidates');
    if (existsSync(candidatesDir)) {
      const entries = await readdir(candidatesDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isFile() || !IMAGE_EXTS.has(extname(entry.name).toLowerCase())) {
          continue;
        }
        const rel = await copyAssetSafe(join(candidatesDir, entry.name), 'candidates');
        if (rel) {
          batch.items.push({
            id: uuidv7(),
            assetPath: rel,
            fileName: entry.name,
            starred: false,
            boundEntityId: entity.id,
            boundRole: 'Candidate',
          });
        }
      }
    }

    // Voice reference WAV (no absolute paths stored)
    const voiceRel = await copyAssetSafe(
      typeof profile.voice_ref === 'string' ? profile.voice_ref : join(charDir, 'voice_ref.wav'),
      '',
    );
    if(voiceRel&&!AUDIO_EXTS.has(extname(voiceRel).toLowerCase()))throw Error(name+' 的默认声线无效');
    if (voiceRel && !entity.voiceAnchors.some((v) => v.assetPath === voiceRel)) {
      const hasDefault = entity.voiceAnchors.some((v) => v.isDefault);
      entity.voiceAnchors.push({
        id: uuidv7(),
        assetPath: voiceRel,
        durationSec:
          typeof profile.voice_ref_duration_s === 'number' ? profile.voice_ref_duration_s : 0,
        refText: typeof profile.voice_ref_line === 'string' ? profile.voice_ref_line : null,
        source: 'Extracted',
        isDefault: !hasDefault,
        label: typeof profile.voice_selected_label === 'string' ? profile.voice_selected_label : `${name} 声线`,
        createdAt: now,
      });
    }

    entity.updatedAt = now;
    return entity;
  }

  async importFolderToBatch(
    seriesId: string,
    folderPath: string,
    label?: string,
  ): Promise<{ batch: CastBatch; importedEntities: StoryEntity[] }> {
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const absFolder = resolve(folderPath);
      if (!existsSync(absFolder)) {
        throw new Error(`导入目录不存在：${absFolder}`);
      }
      const doc = await this.readEntitiesDoc(root);
      const now = new Date().toISOString();
      const batchId = uuidv7();
      const batch: CastBatch = {
        id: batchId,
        label: label?.trim() || basename(absFolder),
        status: 'active',
        sourceNote: basename(absFolder),
        items: [],
        createdAt: now,
        updatedAt: now,
      };
      const importedEntities: StoryEntity[] = [];

      // Case 1: folder itself is a structured character folder
      if (existsSync(join(absFolder, 'profile.json'))) {
        const entity = await this.importStructuredCharacterDir(root, doc, absFolder, batch);
        if (entity) {
          importedEntities.push(entity);
        }
      } else {
        // Case 2: check immediate child dirs for profile.json
        const topEntries = await readdir(absFolder, { withFileTypes: true });
        const structuredDirs = topEntries.filter(
          (e) => e.isDirectory() && existsSync(join(absFolder, e.name, 'profile.json')),
        );
        if (structuredDirs.length > 0) {
          for (const d of structuredDirs) {
            const entity = await this.importStructuredCharacterDir(
              root,
              doc,
              join(absFolder, d.name),
              batch,
            );
            if (entity) {
              importedEntities.push(entity);
            }
          }
        } else {
          // Case 3: flat/nested image batch (e.g. Google Flow x4)
          const batchDir = join(root, 'library', 'cast-batches', batchId);
          await mkdir(batchDir, { recursive: true });
          const collectImages = async (dir: string, prefix = ''): Promise<void> => {
            const entries = await readdir(dir, { withFileTypes: true });
            for (const entry of entries) {
              if (entry.name.startsWith('.')) {
                continue;
              }
              const full = join(dir, entry.name);
              if (entry.isDirectory()) {
                await collectImages(full, prefix ? `${prefix}_${entry.name}` : entry.name);
              } else if (entry.isFile() && IMAGE_EXTS.has(extname(entry.name).toLowerCase())) {
                const fileName = prefix ? `${prefix}_${entry.name}` : entry.name;
                const dest = join(batchDir, fileName);
                await copyFile(full, dest);
                const rel = relative(root, dest).replace(/\\/g, '/');
                batch.items.push({
                  id: uuidv7(),
                  assetPath: rel,
                  fileName,
                  starred: false,
                  boundEntityId: null,
                  boundRole: null,
                });
              }
            }
          };
          await collectImages(absFolder);
        }
      }

      if(!batch.items.length&&!importedEntities.length)return {batch,importedEntities};
      if(batch.items.length)doc.batches.unshift(batch);
      doc.updatedAt = now;
      await writeJsonAtomic(join(root, 'library', 'entities.json'), doc);
      return { batch, importedEntities };
    });
  }

  async importAssetFile(
    seriesId: string,
    opts: {
      sourcePath: string;
      target: 'batch' | 'scenes' | 'broll' | 'voices' | 'cast' | 'episode_keyframe' | 'episode_clip' | 'episode_audio';
      batchId?: string;
      entityId?: string;
      episodeId?: string;
      nodeId?: string;
    },
  ): Promise<{ assetPath: string; sha256: string; sizeBytes: number }> {
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      for (const id of [opts.batchId, opts.entityId, opts.episodeId]) {
        if (id !== undefined && (!id || /[/\\\0]/.test(id) || id === '..' || id === '.')) throw new Error('非法素材目录 ID');
      }
      const src = resolve(opts.sourcePath);
      const st = await stat(src);
      if (!st.isFile()) {
        throw new Error(`不是有效文件：${src}`);
      }
      const ext = extname(src).toLowerCase();
      const base = slugify(basename(src, ext), 'asset');
      const shortId = uuidv7().slice(-6);
      const fileName = `${base}-${shortId}${ext}`;

      let destRelDir: string;
      switch (opts.target) {
        case 'batch':
          destRelDir = `library/cast-batches/${opts.batchId ?? 'default'}`;
          break;
        case 'scenes':
          destRelDir = 'library/scenes';
          break;
        case 'broll':
          destRelDir = 'library/broll';
          break;
        case 'voices':
          destRelDir = 'library/voices';
          break;
        case 'cast':
          destRelDir = `library/cast/${opts.entityId ?? 'misc'}`;
          break;
        case 'episode_keyframe':
          if (!opts.episodeId) throw new Error('缺少 episodeId');
          destRelDir = `episodes/${opts.episodeId}/assets/keyframes`;
          break;
        case 'episode_clip':
          if (!opts.episodeId) throw new Error('缺少 episodeId');
          destRelDir = `episodes/${opts.episodeId}/assets/clips`;
          break;
        case 'episode_audio':
          if (!opts.episodeId) throw new Error('缺少 episodeId');
          destRelDir = `episodes/${opts.episodeId}/assets/audio`;
          break;
      }

      const destAbs = resolveAssetAbsPath(root, `${destRelDir}/${fileName}`);
      await mkdir(dirname(destAbs), { recursive: true });
      await copyFile(src, destAbs);
      const relPath = `${destRelDir}/${fileName}`.replace(/\\/g, '/');
      const digest = await sha256File(destAbs);

      if (opts.target === 'batch') {
        const doc = await this.readEntitiesDoc(root);
        let batch = opts.batchId ? doc.batches.find((b) => b.id === opts.batchId) : undefined;
        if (!batch) {
          const now = new Date().toISOString();
          batch = {
            id: opts.batchId ?? uuidv7(),
            label: '手动导入',
            status: 'active',
            items: [],
            createdAt: now,
            updatedAt: now,
          };
          doc.batches.unshift(batch);
        }
        batch.items.push({
          id: uuidv7(),
          assetPath: relPath,
          fileName,
          starred: false,
          boundEntityId: opts.entityId ?? null,
          boundRole: null,
        });
        doc.updatedAt = new Date().toISOString();
        await writeJsonAtomic(join(root, 'library', 'entities.json'), doc);
      }

      return { assetPath: relPath, sha256: digest, sizeBytes: st.size };
    });
  }

  // ---- Episodes & Canvas ----

  async createEpisode(seriesId: string, title: string): Promise<{ episode: EpisodeRecord; canvas: CanvasDocument }> {
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const seriesPath = join(root, 'series.json');
      const series = await readJsonFile<SeriesRecord>(seriesPath);
      const episodeNumber = series.episodes.length + 1;
      const epId = `ep${String(episodeNumber).padStart(2, '0')}-${uuidv7().slice(-6)}`;
      const epDir = join(root, 'episodes', epId);
      await Promise.all([
        mkdir(join(epDir, 'canvases'), { recursive: true }),
        mkdir(join(epDir, 'assets', 'keyframes'), { recursive: true }),
        mkdir(join(epDir, 'assets', 'clips'), { recursive: true }),
        mkdir(join(epDir, 'assets', 'audio'), { recursive: true }),
        mkdir(join(epDir, 'assets', 'subtitles'), { recursive: true }),
        mkdir(join(epDir, 'assets', 'overlays'), { recursive: true }),
        mkdir(join(epDir, 'assets', 'exports'), { recursive: true }),
        mkdir(join(epDir, 'assets', 'qc'), { recursive: true }),
      ]);

      const now = new Date().toISOString();
      const episode: EpisodeRecord = {
        schemaVersion: 1,
        id: epId,
        seriesId,
        title: title.trim() || `EP${String(episodeNumber).padStart(2, '0')}`,
        episodeNumber,
        storyboardOrder: [],
        canvases: [{ id: 'main', title: '画布 1', updatedAt: now }],
        master: {
          width: series.defaults.width,
          height: series.defaults.height,
          fps: series.defaults.fps,
          subtitleMode: 'soft',
          loudnessLufs: -16,
          bgmPath: null,
          bgmVolume: 0.25,
        },
        exports: [],
        stats: {
          totalCostUsd: 0,
          totalComputeUnits: 0,
        },
        createdAt: now,
        updatedAt: now,
      };
      const canvas: CanvasDocument = {
        schemaVersion: 1,
        id: 'main',
        seriesId,
        episodeId: epId,
        revision: '',
        consistencyLock: series.consistencyLock ?? null,
        nodes: [],
        edges: [],
        updatedAt: now,
      };
      canvas.revision = computeCanvasRevision(canvas);

      series.episodes.push({
        id: epId,
        title: episode.title,
        episodeNumber,
        relDir: `episodes/${epId}`,
        shotCount: 0,
        updatedAt: now,
      });
      series.updatedAt = now;

      await writeJsonAtomic(join(epDir, 'episode.json'), episode);
      await writeJsonAtomic(join(epDir, 'canvases', 'main.canvas.json'), canvas);
      await writeJsonAtomic(seriesPath, series);
      return { episode, canvas };
    });
  }

  async getEpisode(seriesId: string, episodeId: string): Promise<EpisodeRecord> {
    assertSafeEpisodeId(episodeId);
    const root = this.requireSeriesRoot(seriesId);
    const p = join(root, 'episodes', episodeId, 'episode.json');
    if (!existsSync(p)) {
      throw new Error(`未找到单集：${episodeId}`);
    }
    return readJsonFile<EpisodeRecord>(p);
  }

  async updateEpisodeMaster(
    seriesId: string,
    episodeId: string,
    patch: Partial<EpisodeRecord['master']>,
  ): Promise<EpisodeRecord> {
    assertSafeEpisodeId(episodeId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const p = join(root, 'episodes', episodeId, 'episode.json');
      const ep = await readJsonFile<EpisodeRecord>(p);
      ep.master = { ...ep.master, ...patch };
      ep.updatedAt = new Date().toISOString();
      await writeJsonAtomic(p, ep);
      return ep;
    });
  }

  async recordExportArtifact(
    seriesId: string,
    episodeId: string,
    artifact: ExportArtifact,
  ): Promise<EpisodeRecord> {
    assertSafeEpisodeId(episodeId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const p = join(root, 'episodes', episodeId, 'episode.json');
      const ep = await readJsonFile<EpisodeRecord>(p);
      ep.exports.unshift(artifact);
      ep.updatedAt = new Date().toISOString();
      await writeJsonAtomic(p, ep);
      return ep;
    });
  }

  async listCanvases(seriesId: string, episodeId: string): Promise<CanvasSummary[]> {
    const ep = await this.getEpisode(seriesId, episodeId);
    return normalizeEpisodeCanvases(ep).map((c) => ({ ...c }));
  }

  async createCanvas(
    seriesId: string,
    episodeId: string,
    title: string,
  ): Promise<{ summary: CanvasSummary; canvas: CanvasDocument }> {
    assertSafeEpisodeId(episodeId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const series = await readJsonFile<SeriesRecord>(join(root, 'series.json'));
      const epPath = join(root, 'episodes', episodeId, 'episode.json');
      if (!existsSync(epPath)) {
        throw new Error(`未找到单集：${episodeId}`);
      }
      const episode = await readJsonFile<EpisodeRecord>(epPath);
      const canvases = normalizeEpisodeCanvases(episode).map((c) => ({ ...c }));
      let id = `canvas-${uuidv7().slice(-8)}`;
      while (canvases.some((c) => c.id === id)) {
        id = `canvas-${uuidv7().slice(-8)}`;
      }
      assertValidCanvasId(id);
      const now = new Date().toISOString();
      const summary: CanvasSummary = {
        id,
        title: title.trim() || `画布 ${canvases.length + 1}`,
        updatedAt: now,
      };
      const canvas: CanvasDocument = {
        schemaVersion: 1,
        id,
        seriesId,
        episodeId,
        revision: '',
        consistencyLock: series.consistencyLock ?? null,
        nodes: [],
        edges: [],
        updatedAt: now,
      };
      canvas.revision = computeCanvasRevision(canvas);
      canvases.push(summary);
      episode.canvases = canvases;
      episode.updatedAt = now;

      await writeJsonAtomic(join(root, 'episodes', episodeId, 'canvases', `${id}.canvas.json`), canvas);
      await writeJsonAtomic(epPath, episode);
      return { summary, canvas };
    });
  }

  async renameCanvas(
    seriesId: string,
    episodeId: string,
    canvasId: string,
    title: string,
  ): Promise<CanvasSummary> {
    assertSafeEpisodeId(episodeId);
    assertValidCanvasId(canvasId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const epPath = join(root, 'episodes', episodeId, 'episode.json');
      if (!existsSync(epPath)) {
        throw new Error(`未找到单集：${episodeId}`);
      }
      const cleanTitle = title.trim();
      if (!cleanTitle) {
        throw new Error('画布标题不能为空');
      }
      const episode = await readJsonFile<EpisodeRecord>(epPath);
      const canvases = normalizeEpisodeCanvases(episode).map((c) => ({ ...c }));
      const target = canvases.find((c) => c.id === canvasId);
      if (!target) {
        throw new Error(`未找到画布：${canvasId}`);
      }
      const now = new Date().toISOString();
      target.title = cleanTitle;
      target.updatedAt = now;
      episode.canvases = canvases;
      episode.updatedAt = now;
      await writeJsonAtomic(epPath, episode);
      return { ...target };
    });
  }

  async deleteCanvas(seriesId: string, episodeId: string, canvasId: string): Promise<boolean> {
    assertSafeEpisodeId(episodeId);
    assertValidCanvasId(canvasId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const epPath = join(root, 'episodes', episodeId, 'episode.json');
      if (!existsSync(epPath)) {
        throw new Error(`未找到单集：${episodeId}`);
      }
      const episode = await readJsonFile<EpisodeRecord>(epPath);
      const canvases = normalizeEpisodeCanvases(episode).map((c) => ({ ...c }));
      const idx = canvases.findIndex((c) => c.id === canvasId);
      if (idx < 0) {
        return false;
      }
      if (canvases.length <= 1) {
        throw new Error('至少需要保留一个画布');
      }
      if (canvasId === 'main') throw new Error('不能删除主画布');
      const running = this.db.listOrders({
        seriesId, episodeId, statuses: ['Prepared', 'Submitted', 'Polling', 'Succeeded', 'TimeoutUnknown'],
      }).some(order => order.payload.canvasId === canvasId);
      if (running || this.db.hasRunningDirectorRunForEpisode(seriesId, episodeId)) {
        throw new Error('有待处理的生成任务或导演 AI 正在运行，暂时无法删除画布');
      }
      canvases.splice(idx, 1);
      const now = new Date().toISOString();
      episode.canvases = canvases;
      episode.updatedAt = now;
      await rm(join(root, 'episodes', episodeId, 'canvases', `${canvasId}.canvas.json`), {
        force: true,
      });
      await writeJsonAtomic(epPath, episode);
      const shotCount = await this.countEpisodeShots(root, episode);
      await this.syncSeriesEpisodeSummary(root, episode.id, shotCount, now);
      return true;
    });
  }

  private async countEpisodeShots(
    root: string,
    episode: EpisodeRecord,
    override?: { canvasId: string; canvas: CanvasDocument },
  ): Promise<number> {
    const canvases = normalizeEpisodeCanvases(episode);
    let total = 0;
    for (const c of canvases) {
      if (override && c.id === override.canvasId) {
        total += override.canvas.nodes.filter(isStoryboardShot).length;
        continue;
      }
      const p = join(root, 'episodes', episode.id, 'canvases', `${c.id}.canvas.json`);
      if (!existsSync(p)) continue;
      try {
        const doc = await readJsonFile<CanvasDocument>(p);
        total += doc.nodes.filter(isStoryboardShot).length;
      } catch {
        // ignore unreadable canvas file during shot count aggregation
      }
    }
    if (override && !canvases.some((c) => c.id === override.canvasId)) {
      total += override.canvas.nodes.filter(isStoryboardShot).length;
    }
    return total;
  }

  private async syncSeriesEpisodeSummary(
    root: string,
    episodeId: string,
    shotCount: number,
    now: string,
  ): Promise<void> {
    const seriesPath = join(root, 'series.json');
    const series = await readJsonFile<SeriesRecord>(seriesPath);
    const summary = series.episodes.find((e) => e.id === episodeId);
    if (summary) {
      summary.shotCount = shotCount;
      summary.updatedAt = now;
      series.updatedAt = now;
      await writeJsonAtomic(seriesPath, series);
    }
  }

  async getCanvas(seriesId: string, episodeId: string, canvasId = 'main'): Promise<CanvasDocument> {
    assertSafeEpisodeId(episodeId);
    assertValidCanvasId(canvasId);
    const root = this.requireSeriesRoot(seriesId);
    const p = join(root, 'episodes', episodeId, 'canvases', `${canvasId}.canvas.json`);
    if (!existsSync(p)) {
      throw new Error(`未找到画布：${episodeId}/${canvasId}`);
    }
    const raw = await readJsonFile<unknown>(p);
    const parsed = CanvasDocumentSchema.parse(raw) as unknown as CanvasDocument;
    if (parsed.id !== canvasId || parsed.episodeId !== episodeId) throw new Error('画布身份与所属单集不一致');
    // Older versions moved only the main canvas metadata along with the episode.
    parsed.seriesId = seriesId;
    parsed.revision = computeCanvasRevision(parsed);
    return parsed;
  }

  private async saveCanvasAndSyncEpisode(
    root: string,
    episode: EpisodeRecord,
    canvas: CanvasDocument,
    canvasId = 'main',
  ): Promise<void> {
    assertValidCanvasId(canvasId);
    const now = new Date().toISOString();
    canvas.updatedAt = now;
    canvas.revision = computeCanvasRevision(canvas);
    episode.updatedAt = now;
    if (Array.isArray(episode.canvases)) {
      const entry = episode.canvases.find((c) => c.id === canvasId);
      if (entry) {
        entry.updatedAt = now;
      }
    }
    await writeJsonAtomic(
      join(root, 'episodes', episode.id, 'canvases', `${canvasId}.canvas.json`),
      canvas,
    );
    await writeJsonAtomic(join(root, 'episodes', episode.id, 'episode.json'), episode);

    const shotCount = await this.countEpisodeShots(root, episode, { canvasId, canvas });
    await this.syncSeriesEpisodeSummary(root, episode.id, shotCount, now);
  }

  async mutateCanvas(
    seriesId: string,
    episodeId: string,
    expectedRevision: string,
    ops: CanvasMutationOp[],
    canvasId = 'main',
    newScene?: Stage3DScene,
  ): Promise<{ episode: EpisodeRecord; canvas: CanvasDocument; staleMarkedIds: string[] }> {
    assertSafeEpisodeId(episodeId);
    assertValidCanvasId(canvasId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const series = await readJsonFile<SeriesRecord>(join(root, 'series.json'));
      const episode = await readJsonFile<EpisodeRecord>(
        join(root, 'episodes', episodeId, 'episode.json'),
      );
      const canvasPath = join(root, 'episodes', episodeId, 'canvases', `${canvasId}.canvas.json`);
      if (!existsSync(canvasPath)) {
        throw new Error(`未找到画布：${episodeId}/${canvasId}`);
      }
      const canvas = await this.getCanvas(seriesId, episodeId, canvasId);
      const actualRevision = computeCanvasRevision(canvas);
      if (expectedRevision !== actualRevision) {
        throw new CanvasRevisionConflictError(
          expectedRevision,
          actualRevision,
          `当前共 ${canvas.nodes.length} 个节点、${canvas.edges.length} 条连线`,
        );
      }

      const unlinkMotion = (edge: CanvasEdge) => {
        if (edge.toPortId !== 'stage_depth') return;
        const target = canvas.nodes.find((n) => n.id === edge.toNodeId);
        const source = canvas.nodes.find((n) => n.id === edge.fromNodeId);
        if (target?.video?.motion?.path && target.video.motion.path === source?.stage3d?.depthPath)
          target.video.motion = null;
      };
      const staleMarkedIds: string[] = [];
      let order = storyboardOrder(episode, canvas);

      for (const op of ops) {
        switch (op.type) {
          case 'addNode': {
            const id = op.node.id ?? `node-${uuidv7().slice(-8)}`;
            if (canvas.nodes.some(n => n.id === id)) throw new Error(`节点 ID 重复：${id}`);
            const isVideo = op.node.kind === 'Video';
            const shotIndex =
              op.node.shotMeta?.shotIndex ??
              order.length + 1;
            const node: CanvasNode = {
              id,
              kind: op.node.kind,
              title: op.node.title,
              position: op.node.position ?? {
                x: 120 + (canvas.nodes.length % 4) * 336,
                y: 120 + Math.floor(canvas.nodes.length / 4) * 300,
              },
              prompt: op.node.prompt ?? '',
              textContent: op.node.textContent,
              outputPath: op.node.outputPath ?? null,
              entityIds: op.node.entityIds ?? [],
              ...(op.node.characterCast!=null?{characterCast:castSchema.parse(op.node.characterCast)}:{}),
              compute: op.node.compute,
              consistencyLock: op.node.consistencyLock ?? null,
              video: isVideo
                ? {
                    mode: 'Ref2va',
                    refImages: [],
                    refAudios: [],
                    firstFrame: null,
                    lastFrame: null,
                    nativeAudio: true,
                    steps: series.defaults.defaultSteps,
                    seed: Math.floor(Math.random() * 899_999) + 100_000,
                    fps: series.defaults.fps,
                    lengthFrames: series.defaults.defaultLengthFrames,
                    width: series.defaults.width,
                    height: series.defaults.height,
                    offloadTarget: null,
                    ...(op.node.video ?? {}),
                  }
                : (op.node.video ?? null),
              shotMeta: isVideo && op.node.stage3d?.role!=='move'
                ? {
                    shotIndex,
                    sceneLabel: '',
                    dialogue: '',
                    subtitles: [],
                    titleCard: null,
                    approvedTakeId: null,
                    audioDuckBgm: true,
                    ...(op.node.shotMeta ?? {}),
                  }
                : (op.node.shotMeta ?? null),
              plugin:
                op.node.kind === 'ColabPlugin'
                  ? {
                      mode: 'shared_comfy',
                      sessionName: 'vf-a100',
                      gpu: 'A100',
                      highMem: false,
                      remotePort: 8188,
                      remoteOutDir: '/content/vf_out',
                      keepRuntime: true,
                      ...(op.node.plugin ?? {}),
                    }
                  : (op.node.plugin ?? null),
              frame:
                op.node.kind === 'Frame'
                  ? {
                      width: 680,
                      height: 380,
                      ...(op.node.frame ?? {}),
                    }
                  : (op.node.frame ?? null),
              groupId: op.node.groupId ?? null,
              abBranchLabel: op.node.abBranchLabel ?? null,
              stylePresets: op.node.stylePresets ?? null,
              directorNode:
                op.node.kind === 'Director'
                  ? {
                      systemHint: null,
                      lastPlan: null,
                      ...(op.node.directorNode ?? {}),
                    }
                  : (op.node.directorNode ?? null),
              stage3d:
                op.node.kind === 'Stage3D'
                  ? {
                      sceneId: `scene-${uuidv7().slice(-6)}`,
                      snapshotPath: null,
                      fov: 45,
                      ...(op.node.stage3d ?? {}),
                    }
                  : (op.node.stage3d ?? null),
              takes: op.node.takes ?? [],
              selectedTakeId: op.node.selectedTakeId ?? null,
              status: 'idle',
              lastJobId: null,
              errorMessage: null,
              stale: false,
              staleReason: null,
            };
            canvas.nodes.splice(op.atIndex ?? canvas.nodes.length, 0, node);
            if (isStoryboardShot(node)) {
              if (op.afterNodeId) {
                const idx = order.indexOf(op.afterNodeId);
                if (idx >= 0) {
                  order.splice(idx + 1, 0, id);
                } else {
                  order.push(id);
                }
              } else {
                order.push(id);
              }
            }
            break;
          }
          case 'updateNode': {
            const node = canvas.nodes.find((n) => n.id === op.nodeId);
            if (!node) {
              throw new Error(`未找到节点：${op.nodeId}`);
            }
            const patch = op.patch;
            if (patch.title !== undefined) node.title = patch.title;
            if (patch.prompt !== undefined) node.prompt = patch.prompt;
            if (patch.position !== undefined) node.position = patch.position;
            if (patch.textContent !== undefined) node.textContent = patch.textContent;
            if (patch.outputPath !== undefined) node.outputPath = patch.outputPath;
            if (patch.entityIds !== undefined) node.entityIds = patch.entityIds;
            if (patch.characterCast!==undefined)node.characterCast=patch.characterCast===null?null:castSchema.parse(patch.characterCast);
            if (patch.consistencyLock !== undefined) node.consistencyLock = patch.consistencyLock;
            if (patch.compute !== undefined) node.compute = patch.compute;
            if (patch.video !== undefined) {
              node.video = patch.video === null ? null : { ...(node.video ?? {}), ...patch.video } as CanvasNode['video'];
            }
            if (patch.shotMeta !== undefined) {
              node.shotMeta =
                patch.shotMeta === null
                  ? null
                  : ({ ...(node.shotMeta ?? {}), ...patch.shotMeta } as CanvasNode['shotMeta']);
            }
            if (patch.plugin !== undefined) {
              node.plugin =
                patch.plugin === null
                  ? null
                  : ({ ...(node.plugin ?? {}), ...patch.plugin } as CanvasNode['plugin']);
            }
            if (patch.frame !== undefined) {
              node.frame =
                patch.frame === null
                  ? null
                  : ({ ...(node.frame ?? {}), ...patch.frame } as CanvasNode['frame']);
            }
            if (patch.groupId !== undefined) node.groupId = patch.groupId;
            if (patch.abBranchLabel !== undefined) node.abBranchLabel = patch.abBranchLabel;
            if (patch.stylePresets !== undefined) {
              node.stylePresets =
                patch.stylePresets === null
                  ? null
                  : { ...(node.stylePresets ?? {}), ...patch.stylePresets };
            }
            if (patch.directorNode !== undefined) {
              node.directorNode =
                patch.directorNode === null
                  ? null
                  : { ...(node.directorNode ?? {}), ...patch.directorNode };
            }
            if (patch.stage3d !== undefined) {
              node.stage3d =
                patch.stage3d === null
                  ? null
                  : ({ ...(node.stage3d ?? {}), ...patch.stage3d } as CanvasNode['stage3d']);
            }
            if (patch.status !== undefined) node.status = patch.status;
            if (patch.errorMessage !== undefined) node.errorMessage = patch.errorMessage;
            if (patch.stale !== undefined) node.stale = patch.stale;
            if (patch.staleReason !== undefined) node.staleReason = patch.staleReason;
            const semanticChanged =
              patch.prompt !== undefined ||
              patch.textContent !== undefined ||
              patch.outputPath !== undefined ||
              patch.entityIds !== undefined ||
              patch.characterCast !== undefined ||
              patch.consistencyLock !== undefined ||
              patch.video !== undefined ||
              patch.compute !== undefined ||
              patch.plugin !== undefined ||
              patch.stylePresets !== undefined ||
              patch.directorNode !== undefined ||
              (patch.stage3d !== undefined && patch.stage3d?.role !== 'desk') ||
              patch.takes !== undefined ||
              patch.selectedTakeId !== undefined;
            if (semanticChanged) {
              staleMarkedIds.push(...propagateStale(canvas, [node.id], `上游节点「${node.title}」已变更`));
            }
            break;
          }
          case 'deleteNode': {
            canvas.edges.filter((e) => e.fromNodeId === op.nodeId).forEach(unlinkMotion);
            for (const member of canvas.nodes) {
              if (member.groupId === op.nodeId) member.groupId = null;
            }
            canvas.nodes = canvas.nodes.filter((n) => n.id !== op.nodeId);
            canvas.edges = canvas.edges.filter(
              (e) => e.fromNodeId !== op.nodeId && e.toNodeId !== op.nodeId,
            );
            order = order.filter((id) => id !== op.nodeId);
            break;
          }
          case 'addEdge': {
            const fromNode = canvas.nodes.find((n) => n.id === op.edge.fromNodeId);
            const toNode = canvas.nodes.find((n) => n.id === op.edge.toNodeId);
            if (!fromNode || !toNode) {
              throw new Error('连线端点节点不存在');
            }
            if (
              !isConnectionAllowed(
                op.edge.fromChannel,
                op.edge.toChannel,
                fromNode.kind,
                toNode.kind,
              )
            ) {
              throw new Error(
                `不允许的端口连线：${fromNode.kind}(${op.edge.fromChannel}) -> ${toNode.kind}(${op.edge.toChannel})`,
              );
            }
            const edge: CanvasEdge = {
              id: op.edge.id ?? `edge-${uuidv7().slice(-8)}`,
              fromNodeId: op.edge.fromNodeId,
              fromChannel: op.edge.fromChannel,
              toNodeId: op.edge.toNodeId,
              toChannel: op.edge.toChannel,
              ...(op.edge.toPortId && { toPortId: op.edge.toPortId }),
            };
            if (edge.toPortId === 'stage_depth') {
              if (
                fromNode.stage3d?.role !== 'move' ||
                !fromNode.stage3d.depthPath ||
                toNode.video?.mode !== 'Ref2va'
              )
                throw new Error('深度运镜需要 3D 运镜素材和多参考视频节点');
              canvas.edges = canvas.edges.filter(
                (e) => e.toNodeId !== toNode.id || e.toPortId !== 'stage_depth',
              );
              toNode.video.motion = {
                kind: 'depth',
                path: fromNode.stage3d.depthPath,
                strength: toNode.video.motion?.strength ?? 1,
              };
            }
            if (hasCycle(canvas.edges, edge)) {
              throw new Error('连线会形成环路（DAG 禁止成环）');
            }
            if (edge.toChannel === 'Image' && !edge.toPortId && fromNode.plugin?.mode !== 'shared_comfy') {
              const slots = frameSlots(toNode, canvas.edges);
              if (slots.length) {
                const free = slots.find(slot => !slot.edge && !slot.path);
                if (!free) throw new Error('已没有空闲帧，请拖动连线到需要替换的端口');
                edge.toPortId = free.port;
              }
            }
            if (edge.toPortId === 'first_frame' || edge.toPortId === 'last_frame') {
              const target = edge.toPortId;
              if (!getDynamicInputPorts(toNode).some(p => p.id === target && p.channel === edge.toChannel)) {
                throw new Error('当前模式没有该输入端口');
              }
              // Upgrade legacy frame edges before replacing one slot so the other cannot move.
              const incoming = canvas.edges.filter(e => e.toNodeId === toNode.id && e.toChannel === 'Image');
              const ports = incoming.map(e => inputPortForEdge(toNode, e, incoming));
              incoming.forEach((e, i) => { e.toPortId = ports[i]?.id; });
              canvas.edges = canvas.edges.filter(e => e.toNodeId !== toNode.id || e.toPortId !== target);
            }
            const dup = canvas.edges.some(
              (e) =>
                e.fromNodeId === edge.fromNodeId &&
                e.toNodeId === edge.toNodeId &&
                e.fromChannel === edge.fromChannel &&
                e.toChannel === edge.toChannel &&
                e.toPortId === edge.toPortId,
            );
            if (!dup) {
              // Input order matters for numbered media references and old unlabelled frame ports.
              canvas.edges.splice(op.atIndex ?? canvas.edges.length, 0, edge);
            }
            break;
          }
          case 'deleteEdge': {
            canvas.edges.filter((e) => e.id === op.edgeId).forEach(unlinkMotion);
            canvas.edges = canvas.edges.filter((e) => e.id !== op.edgeId);
            break;
          }
          case 'reorderStoryboard': {
            const validIds = new Set(canvas.nodes.filter(isStoryboardShot).map((n) => n.id));
            const nextOrder: string[] = [];
            for (const id of op.nodeIds) {
              if (validIds.has(id) && !nextOrder.includes(id)) {
                nextOrder.push(id);
              }
            }
            for (const id of order) {
              if (validIds.has(id) && !nextOrder.includes(id)) {
                nextOrder.push(id);
              }
            }
            for (const id of validIds) {
              if (!nextOrder.includes(id)) {
                nextOrder.push(id);
              }
            }
            order = nextOrder;
            break;
          }
          case 'setDialogueTrack': {
            if (op.path === null) {
              delete canvas.dialoguePath;
              break;
            }
            if (typeof op.path !== 'string' || op.path.length > 512 ||
                !/\.(?:wav|mp3|aac|flac|m4a|ogg)$/i.test(op.path)) {
              throw new Error('请选择已导入的对白音频');
            }
            const file = resolveAssetAbsPath(root, op.path);
            if (!existsSync(file)) throw new Error('对白文件缺失，请重新导入');
            canvas.dialoguePath = normalizeRelAssetPath(op.path);
            break;
          }
          case 'setConsistencyLock': {
            if (op.nodeId) {
              const node = canvas.nodes.find((n) => n.id === op.nodeId);
              if (!node) {
                throw new Error(`未找到节点：${op.nodeId}`);
              }
              node.consistencyLock = op.lock;
            } else {
              canvas.consistencyLock = op.lock;
            }
            break;
          }
          case 'selectTake': {
            const node = canvas.nodes.find((n) => n.id === op.nodeId);
            if (!node) {
              throw new Error(`未找到节点：${op.nodeId}`);
            }
            const take = node.takes.find((t) => t.takeId === op.takeId);
            if (!take) {
              throw new Error(`未找到版本：${op.takeId}`);
            }
            node.selectedTakeId = take.takeId;
            if (take.outputAssets.length > 0) {
              node.outputPath = take.outputAssets[0];
            }
            if (op.approve && node.shotMeta) {
              node.shotMeta.approvedTakeId = take.takeId;
            }
            staleMarkedIds.push(...propagateStale(canvas, [node.id], `上游节点「${node.title}」切换了版本`));
            break;
          }
          case 'updateTakeTags': {
            const node = canvas.nodes.find((n) => n.id === op.nodeId);
            if (!node) {
              throw new Error(`未找到节点：${op.nodeId}`);
            }
            const take = node.takes.find((t) => t.takeId === op.takeId);
            if (!take) {
              throw new Error(`未找到版本：${op.takeId}`);
            }
            take.tags = [...new Set(op.tags)];
            break;
          }
          case 'groupNodes': {
            const idSet = new Set(op.nodeIds);
            const members = canvas.nodes.filter((n) => idSet.has(n.id));
            if (members.length === 0) {
              throw new Error('至少需要选择一个有效节点进行分组');
            }
            const groupId = op.frameId?.trim() || `group-${uuidv7().slice(-8)}`;
            if (canvas.nodes.some((n) => n.id === groupId)) {
              throw new Error(`分组帧 ID 已存在：${groupId}`);
            }
            for (const member of members) {
              member.groupId = groupId;
            }
            const padX = 40;
            const padTop = 56;
            const padBottom = 40;
            const minX = Math.min(...members.map((m) => m.position.x));
            const minY = Math.min(...members.map((m) => m.position.y));
            const maxX = Math.max(...members.map((m) => m.position.x + (m.frame?.width ?? 280)));
            const maxY = Math.max(...members.map((m) => m.position.y + (m.frame?.height ?? 200)));
            const frameNode: CanvasNode = {
              id: groupId,
              kind: 'Frame',
              title: op.title?.trim() || '分组',
              position: { x: minX - padX, y: minY - padTop },
              prompt: '',
              outputPath: null,
              entityIds: [],
              consistencyLock: null,
              video: null,
              shotMeta: null,
              plugin: null,
              frame: {
                width: Math.max(200, maxX - minX + padX * 2),
                height: Math.max(160, maxY - minY + padTop + padBottom),
              },
              groupId: null,
              abBranchLabel: null,
              stylePresets: null,
              directorNode: null,
              stage3d: null,
              takes: [],
              selectedTakeId: null,
              status: 'idle',
              lastJobId: null,
              errorMessage: null,
              stale: false,
              staleReason: null,
            };
            canvas.nodes.push(frameNode);
            break;
          }
          case 'ungroupNodes': {
            for (const node of canvas.nodes) {
              if (node.groupId === op.groupId) {
                node.groupId = null;
              }
            }
            canvas.nodes = canvas.nodes.filter(
              (n) => !(n.id === op.groupId && n.kind === 'Frame'),
            );
            canvas.edges = canvas.edges.filter(
              (e) => e.fromNodeId !== op.groupId && e.toNodeId !== op.groupId,
            );
            break;
          }
          case 'duplicateAsAbBranch': {
            const orig = canvas.nodes.find((n) => n.id === op.nodeId);
            if (!orig) {
              throw new Error(`未找到节点：${op.nodeId}`);
            }
            if (!orig.abBranchLabel) {
              orig.abBranchLabel = 'A';
            }
            const clone = structuredClone(orig);
            const cloneId = `node-${uuidv7().slice(-8)}`;
            clone.id = cloneId;
            clone.position = { x: orig.position.x + 40, y: orig.position.y + 300 };
            clone.abBranchLabel = op.branchLabel?.trim() || 'B';
            clone.takes = [];
            clone.selectedTakeId = null;
            clone.outputPath = orig.stage3d?.role==='move' ? orig.outputPath : null;
            if (clone.shotMeta) {
              clone.shotMeta.approvedTakeId = null;
            }
            clone.status = 'idle';
            clone.lastJobId = null;
            clone.errorMessage = null;
            clone.stale = false;
            clone.staleReason = null;
            canvas.nodes.push(clone);

            if (isStoryboardShot(orig)) {
              const idx = order.indexOf(orig.id);
              if (idx >= 0) {
                order.splice(idx + 1, 0, cloneId);
              } else {
                order.push(cloneId);
              }
            }

            const incoming = canvas.edges.filter((e) => e.toNodeId === orig.id);
            for (const edge of incoming) {
              canvas.edges.push({
                id: `edge-${uuidv7().slice(-8)}`,
                fromNodeId: edge.fromNodeId,
                fromChannel: edge.fromChannel,
                toNodeId: cloneId,
                toChannel: edge.toChannel,
                ...(edge.toPortId && { toPortId: edge.toPortId }),
              });
            }
            break;
          }
          default:
            throw new Error('未知画布操作，请检查 type 字段');
        }
      }

      if (canvasId === 'main') episode.storyboardOrder = order;
      else canvas.storyboardOrder = order;
      this.renumberShots(canvas, order);
      CanvasDocumentSchema.parse(canvas);
      if (newScene) {
        const dir = join(root, 'episodes', episodeId);
        if (
          !canvas.nodes.some((n) => n.stage3d?.sceneId === newScene.id) ||
          existsSync(join(dir, 'stage3d', newScene.id + '.json'))
        )
          throw new Error('请为新片场使用独立的场景编号');
        await saveStage3DScene(dir, newScene);
      }
      await this.saveCanvasAndSyncEpisode(root, episode, canvas, canvasId);
      return { episode, canvas, staleMarkedIds: [...new Set(staleMarkedIds)] };
    });
  }

  private renumberShots(canvas: CanvasDocument, order: string[]): void {
    const map = new Map(canvas.nodes.map((n) => [n.id, n]));
    order.forEach((id, idx) => {
      const node = map.get(id);
      if (node?.shotMeta) {
        node.shotMeta.shotIndex = idx + 1;
      }
    });
  }

  // Approval and machine evidence are not generic node-edit fields. Director tools
  // can propose staging changes, but cannot manufacture a human approval.
  async updateReview(
    seriesId:string,episodeId:string,canvasId:string,nodeId:string,
    fn:(node:CanvasNode,canvas:CanvasDocument)=>ContinuityReview,
  ) {
    return this.withSeriesLock(seriesId,async()=>{
      const canvas=await this.getCanvas(seriesId,episodeId,canvasId);
      const node=canvas.nodes.find(n=>n.id===nodeId&&n.kind==='Video');
      if(!node)throw new Error('没有可复核的镜头');
      const episode=await this.getEpisode(seriesId,episodeId);
      node.review=fn(node,canvas);
      await this.saveCanvasAndSyncEpisode(this.requireSeriesRoot(seriesId),episode,canvas,canvasId);
      return {canvas,episode};
    })
  }

  async setNodeRuntimeStatus(
    seriesId: string,
    episodeId: string,
    nodeId: string,
    status: CanvasNode['status'],
    lastJobId?: string | null,
    errorMessage?: string | null,
    canvasId = 'main',
    expectedJobId?: string,
  ): Promise<void> {
    assertSafeEpisodeId(episodeId);
    await this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const canvasPath = join(root, 'episodes', episodeId, 'canvases', `${assertValidCanvasId(canvasId)}.canvas.json`);
      if (!existsSync(canvasPath)) {
        return;
      }
      const canvas = await readJsonFile<CanvasDocument>(canvasPath);
      const node = canvas.nodes.find((n) => n.id === nodeId);
      if (!node) {
        return;
      }
      if (expectedJobId && node.lastJobId && node.lastJobId !== expectedJobId) return;
      node.status = status;
      if (lastJobId !== undefined) {
        node.lastJobId = lastJobId;
      }
      if (errorMessage !== undefined) {
        node.errorMessage = errorMessage;
      }
      await writeJsonAtomic(canvasPath, canvas);
    });
  }

  async appendTake(
    seriesId: string,
    episodeId: string,
    nodeId: string,
    take: NodeTake,
    selectByDefault = true,
    canvasId = 'main',
    edit?:{expectedRevision:string;original?:NodeTake;characterCast?:CanvasNode['characterCast']},
  ): Promise<{ canvas: CanvasDocument; episode: EpisodeRecord; skippedDuplicate: boolean }> {
    assertSafeEpisodeId(episodeId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const episode = await readJsonFile<EpisodeRecord>(
        join(root, 'episodes', episodeId, 'episode.json'),
      );
      const canvas = await readJsonFile<CanvasDocument>(
        join(root, 'episodes', episodeId, 'canvases', `${assertValidCanvasId(canvasId)}.canvas.json`),
      );
      const node = canvas.nodes.find((n) => n.id === nodeId);
      if (!node) {
        throw new Error(`未找到节点：${nodeId}`);
      }
      if (edit) {
        if (computeCanvasRevision(canvas) !== edit.expectedRevision)
          throw new Error('补画面期间镜头已变化，请核对所选版本后重试');
        if (edit.original && !node.takes.length) node.takes.push(edit.original);
      }
      if (
        take.outputDigest &&
        node.takes.some((t) => t.outputDigest && t.outputDigest === take.outputDigest)
      ) {
        return { canvas, episode, skippedDuplicate: true };
      }

      if (edit?.characterCast&&node.kind==='Image')node.characterCast=castSchema.parse(edit.characterCast);
      if (edit) propagateStale(canvas, [node.id], `上游镜头「${node.title}」更换了画面`);
      node.takes.push(take);
      if (selectByDefault || !node.selectedTakeId) {
        node.selectedTakeId = take.takeId;
        if (take.outputAssets.length > 0) {
          node.outputPath = take.outputAssets[0];
        }
      }
      node.status = 'completed';
      node.stale = false;
      node.staleReason = null;
      node.errorMessage = null;
      episode.stats.totalCostUsd += take.costUsd;
      episode.stats.totalComputeUnits += take.computeUnits;

      await this.saveCanvasAndSyncEpisode(root, episode, canvas, canvasId);
      if (
        node.kind === 'Video' &&
        (node.shotMeta?.blocking || take.origin === 'LocalEdit') &&
        node.selectedTakeId === take.takeId
      ) {
        this.onStagedVideoSaved?.({
          seriesId,
          episodeId,
          canvasId,
          nodeId,
          expectedRevision: canvas.revision,
        });
      }
      return { canvas, episode, skippedDuplicate: false };
    });
  }

  async moveEpisode(opts: {
    fromSeriesId: string;
    episodeId: string;
    toSeriesId: string;
  }): Promise<{ episode: EpisodeRecord; copiedLibraryFiles: number }> {
    const { fromSeriesId, episodeId, toSeriesId } = opts;
    assertSafeEpisodeId(episodeId);
    if (fromSeriesId === toSeriesId) {
      return { episode: await this.getEpisode(fromSeriesId, episodeId), copiedLibraryFiles: 0 };
    }
    const [firstLock, secondLock] =
      fromSeriesId < toSeriesId ? [fromSeriesId, toSeriesId] : [toSeriesId, fromSeriesId];
    return this.withSeriesLock(firstLock, () =>
      this.withSeriesLock(secondLock, async () => {
        if (this.db.listOrders({
          seriesId: fromSeriesId, episodeId, statuses: ['Prepared', 'Submitted', 'Polling', 'Succeeded', 'TimeoutUnknown'], limit: 1,
        }).length) {
          throw new Error('该单集有正在执行的生成任务，请等待完成或取消后再移动');
        }
        if (this.db.hasRunningDirectorRunForEpisode(fromSeriesId, episodeId)) {
          throw new Error('该单集的导演 AI 正在运行，请等待结束后再移动');
        }

        const fromRoot = this.requireSeriesRoot(fromSeriesId);
        const toRoot = this.requireSeriesRoot(toSeriesId);
        const srcEpDir = join(fromRoot, 'episodes', episodeId);
        const destEpDir = join(toRoot, 'episodes', episodeId);
        if (!existsSync(srcEpDir)) {
          throw new Error(`未找到源单集目录：${episodeId}`);
        }
        if (existsSync(destEpDir)) {
          throw new Error(`目标系列已存在同名剧集目录：${episodeId}`);
        }

        const fromSeriesPath = join(fromRoot, 'series.json');
        const toSeriesPath = join(toRoot, 'series.json');
        const fromSeries = await readJsonFile<SeriesRecord>(fromSeriesPath);
        const toSeries = await readJsonFile<SeriesRecord>(toSeriesPath);
        const episode = await readJsonFile<EpisodeRecord>(join(srcEpDir, 'episode.json'));
        const canvases = await Promise.all(normalizeEpisodeCanvases(episode).map(c =>
          this.getCanvas(fromSeriesId, episodeId, c.id),
        ));
        const nodes = canvases.flatMap(canvas => canvas.nodes);
        const libRefs = new Set<string>();
        const collectRef = (rel?: string | null) => {
          if (rel?.startsWith('library/')) libRefs.add(rel);
        };
        // Take the release index and immutable dependencies along with a
        // moved episode. Shared objects stay available to older versions.
        const movedLedgers:string[]=[];
        const releaseDir=resolveAssetAbsPath(fromRoot,'episodes/'+episodeId+'/assets/controls');
        if(existsSync(releaseDir)){
          const approvedPath=resolveAssetAbsPath(fromRoot,'library/performance/accepted');
          const approvals=existsSync(approvedPath)?await readdir(approvedPath):[];
          for(const v of await readdir(releaseDir,{withFileTypes:true})){
             if(!v.isDirectory()||!/^control-[0-9a-f-]+$/.test(v.name))continue;
             const ledger='library/performance/versions/'+v.name+'.json';
             const info=await readJsonFile<{episodeId:string;assets:Array<{path:string}>}>(resolveAssetAbsPath(fromRoot,ledger));
             if(info.episodeId!==episodeId)throw new Error('转绘资产与单集不匹配');
             movedLedgers.push(ledger);
             for(const item of info.assets)collectRef(item.path);
             for(const name of approvals.filter(a=>a.startsWith(v.name+'-')&&a.endsWith('.json'))){
               const rec='library/performance/accepted/'+name;
               const item=await readJsonFile<{asset:{path:string}}>(resolveAssetAbsPath(fromRoot,rec));
               collectRef(item.asset.path);movedLedgers.push(rec);
             }
          }
          movedLedgers.forEach(collectRef);
        }
        collectRef(episode.master.bgmPath);
        collectRef(episode.master.sfxPath);
        for (const canvas of canvases) collectRef(canvas.dialoguePath);
        for (const node of nodes) {
          collectRef(node.outputPath);
          collectRef(node.stage3d?.snapshotPath);
          collectRef(node.shotMeta?.blocking?.snapshotPath);
          collectRef(node.shotMeta?.blocking?.keyframePath);
          collectRef(node.video?.motion?.path);
          collectRef(node.video?.motion?.audioPath);
          collectRef(node.video?.motion?.actionGuide?.path);
          collectRef(node.plugin?.scriptPath);
          node.video?.refImages.forEach(collectRef);
          node.video?.refAudios.forEach(collectRef);
          collectRef(node.video?.firstFrame);
          collectRef(node.video?.lastFrame);
          for (const take of node.takes) {
            take.outputAssets.forEach(collectRef);
            collectRef(take.inputs?.motion?.path);
            collectRef(take.inputs?.motion?.audioPath);
            collectRef(take.inputs?.motion?.actionGuide?.path);
            collectRef(take.repair?.sourcePath);
            take.inputs?.refImages.forEach(collectRef);
            take.inputs?.refAudios.forEach(collectRef);
          }
        }

        const pathMap = new Map<string, string>();
        let copiedLibraryFiles = 0;
        for (const rel of libRefs) {
          const srcAbs = resolveAssetAbsPath(fromRoot, rel);
          if (!existsSync(srcAbs)) throw new Error(`无法移动，缺少共享素材：${rel}`);
          let destRel = rel;
          let destAbs = resolveAssetAbsPath(toRoot, destRel);
          if (existsSync(destAbs)) {
            const [srcHash, destHash] = await Promise.all([sha256File(srcAbs), sha256File(destAbs)]);
            if (srcHash === destHash) {
              continue;
            }
            if(rel.startsWith('library/performance/'))throw new Error('目标系列含有同编号不同内容的表演资产');
            const ext = extname(rel);
            const stem = basename(rel, ext);
            destRel = join(dirname(rel), `${stem}-${srcHash.slice(0, 6)}${ext}`).replace(/\\/g, '/');
            destAbs = resolveAssetAbsPath(toRoot, destRel);
            let suffix = 1;
            while (existsSync(destAbs) && await sha256File(destAbs) !== srcHash) {
              destRel = join(dirname(rel), `${stem}-${srcHash.slice(0, 6)}-${suffix++}${ext}`).replace(/\\/g, '/');
              destAbs = resolveAssetAbsPath(toRoot, destRel);
            }
            if (!existsSync(destAbs)) {
              await mkdir(dirname(destAbs), { recursive: true });
              await copyFile(srcAbs, destAbs);
              copiedLibraryFiles += 1;
            }
            pathMap.set(rel, destRel);
          } else {
            await mkdir(dirname(destAbs), { recursive: true });
            await copyFile(srcAbs, destAbs);
            copiedLibraryFiles += 1;
          }
        }

        const mapPath = (rel?: string | null): string | null | undefined => {
          if (!rel) return rel;
          return pathMap.get(rel) ?? rel;
        };
        if (episode.master.bgmPath) {
          episode.master.bgmPath = mapPath(episode.master.bgmPath) ?? null;
        }
        if (episode.master.sfxPath) episode.master.sfxPath = mapPath(episode.master.sfxPath);
        const toEntitiesDoc = await this.readEntitiesDoc(toRoot);
        const validToEntityIds = new Set(toEntitiesDoc.entities.map((e) => e.id));
        for (const canvas of canvases) {
          if (canvas.dialoguePath) canvas.dialoguePath = mapPath(canvas.dialoguePath) ?? canvas.dialoguePath;
          if (canvas.consistencyLock) {
            canvas.consistencyLock.entityIds = canvas.consistencyLock.entityIds.filter(id => validToEntityIds.has(id));
          }
        }
        for (const node of nodes) {
          if (node.consistencyLock) {
            node.consistencyLock.entityIds = node.consistencyLock.entityIds.filter(id => validToEntityIds.has(id));
          }
          if (node.stage3d?.snapshotPath) node.stage3d.snapshotPath = mapPath(node.stage3d.snapshotPath);
          const staging = node.shotMeta?.blocking;
          if (staging) {
            staging.snapshotPath = mapPath(staging.snapshotPath) ?? staging.snapshotPath;
            if (staging.keyframePath) staging.keyframePath = mapPath(staging.keyframePath);
          }
          if (node.video?.motion?.actionGuide)
            node.video.motion.actionGuide.path =
              mapPath(node.video.motion.actionGuide.path) ?? node.video.motion.actionGuide.path;
          if(node.video?.motion?.audioPath)node.video.motion.audioPath=mapPath(node.video.motion.audioPath)??node.video.motion.audioPath;
          if (node.video?.motion)
            node.video.motion.path = mapPath(node.video.motion.path) ?? node.video.motion.path;
          if (node.plugin?.scriptPath) node.plugin.scriptPath = mapPath(node.plugin.scriptPath);
          if (node.outputPath) node.outputPath = mapPath(node.outputPath) ?? null;
          if (node.video) {
            node.video.refImages = node.video.refImages.map((r) => pathMap.get(r) ?? r);
            node.video.refAudios = node.video.refAudios.map((r) => pathMap.get(r) ?? r);
            if (node.video.firstFrame) node.video.firstFrame = mapPath(node.video.firstFrame) ?? null;
            if (node.video.lastFrame) node.video.lastFrame = mapPath(node.video.lastFrame) ?? null;
          }
          for (const take of node.takes) {
            take.outputAssets = take.outputAssets.map((r) => pathMap.get(r) ?? r);
            if (take.repair)
              take.repair.sourcePath = mapPath(take.repair.sourcePath) ?? take.repair.sourcePath;
            if (take.inputs) {
              if (take.inputs.motion?.actionGuide)
                take.inputs.motion.actionGuide.path =
                  mapPath(take.inputs.motion.actionGuide.path) ?? take.inputs.motion.actionGuide.path;
              if (take.inputs.motion?.audioPath)take.inputs.motion.audioPath=mapPath(take.inputs.motion.audioPath)??take.inputs.motion.audioPath;
              if (take.inputs.motion)
                take.inputs.motion.path = mapPath(take.inputs.motion.path) ?? take.inputs.motion.path;
              take.inputs.refImages = take.inputs.refImages.map(r => pathMap.get(r) ?? r);
              take.inputs.refAudios = take.inputs.refAudios.map(r => pathMap.get(r) ?? r);
            }
          }
          node.entityIds = (node.entityIds ?? []).filter((id) => validToEntityIds.has(id));
          if (node.characterCast?.length && node.characterCast.some(v=>!validToEntityIds.has(v.entityId))) {
            // Keep unresolved IDs so preflight cannot silently cast a different person after moving a scene.
            node.stale=true;
            node.staleReason='请在目标系列重新选择本镜角色';
          }
        }

        await mkdir(dirname(destEpDir), { recursive: true });
        let usedExdevCopy = false;
        try {
          await rename(srcEpDir, destEpDir);
        } catch (err) {
          if ((err as NodeJS.ErrnoException)?.code === 'EXDEV') {
            usedExdevCopy = true;
            await cp(srcEpDir, destEpDir, { recursive: true });
          } else {
            throw err;
          }
        }

        const now = new Date().toISOString();
        const nextNumber = toSeries.episodes.length + 1;
        episode.seriesId = toSeriesId;
        episode.episodeNumber = nextNumber;
        episode.updatedAt = now;
        await writeJsonAtomic(join(destEpDir, 'episode.json'), episode);
        for (const canvas of canvases) {
          canvas.seriesId = toSeriesId;
          canvas.updatedAt = now;
          canvas.revision = computeCanvasRevision(canvas);
          await writeJsonAtomic(join(destEpDir, 'canvases', `${assertValidCanvasId(canvas.id)}.canvas.json`), canvas);
        }

        toSeries.episodes.push({
          id: episodeId,
          title: episode.title,
          episodeNumber: nextNumber,
          relDir: `episodes/${episodeId}`,
          shotCount: nodes.filter(isStoryboardShot).length,
          updatedAt: now,
        });
        toSeries.updatedAt = now;
        await writeJsonAtomic(toSeriesPath, toSeries);

        fromSeries.episodes = fromSeries.episodes.filter((e) => e.id !== episodeId);
        fromSeries.updatedAt = now;
        await writeJsonAtomic(fromSeriesPath, fromSeries);

        if (usedExdevCopy) {
          await rm(srcEpDir, { recursive: true, force: true });
        }

        this.db.reassignEpisodeSeries(fromSeriesId, toSeriesId, episodeId);
        for(const rel of movedLedgers)await rm(resolveAssetAbsPath(fromRoot,rel),{force:true});
        return { episode, copiedLibraryFiles };
      }),
    );
  }

  private async readTrashIndex(root: string): Promise<TrashedEpisodeRecord[]> {
    const indexPath = join(root, '.trash', 'index.json');
    if (!existsSync(indexPath)) {
      return [];
    }
    try {
      const raw = await readJsonFile<unknown>(indexPath);
      return Array.isArray(raw) ? (raw as TrashedEpisodeRecord[]) : [];
    } catch {
      return [];
    }
  }

  async trashEpisode(seriesId: string, episodeId: string): Promise<TrashedEpisodeRecord> {
    assertSafeEpisodeId(episodeId);
    return this.withSeriesLock(seriesId, async () => {
      const activeOrders = this.db.listOrders({
        seriesId,
        episodeId,
        statuses: ['Prepared', 'Submitted', 'Polling'],
        limit: 1,
      });
      if (activeOrders.length > 0) {
        throw new Error('该单集有正在执行的生成任务，请等待完成或取消后再移入回收站');
      }
      if (this.db.hasRunningDirectorRunForEpisode(seriesId, episodeId)) {
        throw new Error('该单集的导演 AI 正在运行，请等待结束后再移入回收站');
      }

      const root = this.requireSeriesRoot(seriesId);
      const srcEpDir = resolveAssetAbsPath(root, `episodes/${episodeId}`);
      const trashDir = join(root, '.trash');
      const trashEpDir = resolveAssetAbsPath(root, `.trash/${episodeId}`);
      if (!existsSync(srcEpDir)) {
        throw new Error(`未找到单集：${episodeId}`);
      }
      if (existsSync(trashEpDir)) {
        throw new Error(`回收站中已存在同名剧集：${episodeId}`);
      }

      const seriesPath = join(root, 'series.json');
      const series = await readJsonFile<SeriesRecord>(seriesPath);
      const summary = series.episodes.find((e) => e.id === episodeId);
      const epJsonPath = join(srcEpDir, 'episode.json');
      let episodeTitle = summary?.title ?? episodeId;
      let shotCount = summary?.shotCount ?? 0;
      if (existsSync(epJsonPath)) {
        const ep = await readJsonFile<EpisodeRecord>(epJsonPath);
        episodeTitle = ep.title || episodeTitle;
        if (summary === undefined) {
          shotCount = await this.countEpisodeShots(root, ep);
        }
      }

      await mkdir(trashDir, { recursive: true });
      await rename(srcEpDir, trashEpDir);

      const now = new Date().toISOString();
      const record: TrashedEpisodeRecord = {
        episodeId,
        title: episodeTitle,
        shotCount,
        trashedAt: now,
      };
      const index = (await this.readTrashIndex(root)).filter((r) => r.episodeId !== episodeId);
      index.push(record);
      await writeJsonAtomic(join(trashDir, 'index.json'), index);

      series.episodes = series.episodes.filter((e) => e.id !== episodeId);
      series.updatedAt = now;
      await writeJsonAtomic(seriesPath, series);
      return record;
    });
  }

  async listTrashedEpisodes(seriesId: string): Promise<TrashedEpisodeRecord[]> {
    const root = this.requireSeriesRoot(seriesId);
    return this.readTrashIndex(root);
  }

  async restoreEpisode(seriesId: string, episodeId: string): Promise<EpisodeRecord> {
    assertSafeEpisodeId(episodeId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const trashEpDir = resolveAssetAbsPath(root, `.trash/${episodeId}`);
      const destEpDir = resolveAssetAbsPath(root, `episodes/${episodeId}`);
      if (!existsSync(trashEpDir)) {
        throw new Error(`回收站中未找到单集：${episodeId}`);
      }
      if (existsSync(destEpDir)) {
        throw new Error(`目标位置已存在同名剧集：${episodeId}`);
      }

      await mkdir(join(root, 'episodes'), { recursive: true });
      await rename(trashEpDir, destEpDir);

      const now = new Date().toISOString();
      const epJsonPath = join(destEpDir, 'episode.json');
      const episode = await readJsonFile<EpisodeRecord>(epJsonPath);
      episode.seriesId = seriesId;
      episode.updatedAt = now;
      await writeJsonAtomic(epJsonPath, episode);

      const trashIndex = await this.readTrashIndex(root);
      const trashEntry = trashIndex.find((r) => r.episodeId === episodeId);
      const shotCount = trashEntry?.shotCount ?? (await this.countEpisodeShots(root, episode));

      const seriesPath = join(root, 'series.json');
      const series = await readJsonFile<SeriesRecord>(seriesPath);
      if (!series.episodes.some((e) => e.id === episode.id)) {
        series.episodes.push({
          id: episode.id,
          title: episode.title,
          episodeNumber: episode.episodeNumber,
          relDir: `episodes/${episode.id}`,
          shotCount,
          updatedAt: now,
        });
      }
      series.updatedAt = now;
      await writeJsonAtomic(seriesPath, series);

      const nextIndex = trashIndex.filter((r) => r.episodeId !== episodeId);
      await writeJsonAtomic(join(root, '.trash', 'index.json'), nextIndex);
      return episode;
    });
  }

  async purgeTrashedEpisode(seriesId: string, episodeId: string): Promise<boolean> {
    assertSafeEpisodeId(episodeId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const trashEpDir = resolveAssetAbsPath(root, `.trash/${episodeId}`);
      const trashIndex = await this.readTrashIndex(root);
      const hadDir = existsSync(trashEpDir);
      const hadEntry = trashIndex.some((r) => r.episodeId === episodeId);
      if (!hadDir && !hadEntry) {
        return false;
      }
      if (hadDir) {
        await rm(trashEpDir, { recursive: true, force: true });
      }
      if (hadEntry) {
        const nextIndex = trashIndex.filter((r) => r.episodeId !== episodeId);
        await writeJsonAtomic(join(root, '.trash', 'index.json'), nextIndex);
      }
      return true;
    });
  }

  async promoteAssetToLibrary(opts: {
    seriesId: string;
    relPath: string;
    target: 'scenes' | 'broll' | 'voices';
    label?: string;
  }): Promise<{ assetPath: string; deduplicated: boolean }> {
    return this.withSeriesLock(opts.seriesId, async () => {
      const root = this.requireSeriesRoot(opts.seriesId);
      const srcAbs = resolveAssetAbsPath(root, opts.relPath);
      if (!existsSync(srcAbs)) {
        throw new Error(`未找到素材文件：${opts.relPath}`);
      }
      const digest = await sha256File(srcAbs);
      const ext = extname(srcAbs) || '.bin';
      const stem = slugify(opts.label || basename(srcAbs, ext), opts.target);
      const destRel = `library/${opts.target}/${stem}-${digest.slice(0, 8)}${ext}`;
      const destAbs = join(root, destRel);
      if (existsSync(destAbs)) {
        return { assetPath: destRel, deduplicated: true };
      }
      await mkdir(dirname(destAbs), { recursive: true });
      await copyFile(srcAbs, destAbs);
      return { assetPath: destRel, deduplicated: false };
    });
  }

  async recycleTakeToBroll(
    seriesId: string,
    episodeId: string,
    nodeId: string,
    takeId: string,
    label?: string,
    canvasId = 'main',
  ): Promise<{ brollAssetPath: string }> {
    assertSafeEpisodeId(episodeId);
    return this.withSeriesLock(seriesId, async () => {
      const root = this.requireSeriesRoot(seriesId);
      const canvas = await readJsonFile<CanvasDocument>(
        join(root, 'episodes', episodeId, 'canvases', `${assertValidCanvasId(canvasId)}.canvas.json`),
      );
      const node = canvas.nodes.find((n) => n.id === nodeId);
      const take = node?.takes.find((t) => t.takeId === takeId);
      if (!node || !take || take.outputAssets.length === 0) {
        throw new Error('未找到可回收的视频版本');
      }
      const srcAbs = resolveAssetAbsPath(root, take.outputAssets[0]);
      const ext = extname(srcAbs) || '.mp4';
      const base = slugify(label || node.title || 'broll', 'broll');
      const fileName = `${base}-${takeId.slice(-6)}${ext}`;
      const destRel = `library/broll/${fileName}`;
      const destAbs = join(root, destRel);
      await mkdir(dirname(destAbs), { recursive: true });
      await copyFile(srcAbs, destAbs);
      if (!take.tags.includes('可作空镜')) {
        take.tags.push('可作空镜');
        canvas.revision = computeCanvasRevision(canvas);
        await writeJsonAtomic(
          join(root, 'episodes', episodeId, 'canvases', `${assertValidCanvasId(canvasId)}.canvas.json`),
          canvas,
        );
      }
      return { brollAssetPath: destRel };
    });
  }

  async findAssetUsages(seriesId: string, relPath: string): Promise<AssetUsageRecord[]> {
    const target = normalizeRelAssetPath(relPath);
    if (!target) {
      return [];
    }
    const root = this.requireSeriesRoot(seriesId);
    const series = await readJsonFile<SeriesRecord>(join(root, 'series.json'));
    const usages: AssetUsageRecord[] = [];
    const entityIds = new Set((await this.listEntities(seriesId)).filter(entity =>
      entity.images.some(image => normalizeRelAssetPath(image.assetPath) === target) ||
      entity.voiceAnchors.some(voice => normalizeRelAssetPath(voice.assetPath) === target)
    ).map(entity => entity.id));

    for (const epSummary of series.episodes) {
      const epPath = join(root, 'episodes', epSummary.id, 'episode.json');
      if (!existsSync(epPath)) {
        continue;
      }
      let episode: EpisodeRecord;
      try {
        episode = await readJsonFile<EpisodeRecord>(epPath);
      } catch {
        continue;
      }
      const canvases = normalizeEpisodeCanvases(episode);
      for (const canvasSummary of canvases) {
        if (!CANVAS_ID_RE.test(canvasSummary.id)) {
          continue;
        }
        const canvasPath = join(
          root,
          'episodes',
          episode.id,
          'canvases',
          `${canvasSummary.id}.canvas.json`,
        );
        if (!existsSync(canvasPath)) {
          continue;
        }
        let canvas: CanvasDocument;
        try {
          canvas = await readJsonFile<CanvasDocument>(canvasPath);
        } catch {
          continue;
        }
        if (canvas.dialoguePath && normalizeRelAssetPath(canvas.dialoguePath) === target) {
          usages.push({
            episodeId: episode.id,
            episodeTitle: episode.title,
            canvasId: canvasSummary.id,
            nodeId: '',
            nodeTitle: canvasSummary.title + ' · A1 连续对白',
          });
        }
        for (const node of canvas.nodes) {
          const lock = node.consistencyLock ?? canvas.consistencyLock ?? series.consistencyLock;
          const bound = [...(node.entityIds ?? []), ...(['Image', 'Video', 'Audio'].includes(node.kind) ? lock?.entityIds ?? [] : [])];
          if (nodeReferencesAsset(node, target) || bound.some(id => entityIds.has(id))) {
            usages.push({
              episodeId: episode.id,
              episodeTitle: episode.title,
              canvasId: canvasSummary.id,
              nodeId: node.id,
              nodeTitle: node.title,
            });
          }
        }
      }
    }

    return usages;
  }
}

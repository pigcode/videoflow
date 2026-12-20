import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CanvasNodeSchema, type CanvasDocument, type KnownNodeKind } from '@shared/studio-types';
import { VideoFlowDb } from '../src/main/db';
import { CanvasHistoryStack } from '../src/main/studio/history';
import {
  buildTemplateApplyOps,
  listWorkflowTemplates,
  saveCanvasAsTemplate,
} from '../src/main/studio/templates';
import {
  StudioStore,
  computeCanvasRevision,
  getDynamicInputPorts,
  isConnectionAllowed,
} from '../src/main/studio/store';

const tempDirs: string[] = [];
const openDbs: VideoFlowDb[] = [];

function makeEnv(): { root: string; db: VideoFlowDb; store: StudioStore } {
  const root = mkdtempSync(join(tmpdir(), 'videoflow-core-v5-'));
  tempDirs.push(root);
  const db = new VideoFlowDb(join(root, 'videoflow.db'));
  openDbs.push(db);
  const store = new StudioStore(db);
  store.setDefaultSeriesRoot(join(root, 'series-root'));
  return { root, db, store };
}

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()!.close();
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Slice 1: node kinds, metadata schema, and dynamic input ports', () => {
  it('allows Director and Stage3D channel connections according to spec', () => {
    const kinds: KnownNodeKind[] = [
      'Text',
      'Script',
      'Image',
      'Video',
      'Audio',
      'Editor',
      'ColabPlugin',
      'Frame',
      'Director',
      'Stage3D',
    ];
    expect(kinds).toHaveLength(10);

    // Director: in Text, out Text
    expect(isConnectionAllowed('Text', 'Text', 'Text', 'Director')).toBe(true);
    expect(isConnectionAllowed('Text', 'Text', 'Director', 'Script')).toBe(true);
    expect(isConnectionAllowed('Image', 'Image', 'Image', 'Director')).toBe(false);
    expect(isConnectionAllowed('Image', 'Image', 'Director', 'Image')).toBe(false);

    // Stage3D: in Text/Image, out Image
    expect(isConnectionAllowed('Text', 'Text', 'Text', 'Stage3D')).toBe(true);
    expect(isConnectionAllowed('Image', 'Image', 'Image', 'Stage3D')).toBe(true);
    expect(isConnectionAllowed('Audio', 'Audio', 'Audio', 'Stage3D')).toBe(false);
    expect(isConnectionAllowed('Image', 'Image', 'Stage3D', 'Video')).toBe(true);
    expect(isConnectionAllowed('Text', 'Text', 'Stage3D', 'Text')).toBe(false);
  });

  it('parses legacy CanvasNode without new fields and validates new optional metadata fields', () => {
    const legacy = CanvasNodeSchema.parse({
      id: 'n1',
      kind: 'Text',
      title: '旧节点',
      position: { x: 0, y: 0 },
      prompt: 'hi',
    });
    expect(legacy.groupId).toBeUndefined();
    expect(legacy.abBranchLabel).toBeUndefined();

    const rich = CanvasNodeSchema.parse({
      id: 'n2',
      kind: 'Stage3D',
      title: '3D 机位',
      position: { x: 10, y: 20 },
      prompt: 'wide shot',
      groupId: 'grp-1',
      abBranchLabel: 'A',
      stylePresets: { style: 'cinematic', color: 'teal-orange', camera: '35mm' },
      directorNode: { systemHint: 'keep pacing tight', lastPlan: '3 shots' },
      stage3d: { sceneId: 'scene-main', snapshotPath: 'episodes/ep1/assets/keyframes/s1.png', fov: 50 },
    });
    expect(rich.groupId).toBe('grp-1');
    expect(rich.abBranchLabel).toBe('A');
    expect(rich.stylePresets?.camera).toBe('35mm');
    expect(rich.stage3d?.fov).toBe(50);

    // Invalid stage3d missing required sceneId fails validation
    expect(() =>
      CanvasNodeSchema.parse({
        id: 'n3',
        kind: 'Stage3D',
        title: 'bad',
        position: { x: 0, y: 0 },
        prompt: '',
        stage3d: { fov: 45 },
      }),
    ).toThrow();
  });

  it('returns dynamic input ports for all Video modes and other node kinds', () => {
    const baseVideo = {
      refImages: [],
      refAudios: [],
      nativeAudio: true,
      steps: 4,
      seed: 1,
      fps: 24,
      lengthFrames: 96,
      width: 1280,
      height: 720,
    };

    expect(
      getDynamicInputPorts({ kind: 'Video', video: { ...baseVideo, mode: 'Ref2va' } }).map((p) => p.id),
    ).toEqual(['text', 'ref_image', 'audio']);
    expect(
      getDynamicInputPorts({ kind: 'Video', video: { ...baseVideo, mode: 'Fl2va' } }).map((p) => p.id),
    ).toEqual(['text', 'first_frame', 'last_frame', 'audio']);
    expect(
      getDynamicInputPorts({ kind: 'Video', video: { ...baseVideo, mode: 'I2v' } }).map((p) => p.id),
    ).toEqual(['text', 'first_frame']);
    expect(
      getDynamicInputPorts({ kind: 'Video', video: { ...baseVideo, mode: 'T2v' } }).map((p) => p.id),
    ).toEqual(['text']);
    expect(
      getDynamicInputPorts({ kind: 'Video', video: { ...baseVideo, mode: 'Extend' } }).map((p) => p.id),
    ).toEqual(['text', 'video-extend']);
    expect(
      getDynamicInputPorts({ kind: 'Video', video: { ...baseVideo, mode: 'Lipsync' } }).map((p) => ({
        id: p.id,
        channel: p.channel,
      })),
    ).toEqual([
      { id: 'video', channel: 'Video' },
      { id: 'lipsync', channel: 'Audio' },
    ]);

    expect(getDynamicInputPorts({ kind: 'Image' }).map((p) => p.channel)).toEqual(['Text', 'Image']);
    expect(getDynamicInputPorts({ kind: 'Audio' }).map((p) => p.channel)).toEqual(['Text', 'Audio']);
    expect(getDynamicInputPorts({ kind: 'Text' }).map((p) => p.channel)).toEqual(['Text']);
    expect(getDynamicInputPorts({ kind: 'Script' }).map((p) => p.channel)).toEqual(['Text']);
    expect(getDynamicInputPorts({ kind: 'Director' }).map((p) => p.channel)).toEqual(['Text']);
    expect(getDynamicInputPorts({ kind: 'Stage3D' }).map((p) => p.channel)).toEqual(['Text', 'Image']);
    expect(getDynamicInputPorts({ kind: 'ColabPlugin' }).map((p) => p.channel)).toEqual([
      'Text',
      'Image',
      'Video',
      'Audio',
    ]);
    expect(getDynamicInputPorts({ kind: 'Editor' }).map((p) => p.channel)).toEqual([
      'Video',
      'Audio',
      'Image',
      'Text',
    ]);
    expect(getDynamicInputPorts({ kind: 'Frame' })).toEqual([]);
  });

  it('persists and updates Director/Stage3D/stylePresets/groupId/abBranchLabel via mutateCanvas', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'MetaTest' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { id: 'dir-1', kind: 'Director', title: '总导演' } },
      {
        type: 'addNode',
        node: {
          id: 's3d-1',
          kind: 'Stage3D',
          title: '片场',
          stage3d: { sceneId: 'sc-1', fov: 35 },
          stylePresets: { style: 'noir' },
        },
      },
      { type: 'addNode', node: { id: 'vid-1', kind: 'Video', title: '镜1' } },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'dir-1', fromChannel: 'Text', toNodeId: 's3d-1', toChannel: 'Text' },
      },
      {
        type: 'addEdge',
        edge: { fromNodeId: 's3d-1', fromChannel: 'Image', toNodeId: 'vid-1', toChannel: 'Image' },
      },
    ]);

    const reloaded = await store.getCanvas(s.series.id, episode.id);
    const dir = reloaded.nodes.find((n) => n.id === 'dir-1')!;
    const s3d = reloaded.nodes.find((n) => n.id === 's3d-1')!;
    expect(dir.directorNode).toEqual({ systemHint: null, lastPlan: null });
    expect(s3d.stage3d).toEqual({ sceneId: 'sc-1', snapshotPath: null, fov: 35 });
    expect(s3d.stylePresets).toEqual({ style: 'noir' });

    const updated = await store.mutateCanvas(s.series.id, episode.id, added.canvas.revision, [
      {
        type: 'updateNode',
        nodeId: 's3d-1',
        patch: { stylePresets: { camera: '50mm' }, abBranchLabel: 'A' },
      },
    ]);
    expect(updated.canvas.nodes.find((n) => n.id === 's3d-1')?.stylePresets).toEqual({
      style: 'noir',
      camera: '50mm',
    });
    expect(updated.staleMarkedIds).toEqual(['vid-1']);
  });
});

describe('Slice 2: multi-sub-canvas per episode', () => {
  it('returns default main canvas summary when legacy episode.json lacks canvases', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'LegacyEp' });
    const { episode } = await store.createEpisode(s.series.id, 'EP01');
    const epPath = join(s.index.rootPath, 'episodes', episode.id, 'episode.json');
    const raw = JSON.parse(readFileSync(epPath, 'utf8')) as Record<string, unknown>;
    delete raw.canvases;
    writeFileSync(epPath, JSON.stringify(raw, null, 2));

    const list = await store.listCanvases(s.series.id, episode.id);
    expect(list).toEqual([{ id: 'main', title: '画布 1', updatedAt: episode.updatedAt }]);
  });

  it('creates, renames, reads, mutates, and deletes sub-canvases without clobbering main storyboardOrder', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'MultiCanvas' });
    const { episode, canvas: mainCanvas } = await store.createEpisode(s.series.id, 'EP01');

    // Add a video shot on main
    const mainMut = await store.mutateCanvas(s.series.id, episode.id, mainCanvas.revision, [
      { type: 'addNode', node: { id: 'main-vid', kind: 'Video', title: '主画布镜头' } },
    ]);
    expect(mainMut.episode.storyboardOrder).toEqual(['main-vid']);

    // Create sub-canvas
    const created = await store.createCanvas(s.series.id, episode.id, '分镜草稿');
    expect(created.summary.title).toBe('分镜草稿');
    expect(created.canvas.id).toBe(created.summary.id);
    expect(
      existsSync(
        join(s.index.rootPath, 'episodes', episode.id, 'canvases', `${created.summary.id}.canvas.json`),
      ),
    ).toBe(true);

    // Mutate sub-canvas with a Video node & reorderStoryboard — main storyboardOrder stays intact
    const subMut = await store.mutateCanvas(
      s.series.id,
      episode.id,
      created.canvas.revision,
      [
        { type: 'addNode', node: { id: 'sub-vid', kind: 'Video', title: '草稿镜头' } },
        { type: 'reorderStoryboard', nodeIds: ['sub-vid'] },
      ],
      created.summary.id,
    );
    expect(subMut.canvas.nodes.map((n) => n.id)).toEqual(['sub-vid']);
    expect(subMut.episode.storyboardOrder).toEqual(['main-vid']);

    // getCanvas returns independent docs
    expect((await store.getCanvas(s.series.id, episode.id)).nodes.map((n) => n.id)).toEqual(['main-vid']);
    expect((await store.getCanvas(s.series.id, episode.id, created.summary.id)).nodes.map((n) => n.id)).toEqual([
      'sub-vid',
    ]);

    // Rename sub-canvas
    const renamed = await store.renameCanvas(s.series.id, episode.id, created.summary.id, '精修分镜');
    expect(renamed.title).toBe('精修分镜');
    expect((await store.listCanvases(s.series.id, episode.id)).map((c) => c.title)).toEqual([
      '画布 1',
      '精修分镜',
    ]);

    // Delete sub-canvas succeeds; deleting the last remaining canvas throws
    expect(await store.deleteCanvas(s.series.id, episode.id, created.summary.id)).toBe(true);
    expect(
      existsSync(
        join(s.index.rootPath, 'episodes', episode.id, 'canvases', `${created.summary.id}.canvas.json`),
      ),
    ).toBe(false);
    await expect(store.deleteCanvas(s.series.id, episode.id, 'main')).rejects.toThrow('至少需要保留一个画布');
  });

  it('rejects invalid canvasId values to prevent path traversal', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'Traversal' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    for (const badId of ['../episode', 'a/b', 'a\\b', '', 'a.b', 'x'.repeat(65), 'foo bar']) {
      await expect(store.getCanvas(s.series.id, episode.id, badId)).rejects.toThrow('非法画布 ID');
      await expect(
        store.mutateCanvas(s.series.id, episode.id, canvas.revision, [], badId),
      ).rejects.toThrow('非法画布 ID');
      await expect(store.renameCanvas(s.series.id, episode.id, badId, 'ok')).rejects.toThrow('非法画布 ID');
      await expect(store.deleteCanvas(s.series.id, episode.id, badId)).rejects.toThrow('非法画布 ID');
    }
  });
});

describe('Slice 3: episode recycle bin', () => {
  it('blocks trashEpisode when active Prepared/Submitted/Polling order or running director run exists', async () => {
    const { db, store } = makeEnv();
    const s = await store.createSeries({ name: 'TrashGuard' });
    const { episode } = await store.createEpisode(s.series.id, 'EP01');
    const now = Date.now();

    for (const status of ['Prepared', 'Submitted', 'Polling'] as const) {
      db.insertOrder({
        orderId: `ord-${status}`,
        seriesId: s.series.id,
        episodeId: episode.id,
        nodeId: 'n1',
        providerId: 'comfy',
        endpointId: null,
        modelId: 'm1',
        remoteTaskId: null,
        inputFingerprint: `fp-${status}`,
        status,
        steps: 4,
        seed: 1,
        estimatedCu: 0.1,
        estimatedUsd: 0,
        actualUsd: null,
        errorMessage: null,
        payload: {},
        createdAt: now,
        updatedAt: now,
      });
      await expect(store.trashEpisode(s.series.id, episode.id)).rejects.toThrow('正在执行的生成任务');
      db.updateOrder(`ord-${status}`, { status: 'Canceled' });
    }

    db.upsertThread({
      threadId: 'thr-trash',
      seriesId: s.series.id,
      episodeId: episode.id,
      title: '导演',
      instanceId: 'inst-1',
      modelId: null,
      nativeSessionId: null,
      continuationKey: null,
      archived: false,
      createdAt: now,
      updatedAt: now,
    });
    db.insertRun({
      runId: 'run-trash',
      threadId: 'thr-trash',
      status: 'running',
      promptText: 'hi',
      turnBinding: {},
      usage: null,
      errorMessage: null,
      startedAt: now,
      finishedAt: null,
    });
    await expect(store.trashEpisode(s.series.id, episode.id)).rejects.toThrow('导演 AI 正在运行');
    db.updateRun('run-trash', { status: 'completed', finishedAt: now + 5 });

    const trashed = await store.trashEpisode(s.series.id, episode.id);
    expect(trashed.episodeId).toBe(episode.id);
  });

  it('trashes, lists, restores, and permanently purges episodes', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'Recycle' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01 第一集');
    await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { id: 'v1', kind: 'Video', title: '镜1' } },
      { type: 'addNode', node: { id: 'v2', kind: 'Video', title: '镜2' } },
    ]);

    expect(await store.listTrashedEpisodes(s.series.id)).toEqual([]);

    const rec = await store.trashEpisode(s.series.id, episode.id);
    expect(rec).toMatchObject({ episodeId: episode.id, title: 'EP01 第一集', shotCount: 2 });
    expect(existsSync(join(s.index.rootPath, 'episodes', episode.id))).toBe(false);
    expect(existsSync(join(s.index.rootPath, '.trash', episode.id))).toBe(true);
    expect((await store.getSeriesDetail(s.series.id)).series.episodes).toHaveLength(0);
    expect((await store.listTrashedEpisodes(s.series.id)).map((r) => r.episodeId)).toEqual([episode.id]);

    // Restore
    const restored = await store.restoreEpisode(s.series.id, episode.id);
    expect(restored.id).toBe(episode.id);
    expect(existsSync(join(s.index.rootPath, 'episodes', episode.id))).toBe(true);
    expect(existsSync(join(s.index.rootPath, '.trash', episode.id))).toBe(false);
    expect((await store.getSeriesDetail(s.series.id)).series.episodes.map((e) => e.shotCount)).toEqual([2]);
    expect(await store.listTrashedEpisodes(s.series.id)).toEqual([]);

    // Trash again and purge permanently
    await store.trashEpisode(s.series.id, episode.id);
    expect(await store.purgeTrashedEpisode(s.series.id, episode.id)).toBe(true);
    expect(await store.purgeTrashedEpisode(s.series.id, episode.id)).toBe(false);
    expect(existsSync(join(s.index.rootPath, '.trash', episode.id))).toBe(false);
    expect(await store.listTrashedEpisodes(s.series.id)).toEqual([]);
  });
});

describe('Slice 4: groupNodes, ungroupNodes, and duplicateAsAbBranch', () => {
  it('groups nodes with a bounding Frame and ungroups them cleanly', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'GroupTest' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { id: 'a', kind: 'Text', title: 'A', position: { x: 100, y: 120 } } },
      { type: 'addNode', node: { id: 'b', kind: 'Image', title: 'B', position: { x: 500, y: 360 } } },
      { type: 'addNode', node: { id: 'c', kind: 'Audio', title: 'C', position: { x: 900, y: 100 } } },
    ]);

    const grouped = await store.mutateCanvas(s.series.id, episode.id, added.canvas.revision, [
      { type: 'groupNodes', nodeIds: ['a', 'b'], title: '第一幕', frameId: 'grp-act1' },
    ]);
    const frame = grouped.canvas.nodes.find((n) => n.id === 'grp-act1')!;
    expect(frame).toBeDefined();
    expect(frame.kind).toBe('Frame');
    expect(frame.title).toBe('第一幕');
    expect(frame.position.x).toBeLessThan(100);
    expect(frame.position.y).toBeLessThan(120);
    expect(frame.position.x + frame.frame!.width).toBeGreaterThan(500);
    expect(frame.position.y + frame.frame!.height).toBeGreaterThan(360);
    expect(grouped.canvas.nodes.find((n) => n.id === 'a')?.groupId).toBe('grp-act1');
    expect(grouped.canvas.nodes.find((n) => n.id === 'b')?.groupId).toBe('grp-act1');
    expect(grouped.canvas.nodes.find((n) => n.id === 'c')?.groupId).toBeNull();

    // Ungroup clears groupId and removes Frame
    const ungrouped = await store.mutateCanvas(s.series.id, episode.id, grouped.canvas.revision, [
      { type: 'ungroupNodes', groupId: 'grp-act1' },
    ]);
    expect(ungrouped.canvas.nodes.find((n) => n.id === 'grp-act1')).toBeUndefined();
    expect(ungrouped.canvas.nodes.find((n) => n.id === 'a')?.groupId).toBeNull();
    expect(ungrouped.canvas.nodes.find((n) => n.id === 'b')?.groupId).toBeNull();

    // Grouping with auto-generated id prefix "group-"
    const autoGrouped = await store.mutateCanvas(s.series.id, episode.id, ungrouped.canvas.revision, [
      { type: 'groupNodes', nodeIds: ['a'] },
    ]);
    const autoFrame = autoGrouped.canvas.nodes.find((n) => n.kind === 'Frame')!;
    expect(autoFrame.id.startsWith('group-')).toBe(true);
    expect(autoGrouped.canvas.nodes.find((n) => n.id === 'a')?.groupId).toBe(autoFrame.id);
  });

  it('duplicates a node as an A/B branch with offset (+40, +300) and clones only incoming edges', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'AbBranch' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { id: 'txt', kind: 'Text', title: '提示词', position: { x: 0, y: 0 } } },
      { type: 'addNode', node: { id: 'img', kind: 'Image', title: '参考图', position: { x: 0, y: 200 } } },
      {
        type: 'addNode',
        node: {
          id: 'vid',
          kind: 'Video',
          title: '镜头',
          prompt: 'rainy street',
          position: { x: 300, y: 100 },
          stylePresets: { style: 'anime' },
        },
      },
      { type: 'addNode', node: { id: 'ed', kind: 'Editor', title: '剪辑', position: { x: 700, y: 100 } } },
      { type: 'addEdge', edge: { fromNodeId: 'txt', fromChannel: 'Text', toNodeId: 'vid', toChannel: 'Text' } },
      { type: 'addEdge', edge: { fromNodeId: 'img', fromChannel: 'Image', toNodeId: 'vid', toChannel: 'Image' } },
      { type: 'addEdge', edge: { fromNodeId: 'vid', fromChannel: 'Video', toNodeId: 'ed', toChannel: 'Video' } },
    ]);

    const dup = await store.mutateCanvas(s.series.id, episode.id, added.canvas.revision, [
      { type: 'duplicateAsAbBranch', nodeId: 'vid' },
    ]);
    const orig = dup.canvas.nodes.find((n) => n.id === 'vid')!;
    const clone = dup.canvas.nodes.find((n) => n.kind === 'Video' && n.id !== 'vid')!;
    expect(orig.abBranchLabel).toBe('A');
    expect(clone).toBeDefined();
    expect(clone.abBranchLabel).toBe('B');
    expect(clone.position).toEqual({ x: 340, y: 400 });
    expect(clone.prompt).toBe('rainy street');
    expect(clone.stylePresets).toEqual({ style: 'anime' });

    const cloneIncoming = dup.canvas.edges
      .filter((e) => e.toNodeId === clone.id)
      .map((e) => `${e.fromNodeId}:${e.fromChannel}->${e.toChannel}`)
      .sort();
    expect(cloneIncoming).toEqual(['img:Image->Image', 'txt:Text->Text']);
    expect(dup.canvas.edges.filter((e) => e.fromNodeId === clone.id)).toEqual([]);

    // Custom branchLabel preserves existing original label 'A'
    const dupC = await store.mutateCanvas(s.series.id, episode.id, dup.canvas.revision, [
      { type: 'duplicateAsAbBranch', nodeId: 'vid', branchLabel: 'C' },
    ]);
    expect(dupC.canvas.nodes.find((n) => n.id === 'vid')?.abBranchLabel).toBe('A');
    expect(dupC.canvas.nodes.some((n) => n.abBranchLabel === 'C')).toBe(true);
  });
});

describe('Slice 5: CanvasHistoryStack', () => {
  const makeDoc = (label: string): CanvasDocument => ({
    schemaVersion: 1,
    id: 'main',
    seriesId: 's1',
    episodeId: 'ep1',
    revision: `rev-${label}`,
    nodes: [
      {
        id: 'n1',
        kind: 'Text',
        title: label,
        position: { x: 0, y: 0 },
        prompt: label,
        takes: [],
        status: 'idle',
        stale: false,
      },
    ],
    edges: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
  });

  it('supports push/undo/redo with deep cloning, redo reset on push, independent keys, and clear', () => {
    const stack = new CanvasHistoryStack();
    const key = 's1:ep1:main';
    expect(stack.canUndo(key)).toBe(false);
    expect(stack.canRedo(key)).toBe(false);
    expect(stack.undo(key, makeDoc('cur'))).toBeNull();
    expect(stack.redo(key, makeDoc('cur'))).toBeNull();

    const d1 = makeDoc('v1');
    stack.push(key, d1);
    // Mutating caller object must not affect stored snapshot
    d1.nodes[0].title = 'mutated-v1';

    const d2 = makeDoc('v2');
    stack.push(key, d2);
    expect(stack.canUndo(key)).toBe(true);
    expect(stack.canRedo(key)).toBe(false);
    expect(stack.canUndo('other-key')).toBe(false);

    const undone1 = stack.undo(key, makeDoc('v3'))!;
    expect(undone1.nodes[0].title).toBe('v2');
    undone1.nodes[0].title = 'mutated-undone';
    expect(stack.canRedo(key)).toBe(true);

    const undone2 = stack.undo(key, makeDoc('v2-cur'))!;
    expect(undone2.nodes[0].title).toBe('v1');
    expect(stack.canUndo(key)).toBe(false);

    const redone1 = stack.redo(key, makeDoc('v1-cur'))!;
    expect(redone1.nodes[0].title).toBe('v2-cur');

    // Pushing clears redo stack
    stack.push(key, makeDoc('v2-branch'));
    expect(stack.canRedo(key)).toBe(false);

    stack.clear(key);
    expect(stack.canUndo(key)).toBe(false);
    expect(stack.canRedo(key)).toBe(false);
  });

  it('caps history depth at 50 entries', () => {
    const stack = new CanvasHistoryStack();
    const key = 'cap';
    for (let i = 1; i <= 60; i++) {
      stack.push(key, makeDoc(`v${i}`));
    }
    const popped: string[] = [];
    let cur = makeDoc('current');
    while (stack.canUndo(key)) {
      const prev = stack.undo(key, cur)!;
      popped.push(prev.nodes[0].title);
      cur = prev;
    }
    expect(popped).toHaveLength(50);
    expect(popped[0]).toBe('v60');
    expect(popped[49]).toBe('v11');
  });
});

describe('Slice 6: workflow templates', () => {
  it('lists built-in and custom templates and ignores missing or invalid files', async () => {
    const { root } = makeEnv();
    const resourcesDir = join(root, 'resources');
    const seriesRoot = join(root, 'series');

    // Missing directories return []
    expect(await listWorkflowTemplates(resourcesDir, seriesRoot)).toEqual([]);

    const builtInDir = join(resourcesDir, 'templates', 'workflows');
    const customDir = join(seriesRoot, 'library', 'templates');
    mkdirSync(builtInDir, { recursive: true });
    mkdirSync(customDir, { recursive: true });

    writeFileSync(
      join(builtInDir, 'a-short.json'),
      JSON.stringify({
        id: 'short-drama',
        name: '短剧模板',
        description: '竖屏标准流',
        category: '短剧',
        aspectRatio: '9:16',
        nodes: [{ id: 's1', kind: 'Script', title: '剧本', position: { x: 0, y: 0 } }],
        edges: [],
      }),
    );
    writeFileSync(join(builtInDir, 'broken.json'), '{not-valid-json');
    writeFileSync(join(builtInDir, 'readme.txt'), 'ignore');

    writeFileSync(
      join(customDir, 'b-custom.json'),
      JSON.stringify({
        id: 'my-tpl',
        name: '自定义流',
        description: '测试',
        category: '自定义',
        nodes: [
          { id: 't1', kind: 'Text', title: '提示词', position: { x: 10, y: 20 } },
          { id: 'i1', kind: 'Image', title: '画面', position: { x: 300, y: 20 } },
        ],
        edges: [{ fromNodeId: 't1', fromChannel: 'Text', toNodeId: 'i1', toChannel: 'Text' }],
      }),
    );
    writeFileSync(join(customDir, 'bad-schema.json'), JSON.stringify({ id: '', nodes: 'nope' }));

    const list = await listWorkflowTemplates(resourcesDir, seriesRoot);
    expect(list.map((t) => ({ id: t.id, builtIn: t.builtIn }))).toEqual([
      { id: 'short-drama', builtIn: true },
      { id: 'my-tpl', builtIn: false },
    ]);
  });

  it('saves a canvas as a reusable custom template stripping runtime/takes and applies twice without ID collision', async () => {
    const { root, store } = makeEnv();
    const s = await store.createSeries({ name: 'TplSeries' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    const built = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      {
        type: 'addNode',
        node: { id: 'txt', kind: 'Text', title: '剧本', prompt: 'hello', position: { x: 0, y: 0 } },
      },
      {
        type: 'addNode',
        node: { id: 'img', kind: 'Image', title: '关键帧', position: { x: 200, y: 50 }, outputPath: 'old.png' },
      },
      { type: 'groupNodes', nodeIds: ['txt', 'img'], title: '组', frameId: 'grp' },
      { type: 'addEdge', edge: { fromNodeId: 'txt', fromChannel: 'Text', toNodeId: 'img', toChannel: 'Text' } },
    ]);

    const saved = await saveCanvasAsTemplate(s.index.rootPath, built.canvas, {
      name: '我的模板',
      description: 'desc',
      category: '漫剧',
    });
    expect(saved.builtIn).toBe(false);
    expect(saved.name).toBe('我的模板');
    expect(saved.category).toBe('漫剧');
    expect(saved.nodes.find((n) => n.id === 'img')?.outputPath).toBeUndefined();
    expect(saved.nodes.find((n) => n.id === 'img')?.status).toBeUndefined();
    expect(existsSync(join(s.index.rootPath, 'library', 'templates', `${saved.id}.json`))).toBe(true);

    const listed = await listWorkflowTemplates(join(root, 'empty-res'), s.index.rootPath);
    expect(listed.map((t) => t.id)).toEqual([saved.id]);

    // Apply twice with different offsets onto a fresh episode — zero ID collision, edges & groupId remapped
    const ep2 = await store.createEpisode(s.series.id, 'EP02');
    const ops1 = buildTemplateApplyOps(saved, { x: 100, y: 100 });
    const ops2 = buildTemplateApplyOps(saved, { x: 600, y: 100 });
    const after1 = await store.mutateCanvas(s.series.id, ep2.episode.id, ep2.canvas.revision, ops1);
    const after2 = await store.mutateCanvas(s.series.id, ep2.episode.id, after1.canvas.revision, ops2);

    expect(after2.canvas.nodes).toHaveLength(6);
    expect(new Set(after2.canvas.nodes.map((n) => n.id)).size).toBe(6);
    expect(after2.canvas.edges).toHaveLength(2);
    // Every groupId points to a newly created Frame node (not the original 'grp')
    const frameIds = new Set(after2.canvas.nodes.filter((n) => n.kind === 'Frame').map((n) => n.id));
    expect(frameIds.has('grp')).toBe(false);
    for (const member of after2.canvas.nodes.filter((n) => n.kind !== 'Frame')) {
      expect(frameIds.has(member.groupId!)).toBe(true);
    }
    // Offset applied
    const txtNodes = after2.canvas.nodes.filter((n) => n.kind === 'Text').sort((a, b) => a.position.x - b.position.x);
    expect(txtNodes.map((n) => n.position)).toEqual([
      { x: 100, y: 100 },
      { x: 600, y: 100 },
    ]);
  });
});

describe('Slice 7: cross-episode shared-asset usage tracker', () => {
  it('finds usages across episodes and sub-canvases covering outputPath, video fields, takes, and stage3d snapshot', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'AssetUsage' });
    const ep1 = await store.createEpisode(s.series.id, '第一集');
    const ep2 = await store.createEpisode(s.series.id, '第二集');
    const sub = await store.createCanvas(s.series.id, ep2.episode.id, '备用画布');
    const ep3 = await store.createEpisode(s.series.id, '已删除集');

    const target = 'library/scenes/office.png';

    // EP1 main: referenced twice in same video node (refImages + firstFrame) -> 1 usage; and unrelated node -> 0
    await store.mutateCanvas(s.series.id, ep1.episode.id, ep1.canvas.revision, [
      {
        type: 'addNode',
        node: {
          id: 'ep1-v1',
          kind: 'Video',
          title: '办公室镜头',
          video: {
            mode: 'Ref2va',
            refImages: [target],
            refAudios: [],
            firstFrame: target,
            nativeAudio: true,
            steps: 4,
            seed: 1,
            fps: 24,
            lengthFrames: 96,
            width: 1280,
            height: 720,
          },
        },
      },
      { type: 'addNode', node: { id: 'ep1-other', kind: 'Image', title: '无关', outputPath: 'library/scenes/other.png' } },
    ]);

    // EP2 main: Stage3D snapshot + Image take
    await store.mutateCanvas(s.series.id, ep2.episode.id, ep2.canvas.revision, [
      {
        type: 'addNode',
        node: {
          id: 'ep2-s3d',
          kind: 'Stage3D',
          title: '3D 预览',
          stage3d: { sceneId: 'sc1', snapshotPath: target },
        },
      },
      {
        type: 'addNode',
        node: {
          id: 'ep2-img',
          kind: 'Image',
          title: '历史版本',
          takes: [
            {
              takeId: 'tk1',
              providerId: 'fal',
              modelId: 'm',
              prompt: 'p',
              inputFingerprint: 'fp',
              outputAssets: [target],
              outputDigest: 'd',
              durationMs: 100,
              costUsd: 0,
              computeUnits: 0,
              tags: [],
              origin: 'Online',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          ],
        },
      },
    ]);

    // EP2 sub-canvas: outputPath
    await store.mutateCanvas(
      s.series.id,
      ep2.episode.id,
      sub.canvas.revision,
      [{ type: 'addNode', node: { id: 'ep2-sub-img', kind: 'Image', title: '子画布图', outputPath: target } }],
      sub.summary.id,
    );

    // EP3 trashed: should not be reported
    await store.mutateCanvas(s.series.id, ep3.episode.id, ep3.canvas.revision, [
      { type: 'addNode', node: { id: 'ep3-img', kind: 'Image', title: '回收站图', outputPath: target } },
    ]);
    await store.trashEpisode(s.series.id, ep3.episode.id);

    const usages = await store.findAssetUsages(s.series.id, 'library\\scenes\\office.png');
    expect(usages).toEqual([
      { episodeId: ep1.episode.id, episodeTitle: '第一集', canvasId: 'main', nodeId: 'ep1-v1', nodeTitle: '办公室镜头' },
      { episodeId: ep2.episode.id, episodeTitle: '第二集', canvasId: 'main', nodeId: 'ep2-s3d', nodeTitle: '3D 预览' },
      { episodeId: ep2.episode.id, episodeTitle: '第二集', canvasId: 'main', nodeId: 'ep2-img', nodeTitle: '历史版本' },
      {
        episodeId: ep2.episode.id,
        episodeTitle: '第二集',
        canvasId: sub.summary.id,
        nodeId: 'ep2-sub-img',
        nodeTitle: '子画布图',
      },
    ]);
  });
});

describe('多画布的镜头顺序和文件保护', () => {
  it('保留主画布，并独立保存子画布的故事板顺序与镜号', async () => {
    const { store } = makeEnv();
    const {
      series: { id: sid },
    } = await store.createSeries({ name: '镜头顺序' });
    const {
      episode: { id: eid },
      canvas,
    } = await store.createEpisode(sid, '单集');
    await store.mutateCanvas(sid, eid, canvas.revision, [
      { type: 'addNode', node: { id: 'main-v', kind: 'Video', title: '主镜头' } },
    ]);
    const { canvas: sub } = await store.createCanvas(sid, eid, '草稿');
    const edited = await store.mutateCanvas(
      sid,
      eid,
      sub.revision,
      [
        { type: 'addNode', node: { id: 'one', kind: 'Video', title: '一' } },
        { type: 'addNode', node: { id: 'two', kind: 'Video', title: '二' } },
        { type: 'reorderStoryboard', nodeIds: ['two', 'one'] },
      ],
      sub.id,
    );
    expect(edited.episode.storyboardOrder).toEqual(['main-v']);
    const saved = await store.getCanvas(sid, eid, sub.id);
    expect(saved.nodes.map((n) => n.shotMeta?.shotIndex)).toEqual([2, 1]);
    await expect(store.deleteCanvas(sid, eid, 'main')).rejects.toThrow('主画布');
    expect((await store.getCanvas(sid, eid)).nodes[0].id).toBe('main-v');
  });
});

it('跨系列移动同步每张画布、共享素材冲突、片场快照与音效', async () => {
  const { store } = makeEnv();
  const src = await store.createSeries({ name: '起点' });
  const dest = await store.createSeries({ name: '终点' });
  const sid = src.series.id;
  const {
    episode: { id: eid },
  } = await store.createEpisode(sid, '试拍');
  const { canvas } = await store.createCanvas(sid, eid, '分镜二');
  const scene = 'library/scenes/still.png';
  const sfx = 'library/voices/rain.wav';
  for (const d of [src, dest]) {
    writeFileSync(join(d.index.rootPath, scene), d.series.name);
    writeFileSync(join(d.index.rootPath, sfx), d.series.name);
  }
  await store.updateEpisodeMaster(sid, eid, { sfxPath: sfx });
  const setDialogue = (path: string | null, revision = canvas.revision) =>
    store.mutateCanvas(sid, eid, revision, [{ type: 'setDialogueTrack', path }], canvas.id);
  await expect(setDialogue('../outside.wav')).rejects.toThrow('相对路径');
  await expect(setDialogue(scene)).rejects.toThrow('音频');
  const active = (await setDialogue(sfx)).canvas;
  expect(active.revision).not.toBe(canvas.revision);
  expect((await store.getCanvas(sid, eid)).dialoguePath).toBeUndefined();
  expect((await store.findAssetUsages(sid, sfx))[0]?.canvasId).toBe(canvas.id);
  const cleared = (await setDialogue(null, active.revision)).canvas;
  expect(cleared.dialoguePath).toBeUndefined();
  expect(cleared.revision).toBe(computeCanvasRevision({ ...active, dialoguePath: undefined }));
  expect(cleared.revision).not.toBe(active.revision);
  await store.mutateCanvas(
    sid,
    eid,
    cleared.revision,
    [
      { type: 'setDialogueTrack', path: sfx },
      {
        type: 'addNode',
        node: { kind: 'Stage3D', title: '机位', stage3d: { sceneId: 'scene', snapshotPath: scene } },
      },
      { type: 'addNode', node: { kind: 'Video', title: '镜头' } },
    ],
    canvas.id,
  );
  const result = await store.moveEpisode({ fromSeriesId: sid, episodeId: eid, toSeriesId: dest.series.id });
  const moved = await store.getCanvas(dest.series.id, eid, canvas.id);
  expect(moved.seriesId).toBe(dest.series.id);
  expect(result.copiedLibraryFiles).toBe(2);
  expect(moved.dialoguePath).toBe(result.episode.master.sfxPath);
  for (const path of [moved.nodes[0].stage3d?.snapshotPath, result.episode.master.sfxPath]) {
    expect(readFileSync(join(dest.index.rootPath, path!), 'utf8')).toBe('起点');
  }
  expect((await store.getSeriesDetail(dest.series.id)).series.episodes[0].shotCount).toBe(1);
});

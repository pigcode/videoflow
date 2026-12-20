import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import { createMediaUrl } from '@shared/ids';
import { VideoFlowDb } from '../src/main/db';
import { parseByteRange, resolveMediaFilePath } from '../src/main/protocol/media-path';
import { exportSeriesZip, importOpenTvProject } from '../src/main/studio/import-export';
import {
  CanvasRevisionConflictError,
  StudioStore,
  computeCanvasRevision,
  hasCycle,
  isConnectionAllowed,
  resolveAssetAbsPath,
  propagateStale,
} from '../src/main/studio/store';

const tempDirs: string[] = [];
const openDbs: VideoFlowDb[] = [];

function makeEnv(): { root: string; db: VideoFlowDb; store: StudioStore } {
  const root = mkdtempSync(join(tmpdir(), 'videoflow-store-test-'));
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

describe('StudioStore & protocol helpers', () => {
  it('handles Series -> Episode CRUD, link/relocate, and missing status detection', async () => {
    const { root, store } = makeEnv();
    const created = await store.createSeries({
      name: '都市短剧测试',
      aspectRatio: '16:9',
      parentDir: join(root, 'my-series'),
    });
    expect(created.series.name).toBe('都市短剧测试');
    expect(existsSync(join(created.index.rootPath, 'series.json'))).toBe(true);
    expect(existsSync(join(created.index.rootPath, 'series-bible.md'))).toBe(true);

    const { episode, canvas } = await store.createEpisode(created.series.id, 'EP01 试拍');
    expect(episode.title).toBe('EP01 试拍');
    expect(canvas.nodes).toHaveLength(0);

    // Move directory manually and check missing -> relocate
    const movedDir = join(root, 'moved-series-dir');
    const fs = await import('node:fs/promises');
    await fs.rename(created.index.rootPath, movedDir);
    const refreshed = store.refreshSeriesStatuses();
    expect(refreshed.find((r) => r.seriesId === created.series.id)?.status).toBe('missing');

    const relocated = await store.relocateSeries(created.series.id, movedDir);
    expect(relocated.index.rootPath).toBe(movedDir);
    expect(relocated.index.status).toBe('ok');

    // Link existing directory into fresh DB/store
    const db2 = new VideoFlowDb(join(root, 'db2.db'));
    openDbs.push(db2);
    const store2 = new StudioStore(db2);
    const linked = await store2.linkSeries(movedDir);
    expect(linked.series.id).toBe(created.series.id);
    expect(linked.series.episodes).toHaveLength(1);
  });

  it('computes deterministic SHA-256 canvas revision excluding transient fields and enforces conflict error', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'Rev测试' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      {
        type: 'addNode',
        node: { kind: 'Video', title: '镜 1', prompt: '全景' },
      },
    ]);
    const rev1 = added.canvas.revision;

    // Transient field change must NOT change revision
    const cloned = structuredClone(added.canvas);
    cloned.nodes[0].status = 'running';
    cloned.nodes[0].staleReason = 'tmp';
    expect(computeCanvasRevision(cloned)).toBe(rev1);

    // Stale expectedRevision must throw CanvasRevisionConflictError
    await expect(
      store.mutateCanvas(s.series.id, episode.id, 'bad-stale-rev', [
        { type: 'addNode', node: { kind: 'Text', title: '冲突节点' } },
      ]),
    ).rejects.toBeInstanceOf(CanvasRevisionConflictError);

    // Valid mutation advances revision
    const updated = await store.mutateCanvas(s.series.id, episode.id, rev1, [
      {
        type: 'updateNode',
        nodeId: added.canvas.nodes[0].id,
        patch: { prompt: '全景-修改' },
      },
    ]);
    expect(updated.canvas.revision).not.toBe(rev1);
  });

  it('enforces DAG port types, rejects cycles, and propagates stale downstream', async () => {
    expect(isConnectionAllowed('Image', 'Image', 'Image', 'Video')).toBe(true);
    expect(isConnectionAllowed('Audio', 'Image', 'Audio', 'Video')).toBe(false);
    expect(
      hasCycle([
        { id: 'e1', fromNodeId: 'a', fromChannel: 'Image', toNodeId: 'b', toChannel: 'Image' },
        { id: 'e2', fromNodeId: 'b', fromChannel: 'Image', toNodeId: 'c', toChannel: 'Image' },
      ], { id: 'e3', fromNodeId: 'c', fromChannel: 'Image', toNodeId: 'a', toChannel: 'Image' }),
    ).toBe(true);

    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'DAG测试' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    const res = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { id: 'n_img', kind: 'Image', title: '关键帧' } },
      { type: 'addNode', node: { id: 'n_vid', kind: 'Video', title: '视频镜' } },
      { type: 'addNode', node: { id: 'n_ed', kind: 'Editor', title: '剪辑' } },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'n_img', fromChannel: 'Image', toNodeId: 'n_vid', toChannel: 'Image' },
      },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'n_vid', fromChannel: 'Video', toNodeId: 'n_ed', toChannel: 'Video' },
      },
    ]);

    const marked = propagateStale(res.canvas, ['n_img'], '关键帧更新');
    expect(marked).toEqual(['n_vid', 'n_ed']);
    expect(res.canvas.nodes.find((n) => n.id === 'n_vid')?.stale).toBe(true);
    expect(res.canvas.nodes.find((n) => n.id === 'n_ed')?.stale).toBe(true);

    // Cycle rejected in mutateCanvas
    await expect(
      store.mutateCanvas(s.series.id, episode.id, res.canvas.revision, [
        {
          type: 'addEdge',
          edge: { fromNodeId: 'n_ed', fromChannel: 'Video', toNodeId: 'n_vid', toChannel: 'Video' },
        },
      ]),
    ).rejects.toThrow();
  });

  it('imports flat x4 batch and structured profile.json character folder stripping absolute paths, plus archive/restore and zip privacy', async () => {
    const { root, store } = makeEnv();
    const s = await store.createSeries({ name: '选角导入测试' });

    // 1. Flat x4 folder
    const flatDir = join(root, 'flow_x4');
    mkdirSync(flatDir, { recursive: true });
    for (let i = 1; i <= 4; i += 1) {
      writeFileSync(join(flatDir, `cand_${i}.png`), Buffer.from(`fake-png-${i}`));
    }
    const flatRes = await store.importFolderToBatch(s.series.id, flatDir, '第一批四选一');
    expect(flatRes.batch.items).toHaveLength(4);
    expect(flatRes.importedEntities).toHaveLength(0);

    // Star & archive / restore
    await store.toggleBatchItemStar(s.series.id, flatRes.batch.id, flatRes.batch.items[0].id, true);
    await store.setCastBatchStatus(s.series.id, flatRes.batch.id, 'archived');
    let batches = await store.listCastBatches(s.series.id);
    expect(batches.find((b) => b.id === flatRes.batch.id)?.status).toBe('archived');
    expect(batches.find((b) => b.id === flatRes.batch.id)?.items[0].starred).toBe(true);

    await store.setCastBatchStatus(s.series.id, flatRes.batch.id, 'active');
    batches = await store.listCastBatches(s.series.id);
    expect(batches.find((b) => b.id === flatRes.batch.id)?.status).toBe('active');

    // 2. Structured profile.json folder with absolute path fields
    const charDir = join(root, 'cast_import', '01_demo');
    mkdirSync(charDir, { recursive: true });
    writeFileSync(join(charDir, 'hero.png'), Buffer.from('hero-image-bytes'));
    writeFileSync(join(charDir, 'voice.wav'), Buffer.from('RIFFxxxxWAVEfmt '));
    writeFileSync(
      join(charDir, 'profile.json'),
      JSON.stringify({
        name: '老孙',
        role: '主角',
        hero_locked: join(charDir, 'hero.png'),
        voice_ref: join(charDir, 'voice.wav'),
        prompt_anchor: '中年男程序员，黑框眼镜',
      }),
    );
    const charRes = await store.importFolderToBatch(s.series.id, charDir, '老孙导入');
    expect(charRes.importedEntities).toHaveLength(1);
    const entity = charRes.importedEntities[0];
    expect(entity.name).toBe('老孙');
    expect(entity.images[0]?.assetPath.startsWith('/')).toBe(false);
    expect(entity.voiceAnchors[0]?.assetPath.startsWith('/')).toBe(false);

    // Export .videoflow.zip and verify no absolute paths or sessions/ leaked
    mkdirSync(join(s.index.rootPath, 'sessions'), { recursive: true });
    writeFileSync(join(s.index.rootPath, 'sessions', 'secret.json'), '{"secret":"no"}');
    const outZip = join(root, 'export.videoflow.zip');
    const zipInfo = await exportSeriesZip(s.index.rootPath, outZip);
    expect(zipInfo.fileCount).toBeGreaterThan(0);
    const entries = unzipSync(readFileSync(outZip));
    expect(Object.keys(entries).some((k) => k.startsWith('sessions/'))).toBe(false);
    const entitiesJson = Buffer.from(entries['library/entities.json']).toString('utf8');
    expect(entitiesJson).not.toContain(root);
    const seriesJson = Buffer.from(entries['series.json']).toString('utf8');
    expect(seriesJson).not.toContain('"rootDir"');
    expect(seriesJson).not.toContain('"rootPath"');
  });

  it('imports OpenTV project read-only and recycles takes to library/broll/', async () => {
    const { root, store } = makeEnv();
    const s = await store.createSeries({ name: 'OpenTV导入' });

    const otvDir = join(root, 'opentv-fixture');
    mkdirSync(join(otvDir, 'canvases'), { recursive: true });
    mkdirSync(join(otvDir, 'assets'), { recursive: true });
    writeFileSync(join(otvDir, 'assets', 'shot1.mp4'), Buffer.alloc(128, 7));
    writeFileSync(
      join(otvDir, 'project.json'),
      JSON.stringify({
        name: '测试工程',
        activeCanvasId: 'c1',
        canvases: [{ id: 'c1', file: 'canvases/c1.canvas.json' }],
      }),
    );
    writeFileSync(
      join(otvDir, 'canvases', 'c1.canvas.json'),
      JSON.stringify({
        nodes: [
          {
            id: 'node-1',
            type: 'video',
            position: { x: 100, y: 200 },
            data: {
              label: '开场镜',
              nodeType: 'video',
              prompt: '城市夜景',
              outputAssets: [{ relativePath: 'assets/shot1.mp4', kind: 'video', name: 'shot1.mp4' }],
            },
          },
        ],
      }),
    );

    const imported = await importOpenTvProject(store, s.series.id, otvDir);
    expect(imported.importedNodes).toBe(1);
    expect(imported.copiedAssets).toBe(1);
    // Source untouched
    expect(existsSync(join(otvDir, 'assets', 'shot1.mp4'))).toBe(true);

    const canvas = await store.getCanvas(s.series.id, imported.episode.id);
    const node = canvas.nodes[0];
    expect(node.takes).toHaveLength(1);
    const recycled = await store.recycleTakeToBroll(
      s.series.id,
      imported.episode.id,
      node.id,
      node.takes[0].takeId,
      '夜景空镜',
    );
    expect(recycled.brollAssetPath.startsWith('library/broll/')).toBe(true);
    expect(existsSync(join(s.index.rootPath, recycled.brollAssetPath))).toBe(true);
  });

  it('rejects path traversal and symlink escapes in resolveMediaFilePath and parses Range headers', async () => {
    const { root, store } = makeEnv();
    const s = await store.createSeries({ name: '协议安全' });
    const outsideFile = join(root, 'outside-secret.txt');
    writeFileSync(outsideFile, 'top-secret');
    const insideFile = join(s.index.rootPath, 'library', 'ok.png');
    mkdirSync(join(s.index.rootPath, 'library'), { recursive: true });
    writeFileSync(insideFile, '0123456789abcdef');
    const evilLink = join(s.index.rootPath, 'library', 'escape.txt');
    symlinkSync(outsideFile, evilLink);

    const lookup = (id: string) => (id === s.series.id ? s.index.rootPath : null);

    const ok = resolveMediaFilePath(createMediaUrl(s.series.id, 'library/ok.png'), lookup);
    expect('filePath' in ok && ok.mimeType === 'image/png' && ok.size === 16).toBe(true);

    const trav = resolveMediaFilePath(
      `videoflow-media://series/${s.series.id}/library/%2e%2e/outside-secret.txt`,
      lookup,
    );
    expect('errorStatus' in trav && trav.errorStatus === 403).toBe(true);

    const doubleTrav = resolveMediaFilePath(
      `videoflow-media://series/${s.series.id}/library/%2e%2e/%2e%2e/outside-secret.txt`,
      lookup,
    );
    expect('errorStatus' in doubleTrav && doubleTrav.errorStatus === 403).toBe(true);

    const sym = resolveMediaFilePath(createMediaUrl(s.series.id, 'library/escape.txt'), lookup);
    expect('errorStatus' in sym && sym.errorStatus === 403).toBe(true);

    const badHost = resolveMediaFilePath(`videoflow-media://evil/${s.series.id}/library/ok.png`, lookup);
    expect('errorStatus' in badHost && badHost.errorStatus === 400).toBe(true);

    expect(parseByteRange(null, 100)).toBe('none');
    expect(parseByteRange('bytes=0-15', 100)).toEqual({ start: 0, end: 15 });
    expect(parseByteRange('bytes=90-', 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
    expect(parseByteRange('bytes=150-200', 100)).toBe('invalid');
    expect(parseByteRange('bytes=-', 100)).toBe('invalid');
  });

  it('does not propagate stale when updating only node position or runtime status', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'PositionNoStale' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    const setup = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { id: 'img_1', kind: 'Image', title: '关键帧' } },
      { type: 'addNode', node: { id: 'vid_1', kind: 'Video', title: '镜 1' } },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'img_1', fromChannel: 'Image', toNodeId: 'vid_1', toChannel: 'Image' },
      },
    ]);

    const moved = await store.mutateCanvas(s.series.id, episode.id, setup.canvas.revision, [
      {
        type: 'updateNode',
        nodeId: 'img_1',
        patch: { position: { x: 420, y: 180 }, status: 'completed' },
      },
    ]);
    expect(moved.staleMarkedIds).toEqual([]);
    expect(moved.canvas.nodes.find((n) => n.id === 'vid_1')?.stale).toBe(false);

    const edited = await store.mutateCanvas(s.series.id, episode.id, moved.canvas.revision, [
      {
        type: 'updateNode',
        nodeId: 'img_1',
        patch: { prompt: '语义变更' },
      },
    ]);
    expect(edited.staleMarkedIds).toEqual(['vid_1']);
    expect(edited.canvas.nodes.find((n) => n.id === 'vid_1')?.stale).toBe(true);
  });

  it('supports ColabPlugin & Frame channels; plugin edit propagates stale while frame resize does not', async () => {
    expect(isConnectionAllowed('Image', 'Image', 'ColabPlugin', 'Video')).toBe(true);
    expect(isConnectionAllowed('Video', 'Video', 'Video', 'ColabPlugin')).toBe(true);
    expect(isConnectionAllowed('Text', 'Text', 'Frame', 'Video')).toBe(false);

    const { store } = makeEnv();
    const s = await store.createSeries({ name: 'PluginFrameTest' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');

    const setup = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { id: 'frm_1', kind: 'Frame', title: '1. 分组' } },
      { type: 'addNode', node: { id: 'plg_1', kind: 'ColabPlugin', title: 'Colab' } },
      { type: 'addNode', node: { id: 'vid_1', kind: 'Video', title: '镜 1' } },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'plg_1', fromChannel: 'Video', toNodeId: 'vid_1', toChannel: 'Video' },
      },
    ]);

    const resized = await store.mutateCanvas(s.series.id, episode.id, setup.canvas.revision, [
      { type: 'updateNode', nodeId: 'frm_1', patch: { frame: { width: 900, height: 480 } } },
    ]);
    expect(resized.staleMarkedIds).toEqual([]);

    const plgUpdated = await store.mutateCanvas(s.series.id, episode.id, resized.canvas.revision, [
      {
        type: 'updateNode',
        nodeId: 'plg_1',
        patch: {
          plugin: {
            mode: 'script',
            sessionName: 'vf-l4',
            gpu: 'L4',
            highMem: false,
            remotePort: 8188,
            inlineScript: 'print(1)',
            keepRuntime: false,
          },
        },
      },
    ]);
    expect(plgUpdated.staleMarkedIds).toEqual(['vid_1']);
  });

  it('lazily creates idempotent inbox series without changing SQLite schema', async () => {
    const { db, store } = makeEnv();
    const folder = await store.createSeries({ name: '正式系列' });
    expect(db.getStatus().userVersion).toBe(1);
    expect(db.getStatus().tableCount).toBe(10);

    const inbox1 = await store.ensureInboxSeries();
    const inbox2 = await store.ensureInboxSeries();
    expect(inbox1.series.id).toBe(inbox2.series.id);
    expect(inbox1.index.isInbox).toBe(true);
    expect(inbox1.index.rootPath.endsWith('/_inbox')).toBe(true);

    const rows = store.refreshSeriesStatuses();
    expect(rows.find((r) => r.seriesId === inbox1.series.id)?.isInbox).toBe(true);
    expect(rows.find((r) => r.seriesId === folder.series.id)?.isInbox).toBe(false);
    expect(db.getStatus().userVersion).toBe(1);
    expect(db.getStatus().tableCount).toBe(10);
  });

  it('moves episodes across folders with library dedup, collision rename, DB reassignment, and active guards', async () => {
    const { db, store } = makeEnv();
    const inbox = await store.ensureInboxSeries();
    const dest = await store.createSeries({ name: '目标文件夹' });
    const entDoc = await store.mutateEntity(inbox.series.id, {
      type: 'upsert',
      entity: { kind: 'Character', name: '源角色' },
    });
    const srcEntityId = entDoc.entities[0].id;
    const destEntDoc = await store.mutateEntity(dest.series.id, {
      type: 'upsert',
      entity: { kind: 'Character', name: '目标角色' },
    });
    const destEntityId = destEntDoc.entities[0].id;

    // Seed shared files: one identical, one colliding with different bytes, one unique
    const sameBytes = Buffer.from('identical-image-bytes');
    const srcCollideBytes = Buffer.from('source-colliding-bytes');
    const destCollideBytes = Buffer.from('destination-colliding-bytes');
    const uniqueBytes = Buffer.from('unique-audio-bytes');

    mkdirSync(join(inbox.index.rootPath, 'library', 'scenes'), { recursive: true });
    mkdirSync(join(inbox.index.rootPath, 'library', 'voices'), { recursive: true });
    mkdirSync(join(dest.index.rootPath, 'library', 'scenes'), { recursive: true });

    writeFileSync(join(inbox.index.rootPath, 'library', 'scenes', 'same.png'), sameBytes);
    writeFileSync(join(dest.index.rootPath, 'library', 'scenes', 'same.png'), sameBytes);
    writeFileSync(join(inbox.index.rootPath, 'library', 'scenes', 'conflict.png'), srcCollideBytes);
    writeFileSync(join(dest.index.rootPath, 'library', 'scenes', 'conflict.png'), destCollideBytes);
    writeFileSync(join(inbox.index.rootPath, 'library', 'voices', 'voice.wav'), uniqueBytes);

    const { episode, canvas } = await store.createEpisode(inbox.series.id, '试拍集');
    await store.mutateCanvas(inbox.series.id, episode.id, canvas.revision, [
      {
        type: 'addNode',
        node: {
          id: 'vid_1',
          kind: 'Video',
          title: '镜 1',
          entityIds: [srcEntityId, destEntityId],
          video: {
            mode: 'Ref2va',
            refImages: ['library/scenes/same.png', 'library/scenes/conflict.png'],
            refAudios: ['library/voices/voice.wav'],
            firstFrame: 'library/scenes/conflict.png',
            lastFrame: null,
            nativeAudio: true,
            steps: 4,
            seed: 42,
            fps: 24,
            lengthFrames: 96,
            width: 960,
            height: 540,
          },
        },
      },
    ]);

    const now = Date.now();
    db.insertOrder({
      orderId: 'ord-done',
      seriesId: inbox.series.id,
      episodeId: episode.id,
      nodeId: 'vid_1',
      providerId: 'comfy',
      endpointId: null,
      modelId: 'm1',
      remoteTaskId: null,
      inputFingerprint: 'fp-1',
      status: 'Saved',
      steps: 4,
      seed: 42,
      estimatedCu: 0.5,
      estimatedUsd: 0,
      actualUsd: 0,
      errorMessage: null,
      payload: {},
      createdAt: now,
      updatedAt: now,
    });
    db.insertUsage({
      entryId: 'use-1',
      seriesId: inbox.series.id,
      episodeId: episode.id,
      orderId: 'ord-done',
      providerId: 'comfy',
      modelId: 'm1',
      modality: 'video',
      durationMs: 1000,
      estimatedCu: 0.5,
      costUsd: 0,
      createdAt: now,
    });
    db.upsertThread({
      threadId: 'thr-1',
      seriesId: inbox.series.id,
      episodeId: episode.id,
      title: '导演对话',
      instanceId: 'inst-1',
      modelId: null,
      nativeSessionId: null,
      continuationKey: null,
      archived: false,
      createdAt: now,
      updatedAt: now,
    });

    // Guard: active Polling order blocks move
    db.insertOrder({
      orderId: 'ord-active',
      seriesId: inbox.series.id,
      episodeId: episode.id,
      nodeId: 'vid_1',
      providerId: 'comfy',
      endpointId: null,
      modelId: 'm1',
      remoteTaskId: 'rt-1',
      inputFingerprint: 'fp-2',
      status: 'Polling',
      steps: 4,
      seed: 43,
      estimatedCu: 0.5,
      estimatedUsd: 0,
      actualUsd: null,
      errorMessage: null,
      payload: {},
      createdAt: now,
      updatedAt: now,
    });
    await expect(
      store.moveEpisode({ fromSeriesId: inbox.series.id, episodeId: episode.id, toSeriesId: dest.series.id }),
    ).rejects.toThrow('正在执行的生成任务');
    db.updateOrder('ord-active', { status: 'Canceled' });

    // Guard: running director run blocks move
    db.insertRun({
      runId: 'run-active',
      threadId: 'thr-1',
      status: 'running',
      promptText: 'hi',
      turnBinding: {},
      usage: null,
      errorMessage: null,
      startedAt: now,
      finishedAt: null,
    });
    await expect(
      store.moveEpisode({ fromSeriesId: inbox.series.id, episodeId: episode.id, toSeriesId: dest.series.id }),
    ).rejects.toThrow('导演 AI 正在运行');
    db.updateRun('run-active', { status: 'completed', finishedAt: now + 10 });

    const moved = await store.moveEpisode({
      fromSeriesId: inbox.series.id,
      episodeId: episode.id,
      toSeriesId: dest.series.id,
    });
    // Copied conflict (renamed) + unique voice.wav = 2 (same.png deduplicated)
    expect(moved.copiedLibraryFiles).toBe(2);
    expect(moved.episode.seriesId).toBe(dest.series.id);
    expect(existsSync(join(inbox.index.rootPath, 'episodes', episode.id))).toBe(false);
    expect(existsSync(join(dest.index.rootPath, 'episodes', episode.id))).toBe(true);
    expect(existsSync(join(dest.index.rootPath, 'library', 'voices', 'voice.wav'))).toBe(true);
    expect(readFileSync(join(dest.index.rootPath, 'library', 'scenes', 'conflict.png')).equals(destCollideBytes)).toBe(true);

    const movedCanvas = await store.getCanvas(dest.series.id, episode.id);
    const v1 = movedCanvas.nodes.find((n) => n.id === 'vid_1')!;
    expect(v1.video!.refImages[0]).toBe('library/scenes/same.png');
    expect(v1.video!.refImages[1]).toMatch(/^library\/scenes\/conflict-[0-9a-f]{6}\.png$/);
    expect(v1.video!.firstFrame).toBe(v1.video!.refImages[1]);
    expect(v1.entityIds).toEqual([destEntityId]);

    expect((await store.getSeriesDetail(inbox.series.id)).series.episodes).toHaveLength(0);
    expect((await store.getSeriesDetail(dest.series.id)).series.episodes.map((e) => e.id)).toEqual([episode.id]);
    expect(db.listOrders({ seriesId: dest.series.id, episodeId: episode.id })).toHaveLength(2);
    expect(db.getThread('thr-1')?.seriesId).toBe(dest.series.id);
    expect(db.getUsageSummary(dest.series.id).totalEstimatedCu).toBeCloseTo(0.5);
  });

  it('promotes episode assets into series shared library and deduplicates repeats', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: '提升素材' });
    const { episode } = await store.createEpisode(s.series.id, 'EP01');
    const relSrc = `episodes/${episode.id}/assets/keyframes/bg.png`;
    mkdirSync(join(s.index.rootPath, 'episodes', episode.id, 'assets', 'keyframes'), { recursive: true });
    writeFileSync(join(s.index.rootPath, relSrc), Buffer.from('scene-frame-data'));

    const first = await store.promoteAssetToLibrary({
      seriesId: s.series.id,
      relPath: relSrc,
      target: 'scenes',
      label: '办公室背景',
    });
    expect(first.deduplicated).toBe(false);
    expect(first.assetPath.startsWith('library/scenes/')).toBe(true);
    expect(existsSync(join(s.index.rootPath, first.assetPath))).toBe(true);

    const second = await store.promoteAssetToLibrary({
      seriesId: s.series.id,
      relPath: relSrc,
      target: 'scenes',
      label: '办公室背景',
    });
    expect(second.deduplicated).toBe(true);
    expect(second.assetPath).toBe(first.assetPath);
  });
});

it('导出系列只打包作品文件，排除运行目录、回收站、嵌套压缩包和本地凭据字段', async () => {
  const { store, root } = makeEnv();
  const { series, index } = await store.createSeries({ name: '导出边界' });
  const { episode } = await store.createEpisode(series.id, '回收站单集');
  await store.trashEpisode(series.id, episode.id);
  const dir = index.rootPath;
  const { episode: ep } = await store.createEpisode(series.id, '保留单集');
  const meta = join(dir, 'episodes', ep.id, 'assets', 'clips', '.vf-run');
  mkdirSync(meta, { recursive: true });
  writeFileSync(join(meta, 'run.py'), 'private');
  for (const file of ['.env', 'old.videoflow.zip', 'private.json', 'secrets.json', 'videoflow.db']) {
    writeFileSync(join(dir, file), '{}');
  }
  const scene = join(dir, 'episodes', ep.id, 'canvases', 'main.canvas.json');
  const original = JSON.parse(readFileSync(scene, 'utf8'));
  writeFileSync(
    scene,
    JSON.stringify({
      ...original,
      plugin: {
        scriptPath: join(root, 'local.py'),
        inlineScript: 'private',
        remoteOutDir: '/content/vf_out',
        apiKey: 'private',
        nested: { authorization: 'private', access_token: 'private' },
        customWorkflowJson: JSON.stringify({
          '3': {
            class_type: 'TestNode',
            inputs: {
              api_key: 'private',
              filename: join(root, 'private.png'),
              seed: 42,
            },
          },
        }),
        refImages: [join(root, 'private.png'), 'library/scenes/scene.png'],
      },
    }),
  );
  const destination = join(root, 'archive.zip');
  await exportSeriesZip(dir, destination);
  const files = unzipSync(readFileSync(destination));
  expect(
    Object.keys(files).filter((k) => /\.trash|\.vf-run|\.env|\.zip|\.db|private|secrets/.test(k)),
  ).toEqual([]);
  const json = Buffer.from(files[`episodes/${ep.id}/canvases/main.canvas.json`]).toString();
  expect(json).not.toContain('private');
  expect(json).not.toContain(root);
  expect(json).toContain('/content/vf_out');
  const plugin = JSON.parse(json).plugin;
  expect(plugin.refImages).toEqual(['library/scenes/scene.png']);
  expect(JSON.parse(plugin.customWorkflowJson)['3'].inputs).toEqual({ seed: 42 });
  expect(readFileSync(scene, 'utf8')).toContain('private');
});

it('媒体读取和导入均拒绝越出系列的相对路径或软链接', async () => {
  const { store, root } = makeEnv();
  const { series, index } = await store.createSeries({ name: '媒体边界' });
  const outside = join(root, 'other');
  mkdirSync(outside);
  const file = join(outside, 'x.png');
  writeFileSync(file, 'image');
  symlinkSync(outside, join(index.rootPath, 'library', 'external'), 'dir');
  expect(() => resolveAssetAbsPath(index.rootPath, 'library/external/x.png')).toThrow();
  expect(() => resolveAssetAbsPath(index.rootPath, 'library/external/new.png')).toThrow();
  await expect(
    store.importAssetFile(series.id, { sourcePath: file, target: 'cast', entityId: '../external' }),
  ).rejects.toThrow();
});

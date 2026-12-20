import { createServer, type Server } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { dialogueScene, stagePlan, stageView } from '../src/shared/staging';
import { decideReview } from '../src/main/continuity/gate';
import { VideoFlowDb } from '../src/main/db';
import { exportBatchPackage, importBatchOutputs } from '../src/main/orders/batch';
import {
  groupQueueJobs,
  preflightShot,
  resolveNodeInputs,
  suggestDurationFromDialogue,
} from '../src/main/orders/fingerprint';
import { OrderManager, pollTimeoutMs } from '../src/main/orders/manager';
import { ProviderRegistry } from '../src/main/providers/registry';
import { MemorySecretStore } from '../src/main/secrets';
import { StudioStore } from '../src/main/studio/store';

it('Colab 的 H3 任务不会在第 20 分钟丢失轮询，保留显式超时设置', () => {
  const id = 'colab-cli:demo';
  expect(pollTimeoutMs('minimax_h3_fl2va', id)).toBeGreaterThanOrEqual(2 * 60 * 60_000);
  expect(pollTimeoutMs('minimax_h3_ref2va', id, 45_000)).toBe(45_000);
  expect(pollTimeoutMs('minimax_h3_fl2va', 'local')).toBe(20 * 60_000);
  expect(pollTimeoutMs('custom', id)).toBe(20 * 60_000);
});

const tempDirs: string[] = [];
const servers: Server[] = [];
const managers: OrderManager[] = [];
const openDbs: VideoFlowDb[] = [];

async function startMockComfy(opts?: {
  unavailablePolls?: number;
  failMode?: boolean;
  emptyHistory?: boolean;
  missingHistoryReads?: number;
}): Promise<{ url: string; promptCount: () => number; uploadCount: () => number }> {
  let historyCalls = 0;
  let promptCalls = 0;
  let uploadCalls = 0;
  const server = createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method === 'GET' && reqUrl.pathname === '/system_stats') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({ system: { ram_free: 1000 }, devices: [{ vram_free: 33e9, vram_total: 80e9 }] }),
      );
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/queue') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/upload/image') {
      uploadCalls += 1;
      for await (const _chunk of req) {
        // consume multipart body
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ name: `uploaded_${uploadCalls}.png`, subfolder: '' }));
      return;
    }
    if (req.method === 'POST' && reqUrl.pathname === '/prompt') {
      promptCalls += 1;
      let body = '';
      for await (const chunk of req) body += chunk.toString();
      if (opts?.failMode) {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'out of memory CUDA' }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ prompt_id: `pid-${promptCalls}-${body.length}` }));
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname.startsWith('/history/')) {
      if (++historyCalls <= (opts?.unavailablePolls ?? 0)) {
        res.writeHead(503);
        res.end();
        return;
      }
      const pid = decodeURIComponent(reqUrl.pathname.slice('/history/'.length));
      if (opts?.emptyHistory || historyCalls <= (opts?.missingHistoryReads ?? 0)) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({}));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          [pid]: {
            status: { status_str: 'success', completed: true },
            outputs: {
              '10': { videos: [{ filename: `${pid}.mp4`, subfolder: '', type: 'output' }] },
            },
          },
        }),
      );
      return;
    }
    if (req.method === 'GET' && reqUrl.pathname === '/view') {
      res.writeHead(200, { 'content-type': 'video/mp4' });
      res.end(Buffer.alloc(60_000, 1));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('failed to bind');
  return {
    url: `http://127.0.0.1:${addr.port}`,
    promptCount: () => promptCalls,
    uploadCount: () => uploadCalls,
  };
}

function makeEnv() {
  const root = mkdtempSync(join(tmpdir(), 'videoflow-orders-test-'));
  tempDirs.push(root);
  const db = new VideoFlowDb(join(root, 'videoflow.db'));
  openDbs.push(db);
  const store = new StudioStore(db);
  store.setDefaultSeriesRoot(join(root, 'series'));
  const secrets = new MemorySecretStore();
  const providers = new ProviderRegistry(db, secrets);
  const orders = new OrderManager(db, store, providers);
  managers.push(orders);
  return { root, db, store, secrets, providers, orders };
}

afterEach(async () => {
  while (managers.length > 0) managers.pop()!.shutdown();
  while (openDbs.length > 0) openDbs.pop()!.close();
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

it.each([
  [2, 'Saved'],
  [3, 'TimeoutUnknown'],
] as const)('ComfyUI 查询遇到 %i 次 503 后状态为 %s，仅提交一次', async (unavailablePolls, expected) => {
  const { db, store, orders } = makeEnv();
  const comfy = await startMockComfy({ unavailablePolls });
  const {
    series: { id: sid },
  } = await store.createSeries({ name: '衔接队列' });
  const {
    episode: { id: eid },
    canvas,
  } = await store.createEpisode(sid, '入海');
  db.upsertProvider({
    providerId: 'pool',
    kind: 'comfyui',
    label: 'GPU',
    enabled: true,
    secretRef: null,
    updatedAt: 1,
    config: {
      pollIntervalMs: 20,
      endpoints: [{ id: 'colab-cli:demo', label: 'T4', baseUrl: comfy.url, enabled: true, cuPerHour: 2.17 }],
    },
  });
  await store.mutateCanvas(sid, eid, canvas.revision, [
    { type: 'addNode', node: { kind: 'Video', id: 'left', title: '入桥', prompt: '小船入桥' } },
  ]);
  const {
    orderIds: [id],
  } = await orders.runWorkflow(sid, eid, { nodeIds: ['left'] });
  await waitUntil(() => ['Saved', 'Failed', 'TimeoutUnknown'].includes(db.getOrder(id)?.status ?? ''));
  expect(db.getOrder(id)?.status).toBe(expected);
  expect(db.getOrder(id)?.remoteTaskId).toMatch(/^pid-1-/);
  expect(comfy.promptCount()).toBe(1);
});

describe('Orders, preflight, compute-saving & Colab batch', () => {
  it('validates 0-CU preflight, duration suggestion, and model/step grouping', async () => {
    const { store } = makeEnv();
    const s = await store.createSeries({ name: '预检测试' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');
    const kfDir = join(s.index.rootPath, 'episodes', episode.id, 'assets', 'keyframes');
    mkdirSync(kfDir, { recursive: true });
    writeFileSync(join(kfDir, 'a.png'), 'img');

    const bad = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      {
        type: 'addNode',
        node: {
          kind: 'Video',
          title: '越界镜',
          prompt: '<Picture 1> 和 <Picture 2> 对话，<Audio 1>',
          video: {
            mode: 'Ref2va',
            refImages: [`episodes/${episode.id}/assets/keyframes/a.png`],
            refAudios: [],
            firstFrame: null,
            lastFrame: null,
            nativeAudio: true,
            steps: 4,
            seed: 42,
            fps: 24,
            lengthFrames: 192,
            width: 1344,
            height: 768,
            offloadTarget: null,
          },
          shotMeta: {
            shotIndex: 1,
            sceneLabel: 'S1',
            dialogue: '好。',
            subtitles: [],
            titleCard: null,
            audioDuckBgm: true,
          },
        },
      },
    ]);
    const pf = preflightShot(bad.canvas.nodes[0], s.index.rootPath);
    expect(pf.ok).toBe(false);
    expect(pf.errors.some((e) => e.includes('<Picture 2>'))).toBe(true);
    expect(pf.errors.some((e) => e.includes('<Audio 1>'))).toBe(true);
    expect(suggestDurationFromDialogue('好。')).toBe(3);

    // Grouping order: (workflowKind, unet, loraName, steps)
    const grouped = groupQueueJobs([
      { workflowKind: 'ref2va', unet: 'u1', loraName: '8s', steps: 8 },
      { workflowKind: 'fl2va', unet: 'u2', loraName: '', steps: 8 },
      { workflowKind: 'ref2va', unet: 'u1', loraName: '4s', steps: 4 },
    ]);
    expect(grouped.map((g) => `${g.workflowKind}:${g.steps}`)).toEqual(['fl2va:8', 'ref2va:4', 'ref2va:8']);
  });

  it('deduplicates active/saved orders by inputFingerprint, caches uploads, and supports hot-swap URL preserving IDs', async () => {
    const comfy = await startMockComfy();
    const { db, store, orders } = makeEnv();
    db.upsertProvider({
      providerId: 'comfy-main',
      kind: 'comfyui',
      label: 'Colab A100',
      enabled: true,
      secretRef: null,
      hasSecret: false,
      config: {
        pollIntervalMs: 50,
        endpoints: [
          {
            id: 'ep-a100',
            label: 'A100-1',
            baseUrl: comfy.url,
            enabled: true,
            cuPerHour: 13.1,
            allowLanHttp: true,
            authHeaderSecretRef: null,
            lastProbe: null,
          },
        ],
      },
      updatedAt: Date.now(),
    });

    const s = await store.createSeries({ name: '订单测试' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');
    const kfDir = join(s.index.rootPath, 'episodes', episode.id, 'assets', 'keyframes');
    mkdirSync(kfDir, { recursive: true });
    const kfRel = `episodes/${episode.id}/assets/keyframes/hero.png`;
    writeFileSync(join(s.index.rootPath, kfRel), Buffer.from('same-image-bytes'));

    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      {
        type: 'addNode',
        node: {
          kind: 'Video',
          title: '镜 1',
          prompt: '<Picture 1> 微笑抬头',
          video: {
            mode: 'Ref2va',
            refImages: [kfRel],
            refAudios: [],
            firstFrame: kfRel,
            lastFrame: null,
            nativeAudio: true,
            steps: 4,
            seed: 1234,
            fps: 24,
            lengthFrames: 96,
            width: 640,
            height: 360,
            offloadTarget: null,
          },
        },
      },
    ]);
    const nodeId = added.canvas.nodes[0].id;

    // Wait for Saved order
    const savedPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('order did not reach Saved')), 10_000);
      orders.on('order', (o) => {
        if (o.status === 'Saved') {
          clearTimeout(timer);
          resolve();
        } else if (o.status === 'Failed') {
          clearTimeout(timer);
          reject(new Error(`order failed: ${o.errorMessage}`));
        }
      });
    });

    const first = await orders.runWorkflow(s.series.id, episode.id, { nodeIds: [nodeId] });
    expect(first.orderIds).toHaveLength(1);
    await savedPromise;
    expect(comfy.promptCount()).toBe(1);
    expect(comfy.uploadCount()).toBe(1);

    // Re-running same params hits historical take duplicate intercept
    const second = await orders.runWorkflow(s.series.id, episode.id, { nodeIds: [nodeId] });
    expect(second.orderIds).toHaveLength(0);
    expect(second.duplicateTakes).toHaveLength(1);
    expect(comfy.promptCount()).toBe(1);

    // Hot-swap tunnel URL preserves providerId & endpointId
    const newComfy = await startMockComfy();
    const swapped = await orders.hotSwapEndpointUrl('comfy-main', 'ep-a100', newComfy.url);
    expect(swapped.provider.config.endpoints?.[0].id).toBe('ep-a100');
    expect(swapped.provider.config.endpoints?.[0].baseUrl).toBe(newComfy.url);
    expect(swapped.provider.providerId).toBe('comfy-main');
  });

  it('intercepts new submission when a TimeoutUnknown order exists until confirmed', async () => {
    const comfy = await startMockComfy();
    const { db, store, orders } = makeEnv();
    db.upsertProvider({
      providerId: 'comfy-to',
      kind: 'comfyui',
      label: 'Colab',
      enabled: true,
      secretRef: null,
      hasSecret: false,
      config: {
        pollIntervalMs: 50,
        endpoints: [
          {
            id: 'ep-1',
            label: 'A100',
            baseUrl: comfy.url,
            enabled: true,
            cuPerHour: 13.1,
            allowLanHttp: true,
            authHeaderSecretRef: null,
            lastProbe: null,
          },
        ],
      },
      updatedAt: Date.now(),
    });
    const s = await store.createSeries({ name: '超时保护' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');
    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { kind: 'Video', title: '镜 1', prompt: '原提示词' } },
    ]);
    const nodeId = added.canvas.nodes[0].id;
    db.insertOrder({
      orderId: 'ord-unknown-1',
      seriesId: s.series.id,
      episodeId: episode.id,
      nodeId,
      providerId: 'comfy-to',
      endpointId: 'ep-1',
      modelId: 'minimax_h3_ref2va',
      remoteTaskId: 'remote-lost',
      inputFingerprint: 'old-fp',
      status: 'TimeoutUnknown',
      steps: 4,
      seed: 1,
      estimatedCu: 0.66,
      estimatedUsd: 0,
      actualUsd: null,
      errorMessage: 'tunnel down',
      payload: {},
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });

    const blocked = await orders.runWorkflow(s.series.id, episode.id, { nodeIds: [nodeId] });
    expect(blocked.orderIds).toHaveLength(0);
    expect(blocked.unknownOrders).toHaveLength(1);

    const settledConfirmed = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('confirmed order did not settle')), 5_000);
      orders.on('order', (o) => {
        if (o.orderId !== 'ord-unknown-1' && ['Saved', 'Failed'].includes(o.status)) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    const confirmed = await orders.runWorkflow(s.series.id, episode.id, {
      nodeIds: [nodeId],
      confirmNewDespiteUnknown: true,
    });
    expect(confirmed.orderIds).toHaveLength(1);
    await settledConfirmed;
  });

  it.each([
    { name:'history publication gap', missingHistoryReads: 1, expected: 'Saved' },
    { name:'delayed completion', missingHistoryReads: 2, expected: 'Saved' },
    { name:'recover late history by task ID', missingHistoryReads: 3, expected: 'ExpiredRuntime' },
    { name:'empty history and queue', missingHistoryReads: Infinity, expected: 'ExpiredRuntime' },
  ])('ComfyUI reconciliation · $name', async ({missingHistoryReads,expected}) => {
    const comfy = await startMockComfy({missingHistoryReads});
    const { db, store, orders } = makeEnv();
    db.upsertProvider({
      providerId: 'comfy-exp',
      kind: 'comfyui',
      label: 'Colab',
      enabled: true,
      secretRef: null,
      hasSecret: false,
      config: {
        pollIntervalMs: 50,
        endpoints: [
          {
            id: 'ep-exp',
            label: 'A100',
            baseUrl: comfy.url,
            enabled: true,
            cuPerHour: 13.1,
            allowLanHttp: true,
            authHeaderSecretRef: null,
            lastProbe: null,
          },
        ],
      },
      updatedAt: Date.now(),
    });
    const s = await store.createSeries({ name: '运行时过期' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');
    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { kind: 'Video', title: '镜 1', prompt: '过期测试' } },
    ]);
    const finished = new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('order did not settle')), 5_000);
      orders.on('order', (o) => {
        if (['Saved', 'Failed', 'ExpiredRuntime', 'TimeoutUnknown'].includes(o.status)) {
          clearTimeout(timer);
          resolve(o.status);
        }
      });
    });
    const run = await orders.runWorkflow(s.series.id, episode.id, { nodeIds: [added.canvas.nodes[0].id] });
    expect(await finished).toBe(expected);
    if (missingHistoryReads === 3) {
      const id = run.orderIds[0];
      const pid = db.getOrder(id)?.remoteTaskId;
      expect(orders.resumePollingOrder(id)?.status).toBe('Polling');
      await waitUntil(() => db.getOrder(id)?.status === 'Saved');
      expect(db.getOrder(id)?.remoteTaskId).toBe(pid);
    }
    expect(comfy.promptCount()).toBe(1);
  });

  it('pauses provider queue after 2 consecutive failures (fail-fast)', async () => {
    const comfy = await startMockComfy({ failMode: true });
    const { db, store, orders } = makeEnv();
    db.upsertProvider({
      providerId: 'comfy-fail',
      kind: 'comfyui',
      label: 'Fail Comfy',
      enabled: true,
      secretRef: null,
      hasSecret: false,
      config: {
        pollIntervalMs: 50,
        endpoints: [
          {
            id: 'ep-f',
            label: 'F',
            baseUrl: comfy.url,
            enabled: true,
            cuPerHour: 13.1,
            allowLanHttp: true,
            authHeaderSecretRef: null,
            lastProbe: null,
          },
        ],
      },
      updatedAt: Date.now(),
    });
    const s = await store.createSeries({ name: '熔断测试' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');
    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { kind: 'Video', title: '镜 1', prompt: 'A' } },
      { type: 'addNode', node: { kind: 'Video', title: '镜 2', prompt: 'B' } },
      { type: 'addNode', node: { kind: 'Video', title: '镜 3', prompt: 'C' } },
    ]);

    const paused = new Promise<string>((resolve) => {
      orders.on('queuePaused', ({ providerId }: { providerId: string }) => resolve(providerId));
    });
    await orders.runWorkflow(s.series.id, episode.id, {
      nodeIds: added.canvas.nodes.map((n) => n.id),
    });
    const pausedId = await paused;
    expect(pausedId).toBe('comfy-fail');
    expect(orders.getQueueSnapshot().pausedProviders).toContain('comfy-fail');
    orders.resumeProviderQueue('comfy-fail');
    expect(orders.getQueueSnapshot().pausedProviders).toHaveLength(0);
  });

  it('exports Cell-4 batch_jobs.json with N-way load-balanced shards & zip, and imports outputs idempotently', async () => {
    const { root, db, store, orders } = makeEnv();
    const s = await store.createSeries({ name: 'Colab批处理' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');
    const kfDir = join(s.index.rootPath, 'episodes', episode.id, 'assets', 'keyframes');
    mkdirSync(kfDir, { recursive: true });
    const kfRel = `episodes/${episode.id}/assets/keyframes/shared.png`;
    writeFileSync(join(s.index.rootPath, kfRel), Buffer.from('shared-face-png'));

    await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      {
        type: 'addNode',
        node: {
          kind: 'Video',
          title: '镜 1',
          prompt: '<Picture 1> 开场',
          video: {
            mode: 'Ref2va',
            refImages: [kfRel],
            refAudios: [],
            firstFrame: kfRel,
            lastFrame: null,
            nativeAudio: true,
            steps: 8,
            seed: 101,
            fps: 24,
            lengthFrames: 192,
            width: 1344,
            height: 768,
            offloadTarget: null,
          },
          shotMeta: {
            shotIndex: 1,
            sceneLabel: 'S1',
            dialogue: '',
            subtitles: [],
            titleCard: null,
            audioDuckBgm: true,
          },
        },
      },
      {
        type: 'addNode',
        node: {
          kind: 'Video',
          title: '镜 2',
          prompt: '<Picture 1> 中景',
          video: {
            mode: 'Ref2va',
            refImages: [kfRel],
            refAudios: [],
            firstFrame: kfRel,
            lastFrame: null,
            nativeAudio: true,
            steps: 4,
            seed: 102,
            fps: 24,
            lengthFrames: 192,
            width: 1344,
            height: 768,
            offloadTarget: null,
          },
          shotMeta: {
            shotIndex: 2,
            sceneLabel: 'S1',
            dialogue: '',
            subtitles: [],
            titleCard: null,
            audioDuckBgm: true,
          },
        },
      },
      {
        type: 'addNode',
        node: {
          kind: 'Video',
          title: '镜 3（Flow 分流）',
          prompt: '跳过 Colab',
          video: {
            mode: 'Ref2va',
            refImages: [kfRel],
            refAudios: [],
            firstFrame: kfRel,
            lastFrame: null,
            nativeAudio: true,
            steps: 4,
            seed: 103,
            fps: 24,
            lengthFrames: 96,
            width: 1344,
            height: 768,
            offloadTarget: 'google_flow',
          },
          shotMeta: {
            shotIndex: 3,
            sceneLabel: 'S1',
            dialogue: '',
            subtitles: [],
            titleCard: null,
            audioDuckBgm: true,
          },
        },
      },
    ]);

    const pkg = await exportBatchPackage(store, s.series.id, episode.id, {
      all: true,
      shards: 2,
      autoUnassign: true,
      createZip: true,
    });
    expect(pkg.jobCount).toBe(2); // Flow shot skipped
    expect(pkg.deduplicatedInputs).toBe(1); // Shared keyframe deduplicated
    expect(pkg.shardFiles).toEqual(['part1.json', 'part2.json']);
    expect(pkg.zipPath && existsSync(pkg.zipPath)).toBe(true);

    const jobs = JSON.parse(readFileSync(join(pkg.batchDir, 'batch_jobs.json'), 'utf8')) as Array<
      Record<string, unknown>
    >;
    expect(jobs).toHaveLength(2);
    expect(Object.keys(jobs[0]).sort()).toEqual([
      'audios',
      'height',
      'id',
      'images',
      'length',
      'lora',
      'prompt',
      'seed',
      'steps',
      'width',
    ]);

    // Prepare mock outputs: job[0] valid >50KB, job[1] tiny invalid
    const outDir = join(root, 'colab-out');
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, `${String(jobs[0].id)}.mp4`), Buffer.alloc(60_000, 9));
    writeFileSync(join(outDir, `${String(jobs[1].id)}.mp4`), Buffer.alloc(100, 1));

    const fakeProbe = async () => ({
      durationSec: 4,
      width: 1344,
      height: 768,
      fps: 24,
      videoCodec: 'h264',
      audioCodec: 'aac',
      hasAudio: true,
      sizeBytes: 60_000,
    });
    const imp1 = await importBatchOutputs(store, db, fakeProbe, s.series.id, pkg.batchId, outDir);
    expect(imp1.imported).toHaveLength(1);
    expect(imp1.invalid).toHaveLength(1);

    // Second import must skip duplicate by outputDigest
    const imp2 = await importBatchOutputs(store, db, fakeProbe, s.series.id, pkg.batchId, outDir);
    expect(imp2.imported).toHaveLength(0);
    expect(imp2.skipped).toHaveLength(1);
    const imported = (await store.getCanvas(s.series.id, episode.id)).nodes.find((n) => n.takes[0])!;
    const source = imported.takes[0];
    expect(source.steps).toBe(4);
    expect(source.inputs?.refImages).toEqual([kfRel]);
    const gpu = await startMockComfy();
    db.upsertProvider({
      providerId: 'h3',
      kind: 'comfyui',
      label: '本地',
      enabled: true,
      secretRef: null,
      config: {
        pollIntervalMs: 20,
        endpoints: [{ id: 'ep', label: 'GPU', baseUrl: gpu.url, enabled: true, cuPerHour: 13 }],
      },
      updatedAt: Date.now(),
    });
    const refined = await orders.upgradeTakeTo8Step(s.series.id, episode.id, imported.id, source.takeId);
    expect(refined.orderIds).toHaveLength(1);
    expect(db.getOrder(refined.orderIds[0])).toMatchObject({
      seed: source.seed,
      steps: 8,
      payload: { refImages: [kfRel], prompt: source.prompt },
    });
    await waitUntil(() => db.getOrder(refined.orderIds[0])?.status === 'Saved');
  });

  it('resolves upstream Image, Audio, Text, and ColabPlugin edges in resolveNodeInputs and preflightShot', async () => {
    const { root, store } = makeEnv();
    const s = await store.createSeries({ name: '连线传参测试' });
    const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');
    const imgRel = 'library/scenes/bg.png';
    const audRel = 'library/voices/hero.wav';
    mkdirSync(join(s.index.rootPath, 'library', 'scenes'), { recursive: true });
    mkdirSync(join(s.index.rootPath, 'library', 'voices'), { recursive: true });
    writeFileSync(join(s.index.rootPath, imgRel), 'png');
    writeFileSync(join(s.index.rootPath, audRel), 'wav');

    const added = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
      { type: 'addNode', node: { id: 'n_txt', kind: 'Script', title: '剧本', textContent: '清晨办公室' } },
      { type: 'addNode', node: { id: 'n_img', kind: 'Image', title: '场景图', outputPath: imgRel } },
      { type: 'addNode', node: { id: 'n_aud', kind: 'Audio', title: '声线', outputPath: audRel } },
      {
        type: 'addNode',
        node: {
          id: 'n_colab',
          kind: 'ColabPlugin',
          title: 'Colab A100',
          plugin: {
            mode: 'shared_comfy',
            sessionName: 'vf-a100',
            gpu: 'A100',
            highMem: false,
            remotePort: 8188,
            keepRuntime: true,
          },
        },
      },
      {
        type: 'addNode',
        node: { id: 'n_vid', kind: 'Video', title: '镜1', prompt: '<Picture 1> 说话 <Audio 1>' },
      },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'n_txt', fromChannel: 'Text', toNodeId: 'n_vid', toChannel: 'Text' },
      },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'n_img', fromChannel: 'Image', toNodeId: 'n_vid', toChannel: 'Image' },
      },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'n_aud', fromChannel: 'Audio', toNodeId: 'n_vid', toChannel: 'Audio' },
      },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'n_colab', fromChannel: 'Video', toNodeId: 'n_vid', toChannel: 'Video' },
      },
    ]);

    const vid = added.canvas.nodes.find((n) => n.id === 'n_vid')!;
    const resolved = resolveNodeInputs(vid, added.canvas);
    expect(resolved.effectivePrompt).toContain('清晨办公室');
    expect(resolved.effectivePrompt).toContain('<Picture 1>');
    expect(resolved.refImages).toEqual([imgRel]);
    expect(resolved.refAudios).toEqual([audRel]);
    expect(resolved.linkedColabSession).toBe('vf-a100');

    expect(preflightShot(vid, s.index.rootPath, 1).ok).toBe(false);
    expect(preflightShot(vid, s.index.rootPath, 1, added.canvas).ok).toBe(true);
    expect(existsSync(root)).toBe(true);
  });
});

it('先连尾帧再连首帧，重开画布和套用模板仍按指定端口生成', async () => {
  const { store } = makeEnv();
  const s = await store.createSeries({ name: '首尾帧' });
  const { episode, canvas } = await store.createEpisode(s.series.id, 'EP01');
  const start = 'library/scenes/start.png';
  const end = 'library/scenes/end.png';
  for (const f of [start, end]) writeFileSync(join(s.index.rootPath, f), f);
  const { canvas: result } = await store.mutateCanvas(s.series.id, episode.id, canvas.revision, [
    { type: 'addNode', node: { kind: 'Image', id: 'a', title: '日出', outputPath: start } },
    { type: 'addNode', node: { kind: 'Image', id: 'b', title: '日落', outputPath: end } },
    {
      type: 'addNode',
      node: {
        kind: 'Video',
        id: 'v',
        title: '延时',
        prompt: '天色过渡',
        video: {
          mode: 'Fl2va',
          refImages: [],
          refAudios: [],
          steps: 8,
          seed: 0,
          nativeAudio: false,
          width: 1280,
          height: 720,
          fps: 24,
          lengthFrames: 120,
        },
      },
    },
    {
      type: 'addEdge',
      edge: {
        fromNodeId: 'b',
        fromChannel: 'Image',
        toNodeId: 'v',
        toChannel: 'Image',
        toPortId: 'last_frame',
      },
    },
    {
      type: 'addEdge',
      edge: {
        fromNodeId: 'a',
        fromChannel: 'Image',
        toNodeId: 'v',
        toChannel: 'Image',
        toPortId: 'first_frame',
      },
    },
  ]);
  const loaded = await store.getCanvas(s.series.id, episode.id);
  const inputs = resolveNodeInputs(loaded.nodes[2], loaded);
  expect([inputs.firstFrame, inputs.lastFrame]).toEqual([start, end]);
  const batch = await exportBatchPackage(store, s.series.id, episode.id, { all: true });
  const [job] = JSON.parse(readFileSync(join(batch.batchDir, 'batch_jobs.json'), 'utf8'));
  const graph = JSON.parse(readFileSync(join(batch.batchDir, 'workflows', job.id + '.json'), 'utf8'));
  expect(job.lora).toContain('fl2v');
  expect(graph['7'].class_type).toBe('MiniMaxH3ImageToVideo');
  expect(graph['7'].inputs).toMatchObject({ width: 1280, height: 736, length: 124 });
  expect(graph['6'].inputs.image).toMatch(/^start_/);
  expect(graph['20'].inputs.image).toMatch(/^end_/);
  const { buildTemplateApplyOps, saveCanvasAsTemplate, listWorkflowTemplates } =
    await import('../src/main/studio/templates');
  const saved = await saveCanvasAsTemplate(s.index.rootPath, result, { name: '首尾帧模板' });
  const template = (await listWorkflowTemplates(s.index.rootPath, s.index.rootPath)).find(
    (t) => t.id === saved.id,
  )!;
  const { canvas: sub } = await store.createCanvas(s.series.id, episode.id, '新画布');
  const copy = await store.mutateCanvas(
    s.series.id,
    episode.id,
    sub.revision,
    buildTemplateApplyOps(template),
    sub.id,
  );
  expect(copy.canvas.edges.map((e) => e.toPortId)).toEqual(['last_frame', 'first_frame']);
  const { canvas: removed } = await store.mutateCanvas(s.series.id, episode.id, result.revision, [
    { type: 'deleteEdge', edgeId: result.edges[1].id },
  ]);
  expect(preflightShot(removed.nodes[2], s.index.rootPath, 1, removed).errors.join('')).toContain('首帧');
});

async function waitUntil(predicate: () => boolean, timeout = 1800) {
  const deadline = Date.now() + timeout;
  while (!predicate() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 12));
  }
  expect(predicate()).toBe(true);
}

it('并发上限为 1 时连续保存即时返回的三个音频版本', async () => {
  const { db, store, orders } = makeEnv();
  let calls = 0;
  const server = createServer((_req, res) => {
    calls++;
    res.writeHead(200, { 'Content-Type': 'audio/wav' });
    res.end(`audio-${calls}`);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('mock listen failed');
  db.upsertProvider({
    providerId: 'local',
    kind: 'openai_compat',
    label: '本地语音',
    enabled: true,
    config: { baseUrl: `http://127.0.0.1:${address.port}`, concurrency: 1 },
    secretRef: null,
    updatedAt: Date.now(),
  });
  const {
    series: { id: sid },
  } = await store.createSeries({ name: '音频' });
  const {
    episode: { id: eid },
    canvas,
  } = await store.createEpisode(sid, 'EP01');
  await store.mutateCanvas(sid, eid, canvas.revision, [
    { type: 'addNode', node: { id: 'n', kind: 'Audio', title: '配音', prompt: '旅途愉快' } },
  ]);
  const result = await orders.runWorkflow(sid, eid, { nodeIds: ['n'], count: 3 });
  expect(result.orderIds).toHaveLength(3);
  await waitUntil(() => db.listOrders({ statuses: ['Saved'] }).length === 3);
  expect(calls).toBe(3);
  expect((await store.getCanvas(sid, eid)).nodes[0].takes).toHaveLength(3);
});

it('子画布任务续查后取消，释放同一端点，后续任务只写入原画布', async () => {
  const comfy = await startMockComfy();
  const { db, store, orders } = makeEnv();
  db.upsertProvider({
    providerId: 'pool',
    kind: 'comfyui',
    label: 'GPU',
    enabled: true,
    secretRef: null,
    config: {
      pollIntervalMs: 200,
      endpoints: [{ id: 'ep1', label: '卡一', baseUrl: comfy.url, enabled: true, cuPerHour: 12 }],
    },
    updatedAt: Date.now(),
  });
  const {
    series: { id: sid },
  } = await store.createSeries({ name: '队列' });
  const {
    episode: { id: eid },
    canvas: main,
  } = await store.createEpisode(sid, 'EP01');
  const { canvas: sub } = await store.createCanvas(sid, eid, '备选');
  for (const canvas of [main, sub]) {
    await store.mutateCanvas(
      sid,
      eid,
      canvas.revision,
      [{ type: 'addNode', node: { id: 'shared-id', kind: 'Video', title: '镜', prompt: canvas.id } }],
      canvas.id,
    );
  }
  const [one, two] = (await orders.runWorkflow(sid, eid, { canvasId: sub.id, all: true, count: 2 })).orderIds;
  await waitUntil(() => db.getOrder(one)?.status === 'Polling');
  orders.resumePollingOrder(one);
  orders.resumePollingOrder(one);
  await orders.cancelOrder(one, false);
  await waitUntil(() => db.getOrder(two)?.status === 'Saved');
  expect(db.getOrder(one)?.status).toBe('Canceled');
  expect(db.getOrder(two)?.payload.prompt).toBe(sub.id);
  expect((await store.getCanvas(sid, eid, sub.id)).nodes[0].takes).toHaveLength(1);
  expect((await store.getCanvas(sid, eid)).nodes[0].takes).toHaveLength(0);
  expect((await orders.cancelOrder(two))?.status).toBe('Saved');
});

it('离线包读取当前画布的连线、拒绝跨画布回流，幂等写回来源', async () => {
  const { store, db, root } = makeEnv();
  const {
    series: { id: sid },
    index,
  } = await store.createSeries({ name: '批次' });
  const {
    episode: { id: eid },
  } = await store.createEpisode(sid, '单集');
  const { canvas } = await store.createCanvas(sid, eid, '草稿');
  writeFileSync(join(index.rootPath, 'library/scenes/1.png'), 'keyframe');
  await store.mutateCanvas(
    sid,
    eid,
    canvas.revision,
    [
      {
        type: 'addNode',
        node: { id: 'i', kind: 'Image', title: '场景', outputPath: 'library/scenes/1.png' },
      },
      {
        type: 'addNode',
        node: { id: 't', kind: 'Director', title: '导演', directorNode: { systemHint: '广角' } },
      },
      { type: 'addNode', node: { id: 'v', kind: 'Video', title: '镜头', prompt: '海浪' } },
      { type: 'addEdge', edge: { fromNodeId: 'i', fromChannel: 'Image', toNodeId: 'v', toChannel: 'Image' } },
      { type: 'addEdge', edge: { fromNodeId: 't', fromChannel: 'Text', toNodeId: 'v', toChannel: 'Text' } },
    ],
    canvas.id,
  );
  const batch = await exportBatchPackage(store, sid, eid, { canvasId: canvas.id, all: true });
  expect(batch.jobCount).toBe(1);
  const [job] = JSON.parse(readFileSync(join(batch.batchDir, 'batch_jobs.json'), 'utf8'));
  expect(job.prompt).toContain('广角');
  expect(job.images).toHaveLength(1);
  writeFileSync(join(root, job.id + '.mp4'), Buffer.alloc(65000, 7));
  const probe = async () => ({
    durationSec: 3,
    width: 320,
    height: 180,
    fps: 24,
    videoCodec: 'h264',
    audioCodec: null,
    hasAudio: false,
    sizeBytes: 65000,
  });
  await expect(
    importBatchOutputs(store, db, probe, sid, batch.batchId, root, {
      episodeId: eid,
      canvasId: 'main',
    }),
  ).rejects.toThrow('TurnGuard');
  await importBatchOutputs(store, db, probe, sid, batch.batchId, root);
  const second = await importBatchOutputs(store, db, probe, sid, batch.batchId, root);
  expect(second.skipped).toHaveLength(1);
  expect((await store.getCanvas(sid, eid, canvas.id)).nodes[2].takes[0].prompt).toBe(job.prompt);
});

it('一致性锁把角色主图、默认声线和风格注入离线包，单镜可覆盖并保留引用顺序', async () => {
  const { store } = makeEnv();
  const {
    series: { id: sid },
    index,
  } = await store.createSeries({ name: '角色复用', bibleText: '薄雾与逆光' });
  const { episode, canvas } = await store.createEpisode(sid, '正片');
  const img = 'library/scenes/actor.png',
    audio = 'library/voices/actor.wav';
  writeFileSync(join(index.rootPath, img), 'a');
  writeFileSync(join(index.rootPath, audio), 'b');
  await store.mutateEntity(sid, { type: 'upsert', entity: { kind: 'Character', id: 'hero', name: '主角' } });
  await store.mutateEntity(sid, { type: 'bindImage', entityId: 'hero', assetPath: img, role: 'Primary' });
  await store.mutateEntity(sid, {
    type: 'addVoiceAnchor',
    entityId: 'hero',
    assetPath: audio,
    durationSec: 2,
    isDefault: true,
    source: 'Recorded',
  });
  await store.mutateCanvas(sid, episode.id, canvas.revision, [
    { type: 'setConsistencyLock', lock: { entityIds: ['hero'], bibleIncluded: true, stylePrompt: '水墨' } },
    {
      type: 'addNode',
      node: { kind: 'Video', title: '一', id: 'first', prompt: '<Picture 1><Audio 1>天明' },
    },
    {
      type: 'addNode',
      node: {
        kind: 'Video',
        title: '二',
        id: 'second',
        prompt: '空镜',
        consistencyLock: { entityIds: [], bibleIncluded: false },
      },
    },
  ]);
  const output = await exportBatchPackage(store, sid, episode.id, { all: true });
  const jobs = JSON.parse(readFileSync(join(output.batchDir, 'batch_jobs.json'), 'utf8'));
  expect(jobs[0].images).toHaveLength(1);
  expect(jobs[0].audios).toHaveLength(1);
  expect(jobs[0].prompt).toContain('水墨');
  expect(jobs[0].prompt).toContain('薄雾与逆光');
  expect(jobs[1]).toMatchObject({ prompt: '空镜', images: [], audios: [] });
});

it('不会将图像、声音或其他模型误发至内置 H3 视频流', async () => {
  const { db, store, orders } = makeEnv();
  const mock = await startMockComfy();
  db.upsertProvider({
    providerId: 'comfy',
    kind: 'comfyui',
    label: 'ComfyUI',
    enabled: true,
    secretRef: null,
    config: { endpoints: [{ id: 'gpu', label: 'GPU', enabled: true, cuPerHour: 13, baseUrl: mock.url }] },
    updatedAt: 1,
  });
  const {
    series: { id },
  } = await store.createSeries({ name: '提供方选择' });
  const { episode, canvas } = await store.createEpisode(id, 'EP');
  await store.mutateCanvas(id, episode.id, canvas.revision, [
    { type: 'addNode', node: { id: 'i', kind: 'Image', title: '图片', prompt: '山' } },
    { type: 'addNode', node: { id: 'a', kind: 'Audio', title: '配音', prompt: '你好' } },
    { type: 'addNode', node: { id: 'v', kind: 'Video', title: '视频', prompt: '夜色' } },
  ]);
  const media = await orders.runWorkflow(id, episode.id, { providerId: 'comfy', nodeIds: ['a', 'i'] });
  const movie = await orders.runWorkflow(id, episode.id, {
    providerId: 'comfy',
    nodeIds: ['v'],
    modelId: 'wan22_t2v_14b',
  });
  expect(media.preflightErrors).toHaveLength(2);
  expect(movie.preflightErrors).toHaveLength(1);
  expect(db.listOrders()).toHaveLength(0);
  expect(mock.promptCount()).toBe(0);
});

it('同一工作流等待图片和配音落盘，再把两个文件交给 ComfyUI 视频镜头', async () => {
  const { db, store, orders } = makeEnv();
  const comfy = await startMockComfy();
  const audioAndImage = createServer(async (req, res) => {
    for await (const _part of req) {
      /* consume request */
    }
    if (req.url?.includes('/audio/')) {
      res.writeHead(200, { 'content-type': 'audio/wav' });
      res.end('voice');
    } else {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ b64_json: 'aW1hZ2U=' }] }));
    }
  });
  servers.push(audioAndImage);
  await new Promise<void>((resolve) => audioAndImage.listen(0, '127.0.0.1', resolve));
  const address = audioAndImage.address();
  if (!address || typeof address === 'string') throw new Error('mock listen failed');
  db.upsertProvider({
    providerId: 'frames',
    kind: 'openai_compat',
    label: '本地',
    enabled: true,
    secretRef: null,
    updatedAt: 1,
    config: { baseUrl: `http://127.0.0.1:${address.port}` },
  });
  db.upsertProvider({
    providerId: 'movies',
    kind: 'comfyui',
    label: '视频',
    enabled: true,
    secretRef: null,
    updatedAt: 2,
    config: {
      pollIntervalMs: 30,
      endpoints: [{ id: 'worker', label: 'worker', cuPerHour: 12, baseUrl: comfy.url, enabled: true }],
    },
  });
  const {
    series: { id: sid },
  } = await store.createSeries({ name: '生成工作流' });
  const {
    episode: { id: eid },
    canvas,
  } = await store.createEpisode(sid, '1');
  await store.mutateCanvas(sid, eid, canvas.revision, [
    { type: 'addNode', node: { id: 'face', kind: 'Image', title: '照片', prompt: '逆光' } },
    { type: 'addNode', node: { id: 'voice', kind: 'Audio', title: '声音', prompt: '我们出发吧' } },
    {
      type: 'addNode',
      node: { id: 'film', kind: 'Video', title: '镜头', prompt: '<Picture 1> 说 <Audio 1>' },
    },
    {
      type: 'addEdge',
      edge: { fromNodeId: 'face', toNodeId: 'film', fromChannel: 'Image', toChannel: 'Image' },
    },
    {
      type: 'addEdge',
      edge: { fromNodeId: 'voice', toNodeId: 'film', fromChannel: 'Audio', toChannel: 'Audio' },
    },
  ]);
  const run = await orders.runWorkflow(sid, eid, { all: true });
  expect(run.preflightErrors).toEqual([]);
  expect(run.orderIds).toHaveLength(3);
  await waitUntil(() => db.listOrders({ statuses: ['Saved'] }).length === 3);
  const [face, voice, film] = (await store.getCanvas(sid, eid)).nodes;
  const [order] = db.listOrders({ nodeId: 'film' });
  expect(order.payload.refImages).toEqual([face.outputPath]);
  expect(order.payload.refAudios).toEqual([voice.outputPath]);
  expect(comfy.uploadCount()).toBe(2);
  expect(film.takes[0].inputFingerprint).toBe(order.inputFingerprint);
  expect((await orders.runWorkflow(sid, eid, { all: true })).orderIds).toHaveLength(0);
  expect(comfy.promptCount()).toBe(1);
});

it('重启不重新计费，只允许在原端点续查有回执的订单，清除遗留会话和导演锁', async () => {
  const origin = await startMockComfy();
  const { db, store, orders, providers } = makeEnv();
  const {
    series: { id: sid },
  } = await store.createSeries({ name: '中断恢复' });
  const {
    episode: { id: eid },
    canvas,
  } = await store.createEpisode(sid, 'EP01');
  await store.mutateCanvas(sid, eid, canvas.revision, [
    { type: 'addNode', node: { id: 'shot', kind: 'Video', title: '第一镜', prompt: '雪' } },
  ]);
  const ep = { id: 'original', label: '原始', baseUrl: origin.url, enabled: true, cuPerHour: 12 };
  const config = {
    providerId: 'p',
    kind: 'comfyui' as const,
    label: 'GPU',
    enabled: true,
    secretRef: null,
    config: { pollIntervalMs: 4000, endpoints: [ep, { ...ep, id: 'colab-cli:session' }] },
    updatedAt: Date.now(),
  };
  db.upsertProvider(config);
  const [one, two] = (await orders.runWorkflow(sid, eid, { all: true, count: 2 })).orderIds;
  await waitUntil(() => db.getOrder(one)?.status === 'Polling');
  await waitUntil(() => db.getOrder(two)?.status === 'Polling');
  orders.shutdown();
  const receipt = db.getOrder(one)!;
  db.insertOrder({
    ...receipt,
    orderId: 'waiting',
    status: 'Prepared',
    remoteTaskId: null,
    payload: { ...receipt.payload, dispatchStarted: false },
  });
  db.insertOrder({ ...receipt, orderId: 'sending', status: 'Prepared', remoteTaskId: null });
  db.upsertThread({
    threadId: 'thread',
    seriesId: sid,
    episodeId: eid,
    title: '恢复',
    instanceId: 'agent',
    modelId: null,
    nativeSessionId: null,
    continuationKey: null,
    archived: false,
    createdAt: 1,
    updatedAt: 1,
  });
  db.insertRun({
    runId: 'old',
    threadId: 'thread',
    status: 'running',
    promptText: '继续',
    turnBinding: {},
    usage: null,
    errorMessage: null,
    startedAt: 1,
    finishedAt: null,
  });

  const recovered = new OrderManager(db, store, providers);
  managers.push(recovered);
  await recovered.recoverInterruptedWork();
  expect(db.getRun('old')?.status).toBe('interrupted');
  expect(db.hasRunningDirectorRunForEpisode(sid, eid)).toBe(false);
  expect(db.getOrder(one)).toMatchObject({ status: 'TimeoutUnknown', remoteTaskId: receipt.remoteTaskId });
  expect(db.getOrder('waiting')?.status).toBe('Canceled');
  expect(db.getOrder('sending')?.status).toBe('TimeoutUnknown');
  expect(db.getProvider('p')?.config.endpoints?.[1].enabled).toBe(false);
  expect((await store.getCanvas(sid, eid)).nodes[0].status).toBe('failed');
  expect(recovered.resumePollingOrder(two)?.status).toBe('TimeoutUnknown');
  expect(recovered.resumePollingOrder('sending')?.status).toBe('TimeoutUnknown');
  db.upsertProvider({ ...config, config: { pollIntervalMs: 30, endpoints: [{ ...ep, id: 'different' }] } });
  expect(recovered.resumePollingOrder(one)?.status).toBe('TimeoutUnknown');
  db.upsertProvider({ ...config, config: { pollIntervalMs: 30, endpoints: [ep] } });
  expect(recovered.resumePollingOrder(one)?.status).toBe('Polling');
  await waitUntil(() => db.getOrder(one)?.status === 'Saved');
  expect(origin.promptCount()).toBe(2);
  expect((await store.getCanvas(sid, eid)).nodes[0].takes).toHaveLength(1);
});

it('方舟视频使用用户配置的模型，未配置时先拦截', async () => {
  const { db, store, orders } = makeEnv();
  const submitted: string[] = [];
  const server = createServer(async (req, res) => {
    if (req.method === 'POST') {
      let body = '';
      for await (const chunk of req) body += chunk;
      submitted.push(JSON.parse(body).model);
      res.end(JSON.stringify({ id: 'ark-1' }));
    } else res.end(JSON.stringify({ status: 'running' }));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('bind');
  const provider = {
    providerId: 'ark',
    kind: 'openai_compat' as const,
    label: 'Ark',
    enabled: true,
    secretRef: null,
    config: { baseUrl: `http://127.0.0.1:${addr.port}`, arkCompat: true },
    updatedAt: 1,
  };
  db.upsertProvider(provider);
  const {
    series: { id: sid },
  } = await store.createSeries({ name: '模型' });
  const {
    episode: { id: eid },
    canvas,
  } = await store.createEpisode(sid, 'EP01');
  await store.mutateCanvas(sid, eid, canvas.revision, [
    { type: 'addNode', node: { id: 'video', kind: 'Video', title: '镜头', prompt: '微风吹动窗帘' } },
  ]);
  const opts = { nodeIds: ['video'], providerId: 'ark' };
  expect((await orders.runWorkflow(sid, eid, opts)).preflightErrors).toHaveLength(1);
  db.upsertProvider({ ...provider, config: { ...provider.config, videoModel: 'ep-example' } });
  const result = await orders.runWorkflow(sid, eid, opts);
  expect(result.preflightErrors).toEqual([]);
  await waitUntil(() => db.getOrder(result.orderIds[0])?.status === 'Polling');
  expect(submitted).toEqual(['ep-example']);
  await orders.cancelOrder(result.orderIds[0], false);
});

it('首尾帧使用手动绑定顺序，混合挂载和连线时填入空闲端口', async () => {
  const { store } = makeEnv();
  const {
    series: { id: sid },
  } = await store.createSeries({ name: '参考来源' });
  const {
    episode: { id: eid },
    canvas,
  } = await store.createEpisode(sid, 'EP01');
  const { canvas: created } = await store.mutateCanvas(sid, eid, canvas.revision, [
    {
      type: 'addNode',
      node: { id: 'end', kind: 'Image', title: '尾帧', outputPath: 'library/scenes/end.png' },
    },
    { type: 'addNode', node: { id: 'v', kind: 'Video', title: '镜头', prompt: '昼夜' } },
  ]);
  const video = { ...created.nodes[1].video!, mode: 'Fl2va' as const, refImages: ['a.png', 'b.png'] };
  const legacy = resolveNodeInputs({ ...created.nodes[1], video }, created);
  expect([legacy.firstFrame, legacy.lastFrame]).toEqual(['a.png', 'b.png']);
  const { canvas: mixed } = await store.mutateCanvas(sid, eid, created.revision, [
    { type: 'updateNode', nodeId: 'v', patch: { video: { ...video, refImages: [], firstFrame: 'a.png' } } },
    { type: 'addEdge', edge: { fromNodeId: 'end', fromChannel: 'Image', toNodeId: 'v', toChannel: 'Image' } },
  ]);
  const inputs = resolveNodeInputs(mixed.nodes[1], mixed);
  expect([inputs.firstFrame, inputs.lastFrame]).toEqual(['a.png', 'library/scenes/end.png']);
  expect(mixed.edges[0].toPortId).toBe('last_frame');
});

it('同种子精修沿用生成当时的素材和完整提示词，不改写用户之后的编辑', async () => {
  const { db, store, orders } = makeEnv();
  const gpu = await startMockComfy();
  db.upsertProvider({
    providerId: 'h3',
    kind: 'comfyui',
    label: '本地',
    enabled: true,
    secretRef: null,
    config: {
      pollIntervalMs: 20,
      endpoints: [{ id: 'ep', label: '一', enabled: true, baseUrl: gpu.url, cuPerHour: 13 }],
    },
    updatedAt: 1,
  });
  const {
    series: { id: sid },
    index,
  } = await store.createSeries({ name: '精修' });
  const {
    episode: { id: eid },
    canvas,
  } = await store.createEpisode(sid, 'EP01');
  const rel = 'library/scenes/original.png';
  writeFileSync(join(index.rootPath, rel), 'original');
  await store.mutateCanvas(sid, eid, canvas.revision, [
    {
      type: 'addNode',
      node: { kind: 'Video', title: '镜头', id: 'shot', prompt: '夜色', stylePresets: { style: '胶片' } },
    },
  ]);
  const loaded = await store.getCanvas(sid, eid);
  await store.mutateCanvas(sid, eid, loaded.revision, [
    {
      type: 'updateNode',
      nodeId: 'shot',
      patch: { video: { ...loaded.nodes[0].video!, seed: 123, steps: 4, refImages: [rel] } },
    },
  ]);
  const run = await orders.runWorkflow(sid, eid, { all: true });
  await waitUntil(() => db.getOrder(run.orderIds[0])?.status === 'Saved');
  const ready = await store.getCanvas(sid, eid);
  const take = ready.nodes[0].takes[0];
  await store.mutateCanvas(sid, eid, ready.revision, [
    {
      type: 'updateNode',
      nodeId: 'shot',
      patch: {
        prompt: '日出',
        stylePresets: { style: '淡彩' },
        video: { ...ready.nodes[0].video!, seed: 456, refImages: [] },
      },
    },
  ]);
  const upgrade = await orders.upgradeTakeTo8Step(sid, eid, 'shot', take.takeId);
  expect(db.getOrder(upgrade.orderIds[0])).toMatchObject({
    seed: 123,
    steps: 8,
    payload: { refImages: [rel], prompt: take.prompt },
  });
  await waitUntil(() => db.getOrder(upgrade.orderIds[0])?.status === 'Saved');
  expect((await store.getCanvas(sid, eid)).nodes[0]).toMatchObject({
    prompt: '日出',
    video: { seed: 456, steps: 4, refImages: [] },
    status: 'completed',
  });
  writeFileSync(join(index.rootPath, rel), 'changed');
  await expect(orders.upgradeTakeTo8Step(sid, eid, 'shot', take.takeId)).rejects.toThrow('原始素材');
  expect(gpu.promptCount()).toBe(2);
});

it('相同规格的 H3 精修可借用本端点 4 步耗时，其他端点、尺寸和模型不能污染估算', async () => {
  const { db, store, orders } = makeEnv();
  const {
    series: { id: sid },
  } = await store.createSeries({ name: '精修预算' });
  const {
    episode: { id: eid },
    canvas,
  } = await store.createEpisode(sid, 'EP');
  db.upsertProvider({
    providerId: 'pool',
    kind: 'comfyui',
    label: 'GPU',
    enabled: true,
    secretRef: null,
    config: {
      endpoints: [{ id: 'l4', label: '实机', baseUrl: 'http://127.0.0.1:1', enabled: true, cuPerHour: 2.73 }],
    },
    updatedAt: 1,
  });
  await store.mutateCanvas(sid, eid, canvas.revision, [
    {
      type: 'addNode',
      node: {
        id: 'shot',
        kind: 'Video',
        title: '开场',
        prompt: '纸船漂远',
        video: {
          mode: 'T2v',
          refImages: [],
          refAudios: [],
          steps: 8,
          seed: 12,
          width: 1344,
          height: 768,
          lengthFrames: 120,
          fps: 24,
          nativeAudio: true,
        },
      },
    },
  ]);
  const history = (
    orderId: string,
    steps: number,
    durationMs: number,
    endpointId = 'l4',
    width = 1344,
    modelId = 'minimax_h3_ref2va',
  ) => {
    db.insertOrder({
      orderId,
      seriesId: sid,
      episodeId: eid,
      nodeId: 'old',
      providerId: 'pool',
      endpointId,
      modelId,
      remoteTaskId: 'old',
      inputFingerprint: orderId,
      status: 'Saved',
      steps,
      seed: 12,
      estimatedCu: 0,
      estimatedUsd: 0,
      actualUsd: null,
      errorMessage: null,
      payload: { modality: 'video', mode: 'T2v', width, height: 768, lengthFrames: 124, fps: 24 },
      createdAt: 1,
      updatedAt: 2,
    });
    db.insertUsage({
      entryId: orderId,
      seriesId: sid,
      episodeId: eid,
      orderId,
      providerId: 'pool',
      modelId,
      modality: 'video',
      durationMs,
      estimatedCu: 0,
      costUsd: 0,
      createdAt: 2,
    });
  };
  history('ref', 4, 300000);
  history('other-card', 8, 1200, 'a100');
  history('other-size', 8, 2000, 'l4', 640);
  history('other-model', 8, 9000, 'l4', 1344, 'other');
  async function preview() {
    let output = { seconds: 0, cu: 0 };
    await expect(
      orders.runWorkflow(sid, eid, { nodeIds: ['shot'] }, async (plan) => {
        output = { seconds: plan.estimatedDurationSec, cu: plan.estimatedCu };
        throw Error('只估价');
      }),
    ).rejects.toThrow('只估价');
    return output;
  }
  const fallback = await preview();
  expect(fallback.seconds).toBeGreaterThan(300);
  expect(fallback.cu).toBeGreaterThan(0.23);
  history('exact', 8, 470000);
  expect(await preview()).toEqual({ seconds: 470, cu: 0.356 });
});

async function stagedOrderEnv() {
  const env = makeEnv();
  const { store, db } = env;
  const comfy = await startMockComfy();
  db.upsertProvider({
    providerId: 'pool',
    kind: 'comfyui',
    label: '本地模拟器',
    enabled: true,
    secretRef: null,
    updatedAt: 1,
    config: {
      pollIntervalMs: 20,
      endpoints: [
        { id: 'local', label: 'local', enabled: true, baseUrl: comfy.url, cuPerHour: 1, allowLanHttp: true },
      ],
    },
  });
  const {
    series: { id: s },
    index: { rootPath: root },
  } = await store.createSeries({ name: '已排机位', aspectRatio: '9:16' });
  const {
    episode: { id: e },
    canvas,
  } = await store.createEpisode(s, '序章');
  const plan = stagePlan({
    id: 'snap',
    assetRelPath: 'layout.png',
    createdAt: '',
    label: '全景',
    view: stageView(dialogueScene('meet'), 1080, 1920),
  });
  plan.keyframePath = 'still.png';
  writeFileSync(join(root, 'layout.png'), 'grey');
  writeFileSync(join(root, 'still.png'), 'locked');
  await store.mutateCanvas(s, e, canvas.revision, [
    {
      type: 'addNode',
      node: {
        id: 'staged',
        kind: 'Video',
        title: '隔桌',
        prompt: '两个人',
        shotMeta: {
          shotIndex: 1,
          sceneLabel: '',
          dialogue: '这份表格。',
          subtitles: [],
          audioDuckBgm: true,
          blocking: plan,
        },
      },
    },
  ]);
  const approve = (target: 'take' | 'keyframe') =>
    store.updateReview(s, e, 'main', 'staged', (n, c) =>
      decideReview(n, c, root, target, 'approved', '已确认'),
    );
  return { ...env, root, comfy, s, e, approve, opts: { nodeIds: ['staged'], providerId: 'pool' } };
}

it('生成前、批处理和同种子精修共用审核。精修维持原参数，不重复写调度内容', async () => {
  const { orders, store, db, comfy, s, e, approve, opts } = await stagedOrderEnv();
  const pending = await orders.runWorkflow(s, e, opts, async () => {
    throw new Error('不应请求开销');
  });
  expect(pending.preflightErrors[0].errors.join()).toContain('关键帧审核');
  await expect(exportBatchPackage(store, s, e, opts)).rejects.toThrow('关键帧审核');
  expect(db.listOrders()).toHaveLength(0);
  await approve('keyframe');
  let callbacks = 0;
  store.onStagedVideoSaved = () => {
    callbacks++;
  };
  const {
    orderIds: [id],
  } = await orders.runWorkflow(s, e, opts);
  await waitUntil(() => db.getOrder(id)?.status === 'Saved', 5000);
  expect(callbacks).toBe(1);
  const original = (await store.getCanvas(s, e)).nodes[0].takes[0];
  expect(original.prompt).toContain('双人全景');
  expect(original.prompt).toContain('这份表格');
  await expect(orders.upgradeTakeTo8Step(s, e, 'staged', original.takeId)).rejects.toThrow('复核');
  await approve('take');
  expect((await orders.runWorkflow(s, e, { all: true, forceNewSeed: true })).orderIds).toHaveLength(0);
  const upgrade = await orders.upgradeTakeTo8Step(s, e, 'staged', original.takeId);
  expect(upgrade.preflightErrors).toEqual([]);
  const id2 = upgrade.orderIds[0];
  expect(db.getOrder(id2)?.payload.prompt).toBe(original.prompt);
  expect(db.getOrder(id2)?.steps).toBe(8);
  await waitUntil(() => db.getOrder(id2)?.status === 'Saved', 5000);
  expect(comfy.promptCount()).toBe(2);
});

it('排队后若用户在场记中退回，发送给 ComfyUI 之前停下，不上传也不计为已提交', async () => {
  const { orders, store, db, providers, comfy, s, e, approve, root, opts } = await stagedOrderEnv();
  await approve('keyframe');
  let release!: () => void;
  const pause = new Promise<void>((r) => {
    release = r;
  });
  const context = providers.buildContext.bind(providers);
  providers.buildContext = async (...args) => {
    await pause;
    return context(...args);
  };
  const {
    orderIds: [id],
  } = await orders.runWorkflow(s, e, opts);
  expect(db.getOrder(id)?.status).toBe('Prepared');
  await store.updateReview(s, e, 'main', 'staged', (n, c) =>
    decideReview(n, c, root, 'keyframe', 'rejected', '换构图'),
  );
  release();
  await waitUntil(() => ['Failed', 'Saved'].includes(db.getOrder(id)?.status ?? ''), 4200);
  expect(comfy.uploadCount()).toBe(0);
  expect(comfy.promptCount()).toBe(0);
  expect(db.getOrder(id)?.status).toBe('Failed');
  expect(db.getOrder(id)?.payload.dispatchStarted).toBe(false);
});

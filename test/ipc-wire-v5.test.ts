import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { unzipSync } from 'fflate';
import {
  IPC,
  type AssetUsageRecord,
  type ColabSessionPoolSnapshot,
  type CuratedModelEntry,
  type InteractivePlaythroughResult,
  type InteractiveStory,
  type InteractiveValidationResult,
  type RemakeDocument,
  type ScultaProbeResult,
  type Stage3DScene,
  type Stage3DSnapshot,
} from '@shared/ipc';
import {
  CanvasNodeSchema,
  type ComfyPreviewPayload,
  type MasterExportSettings,
  type ProviderKind,
  type ShotMeta,
  type WorkflowTemplateRecord,
} from '@shared/studio-types';
import {
  ColabSessionPool,
  type ColabRunnerLike,
  type ColabRunnerSession,
  type ColabSessionPoolSnapshot as MainColabSessionPoolSnapshot,
} from '../src/main/compute/colab-pool';
import type { ComfyWebSocketLike } from '../src/main/compute/comfy-ws';
import { VideoFlowDb } from '../src/main/db';
import { DirectorRuntime, type AgentClientLike } from '../src/main/director/runtime';
import type {
  InteractivePlaythroughResult as MainInteractivePlaythroughResult,
  InteractiveStory as MainInteractiveStory,
  InteractiveValidationResult as MainInteractiveValidationResult,
} from '../src/main/interactive/engine';
import { LocalMcpServer } from '../src/main/mcp/server';
import { OrderManager } from '../src/main/orders/manager';
import {
  CURATED_MODELS,
  searchCuratedModels,
  type CuratedModelEntry as MainCuratedModelEntry,
} from '../src/main/providers/catalog';
import { ProviderRegistry } from '../src/main/providers/registry';
import { WaveSpeedProvider } from '../src/main/providers/wavespeed';
import type { RemakeDocument as MainRemakeDocument } from '../src/main/remake/engine';
import { MemorySecretStore } from '../src/main/secrets';
import type {
  ScultaProbeResult as MainScultaProbeResult,
  Stage3DScene as MainStage3DScene,
  Stage3DSnapshot as MainStage3DSnapshot,
} from '../src/main/stage3d/service';
import { StudioStore, type AssetUsageRecord as MainAssetUsageRecord } from '../src/main/studio/store';

// ---- Mock Electron IPC surface so registerIpcHandlers can be exercised in Node ----
type IpcHandler = (_event: unknown, ...args: unknown[]) => unknown;
const {
  ipcHandlers,
  sentMessages,
  backgroundColors,
  mockNativeTheme,
  mockWindow,
} = vi.hoisted(() => {
  const handlers = new Map<string, IpcHandler>();
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const bgColors: string[] = [];
  const theme = {
    themeSource: 'dark' as 'dark' | 'light' | 'system',
    shouldUseDarkColors: true,
  };
  const win = {
    isDestroyed: () => false,
    setBackgroundColor: (hex: string) => {
      bgColors.push(hex);
    },
    webContents: {
      send: (channel: string, payload: unknown) => {
        sent.push({ channel, payload });
      },
    },
  };
  return {
    ipcHandlers: handlers,
    sentMessages: sent,
    backgroundColors: bgColors,
    mockNativeTheme: theme,
    mockWindow: win,
  };
});

vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.1.0-test',
    getPath: () => tmpdir(),
  },
  BrowserWindow: {
    getAllWindows: () => [mockWindow],
  },
  dialog: {
    showOpenDialog: async () => ({ canceled: true, filePaths: [] }),
    showSaveDialog: async () => ({ canceled: true, filePath: undefined }),
  },
  ipcMain: {
    handle: (channel: string, fn: IpcHandler) => {
      ipcHandlers.set(channel, fn);
    },
  },
  nativeTheme: mockNativeTheme,
  shell: {
    showItemInFolder: () => {},
  },
}));

// ---- Compile-time bidirectional DTO parity checks between @shared/ipc and src/main/* ----
type AssertAssignable<T, U extends T> = [T, U];
type _ParityChecks = [
  AssertAssignable<AssetUsageRecord, MainAssetUsageRecord>,
  AssertAssignable<MainAssetUsageRecord, AssetUsageRecord>,
  AssertAssignable<CuratedModelEntry, MainCuratedModelEntry>,
  AssertAssignable<MainCuratedModelEntry, CuratedModelEntry>,
  AssertAssignable<ColabSessionPoolSnapshot, MainColabSessionPoolSnapshot>,
  AssertAssignable<MainColabSessionPoolSnapshot, ColabSessionPoolSnapshot>,
  AssertAssignable<RemakeDocument, MainRemakeDocument>,
  AssertAssignable<MainRemakeDocument, RemakeDocument>,
  AssertAssignable<InteractiveStory, MainInteractiveStory>,
  AssertAssignable<MainInteractiveStory, InteractiveStory>,
  AssertAssignable<InteractiveValidationResult, MainInteractiveValidationResult>,
  AssertAssignable<MainInteractiveValidationResult, InteractiveValidationResult>,
  AssertAssignable<InteractivePlaythroughResult, MainInteractivePlaythroughResult>,
  AssertAssignable<MainInteractivePlaythroughResult, InteractivePlaythroughResult>,
  AssertAssignable<Stage3DScene, MainStage3DScene>,
  AssertAssignable<MainStage3DScene, Stage3DScene>,
  AssertAssignable<Stage3DSnapshot, MainStage3DSnapshot>,
  AssertAssignable<MainStage3DSnapshot, Stage3DSnapshot>,
  AssertAssignable<ScultaProbeResult, MainScultaProbeResult>,
  AssertAssignable<MainScultaProbeResult, ScultaProbeResult>,
];
const _keepParityRef: _ParityChecks | null = null;
void _keepParityRef;

const HERE = dirname(fileURLToPath(import.meta.url));
const RESOURCES_DIR = resolve(HERE, '../resources');
const SKILLS_DIR = join(RESOURCES_DIR, 'skills');

const TINY_PNG_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

const tempDirs: string[] = [];
const openDbs: VideoFlowDb[] = [];
const managers: OrderManager[] = [];
const servers: Server[] = [];

function createMockAgentClient(): AgentClientLike {
  return {
    listAdapters: async () => [],
    detect: async () => ({ available: false, adapterId: 'mock' } as never),
    listModels: async () => [],
    createSession: async () => ({ sessionId: 's1', adapterId: 'mock', createdAt: Date.now() } as never),
    send: async () => ({ stopReason: 'end_turn', finalText: '' } as never),
    interrupt: async () => {},
    dispose: async () => {},
    resolveInteraction: async () => true,
  };
}

class FakeRunner implements ColabRunnerLike {
  sessions: ColabRunnerSession[] = [];
  stoppedNames: string[] = [];

  async listSessions(): Promise<ColabRunnerSession[]> {
    return this.sessions.map((s) => ({ ...s }));
  }

  async startSession(opts: { name: string; gpu: string; highMem?: boolean }): Promise<ColabRunnerSession> {
    const created: ColabRunnerSession = {
      name: opts.name,
      status: 'running',
      gpu: opts.gpu,
      forwardedUrl: null,
      startedAt: Date.now(),
      lastActiveAt: Date.now(),
    };
    this.sessions.push(created);
    return { ...created };
  }

  async stopSession(name: string): Promise<ColabRunnerSession> {
    this.stoppedNames.push(name);
    const found = this.sessions.find((s) => s.name === name);
    if (found) found.status = 'stopped';
    return { name, status: 'stopped', gpu: found?.gpu ?? null };
  }
}

class FakeWebSocket implements ComfyWebSocketLike {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  binaryType?: string;
  readyState = 1;
  closed = false;
  private listeners = new Map<string, Array<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }

  emitEvent(type: string, event: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
    this.emitEvent('close', {});
  }
}

function invoke<T = unknown>(channel: string, ...args: unknown[]): Promise<T> {
  const fn = ipcHandlers.get(channel);
  if (!fn) {
    return Promise.reject(new Error(`Missing IPC handler for ${channel}`));
  }
  return Promise.resolve(fn({}, ...args)) as Promise<T>;
}

function makeTempEnv() {
  const root = mkdtempSync(join(tmpdir(), 'vf-ipc-v5-'));
  tempDirs.push(root);
  const db = new VideoFlowDb(join(root, 'videoflow.db'));
  openDbs.push(db);
  const store = new StudioStore(db);
  store.setDefaultSeriesRoot(join(root, 'series'));
  const secrets = new MemorySecretStore();
  const providers = new ProviderRegistry(db, secrets);
  const orders = new OrderManager(db, store, providers);
  managers.push(orders);
  const mcpServer = new LocalMcpServer();
  const director = new DirectorRuntime({
    db,
    store,
    secrets,
    mcpServer,
    agentClient: createMockAgentClient(),
    skillsDir: SKILLS_DIR,
  });
  return { root, db, store, secrets, providers, orders, mcpServer, director };
}

afterEach(async () => {
  ipcHandlers.clear();
  sentMessages.length = 0;
  backgroundColors.length = 0;
  FakeWebSocket.instances.length = 0;
  while (managers.length > 0) managers.pop()!.shutdown();
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolveClose) => srv.close(() => resolveClose()));
  }
  while (openDbs.length > 0) openDbs.pop()!.close();
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

describe('Wave 2A IPC/preload/provider/runtime wiring', () => {
  it('IPC map has strictly unique channel values and includes all v5 channels', () => {
    const values = Object.values(IPC);
    const unique = new Set(values);
    expect(unique.size).toBe(values.length);

    expect(IPC.canvasList).toBe('canvas:list');
    expect(IPC.canvasCreate).toBe('canvas:create');
    expect(IPC.canvasRename).toBe('canvas:rename');
    expect(IPC.canvasDelete).toBe('canvas:delete');
    expect(IPC.episodeTrash).toBe('episode:trash');
    expect(IPC.episodeListTrashed).toBe('episode:listTrashed');
    expect(IPC.episodeRestore).toBe('episode:restore');
    expect(IPC.episodePurge).toBe('episode:purge');
    expect(IPC.templatesList).toBe('templates:list');
    expect(IPC.templatesSave).toBe('templates:save');
    expect(IPC.templatesApply).toBe('templates:apply');
    expect(IPC.entitiesFindUsages).toBe('entities:findUsages');
    expect(IPC.catalogListModels).toBe('catalog:listModels');
    expect(IPC.computeInterruptComfy).toBe('compute:interruptComfy');
    expect(IPC.colabPoolSnapshot).toBe('colab:poolSnapshot');
    expect(IPC.colabPoolSweep).toBe('colab:poolSweep');
    expect(IPC.colabPoolConfig).toBe('colab:poolConfig');
    expect(IPC.evComfyPreview).toBe('ev:comfyPreview');
    expect(IPC.remakeLoad).toBe('remake:load');
    expect(IPC.remakeSave).toBe('remake:save');
    expect(IPC.remakeDetectCuts).toBe('remake:detectCuts');
    expect(IPC.remakeCompile).toBe('remake:compile');
    expect(IPC.interactiveLoad).toBe('interactive:load');
    expect(IPC.interactiveSave).toBe('interactive:save');
    expect(IPC.interactiveValidate).toBe('interactive:validate');
    expect(IPC.interactiveSimulate).toBe('interactive:simulate');
    expect(IPC.interactiveExportHtml).toBe('interactive:exportHtml');
    expect(IPC.interactiveExportZip).toBe('interactive:exportZip');
    expect(IPC.stage3dLoad).toBe('stage3d:load');
    expect(IPC.stage3dSave).toBe('stage3d:save');
    expect(IPC.stage3dSnapshot).toBe('stage3d:snapshot');
    expect(IPC.stage3dProbeSculta).toBe('stage3d:probeSculta');
  });

  it('ProviderRegistry registers WaveSpeedProvider alongside all 6 existing providers', () => {
    const { providers } = makeTempEnv();
    const expectedKinds: ProviderKind[] = [
      'comfyui',
      'minimax',
      'gemini',
      'atlascloud',
      'fal',
      'openai_compat',
      'wavespeed',
    ];
    for (const kind of expectedKinds) {
      expect(providers.getProvider(kind).kind).toBe(kind);
    }
    expect(providers.getProvider('wavespeed')).toBeInstanceOf(WaveSpeedProvider);
  });

  it('DirectorRuntime.listSkills() loads all 18 skills with parsed category frontmatter', async () => {
    const { director } = makeTempEnv();
    const skills = await director.listSkills();
    expect(skills).toHaveLength(18);
    for (const skill of skills) {
      expect(typeof skill.category).toBe('string');
      expect(skill.category!.length).toBeGreaterThan(0);
    }
    const categories = new Set(skills.map((s) => s.category));
    expect(categories).toEqual(
      new Set(['短剧漫剧', '专业影视', '商业广告', '动漫游戏', '音乐MV', '通用技能']),
    );
  });

  it('CURATED_MODELS exports >= 54 entries including wavespeed and supports search', () => {
    expect(CURATED_MODELS.length).toBeGreaterThanOrEqual(54);
    expect(CURATED_MODELS.some((m) => m.providerKind === 'wavespeed')).toBe(true);
    expect(searchCuratedModels('wavespeed').length).toBeGreaterThan(0);
    expect(searchCuratedModels('').length).toBe(CURATED_MODELS.length);
  });

  it('CanvasNodeSchema accepts optional timeline clip edits on ShotMeta and sfx fields on MasterExportSettings', () => {
    const shotMeta: ShotMeta = {
      shotIndex: 1,
      sceneLabel: 'S01',
      dialogue: '你好',
      subtitles: [],
      audioDuckBgm: true,
      trimStartSec: 0.25,
      trimEndSec: 4.5,
      speed: 1.25,
      transition: 'dissolve',
      transitionDurationSec: 0.5,
      colorFilter: 'cinematic',
    };
    const master: MasterExportSettings = {
      width: 1280,
      height: 720,
      fps: 24,
      subtitleMode: 'soft',
      loudnessLufs: -16,
      bgmPath: null,
      bgmVolume: 0.3,
      sfxPath: 'library/voices/boom.wav',
      sfxVolume: 0.8,
    };
    expect(master.sfxVolume).toBe(0.8);
    const parsed = CanvasNodeSchema.parse({
      id: 'n-1',
      kind: 'Video',
      title: 'Shot 1',
      position: { x: 0, y: 0 },
      prompt: 'rainy street',
      shotMeta,
    });
    expect(parsed.shotMeta?.colorFilter).toBe('cinematic');
  });

  it('ColabSessionPool integrates with runner for slot allocation, busy/idle tracking, and sweeping', async () => {
    let nowMs = 1_000_000;
    const runner = new FakeRunner();
    const pool = new ColabSessionPool(runner, {
      maxConcurrent: 2,
      idleTimeoutMs: 60_000,
      now: () => nowMs,
    });

    const slot = await pool.pickOrStartSession({ gpu: 'A100', preferredName: 'vf-a100-1' });
    expect(slot.name).toBe('vf-a100-1');
    pool.markBusy(slot.name, 'order-1');
    expect(pool.getSnapshot().slots[0].busy).toBe(true);

    nowMs += 120_000;
    expect(await pool.sweepIdleSessions()).toEqual([]); // busy slot is never swept

    pool.markIdle(slot.name);
    nowMs += 61_000;
    expect(await pool.sweepIdleSessions()).toEqual(['vf-a100-1']);
    expect(runner.stoppedNames).toEqual(['vf-a100-1']);
  });

  it('OrderManager exposes interruptEndpoint and emits Comfy preview/progress events via ComfyWsMonitor', async () => {
    const { root, db, store, providers } = makeTempEnv();
    const orders = new OrderManager(db, store, providers, { comfyWsCtor: FakeWebSocket });
    managers.push(orders);

    // An arbitrary endpoint must never receive an unscoped interrupt.
    const res = await orders.interruptEndpoint('http://127.0.0.1:8188/');
    expect(res).toEqual({ ok: false, status: 409 });

    // 2. ComfyWsMonitor attachment emits 'preview' on progress & binary preview frames
    let holdHistory = true;
    let submittedClient = '';
    const srv = createServer(async (req, httpRes) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      if (req.method === 'POST' && url.pathname === '/prompt') {
        let body = '';
        for await (const chunk of req) body += chunk.toString();
        submittedClient = JSON.parse(body).client_id;
        httpRes.writeHead(200, { 'content-type': 'application/json' });
        httpRes.end(JSON.stringify({ prompt_id: 'prompt-ws-1' }));
        return;
      }
      if (req.method === 'GET' && url.pathname.startsWith('/history/')) {
        httpRes.writeHead(200, { 'content-type': 'application/json' });
        httpRes.end(holdHistory ? '{}' : JSON.stringify({}));
        return;
      }
      if (req.method === 'GET' && url.pathname === '/queue') {
        httpRes.writeHead(200, { 'content-type': 'application/json' });
        httpRes.end(JSON.stringify({ queue_running: [[0, 'prompt-ws-1']], queue_pending: [] }));
        return;
      }
      httpRes.writeHead(404);
      httpRes.end();
    });
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    db.upsertProvider({
      providerId: 'comfy-ws',
      kind: 'comfyui',
      label: 'Comfy WS',
      enabled: true,
      config: {
        pollIntervalMs: 5_000,
        endpoints: [{ id: 'ep1', label: 'A100', baseUrl, cuPerHour: 13.1, enabled: true, allowLanHttp: true }],
      },
      secretRef: null,
      updatedAt: Date.now(),
    });

    const series = await store.createSeries({ name: 'WS Test' });
    const ep = await store.createEpisode(series.series.id, 'EP01');
    const imgRel = `episodes/${ep.episode.id}/assets/keyframes/ref.png`;
    mkdirSync(dirname(join(series.index.rootPath, imgRel)), { recursive: true });
    writeFileSync(join(series.index.rootPath, imgRel), Buffer.from('png'));
    const added = await store.mutateCanvas(series.series.id, ep.episode.id, ep.canvas.revision, [
      {
        type: 'addNode',
        node: {
          id: 'vid-ws',
          kind: 'Video',
          title: 'Shot WS',
          prompt: 'hello world',
          video: {
            mode: 'T2v',
            refImages: [],
            refAudios: [],
            nativeAudio: false,
            steps: 4,
            seed: 42,
            fps: 24,
            lengthFrames: 24,
            width: 512,
            height: 512,
          },
        },
      },
    ]);

    // Pre-mark status? No, use mock HTTP server directly via runWorkflow
    const previews: ComfyPreviewPayload[] = [];
    orders.on('preview', (ev: ComfyPreviewPayload) => previews.push(ev));

    const runRes = await orders.runWorkflow(series.series.id, ep.episode.id, {
      nodeIds: ['vid-ws'],
      providerId: 'comfy-ws',
    });
    expect(runRes.orderIds).toHaveLength(1);
    expect(added.canvas.nodes.some((n) => n.id === 'vid-ws')).toBe(true);
    void root;

    // Wait for async submit to open FakeWebSocket
    await vi.waitFor(() => {
      expect(FakeWebSocket.instances.length).toBeGreaterThanOrEqual(1);
    });
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toContain(`ws://127.0.0.1:${addr.port}/ws?clientId=`);

    await vi.waitFor(() => expect(submittedClient).toBeTruthy());
    expect(new URL(ws.url).searchParams.get('clientId')).toBe(submittedClient);
    // Progress frame
    ws.emitEvent('message', {
      data: JSON.stringify({ type: 'progress', data: { prompt_id: 'prompt-ws-1', value: 2, max: 4 } }),
    });
    // Binary JPEG preview frame (8-byte header: eventType=1, imageType=1 + payload)
    const bin = Buffer.alloc(12);
    bin.writeUInt32BE(1, 0);
    bin.writeUInt32BE(1, 4);
    bin.writeUInt32BE(0xffd8ffe0, 8);
    ws.emitEvent('message', { data: bin });

    expect(previews).toHaveLength(2);
    expect(previews[0]).toEqual({
      seriesId: series.series.id,
      episodeId: ep.episode.id,
      nodeId: 'vid-ws',
      promptId: 'prompt-ws-1',
      value: 2,
      max: 4,
    });
    expect(previews[1].previewDataUrl?.startsWith('data:image/jpeg;base64,')).toBe(true);

    holdHistory = false;
    orders.shutdown();
    expect(ws.closed).toBe(true);
  });

  it('registerIpcHandlers wires every invoke channel, theme hexes, pool config, and v5 engines', async () => {
    const { root, db, secrets, store, providers, orders, mcpServer, director } = makeTempEnv();
    const runner = new FakeRunner();
    const pool = new ColabSessionPool(runner, { maxConcurrent: 2, idleTimeoutMs: 600_000 });
    let currentPool: ColabSessionPool = pool;

    const { registerIpcHandlers } = await import('../src/main/ipc');
    const takeWebLaunch = vi.fn(() => false).mockReturnValueOnce(true);
    registerIpcHandlers({
      takeWebLaunch,
      db,
      secrets,
      store,
      providers,
      orders,
      director,
      mcpServer,
      agentClient: createMockAgentClient() as never,
      subtitleRenderer: {} as never,
      resourcesDir: RESOURCES_DIR,
      managedFfmpegDir: join(root, 'ffmpeg'),
      getFfmpegStatus: async () => ({
        source: 'missing',
        ffmpegPath: null,
        ffprobePath: null,
        version: null,
        hasLibass: false,
        encoders: [],
        preferredEncoder: null,
        managedAvailable: false,
      }),
      colabRunner: Object.assign(runner, { on: () => {} }) as never,
      colabPool: pool,
      setColabPool: (next) => {
        currentPool = next;
      },
    });

    expect(await invoke(IPC.webA100Launch)).toBe(true);
    expect(await invoke(IPC.webA100Launch)).toBe(false);

    // Every non-push IPC channel has a registered handler
    const pushChannels = new Set<string>([
      IPC.agentInteraction,
      IPC.evCanvasUpdated,
      IPC.evColabSessionUpdated,
      IPC.webA100Progress,
      IPC.evOrdersUpdated,
      IPC.evQueuePaused,
      IPC.evPoolIdle,
      IPC.evMediaProgress,
      IPC.evDirectorEvent,
      IPC.evDirectorRunStatus,
      IPC.evDirectorSpendApproval,
      IPC.evComfyPreview,
    ]);
    for (const ch of Object.values(IPC)) {
      if (pushChannels.has(ch)) continue;
      expect(ipcHandlers.has(ch), `expected handler for ${ch}`).toBe(true);
    }

    // Theme hexes (#131313 dark / #f5f5f7 light)
    await invoke(IPC.appSetTheme, 'dark');
    await invoke(IPC.appSetTheme, 'light');
    expect(backgroundColors).toEqual(['#131313', '#f5f5f7']);

    // Comfy preview push event forwarding
    const previewPayload: ComfyPreviewPayload = {
      seriesId: 's',
      episodeId: 'e',
      nodeId: 'n',
      value: 1,
      max: 4,
    };
    orders.emit('preview', previewPayload);
    expect(sentMessages).toContainEqual({ channel: IPC.evComfyPreview, payload: previewPayload });

    // Multi-sub-canvas + recycle bin + templates + findAssetUsages
    const series = await store.createSeries({ name: 'IPC Series' });
    const ep = await store.createEpisode(series.series.id, 'EP01');
    const createdCanvas = await invoke<{ summary: { id: string; title: string }; canvas: { revision: string; nodes: unknown[] } }>(
      IPC.canvasCreate,
      series.series.id,
      ep.episode.id,
      '分镜 B',
    );
    const listBefore = await invoke<Array<{ id: string }>>(IPC.canvasList, series.series.id, ep.episode.id);
    expect(listBefore.map((c) => c.id)).toContain(createdCanvas.summary.id);
    await invoke(IPC.canvasRename, series.series.id, ep.episode.id, createdCanvas.summary.id, '分镜 B-重命名');

    await invoke(
      IPC.episodeMutateCanvas,
      series.series.id,
      ep.episode.id,
      createdCanvas.canvas.revision,
      [{ type: 'addNode', node: { id: 'sub-txt', kind: 'Text', title: 'Sub Note', prompt: 'hi' } }],
      createdCanvas.summary.id,
    );
    const subDoc = await invoke<{ nodes: Array<{ id: string }> }>(
      IPC.episodeGetCanvas,
      series.series.id,
      ep.episode.id,
      createdCanvas.summary.id,
    );
    expect(subDoc.nodes.map((n) => n.id)).toEqual(['sub-txt']);

    // Templates
    const builtInTemplates = await invoke<WorkflowTemplateRecord[]>(IPC.templatesList, series.series.id);
    expect(builtInTemplates.length).toBeGreaterThanOrEqual(4);
    const savedTpl = await invoke<WorkflowTemplateRecord>(IPC.templatesSave, series.series.id, ep.episode.id, {
      name: '我的子画布模板',
      canvasId: createdCanvas.summary.id,
    });
    expect(savedTpl.builtIn).toBe(false);
    const applied = await invoke<{ canvas: { nodes: unknown[] } }>(
      IPC.templatesApply,
      series.series.id,
      ep.episode.id,
      savedTpl.id,
      { canvasId: 'main', offset: { x: 100, y: 50 } },
    );
    expect(applied.canvas.nodes.length).toBe(1);

    // delete sub-canvas
    expect(await invoke<boolean>(IPC.canvasDelete, series.series.id, ep.episode.id, createdCanvas.summary.id)).toBe(true);

    // Catalog
    const models = await invoke<CuratedModelEntry[]>(IPC.catalogListModels, 'wavespeed');
    expect(models.length).toBeGreaterThan(0);

    // Colab pool snapshot / config / sweep
    const snap0 = await invoke<ColabSessionPoolSnapshot>(IPC.colabPoolSnapshot);
    expect(snap0.maxConcurrent).toBe(2);
    const snap1 = await invoke<ColabSessionPoolSnapshot>(IPC.colabPoolConfig, { maxConcurrent: 4, idleTimeoutMs: 30_000 });
    expect(snap1.maxConcurrent).toBe(4);
    expect(snap1.idleTimeoutMs).toBe(30_000);
    expect(currentPool.getSnapshot().maxConcurrent).toBe(4);
    expect(await invoke<string[]>(IPC.colabPoolSweep)).toEqual([]);
    await invoke(IPC.colabPoolConfig, { maxConcurrent: 1 });
    await invoke(IPC.colabStartSession, { name: 'named', gpu: 'A100' });
    const afterStart = await invoke<ColabSessionPoolSnapshot>(IPC.colabPoolSnapshot);
    expect(afterStart.slots.map(slot => slot.name)).toContain('named');
    await expect(invoke(IPC.colabStartSession, { name: 'extra', gpu: 'A100' })).rejects.toThrow('上限');
    await invoke(IPC.colabPoolConfig, { maxConcurrent: 2, idleTimeoutMs: 0 });
    expect(await invoke<string[]>(IPC.colabPoolSweep)).toEqual(['named']);

    // Remake
    const remakeDoc0 = await invoke<RemakeDocument>(IPC.remakeLoad, series.series.id, ep.episode.id);
    remakeDoc0.shots = [
      {
        id: 's1',
        index: 1,
        startSec: 0,
        endSec: 2,
        durationSec: 2,
        notes: 'opening',
        promptDraft: 'wide shot',
        status: 'approved',
      },
    ];
    await invoke<RemakeDocument>(IPC.remakeSave, series.series.id, ep.episode.id, remakeDoc0);
    const compiled1 = await invoke<{ addedNodes: number }>(IPC.remakeCompile, series.series.id, ep.episode.id);
    expect(compiled1.addedNodes).toBe(3); // frame + video + editor
    // Second compile must succeed without colliding IDs
    const compiled2 = await invoke<{ addedNodes: number }>(IPC.remakeCompile, series.series.id, ep.episode.id);
    expect(compiled2.addedNodes).toBe(3);

    // Interactive Drama
    const story: InteractiveStory = {
      schemaVersion: 1,
      episodeId: ep.episode.id,
      title: '迷雾之夜',
      startNodeId: 'n1',
      nodes: [
        {
          id: 'n1',
          title: '开场',
          prompt: '推开门',
          videoRelPath: `episodes/${ep.episode.id}/assets/clips/intro.mp4`,
          isEnding: false,
          choices: [{ id: 'c1', label: '进入', targetNodeId: 'n2' }],
        },
        {
          id: 'n2',
          title: '结局',
          prompt: '真相大白',
          isEnding: true,
          endingLabel: '真结局',
          choices: [],
        },
      ],
      updatedAt: new Date().toISOString(),
    };
    const clipAbs = join(series.index.rootPath, `episodes/${ep.episode.id}/assets/clips/intro.mp4`);
    mkdirSync(dirname(clipAbs), { recursive: true });
    writeFileSync(clipAbs, Buffer.from('FAKE_MP4'));

    await invoke(IPC.interactiveSave, series.series.id, ep.episode.id, story);
    const loadedStory = await invoke<InteractiveStory>(IPC.interactiveLoad, series.series.id, ep.episode.id);
    expect(loadedStory.title).toBe('迷雾之夜');
    const validation = await invoke<InteractiveValidationResult>(IPC.interactiveValidate, loadedStory);
    expect(validation.valid).toBe(true);
    const sim = await invoke<InteractivePlaythroughResult>(IPC.interactiveSimulate, loadedStory, ['c1']);
    expect(sim.ended).toBe(true);
    expect(sim.endingLabel).toBe('真结局');

    const htmlOut = join(root, 'export', 'story.html');
    const htmlRes = await invoke<{ outPath: string; sizeBytes: number }>(
      IPC.interactiveExportHtml,
      series.series.id,
      ep.episode.id,
      htmlOut,
    );
    expect(existsSync(htmlRes.outPath)).toBe(true);
    expect(htmlRes.sizeBytes).toBeGreaterThan(100);
    expect(readFileSync(htmlOut, 'utf8')).toContain('data:video/mp4;base64,' + Buffer.from('FAKE_MP4').toString('base64'));

    const zipOut = join(root, 'export', 'story.zip');
    const zipRes = await invoke<{ outPath: string; sizeBytes: number }>(
      IPC.interactiveExportZip,
      series.series.id,
      ep.episode.id,
      zipOut,
    );
    expect(existsSync(zipRes.outPath)).toBe(true);
    const unzipped = unzipSync(readFileSync(zipOut));
    expect(Object.keys(unzipped)).toContain('index.html');
    expect(Object.keys(unzipped)).toContain('story.json');
    expect(Object.keys(unzipped).some((k) => k.startsWith('media/'))).toBe(true);

    // Stage3D
    const scene = await invoke<Stage3DScene>(IPC.stage3dLoad, series.series.id, ep.episode.id, 'stage-1');
    expect(scene.id).toBe('stage-1');
    scene.title = '夜戏片场';
    const savedScene = await invoke<Stage3DScene>(IPC.stage3dSave, series.series.id, ep.episode.id, scene);
    expect(savedScene.title).toBe('夜戏片场');
    const target = await store.createCanvas(series.series.id, ep.episode.id, '片场输出');
    const snap = await invoke<Stage3DSnapshot>(IPC.stage3dSnapshot, {
      canvasId: target.canvas.id,
      seriesId: series.series.id,
      episodeId: ep.episode.id,
      sceneId: 'stage-1',
      label: '机位 A',
      pngDataUrl: TINY_PNG_DATA_URL,
    });
    expect(existsSync(join(series.index.rootPath, snap.assetRelPath))).toBe(true);
    const withSnapshot = await store.getCanvas(series.series.id, ep.episode.id, target.canvas.id);
    expect(withSnapshot.nodes[0]).toMatchObject({
      kind: 'Stage3D', outputPath: snap.assetRelPath,
      stage3d: { sceneId: 'stage-1', snapshotPath: snap.assetRelPath },
    });
    const cameraA = withSnapshot.nodes[0];
    await store.mutateCanvas(
      series.series.id,
      ep.episode.id,
      withSnapshot.revision,
      [
        { type: 'addNode', node: { kind: 'Video', id: 'linked-shot', title: '赵近景' } },
        {
          type: 'addEdge',
          edge: { fromNodeId: cameraA.id, fromChannel: 'Image', toNodeId: 'linked-shot', toChannel: 'Image' },
        },
      ],
      target.canvas.id,
    );
    const snap2 = await invoke<Stage3DSnapshot>(IPC.stage3dSnapshot, {
      seriesId: series.series.id, episodeId: ep.episode.id, canvasId: target.canvas.id,
      sceneId: 'stage-1', label: '机位 B', pngDataUrl: TINY_PNG_DATA_URL,
    });
    const updated = await store.getCanvas(series.series.id, ep.episode.id, target.canvas.id);
    const cameras = updated.nodes.filter((n) => n.kind === 'Stage3D');
    expect(cameras).toHaveLength(2);
    expect(cameras[0].outputPath).toBe(snap.assetRelPath);
    expect(cameras[1].outputPath).toBe(snap2.assetRelPath);
    expect(cameras[1].position).not.toEqual(cameras[0].position);
    expect(cameras[1].stage3d?.snapshotId).toBe(snap2.id);
    expect(updated.nodes.find((n) => n.id === 'linked-shot')?.stale).toBe(false);
    const { resolveNodeInputs } = await import('../src/main/orders/fingerprint');
    expect(resolveNodeInputs(updated.nodes.find((n) => n.id === 'linked-shot')!, updated).refImages).toEqual([
      snap.assetRelPath,
    ]);
    const sculta = await invoke<ScultaProbeResult>(IPC.stage3dProbeSculta);
    expect(typeof sculta.available).toBe('boolean');

    // Asset usages
    const usages = await invoke<AssetUsageRecord[]>(IPC.entitiesFindUsages, series.series.id, 'missing.png');
    expect(Array.isArray(usages)).toBe(true);

    // Recycle bin
    const trashed = await invoke<{ episodeId: string }>(IPC.episodeTrash, series.series.id, ep.episode.id);
    expect(trashed.episodeId).toBe(ep.episode.id);
    expect((await invoke<Array<{ episodeId: string }>>(IPC.episodeListTrashed, series.series.id)).length).toBe(1);
    const restored = await invoke<{ id: string }>(IPC.episodeRestore, series.series.id, ep.episode.id);
    expect(restored.id).toBe(ep.episode.id);
    await invoke(IPC.episodeTrash, series.series.id, ep.episode.id);
    expect(await invoke<boolean>(IPC.episodePurge, series.series.id, ep.episode.id)).toBe(true);
  });

  it('SQLite schema remains userVersion === 1 and tableCount === 10', () => {
    const { db } = makeTempEnv();
    const status = db.getStatus();
    expect(status.userVersion).toBe(1);
    expect(status.tableCount).toBe(10);
  });
});

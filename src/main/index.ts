import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, nativeTheme } from 'electron';
import { IPC } from '@shared/ipc';
import { ColabCliRunner } from './compute/colab-cli';
import { ColabSessionPool } from './compute/colab-pool';
import { VideoFlowDb } from './db';
import { AgentWorkerClient } from './director/agent-client';
import { runPhase1Smoke } from './director/phase1-smoke';
import {WritingEngine} from './director/writing';
import { DirectorRuntime } from './director/runtime';
import { runPhase0Smoke } from './director/smoke';
import { registerIpcHandlers } from './ipc';
import { currentPlatformKey, loadFfmpegManifest, probeCapabilities, resolveFfmpeg } from './media/ffmpeg';
import { stopRecording } from './media/window-recording';
import { ElectronSubtitleRenderer } from './media/subtitle-renderer';
import { registerStudioTools } from './mcp/studio-tools';
import { LocalMcpServer, registerPhase0Tools } from './mcp/server';
import { OrderManager } from './orders/manager';
import { registerMediaProtocol, registerMediaScheme } from './protocol/media';
import { ProviderRegistry } from './providers/registry';
import { ElectronSecretStore } from './secrets/electron';
import { StudioStore } from './studio/store';

const MAIN_DIR = dirname(fileURLToPath(import.meta.url));

// Must be called synchronously before app.whenReady()
registerMediaScheme();

if (process.env.VIDEOFLOW_USER_DATA_DIR && process.env.VIDEOFLOW_USER_DATA_DIR.trim() !== '') {
  app.setPath('userData', process.env.VIDEOFLOW_USER_DATA_DIR.trim());
}

let db: VideoFlowDb | null = null;
let mcpServer: LocalMcpServer | null = null;
let agentClient: AgentWorkerClient | null = null;
let orderManager: OrderManager | null = null;
let subtitleRenderer: ElectronSubtitleRenderer | null = null;
let colabRunner: ColabCliRunner | null = null;
let colabPool: ColabSessionPool | null = null;
let reviewService: ReturnType<typeof registerIpcHandlers> | undefined;
let cleanupStarted = false;
let cleanupDone = false;

async function cleanupResources(): Promise<void> {
  if (cleanupDone) {
    return;
  }
  reviewService?.stop();
  await stopRecording();
  const activeOrders = orderManager;
  const activeSub = subtitleRenderer;
  const activeColabPool = colabPool;
  const activeColab = colabRunner;
  const activeAgent = agentClient;
  const activeMcp = mcpServer;
  const activeDb = db;
  orderManager = null;
  subtitleRenderer = null;
  colabPool = null;
  colabRunner = null;
  agentClient = null;
  mcpServer = null;
  db = null;

  activeOrders?.shutdown();
  activeColabPool?.stopWatchdog();
  activeColabPool?.removeAllListeners();
  await Promise.allSettled([
    activeColab ? activeColab.disposeAll() : Promise.resolve(),
    activeSub ? activeSub.dispose() : Promise.resolve(),
    activeAgent ? activeAgent.shutdown(1500) : Promise.resolve(),
    activeMcp ? activeMcp.stop() : Promise.resolve(),
  ]);
  activeDb?.close();
  cleanupDone = true;
}

function createMainWindow(isDark: boolean): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    show: false,
    title: 'VideoFlow',
    backgroundColor: isDark ? '#131313' : '#f5f5f7',
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          trafficLightPosition: { x: 16, y: 15 },
        }
      : { autoHideMenuBar: true }),
    webPreferences: {
      preload: join(MAIN_DIR, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once('ready-to-show', () => {
    win.show();
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    void win.loadFile(join(MAIN_DIR, '../renderer/index.html'));
  }

  return win;
}

async function bootstrap(): Promise<void> {
  let launchA100 = process.argv.includes('--web-a100');
  const takeWebLaunch = () => {
    const requested = launchA100;
    launchA100 = false;
    return requested;
  };
  if (!app.requestSingleInstanceLock({ launchA100 })) {
    app.exit(0);
    return;
  }
  app.on('second-instance', (_event, _argv, _directory, extra) => {
    const requested = (extra as { launchA100?: unknown } | null)?.launchA100 === true;
    if (requested) launchA100 = true;
    const win = BrowserWindow.getAllWindows().find(w => !w.isDestroyed() && w.isVisible());
    if (win?.isMinimized()) win.restore();
    if (win) {
      win.focus();
      if (requested) win.webContents.send(IPC.webA100Launch);
    }
    else if (app.isReady()) app.emit('activate', {}, false);
  });
  await app.whenReady();

  const userDataDir = app.getPath('userData');
  const resourcesDir = app.isPackaged
    ? join(process.resourcesPath, 'resources')
    : join(MAIN_DIR, '../../resources');
  const managedFfmpegDir = join(userDataDir, 'tools', 'ffmpeg');

  const localDb = new VideoFlowDb(join(userDataDir, 'videoflow.db'));
  db = localDb;
  registerMediaProtocol(localDb);

  const secrets = new ElectronSecretStore(join(userDataDir, 'secrets.json'));
  const store = new StudioStore(localDb);
  const providers = new ProviderRegistry(localDb, secrets);
  const orders = new OrderManager(localDb, store, providers);
  orderManager = orders;
  await orders.recoverInterruptedWork();

  const localMcp = new LocalMcpServer();
  mcpServer = localMcp;

  const worker = new AgentWorkerClient(join(MAIN_DIR, 'agent-worker.js'));
  agentClient = worker;

  const subRenderer = new ElectronSubtitleRenderer();
  subtitleRenderer = subRenderer;

  const localColab = new ColabCliRunner();
  colabRunner = localColab;
  const savedPoolMax = localDb.getSetting<number>('colab.pool.maxConcurrent');
  const savedPoolIdle = localDb.getSetting<number>('colab.pool.idleTimeoutMs');
  const localColabPool = new ColabSessionPool(localColab, {
    maxConcurrent:
      typeof savedPoolMax === 'number' && Number.isFinite(savedPoolMax) && savedPoolMax >= 0
        ? Math.floor(savedPoolMax)
        : 2,
    idleTimeoutMs:
      typeof savedPoolIdle === 'number' && Number.isFinite(savedPoolIdle) && savedPoolIdle >= 0
        ? savedPoolIdle
        : 15 * 60_000,
  });
  colabPool = localColabPool;

  const getFfmpegStatus = async () => {
    const manualFfmpeg = localDb.getSetting<string>('ffmpeg.manualPath');
    const manualFfprobe = localDb.getSetting<string>('ffprobe.manualPath');
    const resolved = resolveFfmpeg({ manualFfmpeg, manualFfprobe, managedDir: managedFfmpegDir });
    const manifestPath = join(resourcesDir, 'ffmpeg-manifest.json');
    let note: string | null = null;
    let managedDownloadAvailable = false;
    if (existsSync(manifestPath)) {
      try {
        const m = await loadFfmpegManifest(manifestPath);
        note = m.note ?? null;
        managedDownloadAvailable = Boolean(m.platforms[currentPlatformKey()]);
      } catch {
        note = null;
      }
    }
    const managedAvailable = existsSync(
      join(managedFfmpegDir, 'current', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'),
    );
    const status = await probeCapabilities(resolved.ffmpegPath, resolved.ffprobePath, resolved.source, note, managedAvailable);
    return { ...status, managedDownloadAvailable };
  };

  if (process.env.VIDEOFLOW_PHASE0_SMOKE === '1') {
    app.dock?.hide();
    registerPhase0Tools(localMcp, async () => {
      const adapters = await worker.listAdapters();
      return {
        db: localDb.getStatus(),
        adaptersCount: adapters.length,
        mcpToolCount: localMcp.getStatus().toolCount,
      };
    });
    await localMcp.start();
    await worker.start(join(userDataDir, 'agent-runtime'));
    const mockAcpScript = process.env.VIDEOFLOW_MOCK_ACP;
    if (!mockAcpScript) {
      throw new Error('VIDEOFLOW_MOCK_ACP is required when VIDEOFLOW_PHASE0_SMOKE=1');
    }
    const nodeBin = process.env.VIDEOFLOW_NODE_BIN || process.execPath;
    const workDir = mkdtempSync(join(tmpdir(), 'videoflow-smoke-cwd-'));
    try {
      const result = await runPhase0Smoke({
        agentClient: worker,
        mcpServer: localMcp,
        db: localDb,
        nodeBin,
        mockAcpScript,
        workDir,
      });
      process.stdout.write(`PHASE0_SMOKE_RESULT:${JSON.stringify(result)}\n`);
    } finally {
      rmSync(workDir, { recursive: true, force: true });
      await cleanupResources();
    }
    app.exit(0);
    return;
  }

  const director = new DirectorRuntime({
    db: localDb,
    store,
    secrets,
    mcpServer: localMcp,
    agentClient: worker,
    writer:new WritingEngine(join(userDataDir,'local-director-path.txt'),localDb,providers),
    skillsDir: join(resourcesDir, 'skills'),
    codexRelay: { resourcesDir, mainDir: MAIN_DIR },
    localSkillsDir: join(userDataDir, 'skills'),
  });

  registerStudioTools(localMcp, {
    db: localDb,
    store,
    providers,
    orders,
    getFfmpegStatus,
    getAdaptersCount: async () => (await worker.listAdapters()).length,
    getSubtitleRenderer: () => subRenderer,
    requestSpendApproval: (req) => director.requestSpendApproval(req),
    offerImage:(binding,request)=>director.offerImage(binding,request),
    getTurnSpend: (key) => director.getTurnSpend(key),
    addTurnSpend: (key, cu, usd) => director.addTurnSpend(key, cu, usd),
    getRunIdForBinding: (binding) => director.getActiveRunIdForBinding(binding) ?? 'mcp',
    onMutated: (seriesId, episodeId, kind) => {
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed()) {
          win.webContents.send(IPC.evCanvasUpdated, { seriesId, episodeId, kind });
        }
      }
    },
  });

  await localMcp.start();
  await worker.start(join(userDataDir, 'agent-runtime'));
  await director.ensureDefaultInstances();
  orders.startWatchdog();

  if (process.env.VIDEOFLOW_PHASE1_SMOKE === '1') {
    app.dock?.hide();
    const mockAcpScript = process.env.VIDEOFLOW_MOCK_ACP;
    if (!mockAcpScript) {
      throw new Error('VIDEOFLOW_MOCK_ACP is required when VIDEOFLOW_PHASE1_SMOKE=1');
    }
    const nodeBin = process.env.VIDEOFLOW_NODE_BIN || process.execPath;
    const tempRoot = mkdtempSync(join(tmpdir(), 'videoflow-p1-smoke-'));
    try {
      registerIpcHandlers({
        db: localDb,
        secrets,
        store,
        providers,
        orders,
        director,
        mcpServer: localMcp,
        agentClient: worker,
        takeWebLaunch,
        subtitleRenderer: subRenderer,
        resourcesDir,
        managedFfmpegDir,
        getFfmpegStatus,
      });
      const result = await runPhase1Smoke({
        db: localDb,
        store,
        mcpServer: localMcp,
        agentClient: worker,
        director,
        subtitleRenderer: subRenderer,
        getFfmpegStatus,
        nodeBin,
        mockAcpScript,
        tempRoot,
        preloadPath: join(MAIN_DIR, '../preload/index.cjs'),
        rendererHtmlPath: join(MAIN_DIR, '../renderer/index.html'),
      });
      process.stdout.write(`PHASE1_SMOKE_RESULT:${JSON.stringify(result)}\n`);
    } finally {
      rmSync(tempRoot, { recursive: true, force: true });
      await cleanupResources();
    }
    app.exit(0);
    return;
  }

  const savedThemeRaw = localDb.getSetting<string>('ui.theme');
  const savedTheme = savedThemeRaw === 'light' || savedThemeRaw === 'system' ? savedThemeRaw : 'dark';
  nativeTheme.themeSource = savedTheme;
  const resolveIsDark = () => nativeTheme.shouldUseDarkColors;

  reviewService = registerIpcHandlers({
    takeWebLaunch,
    reviewWorkerPath: join(MAIN_DIR, 'continuity-worker.js'),
    db: localDb,
    secrets,
    store,
    providers,
    orders,
    director,
    mcpServer: localMcp,
    agentClient: worker,
    subtitleRenderer: subRenderer,
    resourcesDir,
    managedFfmpegDir,
    getFfmpegStatus,
    colabRunner: localColab,
    colabPool: localColabPool,
    setColabPool: (next) => {
      colabPool = next;
    },
  });
  localColabPool.startWatchdog();
  createMainWindow(resolveIsDark());

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow(resolveIsDark());
    }
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (cleanupDone || cleanupStarted) {
    return;
  }
  event.preventDefault();
  cleanupStarted = true;
  void cleanupResources().finally(() => {
    app.quit();
  });
});

bootstrap().catch(async (err) => {
  process.stderr.write(`VideoFlow bootstrap failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`);
  await cleanupResources();
  app.exit(1);
});

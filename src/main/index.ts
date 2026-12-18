import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow } from 'electron';
import { VideoFlowDb } from './db';
import { AgentWorkerClient } from './director/agent-client';
import { runPhase0Smoke } from './director/smoke';
import { registerIpcHandlers } from './ipc';
import { LocalMcpServer, registerPhase0Tools } from './mcp/server';

const MAIN_DIR = dirname(fileURLToPath(import.meta.url));

if (process.env.VIDEOFLOW_USER_DATA_DIR && process.env.VIDEOFLOW_USER_DATA_DIR.trim() !== '') {
  app.setPath('userData', process.env.VIDEOFLOW_USER_DATA_DIR.trim());
}

let db: VideoFlowDb | null = null;
let mcpServer: LocalMcpServer | null = null;
let agentClient: AgentWorkerClient | null = null;
let cleanupStarted = false;
let cleanupDone = false;

async function cleanupResources(): Promise<void> {
  if (cleanupDone) {
    return;
  }
  const activeAgent = agentClient;
  const activeMcp = mcpServer;
  const activeDb = db;
  agentClient = null;
  mcpServer = null;
  db = null;

  await Promise.allSettled([
    activeAgent ? activeAgent.shutdown(1500) : Promise.resolve(),
    activeMcp ? activeMcp.stop() : Promise.resolve(),
  ]);
  activeDb?.close();
  cleanupDone = true;
}

function createMainWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1120,
    height: 740,
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'VideoFlow',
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
  await app.whenReady();

  const userDataDir = app.getPath('userData');
  const localDb = new VideoFlowDb(join(userDataDir, 'videoflow.db'));
  db = localDb;

  const localMcp = new LocalMcpServer();
  mcpServer = localMcp;

  const worker = new AgentWorkerClient(join(MAIN_DIR, 'agent-worker.js'));
  agentClient = worker;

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

  if (process.env.VIDEOFLOW_PHASE0_SMOKE === '1') {
    app.dock?.hide();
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

  registerIpcHandlers({ db: localDb, mcpServer: localMcp, agentClient: worker });
  createMainWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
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

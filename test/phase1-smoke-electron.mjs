import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const projectDir = resolve(__dirname, '..');
const electronBin = join(
  projectDir,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron.cmd' : 'electron',
);
const mockAcpScript = join(projectDir, 'test', 'fixtures', 'mock-acp-mcp.mjs');
const userDataDir = mkdtempSync(join(tmpdir(), 'videoflow-phase1-e2e-'));

const MARKER = 'PHASE1_SMOKE_RESULT:';

function runSmoke() {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(electronBin, ['.'], {
      cwd: projectDir,
      env: {
        ...process.env,
        VIDEOFLOW_PHASE1_SMOKE: '1',
        VIDEOFLOW_USER_DATA_DIR: userDataDir,
        VIDEOFLOW_NODE_BIN: process.execPath,
        VIDEOFLOW_MOCK_ACP: mockAcpScript,
        ELECTRON_ENABLE_LOGGING: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let stdout = '';
    let stderr = '';

    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      rejectPromise(
        new Error(`Electron Phase 1 smoke timed out after 60s\nstdout:\n${stdout}\nstderr:\n${stderr}`),
      );
    }, 60_000);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

try {
  const { code, stdout, stderr } = await runSmoke();
  if (code !== 0) {
    throw new Error(`Electron exited with code ${code}\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  }
  const line = stdout.split(/\r?\n/).find((entry) => entry.startsWith(MARKER));
  assert.ok(line, `Missing ${MARKER} in stdout:\n${stdout}\nstderr:\n${stderr}`);
  const result = JSON.parse(line.slice(MARKER.length));

  assert.equal(result.ok, true);
  assert.equal(result.mcpToolCount, 10);
  assert.ok(result.mcpSchemaBytes <= 8192);
  assert.equal(result.batchJobCount, 2);
  assert.equal(result.batchShards, 2);
  assert.ok(result.subtitlePngBytes > 500);
  assert.equal(result.directorRunStatus, 'completed');
  assert.equal(result.rangeStatus, 206);
  assert.equal(result.rangeLen, 16);
  assert.equal(result.browserConsoleErrors, 0);
  assert.equal(result.adaptersCount, 7);

  console.log(`${MARKER}${JSON.stringify(result)}`);
} finally {
  rmSync(userDataDir, { recursive: true, force: true });
}

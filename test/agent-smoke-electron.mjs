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
const userDataDir = mkdtempSync(join(tmpdir(), 'videoflow-e2e-'));

const MARKER = 'PHASE0_SMOKE_RESULT:';

function runSmoke() {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(electronBin, ['.'], {
      cwd: projectDir,
      env: {
        ...process.env,
        VIDEOFLOW_PHASE0_SMOKE: '1',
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
      rejectPromise(new Error(`Electron Phase 0 smoke timed out after 30s\nstdout:\n${stdout}\nstderr:\n${stderr}`));
    }, 30_000);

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
  const line = stdout
    .split(/\r?\n/)
    .find((entry) => entry.startsWith(MARKER));
  assert.ok(line, `Missing ${MARKER} in stdout:\n${stdout}\nstderr:\n${stderr}`);
  const result = JSON.parse(line.slice(MARKER.length));

  assert.equal(result.ok, true);
  assert.equal(result.db.userVersion, 1);
  assert.equal(result.db.journalMode, 'wal');
  assert.equal(result.db.tableCount, 10);
  assert.equal(result.db.indexCount, 3);
  assert.equal(result.db.roundtripMatched, true);
  assert.deepEqual(result.adapters, ['acp', 'claude', 'codex', 'cursor', 'muse', 'opencode', 'pi']);
  assert.equal(result.mockDetectAvailable, true);
  assert.equal(result.interactionsResolved, 1);
  assert.equal(result.stopReason, 'end_turn');
  assert.equal(result.doctorOutputMatched, true);
  assert.equal(result.revokedTokenStatus, 401);
  assert.ok(result.crashCountAfterRecovery >= 1);
  assert.equal(result.adaptersAfterRecovery, 7);

  console.log(`${MARKER}${JSON.stringify(result)}`);
} finally {
  rmSync(userDataDir, { recursive: true, force: true });
}

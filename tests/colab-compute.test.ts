import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { Hono } from 'hono';
import { ColabCliRunner, sanitizeSessionName } from '../server/colab/colab-runner.ts';
import {
  isWebSession,
  parseWebAssignment,
  supportsWebProxyAttach,
  withWebConfig,
} from '../server/colab/colab-web.ts';
import { registerLocalComputeRoutes } from '../server/colab/routes.ts';
import { createServer } from '../server/index.ts';
import { ProviderService } from '../server/providers/store.ts';

function fakeChildProcess(): ChildProcess & EventEmitter {
  const child = new EventEmitter() as ChildProcess & EventEmitter;
  Object.assign(child, {
    pid: 999999,
    exitCode: null,
    signalCode: null,
    kill() {
      Object.assign(child, { exitCode: 0 });
      child.emit('exit', 0, null);
      return true;
    },
  });
  return child;
}

describe('Google Colab GPU compute integration', () => {
  it('validates session names, parses web assignments, and checks CLI version gate', async () => {
    assert.equal(sanitizeSessionName('otv_gpu-01'), 'otv_gpu-01');
    assert.throws(() => sanitizeSessionName('bad name; rm -rf /'));

    const web = parseWebAssignment('[?] m-s-abc123def | Hardware: L4 | Variant: GPU | Status: idle');
    assert.ok(web);
    assert.equal(isWebSession(web.name), true);
    assert.equal(web.gpu, 'L4');
    assert.equal(parseWebAssignment('[?] m-s-abc123def | Hardware: CPU | Variant: DEFAULT'), null);

    assert.equal(supportsWebProxyAttach('colab 0.8.0'), false);
    assert.equal(supportsWebProxyAttach('colab 0.8.1'), true);
    assert.equal(supportsWebProxyAttach('0.9.2'), true);
    assert.equal(supportsWebProxyAttach(null), false);

    let capturedPath = '';
    await withWebConfig(web, async (configPath) => {
      capturedPath = configPath;
      const st = statSync(configPath);
      if (process.platform !== 'win32') {
        assert.equal(st.mode & 0o777, 0o600);
      }
      const parsed = JSON.parse(readFileSync(configPath, 'utf8')) as Record<string, { endpoint: string; accelerator: string }>;
      assert.equal(parsed[web.name]?.endpoint, 'm-s-abc123def');
      assert.equal(parsed[web.name]?.accelerator, 'L4');
    });
    assert.equal(existsSync(capturedPath), false);
  });

  it('detects binaries, parses CLI/web sessions, computes single-session rate, and handles allocation failures', async () => {
    const calls: string[][] = [];
    let usageOutput = 'Active assignments: 1\nUsage rate: 2.73 /hr\n';
    let sessionsOutput = [
      'Name       Status     Hardware',
      '[otv-l4]   running    Hardware: L4',
      '[?] m-s-web999 | Hardware: A100 | Variant: GPU',
    ].join('\n');
    let nextNewError: Error | null = null;

    const runner = new ColabCliRunner({
      findBinaryFn: (name) => (name === 'colab' || name === 'ssh' || name === 'uv' ? `/mock/bin/${name}` : null),
      execCommandFn: async (_file, args) => {
        calls.push(args);
        if (args[0] === 'version') return { stdout: 'colab 0.8.1\n', stderr: '' };
        if (args[0] === 'sessions') return { stdout: sessionsOutput, stderr: '' };
        if (args[0] === 'usage') return { stdout: usageOutput, stderr: '' };
        if (args[0] === 'new') {
          if (nextNewError) throw nextNewError;
          return { stdout: 'Allocated', stderr: '' };
        }
        return { stdout: 'ok', stderr: '' };
      },
      spawnFn: () => fakeChildProcess(),
      waitForEngineFn: async () => ({ engine: 'comfyui', ready: true, version: '0.49.0', device: 'L4', running: 0, pending: 0 }),
    });

    const detection = await runner.detect();
    assert.equal(detection.installed, true);
    assert.equal(detection.version, 'colab 0.8.1');
    assert.equal(detection.sshInstalled, true);
    assert.equal(detection.uvInstalled, true);

    const sessions = await runner.listSessions();
    assert.equal(sessions.length, 2);
    const cliSession = sessions.find((s) => s.name === 'otv-l4');
    const webSession = sessions.find((s) => s.web);
    assert.equal(cliSession?.gpu, 'L4');
    assert.equal(webSession?.gpu, 'A100');

    assert.equal(await runner.singleSessionRate(), 2.73);
    usageOutput = 'Active assignments: 2\nUsage rate: 15.00 /hr\n';
    assert.equal(await runner.singleSessionRate(), null);

    // Web sessions reject stopSession and never allocate when missing
    await assert.rejects(() => runner.stopSession(webSession!.name), /Colab Web/);

    // HTTP 503 error translation
    nextNewError = Object.assign(new Error('Command failed'), { code: 1, stderr: 'HTTP 503 Service Unavailable', stdout: '' });
    await assert.rejects(() => runner.startSession({ name: 'otv-a100', gpu: 'A100' }), /HTTP 503/);

    // Disappeared web session is removed cleanly and refuses to allocate a new runtime
    sessionsOutput = '[otv-l4] running Hardware: L4\n';
    const afterRefresh = await runner.listSessions();
    assert.equal(afterRefresh.some((s) => s.web), false);
    const callsBefore = calls.length;
    await assert.rejects(() => runner.startPortForward({ name: webSession!.name, engine: 'comfyui' }), /No new session was allocated/);
    assert.equal(calls.slice(callsBefore).some((a) => a[0] === 'new'), false);
  });

  it('attaches web GPU runtime without -s flag and forwards to mock ComfyUI via API route', async (t) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-colab-route-'));
    const mockComfy = createHttpServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/system_stats') {
        res.end(JSON.stringify({ system: { comfyui_version: '0.49.0' }, devices: [{ name: 'NVIDIA L4' }] }));
        return;
      }
      if (req.url === '/queue') {
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }));
        return;
      }
      res.statusCode = 404;
      res.end('{}');
    });
    await new Promise<void>((resolve) => mockComfy.listen(0, '127.0.0.1', resolve));
    const addr = mockComfy.address();
    assert.ok(addr && typeof addr !== 'string');

    let capturedProxyCommand = '';
    const webLine = '[?] m-s-liveweb01 | Hardware: L4 | Variant: GPU';
    const parsedWeb = parseWebAssignment(webLine)!;
    const runner = new ColabCliRunner({
      findBinaryFn: (name) => (name === 'colab' || name === 'ssh' ? `/mock/bin/${name}` : null),
      execCommandFn: async (_file, args) => {
        if (args[0] === 'version') return { stdout: 'colab 0.8.1\n', stderr: '' };
        if (args[0] === 'sessions') return { stdout: `${webLine}\n`, stderr: '' };
        if (args[0] === 'usage') return { stdout: 'Active assignments: 1\nUsage rate: 2.73 /hr\n', stderr: '' };
        return { stdout: '', stderr: '' };
      },
      spawnFn: (_cmd, args) => {
        capturedProxyCommand = args.find((a) => a.startsWith('ProxyCommand=')) ?? '';
        return fakeChildProcess();
      },
    });

    const providers = new ProviderService(path.join(tmp, 'config.json'));
    const api = new Hono();
    registerLocalComputeRoutes({
      api,
      runner,
      providers,
      repoRoot: path.resolve('.'),
      initialPolicy: undefined,
      h3Enabled: () => true,
      unavailable: (c) => c.json({ error: 'disabled' }, 503),
    });

    t.after(async () => {
      await runner.disposeAll();
      await new Promise<void>((resolve) => mockComfy.close(() => resolve()));
      await rm(tmp, { recursive: true, force: true });
    });

    const statusRes = await api.request('/colab/status?refresh=true');
    assert.equal(statusRes.status, 200);
    const statusJson = (await statusRes.json()) as { singleSessionCuPerHour: number | null; sessions: Array<{ name: string; web?: boolean }> };
    assert.equal(statusJson.singleSessionCuPerHour, 2.73);
    assert.equal(statusJson.sessions[0]?.name, parsedWeb.name);
    assert.equal(statusJson.sessions[0]?.web, true);

    const fwdRes = await api.request('/colab/forward/start', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: parsedWeb.name,
        engine: 'comfyui',
        localPort: addr.port,
        autoConnect: true,
      }),
    });
    const fwdBody = (await fwdRes.json()) as {
      error?: string;
      session: { forwardedUrl: string; endpointHealth?: { version?: string; ready: boolean } };
      provider?: { id: string; enabled: boolean; baseUrl?: string };
      connectError?: string;
    };
    assert.equal(fwdRes.status, 200, JSON.stringify(fwdBody));
    const fwdJson = fwdBody;
    assert.equal(fwdJson.connectError, undefined);
    assert.equal(fwdJson.session.forwardedUrl, `http://127.0.0.1:${addr.port}`);
    assert.equal(fwdJson.session.endpointHealth?.ready, true);
    assert.equal(fwdJson.session.endpointHealth?.version, '0.49.0');
    assert.equal(fwdJson.provider?.id, 'local-minimax-h3');
    assert.equal(fwdJson.provider?.enabled, true);
    assert.equal(fwdJson.provider?.baseUrl, `http://127.0.0.1:${addr.port}`);
    assert.ok(capturedProxyCommand.includes('--config'), `Expected --config in ProxyCommand: ${capturedProxyCommand}`);
    assert.equal(capturedProxyCommand.includes(' -s '), false, `Web GPU attach must not pass -s: ${capturedProxyCommand}`);

    // Verify server mounts /api/colab/status cleanly behind guardApiRequests
    const serverHandle = await createServer({
      projectsDir: path.join(tmp, 'projects'),
      configPath: path.join(tmp, 'server-config.json'),
      templatesPath: path.join(tmp, 'templates.json'),
      enableWatcher: false,
      writeRuntimeState: false,
    });
    t.after(() => serverHandle.close());
    const { url } = await serverHandle.listen(0, '127.0.0.1');
    const liveStatus = await fetch(`${url}/api/colab/status`);
    assert.equal(liveStatus.status, 200);
  });
});

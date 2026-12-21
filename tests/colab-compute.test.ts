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
import {
  buildRemoteH3DeployPython,
  selectH3ComponentsForPreset,
} from '../server/colab/colab-deploy.ts';
import { clearComfyObjectInfoCacheForTests, fetchComfyH3ObjectInfo, tryBuildNativeComfyH3Workflow } from '../server/colab/h3-comfy-workflow.ts';
import { createServer } from '../server/index.ts';
import { connectLocalH3Provider } from '../server/providers/h3-connect.ts';
import { resolveDefaultLocalVideoBinding } from '../server/providers/local-video-models.ts';
import { generateLocalVideo, listLocalVideoModels } from '../server/providers/local-video.ts';
import { callOpenTvMcpTool } from '../server/mcp/tools.ts';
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

  it('builds native ComfyUI 0.49+ MiniMax H3 graphs and handles legacy fallback cleanly', () => {
    assert.equal(tryBuildNativeComfyH3Workflow(null, {
      model: 'local/minimax-h3-fl2va',
      prompt: 'hi',
      width: 720,
      height: 1280,
      frames: 120,
      fps: 24,
      seed: 7,
      refImageNames: [],
    }), null);
    assert.equal(tryBuildNativeComfyH3Workflow({ FreeVideoGenerate: {} }, {
      model: 'local/minimax-h3-fl2va',
      prompt: 'hi',
      width: 720,
      height: 1280,
      frames: 120,
      fps: 24,
      seed: 7,
      refImageNames: [],
    }), null);

    const fullObjectInfo: Record<string, unknown> = {
      CreateVideo: {},
      SaveVideo: {},
      MiniMaxH3ImageToVideo: {},
      MiniMaxH3ReferenceToVideo: {},
      MiniMaxH3AddGuide: {},
      UNETLoader: {
        input: {
          required: {
            unet_name: [[
              'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
              'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
            ]],
          },
        },
      },
      LoraLoaderModelOnly: {
        input: {
          required: {
            lora_name: [[
              'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
              'minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors',
            ]],
          },
        },
      },
      CLIPLoader: { input: { required: { clip_name: [['qwen3vl_32b_minimax_h3_int8_convrot.safetensors']] } } },
      VAELoader: {
        input: {
          required: {
            vae_name: [[
              'minimax_h3_video_vae_int8_convrot.safetensors',
              'minimax_h3_audio_vae_fp32.safetensors',
            ]],
          },
        },
      },
    };

    const fl2v = tryBuildNativeComfyH3Workflow(fullObjectInfo, {
      model: 'local/minimax-h3-fl2va',
      prompt: 'Ocean waves at dawn',
      width: 720,
      height: 1280,
      frames: 120,
      fps: 24,
      seed: 42,
      firstFrameName: 'first.png',
      lastFrameName: 'last.png',
      refImageNames: [],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.ok(fl2v);
    assert.equal(fl2v['8']?.class_type, 'MiniMaxH3ImageToVideo');
    assert.equal(fl2v['8']?.inputs.width, 736);
    assert.equal(fl2v['8']?.inputs.height, 1280);
    assert.equal(fl2v['8']?.inputs.length, 124);
    assert.equal(fl2v['3']?.inputs.type, 'minimax');
    assert.equal(fl2v['12']?.inputs.steps, 8);
    assert.ok(fl2v['8']?.inputs.first_frame);
    assert.ok(fl2v['8']?.inputs.last_frame);

    const ref2v = tryBuildNativeComfyH3Workflow(fullObjectInfo, {
      model: 'local/minimax-h3-ref2va',
      prompt: 'Character walking through rain',
      width: 1280,
      height: 720,
      frames: 124,
      fps: 24,
      seed: 99,
      refImageNames: ['char_a.png', 'char_b.png'],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(ref2v['8']?.class_type, 'MiniMaxH3ReferenceToVideo');
    assert.ok(ref2v['8']?.inputs['ref_images.ref_image_0']);
    assert.ok(ref2v['8']?.inputs['ref_images.ref_image_1']);

    // Ref2VA-only server falls back cleanly even when caller requests fl2va with first frame
    const refOnlyInfo = structuredClone(fullObjectInfo);
    (refOnlyInfo.UNETLoader as { input: { required: { unet_name: string[][] } } }).input.required.unet_name[0] = [
      'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
    ];
    const fallback = tryBuildNativeComfyH3Workflow(refOnlyInfo, {
      model: 'local/minimax-h3-fl2va',
      prompt: 'First frame guided',
      width: 768,
      height: 1344,
      frames: 124,
      fps: 24,
      seed: 1,
      firstFrameName: 'anchor.png',
      refImageNames: [],
    }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(fallback['8']?.class_type, 'MiniMaxH3ReferenceToVideo');
    assert.equal(fallback['110']?.class_type, 'MiniMaxH3AddGuide');
  });

  it('builds deploy presets, runs /colab/deploy lifecycle, and guards SSH 429 recovery by queue state', async (t) => {
    assert.equal(selectH3ComponentsForPreset('recommended').length, 8);
    assert.equal(selectH3ComponentsForPreset('fl2va').length, 5);
    assert.equal(selectH3ComponentsForPreset('ref2va').length, 6);
    const cnPy = buildRemoteH3DeployPython({ preset: 'recommended', mirror: 'cn' });
    assert.ok(cnPy.includes('https://hf-mirror.com/Comfy-Org/MiniMax-H3/'));
    assert.ok(cnPy.includes('"aria2c": "aria2"'));

    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-colab-deploy-'));
    const mockComfy = createHttpServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/system_stats') {
        res.end(JSON.stringify({ system: { comfyui_version: '0.49.0' }, devices: [{ name: 'NVIDIA A100' }] }));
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

    const webLine = '[?] m-s-deploy01 | Hardware: A100 | Variant: GPU';
    const parsedWeb = parseWebAssignment(webLine)!;
    let queueRunning = 1;
    let sshAttempts = 0;
    const proxyHistory: string[] = [];

    const runner = new ColabCliRunner({
      findBinaryFn: (name) => (name === 'colab' || name === 'ssh' ? `/mock/bin/${name}` : null),
      execCommandFn: async (_file, args) => {
        if (args[0] === 'version') return { stdout: 'colab 0.8.1\n', stderr: '' };
        if (args[0] === 'sessions') return { stdout: `${webLine}\n`, stderr: '' };
        if (args[0] === 'usage') return { stdout: 'Active assignments: 1\nUsage rate: 9.59 /hr\n', stderr: '' };
        return { stdout: '', stderr: '' };
      },
      execPythonFn: async ({ pythonSource, onLine }) => {
        if (pythonSource.includes('[OTV_QUEUE]')) {
          return { stdout: `[OTV_QUEUE] ${JSON.stringify({ reachable: true, running: queueRunning, pending: 0 })}\n`, stderr: '' };
        }
        onLine?.('[OTV_PHASE] probing');
        onLine?.('[OTV_STEP] Reusing active ComfyUI 0.49.0');
        onLine?.('[OTV_PHASE] downloading_models');
        const done = '[OTV_DEPLOY_DONE] {"ok":true,"installedModels":["minimax_h3_fl2va_pruned_int8_convrot.safetensors"]}';
        onLine?.(done);
        return { stdout: `${done}\n`, stderr: '' };
      },
      spawnFn: (_cmd, args) => {
        proxyHistory.push(args.find((a) => a.startsWith('ProxyCommand=')) ?? '');
        const child = fakeChildProcess();
        const stderr = new EventEmitter();
        Object.assign(child, { stderr });
        sshAttempts += 1;
        if (sshAttempts === 1) {
          queueMicrotask(() => {
            stderr.emit('data', Buffer.from('HTTP 429 Already-active SSH session'));
            child.emit('exit', 255, null);
          });
        }
        return child;
      },
      waitForEngineFn: async (_url, _engine, isAlive) => {
        await new Promise((r) => setTimeout(r, 10));
        if (!isAlive()) throw new Error('ssh closed');
        return { engine: 'comfyui', ready: true, version: '0.49.0', device: 'NVIDIA A100', running: 0, pending: 0 };
      },
    });

    t.after(async () => {
      await runner.disposeAll();
      await new Promise<void>((resolve) => mockComfy.close(() => resolve()));
      await rm(tmp, { recursive: true, force: true });
    });

    // When remote queue_running > 0, HTTP 429 must fail closed instead of forcing disconnect
    await assert.rejects(
      () => runner.startPortForward({ name: parsedWeb.name, engine: 'comfyui', localPort: addr.port, forceSsh: true }),
      /active job/,
    );
    assert.equal(proxyHistory.some((p) => p.includes('--force')), false);

    // Reset attempt counter so attempt 2 hits 429 while queue is idle -> retries with --force and succeeds
    sshAttempts = 0;
    queueRunning = 0;
    proxyHistory.length = 0;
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

    const origForward = runner.startPortForward.bind(runner);
    runner.startPortForward = (opts) => origForward({ ...opts, localPort: addr.port });

    const deployRes = await api.request('/colab/deploy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: parsedWeb.name, preset: 'recommended', mirror: 'default' }),
    });
    assert.ok(deployRes.status === 200 || deployRes.status === 202);
    const done = await runner.deploy.waitForCurrent();
    assert.equal(done.phase, 'ready', done.error ?? '');
    assert.equal(done.providerConnected, true);
    assert.ok(proxyHistory.some((p) => p.includes('--force')), 'Expected --force retry after idle HTTP 429');
    assert.equal(done.installedModels?.length, 1);

    const statusRes = await api.request('/colab/deploy/status');
    const statusJson = (await statusRes.json()) as { deploy: { phase: string } };
    assert.equal(statusJson.deploy.phase, 'ready');
  });

  it('supports multi-reference images and voice audio on ComfyUI 0.49+ Ref2VA and exposes model capabilities', async (t) => {
    const providerCfg = {
      id: 'local-minimax-h3',
      kind: 'local-video' as const,
      name: 'Local MiniMax H3 (Free)',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8188',
      notes: 'engine=comfyui',
    };
    const models = listLocalVideoModels(providerCfg);
    const fl2va = models.find((m) => m.id === 'local/minimax-h3-fl2va');
    const ref2va = models.find((m) => m.id === 'local/minimax-h3-ref2va');
    assert.equal(fl2va?.capabilities?.maxInputImages, 2);
    assert.equal(ref2va?.capabilities?.maxInputImages, 9);

    const pngBytes = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    );
    const mp4Bytes = Buffer.from('000000186674797069736f6d0000020069736f6d6d703431', 'hex');
    const wavBytes = Buffer.alloc(46);
    wavBytes.write('RIFF', 0);
    wavBytes.writeUInt32LE(38, 4);
    wavBytes.write('WAVE', 8);
    wavBytes.write('fmt ', 12);
    wavBytes.writeUInt32LE(16, 16);
    wavBytes.writeUInt16LE(1, 20);
    wavBytes.writeUInt16LE(1, 22);
    wavBytes.writeUInt32LE(16000, 24);
    wavBytes.writeUInt32LE(32000, 28);
    wavBytes.writeUInt16LE(2, 32);
    wavBytes.writeUInt16LE(16, 34);
    wavBytes.write('data', 36);
    wavBytes.writeUInt32LE(2, 40);
    const uploads: string[] = [];
    let submittedPrompt: Record<string, { class_type: string; inputs: Record<string, unknown> }> | null = null;
    const objectInfo = {
      MiniMaxH3ImageToVideo: { input: { required: {} } },
      MiniMaxH3ReferenceToVideo: { input: { required: { ref_image_size: [['match', 'max']] } } },
      MiniMaxH3AddGuide: { input: { required: {} } },
      LoadAudio: { input: { required: {} } },
      CreateVideo: { input: { required: {} } },
      SaveVideo: { input: { required: {} } },
      UNETLoader: {
        input: {
          required: {
            unet_name: [['minimax_h3_fl2va_pruned_int8_convrot.safetensors', 'minimax_h3_ref2va_pruned_int8_convrot.safetensors']],
          },
        },
      },
      LoraLoaderModelOnly: {
        input: {
          required: {
            lora_name: [['minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', 'minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors']],
          },
        },
      },
      CLIPLoader: { input: { required: { clip_name: [['qwen3vl_32b_minimax_h3_int8_convrot.safetensors']] } } },
      VAELoader: {
        input: {
          required: {
            vae_name: [['minimax_h3_video_vae_int8_convrot.safetensors', 'minimax_h3_audio_vae_fp32.safetensors']],
          },
        },
      },
    };
    const mockComfy = createHttpServer((req, res) => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      if (url.pathname === '/object_info') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(objectInfo));
        return;
      }
      if (url.pathname === '/system_stats') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ system: { comfyui_version: '0.49.0' }, devices: [{ name: 'NVIDIA A100' }] }));
        return;
      }
      if (url.pathname === '/upload/image') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('latin1');
          const m = /filename="([^"]+)"/.exec(body);
          const name = m?.[1] || `up_${uploads.length}`;
          uploads.push(name);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ name, subfolder: '' }));
        });
        return;
      }
      if (url.pathname === '/prompt') {
        const chunks: Buffer[] = [];
        req.on('data', (c) => chunks.push(c));
        req.on('end', () => {
          const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
            prompt: Record<string, { class_type: string; inputs: Record<string, unknown> }>;
          };
          submittedPrompt = parsed.prompt;
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ prompt_id: 'pid-multi-ref' }));
        });
        return;
      }
      if (url.pathname === '/history/pid-multi-ref') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ 'pid-multi-ref': { status: { completed: true }, outputs: { '17': { videos: [{ filename: 'out.mp4' }] } } } }));
        return;
      }
      if (url.pathname === '/view') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(mp4Bytes);
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => mockComfy.listen(0, '127.0.0.1', () => resolve()));
    const addr = mockComfy.address() as { port: number };
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-multiref-'));
    t.after(async () => {
      await new Promise<void>((resolve) => mockComfy.close(() => resolve()));
      await rm(tmp, { recursive: true, force: true });
    });

    const service = new ProviderService(path.join(tmp, 'config.json'));
    const connectOut = await connectLocalH3Provider(
      service,
      path.resolve('.'),
      { engine: 'comfyui', baseUrl: `http://127.0.0.1:${addr.port}`, verify: true },
      () => true,
    );
    assert.equal(connectOut.ok, true);
    if (connectOut.ok) {
      assert.equal(connectOut.provider.defaultImageModel, '');
    }

    const pngUrl = `data:image/png;base64,${pngBytes.toString('base64')}`;
    const wavUrl = `data:audio/wav;base64,${wavBytes.toString('base64')}`;
    const result = await service.generateVideo({
      model: 'local/minimax-h3-ref2va',
      providerId: 'local-minimax-h3',
      mode: 'reference-to-video',
      prompt: 'Two characters talking across an oak desk',
      aspectRatio: '9:16',
      resolution: '720p',
      duration: 7,
      referenceImages: [pngUrl, pngUrl, pngUrl],
      audio: wavUrl,
    });
    assert.equal(result.outputs.length, 1);
    assert.equal(uploads.length, 4);
    assert.ok(submittedPrompt);
    const h3 = (submittedPrompt as Record<string, { class_type: string; inputs: Record<string, unknown> }>)['8'];
    assert.equal(h3.class_type, 'MiniMaxH3ReferenceToVideo');
    assert.equal(h3.inputs.width, 768);
    assert.equal(h3.inputs.height, 1344);
    assert.equal(h3.inputs.ref_image_size, 'match');
    assert.ok(h3.inputs['ref_images.ref_image_0']);
    assert.ok(h3.inputs['ref_images.ref_image_1']);
    assert.ok(h3.inputs['ref_images.ref_image_2']);
    assert.ok(h3.inputs['ref_audios.ref_audio_0']);
    assert.equal(h3.inputs.prompt, '<Picture 1> <Picture 2> <Picture 3> <Audio 1> Two characters talking across an oak desk');
  });

  it('honors configured local/minimax-h3 video default in binding, MCP add_node, and guards specialized/video-only modes', async (t) => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'opentv-local-vid-default-'));
    const serverHandle = await createServer({
      projectsDir: path.join(tmp, 'projects'),
      configPath: path.join(tmp, 'config.json'),
      templatesPath: path.join(tmp, 'templates.json'),
      enableWatcher: false,
      writeRuntimeState: false,
    });
    t.after(async () => {
      await serverHandle.close();
      await rm(tmp, { recursive: true, force: true });
    });

    await serverHandle.providers.upsertProvider({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (Free)',
      enabled: true,
      baseUrl: 'http://127.0.0.1:8188',
      notes: 'engine=comfyui',
    });
    await serverHandle.providers.updateUserSettings({
      defaultModels: { video: 'local/minimax-h3-ref2va' },
    });

    const mcpDeps = {
      projectStore: serverHandle.store,
      providers: serverHandle.providers,
      executor: serverHandle.executor,
    };
    const unfiltered = await callOpenTvMcpTool('opentv_list_models', {}, mcpDeps);
    const ids = ((unfiltered.structuredContent?.models ?? []) as Array<{ id: string }>).map((m) => m.id);
    assert.ok(ids.includes('local/minimax-h3-ref2va'));
    assert.ok(ids.includes('local/minimax-h3-fl2va'));

    const { project } = await serverHandle.store.createProject({ name: 'Local Video Default' });
    const added = await callOpenTvMcpTool(
      'opentv_add_node',
      { projectId: project.id, type: 'video', prompt: 'Two characters talking' },
      mcpDeps,
    );
    const nodeData = ((added.structuredContent ?? {}).node as { data: { model?: string; providerId?: string } }).data;
    assert.equal(nodeData.model, 'local/minimax-h3-ref2va');
    assert.equal(nodeData.providerId, 'local-minimax-h3');

    const extended = await callOpenTvMcpTool(
      'opentv_add_node',
      { projectId: project.id, type: 'video', mode: 'video-extend', prompt: 'Extend shot' },
      mcpDeps,
    );
    const extData = ((extended.structuredContent ?? {}).node as { data: { model?: string; providerId?: string } }).data;
    assert.notEqual(extData.model, 'local/minimax-h3-ref2va');

    const comfyOnlyImg = await resolveDefaultLocalVideoBinding(
      [{ id: 'local-minimax-h3', name: 'Local MiniMax H3 (Free)', kind: 'local-video', enabled: true, hasApiKey: false, baseUrl: 'http://127.0.0.1:8188', notes: 'engine=comfyui' }],
      'image',
      '',
      '',
      undefined,
      async () => ({ image: 'local/minimax-h3-image' }),
    );
    assert.equal(comfyOnlyImg, undefined);

    // Also verify bind() inside loadGraphModels respects pinned local video default even when OpenDesign account models exist
    const { loadGraphModels } = await import('../server/projects/account-models.ts');
    const mockSvc = {
      listProviders: async () => [
        { id: 'opendesign-account', kind: 'opendesign-account' as const, enabled: true, hasApiKey: false },
        { id: 'local-minimax-h3', kind: 'local-video' as const, enabled: true, hasApiKey: false, baseUrl: 'http://127.0.0.1:8188', notes: 'engine=comfyui' },
      ],
      getAccountStatus: async () => ({ signedIn: true }),
      getUserSettings: async () => ({ defaultModels: { video: 'opendesign:happywan' } }),
      getConfiguredModelDefaults: async () => ({ video: 'local/minimax-h3-ref2va' }),
      listModelsWithWarnings: async () => ({
        models: [{ id: 'opendesign:happywan', name: 'HappyWan', displayName: 'HappyWan', providerId: 'opendesign-account', providerKind: 'opendesign-account' as const, modality: 'video' as const, categories: ['IMAGE-TO-VIDEO'], available: true }],
        warnings: [],
      }),
      mediaCatalog: async () => () => ({ conflict: false }),
    };
    const routing = await loadGraphModels(mockSvc as never, [{ type: 'video' } as never]);
    const vidData: { model?: string; providerId?: string } = {};
    routing?.bind('video', vidData);
    assert.deepEqual(vidData, { model: 'local/minimax-h3-ref2va', providerId: 'local-minimax-h3' });
  });

  it('probes targeted /object_info/<Node> with cache and avoids misleading single-ref errors on failure', async (t) => {
    clearComfyObjectInfoCacheForTests();
    const hits: string[] = [];
    let failAll = false;
    const nodeSpecs: Record<string, unknown> = {
      MiniMaxH3ReferenceToVideo: { input: { required: { ref_image_size: [['match', 'max']] } } },
      CreateVideo: { input: { required: {} } },
      SaveVideo: { input: { required: {} } },
    };
    const srv = createHttpServer((req, res) => {
      const p = new URL(req.url || '/', 'http://127.0.0.1').pathname;
      hits.push(p);
      if (p === '/upload/image') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ name: 'ref.png', subfolder: '' }));
        return;
      }
      if (failAll) { res.writeHead(503); res.end('down'); return; }
      if (p === '/object_info') { res.writeHead(500); res.end('too big'); return; }
      const node = p.startsWith('/object_info/') ? p.slice('/object_info/'.length) : '';
      if (node && Object.hasOwn(nodeSpecs, node)) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ [node]: nodeSpecs[node] }));
        return;
      }
      res.writeHead(404); res.end();
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    t.after(async () => { clearComfyObjectInfoCacheForTests(); await new Promise<void>((r) => srv.close(() => r())); });
    const baseUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;

    const first = await fetchComfyH3ObjectInfo({ baseUrl, fetcher: (u, init) => fetch(u, init) });
    assert.equal(first.probeError, undefined);
    assert.ok(first.objectInfo && Object.hasOwn(first.objectInfo, 'MiniMaxH3ReferenceToVideo'));
    assert.equal(hits.includes('/object_info'), false, 'must avoid full /object_info when targeted probe succeeds');
    const wf = tryBuildNativeComfyH3Workflow(first.objectInfo, { model: 'local/minimax-h3-ref2va', prompt: 'hi', width: 720, height: 1280, frames: 120, fps: 24, seed: 1, refImageNames: ['a.png', 'b.png', 'c.png'] }) as Record<string, { class_type: string; inputs: Record<string, unknown> }>;
    assert.equal(wf['8']?.class_type, 'MiniMaxH3ReferenceToVideo');
    assert.ok(wf['8']?.inputs['ref_images.ref_image_2']);

    const hitsAfterFirst = hits.length;
    const second = await fetchComfyH3ObjectInfo({ baseUrl, fetcher: (u, init) => fetch(u, init) });
    assert.equal(hits.length, hitsAfterFirst, 'second probe must hit TTL cache');
    assert.ok(second.objectInfo);

    clearComfyObjectInfoCacheForTests();
    failAll = true;
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    await assert.rejects(
      () => generateLocalVideo({ baseUrl: `${baseUrl}/`, notes: 'engine=comfyui', model: 'local/minimax-h3-ref2va', prompt: 'hi', referenceImages: [png, png, png] }),
      /object_info probe failed/i,
    );
  });
});

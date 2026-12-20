import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ColabCliRunner } from '../src/main/compute/colab-cli';
import {
  ColabSessionPool,
  type ColabRunnerLike,
  type ColabRunnerSession,
} from '../src/main/compute/colab-pool';
import {
  ComfyWsMonitor,
  interruptComfyPrompt,
  parseComfyBinaryPreview,
  parseComfyTextMessage,
  type ComfyMonitorEvent,
  type ComfyWebSocketLike,
} from '../src/main/compute/comfy-ws';
import {
  buildAtempoChain,
  buildClipVideoFilter,
  buildColorFilterExpr,
  buildThreeTrackAudioMix,
  buildXfadeTransitions,
  parseSceneDetectTimestamps,
  type ColorFilterPreset,
} from '../src/main/media/timeline-filter';
import {
  buildAtempoChain as reexportedAtempo,
  buildClipVideoFilter as reexportedClipFilter,
  buildColorFilterExpr as reexportedColorFilter,
  buildThreeTrackAudioMix as reexportedAudioMix,
  buildXfadeTransitions as reexportedXfade,
  detectSceneCuts,
  probeCapabilities,
  resolveFfmpeg,
} from '../src/main/media/ffmpeg';

class FakeWebSocket implements ComfyWebSocketLike {
  static instances: FakeWebSocket[] = [];
  readonly url: string;
  binaryType = 'blob';
  readyState = 0;
  closed = false;
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  emitEvent(type: string, event: unknown = {}): void {
    if (type === 'open') this.readyState = 1;
    if (type === 'close') this.readyState = 3;
    for (const fn of this.listeners.get(type) ?? []) {
      fn(event);
    }
  }

  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
}

function makeBinaryFrame(eventType: number, imageType: number, payload: Uint8Array): ArrayBuffer {
  const buf = new ArrayBuffer(8 + payload.byteLength);
  const view = new DataView(buf);
  view.setUint32(0, eventType, false);
  view.setUint32(4, imageType, false);
  new Uint8Array(buf, 8).set(payload);
  return buf;
}

function createFakeColabRunner(
  initial: ColabRunnerSession[] = [],
  nowFn?: () => number,
): ColabRunnerLike & {
  started: Array<{ name: string; gpu: string; highMem?: boolean }>;
  stopped: string[];
  sessions: Map<string, ColabRunnerSession>;
} {
  const sessions = new Map<string, ColabRunnerSession>();
  for (const s of initial) sessions.set(s.name, { ...s });
  const started: Array<{ name: string; gpu: string; highMem?: boolean }> = [];
  const stopped: string[] = [];

  return {
    sessions,
    started,
    stopped,
    async listSessions() {
      const ts = nowFn?.();
      return [...sessions.values()].map((s) => ({
        ...s,
        // Simulate ColabCliRunner refreshing lastActiveAt on every poll
        lastActiveAt: ts !== undefined ? ts : s.lastActiveAt,
      }));
    },
    async startSession(opts) {
      started.push({ ...opts });
      const info: ColabRunnerSession = {
        name: opts.name,
        status: 'running',
        gpu: opts.gpu,
        startedAt: nowFn ? nowFn() : Date.now(),
        lastActiveAt: nowFn ? nowFn() : Date.now(),
        forwardedUrl: null,
      };
      sessions.set(opts.name, info);
      return { ...info };
    },
    async stopSession(name) {
      stopped.push(name);
      const prev = sessions.get(name);
      const next: ColabRunnerSession = {
        name,
        status: 'stopped',
        gpu: prev?.gpu ?? null,
        startedAt: prev?.startedAt ?? null,
        lastActiveAt: nowFn ? nowFn() : Date.now(),
        forwardedUrl: null,
      };
      sessions.set(name, next);
      return { ...next };
    },
  };
}

const tempDirs: string[] = [];

afterEach(() => {
  FakeWebSocket.instances = [];
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('ComfyUI WS preview monitor & interrupt', () => {
  it('parses JPEG and PNG binary preview frames and respects Uint8Array byteOffset', () => {
    const jpgPayload = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
    const jpgRes = parseComfyBinaryPreview(makeBinaryFrame(1, 1, jpgPayload));
    expect(jpgRes).toEqual({
      mimeType: 'image/jpeg',
      dataUrl: `data:image/jpeg;base64,${Buffer.from(jpgPayload).toString('base64')}`,
    });

    const pngPayload = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]);
    const padded = new Uint8Array(4 + 8 + pngPayload.byteLength);
    padded.set(new Uint8Array(makeBinaryFrame(1, 2, pngPayload)), 4);
    const slice = padded.subarray(4);
    const pngRes = parseComfyBinaryPreview(slice);
    expect(pngRes).toEqual({
      mimeType: 'image/png',
      dataUrl: `data:image/png;base64,${Buffer.from(pngPayload).toString('base64')}`,
    });
  });

  it('returns null for truncated or non-preview binary frames', () => {
    expect(parseComfyBinaryPreview(new ArrayBuffer(0))).toBeNull();
    expect(parseComfyBinaryPreview(new Uint8Array(8))).toBeNull();
    expect(parseComfyBinaryPreview(makeBinaryFrame(2, 1, new Uint8Array([1, 2])))).toBeNull();
    expect(parseComfyBinaryPreview(makeBinaryFrame(1, 99, new Uint8Array([1, 2])))).toBeNull();
  });

  it('parses progress, executing, and execution_error text messages', () => {
    expect(
      parseComfyTextMessage(
        JSON.stringify({ type: 'progress', data: { value: 3, max: 10, prompt_id: 'p1', node: '5' } }),
      ),
    ).toEqual({ type: 'progress', value: 3, max: 10, promptId: 'p1', node: '5' });

    expect(
      parseComfyTextMessage(JSON.stringify({ type: 'executing', data: { node: '7', prompt_id: 'p1' } })),
    ).toEqual({ type: 'executing', node: '7', promptId: 'p1' });

    expect(
      parseComfyTextMessage(JSON.stringify({ type: 'executing', data: { node: null, prompt_id: 'p1' } })),
    ).toEqual({ type: 'executing', node: null, promptId: 'p1' });

    expect(
      parseComfyTextMessage(
        JSON.stringify({
          type: 'execution_error',
          data: { prompt_id: 'p2', exception_message: 'CUDA out of memory' },
        }),
      ),
    ).toEqual({ type: 'execution_error', promptId: 'p2', message: 'CUDA out of memory' });

    expect(
      parseComfyTextMessage(JSON.stringify({ type: 'execution_error', data: { message: 'boom' } })),
    ).toEqual({ type: 'execution_error', message: 'boom' });

    expect(parseComfyTextMessage('not-json')).toBeNull();
    expect(parseComfyTextMessage(JSON.stringify({ type: 'status', data: {} }))).toBeNull();
  });

  it('connects with ws(s) URL conversion, tracks connection state, emits events, and closes', () => {
    const monitor = new ComfyWsMonitor({
      baseUrl: 'http://127.0.0.1:8188/',
      clientId: 'cli-1',
      WebSocketCtor: FakeWebSocket,
    });
    const events: ComfyMonitorEvent[] = [];
    monitor.on('event', (ev: ComfyMonitorEvent) => events.push(ev));

    expect(monitor.isConnected()).toBe(false);
    monitor.connect();
    expect(FakeWebSocket.instances).toHaveLength(1);
    const ws = FakeWebSocket.instances[0];
    expect(ws.url).toBe('ws://127.0.0.1:8188/ws?clientId=cli-1');
    expect(ws.binaryType).toBe('arraybuffer');

    ws.emitEvent('open');
    expect(monitor.isConnected()).toBe(true);

    ws.emitEvent('message', {
      data: JSON.stringify({ type: 'progress', data: { value: 1, max: 4, prompt_id: 'p9' } }),
    });
    ws.emitEvent('message', {
      data: JSON.stringify({ type: 'ignored', data: {} }),
    });
    ws.emitEvent('message', {
      data: makeBinaryFrame(1, 1, new Uint8Array([1, 2, 3])),
    });
    ws.emitEvent('message', {
      data: new ArrayBuffer(4),
    });

    expect(events).toHaveLength(2);
    expect(events[0]).toEqual({ type: 'progress', value: 1, max: 4, promptId: 'p9' });
    expect(events[1]).toEqual({
      type: 'preview',
      mimeType: 'image/jpeg',
      dataUrl: `data:image/jpeg;base64,${Buffer.from([1, 2, 3]).toString('base64')}`,
    });

    monitor.close();
    expect(ws.closed).toBe(true);
    expect(monitor.isConnected()).toBe(false);

    const secure = new ComfyWsMonitor({
      baseUrl: 'https://gpu.example.com/comfy/',
      clientId: 'cli-2',
      WebSocketCtor: FakeWebSocket,
    });
    secure.connect();
    expect(FakeWebSocket.instances[1].url).toBe('wss://gpu.example.com/comfy/ws?clientId=cli-2');
    secure.close();
  });

  it('posts to /interrupt with trailing slashes stripped', async () => {
    const mockFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('', { status: 200 }))
      .mockResolvedValueOnce(new Response('err', { status: 503 }));

    const okRes = await interruptComfyPrompt('http://127.0.0.1:8188///', mockFetch);
    expect(okRes).toEqual({ ok: true, status: 200 });
    expect(mockFetch).toHaveBeenNthCalledWith(1, 'http://127.0.0.1:8188/interrupt', { method: 'POST' });

    const errRes = await interruptComfyPrompt('https://gpu.example.com', mockFetch);
    expect(errRes).toEqual({ ok: false, status: 503 });
  });
});

describe('ColabSessionPool', () => {
  it('is structurally compatible with ColabCliRunner', () => {
    const runner: ColabRunnerLike = new ColabCliRunner({ findBinaryFn: () => null });
    const pool = new ColabSessionPool(runner, { maxConcurrent: 2, idleTimeoutMs: 60_000 });
    expect(pool.getSnapshot()).toEqual({ maxConcurrent: 2, idleTimeoutMs: 60_000, slots: [] });
  });

  it('reuses idle matching GPU or preferredName sessions, starts named sessions, and enforces maxConcurrent', async () => {
    const clock = 1_000;
    const runner = createFakeColabRunner(
      [{ name: 'existing-l4', status: 'running', gpu: 'L4', lastActiveAt: 900 }],
      () => clock,
    );
    const pool = new ColabSessionPool(runner, {
      maxConcurrent: 2,
      idleTimeoutMs: 10_000,
      now: () => clock,
    });

    // Reuses matching GPU (case-insensitive)
    const reused = await pool.pickOrStartSession({ gpu: 'l4' });
    expect(reused.name).toBe('existing-l4');
    expect(runner.started).toHaveLength(0);

    // Mark busy, request A100 -> starts vf-a100-1
    pool.markBusy('existing-l4', 'task-1');
    const started = await pool.pickOrStartSession({ gpu: 'A100', highMem: true });
    expect(started.name).toBe('vf-a100-1');
    expect(started.gpu).toBe('A100');
    expect(runner.started).toEqual([{ name: 'vf-a100-1', gpu: 'A100', highMem: true }]);

    // Pool is at maxConcurrent (2); asking for T4 throws exact error
    await expect(pool.pickOrStartSession({ gpu: 'T4' })).rejects.toThrow(
      'Colab 会话池已达并发上限 (2)',
    );

    // preferredName reuses idle running session even when requesting different GPU label
    const byName = await pool.pickOrStartSession({ gpu: 'T4', preferredName: 'vf-a100-1' });
    expect(byName.name).toBe('vf-a100-1');

    // Mark second busy -> asking for another A100 hits cap
    pool.markBusy('vf-a100-1', 'task-2');
    await expect(pool.pickOrStartSession({ gpu: 'A100' })).rejects.toThrow(
      'Colab 会话池已达并发上限 (2)',
    );
  });

  it('increments numeric suffix for multiple sessions of the same GPU', async () => {
    const runner = createFakeColabRunner();
    const pool = new ColabSessionPool(runner, { maxConcurrent: 3, idleTimeoutMs: 10_000 });

    const s1 = await pool.pickOrStartSession({ gpu: 'A100' });
    pool.markBusy(s1.name, 't1');
    const s2 = await pool.pickOrStartSession({ gpu: 'A100' });
    expect(s1.name).toBe('vf-a100-1');
    expect(s2.name).toBe('vf-a100-2');
  });

  it('sweeps only non-busy running sessions past idleTimeoutMs and preserves lastActiveAt across polls', async () => {
    let clock = 10_000;
    const runner = createFakeColabRunner([], () => clock);
    const pool = new ColabSessionPool(runner, {
      maxConcurrent: 3,
      idleTimeoutMs: 5_000,
      now: () => clock,
    });
    const sweptEvents: string[][] = [];
    pool.on('swept', (names: string[]) => sweptEvents.push(names));

    const s1 = await pool.pickOrStartSession({ gpu: 'A100' });
    pool.markBusy(s1.name, 't1');
    const s2 = await pool.pickOrStartSession({ gpu: 'T4' });
    // s2 stays idle with lastActiveAt = 10_000

    clock = 14_999;
    expect(await pool.sweepIdleSessions()).toEqual([]);
    expect(sweptEvents).toEqual([]);

    // Even though runner.listSessions returns lastActiveAt=15_000, pool keeps s2's 10_000
    clock = 15_000;
    expect(await pool.sweepIdleSessions()).toEqual([s2.name]);
    expect(runner.stopped).toEqual([s2.name]);
    expect(sweptEvents).toEqual([[s2.name]]);

    // s1 is still busy and untouched
    expect(pool.getSnapshot().slots.find((s) => s.name === s1.name)?.status).toBe('running');
    expect(pool.getSnapshot().slots.find((s) => s.name === s2.name)?.status).toBe('stopped');

    // Mark s1 idle at t=15_000 -> not swept at 19_000, swept at 20_000
    pool.markIdle(s1.name);
    clock = 19_000;
    expect(await pool.sweepIdleSessions()).toEqual([]);
    clock = 20_000;
    expect(await pool.sweepIdleSessions()).toEqual([s1.name]);
  });
});

describe('timeline-filter & ffmpeg scene-cut helpers', () => {
  it('builds valid chained atempo filters clamped to [0.25, 4.0]', () => {
    expect(buildAtempoChain(1)).toBe('anull');
    expect(buildAtempoChain(0.25)).toBe('atempo=0.5,atempo=0.5');
    expect(buildAtempoChain(4)).toBe('atempo=2,atempo=2');
    expect(buildAtempoChain(0.1)).toBe('atempo=0.5,atempo=0.5');
    expect(buildAtempoChain(9)).toBe('atempo=2,atempo=2');

    for (const speed of [0.3, 0.75, 1.5, 3.0, 3.5]) {
      const chain = buildAtempoChain(speed);
      const factors = chain.split(',').map((part) => Number(part.replace('atempo=', '')));
      for (const f of factors) {
        expect(f).toBeGreaterThanOrEqual(0.5);
        expect(f).toBeLessThanOrEqual(2.0);
      }
      const product = factors.reduce((acc, f) => acc * f, 1);
      expect(product).toBeCloseTo(speed, 3);
    }
  });

  it('builds deterministic color filter expressions', () => {
    expect(buildColorFilterExpr('none')).toBeNull();
    const presets: ColorFilterPreset[] = ['warm', 'cool', 'bw', 'cinematic'];
    for (const preset of presets) {
      const expr = buildColorFilterExpr(preset);
      expect(expr).toBeTruthy();
      expect(expr).toMatch(/\b(eq|colorbalance|hue)=/);
    }
  });

  it('combines trim, setpts, speed, and color filter cleanly', () => {
    expect(buildClipVideoFilter({})).toBe('');
    expect(buildClipVideoFilter({ speed: 1, colorFilter: 'none' })).toBe('');
    expect(
      buildClipVideoFilter({
        trimStartSec: 1.5,
        trimEndSec: 5,
        speed: 2,
        colorFilter: 'bw',
      }),
    ).toBe(`trim=start=1.5:end=5,setpts=PTS-STARTPTS,setpts=PTS/2,${buildColorFilterExpr('bw')}`);
  });

  it('computes xfade offsets, total duration, and strictly clamps durations', () => {
    expect(buildXfadeTransitions([], [])).toEqual({
      offsets: [],
      totalDurationSec: 0,
      filterSpecs: [],
    });
    expect(buildXfadeTransitions([4], [])).toEqual({
      offsets: [],
      totalDurationSec: 4,
      filterSpecs: [],
    });

    const multi = buildXfadeTransitions(
      [4, 4, 4],
      [
        { type: 'fade', durationSec: 1 },
        { type: 'dissolve', durationSec: 1 },
      ],
    );
    expect(multi.offsets).toEqual([3, 6]);
    expect(multi.totalDurationSec).toBe(10);
    expect(multi.filterSpecs).toEqual([
      'xfade=transition=fade:duration=1:offset=3',
      'xfade=transition=dissolve:duration=1:offset=6',
    ]);

    const clamped = buildXfadeTransitions([2, 4], [{ type: 'wipeleft', durationSec: 5 }]);
    expect(clamped.filterSpecs).toHaveLength(1);
    const match = /duration=([0-9.]+)/.exec(clamped.filterSpecs[0]);
    expect(match).toBeTruthy();
    expect(Number(match![1])).toBeLessThan(Math.min(2, 4) * 0.5);
    expect(clamped.totalDurationSec).toBeCloseTo(6 - Number(match![1]), 3);

    const skipped = buildXfadeTransitions(
      [3, 3, 3],
      [
        { type: 'none', durationSec: 1 },
        { type: 'fade', durationSec: 0.5 },
      ],
    );
    expect(skipped.offsets).toEqual([5.5]);
    expect(skipped.totalDurationSec).toBe(8.5);
    expect(skipped.filterSpecs).toEqual(['xfade=transition=fade:duration=0.5:offset=5.5']);
  });

  it('builds three-track audio mix graphs for any active subset', () => {
    expect(
      buildThreeTrackAudioMix({
        hasVo: false,
        voVolume: 1,
        hasBgm: false,
        bgmVolume: 0.3,
        hasSfx: false,
        sfxVolume: 0.8,
      }),
    ).toBeNull();

    const single = buildThreeTrackAudioMix({
      hasVo: true,
      voVolume: 1.2,
      hasBgm: false,
      bgmVolume: 0,
      hasSfx: false,
      sfxVolume: 0,
      voLabel: '0:a',
    });
    expect(single).toBeTruthy();
    expect(single!.filterGraph).toContain('[0:a]volume=1.2');
    expect(single!.filterGraph).toContain('amix=inputs=1');

    const pair = buildThreeTrackAudioMix({
      hasVo: true,
      voVolume: 1,
      hasBgm: false,
      bgmVolume: 0.2,
      hasSfx: true,
      sfxVolume: 0.75,
      voLabel: '[vo]',
      sfxLabel: '[sfx]',
    });
    expect(pair).toBeTruthy();
    expect(pair!.filterGraph).toContain('[vo]volume=1');
    expect(pair!.filterGraph).toContain('[sfx]volume=0.75');
    expect(pair!.filterGraph).toContain('amix=inputs=2');

    const all = buildThreeTrackAudioMix({
      hasVo: true,
      voVolume: 1,
      hasBgm: true,
      bgmVolume: 0.25,
      hasSfx: true,
      sfxVolume: 0.8,
    });
    expect(all).toBeTruthy();
    expect(all!.filterGraph).toContain('amix=inputs=3');
    expect(all!.filterGraph).toContain(all!.outputLabel);
  });

  it('parses, rounds, deduplicates, and sorts scene detect timestamps from showinfo stderr', () => {
    const stderr = [
      '[Parsed_showinfo_1 @ 0x1] n: 10 pts: 100 pts_time:12.3456 pos:10',
      '[Parsed_showinfo_1 @ 0x1] n:  2 pts:  20 pts_time:2.5 pos:2',
      '[Parsed_showinfo_1 @ 0x1] n: 11 pts: 101 pts_time:12.3459 pos:11',
      '[Parsed_showinfo_1 @ 0x1] n:  0 pts:  -1 pts_time:-0.5 pos:0',
      'unrelated ffmpeg log line',
      '[Parsed_showinfo_1 @ 0x1] n:  5 pts:  50 pts_time: 5.1251 pos:5',
    ].join('\n');
    expect(parseSceneDetectTimestamps(stderr)).toEqual([2.5, 5.125, 12.346]);
  });

  it('wires detectSceneCuts command args and re-exports timeline-filter helpers from ffmpeg.ts', async () => {
    expect(reexportedAtempo).toBe(buildAtempoChain);
    expect(reexportedColorFilter).toBe(buildColorFilterExpr);
    expect(reexportedClipFilter).toBe(buildClipVideoFilter);
    expect(reexportedXfade).toBe(buildXfadeTransitions);
    expect(reexportedAudioMix).toBe(buildThreeTrackAudioMix);

    const execStub = vi.fn().mockResolvedValue({
      stdout: '',
      stderr: '[Parsed_showinfo_1 @ 0x1] n:1 pts_time:3.25\n[Parsed_showinfo_1 @ 0x1] n:2 pts_time:1.1254\n',
    });
    const cuts = await detectSceneCuts('/usr/bin/ffmpeg', 'sample.mp4', 0.4, execStub);
    expect(cuts).toEqual([1.125, 3.25]);
    expect(execStub).toHaveBeenCalledWith(
      '/usr/bin/ffmpeg',
      ['-i', 'sample.mp4', '-vf', "select='gt(scene,0.4)',showinfo", '-f', 'null', '-'],
      expect.objectContaining({ timeout: expect.any(Number) }),
    );
  });

  const sysFf = resolveFfmpeg({ managedDir: join(tmpdir(), 'nonexistent-managed-vf-v5') });
  const runIfFfmpeg = sysFf.ffmpegPath ? it : it.skip;

  runIfFfmpeg('detects a real hard cut via ffmpeg showinfo on a synthetic two-color clip', async () => {
    const ffmpegPath = sysFf.ffmpegPath!;
    const caps = await probeCapabilities(ffmpegPath, sysFf.ffprobePath, sysFf.source);
    const root = mkdtempSync(join(tmpdir(), 'vf-scene-'));
    tempDirs.push(root);
    const clip = join(root, 'cut.mp4');
    execFileSync(ffmpegPath, [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=c=black:s=160x90:r=24:d=1',
      '-f',
      'lavfi',
      '-i',
      'color=c=white:s=160x90:r=24:d=1',
      '-filter_complex',
      '[0:v][1:v]concat=n=2:v=1:a=0[v]',
      '-map',
      '[v]',
      '-c:v',
      caps.preferredEncoder ?? 'libx264',
      '-pix_fmt',
      'yuv420p',
      clip,
    ]);
    const cuts = await detectSceneCuts(ffmpegPath, clip, 0.35);
    expect(cuts.length).toBeGreaterThanOrEqual(1);
    expect(cuts[0]).toBeCloseTo(1.0, 1);
  }, 20_000);
});

it('会话池不自动停止外部会话，指定会话不替换成同型号机器', async () => {
  let now = 100;
  const runner = createFakeColabRunner([{ name: 'external', gpu: 'L4', status: 'running' }], () => now);
  const pool = new ColabSessionPool(runner, { maxConcurrent: 2, idleTimeoutMs: 50, now: () => now });
  const chosen = await pool.pickOrStartSession({ gpu: 'L4', preferredName: 'studio' });
  expect(chosen.name).toBe('studio');
  pool.markBusy('studio', 'first');
  await expect(pool.pickOrStartSession({ gpu: 'L4', preferredName: 'studio' })).rejects.toThrow();
  now = 1000;
  expect(await pool.sweepIdleSessions()).toEqual([]);
  pool.markIdle('studio');
  now += 80;
  expect(await pool.sweepIdleSessions()).toEqual(['studio']);
  expect(runner.stopped).toEqual(['studio']);
});

it('网页会话只能明确选中，断线不分配替代机，空闲回收不触碰它', async () => {
  const name = 'vf-web-12345678abcd';
  const runner = createFakeColabRunner([{ name, gpu: 'H100', status: 'running' }]);
  const pool = new ColabSessionPool(runner, { maxConcurrent: 1, idleTimeoutMs: 0 });
  await expect(pool.pickOrStartSession({ gpu: 'H100' })).rejects.toThrow('上限');
  const slot = await pool.attachWebSession(name, 'connect');
  expect(slot.busy).toBe(true);
  expect(pool.owns(name)).toBe(false);
  await expect(pool.attachWebSession(name, 'duplicate')).rejects.toThrow('正在使用');
  pool.markIdle(name, 'connect');
  expect(await pool.sweepIdleSessions()).toEqual([]);
  runner.sessions.clear();
  await expect(pool.attachWebSession(name, 'stale')).rejects.toThrow('断开');
  await expect(pool.pickOrStartSession({ gpu: 'H100', preferredName: name })).rejects.toThrow('网页');
  expect(runner.started).toEqual([]);
  expect(runner.stopped).toEqual([]);
});

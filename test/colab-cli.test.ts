import weights from '../src/main/control/weights.json';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ColabCliRunner,
  gpuCuPerHour,
  sanitizeSessionName,
} from '../src/main/compute/colab-cli';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function makeFakeChild(): ChildProcess & { killedWith: string[] } {
  const ee = new EventEmitter() as ChildProcess & { killedWith: string[]; exitCode: number | null };
  ee.exitCode = null;
  ee.killedWith = [];
  ee.kill = ((sig?: NodeJS.Signals | number) => {
    ee.killedWith.push(String(sig ?? 'SIGTERM'));
    ee.exitCode = 0;
    return true;
  }) as ChildProcess['kill'];
  return ee;
}

describe('ColabCliRunner', () => {
  it('validates session names and GPU CU/h lookup', () => {
    expect(sanitizeSessionName('vf-a100_01')).toBe('vf-a100_01');
    expect(() => sanitizeSessionName('bad name; rm -rf')).toThrow();
    expect(() => sanitizeSessionName('')).toThrow();
    expect(gpuCuPerHour('A100')).toBeGreaterThan(gpuCuPerHour('L4'));
    expect(gpuCuPerHour('L4')).toBeGreaterThan(gpuCuPerHour('T4'));
  });

  it('detects installed binaries and returns install hint when missing', async () => {
    const missing = new ColabCliRunner({ findBinaryFn: () => null });
    const detMissing = await missing.detect();
    expect(detMissing.installed).toBe(false);
    expect(detMissing.installHint).toContain('google-colab-cli');

    const execFileFn = vi.fn(async () => ({ stdout: 'colab 0.4.1\n', stderr: '' }));
    const runner = new ColabCliRunner({
      findBinaryFn: (name) => `/mock/bin/${name}`,
      execFileFn,
    });
    const det = await runner.detect();
    expect(det.installed).toBe(true);
    expect(det.version).toBe('colab 0.4.1');
    expect(det.uvInstalled).toBe(true);
    expect(det.sshInstalled).toBe(true);
  });

  it('starts sessions, manages SSH ProxyCommand port forward, and disposes cleanly', async () => {
    const calls: Array<{ file: string; args: string[] }> = [];
    const execFileFn = vi.fn(async (file: string, args: string[]) => {
      calls.push({ file, args });
      return { stdout: 'running A100\n', stderr: '' };
    });
    const child = makeFakeChild();
    const spawnCalls: Array<{ cmd: string; args: string[] }> = [];
    const spawnFn = vi.fn((cmd: string, args: string[]) => {
      spawnCalls.push({ cmd, args });
      return child;
    });

    const runner = new ColabCliRunner({
      findBinaryFn: (name) => `/opt/bin/${name}`,
      execFileFn,
      spawnFn,
    });

    const started = await runner.startSession({ name: 'vf-a100', gpu: 'A100', highMem: true });
    expect(started.status).toBe('running');
    expect(calls[0].args).toEqual(['new', '-s', 'vf-a100', '--gpu', 'A100', '--high-mem']);

    const fwd = await runner.startPortForward({ name: 'vf-a100', remotePort: 8188, localPort: 18188 });
    expect(fwd.forwardedUrl).toBe('http://127.0.0.1:18188');
    expect(spawnCalls[0].cmd).toBe('/opt/bin/ssh');
    expect(spawnCalls[0].args).toContain('127.0.0.1:18188:127.0.0.1:8188');
    expect(spawnCalls[0].args.some((a) => a.includes("ProxyCommand='/opt/bin/colab' ssh --proxy-mode -s vf-a100"))).toBe(true);

    await runner.disposeAll();
    expect(child.killedWith).toContain('SIGTERM');
  });

  it('executes script node with upload/exec/download and respects keepRuntime=false', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vf-colab-test-'));
    tempDirs.push(root);
    const inputImg = join(root, 'ref.png');
    writeFileSync(inputImg, 'img-bytes');
    const outDir = join(root, 'out');
    mkdirSync(outDir, { recursive: true });

    const calls: string[][] = [];
    const execFileFn = vi.fn(async (_file: string, args: string[]) => {
      calls.push(args);
      if (args[0] === 'status') {
        return { stdout: 'running A100', stderr: '' };
      }
      if (args[0] === 'ssh' && args.includes('python3')) {
        const count = calls.filter(call => call.includes('python3')).length;
        const files = { 'old.mp4': '1', ...(count % 2 === 0 && { 'result.png': '2', 'nested/preview.mp4': '3' }) };
        return { stdout: JSON.stringify(files), stderr: '' };
      }
      if (args[0] === 'download') {
        if (args[3] === '/content/vf_out') throw new Error('Cannot download a directory');
        writeFileSync(args[4], 'out-bytes');
      }
      return { stdout: 'ok', stderr: '' };
    });

    const runner = new ColabCliRunner({
      findBinaryFn: (name) => `/mock/${name}`,
      execFileFn,
    });

    const resKeep = await runner.executeScript({
      name: 'vf-script',
      gpu: 'L4',
      inlineScript: 'print("hi")',
      prompt: 'test prompt',
      inputPaths: [inputImg],
      localOutDir: outDir,
      keepRuntime: true,
    });
    expect(resKeep.stoppedAfterRun).toBe(false);
    expect(resKeep.outputFiles.some((p) => p.endsWith('result.png'))).toBe(true);
    expect(resKeep.outputFiles).toContain(join(outDir, 'nested', 'preview.mp4'));
    expect(calls.filter(call => call[0] === 'download')).toHaveLength(2);
    expect(calls.some((a) => a[0] === 'upload' && a[4] === '/content/vf_in/ref.png')).toBe(true);
    expect(calls.some((a) => a[0] === 'stop')).toBe(false);

    calls.length = 0;
    const resStop = await runner.executeScript({
      name: 'vf-script',
      gpu: 'L4',
      inlineScript: 'print("bye")',
      localOutDir: outDir,
      keepRuntime: false,
    });
    expect(resStop.stoppedAfterRun).toBe(true);
    expect(calls.some((a) => a[0] === 'stop' && a[2] === 'vf-script')).toBe(true);
  });
});

it('识别 CLI 0.8 的版本、命名会话和 IDLE/BUSY 状态，不接管无本地名称的会话', async () => {
  const runner = new ColabCliRunner({
    findBinaryFn: (name) => '/mock/' + name,
    execFileFn: async (_file, args) => {
      if (args[0] === 'version') return { stdout: 'Version: 0.8.1', stderr: '' };
      if (args[0] === 'sessions')
        return {
          stdout:
            '[?] endpoint-a | Hardware: L4 | Shape: Standard | Variant: GPU\n[clip] endpoint-b | Hardware: A100 | Shape: High RAM | Variant: GPU',
          stderr: '',
        };
      if (args[0] === 'status')
        return { stdout: '[clip] endpoint-b | Hardware: A100 | Status: IDLE', stderr: '' };
      throw new Error('unknown subcommand');
    },
  });
  expect((await runner.detect()).version).toContain('0.8.1');
  const sessions=await runner.listSessions();
  expect(sessions.find(s=>s.web)).toMatchObject({gpu:'L4',status:'running',forwardedUrl:null});
  expect(sessions.filter(s=>!s.web).map(s=>[s.name,s.gpu])).toEqual([['clip','A100']]);
  expect((await runner.getStatus('clip')).status).toBe('running');
});

it('区分云端正在分配、已停机、异常和工作池中可接单的 GPU', async () => {
  const { colabSessionLabel } = await import('../src/shared/studio-types');
  expect(colabSessionLabel('starting', false)).toBe('分配中');
  expect(colabSessionLabel('stopped', false)).toBe('已停止');
  expect(colabSessionLabel('error', false)).toBe('连接异常');
  expect(colabSessionLabel('running', true)).toBe('忙碌');
  expect(colabSessionLabel('running', false)).toBe('空闲');
});

it('仅在单会话时采用账号实测 CU 单价，不能把多卡总费率算到一张卡', async () => {
  let active = 1;
  const runner = new ColabCliRunner({
    findBinaryFn: () => '/mock/colab',
    execFileFn: async (_file, args) => {
      expect(args).toEqual(['usage']);
      return { stdout: 'Current balance: 100.00 compute units\nUsage rate: 2.73/hr\nActive assignments: ' + active, stderr: '' };
    },
  });
  expect(await runner.singleSessionRate()).toBe(2.73);
  active = 2;
  expect(await runner.singleSessionRate()).toBeNull();
});

it('Colab 在分配期间返回 503 时保留可操作提示，避免把本机路径和长命令当成原因', async () => {
  const runner = new ColabCliRunner({
    findBinaryFn: () => '/mock/colab',
    execFileFn: async () => {throw new Error('Command failed: /mock/colab new --gpu A100\n[colab] Backend returned HTTP 503 while allocating A100.');},
  });
  await expect(runner.startSession({name:'isolated',gpu:'A100'})).rejects.toThrow(/503.*其他 GPU/);
});

it('同一机器的 Colab 会话和本地转发只计一次，停机后不显示旧探测结果',async()=>{
  const {countOnlineCompute}=await import('../src/shared/compute-status');
  const endpoint = {id:'colab-cli:demo',enabled:true,baseUrl:'http://127.0.0.1:8188',label:'测试',cuPerHour:1,
    lastProbe:{ok:true,vramFreeBytes:null,vramTotalBytes:null,ramFreeBytes:null,latencyMs:2,
      pendingCount:0,runningCount:0,probedAt:1}};
  const group={kind:'comfyui' as const,enabled:true,config:{endpoints:[endpoint]}};
  expect(countOnlineCompute([{name:'demo',status:'running'}],[group])).toBe(1);
  expect(countOnlineCompute([{name:'demo',status:'stopped'}],[group])).toBe(0);
  expect(countOnlineCompute([],[group])).toBe(0);
  expect(countOnlineCompute([],[{...group,config:{endpoints:[{...endpoint,id:'local'}]}}])).toBe(1);
});

it('网页分配仅接入选中的卡，不新建或释放，握手后清理临时 CLI 配置', async () => {
  const service = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if(req.url?.startsWith('/object_info/')){res.end(JSON.stringify({[req.url.split('/').at(-1)!]:{input:{required:{}}}}));return;}
    if(req.url?.startsWith('/models/')){
      const group=req.url.split('/').at(-1);
      res.end(JSON.stringify(group==='model_patches'?[]:weights.filter(v=>v.target.startsWith(group+'/')).map(v=>v.target.split('/')[1])));return;
    }
    res.end(
      JSON.stringify(
        req.url === '/system_stats'
          ? { system: { comfyui_version: '0.49.0' }, devices: [{ name: 'cuda:0 NVIDIA H100' }] }
          : { queue_running: [], queue_pending: [] },
      ),
    );
  });
  await new Promise<void>((resolve) => service.listen(0, '127.0.0.1', resolve));
  const address = service.address();
  if (!address || typeof address === 'string') throw Error('port');
  let listing =
    '[?] first-runtime | Hardware: H100 | Shape: Standard | Variant: GPU\n[?] other-runtime | Hardware: A100 | Shape: High-RAM | Variant: GPU';
  const calls: string[][] = [];
  let configPath = '';
  const child = makeFakeChild();
  const runner = new ColabCliRunner({
    findBinaryFn: (name) => '/mock/bin/' + name,
    execFileFn: async (_file, args) => {
      calls.push(args);
      if (args[0] === 'version') return { stdout: 'Version: 0.8.1', stderr: '' };
      if (args[0] !== 'sessions') throw Error('Unexpected command');
      return { stdout: listing, stderr: '' };
    },
    spawnFn: (_file, args) => {
      const proxy = args.find((a) => a.startsWith('ProxyCommand='))!;
      expect(proxy).toMatch(/ --config '.+' ssh --proxy-mode$/);
      expect(proxy).not.toMatch(/ -s |--gpu|--rm|--force/);
      configPath = /--config '([^']+)'/.exec(proxy)![1];
      const config = JSON.parse(readFileSync(configPath, 'utf8'));
      expect(Object.keys(config)).toHaveLength(1);
      expect(Object.values(config)[0]).toMatchObject({ endpoint: 'first-runtime', token: '', url: '' });
      if (process.platform !== 'win32') expect(statSync(configPath).mode & 0o077).toBe(0);
      return child;
    },
  });
  try {
    const sessions = await runner.listSessions();
    expect(sessions).toHaveLength(2);
    const first = sessions.find((s) => s.gpu === 'H100')!;
    const name = first.name;
    expect(first.web).toBe(true);
    expect(first.raw).not.toContain('first-runtime');
    expect((await runner.listSessions()).map((s) => s.name)).toEqual(sessions.map((s) => s.name));
    expect(new Set(sessions.map((s) => s.name)).size).toBe(2);
    await expect(runner.startSession({ name, gpu: 'H100' })).rejects.toThrow('网页');
    await expect(runner.stopSession(name)).rejects.toThrow('网页');
    const linked = await runner.startPortForward({ name, localPort: address.port });
    expect(linked.webComfy).toMatchObject({version:'0.49.0',device:'cuda:0 NVIDIA H100',reference:'present',control:'missing',running:0,pending:0});
    expect(linked.webComfy?.missing).toEqual([weights.find(r=>r.target.startsWith('model_patches/'))?.target.split('/')[1]]);
    expect(linked).toMatchObject({
      web: true,
      forwardedUrl: 'http://127.0.0.1:' + address.port,
      gpu: 'H100',
    });
    expect(existsSync(configPath)).toBe(false);
    await runner.stopPortForward(name);
    expect(child.killedWith).toContain('SIGTERM');
    listing = '[?] other-runtime | Hardware: A100 | Shape: High-RAM | Variant: GPU';
    await expect(runner.startPortForward({ name })).rejects.toThrow('网页');
    expect(calls.some((args) => args.includes('new') || args.includes('stop'))).toBe(false);
  } finally {
    await runner.disposeAll();
    await new Promise<void>((resolve) => service.close(() => resolve()));
  }
});

import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, statSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type {
  ColabCliDetection,
  ColabGpuTier,
  ColabScriptRunRequest,
  ColabScriptRunResult,
  ColabSessionInfo,
  ComputeRunner,
} from './types';

import { chooseWebA100, startOnA100 } from './a100';
import { checkWebComfy, isWebSession, webAssignment, withWebConfig } from './colab-web';

const execFileAsync = promisify(execFile);

const SESSION_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;

export const COLAB_CLI_INSTALL_HINT = 'uv tool install google-colab-cli';

export function sanitizeSessionName(name: string): string {
  const trimmed = name.trim();
  if (!SESSION_NAME_RE.test(trimmed)) {
    throw new Error('Colab 会话名仅允许字母、数字、下划线或短横线（1–64 字符）');
  }
  return trimmed;
}

export function gpuCuPerHour(gpu: ColabGpuTier): number {
  switch (gpu) {
    case 'CPU':
      return 0.1;
    case 'T4':
      return 1.96;
    case 'L4':
      return 4.82;
    case 'A100':
      return 13.1;
    case 'H100':
      return 25.0;
    case 'TPU':
      return 5.0;
    default:
      return 13.1;
  }
}

function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

function isExecutableFile(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function defaultFindBinary(name: string, opts?: { pathEnv?: string; homeDir?: string }): string | null {
  const bin = process.platform === 'win32' ? `${name}.exe` : name;
  const rawPath = opts?.pathEnv ?? process.env.PATH ?? '';
  const dirs = rawPath.split(delimiter).filter(Boolean);
  const home = opts?.homeDir ?? homedir();
  const extraDirs = [join(home, '.local', 'bin'), join(home, '.cargo', 'bin')];
  if (opts?.pathEnv === undefined && process.platform === 'darwin') {
    extraDirs.push('/opt/homebrew/bin', '/usr/local/bin');
  }
  for (const dir of [...dirs, ...extraDirs]) {
    const candidate = join(dir, bin);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

async function pickFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('无法分配本地转发端口')));
        return;
      }
      const port = addr.port;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

function parseSessionStatus(raw: string): ColabSessionInfo['status'] {
  const lower = raw.toLowerCase();
  if (/no active sessions?|inactive|not running/.test(lower)) return 'stopped';
  if (/status:\s*(?:idle|busy)\b/.test(lower) || /\b(running|active|ready)\b/.test(lower)) return 'running';
  if (lower.includes('starting') || lower.includes('allocating') || lower.includes('pending')) return 'starting';
  if (lower.includes('stopped') || lower.includes('terminated') || lower.includes('not found') || lower.includes('no session')) return 'stopped';
  if (lower.includes('error') || lower.includes('failed')) return 'error';
  return 'unknown';
}

function parseGpuLabel(raw: string): string | null {
  const match = /\b(A100|H100|L4|T4|G4|V100|TPU|v5e1|CPU)\b/i.exec(raw.split(/hardware:\s*/i).at(-1) ?? raw);
  return match ? match[1].toUpperCase() : null;
}

// The CLI downloads single files. Compare two listings to avoid importing old outputs.
const LIST_OUTPUTS = [
  'import json, pathlib, sys',
  'root = pathlib.Path(sys.argv[1]).resolve()',
  'files = {str(p.relative_to(root)): str(p.stat().st_mtime_ns) + ":" + str(p.stat().st_size)',
  '         for p in root.rglob("*") if p.is_file() and not p.is_symlink() and root in p.resolve().parents}',
  'print(json.dumps(files))',
].join('\n');

export interface ExecResult {
  stdout: string;
  stderr: string;
}

export type ExecFileFn = (
  file: string,
  args: string[],
  options?: { timeout?: number },
) => Promise<ExecResult>;

export type SpawnFn = (
  command: string,
  args: string[],
  options?: { stdio?: 'ignore' | 'pipe' },
) => ChildProcess;

export interface ColabCliRunnerOptions {
  execFileFn?: ExecFileFn;
  spawnFn?: SpawnFn;
  findBinaryFn?: (name: string) => string | null;
  pathEnv?: string;
  homeDir?: string;
}

interface ForwardEntry {
  webComfy?:ColabSessionInfo['webComfy'];
  child: ChildProcess;
  localPort: number;
  remotePort: number;
  forwardedUrl: string;
  startedAt: number;
}

export class ColabCliRunner extends EventEmitter implements ComputeRunner {
  readonly id = 'colab-cli';
  private readonly execFileFn: ExecFileFn;
  private readonly spawnFn: SpawnFn;
  private readonly findBinaryFn: (name: string) => string | null;
  private readonly sessions = new Map<string, ColabSessionInfo>();
  private readonly forwards = new Map<string, ForwardEntry>();

  constructor(opts: ColabCliRunnerOptions = {}) {
    super();
    this.execFileFn =
      opts.execFileFn ??
      (async (file, args, options) => {
        const res = await execFileAsync(file, args, {
          timeout: options?.timeout ?? 120_000,
          // Let the caller reconcile an ambiguous allocation before retrying.
          ...(args[0] === 'new' && { env: {
            ...process.env, COLAB_CLI_ASSIGN_RETRIES: process.env.COLAB_CLI_ASSIGN_RETRIES ?? '0',
            COLAB_CLI_REQUEST_TIMEOUT: process.env.COLAB_CLI_REQUEST_TIMEOUT ?? '120',
          } }),
          maxBuffer: 16 * 1024 * 1024,
        });
        return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
      });
    this.spawnFn =
      opts.spawnFn ??
      ((command, args, options) => spawn(command, args, { stdio: options?.stdio ?? 'ignore' }));
    this.findBinaryFn =
      opts.findBinaryFn ??
      ((name) => defaultFindBinary(name, { pathEnv: opts.pathEnv, homeDir: opts.homeDir }));
  }

  private emitSession(info: ColabSessionInfo): ColabSessionInfo {
    this.sessions.set(info.name, info);
    this.emit('sessionUpdated', info);
    return info;
  }

  private requireColabBinary(): string {
    const bin = this.findBinaryFn('colab');
    if (!bin) {
      throw new Error(`未检测到 google-colab-cli，请先执行：${COLAB_CLI_INSTALL_HINT}`);
    }
    return bin;
  }

  async detect(): Promise<ColabCliDetection> {
    const binaryPath = this.findBinaryFn('colab');
    const uvInstalled = Boolean(this.findBinaryFn('uv'));
    const sshInstalled = Boolean(this.findBinaryFn('ssh'));
    let version: string | null = null;
    if (binaryPath) {
      try {
        const res = await this.execFileFn(binaryPath, ['version'], { timeout: 10_000 })
          .catch(() => this.execFileFn(binaryPath, ['--version'], { timeout: 10_000 }));
        version = (res.stdout || res.stderr).trim().split('\n')[0] || null;
      } catch {
        version = null;
      }
    }
    return {
      installed: Boolean(binaryPath),
      binaryPath,
      version,
      uvInstalled,
      sshInstalled,
      installHint: COLAB_CLI_INSTALL_HINT,
    };
  }

  private buildSessionInfo(name: string, partial: Partial<ColabSessionInfo>): ColabSessionInfo {
    const prev = this.sessions.get(name);
    const fwd = this.forwards.get(name);
    return {
      name,
      ...(isWebSession(name) && { web: true }),
      ...(fwd?.webComfy?{webComfy:fwd.webComfy}:{}),
      status: partial.status ?? prev?.status ?? 'unknown',
      gpu: partial.gpu ?? prev?.gpu ?? null,
      raw: partial.raw ?? prev?.raw ?? '',
      localPort: partial.localPort !== undefined ? partial.localPort : (fwd?.localPort ?? prev?.localPort ?? null),
      remotePort: partial.remotePort !== undefined ? partial.remotePort : (fwd?.remotePort ?? prev?.remotePort ?? null),
      forwardedUrl: partial.forwardedUrl !== undefined ? partial.forwardedUrl : (fwd?.forwardedUrl ?? prev?.forwardedUrl ?? null),
      startedAt: partial.startedAt !== undefined ? partial.startedAt : (prev?.startedAt ?? null),
      lastActiveAt: partial.lastActiveAt ?? Date.now(),
      error: partial.error !== undefined ? partial.error : null,
    };
  }

  async listSessions(): Promise<ColabSessionInfo[]> {
    const colabBin = this.findBinaryFn('colab');
    if (!colabBin) {
      return [...this.sessions.values()];
    }
    try {
      const res = await this.execFileFn(colabBin, ['sessions'], { timeout: 15_000 });
      const lines = res.stdout
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/^(name|session|-+|no active)/i.test(l));
      const seen = new Set<string>();
      for (const line of lines) {
        const web = webAssignment(line);
        if (web) {
          seen.add(web.name);
          this.sessions.set(
            web.name,
            this.buildSessionInfo(web.name, {
              status: 'running',
              gpu: web.gpu,
              raw: '网页运行时 · ' + web.gpu + ' · …' + web.endpoint.slice(-6),
            }),
          );
          continue;
        }
        const bracket = /^\[([^\]]+)\]\s+/.exec(line);
        const firstToken = bracket ? bracket[1] : line.split(/\s+/)[0];
        if (firstToken === 'colab' && !line.includes('Hardware:')) continue;
        if (!firstToken || !SESSION_NAME_RE.test(firstToken) || isWebSession(firstToken)) continue;
        seen.add(firstToken);
        const info = this.buildSessionInfo(firstToken, {
          status: parseSessionStatus(line) === 'unknown' ? 'running' : parseSessionStatus(line),
          gpu: parseGpuLabel(line),
          raw: line,
        });
        this.sessions.set(firstToken, info);
      }
      for (const [name, prev] of this.sessions.entries()) {
        if (prev.web && !seen.has(name)) {
          if (this.forwards.has(name)) await this.stopPortForward(name);
          this.emitSession(this.buildSessionInfo(name, {status:'stopped',forwardedUrl:null,localPort:null,remotePort:null}));
          this.sessions.delete(name);
          continue;
        }
        if (!seen.has(name) && !this.forwards.has(name) && prev.status === 'running') {
          this.sessions.set(name, this.buildSessionInfo(name, { status: 'stopped', localPort: null, remotePort: null, forwardedUrl: null }));
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      for (const [name, prev] of this.sessions.entries()) {
        this.sessions.set(name, { ...prev, error: msg });
      }
    }
    return [...this.sessions.values()];
  }

  /** The CLI reports an account-wide rate. Never charge it to each concurrent device. */
  async singleSessionRate(): Promise<number | null> {
    const bin = this.findBinaryFn('colab');
    if (!bin) return null;
    try {
      const { stdout } = await this.execFileFn(bin, ['usage'], { timeout: 10_000 });
      if (!/^Active assignments:\s*1\s*$/mi.test(stdout)) return null;
      const rate = Number(/^Usage rate:\s*(\d+(?:\.\d+)?)\s*\/hr\s*$/mi.exec(stdout)?.[1]);
      return Number.isFinite(rate) && rate > 0 ? rate : null;
    } catch {
      return null;
    }
  }

  async startSession(opts: { name: string; gpu: ColabGpuTier; highMem?: boolean }): Promise<ColabSessionInfo> {
    const safeName = sanitizeSessionName(opts.name);
    if (isWebSession(safeName)) throw new Error('网页运行时只能在 Colab 网页申请');
    const colabBin = this.requireColabBinary();
    this.emitSession(
      this.buildSessionInfo(safeName, {
        status: 'starting',
        gpu: opts.gpu,
        startedAt: Date.now(),
        error: null,
      }),
    );

    const args = ['new', '-s', safeName];
    if (opts.gpu === 'TPU') {
      args.push('--tpu', 'v5e1');
    } else if (opts.gpu !== 'CPU') {
      args.push('--gpu', opts.gpu);
    }
    if (opts.highMem) {
      args.push('--high-mem');
    }

    try {
      const res = await this.execFileFn(colabBin, args, { timeout: 180_000 });
      const raw = `${res.stdout}\n${res.stderr}`.trim();
      return this.emitSession(
        this.buildSessionInfo(safeName, {
          status: 'running',
          gpu: opts.gpu,
          raw,
          startedAt: Date.now(),
          error: null,
        }),
      );
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      const timedOut = (err as {killed?: boolean})?.killed || /timed? ?out|timeout/i.test(detail);
      const msg = /HTTP 503/i.test(detail)
        ? `Colab 暂时无法分配 ${opts.gpu} (HTTP 503)，请核对当前会话后选择其他 GPU 或稍后再试`
        : timedOut ? 'Colab 分配超时，请先检查现有会话，避免重复申请' : detail;
      this.emitSession(this.buildSessionInfo(safeName, { status: 'error', gpu: opts.gpu, error: msg }));
      throw new Error(msg, { cause: err });
    }
  }

  async getStatus(name: string): Promise<ColabSessionInfo> {
    const safeName = sanitizeSessionName(name);
    if (isWebSession(safeName)) {
      return (await this.listSessions()).find(s => s.name === safeName) ??
        this.buildSessionInfo(safeName, {status:'stopped', error:'网页运行时已离线'});
    }
    const colabBin = this.findBinaryFn('colab');
    if (!colabBin) {
      return this.buildSessionInfo(safeName, { status: 'stopped', error: `未安装 google-colab-cli` });
    }
    try {
      const res = await this.execFileFn(colabBin, ['status', '-s', safeName], { timeout: 15_000 });
      const raw = `${res.stdout}\n${res.stderr}`.trim();
      return this.emitSession(
        this.buildSessionInfo(safeName, {
          status: parseSessionStatus(raw),
          gpu: parseGpuLabel(raw),
          raw,
          error: null,
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return this.emitSession(
        this.buildSessionInfo(safeName, {
          status: parseSessionStatus(msg) === 'stopped' ? 'stopped' : 'error',
          raw: msg,
          error: msg,
        }),
      );
    }
  }

  async stopPortForward(name: string): Promise<ColabSessionInfo | null> {
    const safeName = sanitizeSessionName(name);
    const entry = this.forwards.get(safeName);
    this.forwards.delete(safeName);
    if (entry) {
      try {
        entry.child.kill('SIGTERM');
      } catch {
        // ignore
      }
      const timer = setTimeout(() => {
        try {
          if (entry.child.exitCode === null) {
            entry.child.kill('SIGKILL');
          }
        } catch {
          // ignore
        }
      }, 1500);
      timer.unref?.();
    }
    if (!this.sessions.has(safeName)) return null;
    return this.emitSession(
      this.buildSessionInfo(safeName, {
        localPort: null,
        remotePort: null,
        forwardedUrl: null,
      }),
    );
  }

  async stopSession(name: string): Promise<ColabSessionInfo> {
    const safeName = sanitizeSessionName(name);
    if (isWebSession(safeName)) throw new Error('请在 Colab 网页管理运行时，VideoFlow 只断开转发');
    await this.stopPortForward(safeName);
    const colabBin = this.requireColabBinary();
    try {
      const res = await this.execFileFn(colabBin, ['stop', '-s', safeName], { timeout: 60_000 });
      return this.emitSession(
        this.buildSessionInfo(safeName, {
          status: 'stopped',
          raw: `${res.stdout}\n${res.stderr}`.trim(),
          localPort: null,
          remotePort: null,
          forwardedUrl: null,
          error: null,
        }),
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return this.emitSession(
        this.buildSessionInfo(safeName, {
          status: 'error',
          error: msg,
        }),
      );
    }
  }

  async findWebA100(name?: string) {
    const bin = this.requireColabBinary();
    const { stdout } = await this.execFileFn(bin, ['sessions'], { timeout: 15_000 });
    return chooseWebA100(stdout, name);
  }

  async prepareWebA100(name: string, resourcesDir: string, report: (text: string) => void, signal: AbortSignal) {
    const target = await this.findWebA100(name);
    const ssh = this.findBinaryFn('ssh');
    const bin = this.requireColabBinary();
    if (!target || !ssh || !/\b0\.8\.1\b/.test((await this.detect()).version ?? ''))
      throw Error('网页启动需要 SSH 和 google-colab-cli 0.8.1');
    await startOnA100({
      target, ssh, resourcesDir, report, signal, spawn: this.spawnFn,
      proxy: path => posixSingleQuote(bin) + ' --config ' + posixSingleQuote(path) + ' ssh --proxy-mode',
    });
  }

  async startPortForward(opts: {
    name: string;
    remotePort?: number;
    localPort?: number;
    ensureSession?: boolean;
    gpu?: ColabGpuTier;
    highMem?: boolean;
  }): Promise<ColabSessionInfo> {
    const safeName = sanitizeSessionName(opts.name);
    const remotePort = Math.floor(opts.remotePort ?? 8188);
    if (remotePort < 1 || remotePort > 65535) {
      throw new Error(`远端端口号非法：${remotePort}`);
    }
    const colabBin = this.requireColabBinary();
    const sshBin = this.findBinaryFn('ssh');
    if (!sshBin) {
      throw new Error('未检测到系统 ssh 可执行文件，无法建立本地端口转发');
    }

    if (isWebSession(safeName)) {
      const { stdout } = await this.execFileFn(colabBin, ['sessions'], { timeout: 15000 });
      const selected = stdout
        .split(/\r?\n/)
        .map((line) => webAssignment(line.trim()))
        .find((item) => item?.name === safeName);
      if (!selected) throw new Error('未找到选中的网页 GPU，请刷新并核对登录账号。未申请新会话。');
      const version = (await this.detect()).version;
      if (!version || !/\b0\.8\.1\b/.test(version)) {
        throw new Error('网页接入当前支持 google-colab-cli 0.8.1。其他版本可使用离线批处理。未申请新会话。');
      }
      return withWebConfig(selected, async (config) => {
        const proxy = `${posixSingleQuote(colabBin)} --config ${posixSingleQuote(config)} ssh --proxy-mode`;
        return this.openForward(safeName, sshBin, proxy, remotePort, opts.localPort, selected.gpu);
      });
    }
    if (opts.ensureSession) {
      const current = await this.getStatus(safeName);
      if (current.status !== 'running') {
        await this.startSession({ name: safeName, gpu: opts.gpu ?? 'A100', highMem: opts.highMem });
      }
    }

    const proxy = `${posixSingleQuote(colabBin)} ssh --proxy-mode -s ${safeName}`;
    return this.openForward(safeName, sshBin, proxy, remotePort, opts.localPort, opts.gpu);
  }

  private async openForward(
    safeName:string, sshBin:string, proxy:string, remotePort:number, port?:number, gpu?:string,
  ):Promise<ColabSessionInfo>{
    await this.stopPortForward(safeName);
    const localPort = port ?? (await pickFreeLoopbackPort());
    const sshArgs = [
      '-N',
      '-L',
      `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
      '-o',
      `ProxyCommand=${proxy}`,
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'UserKnownHostsFile=/dev/null',
      '-o',
      'ExitOnForwardFailure=yes',
      '-o',
      'ServerAliveInterval=30',
      '-o',
      'ServerAliveCountMax=3',
      'root@colab',
    ];

    const child = this.spawnFn(sshBin, sshArgs, { stdio: 'ignore' });
    const forwardedUrl = `http://127.0.0.1:${localPort}`;
    const entry: ForwardEntry = {
      child,
      localPort,
      remotePort,
      forwardedUrl,
      startedAt: Date.now(),
    };
    this.forwards.set(safeName, entry);

    child.on?.('exit', (code) => {
      if (this.forwards.get(safeName)?.child === child) {
        this.forwards.delete(safeName);
        this.emitSession(
          this.buildSessionInfo(safeName, {
            localPort: null,
            remotePort: null,
            forwardedUrl: null,
            error: code && code !== 0 ? `SSH 端口转发已退出 (code ${code})` : null,
          }),
        );
      }
    });
    child.on?.('error', (err) => {
      if (this.forwards.get(safeName)?.child === child) {
        this.forwards.delete(safeName);
        this.emitSession(
          this.buildSessionInfo(safeName, {
            localPort: null,
            remotePort: null,
            forwardedUrl: null,
            error: err.message,
          }),
        );
      }
    });

    if (isWebSession(safeName)) {
      try {
        entry.webComfy=await checkWebComfy(forwardedUrl, () => this.forwards.get(safeName)?.child === child);
      } catch (err) {
        if (this.forwards.get(safeName)?.child === child) await this.stopPortForward(safeName);
        throw err;
      }
    }
    return this.emitSession(
      this.buildSessionInfo(safeName, {
        status: 'running',
        gpu,
        localPort,
        remotePort,
        forwardedUrl,
        error: null,
      }),
    );
  }

  async upload(name: string, localPath: string, remotePath: string): Promise<void> {
    const safeName = sanitizeSessionName(name);
    const colabBin = this.requireColabBinary();
    await this.execFileFn(colabBin, ['upload', '-s', safeName, localPath, remotePath], {
      timeout: 300_000,
    });
  }

  async download(name: string, remotePath: string, localPath: string): Promise<void> {
    const safeName = sanitizeSessionName(name);
    const colabBin = this.requireColabBinary();
    await this.execFileFn(colabBin, ['download', '-s', safeName, remotePath, localPath], {
      timeout: 300_000,
    });
  }

  async executeScript(req: ColabScriptRunRequest): Promise<ColabScriptRunResult> {
    const safeName = sanitizeSessionName(req.name);
    if (isWebSession(safeName)) throw new Error('网页运行时只支持接入已启动的 ComfyUI');
    const colabBin = this.requireColabBinary();
    const remoteOutDir = (req.remoteOutDir || '/content/vf_out').trim();
    const runMetaDir = join(req.localOutDir, '.vf-run');
    await mkdir(runMetaDir, { recursive: true });

    let resolvedScript = req.scriptPath?.trim() || '';
    if (!resolvedScript) {
      if (!req.inlineScript || !req.inlineScript.trim()) {
        throw new Error('Colab 脚本节点未提供脚本路径或内联 Python 代码');
      }
      resolvedScript = join(runMetaDir, 'run.py');
      await writeFile(resolvedScript, req.inlineScript, 'utf8');
    } else if (!existsSync(resolvedScript)) {
      throw new Error(`未找到脚本文件：${resolvedScript}`);
    }

    if (!req.sessionReady) {
      const current = await this.getStatus(safeName);
      if (current.status !== 'running') {
        await this.startSession({ name: safeName, gpu: req.gpu, highMem: req.highMem });
      }
    }

    const outputFiles: string[] = [];
    const listOutputs = async () => {
      const { stdout } = await this.execFileFn(colabBin,
        ['ssh', '-s', safeName, '--', 'python3', '-c', LIST_OUTPUTS, remoteOutDir], { timeout: 30_000 });
      return JSON.parse(stdout.trim().split(/\r?\n/).at(-1) ?? '{}') as Record<string, string>;
    };

    let stdout: string;
    let stderr: string;
    let stoppedAfterRun = false;
    try {
      await this.execFileFn(colabBin, ['ssh', '-s', safeName, '--', 'mkdir', '-p', '/content/vf_in', remoteOutDir], {
        timeout: 30_000,
      });

      const uploadedInputs: string[] = [];
      for (const localFile of req.inputPaths ?? []) {
        if (!existsSync(localFile)) throw new Error(`找不到脚本输入文件：${basename(localFile)}`);
        const name = basename(localFile);
        const path = `/content/vf_in/${name}`;
        const remoteFile = name === 'manifest.json' || uploadedInputs.includes(path)
          ? `/content/vf_in/${uploadedInputs.length}-${name}` : path;
        await this.upload(safeName, localFile, remoteFile);
        uploadedInputs.push(remoteFile);
      }

      const manifestLocal = join(runMetaDir, 'manifest.json');
      await writeFile(
        manifestLocal,
        JSON.stringify({ prompt: req.prompt ?? '', inputs: uploadedInputs, outDir: remoteOutDir }, null, 2),
        'utf8',
      );
      await this.upload(safeName, manifestLocal, '/content/vf_in/manifest.json');

      const before = await listOutputs();
      const execRes = await this.execFileFn(colabBin, ['exec', '-s', safeName, '-f', resolvedScript, '--timeout', '1800'], {
        timeout: 30 * 60_000,
      });
      stdout = execRes.stdout;
      stderr = execRes.stderr;

      for (const [name, version] of Object.entries(await listOutputs())) {
        if (before[name] === version) continue;
        const parts = name.split('/');
        if (parts.some(part => !part || part.startsWith('.') || /[\\:\0]/.test(part))) {
          throw new Error('远端输出包含非法文件名');
        }
        const dest = join(req.localOutDir, ...parts);
        await mkdir(dirname(dest), { recursive: true });
        await this.download(safeName, `${remoteOutDir}/${name}`, dest);
        outputFiles.push(dest);
      }
      if (!outputFiles.length) throw new Error(`Colab 脚本没有在 ${remoteOutDir} 生成新文件`);
    } finally {
      if (!req.keepRuntime) {
        try {
          stoppedAfterRun = (await this.stopSession(safeName)).status === 'stopped';
        } catch {
          stoppedAfterRun = false;
        }
      }
    }

    return { stdout, stderr, outputFiles, stoppedAfterRun };
  }

  async disposeAll(): Promise<void> {
    const names = [...this.forwards.keys()];
    await Promise.allSettled(names.map((name) => this.stopPortForward(name)));
  }
}

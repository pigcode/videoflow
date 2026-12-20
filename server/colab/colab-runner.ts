import type { ChildProcess } from 'node:child_process';
import {
  COLAB_CLI_INSTALL_HINT,
  COLAB_DEFAULT_PORTS,
  type ColabCliDetection,
  type ColabDeployStatus,
  type ColabEndpointHealth,
  type ColabExternalEngine,
  type ColabGpuTier,
  type ColabSessionInfo,
} from '../../shared/colab-types.ts';
import { resolveCliBinary } from '../agents/discovery.ts';
import { buildExternalAgentEnv } from '../agents/environment.ts';
import { runCommand, spawnManaged, stopChild } from '../child-processes.ts';
import { buildRemoteQueueProbePython, ColabDeployManager } from './colab-deploy.ts';
import {
  findBinaryInEnv,
  pickFreeLoopbackPort,
  posixSingleQuote,
  runColabPythonScript,
  type SpawnForwardFn,
} from './colab-exec.ts';
import {
  isWebSession,
  parseWebAssignment,
  supportsWebProxyAttach,
  waitForForwardedEngine,
  withWebConfig,
  type WebAssignment,
} from './colab-web.ts';

const SESSION_NAME_RE = /^[a-zA-Z0-9_-]{1,64}$/;
const GPU_LABEL_RE = /\b(A100|H100|L4|T4|G4|V100|TPU|v5e1|CPU)\b/i;
const HTTP_503_RE = /HTTP 503/i;
const SSH_429_STDERR_RE = /\b429\b|already-active ssh session/i;

class SshForwardError extends Error {
  readonly sshStderr: string;
  constructor(message: string, sshStderr: string) {
    super(message);
    this.name = 'SshForwardError';
    this.sshStderr = sshStderr;
  }
}

export interface ExecResult {
  stdout: string;
  stderr: string;
}

type TryExecResult =
  | { ok: true; stdout: string; stderr: string }
  | { ok: false; stdout: string; stderr: string; exitCode: number | null; timedOut: boolean };

export type ExecCommandFn = (
  file: string,
  args: string[],
  options?: { timeout?: number; env?: NodeJS.ProcessEnv; maxBuffer?: number; signal?: AbortSignal },
) => Promise<ExecResult>;

export type { SpawnForwardFn };

export type ExecPythonFn = (opts: {
  name: string;
  pythonSource: string;
  onLine?: (line: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}) => Promise<{ stdout: string; stderr: string }>;

export interface ColabCliRunnerOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  execCommandFn?: ExecCommandFn;
  execPythonFn?: ExecPythonFn;
  spawnFn?: SpawnForwardFn;
  findBinaryFn?: (name: string) => Promise<string | null> | string | null;
  waitForEngineFn?: (
    url: string,
    engine: ColabExternalEngine,
    isAlive: () => boolean,
  ) => Promise<ColabEndpointHealth>;
}

interface ForwardEntry {
  child: ChildProcess;
  localPort: number;
  remotePort: number;
  forwardedUrl: string;
  engine: ColabExternalEngine;
  endpointHealth?: ColabEndpointHealth;
  startedAt: number;
}

export function sanitizeSessionName(name: string): string {
  const trimmed = name.trim();
  if (!SESSION_NAME_RE.test(trimmed)) {
    throw new Error('Colab session name may only contain letters, digits, underscores, or hyphens (1-64 chars).');
  }
  return trimmed;
}

function parseSessionStatus(stdout: string): ColabSessionInfo['status'] {
  const lower = stdout.toLowerCase();
  if (/no active sessions?|inactive|not running/.test(lower)) return 'stopped';
  if (/status:\s*(?:idle|busy)\b/.test(lower) || /\b(running|active|ready)\b/.test(lower)) return 'running';
  if (lower.includes('starting') || lower.includes('allocating') || lower.includes('pending')) return 'starting';
  if (
    lower.includes('stopped') ||
    lower.includes('terminated') ||
    lower.includes('not found') ||
    lower.includes('no session')
  ) {
    return 'stopped';
  }
  if (lower.includes('error') || lower.includes('failed')) return 'error';
  return 'unknown';
}

function parseGpuLabel(stdout: string): string | null {
  const tail = stdout.split(/hardware:\s*/i).at(-1) ?? stdout;
  const match = GPU_LABEL_RE.exec(tail);
  return match ? match[1].toUpperCase() : null;
}

function formatFailureDetail(res: Extract<TryExecResult, { ok: false }>, fallback: string): string {
  const stderr = res.stderr.trim();
  const stdout = res.stdout.trim();
  const combined = [stderr, stdout].filter(Boolean).join('\n');
  if (combined) return combined;
  if (res.exitCode !== null) return `${fallback} (exit ${res.exitCode})`;
  return fallback;
}

export class ColabCliRunner {
  readonly id = 'colab-cli';
  readonly deploy: ColabDeployManager;
  private readonly env: NodeJS.ProcessEnv | undefined;
  private readonly execCommandFn: ExecCommandFn;
  private readonly execPythonFn: ExecPythonFn | undefined;
  private readonly spawnFn: SpawnForwardFn;
  private readonly findBinaryFn: (name: string) => Promise<string | null> | string | null;
  private readonly waitForEngineFn: (
    url: string,
    engine: ColabExternalEngine,
    isAlive: () => boolean,
  ) => Promise<ColabEndpointHealth>;
  private readonly sessions = new Map<string, ColabSessionInfo>();
  private readonly forwards = new Map<string, ForwardEntry>();

  constructor(opts: ColabCliRunnerOptions = {}) {
    const platform = opts.platform ?? process.platform;
    this.env = opts.env;
    this.execPythonFn = opts.execPythonFn;
    this.deploy = new ColabDeployManager(this);
    this.execCommandFn =
      opts.execCommandFn ??
      (async (file, args, options) => {
        const isAlloc = args[0] === 'new';
        const childEnv = isAlloc
          ? buildExternalAgentEnv(this.env, undefined, {
              COLAB_CLI_ASSIGN_RETRIES: '0',
              COLAB_CLI_REQUEST_TIMEOUT: '120',
              ...options?.env,
            })
          : options?.env
            ? { ...this.env, ...options.env }
            : this.env;
        return runCommand(file, args, {
          env: childEnv,
          timeout: options?.timeout ?? 120_000,
          maxBuffer: options?.maxBuffer ?? 16 * 1024 * 1024,
          signal: options?.signal,
        });
      });
    this.spawnFn =
      opts.spawnFn ??
      ((command, args, options) =>
        spawnManaged(command, args, {
          env: this.env,
          stdio: options?.stdio ?? 'ignore',
        }));
    this.findBinaryFn =
      opts.findBinaryFn ??
      (opts.env
        ? (name) => findBinaryInEnv(name, opts.env!, platform, opts.homeDir)
        : (name) => resolveCliBinary(name));
    this.waitForEngineFn = opts.waitForEngineFn ?? waitForForwardedEngine;
  }

  private async tryExec(
    file: string,
    args: string[],
    options: { timeout?: number; env?: NodeJS.ProcessEnv; maxBuffer?: number } = {},
  ): Promise<TryExecResult> {
    const timeoutMs = options.timeout ?? 120_000;
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    timer.unref?.();
    try {
      const res = await this.execCommandFn(file, args, {
        ...options,
        timeout: timeoutMs,
        signal: controller.signal,
      });
      return { ok: true, stdout: res.stdout, stderr: res.stderr };
    } catch (failure) {
      const rec = failure && typeof failure === 'object' ? (failure as Record<string, unknown>) : {};
      const stdout = typeof rec.stdout === 'string' ? rec.stdout : '';
      const stderr = typeof rec.stderr === 'string' ? rec.stderr : '';
      const exitCode = typeof rec.code === 'number' && Number.isFinite(rec.code) ? rec.code : null;
      const killed = rec.killed === true;
      return { ok: false, stdout, stderr, exitCode, timedOut: timedOut || killed };
    } finally {
      clearTimeout(timer);
    }
  }

  private async findBinary(name: string): Promise<string | null> {
    return this.findBinaryFn(name);
  }

  private async requireColabBinary(): Promise<string> {
    const bin = await this.findBinary('colab');
    if (!bin) {
      throw new Error(`google-colab-cli not found. Install with: ${COLAB_CLI_INSTALL_HINT}`);
    }
    return bin;
  }

  private buildSessionInfo(name: string, partial: Partial<ColabSessionInfo>): ColabSessionInfo {
    const prev = this.sessions.get(name);
    const fwd = this.forwards.get(name);
    const endpointHealth =
      partial.endpointHealth !== undefined ? partial.endpointHealth : fwd?.endpointHealth;
    return {
      name,
      ...(isWebSession(name) ? { web: true } : {}),
      status: partial.status ?? prev?.status ?? 'unknown',
      gpu: partial.gpu !== undefined ? partial.gpu : (prev?.gpu ?? null),
      raw: partial.raw ?? prev?.raw ?? '',
      localPort:
        partial.localPort !== undefined ? partial.localPort : (fwd?.localPort ?? prev?.localPort ?? null),
      remotePort:
        partial.remotePort !== undefined ? partial.remotePort : (fwd?.remotePort ?? prev?.remotePort ?? null),
      forwardedUrl:
        partial.forwardedUrl !== undefined ? partial.forwardedUrl : (fwd?.forwardedUrl ?? prev?.forwardedUrl ?? null),
      engine: partial.engine !== undefined ? partial.engine : (fwd?.engine ?? prev?.engine ?? null),
      startedAt: partial.startedAt !== undefined ? partial.startedAt : (prev?.startedAt ?? null),
      lastActiveAt: partial.lastActiveAt ?? Date.now(),
      error: partial.error !== undefined ? partial.error : null,
      ...(endpointHealth ? { endpointHealth } : {}),
    };
  }

  private setSession(info: ColabSessionInfo): ColabSessionInfo {
    this.sessions.set(info.name, info);
    return info;
  }

  async detect(): Promise<ColabCliDetection> {
    const [binaryPath, uvBin, sshBin] = await Promise.all([
      this.findBinary('colab'),
      this.findBinary('uv'),
      this.findBinary('ssh'),
    ]);
    let version: string | null = null;
    if (binaryPath) {
      const first = await this.tryExec(binaryPath, ['version'], { timeout: 10_000 });
      const res = first.ok ? first : await this.tryExec(binaryPath, ['--version'], { timeout: 10_000 });
      if (res.ok) {
        version = (res.stdout || res.stderr).trim().split('\n')[0] || null;
      }
    }
    return {
      installed: Boolean(binaryPath),
      binaryPath,
      version,
      uvInstalled: Boolean(uvBin),
      sshInstalled: Boolean(sshBin),
      installHint: COLAB_CLI_INSTALL_HINT,
    };
  }

  async listSessions(): Promise<ColabSessionInfo[]> {
    const colabBin = await this.findBinary('colab');
    if (!colabBin) {
      return [...this.sessions.values()];
    }
    const res = await this.tryExec(colabBin, ['sessions'], { timeout: 15_000 });
    if (!res.ok) {
      const detail = formatFailureDetail(res, 'Failed to query Colab sessions.');
      for (const [name, prev] of this.sessions.entries()) {
        this.sessions.set(name, { ...prev, error: detail });
      }
      return [...this.sessions.values()];
    }

    const lines = res.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !/^(name|session|-+|no active)/i.test(line));
    const seen = new Set<string>();
    for (const line of lines) {
      const web = parseWebAssignment(line);
      if (web) {
        seen.add(web.name);
        this.setSession(
          this.buildSessionInfo(web.name, {
            status: 'running',
            gpu: web.gpu,
            raw: `Web GPU (${web.gpu} · ...${web.endpoint.slice(-6)})`,
            error: null,
          }),
        );
        continue;
      }
      const bracket = /^\[([^\]]+)\]\s+/.exec(line);
      const firstToken = bracket ? bracket[1] : line.split(/\s+/)[0];
      if (firstToken === 'colab' && !line.includes('Hardware:')) continue;
      if (!firstToken || !SESSION_NAME_RE.test(firstToken) || isWebSession(firstToken)) continue;
      seen.add(firstToken);
      const parsedStatus = parseSessionStatus(line);
      this.setSession(
        this.buildSessionInfo(firstToken, {
          status: parsedStatus === 'unknown' ? 'running' : parsedStatus,
          gpu: parseGpuLabel(line),
          raw: line,
          error: null,
        }),
      );
    }
    for (const [name, prev] of this.sessions.entries()) {
      if (prev.web && !seen.has(name)) {
        if (this.forwards.has(name)) {
          await this.stopPortForward(name);
        }
        this.sessions.delete(name);
        continue;
      }
      if (!seen.has(name) && !this.forwards.has(name) && prev.status === 'running') {
        this.setSession(
          this.buildSessionInfo(name, {
            status: 'stopped',
            localPort: null,
            remotePort: null,
            forwardedUrl: null,
            engine: null,
          }),
        );
      }
    }
    return [...this.sessions.values()];
  }

  /**
   * The CLI reports an account-wide CU/hr rate. Return it only when exactly
   * one assignment is active so callers never double-count across devices.
   */
  async singleSessionRate(): Promise<number | null> {
    const bin = await this.findBinary('colab');
    if (!bin) return null;
    const res = await this.tryExec(bin, ['usage'], { timeout: 10_000 });
    if (!res.ok) return null;
    if (!/^Active assignments:\s*1\s*$/mi.test(res.stdout)) return null;
    const match = /^Usage rate:\s*(\d+(?:\.\d+)?)\s*\/hr\s*$/mi.exec(res.stdout);
    const rate = match ? Number(match[1]) : Number.NaN;
    return Number.isFinite(rate) && rate > 0 ? rate : null;
  }

  async getStatus(name: string): Promise<ColabSessionInfo> {
    const safeName = sanitizeSessionName(name);
    if (isWebSession(safeName)) {
      const found = (await this.listSessions()).find((s) => s.name === safeName);
      return found ?? this.buildSessionInfo(safeName, { status: 'stopped', error: 'Web GPU runtime is offline.' });
    }
    const colabBin = await this.findBinary('colab');
    if (!colabBin) {
      return this.buildSessionInfo(safeName, { status: 'stopped', error: 'google-colab-cli is not installed.' });
    }
    const res = await this.tryExec(colabBin, ['status', '-s', safeName], { timeout: 15_000 });
    const raw = `${res.stdout}\n${res.stderr}`.trim();
    if (!res.ok) {
      const detail = formatFailureDetail(res, 'Failed to query session status.');
      return this.setSession(
        this.buildSessionInfo(safeName, {
          status: res.exitCode === 0 ? parseSessionStatus(res.stdout) : 'error',
          raw: detail,
          error: detail,
        }),
      );
    }
    return this.setSession(
      this.buildSessionInfo(safeName, {
        status: parseSessionStatus(res.stdout),
        gpu: parseGpuLabel(res.stdout),
        raw,
        error: null,
      }),
    );
  }

  async startSession(opts: { name: string; gpu: ColabGpuTier; highMem?: boolean }): Promise<ColabSessionInfo> {
    const safeName = sanitizeSessionName(opts.name);
    if (isWebSession(safeName)) {
      throw new Error('Web GPU runtimes can only be allocated in Google Colab Web.');
    }
    const colabBin = await this.requireColabBinary();
    this.setSession(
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

    const res = await this.tryExec(colabBin, args, { timeout: 180_000 });
    if (!res.ok) {
      const stdio = `${res.stderr}\n${res.stdout}`.trim();
      const failureLabel = HTTP_503_RE.test(stdio)
        ? `Colab could not allocate ${opts.gpu} (HTTP 503). Refresh sessions first, then try another GPU tier or retry later.`
        : res.timedOut
          ? 'Colab allocation timed out. Refresh active sessions before retrying to avoid allocating duplicate GPUs.'
          : formatFailureDetail(res, 'Colab allocation failed.');
      this.setSession(this.buildSessionInfo(safeName, { status: 'error', gpu: opts.gpu, error: failureLabel }));
      throw new Error(failureLabel);
    }

    const raw = `${res.stdout}\n${res.stderr}`.trim();
    return this.setSession(
      this.buildSessionInfo(safeName, {
        status: 'running',
        gpu: opts.gpu,
        raw,
        startedAt: Date.now(),
        error: null,
      }),
    );
  }

  async stopPortForward(name: string): Promise<ColabSessionInfo | null> {
    const safeName = sanitizeSessionName(name);
    const entry = this.forwards.get(safeName);
    this.forwards.delete(safeName);
    if (entry) {
      await stopChild(entry.child);
    }
    if (!this.sessions.has(safeName)) return null;
    return this.setSession(
      this.buildSessionInfo(safeName, {
        localPort: null,
        remotePort: null,
        forwardedUrl: null,
        engine: null,
      }),
    );
  }

  async stopSession(name: string): Promise<ColabSessionInfo> {
    const safeName = sanitizeSessionName(name);
    if (isWebSession(safeName)) {
      throw new Error('Manage browser-allocated runtimes in Colab Web. OpenTV only disconnects the local SSH tunnel.');
    }
    await this.stopPortForward(safeName);
    const colabBin = await this.requireColabBinary();
    const res = await this.tryExec(colabBin, ['stop', '-s', safeName], { timeout: 60_000 });
    if (!res.ok) {
      return this.setSession(
        this.buildSessionInfo(safeName, {
          status: 'error',
          error: formatFailureDetail(res, 'Failed to stop Colab session.'),
        }),
      );
    }
    return this.setSession(
      this.buildSessionInfo(safeName, {
        status: 'stopped',
        raw: `${res.stdout}\n${res.stderr}`.trim(),
        localPort: null,
        remotePort: null,
        forwardedUrl: null,
        engine: null,
        error: null,
      }),
    );
  }

  getDeployStatus(): ColabDeployStatus {
    return this.deploy.getStatus();
  }

  async resolveTargetAssignment(name?: string): Promise<{ safeName: string; web: WebAssignment | null; gpu: string | null }> {
    const list = await this.listSessions();
    const requested = name?.trim();
    if (requested) {
      const safeName = sanitizeSessionName(requested);
      const found = list.find((s) => s.name === safeName);
      if (isWebSession(safeName)) {
        const web = await this.findWebAssignment(safeName);
        if (!web) throw new Error('Selected Web GPU runtime was not found. Refresh sessions in Colab Web first.');
        return { safeName, web, gpu: web.gpu };
      }
      return { safeName, web: null, gpu: found?.gpu ?? null };
    }
    const preferred =
      list.find((s) => s.web && s.status === 'running') ??
      list.find((s) => s.status === 'running');
    if (!preferred) {
      throw new Error('No active Colab GPU session found. Connect a GPU runtime in Google Colab Web first, then click Refresh.');
    }
    if (preferred.web) {
      const web = await this.findWebAssignment(preferred.name);
      if (!web) throw new Error('Selected Web GPU runtime went offline. Refresh sessions and retry.');
      return { safeName: preferred.name, web, gpu: web.gpu };
    }
    return { safeName: preferred.name, web: null, gpu: preferred.gpu };
  }

  private async findWebAssignment(safeName: string): Promise<WebAssignment | null> {
    const colabBin = await this.requireColabBinary();
    const listRes = await this.tryExec(colabBin, ['sessions'], { timeout: 15_000 });
    if (!listRes.ok) {
      throw new Error(formatFailureDetail(listRes, 'Failed to refresh Colab sessions before attaching Web GPU.'));
    }
    return (
      listRes.stdout
        .split(/\r?\n/)
        .map((line) => parseWebAssignment(line.trim()))
        .find((item) => item?.name === safeName) ?? null
    );
  }

  async execPythonOnSession(opts: {
    name: string;
    pythonSource: string;
    onLine?: (line: string) => void;
    signal?: AbortSignal;
    timeoutMs?: number;
  }): Promise<{ stdout: string; stderr: string }> {
    if (this.execPythonFn) {
      return this.execPythonFn(opts);
    }
    const safeName = sanitizeSessionName(opts.name);
    const colabBin = await this.requireColabBinary();
    return runColabPythonScript({
      colabBin,
      pythonSource: opts.pythonSource,
      spawnFn: this.spawnFn,
      onLine: opts.onLine,
      signal: opts.signal,
      timeoutMs: opts.timeoutMs,
      withArgs: async (runWithArgs, scriptPath) => {
        if (isWebSession(safeName)) {
          const selected = await this.findWebAssignment(safeName);
          if (!selected) throw new Error('Selected Web GPU runtime was not found. Refresh sessions and retry.');
          const { version } = await this.detect();
          if (!supportsWebProxyAttach(version)) throw new Error('Web GPU attach requires google-colab-cli >= 0.8.1.');
          return withWebConfig(selected, (configPath) =>
            runWithArgs(['--config', configPath, 'exec', '-f', scriptPath, '--timeout', '0']),
          );
        }
        return runWithArgs(['exec', '-s', safeName, '-f', scriptPath, '--timeout', '0']);
      },
    });
  }

  private async ensureRemoteQueueIdle(safeName: string, remotePort: number): Promise<void> {
    const res = await this.execPythonOnSession({
      name: safeName,
      pythonSource: buildRemoteQueueProbePython(remotePort),
      timeoutMs: 15_000,
    }).catch(() => null); // fail-open: If queue probe cannot connect, allow one forced SSH reclaim attempt.
    const marker = res?.stdout.split(/\r?\n/).find((line) => line.startsWith('[OTV_QUEUE] '));
    if (!marker) return;
    try {
      const parsed = JSON.parse(marker.slice('[OTV_QUEUE] '.length)) as { reachable?: boolean; running?: number };
      if (parsed.reachable && (parsed.running ?? 0) > 0) {
        throw new Error(
          'Colab GPU is currently rendering an active job on another SSH tunnel. Wait for the current render to finish before switching tunnels.',
        );
      }
    } catch (err) {
      if (err instanceof Error && err.name !== 'SyntaxError') throw err;
    }
  }

  async startPortForward(opts: {
    name: string;
    engine?: ColabExternalEngine;
    remotePort?: number;
    localPort?: number;
    ensureSession?: boolean;
    gpu?: ColabGpuTier;
    highMem?: boolean;
    verifyEndpoint?: boolean;
    forceSsh?: boolean;
  }): Promise<ColabSessionInfo> {
    const safeName = sanitizeSessionName(opts.name);
    const engine: ColabExternalEngine = opts.engine ?? 'comfyui';
    const remotePort = Math.floor(opts.remotePort ?? COLAB_DEFAULT_PORTS[engine]);
    if (!Number.isFinite(remotePort) || remotePort < 1 || remotePort > 65535) {
      throw new Error(`Invalid remote port: ${String(opts.remotePort)}`);
    }
    const colabBin = await this.requireColabBinary();
    const sshBin = await this.findBinary('ssh');
    if (!sshBin) {
      throw new Error('System ssh binary not found; cannot establish local port forwarding.');
    }

    const runWithRetry = async (baseProxy: string, gpu: string | null, verify: boolean) => {
      try {
        return await this.openForward(safeName, sshBin, baseProxy, engine, remotePort, opts.localPort, gpu, verify);
      } catch (err) {
        if (opts.forceSsh && err instanceof SshForwardError && SSH_429_STDERR_RE.test(err.sshStderr)) {
          await this.ensureRemoteQueueIdle(safeName, remotePort);
          return this.openForward(safeName, sshBin, `${baseProxy} --force`, engine, remotePort, opts.localPort, gpu, verify);
        }
        throw err;
      }
    };

    if (isWebSession(safeName)) {
      const selected = await this.findWebAssignment(safeName);
      if (!selected) {
        throw new Error('Selected Web GPU runtime was not found. Refresh sessions and check your Colab account. No new session was allocated.');
      }
      const { version } = await this.detect();
      if (!supportsWebProxyAttach(version)) {
        throw new Error('Web GPU attach requires google-colab-cli >= 0.8.1. No new session was allocated.');
      }
      return withWebConfig(selected, async (configPath) => {
        const proxy = `${posixSingleQuote(colabBin)} --config ${posixSingleQuote(configPath)} ssh --proxy-mode`;
        return runWithRetry(proxy, selected.gpu, true);
      });
    }

    if (opts.ensureSession) {
      const current = await this.getStatus(safeName);
      if (current.status !== 'running') {
        await this.startSession({ name: safeName, gpu: opts.gpu ?? 'L4', highMem: opts.highMem });
      }
    }

    const proxy = `${posixSingleQuote(colabBin)} ssh --proxy-mode -s ${safeName}`;
    return runWithRetry(proxy, opts.gpu ?? this.sessions.get(safeName)?.gpu ?? null, opts.verifyEndpoint !== false);
  }

  private async openForward(
    safeName: string,
    sshBin: string,
    proxy: string,
    engine: ColabExternalEngine,
    remotePort: number,
    requestedLocalPort: number | undefined,
    gpu: string | null,
    verifyEndpoint: boolean,
  ): Promise<ColabSessionInfo> {
    await this.stopPortForward(safeName);
    const localPort = requestedLocalPort ?? (await pickFreeLoopbackPort());
    const sshArgs = [
      '-N', '-L', `127.0.0.1:${localPort}:127.0.0.1:${remotePort}`,
      '-o', `ProxyCommand=${proxy}`,
      '-o', 'StrictHostKeyChecking=no',
      '-o', 'UserKnownHostsFile=/dev/null',
      '-o', 'ExitOnForwardFailure=yes',
      '-o', 'ServerAliveInterval=30',
      '-o', 'ServerAliveCountMax=3',
      'root@colab',
    ];

    const child = this.spawnFn(sshBin, sshArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
    let sshStderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      sshStderr = (sshStderr + chunk.toString('utf8')).slice(-4096);
    });
    const forwardedUrl = `http://127.0.0.1:${localPort}`;
    const entry: ForwardEntry = {
      child, localPort, remotePort, forwardedUrl, engine, startedAt: Date.now(),
    };
    this.forwards.set(safeName, entry);

    child.on?.('exit', (code) => {
      if (this.forwards.get(safeName)?.child === child) {
        this.forwards.delete(safeName);
        this.setSession(this.buildSessionInfo(safeName, {
          localPort: null, remotePort: null, forwardedUrl: null, engine: null,
          error: code && code !== 0 ? `SSH port forward exited with code ${code}.` : null,
        }));
      }
    });
    child.on?.('error', (err) => {
      if (this.forwards.get(safeName)?.child === child) {
        this.forwards.delete(safeName);
        this.setSession(this.buildSessionInfo(safeName, {
          localPort: null, remotePort: null, forwardedUrl: null, engine: null, error: err.message,
        }));
      }
    });

    if (verifyEndpoint) {
      try {
        entry.endpointHealth = await this.waitForEngineFn(
          forwardedUrl, engine, () => this.forwards.get(safeName)?.child === child,
        );
      } catch (err) {
        if (this.forwards.get(safeName)?.child === child) {
          await this.stopPortForward(safeName);
        }
        throw new SshForwardError(err instanceof Error ? err.message : String(err), sshStderr);
      }
    }

    return this.setSession(this.buildSessionInfo(safeName, {
      status: 'running', gpu, localPort, remotePort, forwardedUrl, engine, error: null,
      ...(entry.endpointHealth ? { endpointHealth: entry.endpointHealth } : {}),
    }));
  }

  async disposeAll(): Promise<void> {
    this.deploy.cancelDeploy();
    const names = [...this.forwards.keys()];
    await Promise.allSettled(names.map((name) => this.stopPortForward(name)));
  }
}

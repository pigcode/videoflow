import type { ChildProcess, StdioOptions } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stopChild } from '../child-processes.ts';

export type SpawnForwardFn = (
  command: string,
  args: string[],
  options?: { stdio?: StdioOptions },
) => ChildProcess;

export function posixSingleQuote(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

export function isExecutableFile(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    return statSync(filePath).isFile();
  } catch {
    // fail-open: Treat unreadable binary candidates as absent during PATH probing.
    return false;
  }
}

export function findBinaryInEnv(
  name: string,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  home?: string,
): string | null {
  const bin = platform === 'win32' ? `${name}.exe` : name;
  const rawPath = env.PATH ?? '';
  const dirs = rawPath.split(path.delimiter).filter(Boolean);
  const extraDirs = home ? [path.join(home, '.local', 'bin'), path.join(home, '.cargo', 'bin')] : [];
  if (platform === 'darwin') {
    extraDirs.push('/opt/homebrew/bin', '/usr/local/bin');
  }
  for (const dir of [...dirs, ...extraDirs]) {
    const candidate = path.join(dir, bin);
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export async function pickFreeLoopbackPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Unable to allocate a local loopback port.')));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

export async function runColabPythonScript(opts: {
  colabBin: string;
  pythonSource: string;
  spawnFn: SpawnForwardFn;
  withArgs: (
    run: (args: string[]) => Promise<{ stdout: string; stderr: string }>,
    scriptPath: string,
  ) => Promise<{ stdout: string; stderr: string }>;
  onLine?: (line: string) => void;
  signal?: AbortSignal;
  timeoutMs?: number;
}): Promise<{ stdout: string; stderr: string }> {
  const tmpDir = await mkdtemp(path.join(tmpdir(), 'otv-colab-exec-'));
  const scriptPath = path.join(tmpDir, 'deploy.py');
  const runWithArgs = async (args: string[]) =>
    new Promise<{ stdout: string; stderr: string }>((resolve, reject) => {
      const timeoutMs = opts.timeoutMs ?? 45 * 60_000;
      const child = opts.spawnFn(opts.colabBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      let outCarry = '';
      let errCarry = '';
      let settled = false;
      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
        if (outCarry.trim()) opts.onLine?.(outCarry.trim());
        if (errCarry.trim()) opts.onLine?.(errCarry.trim());
        if (err) reject(err);
        else resolve({ stdout, stderr });
      };
      const onAbort = () => {
        void stopChild(child);
        finish(new Error('Colab remote execution cancelled.'));
      };
      const timer = setTimeout(() => {
        void stopChild(child);
        finish(new Error(`Colab remote execution timed out after ${Math.round(timeoutMs / 1000)}s.`));
      }, timeoutMs);
      timer.unref?.();
      if (opts.signal?.aborted) {
        onAbort();
        return;
      }
      opts.signal?.addEventListener('abort', onAbort, { once: true });
      const feed = (chunk: Buffer, isErr: boolean) => {
        const text = chunk.toString('utf8');
        if (isErr) stderr = (stderr + text).slice(-16_384);
        else stdout += text;
        const parts = ((isErr ? errCarry : outCarry) + text).split(/\r?\n/);
        const carry = parts.pop() ?? '';
        if (isErr) errCarry = carry;
        else outCarry = carry;
        for (const line of parts) if (line.trim()) opts.onLine?.(line);
      };
      child.stdout?.on('data', (chunk: Buffer) => feed(chunk, false));
      child.stderr?.on('data', (chunk: Buffer) => feed(chunk, true));
      child.on?.('error', (err) => finish(err));
      child.on?.('close', (code) => {
        if (code === 0) finish();
        else finish(new Error((stderr.trim() || stdout.trim() || `colab exec exited with code ${code}`).slice(-1200)));
      });
    });

  try {
    await writeFile(scriptPath, opts.pythonSource, { mode: 0o600, flag: 'wx' });
    return await opts.withArgs(runWithArgs, scriptPath);
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined); // fail-open: Best-effort temp script cleanup.
  }
}

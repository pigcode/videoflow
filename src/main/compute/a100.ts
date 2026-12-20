import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { isWebSession, withWebConfig, webAssignment, type WebAssignment } from './colab-web';
import type { SpawnFn } from './colab-cli';

export const a100Notebook =
  'https://colab.research.google.com/github/pigcode/videoflow/blob/feb4e382e3e68734b730996e74162ffeadcce463/resources/templates/colab_web_a100.ipynb';
const sha = 'a394353da463e79716c8ac271a99c63292d3987ed75f36e3d7085a7c60bd3dae';

export function chooseWebA100(list: string, name?: string): WebAssignment | undefined {
  if (name !== undefined && !isWebSession(name)) throw Error('只接受网页 A100');
  const live = list.split(/\r?\n/).flatMap((line) => webAssignment(line.trim()) ?? []);
  const matches = live.filter((s) => s.gpu === 'A100' && (!name || s.name === name));
  if (matches.length > 1) throw Error('发现多台网页 A100，请在下方选择一台启动');
  if (name && !matches.length) throw Error('选中的网页 A100 已断开或型号变化，未申请新卡');
  return matches[0];
}

export async function startOnA100(opts: {
  target: WebAssignment;
  ssh: string;
  proxy: (path: string) => string;
  spawn: SpawnFn;
  resourcesDir: string;
  report: (text: string) => void;
  signal: AbortSignal;
}) {
  const { target, signal } = opts;
  if (!isWebSession(target.name) || target.gpu !== 'A100') throw Error('仅支持网页 A100');
  const script = (
    await readFile(join(opts.resourcesDir, 'templates', 'colab_web_a100.py'), 'utf8')
  ).replaceAll('\r\n', '\n');
  if (createHash('sha256').update(script).digest('hex') !== sha)
    throw Error('启动脚本校验失败，请重新安装 VideoFlow');
  await withWebConfig(target, async (path) => {
    signal.throwIfAborted();
    const proc = opts.spawn(
      opts.ssh,
      [
        '-T',
        '-o',
        'BatchMode=yes',
        '-o',
        'ForwardAgent=no',
        '-o',
        'ClearAllForwardings=yes',
        '-o',
        'ConnectTimeout=20',
        '-o',
        'ServerAliveInterval=30',
        '-o',
        'ServerAliveCountMax=3',
        '-o',
        'StrictHostKeyChecking=accept-new',
        '-o',
        'UserKnownHostsFile="' + join(dirname(path), 'hosts') + '"',
        '-o',
        'ProxyCommand=' + opts.proxy(path),
        'root@colab',
        'python3 -u -',
      ],
      { stdio: 'pipe' },
    );
    await new Promise<void>((resolve, reject) => {
      let ready = false,
        hint = '',
        pending = '';
      const stop = () => {
        proc.kill('SIGTERM');
      };
      const deadline = setTimeout(stop, 60 * 60 * 1000);
      signal.addEventListener('abort', stop, { once: true });
      const clean = () => {
        clearTimeout(deadline);
        signal.removeEventListener('abort', stop);
      };
      const parse = (line: string) => {
        if (!line.startsWith('[VideoFlow] ')) return;
        if (line.includes('VF_A100_READY')) ready = true;
        const safe = line.slice(12).replaceAll(target.endpoint, '网页 A100').trim();
        if (/^(?:[1-4]\/4|就绪 |复用 |准备 |校验通过 )/.test(safe) && !safe.includes('://'))
          opts.report(safe.slice(0, 160));
      };
      proc.stdout?.setEncoding('utf8');
      proc.stdout?.on('data', (data) => {
        pending += String(data);
        const lines = pending.split(/\r?\n/);
        pending = (lines.pop() ?? '').slice(-500);
        lines.forEach(parse);
      });
      proc.stderr?.setEncoding('utf8');
      proc.stderr?.on('data', (data) => {
        const message = String(data).match(/RuntimeError: ([^\n]{1,200})/)?.[1];
        if (message && /^[\u4e00-\u9fff]/.test(message) && !message.includes('://'))
          hint = message.replaceAll(target.endpoint, '网页 A100');
      });
      proc.once('error', () => {
        clean();
        reject(Error('无法启动系统 SSH，请检查安装'));
      });
      proc.once('close', (code) => {
        clean();
        parse(pending);
        if (signal.aborted) reject(Error('已停止本次准备，保留网页运行时'));
        else if (code === 0 && ready) resolve();
        else reject(Error(hint || '准备未完成，请在已连接的 A100 中运行配套笔记本单元后重试'));
      });
      proc.stdin?.on('error', () => {
        /* The child exit path reports connection failures. */
      });
      proc.stdin?.end(script);
    });
  });
}

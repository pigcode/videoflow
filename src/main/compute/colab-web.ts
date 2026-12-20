import type { WebComfyInfo } from '@shared/studio-types';
import weights from '../control/weights.json';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export interface WebAssignment {
  name: string;
  endpoint: string;
  gpu: string;
}

export function isWebSession(name: string) {
  return /^vf-web-[0-9a-f]{12}$/.test(name);
}

/** A [?] assignment has no local CLI name. Keep the endpoint in the main process. */
export function webAssignment(line: string): WebAssignment | null {
  const match = /^\[\?\]\s+([a-zA-Z0-9][\w.-]{0,254})\s+\|\s*Hardware:\s*(A100|H100|G4|L4|T4|V100)\b/i.exec(
    line,
  );
  if (!match || !/\|\s*Variant:\s*GPU\b/i.test(line)) return null;
  const endpoint = match[1];
  const id = createHash('sha256').update(endpoint).digest('hex').slice(0, 12);
  return { name: 'vf-web-' + id, endpoint, gpu: match[2].toUpperCase() };
}

/** CLI 0.8.1 resolves an unnamed proxy connection from a single local record.
 * It refreshes the proxy information from the signed-in user's assignment list.
 * Never pass -s here, as an unknown name would allocate a new runtime.
 * The CLI owns the short-lived proxy information. Do not read or log it. */
export async function withWebConfig<T>(assignment: WebAssignment, connect: (path: string) => Promise<T>) {
  const dir = await mkdtemp(join(tmpdir(), 'vf-web-'));
  try {
    const path = join(dir, 'session.json');
    const { name, endpoint, gpu } = assignment;
    await writeFile(
      path,
      JSON.stringify({ [name]: { name, endpoint, accelerator: gpu, variant: 'GPU', url: '', token: '' } }),
      { mode: 0o600, flag: 'wx' },
    );
    return await connect(path);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

// A successful handshake is separate from availability of the default H3 files.
async function webModels(base: string): Promise<Pick<WebComfyInfo, 'reference' | 'control' | 'missing'>> {
  const request = async (p: string) => {
    try {
      const res = await fetch(base + p, { signal: AbortSignal.timeout(5200), redirect: 'error' });
      return res.ok ? ((await res.json()) as unknown) : null;
    } catch {
      return null;
    }
  };
  const nodes = ['MiniMaxH3ReferenceToVideo', 'MiniMaxH3FunControlNetApply', 'ModelPatchLoader'];
  const folders = Array.from(new Set(weights.map((a) => a.target.split('/')[0])));
  const data = await Promise.all(
    [...folders.map((k) => '/models/' + k), ...nodes.map((n) => '/object_info/' + n)].map(request),
  );
  const groups: ('present' | 'missing' | 'unknown')[][] = [[], []],
    missing: string[] = [];
  for (const item of weights) {
    const [k, file] = item.target.split('/');
    const list = data[folders.indexOf(k)],
      group = k === 'model_patches' ? 1 : 0;
    if (!Array.isArray(list)) groups[group].push('unknown');
    else if (list.includes(file)) groups[group].push('present');
    else {
      missing.push(file);
      groups[group].push('missing');
    }
  }
  nodes.forEach((n, i) => {
    const d = data[folders.length + i],
      group = i ? 1 : 0;
    if (!d || typeof d !== 'object') groups[group].push('unknown');
    else if (n in d) groups[group].push('present');
    else {
      missing.push(n);
      groups[group].push('missing');
    }
  });
  const state = (i: number) =>
    groups[i].includes('missing') ? 'missing' : groups[i].includes('unknown') ? 'unknown' : 'present';
  return { reference: state(0), control: state(1), missing };
}
export async function checkWebComfy(url: string, alive: () => boolean): Promise<WebComfyInfo> {
  const until = Date.now() + 30_000;
  while (alive() && Date.now() < until) {
    try {
      const res = await fetch(url + '/system_stats', {
        signal: AbortSignal.timeout(3200),
        redirect: 'error',
      });
      if (res.ok) {
        const stats = (await res.json()) as { system?: { comfyui_version?: string }; devices?: unknown[] };
        if (
          stats.system?.comfyui_version &&
          Array.isArray(stats.devices) &&
          stats.devices.length &&
          alive()
        ) {
          const response = await fetch(url + '/queue', {
            signal: AbortSignal.timeout(3200),
            redirect: 'error',
          });
          const queues = response.ok
            ? ((await response.json()) as { queue_running?: unknown; queue_pending?: unknown })
            : null;
          if (Array.isArray(queues?.queue_running) && Array.isArray(queues?.queue_pending) && alive()) {
            const device = (stats.devices[0] as { name?: unknown })?.name;
            const report = await webModels(url);
            if (alive())
              return {
                version: stats.system.comfyui_version,
                device: typeof device === 'string' ? device.slice(0, 92) : '',
                running: queues.queue_running.length,
                pending: queues.queue_pending.length,
                ...report,
              };
          }
        }
      }
    } catch {
      // The port is not ready during the SSH handshake.
    }
    await delay(450);
  }
  throw new Error(
    '网页 GPU 连接失败。请核对账号、笔记本连接和 ComfyUI 的 8188 端口，或使用离线批处理。未申请新会话。',
  );
}

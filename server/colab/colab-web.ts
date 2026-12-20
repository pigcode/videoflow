import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import type { ColabEndpointHealth, ColabExternalEngine } from '../../shared/colab-types.ts';
import { loopbackFetch } from '../loopback-fetch.ts';

export interface WebAssignment {
  name: string;
  endpoint: string;
  gpu: string;
}

const WEB_SESSION_RE = /^otv-web-[0-9a-f]{12}$/;
const WEB_ASSIGNMENT_RE = /^\[\?\]\s+([a-zA-Z0-9][\w.-]{0,254})\s+\|\s*Hardware:\s*(A100|H100|G4|L4|T4|V100)\b/i;
const VARIANT_GPU_RE = /\|\s*Variant:\s*GPU\b/i;
const SEMVER_RE = /\b(\d+)\.(\d+)\.(\d+)\b/;

export function isWebSession(name: string): boolean {
  return WEB_SESSION_RE.test(name);
}

/**
 * A `[?]` assignment has no local CLI session name. Keep the raw endpoint
 * inside the server process and expose only a stable short hash ID.
 */
export function parseWebAssignment(line: string): WebAssignment | null {
  const match = WEB_ASSIGNMENT_RE.exec(line);
  if (!match || !VARIANT_GPU_RE.test(line)) return null;
  const endpoint = match[1];
  const id = createHash('sha256').update(endpoint).digest('hex').slice(0, 12);
  return { name: `otv-web-${id}`, endpoint, gpu: match[2].toUpperCase() };
}

export function supportsWebProxyAttach(version: string | null): boolean {
  if (!version) return false;
  const match = SEMVER_RE.exec(version);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major !== 0) return major > 0;
  if (minor !== 8) return minor > 8;
  return patch >= 1;
}

/**
 * CLI >= 0.8.1 resolves an unnamed proxy connection from a single local record
 * and refreshes proxy credentials from the signed-in user's assignment list.
 * Never pass `-s` with this config, because an unknown name would allocate a new runtime.
 */
export async function withWebConfig<T>(
  assignment: WebAssignment,
  connect: (configPath: string) => Promise<T>,
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'otv-colab-web-'));
  try {
    const configPath = path.join(dir, 'session.json');
    const { name, endpoint, gpu } = assignment;
    await writeFile(
      configPath,
      JSON.stringify({
        [name]: { name, endpoint, accelerator: gpu, variant: 'GPU', url: '', token: '' },
      }),
      { mode: 0o600, flag: 'wx' },
    );
    return await connect(configPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function fetchJsonOrNull(url: string, timeoutMs = 3200): Promise<unknown> {
  try {
    const res = await loopbackFetch(url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch (err) {
    // fail-open: Endpoint is not ready yet while the SSH tunnel completes its handshake.
    void err;
    return null;
  }
}

async function probeComfyHealth(baseUrl: string): Promise<ColabEndpointHealth | null> {
  const stats = (await fetchJsonOrNull(`${baseUrl}/system_stats`)) as {
    system?: { comfyui_version?: unknown };
    devices?: unknown;
  } | null;
  if (
    !stats ||
    typeof stats.system?.comfyui_version !== 'string' ||
    !Array.isArray(stats.devices) ||
    stats.devices.length === 0
  ) {
    return null;
  }
  const queues = (await fetchJsonOrNull(`${baseUrl}/queue`)) as {
    queue_running?: unknown;
    queue_pending?: unknown;
  } | null;
  if (!Array.isArray(queues?.queue_running) || !Array.isArray(queues?.queue_pending)) {
    return null;
  }
  const firstDevice = stats.devices[0] as { name?: unknown } | undefined;
  return {
    engine: 'comfyui',
    ready: true,
    version: stats.system.comfyui_version,
    ...(typeof firstDevice?.name === 'string' ? { device: firstDevice.name.slice(0, 92) } : {}),
    running: queues.queue_running.length,
    pending: queues.queue_pending.length,
  };
}

async function probeOpenAiStyleHealth(
  baseUrl: string,
  engine: 'sglang' | 'tela',
): Promise<ColabEndpointHealth | null> {
  const health = (await fetchJsonOrNull(`${baseUrl}/health`)) as {
    version?: unknown;
    tela_version?: unknown;
    gpu?: unknown;
    device?: unknown;
  } | null;
  if (health && typeof health === 'object') {
    const version =
      typeof health.tela_version === 'string'
        ? health.tela_version
        : typeof health.version === 'string'
          ? health.version
          : undefined;
    const device =
      typeof health.gpu === 'string'
        ? health.gpu
        : typeof health.device === 'string'
          ? health.device
          : undefined;
    return {
      engine,
      ready: true,
      ...(version ? { version } : {}),
      ...(device ? { device: device.slice(0, 92) } : {}),
    };
  }
  const models = (await fetchJsonOrNull(`${baseUrl}/v1/models`)) as { data?: unknown } | null;
  if (models && Array.isArray(models.data)) {
    return { engine, ready: true };
  }
  return null;
}

export async function waitForForwardedEngine(
  url: string,
  engine: ColabExternalEngine,
  isAlive: () => boolean,
  timeoutMs = 30_000,
): Promise<ColabEndpointHealth> {
  const baseUrl = url.replace(/\/+$/, '');
  const deadline = Date.now() + timeoutMs;
  while (isAlive() && Date.now() < deadline) {
    const health =
      engine === 'comfyui'
        ? await probeComfyHealth(baseUrl)
        : await probeOpenAiStyleHealth(baseUrl, engine);
    if (health && isAlive()) {
      return health;
    }
    if (!isAlive()) break;
    await delay(450);
  }
  const portLabel = new URL(baseUrl).port || '8188';
  throw new Error(
    `Forwarded ${engine} endpoint did not become ready on loopback port ${portLabel}. Check the Colab notebook runtime, service port, and SSH connection. No new session was allocated.`,
  );
}

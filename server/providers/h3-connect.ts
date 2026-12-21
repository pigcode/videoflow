import type { LocalH3DoctorReport, ProviderConfig } from '../../shared/types.ts';
import { loopbackFetch } from '../loopback-fetch.ts';
import { buildH3NcnnConnectMeta } from './h3-ncnn.ts';
import {
  DEFAULT_LOCAL_H3_URL,
  DEFAULT_TELA_URL,
  detectLocalVideoEngine,
  runLocalH3Doctor,
  testLocalVideoConnection,
  validateHttpEndpointUrl,
  verifyLocalH3Engine,
} from './local-video.ts';
import type { ProviderService } from './store.ts';

export interface ConnectLocalH3Input {
  baseUrl?: string;
  engine?: 'freevideo' | 'comfyui' | 'sglang' | 'tela' | 'h3c' | 'h3-ncnn';
  roughMode?: number;
  apiKey?: string;
  verify?: boolean;
  defaultVideoModel?: string;
  defaultImageModel?: string;
}

async function detectComfyDefaults(
  baseUrl: string,
  apiKey?: string,
): Promise<{ defaultVideoModel: string; defaultImageModel: string }> {
  const headers: Record<string, string> = { Accept: 'application/json', 'User-Agent': 'OpenTV/1.0' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  try {
    const res = await loopbackFetch(`${baseUrl.replace(/\/+$/, '')}/object_info/UNETLoader`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return { defaultVideoModel: 'local/minimax-h3-fl2va', defaultImageModel: '' };
    const json = (await res.json()) as {
      UNETLoader?: { input?: { required?: { unet_name?: unknown[] } } };
    };
    const spec = json?.UNETLoader?.input?.required?.unet_name;
    const rawOpts = Array.isArray(spec?.[0])
      ? spec[0]
      : spec?.[0] === 'COMBO' && spec[1] && typeof spec[1] === 'object'
        ? (spec[1] as { options?: unknown }).options
        : [];
    const options = Array.isArray(rawOpts) ? rawOpts.filter((item): item is string => typeof item === 'string') : [];
    const defaultVideoModel = options.some((item) => /minimax_h3_hybrid/i.test(item))
      ? 'local/minimax-h3-hybrid'
      : options.some((item) => /singularity/i.test(item))
        ? 'local/minimax-h3-singularity-v3'
        : 'local/minimax-h3-fl2va';
    const defaultImageModel = options.some((item) => /qwen[_-]?image[_-]?2\.?1/i.test(item))
      ? 'local/qwen-image-2.1'
      : options.some((item) => /moss[_-]?image/i.test(item))
        ? 'local/moss-image'
        : '';
    return { defaultVideoModel, defaultImageModel };
  } catch (err) {
    // fail-open: Default to fl2va and no image override when probing UNETLoader fails.
    void err;
    return { defaultVideoModel: 'local/minimax-h3-fl2va', defaultImageModel: '' };
  }
}

export type ConnectLocalH3Outcome =
  | { ok: true; provider: ProviderConfig; report: LocalH3DoctorReport }
  | { ok: false; status: 400 | 503; error?: string; unavailable?: true };

export async function connectLocalH3Provider(
  providers: ProviderService,
  repoRoot: string,
  body: ConnectLocalH3Input,
  isEnabled: () => boolean,
): Promise<ConnectLocalH3Outcome> {
  const report = await runLocalH3Doctor(repoRoot, { refresh: true });
  const rawBaseUrl = body.baseUrl?.trim();
  const engine =
    body.engine ??
    (rawBaseUrl ? detectLocalVideoEngine({ baseUrl: rawBaseUrl }) : undefined) ??
    report.activeEngine ??
    (report.recommendedEngine !== 'cloud-fallback' ? report.recommendedEngine : 'freevideo');

  if ((engine === 'h3c' || engine === 'h3-ncnn') && !(await verifyLocalH3Engine(report, engine))) {
    return {
      ok: false,
      status: 400,
      error:
        engine === 'h3-ncnn'
          ? 'Failed to verify h3-ncnn-vulkan binary and weights.'
          : 'Failed to verify local h3.c binary, Metal support, and FL2VA weights.',
    };
  }

  const ncnnMeta = engine === 'h3-ncnn' ? buildH3NcnnConnectMeta(report, rawBaseUrl, body.roughMode) : undefined;
  let baseUrl =
    engine === 'h3c'
      ? report.services.find((item) => item.engine === 'h3c')?.endpoint
      : ncnnMeta
        ? ncnnMeta.baseUrl
        : rawBaseUrl ||
          report.services.find((item) => item.engine === engine && item.running)?.endpoint ||
          report.activeEndpoint ||
          (engine === 'tela' ? DEFAULT_TELA_URL : DEFAULT_LOCAL_H3_URL);

  const isHttpEngine = engine !== 'h3c' && engine !== 'h3-ncnn';
  if (isHttpEngine && rawBaseUrl) {
    try {
      baseUrl = validateHttpEndpointUrl(rawBaseUrl);
    } catch (err) {
      return {
        ok: false,
        status: 400,
        error: err instanceof Error ? err.message : 'Invalid server URL.',
      };
    }
  }

  const trimmedApiKey = body.apiKey?.trim() || undefined;
  if (isHttpEngine && body.verify && baseUrl) {
    const check = await testLocalVideoConnection({
      id: 'local-minimax-h3',
      kind: 'local-video',
      name: 'Local MiniMax H3 (Free)',
      enabled: true,
      baseUrl,
      ...(trimmedApiKey ? { apiKey: trimmedApiKey } : {}),
      notes: `engine=${engine}`,
    });
    if (!check.ok) {
      return { ok: false, status: 400, error: check.message };
    }
  }

  if (!isEnabled()) {
    return { ok: false, status: 503, unavailable: true };
  }

  const comfyDefaults =
    engine === 'comfyui' && baseUrl && (body.defaultVideoModel === undefined || body.defaultImageModel === undefined)
      ? await detectComfyDefaults(baseUrl, trimmedApiKey)
      : { defaultVideoModel: 'local/minimax-h3-fl2va', defaultImageModel: '' };
  const defaultVideoModel = body.defaultVideoModel ?? comfyDefaults.defaultVideoModel;
  const defaultImageModel =
    body.defaultImageModel ??
    (engine === 'comfyui'
      ? comfyDefaults.defaultImageModel
      : isHttpEngine
        ? 'local/minimax-h3-image'
        : '');

  const provider = await providers.upsertProvider({
    id: 'local-minimax-h3',
    kind: 'local-video',
    name: 'Local MiniMax H3 (Free)',
    enabled: true,
    baseUrl,
    ...(trimmedApiKey ? { apiKey: trimmedApiKey } : {}),
    defaultVideoModel,
    defaultImageModel,
    notes: ncnnMeta?.notes ?? `engine=${engine}`,
  });

  return { ok: true, provider, report };
}

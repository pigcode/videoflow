import { readFile } from 'node:fs/promises';
import { guessMimeType } from '../protocol/media-path';
import { extname } from 'node:path';
import type { MediaModelOption, ProviderConfigRecord } from '@shared/studio-types';
import {
  getCuratedModelsByProvider,
  type CatalogModality,
  type CatalogProviderKind,
} from './catalog';
import {
  assertSafeEndpointUrl,
  streamDownloadToFile,
  type ProviderDownloadSpec,
  type ProviderPollResult,
  type ProviderProbeResult,
  type ProviderRuntimeContext,
  type ProviderSubmitRequest,
  type ProviderSubmitResult,
} from './types';

export const WAVESPEED_DEFAULT_BASE_URL = 'https://api.wavespeed.ai/api/v3';

export interface WaveSpeedClientOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  allowLanHttp?: boolean;
}

export interface WaveSpeedModelInfo {
  id: string;
  name: string;
  modality: CatalogModality;
  description?: string;
  estimatedUsd?: number;
}

export interface WaveSpeedSubmitResult {
  taskId: string;
  status: string;
  outputs: string[];
  pollUrl?: string;
}

export type WaveSpeedPollResult =
  | { status: 'pending'; progress?: number; message?: string }
  | { status: 'succeeded'; outputs: string[] }
  | { status: 'failed'; error: string }
  | { status: 'not_found' };

export interface WaveSpeedProbeResult {
  ok: boolean;
  latencyMs: number;
  status?: number;
  message: string;
}

export type WaveSpeedModelOption = Omit<MediaModelOption, 'providerKind'> & {
  providerKind: 'wavespeed';
};

export type WaveSpeedProviderContext = Omit<ProviderRuntimeContext, 'config'> & {
  config: Omit<ProviderConfigRecord, 'kind'> & { kind: CatalogProviderKind };
};

interface WaveSpeedEnvelope<T> {
  code?: number;
  message?: string;
  data?: T;
}

interface WaveSpeedPredictionPayload {
  id?: string;
  status?: string;
  outputs?: unknown;
  error?: string;
  progress?: number;
  urls?: { get?: string };
}

interface WaveSpeedRemoteModel {
  id?: string;
  name?: string;
  type?: string;
  modality?: string;
  description?: string;
}

function inferModality(raw: string | undefined): CatalogModality {
  const value = (raw ?? '').toLowerCase();
  const target = value.includes('-to-') ? value.split('-to-').pop() ?? value : value;
  if (target.includes('video') || target.includes('t2v') || target.includes('i2v') || target.includes('lipsync')) {
    return 'video';
  }
  if (target.includes('image') || target.includes('t2i') || target.includes('i2i') || target.includes('upscale')) {
    return 'image';
  }
  if (
    target.includes('audio') ||
    target.includes('tts') ||
    target.includes('speech') ||
    target.includes('music') ||
    target.includes('voice')
  ) {
    return 'audio';
  }
  if (target.includes('text') || target.includes('llm') || target.includes('chat')) {
    return 'text';
  }
  return 'video';
}

function extractOutputs(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function guessDownloadKind(url: string): { ext: string; kind: 'video' | 'image' | 'audio' } {
  try {
    const ext = extname(new URL(url).pathname).toLowerCase();
    if (['.png', '.jpg', '.jpeg', '.webp', '.gif'].includes(ext)) {
      return { ext, kind: 'image' };
    }
    if (['.wav', '.mp3', '.flac', '.m4a', '.ogg'].includes(ext)) {
      return { ext, kind: 'audio' };
    }
    return { ext: ext || '.mp4', kind: 'video' };
  } catch {
    return { ext: '.mp4', kind: 'video' };
  }
}

export class WaveSpeedClient {
  readonly kind = 'wavespeed' as const;
  readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: WaveSpeedClientOptions = {}) {
    const raw = (options.baseUrl?.trim() || WAVESPEED_DEFAULT_BASE_URL).replace(/\/+$/, '');
    assertSafeEndpointUrl(raw, Boolean(options.allowLanHttp));
    this.baseUrl = raw;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private authHeaders(apiKey: string, withJson = false): Record<string, string> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${apiKey.trim()}`,
    };
    if (withJson) {
      headers['Content-Type'] = 'application/json';
    }
    return headers;
  }

  private async request(url: string, init: RequestInit, timeoutMs = this.timeoutMs): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await this.fetchImpl(url, { ...init, signal: controller.signal });
    } catch (err) {
      if (isAbortError(err)) {
        throw new Error(`WaveSpeed 请求超时（${timeoutMs}ms）`, { cause: err });
      }
      throw new Error(`WaveSpeed 网络请求失败：${err instanceof Error ? err.message : String(err)}`, {
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  async probe(apiKey: string): Promise<WaveSpeedProbeResult> {
    if (!apiKey.trim()) {
      return { ok: false, latencyMs: 0, message: '缺少 WaveSpeed API Key' };
    }
    const startedAt = Date.now();
    try {
      const res = await this.request(
        `${this.baseUrl}/models`,
        { method: 'GET', headers: this.authHeaders(apiKey) },
        Math.min(this.timeoutMs, 10_000),
      );
      const latencyMs = Date.now() - startedAt;
      if (res.status === 401 || res.status === 403) {
        return {
          ok: false,
          latencyMs,
          status: res.status,
          message: `WaveSpeed API Key 无效或无权限（HTTP ${res.status}）`,
        };
      }
      if (res.ok) {
        return { ok: true, latencyMs, status: res.status, message: `HTTP ${res.status}` };
      }
      return {
        ok: false,
        latencyMs,
        status: res.status,
        message: `WaveSpeed 探测失败：HTTP ${res.status}`,
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        message: err instanceof Error ? err.message : String(err),
      };
    }
  }

  async listModels(apiKey: string): Promise<WaveSpeedModelInfo[]> {
    const fallback = (): WaveSpeedModelInfo[] =>
      getCuratedModelsByProvider('wavespeed').map((entry) => ({
        id: entry.id,
        name: entry.name,
        modality: entry.modality,
        description: entry.description,
        estimatedUsd: entry.estimatedUsd,
      }));

    if (!apiKey.trim()) {
      return fallback();
    }

    try {
      const res = await this.request(
        `${this.baseUrl}/models`,
        { method: 'GET', headers: this.authHeaders(apiKey) },
        Math.min(this.timeoutMs, 12_000),
      );
      if (!res.ok) {
        return fallback();
      }
      const body = (await res.json()) as WaveSpeedEnvelope<WaveSpeedRemoteModel[]>;
      const items = Array.isArray(body.data) ? body.data : [];
      const mapped = items
        .filter((item): item is WaveSpeedRemoteModel & { id: string } => typeof item?.id === 'string' && item.id.trim().length > 0)
        .slice(0, 200)
        .map((item) => ({
          id: item.id.trim(),
          name: item.name?.trim() || item.id.trim(),
          modality: inferModality(item.modality ?? item.type),
          description: item.description,
        }));
      return mapped.length > 0 ? mapped : fallback();
    } catch {
      return fallback();
    }
  }

  async submitTask(
    apiKey: string,
    modelId: string,
    input: Record<string, unknown>,
  ): Promise<WaveSpeedSubmitResult> {
    if (!apiKey.trim()) {
      throw new Error('缺少 WaveSpeed API Key');
    }
    const cleanModel = modelId.trim().replace(/^\/+|\/+$/g, '');
    if (!cleanModel) {
      throw new Error('缺少 WaveSpeed 模型 ID');
    }

    const res = await this.request(`${this.baseUrl}/${cleanModel}`, {
      method: 'POST',
      headers: this.authHeaders(apiKey, true),
      body: JSON.stringify(input),
    });

    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).trim().slice(0, 240);
      throw new Error(`WaveSpeed 提交失败：HTTP ${res.status}${detail ? ` ${detail}` : ''}`);
    }

    const body = (await res.json()) as WaveSpeedEnvelope<WaveSpeedPredictionPayload> & WaveSpeedPredictionPayload;
    const payload = body.data ?? body;
    const taskId = typeof payload.id === 'string' ? payload.id.trim() : '';
    if (!taskId) {
      throw new Error(`WaveSpeed 未返回任务 ID：${body.message ?? '响应格式异常'}`);
    }

    return {
      taskId,
      status: (payload.status ?? 'created').toLowerCase(),
      outputs: extractOutputs(payload.outputs),
      pollUrl: typeof payload.urls?.get === 'string' ? payload.urls.get : undefined,
    };
  }

  async pollTask(apiKey: string, taskId: string): Promise<WaveSpeedPollResult> {
    if (!apiKey.trim()) {
      return { status: 'failed', error: '缺少 WaveSpeed API Key' };
    }
    const cleanTaskId = taskId.trim();
    if (!cleanTaskId) {
      return { status: 'failed', error: '缺少 WaveSpeed 任务 ID' };
    }

    const res = await this.request(
      `${this.baseUrl}/predictions/${encodeURIComponent(cleanTaskId)}/result`,
      { method: 'GET', headers: this.authHeaders(apiKey) },
      Math.min(this.timeoutMs, 15_000),
    );

    if (res.status === 404) {
      return { status: 'not_found' };
    }
    if (!res.ok) {
      const detail = (await res.text().catch(() => '')).trim().slice(0, 200);
      return {
        status: 'failed',
        error: `WaveSpeed 轮询失败：HTTP ${res.status}${detail ? ` ${detail}` : ''}`,
      };
    }

    const body = (await res.json()) as WaveSpeedEnvelope<WaveSpeedPredictionPayload> & WaveSpeedPredictionPayload;
    const payload = body.data ?? body;
    const status = (payload.status ?? '').toLowerCase();

    if (status === 'completed' || status === 'succeeded' || status === 'success') {
      return { status: 'succeeded', outputs: extractOutputs(payload.outputs) };
    }
    if (status === 'failed' || status === 'error' || status === 'canceled' || status === 'cancelled') {
      return {
        status: 'failed',
        error: payload.error?.trim() || body.message?.trim() || 'WaveSpeed 任务执行失败',
      };
    }

    return {
      status: 'pending',
      progress: typeof payload.progress === 'number' ? payload.progress : undefined,
      message: status || '处理中',
    };
  }
}

export class WaveSpeedProvider {
  readonly kind = 'wavespeed' as const;
  private readonly fetchImpl?: typeof fetch;
  private readonly timeoutMs?: number;

  constructor(options: Pick<WaveSpeedClientOptions, 'fetchImpl' | 'timeoutMs'> = {}) {
    this.fetchImpl = options.fetchImpl;
    this.timeoutMs = options.timeoutMs;
  }

  private clientFor(ctx: WaveSpeedProviderContext): WaveSpeedClient {
    return new WaveSpeedClient({
      baseUrl: ctx.config.config.baseUrl,
      allowLanHttp: Boolean(ctx.config.config.allowLanHttp),
      fetchImpl: this.fetchImpl,
      timeoutMs: this.timeoutMs,
    });
  }

  async probe(ctx: WaveSpeedProviderContext): Promise<ProviderProbeResult> {
    const res = await this.clientFor(ctx).probe(ctx.secret ?? '');
    return { ok: res.ok, latencyMs: res.latencyMs, message: res.message };
  }

  async listModels(ctx: WaveSpeedProviderContext): Promise<WaveSpeedModelOption[]> {
    const models = await this.clientFor(ctx).listModels(ctx.secret ?? '');
    return models.map((model) => ({
      id: model.id,
      displayName: model.name,
      modality: model.modality,
      providerId: ctx.config.providerId,
      providerKind: 'wavespeed' as const,
      estimatedUsdPerCall: model.estimatedUsd,
    }));
  }

  async submit(ctx: WaveSpeedProviderContext, req: ProviderSubmitRequest): Promise<ProviderSubmitResult> {
    const input: Record<string, unknown> = req.modality === 'audio' ? { text: req.prompt } : { prompt: req.prompt };
    const mediaUrl = async (path: string) => `data:${guessMimeType(path)};base64,${(await readFile(path)).toString('base64')}`;
    const image = req.firstFramePath ?? req.refImagePaths?.[0];
    if (image) input.image = await mediaUrl(image);
    if (req.lastFramePath) input.last_image = await mediaUrl(req.lastFramePath);
    if (req.refAudioPaths?.[0]) input.audio = await mediaUrl(req.refAudioPaths[0]);
    if (req.refVideoPaths?.[0]) input.video = await mediaUrl(req.refVideoPaths[0]);
    if (req.modelId.includes('infinitetalk') && (!input.image || !input.audio)) {
      throw new Error('InfiniteTalk 需要人物图片和驱动音频');
    }
    if (typeof req.width === 'number') input.width = req.width;
    if (typeof req.height === 'number') input.height = req.height;
    if (typeof req.durationSec === 'number' && req.modality === 'video') input.duration = req.durationSec;
    if (typeof req.seed === 'number') input.seed = req.seed;
    if (typeof req.steps === 'number') input.num_inference_steps = req.steps;

    const submitted = await this.clientFor(ctx).submitTask(ctx.secret ?? '', req.modelId, input);
    return {
      kind: 'queued',
      remoteTaskId: submitted.taskId,
      pollMeta: submitted.pollUrl ? { pollUrl: submitted.pollUrl } : undefined,
    };
  }

  async poll(ctx: WaveSpeedProviderContext, remoteTaskId: string): Promise<ProviderPollResult> {
    const polled = await this.clientFor(ctx).pollTask(ctx.secret ?? '', remoteTaskId);
    if (polled.status === 'succeeded') {
      return {
        status: 'succeeded',
        downloads: polled.outputs.map((url) => {
          const guessed = guessDownloadKind(url);
          return { url, suggestedExt: guessed.ext, kind: guessed.kind };
        }),
      };
    }
    if (polled.status === 'failed') {
      return { status: 'failed', error: polled.error };
    }
    if (polled.status === 'not_found') {
      return { status: 'not_found' };
    }
    return { status: 'pending', progress: polled.progress, message: polled.message };
  }

  async download(
    ctx: WaveSpeedProviderContext,
    spec: ProviderDownloadSpec,
    destPath: string,
  ): Promise<{ sizeBytes: number; sha256: string; contentType: string | null }> {
    return streamDownloadToFile(
      spec.url,
      spec.headers ?? {},
      destPath,
      Boolean(ctx.config.config.allowLanHttp),
    );
  }

  async cancel(
    _ctx: WaveSpeedProviderContext,
    _remoteTaskId: string,
  ): Promise<{ canceled: boolean; method: string }> {
    return { canceled: false, method: 'unsupported' };
  }
}

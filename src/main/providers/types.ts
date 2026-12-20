import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { uuidv7 } from '@shared/ids';
import type {
  ComfyEndpointConfig,
  ComfyProbeInfo,
  MediaModelOption,
  ProviderConfigRecord,
  ProviderKind,
  VideoMode,
} from '@shared/studio-types';

export interface ProviderRuntimeContext {
  config: ProviderConfigRecord;
  secret: string | null;
  endpoint?: ComfyEndpointConfig;
  endpointAuthHeaderValue?: string | null;
}

export interface ProviderProbeResult {
  ok: boolean;
  latencyMs: number;
  message?: string;
  comfy?: ComfyProbeInfo;
}

export interface ProviderDownloadSpec {
  url: string;
  headers?: Record<string, string>;
  suggestedExt: string;
  kind: 'video' | 'image' | 'audio';
}

export interface ProviderSubmitRequest {
  signal?: AbortSignal;
  anchorIndex?: number;
  motion?: import('@shared/continuity').MotionGuide;
  clientId?: string;
  modality: 'video' | 'image' | 'audio' | 'text';
  modelId: string;
  prompt: string;
  mode?: VideoMode;
  width?: number;
  height?: number;
  fps?: number;
  lengthFrames?: number;
  durationSec?: number;
  steps?: number;
  seed?: number;
  refImagePaths?: string[];
  refAudioPaths?: string[];
  refVideoPaths?: string[];
  firstFramePath?: string | null;
  lastFramePath?: string | null;
  voice?: string;
  customWorkflowJson?: string | null;
  nativeAudio?: boolean;
  onUploadFile?: (filePath: string) => Promise<string>;
}

export interface ImmediateOutput {
  data: Buffer;
  mimeType: string;
  suggestedExt: string;
  kind: 'video' | 'image' | 'audio' | 'text';
  text?: string;
}

export type ProviderSubmitResult =
  | { kind: 'immediate'; outputs: ImmediateOutput[]; text?: string }
  | { kind: 'queued'; remoteTaskId: string; pollMeta?: Record<string, unknown> };

export type ProviderPollResult =
  | { status: 'pending'; progress?: number; message?: string }
  | { status: 'succeeded'; downloads: ProviderDownloadSpec[]; immediate?: ImmediateOutput[] }
  | {
      status: 'failed';
      error: string;
      category?: 'oom' | 'missing_lora' | 'tunnel_http' | 'network' | 'other';
    }
  | { status: 'not_found' };

export interface MediaProvider {
  readonly kind: ProviderKind;
  probe(ctx: ProviderRuntimeContext): Promise<ProviderProbeResult>;
  listModels(ctx: ProviderRuntimeContext): Promise<MediaModelOption[]>;
  submit(ctx: ProviderRuntimeContext, req: ProviderSubmitRequest): Promise<ProviderSubmitResult>;
  poll(
    ctx: ProviderRuntimeContext,
    remoteTaskId: string,
    pollMeta?: Record<string, unknown>,
  ): Promise<ProviderPollResult>;
  download(
    ctx: ProviderRuntimeContext,
    spec: ProviderDownloadSpec,
    destPath: string,
  ): Promise<{ sizeBytes: number; sha256: string; contentType: string | null }>;
  cancel(
    ctx: ProviderRuntimeContext,
    remoteTaskId: string,
    pollMeta?: Record<string, unknown>,
  ): Promise<{ canceled: boolean; method: string }>;
}

function isPrivateLanHost(hostname: string): boolean {
  if (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  if (/^192\.168\.\d{1,3}\.\d{1,3}$/.test(hostname)) return true;
  const m172 = /^172\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(hostname);
  if (m172) {
    const second = Number(m172[1]);
    return second >= 16 && second <= 31;
  }
  return false;
}

export function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
}

export function assertSafeEndpointUrl(rawUrl: string, allowLanHttp = false): URL {
  const parsed = new URL(rawUrl.trim());
  if (parsed.username || parsed.password || parsed.hostname === 'example.run.pinggy-free.link') {
    throw new Error('请填写有效的 API 地址，并在单独的密钥输入框中配置认证信息');
  }
  if (parsed.protocol === 'https:') {
    return parsed;
  }
  if (parsed.protocol === 'http:') {
    if (isLoopbackHost(parsed.hostname)) {
      return parsed;
    }
    if (allowLanHttp && isPrivateLanHost(parsed.hostname)) {
      return parsed;
    }
    throw new Error(
      `安全策略拒绝明文 HTTP 地址（${parsed.origin}）；请使用 HTTPS，或在设置中显式勾选信任局域网 HTTP。`,
    );
  }
  throw new Error(`不支持的协议：${parsed.protocol}`);
}

export async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = 30_000,
): Promise<Response> {
  // Keep the deadline active through body consumption, including stalled downloads.
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline;
  return fetch(url, { ...init, signal });
}

export async function streamDownloadToFile(
  url: string,
  headers: Record<string, string>,
  destPath: string,
  allowLanHttp = false,
  maxBytes = 512 * 1024 * 1024,
  timeoutMs = 120_000,
): Promise<{ sizeBytes: number; sha256: string; contentType: string | null }> {
  assertSafeEndpointUrl(url, allowLanHttp);
  const res = await fetchWithTimeout(url, { method: 'GET', headers }, timeoutMs);
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`下载失败：HTTP ${res.status}`);
  }
  if (!res.body) {
    throw new Error('下载响应体为空');
  }
  await mkdir(dirname(destPath), { recursive: true });
  const tmpPath = `${destPath}.${uuidv7()}.tmp`;
  const hash = createHash('sha256');
  let sizeBytes = 0;

  try {
    const meter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        sizeBytes += chunk.length;
        if (sizeBytes > maxBytes) {
          callback(new Error(`下载文件超过大小上限（${maxBytes} 字节）`));
          return;
        }
        hash.update(chunk);
        callback(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(res.body as import('node:stream/web').ReadableStream),
      meter,
      createWriteStream(tmpPath, { flags: 'wx' }),
    );
    if (!sizeBytes) throw new Error('下载响应体为空');
    await rename(tmpPath, destPath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }

  return {
    sizeBytes,
    sha256: hash.digest('hex'),
    contentType: res.headers.get('content-type'),
  };
}

export function wrapPcm16AsWav(pcm: Buffer, sampleRate = 24000, channels = 1): Buffer {
  const bytesPerSample = 2;
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const header = Buffer.alloc(44);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write('WAVE', 8, 'ascii');
  header.write('fmt ', 12, 'ascii');
  header.writeUInt32LE(16, 16); // PCM chunk size
  header.writeUInt16LE(1, 20); // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(16, 34); // bits per sample
  header.write('data', 36, 'ascii');
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

export function isWavBuffer(buf: Buffer): boolean {
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WAVE'
  );
}

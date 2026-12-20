import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { guessMimeType } from '../protocol/media-path';
import type { MediaModelOption } from '@shared/studio-types';
import {
  assertSafeEndpointUrl,
  fetchWithTimeout,
  isWavBuffer,
  streamDownloadToFile,
  wrapPcm16AsWav,
  type MediaProvider,
  type ProviderDownloadSpec,
  type ProviderPollResult,
  type ProviderProbeResult,
  type ProviderRuntimeContext,
  type ProviderSubmitRequest,
  type ProviderSubmitResult,
} from './types';

function cleanBase(raw: string | undefined, fallback: string, allowLanHttp = false): string {
  const url = (raw?.trim() || fallback).replace(/\/+$/, '');
  assertSafeEndpointUrl(url, allowLanHttp);
  return url;
}

function parsePcmMime(mimeType: string): { rate: number; channels: number } {
  const rateMatch = /rate=(\d+)/i.exec(mimeType);
  const chMatch = /channels=(\d+)/i.exec(mimeType);
  return {
    rate: rateMatch ? Number(rateMatch[1]) : 24000,
    channels: chMatch ? Number(chMatch[1]) : 1,
  };
}

function guessExtFromMime(mimeType: string, fallback: string): string {
  const m = mimeType.toLowerCase();
  if (m.includes('png')) return '.png';
  if (m.includes('jpeg') || m.includes('jpg')) return '.jpg';
  if (m.includes('webp')) return '.webp';
  if (m.includes('wav') || m.includes('pcm') || m.includes('l16')) return '.wav';
  if (m.includes('mpeg') || m.includes('mp3')) return '.mp3';
  if (m.includes('mp4')) return '.mp4';
  return fallback;
}

async function fileToDataUrl(filePath: string): Promise<string> {
  const buf = await readFile(filePath);
  return `data:${guessMimeType(filePath)};base64,${buf.toString('base64')}`;
}

function aspect(req: ProviderSubmitRequest) {
  const w = req.width ?? 1;
  const h = req.height ?? 1;
  return w === h ? '1:1' : w > h ? '16:9' : '9:16';
}

// ---- 2. MiniMax Official API ----
export class MiniMaxProvider implements MediaProvider {
  readonly kind = 'minimax' as const;

  private base(ctx: ProviderRuntimeContext): string {
    return cleanBase(ctx.config.config.baseUrl, 'https://api.minimax.io', Boolean(ctx.config.config.allowLanHttp));
  }

  private headers(ctx: ProviderRuntimeContext): Record<string, string> {
    return {
      Authorization: `Bearer ${ctx.secret ?? ''}`,
      'Content-Type': 'application/json',
    };
  }

  async probe(ctx: ProviderRuntimeContext): Promise<ProviderProbeResult> {
    const t0 = Date.now();
    try {
      const res = await fetchWithTimeout(`${this.base(ctx)}/v1/query/video_generation?task_id=probe`, {
        headers: this.headers(ctx),
      }, 10_000);
      return { ok: res.ok, latencyMs: Date.now() - t0, message: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async listModels(ctx: ProviderRuntimeContext): Promise<MediaModelOption[]> {
    return [
      { id: 'MiniMax-Hailuo-02', displayName: 'MiniMax Hailuo 02', modality: 'video', providerId: ctx.config.providerId, providerKind: 'minimax', estimatedUsdPerCall: 0.45 },
      { id: 'image-01', displayName: 'MiniMax Image 01', modality: 'image', providerId: ctx.config.providerId, providerKind: 'minimax', estimatedUsdPerCall: 0.02 },
      { id: 'speech-02-hd', displayName: 'MiniMax Speech 02 HD', modality: 'audio', providerId: ctx.config.providerId, providerKind: 'minimax', estimatedUsdPerCall: 0.03 },
    ];
  }

  async submit(ctx: ProviderRuntimeContext, req: ProviderSubmitRequest): Promise<ProviderSubmitResult> {
    const base = this.base(ctx);
    if (req.modality === 'image' || req.modality === 'audio') {
      const image = req.modality === 'image';
      const ref = req.refImagePaths?.[0] ?? req.firstFramePath;
      const body = image ? {
        model: req.modelId, prompt: req.prompt, aspect_ratio: aspect(req), response_format: 'base64', n: 1,
        ...(ref && { subject_reference: [{ type: 'character', image_file: await fileToDataUrl(ref) }] }),
      } : {
        model: req.modelId, text: req.prompt, stream: false, output_format: 'hex',
        voice_setting: { voice_id: req.voice ?? 'Chinese (Mandarin)_Warm_Bestie' },
        audio_setting: { format: 'mp3', sample_rate: 32000, bitrate: 128000, channel: 1 },
      };
      const res = await fetchWithTimeout(`${base}/v1/${image ? 'image_generation' : 't2a_v2'}`, {
        method: 'POST', headers: this.headers(ctx), body: JSON.stringify(body),
      }, 120_000);
      if (!res.ok) throw new Error(`MiniMax 生成失败：HTTP ${res.status}`);
      const result = await res.json() as {
        data?: { audio?: string; image_base64?: string[]; image_urls?: string[] };
        base_resp?: { status_code?: number; status_msg?: string };
      };
      if (result.base_resp?.status_code) throw new Error(result.base_resp.status_msg || 'MiniMax 生成失败');
      const encoded = image
        ? (result.data?.image_base64 ?? result.data?.image_urls)?.[0]
        : result.data?.audio;
      if (!encoded) throw new Error('MiniMax 未返回媒体数据');
      if (image && /^https?:/.test(encoded)) {
        assertSafeEndpointUrl(encoded, Boolean(ctx.config.config.allowLanHttp));
        const file = await fetchWithTimeout(encoded, {}, 30_000);
        if (!file.ok) throw new Error(`MiniMax 图片下载失败：HTTP ${file.status}`);
        const mime = file.headers.get('content-type') ?? 'image/jpeg';
        return { kind: 'immediate', outputs: [{ kind: 'image', data: Buffer.from(await file.arrayBuffer()),
          suggestedExt: guessExtFromMime(mime, '.jpg'), mimeType: mime }] };
      }
      const data = Buffer.from(encoded.replace(/^data:[^,]+,/, ''), image ? 'base64' : 'hex');
      if (!data.length) throw new Error('MiniMax 返回了空媒体');
      const png = data[0] === 137;
      return { kind: 'immediate', outputs: [{ kind: req.modality, data,
        mimeType: image ? (png ? 'image/png' : 'image/jpeg') : 'audio/mpeg',
        suggestedExt: image ? (png ? '.png' : '.jpg') : '.mp3' }] };
    }
    if (req.modality !== 'video') throw new Error('MiniMax 需要选择图像、视频或音频模型');
    const body: Record<string, unknown> = {
      model: req.modelId,
      prompt: req.prompt,
      duration: req.durationSec ?? (req.lengthFrames ? Math.round(req.lengthFrames / (req.fps ?? 24)) : 6),
    };
    const first = req.firstFramePath ?? req.refImagePaths?.[0];
    if (first) body.first_frame_image = await fileToDataUrl(first);
    if (req.lastFramePath) body.last_frame_image = await fileToDataUrl(req.lastFramePath);
    const res = await fetchWithTimeout(`${base}/v1/video_generation`, {
      method: 'POST',
      headers: this.headers(ctx),
      body: JSON.stringify(body),
    }, 30_000);
    if (!res.ok) {
      throw new Error(`MiniMax 提交失败：HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    const json = (await res.json()) as { task_id?: string; base_resp?: { status_msg?: string } };
    if (!json.task_id) {
      throw new Error(`MiniMax 未返回 task_id：${json.base_resp?.status_msg ?? ''}`);
    }
    return { kind: 'queued', remoteTaskId: json.task_id };
  }

  async poll(ctx: ProviderRuntimeContext, remoteTaskId: string): Promise<ProviderPollResult> {
    const base = this.base(ctx);
    const headers = this.headers(ctx);
    const res = await fetchWithTimeout(
      `${base}/v1/query/video_generation?task_id=${encodeURIComponent(remoteTaskId)}`,
      { headers },
      15_000,
    );
    if (!res.ok) {
      return { status: 'failed', error: `MiniMax 轮询 HTTP ${res.status}`, category: 'network' };
    }
    const json = (await res.json()) as { status?: string; file_id?: string; error?: string };
    const status = (json.status ?? '').toLowerCase();
    if (status === 'fail' || status === 'failed') {
      return { status: 'failed', error: json.error ?? 'MiniMax 生成失败', category: 'other' };
    }
    if (status === 'success' && json.file_id) {
      const fRes = await fetchWithTimeout(
        `${base}/v1/files/retrieve?file_id=${encodeURIComponent(json.file_id)}`,
        { headers },
        15_000,
      );
      if (!fRes.ok) {
        return { status: 'failed', error: `MiniMax 获取文件地址失败 HTTP ${fRes.status}` };
      }
      const fJson = (await fRes.json()) as { file?: { download_url?: string } };
      const dlUrl = fJson.file?.download_url;
      if (!dlUrl) {
        return { status: 'failed', error: 'MiniMax 未返回 download_url' };
      }
      return {
        status: 'succeeded',
        downloads: [{ url: dlUrl, suggestedExt: '.mp4', kind: 'video' }],
      };
    }
    return { status: 'pending', message: json.status ?? '处理中' };
  }

  async download(ctx: ProviderRuntimeContext, spec: ProviderDownloadSpec, destPath: string) {
    return streamDownloadToFile(spec.url, spec.headers ?? {}, destPath, Boolean(ctx.config.config.allowLanHttp));
  }

  async cancel() {
    return { canceled: false, method: 'unsupported' };
  }
}

// ---- 3. Google Gemini API ----
export class GeminiProvider implements MediaProvider {
  readonly kind = 'gemini' as const;

  private base(ctx: ProviderRuntimeContext): string {
    return cleanBase(
      ctx.config.config.baseUrl,
      'https://generativelanguage.googleapis.com',
      Boolean(ctx.config.config.allowLanHttp),
    );
  }

  private headers(ctx: ProviderRuntimeContext): Record<string, string> {
    return {
      'x-goog-api-key': ctx.secret ?? '',
      'Content-Type': 'application/json',
    };
  }

  async probe(ctx: ProviderRuntimeContext): Promise<ProviderProbeResult> {
    const t0 = Date.now();
    try {
      const res = await fetchWithTimeout(`${this.base(ctx)}/v1beta/models`, {
        headers: this.headers(ctx),
      }, 10_000);
      return { ok: res.ok, latencyMs: Date.now() - t0, message: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async listModels(ctx: ProviderRuntimeContext): Promise<MediaModelOption[]> {
    return [
      { id: 'gemini-omni-1.2-flash', displayName: 'Gemini Omni Flash', modality: 'video', providerId: ctx.config.providerId, providerKind: 'gemini' },
      { id: 'gemini-2.5-flash-image', displayName: 'Nano Banana (Gemini Image)', modality: 'image', providerId: ctx.config.providerId, providerKind: 'gemini', estimatedUsdPerCall: 0.04 },
      { id: 'gemini-3.8-flash-tts', displayName: 'Gemini 3.8 Flash TTS', modality: 'audio', providerId: ctx.config.providerId, providerKind: 'gemini', estimatedUsdPerCall: 0.01 },
      { id: 'lyria-4', displayName: 'Lyria 4 配乐生成', modality: 'audio', providerId: ctx.config.providerId, providerKind: 'gemini', estimatedUsdPerCall: 0.05 },
      { id: 'gemini-2.5-flash', displayName: 'Gemini 2.5 Flash（文本辅助）', modality: 'text', providerId: ctx.config.providerId, providerKind: 'gemini', estimatedUsdPerCall: 0.002 },
    ];
  }

  async submit(ctx: ProviderRuntimeContext, req: ProviderSubmitRequest): Promise<ProviderSubmitResult> {
    const base = this.base(ctx);
    const headers = this.headers(ctx);

    if (req.modality === 'video' || req.modelId.startsWith('gemini-3.1-flash-image') ||
        req.modelId.includes('nano-banana') || req.modelId.toLowerCase().includes('lyria')) {
      if (req.modality === 'video' && !req.modelId.startsWith('gemini-omni-')) {
        throw new Error('请为 Gemini 视频生成选择可用的 Omni 模型');
      }
      const files = new Set([
        ...(req.refVideoPaths ?? []), ...(req.refImagePaths ?? []), req.firstFramePath, req.lastFramePath,
        ...(req.modality === 'audio' ? req.refAudioPaths ?? [] : []),
      ]);
      const input: Record<string, string>[] = [];
      for (const file of files) {
        if (!file) continue;
        const mime = guessMimeType(file);
        input.push({ type: mime.split('/')[0], mime_type: mime, data: (await readFile(file)).toString('base64') });
      }
      input.push({ type: 'text', text: req.prompt });
      const responseFormat = req.modality === 'video' ? {
        type: 'video', aspect_ratio: aspect(req) === '9:16' ? '9:16' : '16:9',
        duration: `${Math.min(15, Math.max(3, Math.round(req.durationSec ?? 5)))}s`,
      } : undefined;
      const res = await fetchWithTimeout(
        `${base}/v1beta/interactions`,
        {
          method: 'POST',
          signal:req.signal,headers: { ...headers, 'Api-Revision': '2026-05-20' },
          body: JSON.stringify({ model: req.modelId, input: input.length > 1 ? input : req.prompt, response_format: responseFormat }),
        },
        300_000,
      );
      if (!res.ok) {
        throw new Error(`Gemini interactions 失败：HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
      }
      type Block = { type?: string; data?: string; mime_type?: string; mimeType?: string };
      const json = await res.json() as {
        outputs?: Block[];
        steps?: Array<{ type: string; content?: Block[] }>;
      };
      const outputs = json.steps?.filter(step => step.type === 'model_output').flatMap(step => step.content ?? []) ?? json.outputs ?? [];
      const out = outputs.find(o => o.data && (!o.type || o.type === req.modality));
      if (!out?.data) throw new Error('Gemini 未返回所请求的媒体');
      const raw = Buffer.from(out.data, 'base64');
      if (req.modality === 'video' || req.modality === 'image') {
        const mime = out.mime_type ?? out.mimeType ?? (req.modality === 'video' ? 'video/mp4' : 'image/png');
        return { kind: 'immediate', outputs: [{ data: raw, mimeType: mime,
          suggestedExt: guessExtFromMime(mime, req.modality === 'video' ? '.mp4' : '.png'), kind: req.modality }] };
      }
      const mime = out.mime_type ?? out.mimeType ?? 'audio/wav';
      const data = !isWavBuffer(raw) && /pcm|l16/i.test(mime)
        ? wrapPcm16AsWav(raw, parsePcmMime(mime).rate, parsePcmMime(mime).channels)
        : raw;
      return {
        kind: 'immediate',
        outputs: [{ data, mimeType: isWavBuffer(data) ? 'audio/wav' : mime, suggestedExt: guessExtFromMime(mime, '.wav'), kind: 'audio' }],
      };
    }

    // generateContent for image / TTS / text
    const parts: Array<Record<string, unknown>> = [{ text: req.prompt }];
    if (req.modality === 'image') {
      for (const imgPath of req.refImagePaths ?? []) {
        const buf = await readFile(imgPath);
        const ext = extname(imgPath).toLowerCase();
        parts.push({
          inlineData: {
            mimeType: ext === '.png' ? 'image/png' : ext==='.webp'?'image/webp':'image/jpeg',
            data: buf.toString('base64'),
          },
        });
      }
    }

    const generationConfig: Record<string, unknown> = {};
    if (req.modality === 'audio') {
      generationConfig.responseModalities = ['AUDIO'];
      if (req.voice) {
        generationConfig.speechConfig = {
          voiceConfig: { prebuiltVoiceConfig: { voiceName: req.voice } },
        };
      }
    } else if (req.modality === 'image') {
      generationConfig.responseModalities = ['TEXT', 'IMAGE'];
      if(req.width&&req.height)generationConfig.imageConfig={aspectRatio:aspect(req)};
    }

    const res = await fetchWithTimeout(
      `${base}/v1beta/models/${encodeURIComponent(req.modelId)}:generateContent`,
      {
        signal:req.signal,
        method: 'POST',
        headers,
        body: JSON.stringify({
          contents: [{ parts }],
          ...(Object.keys(generationConfig).length > 0 ? { generationConfig } : {}),
        }),
      },
      120_000,
    );
    if (!res.ok) {
      throw new Error(`Gemini generateContent 失败：HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    }
    const json = (await res.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{
            text?: string;
            inlineData?: { mimeType?: string; data?: string };
            inline_data?: { mime_type?: string; data?: string };
          }>;
        };
      }>;
    };
    const respParts = json.candidates?.[0]?.content?.parts ?? [];
    const outputs: NonNullable<Extract<ProviderSubmitResult, { kind: 'immediate' }>['outputs']> = [];
    const texts: string[] = [];
    for (const part of respParts) {
      if (part.text) texts.push(part.text);
      const inline = part.inlineData ?? (part.inline_data ? { mimeType: part.inline_data.mime_type, data: part.inline_data.data } : undefined);
      if (inline?.data) {
        const mime = inline.mimeType ?? 'application/octet-stream';
        const raw = Buffer.from(inline.data, 'base64');
        if (mime.toLowerCase().includes('pcm') || mime.toLowerCase().includes('l16')) {
          const { rate, channels } = parsePcmMime(mime);
          outputs.push({ data: wrapPcm16AsWav(raw, rate, channels), mimeType: 'audio/wav', suggestedExt: '.wav', kind: 'audio' });
        } else if (mime.startsWith('audio/')) {
          outputs.push({ data: raw, mimeType: mime, suggestedExt: guessExtFromMime(mime, '.wav'), kind: 'audio' });
        } else if (mime.startsWith('image/')) {
          outputs.push({ data: raw, mimeType: mime, suggestedExt: guessExtFromMime(mime, '.png'), kind: 'image' });
        }
      }
    }
    return { kind: 'immediate', outputs, text: texts.join('\n') || undefined };
  }

  async poll(): Promise<ProviderPollResult> {
    return { status: 'not_found' };
  }

  async download(ctx: ProviderRuntimeContext, spec: ProviderDownloadSpec, destPath: string) {
    return streamDownloadToFile(spec.url, spec.headers ?? {}, destPath, Boolean(ctx.config.config.allowLanHttp));
  }

  async cancel() {
    return { canceled: false, method: 'unsupported' };
  }
}

// ---- 4. AtlasCloud ----
export class AtlasCloudProvider implements MediaProvider {
  readonly kind = 'atlascloud' as const;

  private base(ctx: ProviderRuntimeContext): string {
    return cleanBase(ctx.config.config.baseUrl, 'https://api.atlascloud.ai', Boolean(ctx.config.config.allowLanHttp));
  }

  private headers(ctx: ProviderRuntimeContext): Record<string, string> {
    return {
      Authorization: `Bearer ${ctx.secret ?? ''}`,
      'Content-Type': 'application/json',
    };
  }

  async probe(ctx: ProviderRuntimeContext): Promise<ProviderProbeResult> {
    const t0 = Date.now();
    try {
      const res = await fetchWithTimeout(`${this.base(ctx)}/api/v1/models`, { headers: this.headers(ctx) }, 10_000);
      return { ok: res.ok, latencyMs: Date.now() - t0, message: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async listModels(ctx: ProviderRuntimeContext): Promise<MediaModelOption[]> {
    try {
      const res = await fetchWithTimeout(`${this.base(ctx)}/api/v1/models`, { headers: this.headers(ctx) }, 10_000);
      if (res.ok) {
        const body = (await res.json()) as { data?: Array<{ id?: string; name?: string; type?: string }> };
        if (Array.isArray(body.data) && body.data.length > 0) {
          return body.data
            .filter((m) => typeof m.id === 'string')
            .slice(0, 100)
            .map((m) => ({
              id: m.id!,
              displayName: m.name ?? m.id!,
              modality: (m.type === 'image' || m.type === 'audio' || m.type === 'text' ? m.type : 'video') as MediaModelOption['modality'],
              providerId: ctx.config.providerId,
              providerKind: 'atlascloud',
            }));
        }
      }
    } catch {
      // Fall back to curated preset
    }
    return [
      { id: 'minimax/h3-video', displayName: 'AtlasCloud MiniMax H3', modality: 'video', providerId: ctx.config.providerId, providerKind: 'atlascloud', estimatedUsdPerCall: 0.35 },
    ];
  }

  async submit(ctx: ProviderRuntimeContext, req: ProviderSubmitRequest): Promise<ProviderSubmitResult> {
    const base = this.base(ctx);
    const endpoint = req.modality === 'image' ? '/api/v1/model/generateImage'
      : req.modality === 'audio' ? '/api/v1/model/generateAudio' : '/api/v1/model/generateVideo';
    const reference = req.firstFramePath ?? req.refImagePaths?.[0];
    const res = await fetchWithTimeout(`${base}${endpoint}`, {
      method: 'POST',
      headers: this.headers(ctx),
      body: JSON.stringify({
        model: req.modelId,
        ...(req.modality === 'audio' ? { text: req.prompt } : {
          prompt: req.prompt, width: req.width, height: req.height, duration: req.durationSec,
          ...(reference && { image: await fileToDataUrl(reference) }),
        }),
        seed: req.seed,
      }),
    }, 30_000);
    if (!res.ok) {
      throw new Error(`AtlasCloud 提交失败：HTTP ${res.status}`);
    }
    const json = (await res.json()) as { data?: { id?: string; outputs?: string[] }; id?: string };
    const id = json.data?.id ?? json.id;
    if (!id) {
      throw new Error('AtlasCloud 未返回任务 ID');
    }
    return { kind: 'queued', remoteTaskId: id };
  }

  async poll(ctx: ProviderRuntimeContext, remoteTaskId: string): Promise<ProviderPollResult> {
    const base = this.base(ctx);
    const res = await fetchWithTimeout(
      `${base}/api/v1/model/prediction/${encodeURIComponent(remoteTaskId)}`,
      { headers: this.headers(ctx) },
      15_000,
    );
    if (!res.ok) {
      return { status: 'failed', error: `AtlasCloud 轮询 HTTP ${res.status}` };
    }
    const json = (await res.json()) as { data?: { status?: string; outputs?: string[]; error?: string } };
    const st = (json.data?.status ?? '').toLowerCase();
    if (st === 'failed' || st === 'error') {
      return { status: 'failed', error: json.data?.error ?? 'AtlasCloud 任务失败' };
    }
    if (st === 'completed' || st === 'succeeded') {
      const outputs = json.data?.outputs ?? [];
      return {
        status: 'succeeded',
        downloads: outputs.map((url) => ({
          url,
          suggestedExt: extname(new URL(url).pathname) || '.mp4',
          kind: /\.(wav|mp3|flac|m4a)$/i.test(new URL(url).pathname) ? 'audio'
            : /\.(png|jpe?g|webp)$/i.test(new URL(url).pathname) ? 'image' : 'video',
        })),
      };
    }
    return { status: 'pending', message: st || '处理中' };
  }

  async download(ctx: ProviderRuntimeContext, spec: ProviderDownloadSpec, destPath: string) {
    return streamDownloadToFile(spec.url, spec.headers ?? {}, destPath, Boolean(ctx.config.config.allowLanHttp));
  }

  async cancel() {
    return { canceled: false, method: 'unsupported' };
  }
}

// ---- 5. Fal ----
export class FalProvider implements MediaProvider {
  readonly kind = 'fal' as const;

  private base(ctx: ProviderRuntimeContext): string {
    return cleanBase(ctx.config.config.baseUrl, 'https://queue.fal.run', Boolean(ctx.config.config.allowLanHttp));
  }

  private headers(ctx: ProviderRuntimeContext): Record<string, string> {
    return {
      Authorization: `Key ${ctx.secret ?? ''}`,
      'Content-Type': 'application/json',
    };
  }

  async probe(ctx: ProviderRuntimeContext): Promise<ProviderProbeResult> {
    const t0 = Date.now();
    try {
      const res = await fetchWithTimeout(`${this.base(ctx)}/fal-ai/fast-sdxl/requests/probe/status`, {
        headers: this.headers(ctx),
      }, 10_000);
      return { ok: res.status < 500, latencyMs: Date.now() - t0, message: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async listModels(ctx: ProviderRuntimeContext): Promise<MediaModelOption[]> {
    return [
      { id: 'fal-ai/flux/dev', displayName: 'Flux Dev (Fal)', modality: 'image', providerId: ctx.config.providerId, providerKind: 'fal', estimatedUsdPerCall: 0.03 },
      { id: 'fal-ai/kling-video/v2/master/image-to-video', displayName: 'Kling Video v2 (Fal)', modality: 'video', providerId: ctx.config.providerId, providerKind: 'fal', estimatedUsdPerCall: 0.35 },
    ];
  }

  async submit(ctx: ProviderRuntimeContext, req: ProviderSubmitRequest): Promise<ProviderSubmitResult> {
    const base = this.base(ctx);
    const body: Record<string, unknown> = req.modality === 'audio' && req.modelId.includes('/tts/')
      ? { text: req.prompt } : { prompt: req.prompt };
    if (req.seed !== undefined) body.seed = req.seed;
    const image = req.firstFramePath ?? req.refImagePaths?.[0];
    if (image) body.image_url = await fileToDataUrl(image);
    if (req.refVideoPaths?.[0]) body.video_url = await fileToDataUrl(req.refVideoPaths[0]);
    if (req.refAudioPaths?.[0]) body.audio_url = await fileToDataUrl(req.refAudioPaths[0]);
    if (req.modelId.includes('sync-lipsync') && (!body.video_url || !body.audio_url)) {
      throw new Error('口型同步需要源视频和驱动音频');
    }
    const res = await fetchWithTimeout(`${base}/${req.modelId}`, {
      method: 'POST',
      headers: this.headers(ctx),
      body: JSON.stringify(body),
    }, 30_000);
    if (!res.ok) {
      throw new Error(`Fal 提交失败：HTTP ${res.status}`);
    }
    const json = (await res.json()) as {
      request_id?: string;
      status_url?: string;
      response_url?: string;
    };
    if (!json.request_id) {
      throw new Error('Fal 未返回 request_id');
    }
    return {
      kind: 'queued',
      remoteTaskId: json.request_id,
      pollMeta: {
        modelId: req.modelId,
        statusUrl: json.status_url,
        responseUrl: json.response_url,
      },
    };
  }

  async poll(
    ctx: ProviderRuntimeContext,
    remoteTaskId: string,
    pollMeta?: Record<string, unknown>,
  ): Promise<ProviderPollResult> {
    const base = this.base(ctx);
    const headers = this.headers(ctx);
    const modelId = typeof pollMeta?.modelId === 'string' ? pollMeta.modelId : 'fal-ai/flux/dev';
    const statusUrl =
      typeof pollMeta?.statusUrl === 'string'
        ? pollMeta.statusUrl
        : `${base}/${modelId}/requests/${encodeURIComponent(remoteTaskId)}/status`;
    const responseUrl =
      typeof pollMeta?.responseUrl === 'string'
        ? pollMeta.responseUrl
        : `${base}/${modelId}/requests/${encodeURIComponent(remoteTaskId)}`;

    if ([statusUrl, responseUrl].some(url => new URL(url).origin !== new URL(base).origin)) {
      throw new Error('Fal 轮询地址与配置的服务来源不一致');
    }
    const stRes = await fetchWithTimeout(statusUrl, { headers }, 15_000);
    if (!stRes.ok) {
      return { status: 'failed', error: `Fal 轮询 HTTP ${stRes.status}` };
    }
    const stJson = (await stRes.json()) as { status?: string; error?: string };
    const status = (stJson.status ?? '').toUpperCase();
    if (status === 'FAILED') {
      return { status: 'failed', error: stJson.error ?? 'Fal 生成失败' };
    }
    if (status === 'COMPLETED') {
      const rRes = await fetchWithTimeout(responseUrl, { headers }, 15_000);
      if (!rRes.ok) {
        return { status: 'failed', error: `Fal 获取结果 HTTP ${rRes.status}` };
      }
      const result = (await rRes.json()) as {
        video?: { url?: string };
        images?: Array<{ url?: string }>;
        audio?: { url?: string };
      };
      const downloads: ProviderDownloadSpec[] = [];
      if (result.video?.url) {
        downloads.push({ url: result.video.url, suggestedExt: '.mp4', kind: 'video' });
      }
      for (const img of result.images ?? []) {
        if (img.url) {
          downloads.push({ url: img.url, suggestedExt: '.png', kind: 'image' });
        }
      }
      if (result.audio?.url) {
        downloads.push({ url: result.audio.url, suggestedExt: '.wav', kind: 'audio' });
      }
      return { status: 'succeeded', downloads };
    }
    return { status: 'pending', message: status || '排队中' };
  }

  async download(ctx: ProviderRuntimeContext, spec: ProviderDownloadSpec, destPath: string) {
    return streamDownloadToFile(spec.url, spec.headers ?? {}, destPath, Boolean(ctx.config.config.allowLanHttp));
  }

  async cancel() {
    return { canceled: false, method: 'unsupported' };
  }
}

// ---- 6. OpenAI-compatible (incl. local mlx-audio & Volcengine Ark compat) ----
export class OpenAiCompatProvider implements MediaProvider {
  readonly kind = 'openai_compat' as const;

  private base(ctx: ProviderRuntimeContext): string {
    return cleanBase(
      ctx.config.config.baseUrl,
      'http://127.0.0.1:18000',
      Boolean(ctx.config.config.allowLanHttp),
    ).replace(/\/(?:api\/v3|v1)$/i, '');
  }

  private headers(ctx: ProviderRuntimeContext): Record<string, string> {
    const h: Record<string, string> = { 'Content-Type': 'application/json' };
    if (ctx.secret?.trim()) {
      h.Authorization = `Bearer ${ctx.secret.trim()}`;
    }
    return h;
  }

  async probe(ctx: ProviderRuntimeContext): Promise<ProviderProbeResult> {
    const t0 = Date.now();
    try {
      const res = await fetchWithTimeout(`${this.base(ctx)}/v1/models`, {
        headers: this.headers(ctx),
      }, 8_000);
      return { ok: res.ok, latencyMs: Date.now() - t0, message: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, latencyMs: Date.now() - t0, message: err instanceof Error ? err.message : String(err) };
    }
  }

  async listModels(ctx: ProviderRuntimeContext): Promise<MediaModelOption[]> {
    try {
      const res = await fetchWithTimeout(`${this.base(ctx)}/v1/models`, {
        headers: this.headers(ctx),
      }, 8_000);
      if (res.ok) {
        const body = (await res.json()) as { data?: Array<{ id?: string }> };
        if (Array.isArray(body.data) && body.data.length > 0) {
          return body.data
            .filter((m) => typeof m.id === 'string')
            .slice(0, 1000)
            .map((m) => ({
              id: m.id!,
              displayName: m.id!,
              modality: (/image|dall-e/i.test(m.id!)?'image':/tts|audio/i.test(m.id!) ? 'audio' : 'text'),
              providerId: ctx.config.providerId,
              providerKind: 'openai_compat',
            }));
        }
      }
    } catch {
      // Fallback presets
    }
    return [
      { id: ctx.config.config.audioModel || ctx.config.config.defaultModel || 'tts-1', displayName: 'TTS / mlx-audio', modality: 'audio', providerId: ctx.config.providerId, providerKind: 'openai_compat', estimatedUsdPerCall: 0 },
      { id: ctx.config.config.imageModel || 'gpt-image-2', displayName: 'OpenAI 兼容出图', modality: 'image', providerId: ctx.config.providerId, providerKind: 'openai_compat', estimatedUsdPerCall: 0.04 },
    ];
  }

  async submit(ctx: ProviderRuntimeContext, req: ProviderSubmitRequest): Promise<ProviderSubmitResult> {
    const base = this.base(ctx);
    const headers = this.headers(ctx);
    const arkCompat = Boolean(ctx.config.config.arkCompat);

    if (req.modality === 'audio') {
      const res = await fetchWithTimeout(
        `${base}/v1/audio/speech`,
        {
          method: 'POST',
          headers,
          body: JSON.stringify({
            model: req.modelId,
            input: req.prompt,
            voice: req.voice ?? 'alloy',
            response_format: 'wav',
          }),
        },
        120_000,
      );
      if (!res.ok) {
        throw new Error(`音频合成失败：HTTP ${res.status}`);
      }
      const buf = Buffer.from(await res.arrayBuffer());
      const contentType = res.headers.get('content-type') ?? 'audio/wav';
      return {
        kind: 'immediate',
        outputs: [{ data: buf, mimeType: contentType, suggestedExt: guessExtFromMime(contentType, '.wav'), kind: 'audio' }],
      };
    }

    if (req.modality === 'image') {
      const inputs=req.refImagePaths??[];
      const size=`${req.width??1024}x${req.height??1024}`;
      const edit=inputs.length>0&&!arkCompat;
      if(inputs.length>16)throw new Error('一次编辑最多使用 16 张参考图');
      const auth={...headers};
      let body:FormData|string;
      if(edit){
        delete auth['Content-Type'];
        const form=new FormData();
        form.set('model',req.modelId);
        form.set('prompt',req.prompt);
        form.set('size',size);
        for(const [i,path] of inputs.entries()){
          const mime=guessMimeType(path);
          if(!['image/png','image/jpeg','image/webp'].includes(mime))throw new Error('参考图仅支持 PNG、JPEG 或 WebP');
          const data=await readFile(path);
          if(!data.length||data.length>=50*1024*1024)throw new Error('单张参考图应小于 50 MB 且不能为空');
          form.append('image[]',new Blob([new Uint8Array(data)],{type:mime}),'ref-'+(i+1)+extname(path).toLowerCase());
        }
        body=form;
      }else{
        const image=await Promise.all(inputs.map(fileToDataUrl));
        body=JSON.stringify({model:req.modelId,prompt:req.prompt,size,
          ...(arkCompat?{response_format:'b64_json',watermark:false,...(image.length?{image}:{})}:{})});
      }
      const res=await fetchWithTimeout(base+(edit?'/v1/images/edits':'/v1/images/generations'),
        {method:'POST',headers:auth,body,signal:req.signal},240000);
      if (!res.ok) {
        throw new Error(`图像${edit?"编辑":"生成"}失败：HTTP ${res.status}${edit?"。请确认端点支持多图编辑和所选尺寸":""}`);
      }
      const json = (await res.json()) as { data?: Array<{ b64_json?: string; url?: string }> };
      const item = json.data?.[0];
      if (item?.b64_json) {
        return {
          kind: 'immediate',
          outputs: [{ data: Buffer.from(item.b64_json, 'base64'), mimeType: 'image/png', suggestedExt: '.png', kind: 'image' }],
        };
      }
      if (item?.url) {
        assertSafeEndpointUrl(item.url, Boolean(ctx.config.config.allowLanHttp));
        const dl = await fetchWithTimeout(item.url, {signal:req.signal}, 60_000);
        if (!dl.ok) throw new Error(`图像下载失败：HTTP ${dl.status}`);
        const buf = Buffer.from(await dl.arrayBuffer());
        return {
          kind: 'immediate',
          outputs: [{ data: buf, mimeType: 'image/png', suggestedExt: '.png', kind: 'image' }],
        };
      }
      throw new Error('图像接口未返回 b64_json 或 url');
    }

    if (req.modality === 'video' && arkCompat) {
      const content: Array<Record<string, unknown>> = [{ type: 'text', text: req.prompt }];
      const first = req.firstFramePath ?? (req.mode === 'I2v' || req.mode === 'Fl2va' ? req.refImagePaths?.[0] : null);
      if (first) {
        content.push({ type: 'image_url', role: 'first_frame', image_url: { url: await fileToDataUrl(first) } });
        if (req.lastFramePath) content.push({ type: 'image_url', role: 'last_frame', image_url: { url: await fileToDataUrl(req.lastFramePath) } });
      } else {
        for (const path of req.refImagePaths ?? []) {
          content.push({ type: 'image_url', role: 'reference_image', image_url: { url: await fileToDataUrl(path) } });
        }
      }
      const res = await fetchWithTimeout(`${base}/api/v3/contents/generations/tasks`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model: req.modelId, content,
          duration: req.durationSec === undefined ? undefined : Math.round(req.durationSec),
          generate_audio: req.nativeAudio,
        }),
      }, 30_000);
      if (!res.ok) {
        throw new Error(`方舟视频任务提交失败：HTTP ${res.status}`);
      }
      const json = (await res.json()) as { id?: string };
      if (!json.id) throw new Error('方舟视频接口未返回任务 id');
      return { kind: 'queued', remoteTaskId: json.id, pollMeta: { arkCompat: true } };
    }

    if (req.modality !== 'text') throw new Error('普通 OpenAI 兼容端点不支持视频，请配置方舟视频接口');
    // Default text chat completions
    const res = await fetchWithTimeout(`${base}/v1/chat/completions`, {
      signal:req.signal,
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: req.modelId,
        messages: [{ role: 'user', content: req.prompt }],
      }),
    }, 60_000);
    if (!res.ok) {
      throw new Error(`文本接口失败：HTTP ${res.status}`);
    }
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    const text = json.choices?.[0]?.message?.content ?? '';
    return { kind: 'immediate', outputs: [], text };
  }

  async poll(ctx: ProviderRuntimeContext, remoteTaskId: string, pollMeta?: Record<string, unknown>): Promise<ProviderPollResult> {
    if (!pollMeta?.arkCompat && !ctx.config.config.arkCompat) {
      return { status: 'not_found' };
    }
    const res = await fetchWithTimeout(
      `${this.base(ctx)}/api/v3/contents/generations/tasks/${encodeURIComponent(remoteTaskId)}`,
      { headers: this.headers(ctx) },
      15_000,
    );
    if (!res.ok) {
      return { status: 'failed', error: `方舟轮询 HTTP ${res.status}` };
    }
    const json = (await res.json()) as {
      status?: string;
      content?: { video_url?: string };
      error?: { message?: string };
    };
    const st = (json.status ?? '').toLowerCase();
    if (st === 'failed' || st === 'error') {
      return { status: 'failed', error: json.error?.message ?? '方舟生成失败' };
    }
    if (st === 'succeeded' && json.content?.video_url) {
      return {
        status: 'succeeded',
        downloads: [{ url: json.content.video_url, suggestedExt: '.mp4', kind: 'video' }],
      };
    }
    return { status: 'pending', message: st || '生成中' };
  }

  async download(ctx: ProviderRuntimeContext, spec: ProviderDownloadSpec, destPath: string) {
    return streamDownloadToFile(spec.url, spec.headers ?? {}, destPath, Boolean(ctx.config.config.allowLanHttp));
  }

  async cancel() {
    return { canceled: false, method: 'unsupported' };
  }
}

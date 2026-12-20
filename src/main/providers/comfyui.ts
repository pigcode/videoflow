import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import type {
  ComfyEndpointConfig,
  MediaModelOption,
  ProviderConfigData,
} from '@shared/studio-types';
import type { MotionGuide } from '@shared/continuity';
import type { VideoFlowDb } from '../db';
import { sha256File } from '../studio/store';
import {
  assertSafeEndpointUrl,
  fetchWithTimeout,
  streamDownloadToFile,
  type MediaProvider,
  type ProviderDownloadSpec,
  type ProviderPollResult,
  type ProviderProbeResult,
  type ProviderRuntimeContext,
  type ProviderSubmitRequest,
  type ProviderSubmitResult,
} from './types';

export const DEFAULT_H3_WEIGHTS = {
  ref2vaUnet: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
  fl2vaUnet: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
  ref2vaLora4Step: 'minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors',
  ref2vaLora8Step: 'minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors',
  // The pruned 8-wide AdaLN table cannot load the 51 dense (2688-wide) projections in FL2V v1.2.
  fl2vaLora8Step: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
  clipName: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
  videoVae: 'minimax_h3_video_vae_int8_convrot.safetensors',
  audioVae: 'minimax_h3_audio_vae_fp32.safetensors',
  poseCheckpoint: 'sdpose_wholebody_fp16.safetensors',
  personDetector: 'rt_detr_v4-x-hgnet_fp16.safetensors',
  controlPatch: 'minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors',
} as const;

/** ComfyUI H3 uses a 32px grid and 17k + 5 frames at 24 fps. Preserve the
 * editor's requested aspect/duration in the canvas; normalize only generation. */
export function h3Dimensions(width: number, height: number, length: number, fps = 24) {
  if (![width, height, length, fps].every(n => Number.isFinite(n) && n > 0)) {
    throw new Error('H3 分辨率、帧数或帧率无效');
  }
  const frames = Math.max(5, 5 + 17 * Math.ceil((length * 24 / fps - 5) / 17));
  if (frames > 3600) throw new Error('H3 请求超出单次帧数上限，请拆分镜头');
  return { width: Math.ceil(width / 32) * 32, height: Math.ceil(height / 32) * 32, length: frames, fps: 24 };
}

export function selectRef2vaLora(steps: number, overrides?: ProviderConfigData['weightOverrides']): string {
  if (steps <= 4) {
    return overrides?.ref2vaLora4Step ?? DEFAULT_H3_WEIGHTS.ref2vaLora4Step;
  }
  return overrides?.ref2vaLora8Step ?? DEFAULT_H3_WEIGHTS.ref2vaLora8Step;
}

type H3Graph = Record<string, { class_type: string; inputs: Record<string, unknown> }>;

// Local rehearsal imports have already been resized, muted and retimed.
// SDPose and detection run only on the configured ComfyUI endpoint.
function rehearsalPose(wf: H3Graph) {
  wf['105'] = {
    class_type: 'CheckpointLoaderSimple',
    inputs: { ckpt_name: DEFAULT_H3_WEIGHTS.poseCheckpoint },
  };
  wf['106'] = {
    class_type: 'UNETLoader',
    inputs: { unet_name: DEFAULT_H3_WEIGHTS.personDetector, weight_dtype: 'default' },
  };
  wf['107'] = {
    class_type: 'RTDETR_detect',
    inputs: { model: ['106', 0], image: ['102', 0], threshold: 0.5, class_name: 'person', max_detections: 2 },
  };
  wf['108'] = {
    class_type: 'SDPoseKeypointExtractor',
    inputs: { model: ['105', 0], vae: ['105', 2], image: ['102', 0], bboxes: ['107', 0], batch_size: 8 },
  };
  wf['109'] = {
    class_type: 'SDPoseDrawKeypoints',
    inputs: {
      keypoints: ['108', 0],
      draw_body: true,
      draw_hands: true,
      draw_face: true,
      draw_feet: true,
      stick_width: 4,
      face_point_size: 2,
      score_threshold: 0.5,
      draw_head: true,
    },
  };
  return ['109', 0];
}

// Fun ControlNet Union takes preprocessed IMAGE batches for either modality.
// Preserve the reference and audio conditioning subgraph, patch only the model.
function applyGuide(wf: H3Graph, guide?: MotionGuide | null, patch?: string) {
  if (!guide || guide.kind === 'dialogue') return wf;
  if (!guide.path || !Number.isFinite(guide.strength) || guide.strength <= 0 || guide.strength > 2)
    throw new Error('控制视频或强度无效');
  wf['101'] = { class_type: 'LoadVideo', inputs: { file: guide.path } };
  wf['102'] = { class_type: 'GetVideoComponents', inputs: { video: ['101', 0] } };
  wf['103'] = { class_type: 'ModelPatchLoader', inputs: { name: patch ?? DEFAULT_H3_WEIGHTS.controlPatch } };
  wf['104'] = {
    class_type: 'MiniMaxH3FunControlNetApply',
    inputs: {
      model: ['2', 0],
      model_patch: ['103', 0],
      vae: ['4', 0],
      control_video: guide.kind === 'rehearsal' ? rehearsalPose(wf) : ['102', 0],
      strength: guide.strength,
      start_percent: 0,
      end_percent: 1,
    },
  };
  for (const node of Object.values(wf))
    if (node.class_type === 'BasicGuider' || node.class_type === 'BasicScheduler')
      node.inputs.model = ['104', 0];
  return wf;
}

export function buildMinimaxH3Ref2vaWorkflow(params: {
  anchorIndex?:number;
  prompt: string;
  refImages: string[];
  refAudios: string[];
  steps: number;
  seed: number;
  width: number;
  height: number;
  length: number;
  fps?: number;
  motion?:MotionGuide|null;
  weightOverrides?: ProviderConfigData['weightOverrides'];
}): Record<string, { class_type: string; inputs: Record<string, unknown> }> {
  const { width, height, length, fps } = h3Dimensions(params.width, params.height, params.length, params.fps);
  const ov = params.weightOverrides;
  const loraName = selectRef2vaLora(params.steps, ov);
  const h3Inputs: Record<string, unknown> = {
    clip: ['3', 0],
    vae: ['4', 0],
    audio_vae: ['5', 0],
    prompt: params.prompt,
    width,
    height,
    length,
    ref_image_size: 'match',
  };

  const wf: Record<string, { class_type: string; inputs: Record<string, unknown> }> = {
    '1': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: ov?.ref2vaUnet ?? DEFAULT_H3_WEIGHTS.ref2vaUnet,
        weight_dtype: 'default',
      },
    },
    '2': {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model: ['1', 0],
        lora_name: loraName,
        strength_model: 1.0,
      },
    },
    '3': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: ov?.clipName ?? DEFAULT_H3_WEIGHTS.clipName,
        type: 'minimax',
        device: 'default',
      },
    },
    '4': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: ov?.videoVae ?? DEFAULT_H3_WEIGHTS.videoVae,
      },
    },
    '5': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: ov?.audioVae ?? DEFAULT_H3_WEIGHTS.audioVae,
      },
    },
    '8': {
      class_type: 'MiniMaxH3ReferenceToVideo',
      inputs: h3Inputs,
    },
    '9': {
      class_type: 'BasicGuider',
      inputs: {
        model: ['2', 0],
        conditioning: ['8', 0],
      },
    },
    '10': {
      class_type: 'RandomNoise',
      inputs: {
        noise_seed: params.seed,
      },
    },
    '11': {
      class_type: 'KSamplerSelect',
      inputs: {
        sampler_name: 'res_multistep',
      },
    },
    '12': {
      class_type: 'BasicScheduler',
      inputs: {
        model: ['2', 0],
        scheduler: 'simple',
        steps: params.steps,
        denoise: 1.0,
      },
    },
    '13': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['10', 0],
        guider: ['9', 0],
        sampler: ['11', 0],
        sigmas: ['12', 0],
        latent_image: ['8', 1],
      },
    },
    '14': {
      class_type: 'VAEDecode',
      inputs: {
        samples: ['13', 0],
        vae: ['4', 0],
      },
    },
    '15': {
      class_type: 'VAEDecodeAudio',
      inputs: {
        samples: ['13', 0],
        vae: ['5', 0],
      },
    },
    '16': {
      class_type: 'CreateVideo',
      inputs: {
        images: ['14', 0],
        audio: ['15', 0],
        fps,
      },
    },
    '17': {
      class_type: 'SaveVideo',
      inputs: {
        video: ['16', 0],
        filename_prefix: 'video/videoflow_h3_ref',
        format: 'auto',
        codec: 'auto',
      },
    },
  };

  let nextId = 20;
  params.refImages.slice(0, 9).forEach((img, idx) => {
    const id = String(nextId++);
    wf[id] = { class_type: 'LoadImage', inputs: { image: img } };
    h3Inputs[`ref_images.ref_image_${idx}`] = [id, 0];
  });
  params.refAudios.forEach((aud, idx) => {
    const id = String(nextId++);
    wf[id] = { class_type: 'LoadAudio', inputs: { audio: aud } };
    h3Inputs[`ref_audios.ref_audio_${idx}`] = [id, 0];
  });

  const offset=params.motion?.anchorFrame??0;
  if(!Number.isInteger(offset)||offset<0||offset>=length) throw new Error('参考定帧超出视频范围');
  if (params.anchorIndex !== undefined) {
    const anchor = h3Inputs['ref_images.ref_image_' + params.anchorIndex];
    if (!anchor) throw new Error('未找到经确认的续拍尾帧，请重新提取');
    wf['110'] = {
      class_type: 'MiniMaxH3AddGuide',
      inputs: {
        positive: ['8', 0],
        latent: ['8', 1],
        image: anchor,
        vae: ['4', 0],
        frame_idx: offset,
      },
    };
    wf['9'].inputs.conditioning = ['110', 0];
  }
  const action = params.motion?.actionGuide;
  if (action) {
    if (
      params.anchorIndex === undefined ||
      !Number.isInteger(action.frame) ||
      action.frame <= offset ||
      action.frame >= length
    )
      throw new Error('动作完成帧必须在主定帧之后，且在本镜时长内');
    wf['114'] = { class_type: 'LoadImage', inputs: { image: action.path } };
    wf['115'] = {
      class_type: 'MiniMaxH3AddGuide',
      inputs: {
        positive: wf['9'].inputs.conditioning,
        latent: ['8', 1],
        image: ['114', 0],
        vae: ['4', 0],
        frame_idx: action.frame,
      },
    };
    wf['9'].inputs.conditioning = ['115', 0];
  }
  const speech = params.motion?.kind === 'dialogue' ? params.motion.path : params.motion?.audioPath;
  if (speech) {
    wf['111'] = { class_type: 'LoadAudio', inputs: { audio: speech } };
    wf['112']={class_type:'MiniMaxH3AddGuide',inputs:{
      positive:wf['9'].inputs.conditioning,latent:['8',1],audio_vae:['5',0],audio:['111',0],frame_idx:0,
    }};
    wf['9'].inputs.conditioning=['112',0];
    wf['16'].inputs.audio=['111',0];
    delete wf['15'];
  }
  return applyGuide(wf, params.motion, ov?.controlPatch);
}

export function buildMinimaxH3Fl2vaWorkflow(params: {
  prompt: string;
  firstFrame: string;
  lastFrame?: string | null;
  steps: number;
  seed: number;
  width: number;
  height: number;
  length: number;
  fps?: number;
  motion?: MotionGuide | null;
  weightOverrides?: ProviderConfigData['weightOverrides'];
}): Record<string, { class_type: string; inputs: Record<string, unknown> }> {
  const { width, height, length, fps } = h3Dimensions(params.width, params.height, params.length, params.fps);
  const ov = params.weightOverrides;
  const i2vInputs: Record<string, unknown> = {
    clip: ['3', 0],
    vae: ['4', 0],
    first_frame: ['6', 0],
    prompt: params.prompt,
    width,
    height,
    length,
  };
  const wf: Record<string, { class_type: string; inputs: Record<string, unknown> }> = {
    '1': {
      class_type: 'UNETLoader',
      inputs: {
        unet_name: ov?.fl2vaUnet ?? DEFAULT_H3_WEIGHTS.fl2vaUnet,
        weight_dtype: 'default',
      },
    },
    '2': {
      class_type: 'LoraLoaderModelOnly',
      inputs: {
        model: ['1', 0],
        lora_name: ov?.fl2vaLora8Step ?? DEFAULT_H3_WEIGHTS.fl2vaLora8Step,
        strength_model: 1.0,
      },
    },
    '3': {
      class_type: 'CLIPLoader',
      inputs: {
        clip_name: ov?.clipName ?? DEFAULT_H3_WEIGHTS.clipName,
        type: 'minimax',
        device: 'default',
      },
    },
    '4': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: ov?.videoVae ?? DEFAULT_H3_WEIGHTS.videoVae,
      },
    },
    '5': {
      class_type: 'VAELoader',
      inputs: {
        vae_name: ov?.audioVae ?? DEFAULT_H3_WEIGHTS.audioVae,
      },
    },
    '6': {
      class_type: 'LoadImage',
      inputs: { image: params.firstFrame },
    },
    '7': {
      class_type: 'MiniMaxH3ImageToVideo',
      inputs: i2vInputs,
    },
    '8': {
      class_type: 'BasicGuider',
      inputs: { model: ['2', 0], conditioning: ['7', 0] },
    },
    '9': {
      class_type: 'RandomNoise',
      inputs: { noise_seed: params.seed },
    },
    '10': {
      class_type: 'KSamplerSelect',
      inputs: { sampler_name: 'res_multistep' },
    },
    '11': {
      class_type: 'BasicScheduler',
      inputs: { model: ['2', 0], scheduler: 'simple', steps: 8, denoise: 1.0 },
    },
    '12': {
      class_type: 'SamplerCustomAdvanced',
      inputs: {
        noise: ['9', 0],
        guider: ['8', 0],
        sampler: ['10', 0],
        sigmas: ['11', 0],
        latent_image: ['7', 1],
      },
    },
    '13': {
      class_type: 'VAEDecode',
      inputs: { samples: ['12', 0], vae: ['4', 0] },
    },
    '14': {
      class_type: 'VAEDecodeAudio',
      inputs: { samples: ['12', 0], vae: ['5', 0] },
    },
    '15': {
      class_type: 'CreateVideo',
      inputs: { images: ['13', 0], audio: ['14', 0], fps },
    },
    '16': {
      class_type: 'SaveVideo',
      inputs: {
        video: ['15', 0],
        filename_prefix: 'video/videoflow_h3_fl2v',
        format: 'auto',
        codec: 'auto',
      },
    },
  };
  if (params.lastFrame) {
    wf['20'] = { class_type: 'LoadImage', inputs: { image: params.lastFrame } };
    i2vInputs.last_frame = ['20', 0];
  }
  return applyGuide(wf, params.motion, ov?.controlPatch);
}

export function renderCustomWorkflowTemplate(
  templateJson: string,
  vars: Record<string, string | number>,
): Record<string, unknown> {
  const parsed: unknown = JSON.parse(templateJson);
  const substitute = (val: unknown): unknown => {
    if (typeof val === 'string') {
      const exact = /^\{\{([A-Z0-9_]+)\}\}$/.exec(val);
      if (exact && Object.prototype.hasOwnProperty.call(vars, exact[1])) {
        return vars[exact[1]];
      }
      return val.replace(/\{\{([A-Z0-9_]+)\}\}/g, (_m, key: string) =>
        Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : `{{${key}}}`,
      );
    }
    if (Array.isArray(val)) {
      return val.map(substitute);
    }
    if (val && typeof val === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
        out[k] = substitute(v);
      }
      return out;
    }
    return val;
  };
  return substitute(parsed) as Record<string, unknown>;
}

function classifyComfyError(
  message: string,
): 'oom' | 'missing_lora' | 'tunnel_http' | 'network' | 'other' {
  const lower = message.toLowerCase();
  if (lower.includes('out of memory') || lower.includes('oom') || lower.includes('cuda error')) {
    return 'oom';
  }
  if (lower.includes('lora') && (lower.includes('not found') || lower.includes('missing') || lower.includes('value_not_in_list'))) {
    return 'missing_lora';
  }
  if (/http\s*(404|502|503|504)/.test(lower)) {
    return 'tunnel_http';
  }
  if (lower.includes('fetch failed') || lower.includes('enotfound') || lower.includes('nxdomain') || lower.includes('econnreset')) {
    return 'network';
  }
  return 'other';
}

function guessUploadMime(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.wav') return 'audio/wav';
  if (ext === '.mp4') return 'video/mp4';
  if (ext === '.webm') return 'video/webm';
  if (ext === '.mov') return 'video/quicktime';
  if (ext === '.mp3') return 'audio/mpeg';
  return 'application/octet-stream';
}

function buildComfyHeaders(ctx: ProviderRuntimeContext, endpoint?: ComfyEndpointConfig): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': 'VideoFlow/0.1' };
  const name = endpoint?.authHeaderName?.trim();
  const value = ctx.endpointAuthHeaderValue?.trim() ?? ctx.secret?.trim();
  if (name && value) {
    headers[name] = value;
  } else if (value && !name) {
    headers.Authorization = value.startsWith('Bearer ') ? value : `Bearer ${value}`;
  }
  return headers;
}

function normalizeEndpoint(ctx: ProviderRuntimeContext): { baseUrl: string; allowLanHttp: boolean } {
  const ep = ctx.endpoint ?? ctx.config.config.endpoints?.find((e) => e.enabled);
  const raw = ep?.baseUrl ?? ctx.config.config.baseUrl ?? '';
  if (!raw.trim()) {
    throw new Error('ComfyUI 工作池未配置端点地址');
  }
  const allowLanHttp = Boolean(ep?.allowLanHttp ?? ctx.config.config.allowLanHttp);
  const parsed = assertSafeEndpointUrl(raw, allowLanHttp);
  return { baseUrl: parsed.toString().replace(/\/+$/, ''), allowLanHttp };
}

export class ComfyUiProvider implements MediaProvider {
  readonly kind = 'comfyui' as const;
  private readonly db: VideoFlowDb;

  constructor(db: VideoFlowDb) {
    this.db = db;
  }

  async uploadFileCached(
    ctx: ProviderRuntimeContext,
    localPath: string,
  ): Promise<string> {
    const { baseUrl, allowLanHttp } = normalizeEndpoint(ctx);
    assertSafeEndpointUrl(baseUrl, allowLanHttp);
    const digest = await sha256File(localPath);
    const cached = this.db.getUploadCache(ctx.config.providerId, baseUrl, digest);
    if (cached) {
      return cached.subfolder ? `${cached.subfolder}/${cached.remoteName}` : cached.remoteName;
    }

    const bytes = await readFile(localPath);
    const suffix = extname(localPath).toLowerCase();
    if (!/^\.[a-z0-9]{1,10}$/.test(suffix)) throw new Error('上传素材扩展名无效');
    // Names are global on a shared ComfyUI server, even across local projects.
    const fileName = `videoflow-${digest}${suffix}`;
    const form = new FormData();
    form.append('image', new Blob([bytes], { type: guessUploadMime(localPath) }), fileName);
    form.append('type', 'input');
    form.append('overwrite', 'false');

    const res = await fetchWithTimeout(
      `${baseUrl}/upload/image`,
      {
        method: 'POST',
        headers: buildComfyHeaders(ctx, ctx.endpoint),
        body: form,
      },
      60_000,
    );
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`ComfyUI 上传失败：HTTP ${res.status} ${txt.slice(0, 200)}`);
    }
    const body = (await res.json()) as { name: string; subfolder?: string };
    const subfolder = body.subfolder ?? '';
    if (!body.name) throw new Error('ComfyUI 上传未返回远端文件名');
    this.db.setUploadCache(ctx.config.providerId, baseUrl, digest, body.name, subfolder);
    return subfolder ? `${subfolder}/${body.name}` : body.name;
  }

  async probe(ctx: ProviderRuntimeContext): Promise<ProviderProbeResult> {
    const t0 = Date.now();
    try {
      const { baseUrl } = normalizeEndpoint(ctx);
      const headers = buildComfyHeaders(ctx, ctx.endpoint);
      const [statsRes, queueRes] = await Promise.all([
        fetchWithTimeout(`${baseUrl}/system_stats`, { headers }, 8_000),
        fetchWithTimeout(`${baseUrl}/queue`, { headers }, 8_000),
      ]);
      if (!statsRes.ok) {
        return {
          ok: false,
          latencyMs: Date.now() - t0,
          message: `HTTP ${statsRes.status}`,
          comfy: {
            ok: false,
            latencyMs: Date.now() - t0,
            vramFreeBytes: null,
            vramTotalBytes: null,
            ramFreeBytes: null,
            runningCount: 0,
            pendingCount: 0,
            error: `HTTP ${statsRes.status}`,
            probedAt: Date.now(),
          },
        };
      }
      const stats = (await statsRes.json()) as {
        system?: { ram_free?: number };
        devices?: Array<{ vram_free?: number; vram_total?: number }>;
      };
      const queue = queueRes.ok
        ? ((await queueRes.json()) as { queue_running?: unknown[]; queue_pending?: unknown[] })
        : {};
      const dev = stats.devices?.[0];
      const comfy = {
        ok: true,
        latencyMs: Date.now() - t0,
        vramFreeBytes: typeof dev?.vram_free === 'number' ? dev.vram_free : null,
        vramTotalBytes: typeof dev?.vram_total === 'number' ? dev.vram_total : null,
        ramFreeBytes: typeof stats.system?.ram_free === 'number' ? stats.system.ram_free : null,
        runningCount: Array.isArray(queue.queue_running) ? queue.queue_running.length : 0,
        pendingCount: Array.isArray(queue.queue_pending) ? queue.queue_pending.length : 0,
        error: null,
        probedAt: Date.now(),
      };
      return { ok: true, latencyMs: comfy.latencyMs, comfy };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        latencyMs: Date.now() - t0,
        message: msg,
        comfy: {
          ok: false,
          latencyMs: Date.now() - t0,
          vramFreeBytes: null,
          vramTotalBytes: null,
          ramFreeBytes: null,
          runningCount: 0,
          pendingCount: 0,
          error: msg,
          probedAt: Date.now(),
        },
      };
    }
  }

  async listModels(ctx: ProviderRuntimeContext): Promise<MediaModelOption[]> {
    return [
      {
        id: 'minimax_h3_ref2va',
        displayName: 'MiniMax H3 Ref2VA（锁脸+锁声线）',
        modality: 'video',
        providerId: ctx.config.providerId,
        providerKind: 'comfyui',
        stepsOptions: [4, 8],
        estimatedCuPerCall: 0.66,
      },
      {
        id: 'minimax_h3_fl2va',
        displayName: 'MiniMax H3 FL2VA（首尾帧生视频）',
        modality: 'video',
        providerId: ctx.config.providerId,
        providerKind: 'comfyui',
        stepsOptions: [8],
        estimatedCuPerCall: 1.28,
      },
    ];
  }

  async submit(
    ctx: ProviderRuntimeContext,
    req: ProviderSubmitRequest,
  ): Promise<ProviderSubmitResult> {
    const { baseUrl } = normalizeEndpoint(ctx);
    const headers = buildComfyHeaders(ctx, ctx.endpoint);
    const upload = req.onUploadFile ?? ((p: string) => this.uploadFileCached(ctx, p));
    const steps = req.steps ?? 4;
    const width = req.width ?? 1344;
    const height = req.height ?? 768;
    const length = req.lengthFrames ?? 192;
    const seed = req.seed ?? Math.floor(Math.random() * 899_999) + 100_000;
    const ov = ctx.config.config.weightOverrides;

    if (req.anchorIndex !== undefined) {
      if (!req.refImagePaths?.[req.anchorIndex] || req.anchorIndex >= 9)
        throw new Error('没有可用的上镜尾帧引导');
      const res = await fetchWithTimeout(`${baseUrl}/object_info/MiniMaxH3AddGuide`, { headers }, 12_000);
      if (!res.ok || !((await res.json()) as Record<string, unknown>).MiniMaxH3AddGuide)
        throw new Error('当前 ComfyUI 不支持 MiniMaxH3AddGuide，请更新后再续拍，或使用图生视频首帧模式');
    }
    let motion: MotionGuide | undefined;
    if (req.motion) {
      if (req.customWorkflowJson) throw new Error('请在自定义工作流中自行配置控制视频，或选用内置 H3');
      const patch = ov?.controlPatch ?? DEFAULT_H3_WEIGHTS.controlPatch;
      const dialogueOnly = req.motion.kind === 'dialogue';
      if (dialogueOnly && (req.mode !== 'Ref2va' || req.motion.audioPath || req.motion.actionGuide))
        throw Error('单独的对白引导需使用 H3 多参考，请勿重复选择对白');
      const need: Array<[string, string?, string?, string?]> = dialogueOnly ? [] : [
        ['MiniMaxH3FunControlNetApply'],
        ['LoadVideo'],
        ['GetVideoComponents'],
        ['ModelPatchLoader', 'name', patch, 'model_patches'],
      ];
      if (dialogueOnly || req.motion.audioPath) need.push(['MiniMaxH3AddGuide'], ['LoadAudio']);
      if (req.motion.kind === 'rehearsal')
        need.push(
          ['RTDETR_detect'],
          ['SDPoseKeypointExtractor'],
          ['SDPoseDrawKeypoints'],
          ['CheckpointLoaderSimple', 'ckpt_name', DEFAULT_H3_WEIGHTS.poseCheckpoint, 'checkpoints'],
          ['UNETLoader', 'unet_name', DEFAULT_H3_WEIGHTS.personDetector, 'diffusion_models'],
        );
      await Promise.all(
        need.map(async ([type, field, file, dir]) => {
          const res = await fetchWithTimeout(`${baseUrl}/object_info/${type}`, { headers }, 12_000);
          const item = res.ok
            ? ((await res.json()) as Record<string, { input?: { required?: Record<string, unknown> } }>)[type]
            : null;
          if (!item) throw new Error('ComfyUI 缺少 ' + type + '，请更新后再使用动作引导');
          if (
            field &&
            file &&
            !JSON.stringify(item.input?.required?.[field] ?? []).includes(JSON.stringify(file))
          )
            throw new Error(`ComfyUI 未找到 models/${dir}/${file}`);
        }),
      );
      const action = req.motion.actionGuide;
      if (
        action &&
        (req.anchorIndex === undefined ||
          req.mode !== 'Ref2va' ||
          !Number.isInteger(action.frame) ||
          action.frame <= (req.motion.anchorFrame ?? 0) ||
          action.frame >= length)
      )
        throw new Error('请核对主定帧与动作完成帧');
      motion = {
        ...req.motion,
        path: await upload(req.motion.path),
        ...(action ? { actionGuide: { ...action, path: await upload(action.path) } } : {}),
        ...(req.motion.audioPath ? { audioPath: await upload(req.motion.audioPath) } : {}),
      };
    }
    const uploadedImages: string[] = [];
    for (const imgPath of (req.refImagePaths ?? []).slice(0, 9)) {
      uploadedImages.push(await upload(imgPath));
    }
    const uploadedAudios: string[] = [];
    for (const audPath of req.refAudioPaths ?? []) {
      uploadedAudios.push(await upload(audPath));
    }

    let workflow: Record<string, unknown>;
    if (req.customWorkflowJson) {
      const firstFrame = req.firstFramePath ? await upload(req.firstFramePath) : (uploadedImages[0] ?? '');
      const vars: Record<string, string | number> = {
        PROMPT: req.prompt,
        STEPS: steps,
        SEED: seed,
        WIDTH: width,
        HEIGHT: height,
        LENGTH: length,
        LORA_NAME: selectRef2vaLora(steps, ov),
        FIRST_FRAME: firstFrame,
        LAST_FRAME: req.lastFramePath ? await upload(req.lastFramePath) : '',
      };
      uploadedImages.forEach((v, i) => {
        vars[`REF_IMAGE_${i + 1}`] = v;
      });
      uploadedAudios.forEach((v, i) => {
        vars[`REF_AUDIO_${i + 1}`] = v;
      });
      for (const [i, path] of (req.refVideoPaths ?? []).entries()) {
        vars[`REF_VIDEO_${i + 1}`] = await upload(path);
      }
      workflow = renderCustomWorkflowTemplate(req.customWorkflowJson, vars);
    } else if (req.mode === 'Fl2va' || req.mode === 'I2v' || req.modelId === 'minimax_h3_fl2va') {
      const firstFrame = req.firstFramePath
        ? await upload(req.firstFramePath)
        : (uploadedImages[0] ?? '');
      if (!firstFrame) {
        throw new Error('FL2VA 模式需要绑定首帧图片');
      }
      const lastFrame = req.lastFramePath ? await upload(req.lastFramePath) : null;
      workflow = buildMinimaxH3Fl2vaWorkflow({
        prompt: req.prompt,
        firstFrame,
        lastFrame,
        steps,
        seed,
        width,
        height,
        length,
        fps: req.fps,
        weightOverrides: ov,
        motion,
      });
    } else {
      workflow = buildMinimaxH3Ref2vaWorkflow({
        prompt: req.prompt,
        refImages: uploadedImages,
        anchorIndex: req.anchorIndex,
        refAudios: uploadedAudios,
        steps,
        seed,
        width,
        height,
        length,
        fps: req.fps,
        weightOverrides: ov,
        motion,
      });
    }

    const res = await fetchWithTimeout(
      `${baseUrl}/prompt`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: workflow, client_id: req.clientId ?? `videoflow-${crypto.randomUUID()}` }),
      },
      30_000,
    );
    const txt = await res.text();
    if (!res.ok) {
      throw new Error(`ComfyUI /prompt HTTP ${res.status}: ${txt.slice(0, 300)}`);
    }
    const parsed = JSON.parse(txt) as {
      prompt_id?: string;
      error?: unknown;
      node_errors?: Record<string, unknown>;
    };
    if (
      parsed.error ||
      (parsed.node_errors && Object.keys(parsed.node_errors).length > 0) ||
      !parsed.prompt_id
    ) {
      throw new Error(`ComfyUI 工作流被拒绝：${txt.slice(0, 400)}`);
    }
    return { kind: 'queued', remoteTaskId: parsed.prompt_id };
  }

  async poll(ctx: ProviderRuntimeContext, remoteTaskId: string): Promise<ProviderPollResult> {
    try {
      const { baseUrl } = normalizeEndpoint(ctx);
      const headers = buildComfyHeaders(ctx, ctx.endpoint);
      const hRes = await fetchWithTimeout(
        `${baseUrl}/history/${encodeURIComponent(remoteTaskId)}`,
        { headers },
        15_000,
      );
      if (!hRes.ok) {
        return {
          status: 'failed',
          error: `ComfyUI /history HTTP ${hRes.status}`,
          category: 'tunnel_http',
        };
      }
      type OutputFile = { filename: string; subfolder?: string; type?: string };
      const history = (await hRes.json()) as Record<string, {
          status?: { status_str?: string; completed?: boolean; messages?: unknown[] };
          outputs?: Record<string, Record<string, OutputFile[]>>;
        }>;
      const entry = history[remoteTaskId];
      if (entry) {
        const st = entry.status?.status_str;
        if (st === 'error' || st === 'failed') {
          const msg = JSON.stringify(entry.status?.messages ?? entry.status ?? 'ComfyUI error').slice(0, 400);
          return { status: 'failed', error: msg, category: classifyComfyError(msg) };
        }
        const downloads: ProviderDownloadSpec[] = [];
        const seen = new Set<string>();
        for (const outNode of Object.values(entry.outputs ?? {})) {
          for (const key of ['videos', 'video', 'gifs', 'audio', 'audios', 'images']) {
            const outputs = outNode[key];
            if (!Array.isArray(outputs)) continue;
            for (const file of outputs) {
              // LoadVideo also reports its input MP4 in the "images" list. A preview
              // must never become the selected take, even when it precedes SaveVideo.
              if (typeof file?.filename !== 'string' || !file.filename) continue;
              if (file.type !== undefined && file.type !== 'output') continue;
              const qs = new URLSearchParams({
                filename: file.filename,
                subfolder: file.subfolder ?? '',
                type: file.type ?? 'output',
              });
              const url = `${baseUrl}/view?${qs}`;
              if (seen.has(url)) continue;
              seen.add(url);
              const ext = extname(file.filename).toLowerCase();
              const kind = key.startsWith('audio') || /\.(wav|mp3|flac|ogg|m4a|aac|opus)$/.test(ext)
                ? 'audio' : key === 'images' && !/\.(mp4|webm|mov|mkv)$/.test(ext) ? 'image' : 'video';
              const suggestedExt = ext || (kind === 'video' ? '.mp4' : kind === 'audio' ? '.wav' : '.png');
              downloads.push({ url, headers, suggestedExt, kind });
            }
          }
        }
        if (downloads.length > 0) {
          return { status: 'succeeded', downloads };
        }
        if (entry.status?.completed) {
          return { status: 'failed', error: 'ComfyUI 已完成但未返回任何产出文件', category: 'other' };
        }
      }

      // Check /queue to distinguish still queued/running vs expired runtime restart
      const qRes = await fetchWithTimeout(`${baseUrl}/queue`, { headers }, 10_000);
      if (!qRes.ok) {
        return {
          status: 'failed',
          error: `ComfyUI /queue HTTP ${qRes.status}`,
          category: 'tunnel_http',
        };
      }
      const q = (await qRes.json()) as { queue_running?: unknown[][]; queue_pending?: unknown[][] };
      const inRunning = (q.queue_running ?? []).some((item) => item[1] === remoteTaskId);
      const inPending = (q.queue_pending ?? []).some((item) => item[1] === remoteTaskId);
      if (inRunning || inPending) {
        return { status: 'pending', message: inRunning ? 'GPU 推理中' : '远端队列等待中' };
      }
      return { status: 'not_found' };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      return { status: 'failed', error: msg, category: timedOut ? 'network' : classifyComfyError(msg) };
    }
  }

  async download(
    ctx: ProviderRuntimeContext,
    spec: ProviderDownloadSpec,
    destPath: string,
  ): Promise<{ sizeBytes: number; sha256: string; contentType: string | null }> {
    const { allowLanHttp } = normalizeEndpoint(ctx);
    return streamDownloadToFile(
      spec.url,
      spec.headers ?? buildComfyHeaders(ctx, ctx.endpoint),
      destPath,
      allowLanHttp,
    );
  }

  async cancel(
    ctx: ProviderRuntimeContext,
    remoteTaskId: string,
  ): Promise<{ canceled: boolean; method: string }> {
    const { baseUrl } = normalizeEndpoint(ctx);
    const headers = buildComfyHeaders(ctx, ctx.endpoint);
    const qRes = await fetchWithTimeout(`${baseUrl}/queue`, { headers }, 8_000);
    if (qRes.ok) {
      const q = (await qRes.json()) as { queue_pending?: unknown[][]; queue_running?: unknown[][] };
      const isPending = (q.queue_pending ?? []).some((item) => item[1] === remoteTaskId);
      if (isPending) {
        const delRes = await fetchWithTimeout(
          `${baseUrl}/queue`,
          {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ delete: [remoteTaskId] }),
          },
          8_000,
        );
        return { canceled: delRes.ok, method: 'queue_delete' };
      }
      if (!(q.queue_running ?? []).some(item => item[1] === remoteTaskId)) {
        return { canceled: false, method: 'not_running' };
      }
    } else {
      return { canceled: false, method: 'queue_unavailable' };
    }
    const intRes = await fetchWithTimeout(
      `${baseUrl}/interrupt`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt_id: remoteTaskId }),
      },
      8_000,
    );
    return { canceled: intRes.ok, method: 'interrupt' };
  }
}

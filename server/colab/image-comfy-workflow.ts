export const DEFAULT_COMFY_IMAGE_WEIGHTS = Object.freeze({
  qwenUnet: 'qwen_image_2.1_turbo_int8_convrot.safetensors',
  qwenClip: 'qwen3vl_8b_int8_convrot.safetensors',
  qwenVae: 'qwen_image_2.1_vae_bf16.safetensors',
  qwenConsistencyLora: 'qwen21_consistency_gh_v1.0.safetensors',
  mossUnet: 'moss_image_sft_int8_convrot.safetensors',
  mossClip: 'qwen3.5_9b_int8_convrot.safetensors',
  mossVae: 'flux2-vae.safetensors',
  mossSftLora: 'kook_moss_sft_guanlan.safetensors',
  seedvr2Unet: 'seedvr2_7b_int8_convrot.safetensors',
  seedvr2Vae: 'seedvr2_ema_vae_fp16.safetensors',
  qwenT2iSigmas: '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0',
  qwenI2iSigmas: '1.0, 0.978453, 0.954180, 0.926626, 0.895080, 0.845148, 0.704534, 0.414568, 0.150000, 0',
  defaultMossNegative:
    'Low quality, poor resolution, blurry, noisy, pixelated, distorted, deformed, warping, structural errors, incorrect proportions, missing limbs, extra limbs, missing fingers, extra fingers, missing toes, extra toes, body deformities, conjoined bodies, inconsistent artistic style, uncoordinated background, extra elements, chaotic background, face cloning, repeated patterns, rendering errors, smooth and flawless skin.',
});

export const TARGET_COMFY_IMAGE_NODES = [
  'UNETLoader',
  'CLIPLoader',
  'VAELoader',
  'LoraLoaderModelOnly',
  'TextEncodeQwenImage21',
  'TextEncodeQwenImage21GH',
  'QwenImage21Cache',
  'EmptyFlux2LatentImage',
  'SkipLayerGuidanceDiTSimple',
  'SeedVR2Preprocess',
  'SeedVR2Conditioning',
  'SeedVR2PostProcessing',
  'ResizeImageMaskNode',
] as const;

const QWEN_IMAGE_ALIASES = new Set([
  'local/qwen-image-2.1',
  'local-qwen-image',
  'local/qwen-image',
  'qwen-image-2.1',
  'qwen-image-2.1-local',
]);

const MOSS_IMAGE_ALIASES = new Set([
  'local/moss-image',
  'local-moss-image',
  'local/moss',
  'moss-image',
  'moss-image-local',
]);

const COMFY_IMAGE_CACHE_TTL_MS = 120_000;
const comfyImageObjectInfoCache = new Map<string, { objectInfo: Record<string, unknown>; expiresAt: number }>();

export function clearComfyImageObjectInfoCacheForTests(): void {
  comfyImageObjectInfoCache.clear();
}

export function isQwenImage21Model(model: string): boolean {
  return QWEN_IMAGE_ALIASES.has(model.trim().toLowerCase());
}

export function isMossImageModel(model: string): boolean {
  return MOSS_IMAGE_ALIASES.has(model.trim().toLowerCase());
}

export function isComfyImageModel(model: string): boolean {
  const key = model.trim().toLowerCase();
  return QWEN_IMAGE_ALIASES.has(key) || MOSS_IMAGE_ALIASES.has(key);
}

function roundTo32(value: number): number {
  return Math.max(512, Math.round(value / 32) * 32);
}

function dimensionsForArea(aspectRatio: string | undefined, targetPixels: number): { width: number; height: number } {
  const ratio = aspectRatio?.trim() || '16:9';
  let wRatio = 16;
  let hRatio = 9;
  switch (ratio) {
    case '1:1':
      wRatio = 1;
      hRatio = 1;
      break;
    case '9:16':
      wRatio = 9;
      hRatio = 16;
      break;
    case '4:3':
      wRatio = 4;
      hRatio = 3;
      break;
    case '3:4':
      wRatio = 3;
      hRatio = 4;
      break;
    case '16:9':
    default:
      wRatio = 16;
      hRatio = 9;
      break;
  }
  const scale = Math.sqrt(targetPixels / (wRatio * hRatio));
  return {
    width: roundTo32(wRatio * scale),
    height: roundTo32(hRatio * scale),
  };
}

export function computeComfyImageDimensions(
  aspectRatio?: string,
  resolution?: string,
): { width: number; height: number; wantsUpscale4k: boolean } {
  const res = (resolution ?? '1K').trim().toLowerCase();
  const ratio = aspectRatio?.trim() || '16:9';

  if (res === '3k' || res === '4k') {
    const base = computeComfyImageDimensions(ratio, '1K');
    return { width: base.width, height: base.height, wantsUpscale4k: true };
  }

  if (res === '2k') {
    switch (ratio) {
      case '1:1': return { width: 1440, height: 1440, wantsUpscale4k: false };
      case '9:16': return { width: 1088, height: 1920, wantsUpscale4k: false };
      case '4:3': return { width: 1664, height: 1248, wantsUpscale4k: false };
      case '3:4': return { width: 1248, height: 1664, wantsUpscale4k: false };
      case '16:9':
      default:
        return { width: 1920, height: 1088, wantsUpscale4k: false };
    }
  }

  if (res === '1.5k') {
    const dims = dimensionsForArea(ratio, 1_500_000);
    return { ...dims, wantsUpscale4k: false };
  }

  if (res === '480p' || res === '720p' || res === '1080p') {
    const shortSide = res === '480p' ? 512 : res === '1080p' ? 1088 : 736;
    switch (ratio) {
      case '1:1': return { width: roundTo32(shortSide), height: roundTo32(shortSide), wantsUpscale4k: false };
      case '9:16': return { width: roundTo32(shortSide), height: roundTo32((shortSide * 16) / 9), wantsUpscale4k: false };
      case '4:3': return { width: roundTo32((shortSide * 4) / 3), height: roundTo32(shortSide), wantsUpscale4k: false };
      case '3:4': return { width: roundTo32(shortSide), height: roundTo32((shortSide * 4) / 3), wantsUpscale4k: false };
      case '16:9':
      default:
        return { width: roundTo32((shortSide * 16) / 9), height: roundTo32(shortSide), wantsUpscale4k: false };
    }
  }

  // Default 1K presets (exact multiples of 32 tuned for MOSS & Qwen-Image-2.1)
  switch (ratio) {
    case '1:1': return { width: 1024, height: 1024, wantsUpscale4k: false };
    case '9:16': return { width: 768, height: 1344, wantsUpscale4k: false };
    case '4:3': return { width: 1184, height: 896, wantsUpscale4k: false };
    case '3:4': return { width: 896, height: 1184, wantsUpscale4k: false };
    case '16:9':
    default:
      return { width: 1344, height: 768, wantsUpscale4k: false };
  }
}

function buildProbeSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

function hasAnyImageNodes(objectInfo: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(objectInfo, 'TextEncodeQwenImage21') ||
    Object.hasOwn(objectInfo, 'EmptyFlux2LatentImage') ||
    Object.hasOwn(objectInfo, 'SeedVR2Preprocess')
  );
}

export async function fetchComfyImageObjectInfo(opts: {
  baseUrl: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  fetcher: (url: string, init: RequestInit) => Promise<Response>;
  targetedTimeoutMs?: number;
  fullTimeoutMs?: number;
  cacheTtlMs?: number;
}): Promise<{ objectInfo: Record<string, unknown> | null; probeError?: string }> {
  const key = opts.baseUrl.replace(/\/+$/, '');
  const ttl = opts.cacheTtlMs ?? COMFY_IMAGE_CACHE_TTL_MS;
  const cached = comfyImageObjectInfoCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return { objectInfo: cached.objectInfo };
  }

  const targeted: Record<string, unknown> = {};
  const targetedErrors: string[] = [];
  const targetedTimeoutMs = opts.targetedTimeoutMs ?? 12_000;
  await Promise.all(
    TARGET_COMFY_IMAGE_NODES.map(async (node) => {
      try {
        const res = await opts.fetcher(`${key}/object_info/${node}`, {
          method: 'GET',
          headers: opts.headers,
          signal: buildProbeSignal(opts.signal, targetedTimeoutMs),
        });
        if (!res.ok) return;
        const json = await res.json();
        if (json && typeof json === 'object' && !Array.isArray(json)) {
          Object.assign(targeted, json);
        }
      } catch (err) {
        if (opts.signal?.aborted) throw err;
        targetedErrors.push(err instanceof Error ? err.message : String(err));
      }
    }),
  );
  if (hasAnyImageNodes(targeted)) {
    if (ttl > 0) comfyImageObjectInfoCache.set(key, { objectInfo: targeted, expiresAt: Date.now() + ttl });
    return { objectInfo: targeted };
  }

  let lastError: string | undefined;
  const fullTimeoutMs = opts.fullTimeoutMs ?? 15_000;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await opts.fetcher(`${key}/object_info`, {
        method: 'GET',
        headers: opts.headers,
        signal: buildProbeSignal(opts.signal, fullTimeoutMs),
      });
      if (res.ok) {
        const json = await res.json();
        if (json && typeof json === 'object' && !Array.isArray(json)) {
          const info = json as Record<string, unknown>;
          if (ttl > 0 && Object.keys(info).length > 0) {
            comfyImageObjectInfoCache.set(key, { objectInfo: info, expiresAt: Date.now() + ttl });
          }
          return { objectInfo: info };
        }
        lastError = 'Invalid JSON response from /object_info';
      } else if (res.status === 404 || res.status === 405) {
        return { objectInfo: null };
      } else {
        lastError = `HTTP ${res.status}`;
      }
    } catch (err) {
      if (opts.signal?.aborted) throw err;
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  return { objectInfo: null, probeError: lastError ?? targetedErrors[0] };
}

function readInputSpec(
  objectInfo: Record<string, unknown>,
  nodeName: string,
  inputName: string,
): unknown[] | null {
  const node = objectInfo[nodeName];
  if (!node || typeof node !== 'object') return null;
  const input = (node as Record<string, unknown>).input;
  if (!input || typeof input !== 'object') return null;
  const inputRec = input as Record<string, unknown>;
  for (const sectionName of ['required', 'optional'] as const) {
    const section = inputRec[sectionName];
    if (!section || typeof section !== 'object') continue;
    const spec = (section as Record<string, unknown>)[inputName];
    if (Array.isArray(spec)) return spec;
  }
  return null;
}

function readComboOptions(
  objectInfo: Record<string, unknown>,
  nodeName: string,
  inputName: string,
): string[] {
  const spec = readInputSpec(objectInfo, nodeName, inputName);
  if (!spec) return [];
  if (Array.isArray(spec[0])) return spec[0].filter((entry): entry is string => typeof entry === 'string');
  if (spec[0] === 'COMBO' && spec[1] && typeof spec[1] === 'object') {
    const opts = (spec[1] as { options?: unknown }).options;
    if (Array.isArray(opts)) return opts.filter((entry): entry is string => typeof entry === 'string');
  }
  return [];
}

function readComboDefault(
  objectInfo: Record<string, unknown>,
  nodeName: string,
  inputName: string,
): string {
  const spec = readInputSpec(objectInfo, nodeName, inputName);
  if (spec && spec[1] && typeof spec[1] === 'object') {
    const dflt = (spec[1] as { default?: unknown }).default;
    if (typeof dflt === 'string' && dflt.length > 0) return dflt;
  }
  const options = readComboOptions(objectInfo, nodeName, inputName);
  return options[0] ?? '';
}

function findMatchingOption(
  options: readonly string[],
  preferred: readonly string[],
  fallbackRegex: RegExp,
): string | null {
  for (const candidate of preferred) {
    if (options.includes(candidate)) return candidate;
  }
  return options.find((item) => fallbackRegex.test(item)) ?? null;
}

function hasSeedVR2Support(objectInfo: Record<string, unknown>): {
  unet: string;
  vae: string;
} | null {
  const requiredNodes = [
    'SeedVR2Preprocess',
    'SeedVR2Conditioning',
    'SeedVR2PostProcessing',
    'ResizeImageMaskNode',
  ];
  if (!requiredNodes.every((name) => Object.hasOwn(objectInfo, name))) return null;
  const unets = readComboOptions(objectInfo, 'UNETLoader', 'unet_name');
  const vaes = readComboOptions(objectInfo, 'VAELoader', 'vae_name');
  const unet = findMatchingOption(unets, [DEFAULT_COMFY_IMAGE_WEIGHTS.seedvr2Unet], /seedvr2/i);
  const vae = findMatchingOption(vaes, [DEFAULT_COMFY_IMAGE_WEIGHTS.seedvr2Vae], /seedvr2.*vae|ema_vae/i);
  if (!unet || !vae) return null;
  return { unet, vae };
}

function chainSeedVR2Upscale(
  wf: Record<string, unknown>,
  sourceImageRef: [string, number],
  seedvr2: { unet: string; vae: string },
  allocId: () => string,
): [string, number] {
  const unetId = allocId();
  const vaeId = allocId();
  const resizeId = allocId();
  const preprocessId = allocId();
  const encodeId = allocId();
  const condId = allocId();
  const sampleId = allocId();
  const decodeId = allocId();
  const postId = allocId();

  wf[unetId] = {
    class_type: 'UNETLoader',
    inputs: { unet_name: seedvr2.unet, weight_dtype: 'default' },
  };
  wf[vaeId] = {
    class_type: 'VAELoader',
    inputs: { vae_name: seedvr2.vae },
  };
  wf[resizeId] = {
    class_type: 'ResizeImageMaskNode',
    inputs: {
      input: sourceImageRef,
      resize_type: 'scale by multiplier',
      'resize_type.multiplier': 2.0,
      scale_method: 'lanczos',
    },
  };
  wf[preprocessId] = {
    class_type: 'SeedVR2Preprocess',
    inputs: { resized_images: [resizeId, 0] },
  };
  wf[encodeId] = {
    class_type: 'VAEEncodeTiled',
    inputs: {
      pixels: [preprocessId, 0],
      vae: [vaeId, 0],
      tile_size: 512,
      overlap: 128,
      temporal_size: 4096,
      temporal_overlap: 8,
    },
  };
  wf[condId] = {
    class_type: 'SeedVR2Conditioning',
    inputs: {
      model: [unetId, 0],
      vae_conditioning: [encodeId, 0],
    },
  };
  wf[sampleId] = {
    class_type: 'KSampler',
    inputs: {
      model: [unetId, 0],
      seed: 9527,
      steps: 1,
      cfg: 1.0,
      sampler_name: 'euler',
      scheduler: 'simple',
      positive: [condId, 0],
      negative: [condId, 1],
      latent_image: [encodeId, 0],
      denoise: 1.0,
    },
  };
  wf[decodeId] = {
    class_type: 'VAEDecodeTiled',
    inputs: {
      samples: [sampleId, 0],
      vae: [vaeId, 0],
      tile_size: 512,
      overlap: 128,
      temporal_size: 4096,
      temporal_overlap: 8,
    },
  };
  wf[postId] = {
    class_type: 'SeedVR2PostProcessing',
    inputs: {
      images: [decodeId, 0],
      original_resized_images: [resizeId, 0],
      color_correction_method: 'wavelet',
    },
  };
  return [postId, 0];
}

export interface NativeComfyImageWorkflowOptions {
  model: string;
  prompt: string;
  negativePrompt?: string;
  aspectRatio?: string;
  resolution?: string;
  seed: number;
  mode?: string;
  refImageNames: string[];
}

export function tryBuildNativeComfyImageWorkflow(
  objectInfo: Record<string, unknown> | null,
  opts: NativeComfyImageWorkflowOptions,
): Record<string, unknown> | null {
  if (!objectInfo || typeof objectInfo !== 'object') return null;

  const isExplicitQwen = isQwenImage21Model(opts.model);
  const isExplicitMoss = isMossImageModel(opts.model);
  const isExplicitComfy = isExplicitQwen || isExplicitMoss;
  const modeLower = (opts.mode ?? '').trim().toLowerCase();

  let seq = 1;
  const allocId = () => String(seq++);
  const wf: Record<string, unknown> = {};

  // Branch A: Standalone SeedVR2 2x upscale
  if (modeLower === 'upscale' && opts.refImageNames.length >= 1) {
    const seedvr2 = hasSeedVR2Support(objectInfo);
    if (!seedvr2) {
      throw new Error(
        'SeedVR2 7B upscaler nodes or weights are missing on ComfyUI. Deploy the image-dual or all-in-one Colab preset first.',
      );
    }
    const loadId = allocId();
    wf[loadId] = { class_type: 'LoadImage', inputs: { image: opts.refImageNames[0] } };
    const upscaledRef = chainSeedVR2Upscale(wf, [loadId, 0], seedvr2, allocId);
    const saveId = allocId();
    wf[saveId] = {
      class_type: 'SaveImage',
      inputs: { images: upscaledRef, filename_prefix: 'opentv_seedvr2_upscale' },
    };
    return wf;
  }

  const unets = readComboOptions(objectInfo, 'UNETLoader', 'unet_name');
  const clips = readComboOptions(objectInfo, 'CLIPLoader', 'clip_name');
  const vaes = readComboOptions(objectInfo, 'VAELoader', 'vae_name');
  const loras = readComboOptions(objectInfo, 'LoraLoaderModelOnly', 'lora_name');
  const seedvr2 = hasSeedVR2Support(objectInfo);

  const dims = computeComfyImageDimensions(opts.aspectRatio, opts.resolution);
  const effectiveDims =
    dims.wantsUpscale4k && !seedvr2
      ? computeComfyImageDimensions(opts.aspectRatio, '2K')
      : dims;
  const shouldUpscale4k = dims.wantsUpscale4k && Boolean(seedvr2);

  // Branch B: MOSS-Image SFT
  if (isExplicitMoss) {
    const missing: string[] = [];
    if (!Object.hasOwn(objectInfo, 'EmptyFlux2LatentImage')) missing.push('EmptyFlux2LatentImage node');
    const unet = findMatchingOption(unets, [DEFAULT_COMFY_IMAGE_WEIGHTS.mossUnet], /moss[_-]?image/i);
    if (!unet) missing.push(DEFAULT_COMFY_IMAGE_WEIGHTS.mossUnet);
    const clip = findMatchingOption(clips, [DEFAULT_COMFY_IMAGE_WEIGHTS.mossClip], /qwen3\.?5[_-]?9b/i);
    if (!clip) missing.push(DEFAULT_COMFY_IMAGE_WEIGHTS.mossClip);
    const vae = findMatchingOption(vaes, [DEFAULT_COMFY_IMAGE_WEIGHTS.mossVae], /flux2[_-]?vae/i);
    if (!vae) missing.push(DEFAULT_COMFY_IMAGE_WEIGHTS.mossVae);
    if (missing.length > 0) {
      throw new Error(
        `MOSS-Image requires missing ComfyUI components (${missing.join(', ')}). Deploy the image-dual or all-in-one Colab preset first.`,
      );
    }

    const unetId = allocId();
    wf[unetId] = { class_type: 'UNETLoader', inputs: { unet_name: unet, weight_dtype: 'default' } };
    let modelRef: [string, number] = [unetId, 0];

    const mossLora = findMatchingOption(loras, [DEFAULT_COMFY_IMAGE_WEIGHTS.mossSftLora], /kook.*moss.*sft/i);
    if (mossLora) {
      const loraId = allocId();
      wf[loraId] = {
        class_type: 'LoraLoaderModelOnly',
        inputs: { model: modelRef, lora_name: mossLora, strength_model: 0.9 },
      };
      modelRef = [loraId, 0];
    }

    if (Object.hasOwn(objectInfo, 'SkipLayerGuidanceDiTSimple')) {
      const slgId = allocId();
      wf[slgId] = {
        class_type: 'SkipLayerGuidanceDiTSimple',
        inputs: {
          model: modelRef,
          double_layers: '',
          single_layers: '22',
          start_percent: 0.0,
          end_percent: 0.5,
        },
      };
      modelRef = [slgId, 0];
    }

    const clipId = allocId();
    wf[clipId] = {
      class_type: 'CLIPLoader',
      inputs: { clip_name: clip, type: 'moss_image', device: 'default' },
    };
    const vaeId = allocId();
    wf[vaeId] = { class_type: 'VAELoader', inputs: { vae_name: vae } };

    const posId = allocId();
    wf[posId] = { class_type: 'CLIPTextEncode', inputs: { text: opts.prompt, clip: [clipId, 0] } };
    const negId = allocId();
    wf[negId] = {
      class_type: 'CLIPTextEncode',
      inputs: {
        text: opts.negativePrompt?.trim() || DEFAULT_COMFY_IMAGE_WEIGHTS.defaultMossNegative,
        clip: [clipId, 0],
      },
    };
    const latentId = allocId();
    wf[latentId] = {
      class_type: 'EmptyFlux2LatentImage',
      inputs: { width: effectiveDims.width, height: effectiveDims.height, batch_size: 1 },
    };
    const sampleId = allocId();
    wf[sampleId] = {
      class_type: 'KSampler',
      inputs: {
        model: modelRef,
        seed: opts.seed,
        steps: 30,
        cfg: 3.5,
        sampler_name: 'er_sde',
        scheduler: 'simple',
        positive: [posId, 0],
        negative: [negId, 0],
        latent_image: [latentId, 0],
        denoise: 1.0,
      },
    };
    const decodeId = allocId();
    wf[decodeId] = { class_type: 'VAEDecode', inputs: { samples: [sampleId, 0], vae: [vaeId, 0] } };
    let outRef: [string, number] = [decodeId, 0];
    if (shouldUpscale4k && seedvr2) {
      outRef = chainSeedVR2Upscale(wf, outRef, seedvr2, allocId);
    }
    const saveId = allocId();
    wf[saveId] = { class_type: 'SaveImage', inputs: { images: outRef, filename_prefix: 'opentv_moss_img' } };
    return wf;
  }

  // Branch C: Qwen-Image-2.1 (explicit, or fallback for local/minimax-h3-image when Qwen weights exist)
  const qwenUnet = findMatchingOption(unets, [DEFAULT_COMFY_IMAGE_WEIGHTS.qwenUnet], /qwen[_-]?image[_-]?2\.?1/i);
  const qwenClip = findMatchingOption(clips, [DEFAULT_COMFY_IMAGE_WEIGHTS.qwenClip], /qwen3vl[_-]?8b/i);
  const qwenVae = findMatchingOption(vaes, [DEFAULT_COMFY_IMAGE_WEIGHTS.qwenVae], /qwen[_-]?image[_-]?2\.?1.*vae/i);
  const hasQwenEncode =
    Object.hasOwn(objectInfo, 'TextEncodeQwenImage21') || Object.hasOwn(objectInfo, 'TextEncodeQwenImage21GH');

  if (!isExplicitComfy && (!hasQwenEncode || !qwenUnet || !qwenClip || !qwenVae)) {
    return null;
  }

  const missing: string[] = [];
  if (!hasQwenEncode) missing.push('TextEncodeQwenImage21 node');
  if (!qwenUnet) missing.push(DEFAULT_COMFY_IMAGE_WEIGHTS.qwenUnet);
  if (!qwenClip) missing.push(DEFAULT_COMFY_IMAGE_WEIGHTS.qwenClip);
  if (!qwenVae) missing.push(DEFAULT_COMFY_IMAGE_WEIGHTS.qwenVae);
  if (missing.length > 0) {
    throw new Error(
      `Qwen-Image-2.1 requires missing ComfyUI components (${missing.join(', ')}). Deploy the image-dual or all-in-one Colab preset first.`,
    );
  }

  const unetId = allocId();
  wf[unetId] = { class_type: 'UNETLoader', inputs: { unet_name: qwenUnet, weight_dtype: 'default' } };
  let modelRef: [string, number] = [unetId, 0];

  if (Object.hasOwn(objectInfo, 'QwenImage21Cache')) {
    const cacheId = allocId();
    wf[cacheId] = {
      class_type: 'QwenImage21Cache',
      inputs: { model: modelRef, device: 'auto', dtype: 'default' },
    };
    modelRef = [cacheId, 0];
  }

  const clipId = allocId();
  wf[clipId] = {
    class_type: 'CLIPLoader',
    inputs: { clip_name: qwenClip, type: 'qwen_image', device: 'default' },
  };
  const vaeId = allocId();
  wf[vaeId] = { class_type: 'VAELoader', inputs: { vae_name: qwenVae } };

  const isTurbo = /turbo/i.test(qwenUnet!);
  const refs = opts.refImageNames.slice(0, 10);
  const hasRefs = refs.length > 0;
  let encodeId: string;
  let latentRef: [string, number];

  if (hasRefs) {
    const consistencyLora = findMatchingOption(
      loras,
      [DEFAULT_COMFY_IMAGE_WEIGHTS.qwenConsistencyLora],
      /qwen.*2\.?1.*(consistency|gh_v1)/i,
    );
    if (consistencyLora) {
      const loraId = allocId();
      wf[loraId] = {
        class_type: 'LoraLoaderModelOnly',
        inputs: { model: modelRef, lora_name: consistencyLora, strength_model: 0.5 },
      };
      modelRef = [loraId, 0];
    }

    const refNodeRefs: Array<[string, number]> = refs.map((filename) => {
      const loadId = allocId();
      wf[loadId] = { class_type: 'LoadImage', inputs: { image: filename } };
      return [loadId, 0];
    });

    encodeId = allocId();
    if (Object.hasOwn(objectInfo, 'TextEncodeQwenImage21GH')) {
      const inputs: Record<string, unknown> = {
        clip: [clipId, 0],
        vae: [vaeId, 0],
        prompt: opts.prompt,
        negative_prompt: opts.negativePrompt ?? '',
        latent_width: effectiveDims.width,
        latent_height: effectiveDims.height,
        mode: readComboDefault(objectInfo, 'TextEncodeQwenImage21GH', 'mode'),
        ref_image_size: readComboDefault(objectInfo, 'TextEncodeQwenImage21GH', 'ref_image_size'),
      };
      refNodeRefs.forEach((ref, idx) => {
        inputs[`image_${String(idx + 1).padStart(2, '0')}`] = ref;
      });
      wf[encodeId] = { class_type: 'TextEncodeQwenImage21GH', inputs };
    } else {
      const resolution = Math.max(512, roundTo32(Math.sqrt(effectiveDims.width * effectiveDims.height)));
      const inputs: Record<string, unknown> = {
        clip: [clipId, 0],
        vae: [vaeId, 0],
        prompt: opts.prompt,
        negative_prompt: opts.negativePrompt ?? '',
        resolution,
      };
      refNodeRefs.forEach((ref, idx) => {
        inputs[`images.image_${idx + 1}`] = ref;
      });
      wf[encodeId] = { class_type: 'TextEncodeQwenImage21', inputs };
    }
    latentRef = [encodeId, 2];
  } else {
    encodeId = allocId();
    wf[encodeId] = {
      class_type: 'TextEncodeQwenImage21',
      inputs: {
        clip: [clipId, 0],
        vae: [vaeId, 0],
        prompt: opts.prompt,
        negative_prompt: opts.negativePrompt ?? '',
        resolution: 0,
      },
    };
    const latentId = allocId();
    wf[latentId] = {
      class_type: 'EmptyLatentImage',
      inputs: { width: effectiveDims.width, height: effectiveDims.height, batch_size: 1 },
    };
    latentRef = [latentId, 0];
  }

  const noiseId = allocId();
  wf[noiseId] = { class_type: 'RandomNoise', inputs: { noise_seed: opts.seed } };
  const guiderId = allocId();
  wf[guiderId] = {
    class_type: 'CFGGuider',
    inputs: {
      model: modelRef,
      positive: [encodeId, 0],
      negative: [encodeId, 1],
      cfg: isTurbo ? 1.0 : 3.5,
    },
  };
  const samplerId = allocId();
  wf[samplerId] = {
    class_type: 'KSamplerSelect',
    inputs: { sampler_name: hasRefs ? 'euler_ancestral' : 'euler' },
  };
  const sigmasId = allocId();
  wf[sigmasId] = isTurbo
    ? {
        class_type: 'ManualSigmas',
        inputs: {
          sigmas: hasRefs ? DEFAULT_COMFY_IMAGE_WEIGHTS.qwenI2iSigmas : DEFAULT_COMFY_IMAGE_WEIGHTS.qwenT2iSigmas,
        },
      }
    : {
        class_type: 'BasicScheduler',
        inputs: { model: modelRef, scheduler: 'simple', steps: 24, denoise: 1.0 },
      };
  const customSampleId = allocId();
  wf[customSampleId] = {
    class_type: 'SamplerCustomAdvanced',
    inputs: {
      noise: [noiseId, 0],
      guider: [guiderId, 0],
      sampler: [samplerId, 0],
      sigmas: [sigmasId, 0],
      latent_image: latentRef,
    },
  };
  const decodeId = allocId();
  wf[decodeId] = {
    class_type: 'VAEDecode',
    inputs: { samples: [customSampleId, 0], vae: [vaeId, 0] },
  };
  let outRef: [string, number] = [decodeId, 0];
  if (shouldUpscale4k && seedvr2) {
    outRef = chainSeedVR2Upscale(wf, outRef, seedvr2, allocId);
  }
  const saveId = allocId();
  wf[saveId] = {
    class_type: 'SaveImage',
    inputs: { images: outRef, filename_prefix: 'opentv_qwen21_img' },
  };
  return wf;
}

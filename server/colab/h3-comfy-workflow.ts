export const DEFAULT_COMFY_H3_WEIGHTS = Object.freeze({
  fl2vaUnet: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
  ref2vaUnet: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
  hybridUnet: 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
  singularityV3Unet: 'Minimax-h3_Singularity_ref2va_v3_pruned_int8.safetensors',
  fl2vaLora8Step: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',
  ref2vaLora8Step: 'minimax_h3_ref2v_turbo_8step_v1.1_768p_comfyui_bf16.safetensors',
  ref2vaLora4Step: 'minimax_h3_ref2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors',
  dmadLora: 'minimax_h3_dmad_full_dareties_v4_step600_comfy_fro.safetensors',
  selfLiftUpscaler: 'h3_upscaler_lms_v0.1.safetensors',
  clipName: 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors',
  videoVae: 'minimax_h3_video_vae_int8_convrot.safetensors',
  audioVae: 'minimax_h3_audio_vae_fp32.safetensors',
});

export const TARGET_COMFY_H3_NODES = [
  'MiniMaxH3ReferenceToVideo',
  'MiniMaxH3ImageToVideo',
  'MiniMaxH3AddGuide',
  'SelfLiftH3Sampler',
  'BlockSparseAttention',
  'MiniMaxH3SigmaShift',
  'ConditioningZeroOut',
  'CreateVideo',
  'SaveVideo',
  'LoadAudio',
  'LoadVideo',
  'GetVideoComponents',
  'UNETLoader',
  'LoraLoaderModelOnly',
  'CLIPLoader',
  'VAELoader',
] as const;

const COMFY_OBJECT_INFO_CACHE_TTL_MS = 120_000;
const comfyObjectInfoCache = new Map<string, { objectInfo: Record<string, unknown>; expiresAt: number }>();

export function clearComfyObjectInfoCacheForTests(): void {
  comfyObjectInfoCache.clear();
}

function hasNativeComfyH3Nodes(objectInfo: Record<string, unknown>): boolean {
  return (
    Object.hasOwn(objectInfo, 'CreateVideo') &&
    Object.hasOwn(objectInfo, 'SaveVideo') &&
    (Object.hasOwn(objectInfo, 'MiniMaxH3ReferenceToVideo') || Object.hasOwn(objectInfo, 'MiniMaxH3ImageToVideo'))
  );
}

function buildProbeSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

export async function fetchComfyH3ObjectInfo(opts: {
  baseUrl: string;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  fetcher: (url: string, init: RequestInit) => Promise<Response>;
  targetedTimeoutMs?: number;
  fullTimeoutMs?: number;
  cacheTtlMs?: number;
}): Promise<{ objectInfo: Record<string, unknown> | null; probeError?: string }> {
  const key = opts.baseUrl.replace(/\/+$/, '');
  const ttl = opts.cacheTtlMs ?? COMFY_OBJECT_INFO_CACHE_TTL_MS;
  const cached = comfyObjectInfoCache.get(key);
  if (cached && Date.now() < cached.expiresAt) {
    return { objectInfo: cached.objectInfo };
  }

  const targeted: Record<string, unknown> = {};
  const targetedErrors: string[] = [];
  const targetedTimeoutMs = opts.targetedTimeoutMs ?? 12_000;
  await Promise.all(
    TARGET_COMFY_H3_NODES.map(async (node) => {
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
  if (hasNativeComfyH3Nodes(targeted)) {
    if (ttl > 0) comfyObjectInfoCache.set(key, { objectInfo: targeted, expiresAt: Date.now() + ttl });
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
            comfyObjectInfoCache.set(key, { objectInfo: info, expiresAt: Date.now() + ttl });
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

export interface NativeComfyH3WorkflowOptions {
  model: string;
  prompt: string;
  width: number;
  height: number;
  frames: number;
  fps: number;
  seed: number;
  firstFrameName?: string;
  lastFrameName?: string;
  refImageNames: string[];
  refAudioNames?: string[];
  refVideoNames?: string[];
  mode?: string;
  steps?: number;
  pipeline?: 'auto' | 'yz-ultimate' | 'standard';
}

function readComboOptions(
  objectInfo: Record<string, unknown>,
  nodeName: string,
  inputName: string,
): string[] {
  const node = objectInfo[nodeName];
  if (!node || typeof node !== 'object') return [];
  const input = (node as Record<string, unknown>).input;
  if (!input || typeof input !== 'object') return [];
  const required = (input as Record<string, unknown>).required;
  if (!required || typeof required !== 'object') return [];
  const spec = (required as Record<string, unknown>)[inputName];
  if (!Array.isArray(spec)) return [];
  if (Array.isArray(spec[0])) return spec[0].filter((entry): entry is string => typeof entry === 'string');
  if (spec[0] === 'COMBO' && spec[1] && typeof spec[1] === 'object') {
    const opts = (spec[1] as { options?: unknown }).options;
    if (Array.isArray(opts)) return opts.filter((entry): entry is string => typeof entry === 'string');
  }
  return [];
}

function pickExactOrMatch(
  options: readonly string[],
  preferred: readonly string[],
  fallbackRegex: RegExp,
  defaultName: string,
): { name: string; matched: boolean } {
  if (options.length === 0) return { name: defaultName, matched: true };
  for (const candidate of preferred) {
    if (options.includes(candidate)) return { name: candidate, matched: true };
  }
  const fuzzy = options.find((item) => fallbackRegex.test(item));
  if (fuzzy) return { name: fuzzy, matched: true };
  return { name: defaultName, matched: false };
}

function normalizeH3Dimensions(width: number, height: number, frames: number, use768pGrid = false) {
  const shortSide = Math.min(width, height);
  let normW = Math.max(256, Math.ceil(width / 32) * 32);
  let normH = Math.max(256, Math.ceil(height / 32) * 32);
  if (use768pGrid && shortSide >= 700 && shortSide <= 768) {
    const scale = 768 / shortSide;
    normW = Math.max(256, Math.round((width * scale) / 64) * 64);
    normH = Math.max(256, Math.round((height * scale) / 64) * 64);
  }
  const safeFrames = Number.isFinite(frames) && frames > 0 ? frames : 124;
  const length = Math.min(3600, Math.max(5, 5 + 17 * Math.ceil((safeFrames - 5) / 17)));
  return { width: normW, height: normH, length, fps: 24 };
}

function hasExactOrRegex(options: readonly string[], exact: string, pattern: RegExp): boolean {
  return options.length === 0 || options.includes(exact) || options.some((item) => pattern.test(item));
}

export function tryBuildNativeComfyH3Workflow(
  objectInfo: Record<string, unknown> | null,
  opts: NativeComfyH3WorkflowOptions,
): Record<string, unknown> | null {
  if (!objectInfo || typeof objectInfo !== 'object') return null;
  const hasCreateVideo = Object.hasOwn(objectInfo, 'CreateVideo');
  const hasSaveVideo = Object.hasOwn(objectInfo, 'SaveVideo');
  const hasI2v = Object.hasOwn(objectInfo, 'MiniMaxH3ImageToVideo');
  const hasRef2v = Object.hasOwn(objectInfo, 'MiniMaxH3ReferenceToVideo');
  if (!hasCreateVideo || !hasSaveVideo || (!hasI2v && !hasRef2v)) {
    return null;
  }

  const unets = readComboOptions(objectInfo, 'UNETLoader', 'unet_name');
  const loras = readComboOptions(objectInfo, 'LoraLoaderModelOnly', 'lora_name');
  const clips = readComboOptions(objectInfo, 'CLIPLoader', 'clip_name');
  const vaes = readComboOptions(objectInfo, 'VAELoader', 'vae_name');

  const hasDedicatedFl2vaUnet = unets.some((u) => /fl2va/i.test(u) && !/hybrid/i.test(u));
  const hasDedicatedRef2vaUnet = unets.some((u) => /ref2va/i.test(u) && !/hybrid/i.test(u) && !/singularity/i.test(u));
  const hasFl2vaUnet = hasExactOrRegex(unets, DEFAULT_COMFY_H3_WEIGHTS.fl2vaUnet, /fl2va/i);
  const hasRef2vaUnet = hasExactOrRegex(unets, DEFAULT_COMFY_H3_WEIGHTS.ref2vaUnet, /ref2va/i);
  const modelLower = opts.model.toLowerCase();
  const modeNorm = (opts.mode ?? '').trim().toLowerCase();
  const hasRefMedia =
    opts.refImageNames.length > 0 || (opts.refAudioNames?.length ?? 0) > 0 || (opts.refVideoNames?.length ?? 0) > 0;
  const wantsI2vOnly =
    hasI2v &&
    !hasRefMedia &&
    (modeNorm === 'text-to-video' || modeNorm === 'image-to-video' || modeNorm === 'first-last-frame');
  const wantsRef2v =
    !wantsI2vOnly &&
    (modelLower.includes('ref2va') ||
      modeNorm === 'reference-to-video' ||
      hasRefMedia ||
      (!hasFl2vaUnet && hasRef2vaUnet) ||
      !hasI2v);
  const useRef2v = hasRef2v && wantsRef2v;

  const clipPick = pickExactOrMatch(
    clips,
    [DEFAULT_COMFY_H3_WEIGHTS.clipName],
    /qwen3vl.*minimax.*h3/i,
    DEFAULT_COMFY_H3_WEIGHTS.clipName,
  );
  const videoVaePick = pickExactOrMatch(
    vaes,
    [DEFAULT_COMFY_H3_WEIGHTS.videoVae],
    /minimax.*h3.*video.*vae/i,
    DEFAULT_COMFY_H3_WEIGHTS.videoVae,
  );
  const audioVaePick = pickExactOrMatch(
    vaes,
    [DEFAULT_COMFY_H3_WEIGHTS.audioVae],
    /minimax.*h3.*audio.*vae/i,
    DEFAULT_COMFY_H3_WEIGHTS.audioVae,
  );
  const hasHybridUnet =
    unets.length > 0 &&
    (unets.includes(DEFAULT_COMFY_H3_WEIGHTS.hybridUnet) ||
      unets.some((u) => /minimax.*h3.*hybrid/i.test(u)));
  const hasSingularityUnet =
    unets.length > 0 &&
    (unets.includes(DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet) ||
      unets.some((u) => /singularity/i.test(u)));
  const isSingularityModel = modelLower.includes('singularity');
  if (isSingularityModel && unets.length > 0 && !hasSingularityUnet) {
    throw new Error(
      `Singularity V3 model requires missing ComfyUI weight (${DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet}). Re-run Colab deploy (YZ Ultimate or All-in-One) or place it in models/diffusion_models/.`,
    );
  }
  const hasDmadLora =
    loras.length > 0 &&
    (loras.includes(DEFAULT_COMFY_H3_WEIGHTS.dmadLora) ||
      loras.some((l) => /minimax.*h3.*dmad/i.test(l)));
  const upscalers = readComboOptions(objectInfo, 'SelfLiftH3Sampler', 'upscaler_model');
  const hasSelfLiftNode =
    Object.hasOwn(objectInfo, 'SelfLiftH3Sampler') && Object.hasOwn(objectInfo, 'ConditioningZeroOut');
  const hasH3Upscaler = upscalers.some((u) => u !== 'none' && /h3/i.test(u));
  const allowYz = opts.pipeline !== 'standard' && opts.steps !== 4;
  const isHybridModel = modelLower.includes('hybrid') || modelLower.includes('yz');
  const useSingularity =
    isSingularityModel ||
    (!isHybridModel &&
      allowYz &&
      hasSingularityUnet &&
      !hasHybridUnet &&
      !hasDedicatedFl2vaUnet &&
      !hasDedicatedRef2vaUnet);
  const useHybrid =
    !useSingularity &&
    allowYz &&
    hasHybridUnet &&
    (isHybridModel || useRef2v || !hasDedicatedFl2vaUnet || hasSelfLiftNode || opts.pipeline === 'yz-ultimate');
  const useYzUnet = useSingularity || useHybrid;
  const useDmad =
    allowYz &&
    hasDmadLora &&
    (useYzUnet ||
      hasSelfLiftNode ||
      (!hasDedicatedFl2vaUnet && !hasDedicatedRef2vaUnet) ||
      opts.pipeline === 'yz-ultimate');
  const useSelfLift =
    allowYz && hasSelfLiftNode && hasH3Upscaler && (useYzUnet || useDmad || opts.pipeline === 'yz-ultimate');

  const unetPick = useSingularity
    ? pickExactOrMatch(
        unets,
        [DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet],
        /singularity/i,
        DEFAULT_COMFY_H3_WEIGHTS.singularityV3Unet,
      )
    : useHybrid
      ? pickExactOrMatch(
          unets,
          [DEFAULT_COMFY_H3_WEIGHTS.hybridUnet],
          /minimax.*h3.*hybrid/i,
          DEFAULT_COMFY_H3_WEIGHTS.hybridUnet,
        )
      : useRef2v
        ? pickExactOrMatch(
            unets.filter((u) => !/singularity/i.test(u)),
            [DEFAULT_COMFY_H3_WEIGHTS.ref2vaUnet],
            /minimax.*h3.*ref2va/i,
            DEFAULT_COMFY_H3_WEIGHTS.ref2vaUnet,
          )
        : pickExactOrMatch(
            unets,
            [DEFAULT_COMFY_H3_WEIGHTS.fl2vaUnet],
            /minimax.*h3.*fl2va/i,
            DEFAULT_COMFY_H3_WEIGHTS.fl2vaUnet,
          );

  const loraPick = useDmad
    ? pickExactOrMatch(
        loras,
        [DEFAULT_COMFY_H3_WEIGHTS.dmadLora],
        /minimax.*h3.*dmad/i,
        DEFAULT_COMFY_H3_WEIGHTS.dmadLora,
      )
    : useRef2v
      ? pickExactOrMatch(
          loras,
          opts.steps === 4
            ? [DEFAULT_COMFY_H3_WEIGHTS.ref2vaLora4Step, DEFAULT_COMFY_H3_WEIGHTS.ref2vaLora8Step]
            : [DEFAULT_COMFY_H3_WEIGHTS.ref2vaLora8Step, DEFAULT_COMFY_H3_WEIGHTS.ref2vaLora4Step],
          /minimax.*h3.*ref2v.*turbo/i,
          opts.steps === 4 ? DEFAULT_COMFY_H3_WEIGHTS.ref2vaLora4Step : DEFAULT_COMFY_H3_WEIGHTS.ref2vaLora8Step,
        )
      : pickExactOrMatch(
          loras,
          [DEFAULT_COMFY_H3_WEIGHTS.fl2vaLora8Step],
          /minimax.*h3.*fl2v.*turbo/i,
          DEFAULT_COMFY_H3_WEIGHTS.fl2vaLora8Step,
        );

  const { width, height, length, fps } = normalizeH3Dimensions(
    opts.width,
    opts.height,
    opts.frames,
    useSelfLift || (useRef2v && /768p/i.test(loraPick.name)),
  );

  const useLora = loraPick.matched && (loras.length > 0 || Boolean(loraPick.name));
  const steps = useSelfLift
    ? opts.steps && opts.steps >= 4
      ? opts.steps
      : 12
    : useLora
      ? /4step/i.test(loraPick.name)
        ? 4
        : 8
      : 20;

  const wf: Record<string, unknown> = {
    '1': {
      class_type: 'UNETLoader',
      inputs: { unet_name: unetPick.name, weight_dtype: 'default' },
    },
    '3': {
      class_type: 'CLIPLoader',
      inputs: { clip_name: clipPick.name, type: 'minimax', device: 'default' },
    },
    '4': {
      class_type: 'VAELoader',
      inputs: { vae_name: videoVaePick.name },
    },
    '5': {
      class_type: 'VAELoader',
      inputs: { vae_name: audioVaePick.name },
    },
  };

  if (useLora) {
    wf['2'] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: ['1', 0], lora_name: loraPick.name, strength_model: useDmad ? 0.8 : 1.0 },
    };
  }
  const modelRef: [string, number] = useLora ? ['2', 0] : ['1', 0];
  let patchedModelRef: [string, number] = modelRef;
  if (useSelfLift || useYzUnet) {
    if (Object.hasOwn(objectInfo, 'BlockSparseAttention')) {
      wf['6'] = {
        class_type: 'BlockSparseAttention',
        inputs: {
          model: patchedModelRef,
          selection: 'sol-attn',
          'selection.tau': 1.3,
          start_percent: 0.2,
          end_percent: 1.0,
          dense_blocks: '',
          min_tokens: 12288,
          extra_tokens: 256,
          sink_conditioning: 'exact_kv_and_rows',
          verbose: false,
        },
      };
      patchedModelRef = ['6', 0];
    }
    if (Object.hasOwn(objectInfo, 'MiniMaxH3SigmaShift')) {
      wf['7'] = {
        class_type: 'MiniMaxH3SigmaShift',
        inputs: { model: patchedModelRef, shift_video: 12.0, shift_audio: 3.0 },
      };
      patchedModelRef = ['7', 0];
    }
  }

  let nextId = 20;
  const loadImageNode = (filename: string): [string, number] => {
    const id = String(nextId++);
    wf[id] = { class_type: 'LoadImage', inputs: { image: filename } };
    return [id, 0];
  };

  let conditioningRef: [string, number] = ['8', 0];
  if (useRef2v) {
    const refSizeOpts = readComboOptions(objectInfo, 'MiniMaxH3ReferenceToVideo', 'ref_image_size');
    const targetRefSize = opts.refImageNames.length > 1 ? 'match' : 'max';
    const h3Inputs: Record<string, unknown> = {
      clip: ['3', 0],
      vae: ['4', 0],
      audio_vae: ['5', 0],
      prompt: opts.prompt,
      width,
      height,
      length,
      ref_image_size: refSizeOpts.length === 0 || refSizeOpts.includes(targetRefSize) ? targetRefSize : 'match',
    };
    const refs = opts.refImageNames.slice(0, 9);
    let refIdx = 0;
    for (const img of refs) {
      h3Inputs[`ref_images.ref_image_${refIdx++}`] = loadImageNode(img);
    }
    let firstFrameRef: [string, number] | undefined;
    if (opts.firstFrameName) {
      firstFrameRef = loadImageNode(opts.firstFrameName);
      if (refIdx === 0) {
        h3Inputs[`ref_images.ref_image_${refIdx++}`] = firstFrameRef;
      }
      if (Object.hasOwn(objectInfo, 'MiniMaxH3AddGuide')) {
        wf['110'] = {
          class_type: 'MiniMaxH3AddGuide',
          inputs: {
            positive: conditioningRef,
            latent: ['8', 1],
            image: firstFrameRef,
            vae: ['4', 0],
            frame_idx: 0,
          },
        };
        conditioningRef = ['110', 0];
      } else if (refIdx < 9 && !refs.includes(opts.firstFrameName)) {
        h3Inputs[`ref_images.ref_image_${refIdx++}`] = firstFrameRef;
      }
    }
    if (opts.lastFrameName) {
      const lastFrameRef = loadImageNode(opts.lastFrameName);
      if (Object.hasOwn(objectInfo, 'MiniMaxH3AddGuide')) {
        wf['111'] = {
          class_type: 'MiniMaxH3AddGuide',
          inputs: {
            positive: conditioningRef,
            latent: ['8', 1],
            image: lastFrameRef,
            vae: ['4', 0],
            frame_idx: -1,
          },
        };
        conditioningRef = ['111', 0];
      } else if (refIdx < 9 && !refs.includes(opts.lastFrameName)) {
        h3Inputs[`ref_images.ref_image_${refIdx++}`] = lastFrameRef;
      }
    }
    const videoFiles =
      opts.refVideoNames?.length &&
      (Object.keys(objectInfo).length === 0 ||
        (Object.hasOwn(objectInfo, 'LoadVideo') && Object.hasOwn(objectInfo, 'GetVideoComponents')))
        ? opts.refVideoNames.slice(0, 3)
        : [];
    let videoIdx = 0;
    for (const videoFile of videoFiles) {
      const loadId = String(nextId++);
      const compId = String(nextId++);
      wf[loadId] = { class_type: 'LoadVideo', inputs: { file: videoFile } };
      wf[compId] = { class_type: 'GetVideoComponents', inputs: { video: [loadId, 0] } };
      h3Inputs[`ref_videos.ref_video_${videoIdx}`] = [compId, 0];
      h3Inputs[`ref_video_audios.ref_video_audio_${videoIdx}`] = [compId, 1];
      videoIdx++;
    }
    const audioFiles =
      opts.refAudioNames?.length && (Object.keys(objectInfo).length === 0 || Object.hasOwn(objectInfo, 'LoadAudio'))
        ? opts.refAudioNames.slice(0, 3)
        : [];
    let audioIdx = 0;
    for (const audioFile of audioFiles) {
      const id = String(nextId++);
      wf[id] = { class_type: 'LoadAudio', inputs: { audio: audioFile } };
      h3Inputs[`ref_audios.ref_audio_${audioIdx++}`] = [id, 0];
    }
    const anchorTags: string[] = [];
    if (refIdx > 0 && !/<Picture\s+\d+>/i.test(opts.prompt)) {
      for (let i = 1; i <= refIdx; i++) anchorTags.push(`<Picture ${i}>`);
    }
    if (videoIdx > 0 && !/<Video\s+\d+>/i.test(opts.prompt)) {
      for (let i = 1; i <= videoIdx; i++) anchorTags.push(`<Video ${i}>`);
    }
    if (audioIdx > 0 && !/<Audio\s+\d+>/i.test(opts.prompt)) {
      for (let i = 1; i <= audioIdx; i++) anchorTags.push(`<Audio ${i}>`);
    }
    if (anchorTags.length > 0) {
      h3Inputs.prompt = `${anchorTags.join(' ')} ${opts.prompt}`;
    }
    wf['8'] = { class_type: 'MiniMaxH3ReferenceToVideo', inputs: h3Inputs };
  } else {
    const i2vInputs: Record<string, unknown> = {
      clip: ['3', 0],
      vae: ['4', 0],
      prompt: opts.prompt,
      width,
      height,
      length,
    };
    if (opts.firstFrameName) {
      i2vInputs.first_frame = loadImageNode(opts.firstFrameName);
    }
    if (opts.lastFrameName) {
      i2vInputs.last_frame = loadImageNode(opts.lastFrameName);
    }
    wf['8'] = { class_type: 'MiniMaxH3ImageToVideo', inputs: i2vInputs };
  }

  if (useSelfLift) {
    const upscalerPick = pickExactOrMatch(
      upscalers.filter((u) => u !== 'none'),
      [DEFAULT_COMFY_H3_WEIGHTS.selfLiftUpscaler],
      /h3.*upscaler/i,
      DEFAULT_COMFY_H3_WEIGHTS.selfLiftUpscaler,
    );
    wf['9'] = { class_type: 'ConditioningZeroOut', inputs: { conditioning: conditioningRef } };
    wf['11'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'euler' } };
    wf['12'] = {
      class_type: 'BasicScheduler',
      inputs: { model: patchedModelRef, scheduler: 'simple', steps, denoise: 1.0 },
    };
    wf['13'] = {
      class_type: 'SelfLiftH3Sampler',
      inputs: {
        model: patchedModelRef,
        positive: conditioningRef,
        negative: ['9', 0],
        vae: ['4', 0],
        latent_image: ['8', 1],
        sampler: ['11', 0],
        sigmas: ['12', 0],
        seed: opts.seed,
        cfg: 1.0,
        transition_step: Math.max(1, Math.min(steps - 2, Math.floor(steps / 2))),
        lowres_scale: 0.6,
        rho: 0.0,
        w_min: 0.5,
        w_max: 1.0,
        upscaler_model: upscalerPick.name,
        highres_tiling: false,
        upscaler_unload: true,
      },
    };
  } else {
    wf['9'] = { class_type: 'BasicGuider', inputs: { model: patchedModelRef, conditioning: conditioningRef } };
    wf['10'] = { class_type: 'RandomNoise', inputs: { noise_seed: opts.seed } };
    wf['11'] = { class_type: 'KSamplerSelect', inputs: { sampler_name: 'res_multistep' } };
    wf['12'] = {
      class_type: 'BasicScheduler',
      inputs: { model: patchedModelRef, scheduler: 'simple', steps, denoise: 1.0 },
    };
    wf['13'] = {
      class_type: 'SamplerCustomAdvanced',
      inputs: { noise: ['10', 0], guider: ['9', 0], sampler: ['11', 0], sigmas: ['12', 0], latent_image: ['8', 1] },
    };
  }
  wf['14'] = { class_type: 'VAEDecode', inputs: { samples: ['13', 0], vae: ['4', 0] } };
  wf['15'] = { class_type: 'VAEDecodeAudio', inputs: { samples: ['13', 0], vae: ['5', 0] } };
  wf['16'] = { class_type: 'CreateVideo', inputs: { images: ['14', 0], audio: ['15', 0], fps } };
  wf['17'] = {
    class_type: 'SaveVideo',
    inputs: {
      video: ['16', 0],
      filename_prefix: useSingularity
        ? 'video/opentv_h3_singularity_v3'
        : useHybrid
          ? 'video/opentv_h3_hybrid'
          : useRef2v
            ? 'video/opentv_h3_ref'
            : 'video/opentv_h3_fl2v',
      format: 'auto',
      codec: 'auto',
    },
  };

  return wf;
}

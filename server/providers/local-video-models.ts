import { requiresSpecializedModel } from '../../shared/account-models.ts';
import type { ModelDescriptor, ProviderConfig } from '../../shared/types.ts';
import { MissingProviderCredentialsError } from './errors.ts';
import type { LocalVideoEngine } from './local-video.ts';

const h3Models = [
  { id: 'local/minimax-h3-fl2va', aliases: ['local-h3', 'local/h3', 'minimax-h3-local'], modality: 'video' },
  { id: 'local/minimax-h3-ref2va', aliases: ['local-h3-ref', 'local/h3-ref2va'], modality: 'video' },
  { id: 'local/minimax-h3-image', aliases: ['local-h3-image', 'local/h3-image'], modality: 'image' },
  { id: 'local/minimax-h3-hybrid', aliases: ['local-h3-hybrid', 'local/h3-hybrid', 'minimax-h3-hybrid'], modality: 'video' },
  {
    id: 'local/minimax-h3-singularity-v3',
    aliases: ['local-h3-singularity', 'local/h3-singularity', 'local/singularity-v3', 'minimax-h3-singularity-v3'],
    modality: 'video',
  },
  { id: 'local/qwen-image-2.1', aliases: ['local-qwen-image', 'local/qwen-image', 'qwen-image-2.1', 'qwen-image-2.1-local'], modality: 'image' },
  { id: 'local/moss-image', aliases: ['local-moss-image', 'local/moss', 'moss-image', 'moss-image-local'], modality: 'image' },
];

export function localH3Model(raw: string) {
  const key = raw.trim().toLowerCase();
  return h3Models.find(m => m.id === key || m.aliases.includes(key));
}

export function providerH3Model(provider: ProviderConfig, raw: string) {
  const model = localH3Model(raw);
  if (!model || model.id === raw) return model;
  // Registered IDs are authoritative. Only unmatched aliases name built-in models.
  return provider.customModels?.find(m => m.id === raw) ?? model;
}

// A short alias may already belong to an explicitly configured compatible server.
// Never move a saved binding to another endpoint when its provider disappears.
export function routedH3Model(providers: ProviderConfig[], raw: string, providerId?: string, modality?: string) {
  const model = localH3Model(raw);
  if (!model) return;
  const bound = providers.find(p => p.id === providerId);
  const staleHint = providerId === 'atlascloud' || providerId === 'opendesign-account';
  if (providerId && !staleHint && !bound?.enabled) {
    throw new MissingProviderCredentialsError('Bound provider is unavailable or disabled. No fallback is authorized.');
  }
  if (bound && !staleHint && bound.kind !== 'local-video') {
    if (bound.kind === 'openai-compatible') return;
    throw new MissingProviderCredentialsError('Bound provider does not support local H3. No fallback is authorized.');
  }
  if (!providerId && !raw.toLowerCase().startsWith('local/')) {
    const alias = raw.toLowerCase();
    // A compatible /models catalog can also own a short alias. Do not probe
    // unrelated services or send the prompt until the user selects a route.
    const dynamic = (model.modality === 'image' || modality === 'text') && providers.some(p =>
      p.enabled && p.kind === 'openai-compatible' && Boolean(p.baseUrl?.trim()));
    if (dynamic || providers.some(p => p.enabled && p.kind !== 'local-video' && p.customModels?.some(m =>
      m.id.toLowerCase() === alias || m.aliases?.some(a => a.toLowerCase() === alias))) || providers.some(p => p.enabled && p.kind === 'local-video' && p.customModels?.some(m => (m.id !== raw && (m.id.toLowerCase() === alias || m.aliases?.some(a => a.toLowerCase() === alias)))))) {
      throw new MissingProviderCredentialsError('Ambiguous local alias. Select a provider before generating.');
    }
  }
  const owners = providers.filter(p => p.kind === 'local-video' && p.enabled &&
    model.id !== raw && p.customModels?.some(m => m.id === raw));
  if (bound?.kind !== 'local-video' && owners.length > 1) {
    throw new MissingProviderCredentialsError('Ambiguous local model. Select a provider before generating.');
  }
  const owner = bound?.kind === 'local-video' ? bound : owners[0];
  return { id: (owner && providerH3Model(owner, raw))?.id ?? model.id, ownerId: owner?.id };
}

export async function resolveDefaultLocalVideoBinding(
  providers: ProviderConfig[],
  modality: string,
  rawModel: string,
  rawProviderId: string,
  mode: string | undefined,
  getConfiguredDefaults: () => Promise<{ image?: string; video?: string } | undefined>,
): Promise<{ model: string; providerId: string } | undefined> {
  if ((modality !== 'video' && modality !== 'image') || rawModel || rawProviderId || requiresSpecializedModel({ mode })) {
    return undefined;
  }
  const configured = await getConfiguredDefaults();
  const preferredRaw = (modality === 'video' ? configured?.video : configured?.image)?.trim() ?? '';
  const local = localH3Model(preferredRaw);
  if (!local || local.modality !== modality) return undefined;
  const enabledLocals = providers.filter(p => p.enabled && p.kind === 'local-video' && Boolean(p.baseUrl?.trim()));
  if (!enabledLocals.length) return undefined;
  const routed = routedH3Model(providers, preferredRaw, undefined, modality);
  const owner = (routed?.ownerId ? enabledLocals.find(p => p.id === routed.ownerId) : undefined) ?? enabledLocals[0];
  if (modality === 'image') {
    const notes = owner.notes ?? '';
    if (/\bengine=(?:h3-ncnn|h3c)\b/i.test(notes)) return undefined;
    if (/\bengine=comfyui\b/i.test(notes) && local.id === 'local/minimax-h3-image') return undefined;
  }
  return { model: routed?.id ?? local.id, providerId: owner.id };
}

export function buildLocalVideoModels(
  provider: ProviderConfig,
  engine: LocalVideoEngine,
): ModelDescriptor[] {
  const providerId = provider.id || 'local-minimax-h3';
  const isNcnn = engine === 'h3-ncnn';
  const isTela = engine === 'tela';
  const curated: ModelDescriptor[] = [
    ...(engine === 'comfyui'
      ? [
          {
            id: 'local/minimax-h3-hybrid',
            name: 'MiniMax H3 Local · Hybrid + SelfLift (All-in-One)',
            displayName: 'MiniMax H3 Hybrid · Local Free',
            providerId,
            providerKind: 'local-video' as const,
            modality: 'video' as const,
            categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME', 'REFERENCE-TO-VIDEO', 'CHARACTER-CONSISTENCY', 'AUDIO-VIDEO', 'LOCAL'],
            description: 'Unified MiniMax H3 Hybrid + DMAD + SelfLift model for Text-to-Video, First/Last Frame, and Multi-Reference (up to 9 images + audio/video) on ComfyUI. $0 cloud cost.',
            costTier: 'budget-10x' as const,
            priceUsd: 0,
            priceUnit: 'second' as const,
            priceLabel: 'Local · Free',
            supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame', 'reference-to-video'],
            capabilities: {
              maxInputImages: 9,
              durations: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
              resolutions: ['480p', '720p', '1080p'],
              aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4'],
            },
            defaultParams: { duration: 5, resolution: '720p' },
            aliases: ['local-h3-hybrid', 'local/h3-hybrid', 'minimax-h3-hybrid'],
            supportsAudioOutput: true,
            supportsFirstLastFrame: true,
            supportsReferenceImages: true,
            featured: true,
          },
          {
            id: 'local/minimax-h3-singularity-v3',
            name: 'MiniMax H3 Local · Singularity V3 + SelfLift (All-in-One)',
            displayName: 'MiniMax H3 Singularity V3 · Local Free',
            providerId,
            providerKind: 'local-video' as const,
            modality: 'video' as const,
            categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME', 'REFERENCE-TO-VIDEO', 'CHARACTER-CONSISTENCY', 'AUDIO-VIDEO', 'LOCAL'],
            description: 'MiniMax H3 Singularity V3 + DMAD + SelfLift for expressive cinematography, stylized action, and multi-reference (up to 9 images + audio/video) on ComfyUI. $0 cloud cost.',
            costTier: 'budget-10x' as const,
            priceUsd: 0,
            priceUnit: 'second' as const,
            priceLabel: 'Local · Free',
            supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame', 'reference-to-video'],
            capabilities: {
              maxInputImages: 9,
              durations: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
              resolutions: ['480p', '720p', '1080p'],
              aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4'],
            },
            defaultParams: { duration: 5, resolution: '720p' },
            aliases: ['local-h3-singularity', 'local/h3-singularity', 'local/singularity-v3', 'minimax-h3-singularity-v3'],
            supportsAudioOutput: true,
            supportsFirstLastFrame: true,
            supportsReferenceImages: true,
            featured: true,
          },
        ]
      : []),
    {
      id: h3Models[0].id,
      name: isNcnn
        ? 'MiniMax H3 Local · Vulkan ncnn (FL2VA)'
        : isTela
          ? 'MiniMax H3 Local · Tela CUDA (FL2VA)'
          : 'MiniMax H3 Local (FL2VA)',
      displayName: 'MiniMax H3 · Local Free (FL2VA)',
      providerId,
      providerKind: 'local-video',
      modality: 'video',
      categories: ['TEXT-TO-VIDEO', 'IMAGE-TO-VIDEO', 'FIRST-LAST-FRAME', 'AUDIO-VIDEO', 'LOCAL'],
      description: isNcnn
        ? 'Locally hosted unquantized BF16 MiniMax H3 via h3-ncnn-vulkan (4 GB RAM + 6 GB VRAM friendly, video + stereo audio). $0 cloud cost.'
        : isTela
          ? 'Locally hosted MiniMax H3 via your BYO Tela CUDA server (video + stereo audio, INT8/INT4/NVFP4). $0 cloud cost.'
          : 'Locally hosted MiniMax H3 video+audio generation (Text-to-Video, Image-to-Video & First/Last Frame). $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'second',
      priceLabel: 'Local · Free',
      supportedModes: ['text-to-video', 'image-to-video', 'first-last-frame'],
      capabilities: {
        maxInputImages: 2,
        durations: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        resolutions: isNcnn ? ['480p', '720p'] : ['480p', '720p', '1080p'],
        aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4'],
      },
      defaultParams: { duration: 5, resolution: isNcnn ? '480p' : '720p' },
      aliases: [...h3Models[0].aliases],
      supportsAudioOutput: true,
      supportsFirstLastFrame: true,
      featured: true,
    },
    {
      id: h3Models[1].id,
      name: isNcnn
        ? 'MiniMax H3 Local · Vulkan ncnn (Ref2VA)'
        : isTela
          ? 'MiniMax H3 Local · Tela CUDA (Ref2VA)'
          : 'MiniMax H3 Local (Ref2VA)',
      displayName: 'MiniMax H3 Ref2VA · Local Free',
      providerId,
      providerKind: 'local-video',
      modality: 'video',
      categories: ['REFERENCE-TO-VIDEO', 'CHARACTER-CONSISTENCY', 'AUDIO-VIDEO', 'LOCAL'],
      description: isNcnn
        ? 'Locally hosted MiniMax H3 Ref2VA via h3-ncnn-vulkan for multi-image character and scene consistency. $0 cloud cost.'
        : isTela
          ? 'Locally hosted MiniMax H3 Ref2VA via your BYO Tela CUDA server for multi-image character and scene consistency. $0 cloud cost.'
          : 'Locally hosted MiniMax H3 reference-to-video model for multi-image character and scene consistency. $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'second',
      priceLabel: 'Local · Free',
      supportedModes: ['reference-to-video', 'image-to-video'],
      capabilities: {
        maxInputImages: 9,
        durations: [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15],
        resolutions: isNcnn ? ['480p', '720p'] : ['480p', '720p', '1080p'],
        aspectRatios: ['9:16', '16:9', '1:1', '4:3', '3:4'],
      },
      defaultParams: { duration: 5, resolution: isNcnn ? '480p' : '720p' },
      aliases: [...h3Models[1].aliases],
      supportsAudioOutput: true,
      supportsReferenceImages: true,
      featured: true,
    },
    ...(engine === 'comfyui'
      ? [
          {
            id: 'local/qwen-image-2.1',
            name: 'Qwen-Image-2.1 Turbo · Local Free',
            displayName: 'Qwen-Image-2.1 Turbo · Local Free',
            providerId,
            providerKind: 'local-video' as const,
            modality: 'image' as const,
            categories: ['TEXT-TO-IMAGE', 'IMAGE-TO-IMAGE', 'EDIT', 'UPSCALE', 'LOCAL'],
            description: 'Fast 8-step Qwen-Image-2.1 Turbo on ComfyUI supporting T2I, multi-reference editing (up to 10 images), and SeedVR2 2x/4K upscale. $0 cloud cost.',
            costTier: 'budget-10x' as const,
            priceUsd: 0,
            priceUnit: 'image' as const,
            priceLabel: 'Local · Free',
            supportedModes: ['text-to-image', 'image-to-image', 'edit', 'multi_ref_i2i', 'upscale'],
            capabilities: {
              maxInputImages: 10,
              resolutions: ['1K', '2K', '4K'],
              defaultResolution: '1K',
              aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
              defaultAspectRatio: '16:9',
            },
            aliases: ['local-qwen-image', 'local/qwen-image', 'qwen-image-2.1', 'qwen-image-2.1-local'],
            supportsReferenceImages: true,
            featured: true,
          },
          {
            id: 'local/moss-image',
            name: 'MOSS-Image SFT · Local Free',
            displayName: 'MOSS-Image SFT · Local Free',
            providerId,
            providerKind: 'local-video' as const,
            modality: 'image' as const,
            categories: ['TEXT-TO-IMAGE', 'UPSCALE', 'LOCAL'],
            description: 'High-detail MOSS-Image SFT text-to-image with Skip-Layer Guidance and optional SeedVR2 2x/4K upscale on ComfyUI. $0 cloud cost.',
            costTier: 'budget-10x' as const,
            priceUsd: 0,
            priceUnit: 'image' as const,
            priceLabel: 'Local · Free',
            supportedModes: ['text-to-image', 'upscale'],
            capabilities: {
              maxInputImages: 0,
              resolutions: ['1K', '2K', '4K'],
              defaultResolution: '1K',
              aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
              defaultAspectRatio: '16:9',
            },
            aliases: ['local-moss-image', 'local/moss', 'moss-image', 'moss-image-local'],
            supportsReferenceImages: false,
            featured: true,
          },
        ]
      : []),
    {
      id: h3Models[2].id,
      name: isTela ? 'MiniMax H3 / Ideogram Local · Tela CUDA' : 'MiniMax H3 Local Image',
      displayName: 'MiniMax H3 Image · Local Free',
      providerId,
      providerKind: 'local-video',
      modality: 'image',
      categories: ['TEXT-TO-IMAGE', 'LOCAL'],
      description: isTela
        ? 'Locally hosted still image generation & reference editing via your BYO Tela server. $0 cloud cost.'
        : 'Locally hosted MiniMax H3 still image generation. $0 cloud cost.',
      costTier: 'budget-10x',
      priceUsd: 0,
      priceUnit: 'image',
      priceLabel: 'Local · Free',
      supportedModes: isTela ? ['text-to-image', 'image-to-image'] : ['text-to-image'],
      aliases: [...h3Models[2].aliases],
    },
  ];

  const seen = new Set(curated.map((m) => m.id));
  for (const custom of provider.customModels ?? []) {
    if (!custom?.id || seen.has(custom.id)) continue;
    seen.add(custom.id);
    curated.push({
      ...custom,
      providerId,
      providerKind: 'local-video',
      priceUsd: custom.priceUsd ?? 0,
      priceLabel: custom.priceLabel ?? 'Local · Free',
      costTier: custom.costTier ?? 'budget-10x',
    });
  }
  return curated.filter(m => m.modality === 'video' || (m.modality === 'image' && !isNcnn && engine !== 'h3c'));
}

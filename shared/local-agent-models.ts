import type { LocalAgentInfo, ModelDescriptor, ModelModality } from './types.ts';

export const LOCAL_CODING_AGENT_PROVIDER_ID = 'local-agent';
export const LOCAL_CODING_AGENT_MODEL_PREFIX = 'local-agent/';
export const LOCAL_CODING_AGENT_IMAGE_MODEL_PREFIX = 'local-agent-image/';

/**
 * Local agents whose CLI adapters cannot enforce read-only / plan execution
 * (e.g. Aider uses `--yes-always` for file edits; custom CLI templates can
 * pass arbitrary flags) are excluded from canvas text-node execution.
 */
const UNSUPPORTED_LOCAL_NODE_TEXT_AGENT_IDS = new Set(['aider']);

/**
 * Built-in local coding agents whose runtimes support native image generation
 * or editing tools with session-scoped output artifacts.
 */
const SUPPORTED_LOCAL_NODE_IMAGE_AGENT_IDS = new Set(['codex', 'agy', 'gemini']);

export function isLocalCodingAgentIdSupportedForNodeText(
  agentId: string,
  agent?: Pick<LocalAgentInfo, 'isCustom'>,
): boolean {
  const normalized = agentId.trim().toLowerCase();
  if (!normalized || normalized === 'opentv-native') return false;
  if (agent?.isCustom) return false;
  if (UNSUPPORTED_LOCAL_NODE_TEXT_AGENT_IDS.has(normalized)) return false;
  return true;
}

export function isLocalCodingAgentSupportedForNodeText(
  agent: Pick<LocalAgentInfo, 'id' | 'installed' | 'isCustom'>,
): boolean {
  return Boolean(agent?.installed) && isLocalCodingAgentIdSupportedForNodeText(agent.id, agent);
}

export function isLocalCodingAgentIdSupportedForNodeImage(
  agentId: string,
  agent?: Pick<LocalAgentInfo, 'isCustom'>,
): boolean {
  const normalized = agentId.trim().toLowerCase();
  if (!normalized || normalized === 'opentv-native') return false;
  if (agent?.isCustom) return false;
  return SUPPORTED_LOCAL_NODE_IMAGE_AGENT_IDS.has(normalized);
}

export function isLocalCodingAgentSupportedForNodeImage(
  agent: Pick<LocalAgentInfo, 'id' | 'installed' | 'isCustom'>,
): boolean {
  return Boolean(agent?.installed) && isLocalCodingAgentIdSupportedForNodeImage(agent.id, agent);
}

export function buildLocalCodingAgentModelId(agentId: string): string {
  const cleaned = agentId.trim();
  if (!cleaned) return '';
  if (cleaned.startsWith(LOCAL_CODING_AGENT_MODEL_PREFIX)) return cleaned;
  return `${LOCAL_CODING_AGENT_MODEL_PREFIX}${cleaned}`;
}

export function buildLocalCodingAgentImageModelId(agentId: string): string {
  const cleaned = agentId.trim();
  if (!cleaned) return '';
  if (cleaned.startsWith(LOCAL_CODING_AGENT_IMAGE_MODEL_PREFIX)) return cleaned;
  return `${LOCAL_CODING_AGENT_IMAGE_MODEL_PREFIX}${cleaned}`;
}

export function parseLocalCodingAgentId(
  modelId?: string | null,
  providerId?: string | null,
): string | undefined {
  const rawModel = (modelId ?? '').trim();
  if (rawModel.startsWith(LOCAL_CODING_AGENT_IMAGE_MODEL_PREFIX)) {
    return undefined;
  }
  if (rawModel.startsWith(LOCAL_CODING_AGENT_MODEL_PREFIX)) {
    const id = rawModel.slice(LOCAL_CODING_AGENT_MODEL_PREFIX.length).trim();
    return id || undefined;
  }
  if ((providerId ?? '').trim() === LOCAL_CODING_AGENT_PROVIDER_ID && rawModel) {
    return rawModel;
  }
  return undefined;
}

export function parseLocalCodingAgentImageId(
  modelId?: string | null,
  providerId?: string | null,
): string | undefined {
  const rawModel = (modelId ?? '').trim();
  if (!rawModel.startsWith(LOCAL_CODING_AGENT_IMAGE_MODEL_PREFIX)) {
    return undefined;
  }
  const normalizedProvider = (providerId ?? '').trim();
  if (normalizedProvider && normalizedProvider !== LOCAL_CODING_AGENT_PROVIDER_ID) {
    return undefined;
  }
  const id = rawModel.slice(LOCAL_CODING_AGENT_IMAGE_MODEL_PREFIX.length).trim();
  return id || undefined;
}

export function isLocalCodingAgentModel(
  modelId?: string | null,
  providerId?: string | null,
): boolean {
  return Boolean(parseLocalCodingAgentId(modelId, providerId));
}

export function isLocalCodingAgentImageModel(
  modelId?: string | null,
  providerId?: string | null,
): boolean {
  return Boolean(parseLocalCodingAgentImageId(modelId, providerId));
}

export function isAnyLocalCodingAgentModel(
  modelId?: string | null,
  providerId?: string | null,
): boolean {
  return isLocalCodingAgentModel(modelId, providerId) || isLocalCodingAgentImageModel(modelId, providerId);
}

export function localAgentToModelDescriptor(agent: LocalAgentInfo): ModelDescriptor {
  const modelId = buildLocalCodingAgentModelId(agent.id);
  const installed = Boolean(agent.installed);
  return {
    id: modelId,
    name: agent.label,
    displayName: agent.label,
    providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
    providerKind: 'local-agent',
    modality: 'text',
    categories: ['local-agent', 'coding-agent', 'text'],
    description: agent.description || `${agent.label} local coding agent CLI`,
    costTier: 'standard',
    priceUsd: 0,
    priceLabel: '$0',
    estimatedSeconds: 12,
    available: installed,
    ...(!installed ? { disabledReason: 'Local CLI not installed' } : {}),
  };
}

export function localAgentToImageModelDescriptor(agent: LocalAgentInfo): ModelDescriptor {
  const modelId = buildLocalCodingAgentImageModelId(agent.id);
  const installed = Boolean(agent.installed);
  return {
    id: modelId,
    name: agent.label,
    displayName: agent.label,
    providerId: LOCAL_CODING_AGENT_PROVIDER_ID,
    providerKind: 'local-agent',
    modality: 'image',
    categories: ['local-agent', 'coding-agent', 'image', 'TEXT-TO-IMAGE', 'IMAGE-TO-IMAGE', 'EDIT'],
    supportedModes: ['text-to-image', 'image-to-image', 'edit', 'multi_ref_i2i'],
    supportsReferenceImages: true,
    capabilities: {
      maxInputImages: 12,
      aspectRatios: ['1:1', '16:9', '9:16', '4:3', '3:4'],
      defaultAspectRatio: '16:9',
    },
    description: agent.description || `${agent.label} native local image tool`,
    costTier: 'standard',
    priceUsd: 0,
    priceLabel: '$0',
    estimatedSeconds: 25,
    available: installed,
    ...(!installed ? { disabledReason: 'Local CLI not installed' } : {}),
  };
}

export function buildLocalCodingAgentModels(
  agents: readonly LocalAgentInfo[],
  options: { includeUnavailable?: boolean } = {},
): ModelDescriptor[] {
  const out: ModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const agent of agents) {
    if (!agent?.id || !isLocalCodingAgentIdSupportedForNodeText(agent.id, agent)) continue;
    if (!options.includeUnavailable && !agent.installed) continue;
    const model = localAgentToModelDescriptor(agent);
    if (!model.id || seen.has(model.id)) continue;
    seen.add(model.id);
    out.push(model);
  }
  return out;
}

export function buildLocalCodingAgentImageModels(
  agents: readonly LocalAgentInfo[],
  options: { includeUnavailable?: boolean } = {},
): ModelDescriptor[] {
  const out: ModelDescriptor[] = [];
  const seen = new Set<string>();
  for (const agent of agents) {
    if (!agent?.id || !isLocalCodingAgentIdSupportedForNodeImage(agent.id, agent)) continue;
    if (!options.includeUnavailable && !agent.installed) continue;
    const model = localAgentToImageModelDescriptor(agent);
    if (!model.id || seen.has(model.id)) continue;
    seen.add(model.id);
    out.push(model);
  }
  return out;
}

export function buildLocalCodingAgentModelsForModality(
  modality: ModelModality,
  agents: readonly LocalAgentInfo[],
  options: { includeUnavailable?: boolean } = {},
): ModelDescriptor[] {
  if (modality === 'text') return buildLocalCodingAgentModels(agents, options);
  if (modality === 'image') return buildLocalCodingAgentImageModels(agents, options);
  return [];
}

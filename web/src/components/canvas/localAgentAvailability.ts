import {
  isLocalCodingAgentIdSupportedForNodeImage,
  isLocalCodingAgentIdSupportedForNodeText,
  parseLocalCodingAgentId,
  parseLocalCodingAgentImageId,
} from '../../../../shared/local-agent-models.ts';
import type { LocalAgentInfo, ModelDescriptor, ModelModality } from '../../../../shared/types.ts';
import { getLocalAgentNodeAvailabilityCopy } from '../../i18n/local-agents.ts';
import type { CatalogAvailabilityState, NodeModelAvailability } from './nodeModelAvailability.ts';

export function evaluateLocalAgentNodeAvailability(params: {
  nodeModality: ModelModality;
  modelId?: string;
  providerId?: string;
  localAgents?: readonly LocalAgentInfo[];
  catalogState: CatalogAvailabilityState;
  isZh: boolean;
  pickSuggestedModel: () => ModelDescriptor | undefined;
}): NodeModelAvailability | undefined {
  const { nodeModality, modelId, providerId, localAgents, catalogState, isZh, pickSuggestedModel } = params;
  const imageAgentId = parseLocalCodingAgentImageId(modelId, providerId);
  const textAgentId = imageAgentId ? undefined : parseLocalCodingAgentId(modelId, providerId);
  const localAgentId = imageAgentId ?? textAgentId;
  if (!localAgentId) return undefined;

  const matchedAgent = localAgents?.find((a) => a.id.toLowerCase() === localAgentId.toLowerCase());
  const label = matchedAgent?.label ?? localAgentId;
  const copy = getLocalAgentNodeAvailabilityCopy(isZh);
  const supported = imageAgentId
    ? nodeModality === 'image' && isLocalCodingAgentIdSupportedForNodeImage(localAgentId, matchedAgent)
    : nodeModality !== 'image' && isLocalCodingAgentIdSupportedForNodeText(localAgentId, matchedAgent);

  if (!supported) {
    return {
      ready: false,
      catalogState: 'ready',
      kind: 'model_disabled',
      suggestedModel: pickSuggestedModel(),
      reason: imageAgentId || nodeModality === 'image' ? copy.unsupportedImage(label) : copy.unsupportedText(label),
    };
  }
  if (!localAgents || localAgents.length === 0) {
    return { ready: true, catalogState };
  }
  if (matchedAgent?.installed) {
    return { ready: true, catalogState: 'ready' };
  }
  return {
    ready: false,
    catalogState: 'ready',
    kind: 'model_disabled',
    suggestedModel: pickSuggestedModel(),
    reason: copy.notInstalled(label),
  };
}

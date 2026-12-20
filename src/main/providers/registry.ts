import type {
  ComfyEndpointConfig,
  MediaModelOption,
  ProviderConfigRecord,
  ProviderKind,
} from '@shared/studio-types';
import type { VideoFlowDb } from '../db';
import type { SecretStore } from '../secrets';
import {
  AtlasCloudProvider,
  FalProvider,
  GeminiProvider,
  MiniMaxProvider,
  OpenAiCompatProvider,
} from './cloud';
import { ComfyUiProvider } from './comfyui';
import type { MediaProvider, ProviderProbeResult, ProviderRuntimeContext } from './types';
import { WaveSpeedProvider } from './wavespeed';

const MODEL_CACHE_TTL_MS = 15 * 60 * 1000;

export class ProviderRegistry {
  private readonly db: VideoFlowDb;
  private readonly secrets: SecretStore;
  private readonly providers = new Map<ProviderKind, MediaProvider>();
  private readonly modelCache = new Map<string, { models: MediaModelOption[]; cachedAt: number }>();

  constructor(db: VideoFlowDb, secrets: SecretStore) {
    this.db = db;
    this.secrets = secrets;
    this.providers.set('comfyui', new ComfyUiProvider(db));
    this.providers.set('minimax', new MiniMaxProvider());
    this.providers.set('gemini', new GeminiProvider());
    this.providers.set('atlascloud', new AtlasCloudProvider());
    this.providers.set('fal', new FalProvider());
    this.providers.set('openai_compat', new OpenAiCompatProvider());
    this.providers.set('wavespeed', new WaveSpeedProvider());
  }

  getProvider(kind: ProviderKind): MediaProvider {
    const p = this.providers.get(kind);
    if (!p) {
      throw new Error(`未知媒体提供方类型：${kind}`);
    }
    return p;
  }

  async buildContext(record: ProviderConfigRecord, endpoint?: ComfyEndpointConfig): Promise<ProviderRuntimeContext> {
    const secret = record.secretRef ? await this.secrets.get(record.secretRef) : null;
    const epSecret = endpoint?.authHeaderSecretRef
      ? await this.secrets.get(endpoint.authHeaderSecretRef)
      : null;
    return {
      config: record,
      secret,
      endpoint,
      endpointAuthHeaderValue: epSecret,
    };
  }

  listConfigs(): ProviderConfigRecord[] {
    return this.db.listProviders().map((rec) => ({
      ...rec,
      hasSecret: rec.secretRef ? this.secrets.has(rec.secretRef) : false,
    }));
  }

  async probe(providerId: string, endpointId?: string): Promise<ProviderProbeResult> {
    const record = this.db.getProvider(providerId);
    if (!record) {
      throw new Error(`未找到提供方：${providerId}`);
    }
    const endpoint = endpointId
      ? record.config.endpoints?.find((e) => e.id === endpointId)
      : record.config.endpoints?.find((e) => e.enabled);
    const result = await this.getProvider(record.kind).probe(await this.buildContext(record, endpoint));
    if (record.kind === 'comfyui' && endpoint && result.comfy) {
      endpoint.lastProbe = result.comfy;
      this.db.upsertProvider({ ...record, updatedAt: Date.now() });
    }
    return result;
  }

  async listModels(providerId: string, forceRefresh = false): Promise<MediaModelOption[]> {
    const record = this.db.getProvider(providerId);
    if (!record) {
      throw new Error(`未找到提供方：${providerId}`);
    }
    const cached = this.modelCache.get(providerId);
    if (!forceRefresh && cached && Date.now() - cached.cachedAt < MODEL_CACHE_TTL_MS) {
      return cached.models;
    }
    const models = await this.getProvider(record.kind).listModels(await this.buildContext(record));
    this.modelCache.set(providerId, { models, cachedAt: Date.now() });
    return models;
  }

  invalidateModelCache(providerId?: string): void {
    if (providerId) {
      this.modelCache.delete(providerId);
    } else {
      this.modelCache.clear();
    }
  }
}

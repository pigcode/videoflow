import type { ColabSessionInfo, ComfyEndpointConfig, ProviderConfigRecord } from './studio-types';

type Session = Pick<ColabSessionInfo, 'name' | 'status' | 'web'> &
  Partial<Pick<ColabSessionInfo, 'forwardedUrl'>>;
const connected = (s: Session) => s.status === 'running' && (!s.web || Boolean(s.forwardedUrl));
type Endpoint = Pick<ComfyEndpointConfig, 'id' | 'enabled'> & { lastProbe?: { ok: boolean } | null };

export function endpointOnline(endpoint: Endpoint, sessions: Session[]): boolean {
  if (!endpoint.enabled || !endpoint.lastProbe?.ok) return false;
  if (!endpoint.id.startsWith('colab-cli:')) return true;
  const name = endpoint.id.slice('colab-cli:'.length);
  return sessions.some((s) => s.name === name && connected(s));
}

/** A forwarded port and the Colab runtime behind it represent one machine. */
export function countOnlineCompute(
  sessions: Session[],
  providers: Pick<ProviderConfigRecord, 'kind' | 'enabled' | 'config'>[],
) {
  const machines = new Set(sessions.filter(connected).map((s) => 'colab-cli:' + s.name));
  for (const provider of providers) {
    if (!provider.enabled || provider.kind !== 'comfyui') continue;
    for (const ep of provider.config.endpoints ?? []) {
      if (!endpointOnline(ep, sessions)) continue;
      machines.add(ep.id.startsWith('colab-cli:') ? ep.id : ep.baseUrl.replace(/\/+$/, ''));
    }
  }
  return machines.size;
}

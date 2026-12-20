import type {
  ColabDeployInput,
  ColabDeployStatus,
  ColabForwardStartInput,
  ColabSessionInfo,
  ColabStartSessionInput,
  ColabStatusResponse,
} from '@shared/colab-types';
import type { LocalH3DoctorReport, ProviderConfig } from '@shared/types';
import { apiFetch } from './transport';

async function readJson<T>(res: Response): Promise<T> {
  // fail-open: Non-JSON responses fall back to an HTTP status error below.
  const data = (await res.json().catch(() => null)) as (T & { error?: string }) | null;
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function getColabStatus(refresh = false): Promise<ColabStatusResponse> {
  const res = await apiFetch(`/colab/status${refresh ? '?refresh=true' : ''}`, { cache: 'no-store' });
  return readJson<ColabStatusResponse>(res);
}

export async function startColabSession(
  input: ColabStartSessionInput,
): Promise<{ session: ColabSessionInfo }> {
  const res = await apiFetch('/colab/sessions/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return readJson<{ session: ColabSessionInfo }>(res);
}

export async function stopColabSession(name: string): Promise<{ session: ColabSessionInfo }> {
  const res = await apiFetch('/colab/sessions/stop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  return readJson<{ session: ColabSessionInfo }>(res);
}

export async function startColabForward(input: ColabForwardStartInput): Promise<{
  session: ColabSessionInfo;
  provider?: ProviderConfig;
  report?: LocalH3DoctorReport;
  connectError?: string;
}> {
  const res = await apiFetch('/colab/forward/start', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return readJson(res);
}

export async function stopColabForward(name: string): Promise<{ session: ColabSessionInfo | null }> {
  const res = await apiFetch('/colab/forward/stop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
  return readJson<{ session: ColabSessionInfo | null }>(res);
}

export async function getColabDeployStatus(): Promise<{ deploy: ColabDeployStatus }> {
  const res = await apiFetch('/colab/deploy/status', { cache: 'no-store' });
  return readJson<{ deploy: ColabDeployStatus }>(res);
}

export async function startColabDeploy(
  input: ColabDeployInput,
): Promise<{ deploy: ColabDeployStatus }> {
  const res = await apiFetch('/colab/deploy', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  return readJson<{ deploy: ColabDeployStatus }>(res);
}

export async function cancelColabDeploy(): Promise<{ deploy: ColabDeployStatus }> {
  const res = await apiFetch('/colab/deploy/cancel', { method: 'POST' });
  return readJson<{ deploy: ColabDeployStatus }>(res);
}

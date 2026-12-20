export type ColabGpuTier = 'T4' | 'L4' | 'A100' | 'H100' | 'TPU' | 'CPU';

export type ColabExternalEngine = 'comfyui' | 'sglang' | 'tela';

export interface ColabCliDetection {
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  uvInstalled: boolean;
  sshInstalled: boolean;
  installHint: string;
}

export interface ColabEndpointHealth {
  engine: ColabExternalEngine;
  ready: boolean;
  version?: string;
  device?: string;
  running?: number;
  pending?: number;
}

export interface ColabSessionInfo {
  name: string;
  web?: boolean;
  status: 'starting' | 'running' | 'stopped' | 'error' | 'unknown';
  gpu: string | null;
  raw: string;
  localPort: number | null;
  remotePort: number | null;
  forwardedUrl: string | null;
  engine: ColabExternalEngine | null;
  startedAt: number | null;
  lastActiveAt: number;
  error: string | null;
  endpointHealth?: ColabEndpointHealth;
}

export interface ColabStatusResponse {
  detection: ColabCliDetection;
  sessions: ColabSessionInfo[];
  singleSessionCuPerHour: number | null;
}

export interface ColabStartSessionInput {
  name: string;
  gpu: ColabGpuTier;
  highMem?: boolean;
}

export interface ColabForwardStartInput {
  name: string;
  engine?: ColabExternalEngine;
  remotePort?: number;
  localPort?: number;
  autoConnect?: boolean;
  ensureSession?: boolean;
  gpu?: ColabGpuTier;
  highMem?: boolean;
}

export const COLAB_DEFAULT_PORTS: Readonly<Record<ColabExternalEngine, number>> = Object.freeze({
  comfyui: 8188,
  sglang: 30000,
  tela: 8765,
});

export const COLAB_CLI_INSTALL_HINT = 'uv tool install google-colab-cli && colab auth';

export type ColabGpuTier = 'T4' | 'L4' | 'A100' | 'H100' | 'TPU' | 'CPU';

export type ColabExternalEngine = 'comfyui' | 'sglang' | 'tela';

export type ColabDeployPreset = 'recommended' | 'yz-ultimate' | 'image-dual' | 'all-in-one' | 'fl2va' | 'ref2va';

export type ColabDeployMirror = 'default' | 'cn';

export type ColabDeployPhase =
  | 'idle'
  | 'probing'
  | 'installing_comfy'
  | 'downloading_models'
  | 'starting_server'
  | 'connecting_tunnel'
  | 'ready'
  | 'failed'
  | 'cancelled';

export interface ColabDeployInput {
  name?: string;
  preset?: ColabDeployPreset;
  mirror?: ColabDeployMirror;
  autoConnect?: boolean;
  forceSsh?: boolean;
}

export interface ColabDeployStatus {
  active: boolean;
  phase: ColabDeployPhase;
  sessionName: string | null;
  preset: ColabDeployPreset;
  mirror: ColabDeployMirror;
  step: string;
  logs: string[];
  startedAt: number | null;
  finishedAt: number | null;
  error: string | null;
  forwardedUrl: string | null;
  providerConnected: boolean;
  installedModels?: string[];
}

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
  deploy?: ColabDeployStatus;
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
  forceSsh?: boolean;
}

export const COLAB_DEFAULT_PORTS: Readonly<Record<ColabExternalEngine, number>> = Object.freeze({
  comfyui: 8188,
  sglang: 30000,
  tela: 8765,
});

export const COLAB_CLI_INSTALL_HINT = 'uv tool install google-colab-cli && colab auth';

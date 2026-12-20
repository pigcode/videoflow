import type {
  ColabCliDetection,
  ColabGpuTier,
  ColabSessionInfo,
} from '@shared/studio-types';

export type { ColabCliDetection, ColabGpuTier, ColabSessionInfo };

export interface ColabScriptRunRequest {
  name: string;
  gpu: ColabGpuTier;
  highMem?: boolean;
  scriptPath?: string | null;
  inlineScript?: string | null;
  prompt?: string;
  inputPaths?: string[];
  remoteOutDir?: string;
  localOutDir: string;
  keepRuntime: boolean;
  sessionReady?: boolean;
}

export interface ColabScriptRunResult {
  stdout: string;
  stderr: string;
  outputFiles: string[];
  stoppedAfterRun: boolean;
}

export interface ComputeRunner {
  readonly id: string;
  detect(): Promise<ColabCliDetection>;
  listSessions(): Promise<ColabSessionInfo[]>;
  startSession(opts: { name: string; gpu: ColabGpuTier; highMem?: boolean }): Promise<ColabSessionInfo>;
  getStatus(name: string): Promise<ColabSessionInfo>;
  stopSession(name: string): Promise<ColabSessionInfo>;
  startPortForward(opts: {
    name: string;
    remotePort?: number;
    localPort?: number;
    ensureSession?: boolean;
    gpu?: ColabGpuTier;
    highMem?: boolean;
  }): Promise<ColabSessionInfo>;
  stopPortForward(name: string): Promise<ColabSessionInfo | null>;
  upload(name: string, localPath: string, remotePath: string): Promise<void>;
  download(name: string, remotePath: string, localPath: string): Promise<void>;
  executeScript(req: ColabScriptRunRequest): Promise<ColabScriptRunResult>;
  disposeAll(): Promise<void>;
}

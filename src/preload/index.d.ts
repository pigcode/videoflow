import type { VideoflowApi } from '@shared/ipc';

declare global {
  interface Window {
    readonly videoflow: VideoflowApi;
  }
}

export {};

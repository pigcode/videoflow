import type { CanvasMutationOp } from './studio-types';

export const BRIDGE_LENGTHS = [22, 39, 56, 73, 90, 107, 124] as const;
export const BRIDGE_FPS = 24;
export const DEFAULT_BRIDGE_PROMPT =
  '保持同一主体、材质和光向。延续前镜头的运动，让相机平稳跟随，逐渐到达尾帧构图。全程连续拍摄，保持单一主体和自然环境声。';

export interface ShotBridgeRequest {
  seriesId: string;
  episodeId: string;
  canvasId: string;
  expectedRevision: string;
  nodeId: string;
  lengthFrames: number;
  keepDuration: boolean;
}

interface BoundaryFrame {
  title: string;
  assetPath: string;
  previewUrl?: string;
  cutSec: number;
}

export interface ShotBridgePreview {
  first: BoundaryFrame;
  last: BoundaryFrame;
  durationSec: number;
  addedSec: number;
  replacesTransition: boolean;
  nodeId: string;
  ops: CanvasMutationOp[];
}

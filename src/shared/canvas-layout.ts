import type { CanvasNode } from './studio-types';

export const VIDEO_CARD = { width: 292, height: 240 } as const;

export function estimateNodeSize(node: CanvasNode): { width: number; height: number } {
  switch (node.kind) {
    case 'Video':
      return !node.groupId &&
        node.video?.mode === 'T2v' &&
        !node.outputPath &&
        !node.takes.length &&
        !node.video.firstFrame &&
        !node.video.refImages.length
        ? { width: 350, height: 370 }
        : VIDEO_CARD;
    case 'Image':
      return { width: 252, height: 214 };
    case 'Audio':
      return { width: 252, height: 132 };
    case 'ColabPlugin':
      return { width: 288, height: 146 };
    case 'Stage3D':
      return { width: 272, height: 224 };
    case 'Director':
      return { width: 272, height: 180 };
    case 'Editor':
      return { width: 252, height: 180 };
    case 'Frame':
      return { width: node.frame?.width ?? 680, height: node.frame?.height ?? 380 };
    default:
      return { width: 272, height: 310 };
  }
}

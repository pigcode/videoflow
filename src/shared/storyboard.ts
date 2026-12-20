import type { CanvasDocument, CanvasNode, EpisodeRecord } from './studio-types';

/** A recorded camera guide is an upstream video asset, never an episode shot. */
export function isStoryboardShot(node: Pick<CanvasNode, 'kind' | 'stage3d'>) {
  return node.kind === 'Video' && node.stage3d?.role !== 'move';
}

/** Keep the original episode order for main. Older secondary canvases only recorded node order. */
export function storyboardOrder(episode: EpisodeRecord, canvas: CanvasDocument): string[] {
  const ids = canvas.id === 'main' ? episode.storyboardOrder : canvas.storyboardOrder;
  if (!ids) return canvas.nodes.filter(isStoryboardShot).map((n) => n.id);
  const helpers = new Set(canvas.nodes.filter((n) => n.stage3d?.role === 'move').map((n) => n.id));
  return ids.filter((id) => !helpers.has(id));
}

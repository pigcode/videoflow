import { inputPortForEdge, type CanvasEdge, type CanvasNode, type VideoNodeParams } from './studio-types';

export interface FrameSlot {
  port: 'first_frame' | 'last_frame';
  field: 'firstFrame' | 'lastFrame';
  label: '首帧' | '尾帧';
  edge?: CanvasEdge;
  path?: string;
  legacy?: boolean;
}

/** One order for the renderer, media preflight, timeline and batch export.
 * Explicit wires win. Older uploads were stored in the ordinary image list. */
export function frameSlots(node: CanvasNode, edges: CanvasEdge[]): FrameSlot[] {
  const video = node.video;
  if (!video || (video.mode !== 'Fl2va' && video.mode !== 'I2v')) return [];
  const slots: FrameSlot[] = [{ port: 'first_frame', field: 'firstFrame', label: '首帧' }];
  if (video.mode === 'Fl2va') slots.push({ port: 'last_frame', field: 'lastFrame', label: '尾帧' });
  const incoming = edges.filter((e) => e.toNodeId === node.id && e.toChannel === 'Image');
  for (const edge of incoming) {
    const port = inputPortForEdge(node, edge, incoming);
    const slot = slots.find((s) => s.port === port?.id);
    if (slot && !slot.edge) slot.edge = edge;
  }
  const legacy = video.refImages.filter((path) => path !== video.firstFrame && path !== video.lastFrame);
  for (const slot of slots) {
    if (slot.edge) continue;
    const direct = video[slot.field];
    if (direct) slot.path = direct;
    else if (legacy.length) {
      slot.path = legacy.shift();
      slot.legacy = true;
    }
  }
  return slots;
}

export function attachImage(node: CanvasNode, edges: CanvasEdge[], path: string): VideoNodeParams {
  const video = node.video;
  if (!video) throw new Error('请先选择视频节点');
  const slots = frameSlots(node, edges);
  if (slots.length) {
    const free = slots.find((slot) => !slot.edge && !slot.path);
    if (!free) throw new Error('帧已挂满，请先移除对应素材或在属性中更换');
    return { ...video, [free.field]: path };
  }
  if (video.refImages.includes(path)) return video;
  if (video.refImages.length >= 9) throw new Error('最多挂载 9 张参考图');
  return { ...video, refImages: [...video.refImages, path] };
}

export function frameWorkflow(video?: VideoNodeParams | null): boolean {
  return Boolean(
    video && !video.customWorkflowJson?.trim() && (video.mode === 'Fl2va' || video.mode === 'I2v'),
  );
}

export function withVideoMode(video: VideoNodeParams, mode: VideoNodeParams['mode']): VideoNodeParams {
  const next = { ...video, mode };
  if (
    next.modelId?.startsWith('minimax_h3_') ||
    (mode !== 'Lipsync' && /lipsync|infinitetalk/.test(next.modelId ?? ''))
  )
    next.modelId = null;
  if (frameWorkflow(next)) next.steps = 8;
  return next;
}

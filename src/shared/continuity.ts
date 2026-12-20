import { z } from 'zod';
import type { CanvasDocument, CanvasNode, CanvasMutationOp, EpisodeRecord, ShotMeta } from './studio-types';
import { stagePlan, sameCamera, type Stage3DSnapshot } from './staging';
import { uuidv7 } from './ids';

export const repairSchema = z.object({
  sourcePath: z.string().min(1),
  sourceIn: z.number().nonnegative(),
  startSec: z.number().nonnegative(),
  endSec: z.number().positive(),
  zoom: z.number().min(1).max(3).optional(),
  panX: z.number().min(0).max(1).optional(),
  panY: z.number().min(0).max(1).optional(),
});
export type PictureRepair = z.infer<typeof repairSchema>;
export const motionSchema = z.object({
  kind: z.enum(['pose', 'depth', 'rehearsal', 'dialogue']),
  path: z.string().min(1),
  strength: z.number().min(0.01).max(2),
  audioPath: z.string().min(1).max(512).optional(),
  actionGuide: z
    .object({ path: z.string().min(1).max(512), frame: z.number().int().min(1).max(3599) })
    .optional(),
  // First retained frame inside a longer motion-controlled take.
  anchorFrame: z.number().int().nonnegative().max(3599).optional(),
});
export type MotionGuide = z.infer<typeof motionSchema>;
export type ReviewTarget = 'keyframe' | 'take';
export type Decision = 'approved' | 'rejected';
export type CheckState = 'missing' | 'pending' | 'changed' | 'clear' | 'flagged' | Decision;
export type AlertKind = 'people' | 'gaze' | 'hands' | 'position' | 'background' | 'prop' | 'cut' | 'empty';
export interface ContinuityAlert {
  kind: AlertKind;
  message: string;
  atSec: number;
  untilSec: number;
}
export interface Inspection {
  checkedAt: string;
  samples: number;
  durationSec: number;
  alerts: ContinuityAlert[];
  suggestedEndSec?: number;
  summary: string;
}
export interface ReviewEntry {
  key: string;
  scan?: Inspection;
  decision?: Decision;
  note?: string;
  decidedAt?: string;
}
export interface ContinuityReview {
  keyframe?: ReviewEntry;
  take?: ReviewEntry;
  takeHistory?: ReviewEntry[];
}
export interface ReviewState {
  running?: boolean;
  error?: string;
  status: CheckState;
  scan?: Inspection;
  note?: string;
}
export interface ShotInputs {
  prompt: string;
  pictures: Array<{ name: string; path: string; slot: string }>;
  voices: Array<{ name: string; path: string; slot: string }>;
}
export interface ShotAssessment {
  inputs?: ShotInputs;
  nodeId: string;
  errors: string[];
  notes: string[];
  keyframe: ReviewState;
  take: ReviewState;
}
export interface ReviewRequest {
  seriesId: string;
  episodeId: string;
  canvasId: string;
  nodeId: string;
  expectedRevision: string;
}
export const statusLabel: Record<CheckState, string> = {
  missing: '未就绪',
  pending: '待审核',
  changed: '需重审',
  clear: '抽检通过',
  flagged: '有疑点',
  approved: '已确认',
  rejected: '需重拍',
};
export function selectedMedia(node: CanvasNode) {
  const take = node.takes.find((t) => t.takeId === node.selectedTakeId) ?? node.takes.at(-1);
  return take?.outputAssets[0] ?? node.outputPath ?? null;
}
export function selectedVideo(node: CanvasNode) {
  const path = selectedMedia(node);
  return path && /\.(mp4|webm|m4v|mov)$/i.test(path) ? path : null;
}
export function shotBefore(canvas: CanvasDocument, shot: CanvasNode) {
  const index = shot.shotMeta?.shotIndex;
  if (index === undefined) return undefined;
  return canvas.nodes.find((n) => n.kind === 'Video' && n.shotMeta?.shotIndex === index - 1);
}
export function backgroundCandidates(canvas: CanvasDocument, shot: CanvasNode) {
  const meta = shot.shotMeta,
    plan = meta?.blocking;
  if (!meta || !plan) return [];
  return canvas.nodes
    .filter((n) => {
      const earlier = n.shotMeta?.blocking;
      return (
        n.kind === 'Video' &&
        !!n.shotMeta &&
        n.shotMeta.shotIndex < meta.shotIndex &&
        !!earlier?.keyframePath &&
        sameCamera(earlier.view, plan.view)
      );
    })
    .sort((a, b) => b.shotMeta!.shotIndex - a.shotMeta!.shotIndex);
}
export function backgroundFrame(canvas: CanvasDocument, shot: CanvasNode) {
  const ref = shot.shotMeta?.blocking?.backgroundFrom;
  return ref
    ? (backgroundCandidates(canvas, shot).find((n) => n.id === ref)?.shotMeta?.blocking?.keyframePath ?? null)
    : undefined;
}

export function captureForNode(node: CanvasNode): Stage3DSnapshot | null {
  const view = node.stage3d;
  if (
    (node.kind !== 'Stage3D' && !(node.kind === 'Image' && view?.role === 'still')) ||
    !view?.view ||
    !view.snapshotId ||
    !view.snapshotPath
  )
    return null;
  return {
    id: view.snapshotId,
    assetRelPath: view.snapshotPath,
    view: view.view,
    label: node.title,
    createdAt: '',
  };
}
export function positionForNewNode(
  canvas: CanvasDocument,
  base: { x: number; y: number },
  width = 352,
  height = 332,
) {
  const cards = canvas.nodes.filter((n) => n.kind !== 'Frame');
  for (let step = 0; step <= cards.length + 1; step++) {
    const x = base.x + Math.floor(step / 4) * width,
      y = base.y + (step % 4) * height;
    if (
      !cards.some((n) => Math.abs(n.position.x - x) < width - 10 && Math.abs(n.position.y - y) < height - 10)
    )
      return { x, y };
  }
  return { x: cards.reduce((r, n) => Math.max(r, n.position.x + width), base.x), y: base.y };
}

export function nextStagePosition(canvas: CanvasDocument, sceneId: string) {
  const stages = canvas.nodes.filter((n) => n.kind === 'Stage3D' && n.stage3d?.sceneId === sceneId);
  const origin = stages[0]?.position ?? {
    x: canvas.nodes.length ? Math.min(...canvas.nodes.map((n) => n.position.x)) - 380 : 88,
    y: 88,
  };
  const y = stages.length ? Math.max(...stages.map((n) => n.position.y)) + 352 : origin.y;
  return positionForNewNode(canvas, { x: origin.x, y }, 368, 352);
}
export function shotWithStage(
  canvas: CanvasDocument,
  stageNode: CanvasNode,
  episode: EpisodeRecord,
  existing?: CanvasNode,
) {
  const snap = captureForNode(stageNode);
  if (!snap) throw new Error('需要先拍摄含机位数据的片场快照');
  const old = existing?.shotMeta?.blocking;
  const blocking = old?.snapshotId === snap.id ? { ...old } : stagePlan(snap);
  if (old && old.snapshotId !== snap.id && old.view.sceneId === blocking.view.sceneId) {
    blocking.beats = old.beats.map((beat) => ({
      ...beat,
      looks: { ...blocking.beats[0].looks, ...beat.looks },
    }));
    blocking.entry = old.entry;
  }
  const ops: CanvasMutationOp[] = [];
  const id = existing?.id ?? 'shot-' + uuidv7().slice(-10);
  const meta: ShotMeta = {
    shotIndex: 1,
    subtitles: [],
    dialogue: '',
    audioDuckBgm: true,
    ...existing?.shotMeta,
    sceneLabel: blocking.view.sceneName,
    blocking,
  };
  if (existing) {
    if (existing.kind !== 'Video' || !existing.video) throw new Error('请绑定到视频镜头');
    const video =
      existing.video.mode === 'T2v' ? { ...existing.video, mode: 'Ref2va' as const } : existing.video;
    ops.push({ type: 'updateNode', nodeId: id, patch: { shotMeta: meta, video } });
  } else {
    // Keep output resolution independent of the episode master. A full-HD
    // delivery should not silently double H3 render time for each draft.
    const { fps } = episode.master;
    const ratio = blocking.view.width / blocking.view.height;
    const scale = Math.min(1, 1344 / Math.max(blocking.view.width, blocking.view.height));
    const align = (n: number) => Math.max(32, Math.round((n * scale) / 32) * 32);
    const width = ratio === 1 ? Math.min(1024, align(blocking.view.width)) : align(blocking.view.width);
    const height = ratio === 1 ? width : align(blocking.view.height);
    ops.push({
      type: 'addNode',
      node: {
        id,
        kind: 'Video',
        title: blocking.view.camera.name,
        shotMeta: meta,
        position: positionForNewNode(canvas, { x: stageNode.position.x + 752, y: stageNode.position.y }),
        prompt: '遵循已审核的构图和调度，保持角色外观与现场光向，动作自然。',
        video: {
          mode: 'Ref2va',
          nativeAudio: true,
          steps: 4,
          seed: Math.floor(Math.random() * 900000) + 100000,
          width,
          height,
          fps,
          lengthFrames: Math.round(fps * 5),
          refImages: [],
          refAudios: [],
        },
      },
    });
  }
  return { nodeId: id, ops };
}

export interface BatchChoice {
  id: string;
  title: string;
  enabled: boolean;
  checked: boolean;
  reason: string;
  motion?: MotionGuide['kind'];
}
export function batchChoices(doc: CanvasDocument, results: ShotAssessment[]): BatchChoice[] {
  return doc.nodes
    .filter((n) => n.kind === 'Video' && n.video && n.stage3d?.role !== 'move')
    .sort((a, b) => (a.shotMeta?.shotIndex ?? 0) - (b.shotMeta?.shotIndex ?? 0))
    .map((n) => {
      const result = results.find((r) => r.nodeId === n.id);
      const locked = n.shotMeta?.blocking;
      const video = n.video!;
      const unsupported =
        video.offloadTarget === 'google_flow' ||
        !!video.customWorkflowJson?.trim() ||
        ['Extend', 'Lipsync'].includes(video.mode);
      const problem = unsupported
        ? '非离线 H3 模式'
        : locked
          ? result?.errors[0] || (!result || result.keyframe.status !== 'approved' ? '等待关键帧确认' : '')
          : '';
      const exists = !!selectedVideo(n);
      const reason = problem || (exists ? '已有视频，勾选后重拍' : locked ? '定帧已确认' : '自由镜头');
      return {
        id: n.id,
        title: n.title,
        enabled: !problem,
        checked: !problem && !exists,
        reason,
        motion: video.motion?.kind,
      };
    });
}
export function imageDraft(canvas: CanvasDocument, shot: CanvasNode) {
  const plan = shot.shotMeta?.blocking;
  if (!plan) throw new Error('还没有绑定机位');
  const source = canvas.nodes.find(
    (n) => n.stage3d?.snapshotId === plan.snapshotId && n.stage3d?.snapshotPath === plan.snapshotPath,
  );
  if (!source) throw new Error('该镜头的片场节点已移除，请重新选取快照');
  const id = 'frame-' + uuidv7().slice(-10);
  const actors = plan.view.actors.filter((a) => a.visible).sort((a, b) => a.x - b.x);
  const title = shot.title + ' · 定帧';
  const subject = actors.length ? '从左到右为' + actors.map((a) => a.name).join('、') : '只拍道具和动作细节';
  const prompt = `按第一张参考图的人物站位、透视、画幅和遮挡关系构图。人物与材质写实，不保留白模样式。${subject}。\n${shot.prompt}`;
  const ops: CanvasMutationOp[] = [
    {
      type: 'addNode',
      node: {
        id,
        title,
        prompt,
        kind: 'Image',
        entityIds: actors.flatMap((a) => (a.entityId ? [a.entityId] : [])),
        position: positionForNewNode(canvas, { x: source.position.x + 368, y: source.position.y }),
      },
    },
    {
      type: 'addEdge',
      edge: { fromNodeId: source.id, toNodeId: id, fromChannel: 'Image', toChannel: 'Image' },
    },
  ];
  return { id, ops };
}

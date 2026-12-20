import type { TakeInputs, VideoOrderRecord } from '@shared/studio-types';
import { motionSchema } from '@shared/continuity';
import { orderCanvasId } from '@shared/studio-types';
import type { VideoFlowDb } from '../db';
import { resolveAssetAbsPath } from '../studio/store';
import { computeInputFingerprint } from './fingerprint';

const pendingPath = (id: string) => `@order/${id}`;

/** A planned downstream order is pinned to the exact upstream orders approved
 * with it. Rewiring the canvas while a job runs cannot change its inputs. */
export function plannedOutput(order: VideoOrderRecord): string {
  return pendingPath(order.orderId);
}

function paths(value: unknown): string[] {
  return Array.isArray(value) ? value.map(String) : [];
}

export function takeInputs(order: VideoOrderRecord): TakeInputs | undefined {
  const p = order.payload;
  if (order.modelId !== 'minimax_h3_ref2va' || (order.steps !== 4 && !p.motion) || p.customWorkflowJson) return;
  return {
    ...(p.motion && typeof p.motion === 'object' ? { motion: motionSchema.parse(p.motion) } : {}),
    ...(typeof p.anchorIndex === 'number' ? { anchorIndex: p.anchorIndex } : {}),
    refImages: paths(p.refImages),
    refAudios: paths(p.refAudios),
    width: Number(p.width),
    height: Number(p.height),
    lengthFrames: Number(p.lengthFrames),
    fps: Number(p.fps),
    nativeAudio: p.nativeAudio !== false,
  };
}

export function mediaInputs(payload: Record<string, unknown>) {
  const motion = payload.motion ? motionSchema.parse(payload.motion) : undefined;
  return [
    ...paths(payload.refImages),
    ...paths(payload.refAudios),
    ...paths(payload.refVideos),
    ...[motion?.path, motion?.audioPath, motion?.actionGuide?.path].filter((s): s is string => !!s),
    ...(typeof payload.firstFrame === 'string' ? [payload.firstFrame] : []),
    ...(typeof payload.lastFrame === 'string' ? [payload.lastFrame] : []),
  ];
}

export function orderFingerprint(
  seriesRoot: string,
  providerId: string,
  modelId: string,
  p: Record<string, unknown>,
) {
  const pending = new Set(paths(p.dependencies).map(pendingPath));
  const files = mediaInputs(p);
  const motion = p.motion ? motionSchema.parse(p.motion) : undefined;
  return computeInputFingerprint(
    {
      modality: p.modality,
      nativeAudio: p.nativeAudio,
      imageCount: paths(p.refImages).length,
      audioCount: paths(p.refAudios).length,
      videoCount: paths(p.refVideos).length,
      ...(motion
        ? {
            controlKind: motion.kind,
            controlStrength: motion.strength,
            ...(motion.actionGuide ? { actionFrame: motion.actionGuide.frame } : {}),
            ...(motion.audioPath ? { guidedAudio: true } : {}),
            ...(motion.anchorFrame !== undefined ? { anchorFrame: motion.anchorFrame } : {}),
          }
        : {}),
      ...(typeof p.anchorIndex === 'number' ? { anchorIndex: p.anchorIndex } : {}),
      hasFirstFrame: Boolean(p.firstFrame),
      hasLastFrame: Boolean(p.lastFrame),
      providerId,
      modelId,
      mode: p.mode,
      prompt: p.prompt,
      steps: p.steps,
      seed: p.seed,
      width: p.width,
      height: p.height,
      lengthFrames: p.lengthFrames,
      fps: p.fps,
      customWorkflowJson: p.customWorkflowJson,
      ...(pending.size && { waitingFor: files.map((path) => (pending.has(path) ? path : null)) }),
    },
    files.filter((path) => !pending.has(path)).map((path) => resolveAssetAbsPath(seriesRoot, path)),
  );
}

export function bindSavedOutputs(order: VideoOrderRecord, db: VideoFlowDb): 'waiting' | 'failed' | 'ready' {
  const payload = order.payload;
  const dependencies = paths(payload.dependencies);
  if (!dependencies.length) return 'ready';
  const outputs = new Map<string, string>();
  for (const id of dependencies) {
    const parent = db.getOrder(id);
    if (
      !parent ||
      parent.seriesId !== order.seriesId ||
      parent.episodeId !== order.episodeId ||
      orderCanvasId(parent) !== orderCanvasId(order) ||
      ['Failed', 'ExpiredRuntime', 'Canceled'].includes(parent.status)
    )
      return 'failed';
    if (parent.status !== 'Saved') continue;
    const first = paths(parent.payload.outputAssets)[0];
    if (!first) return 'failed';
    outputs.set(pendingPath(id), first);
  }
  if (outputs.size !== dependencies.length) return 'waiting';
  const replace = (path: string) => outputs.get(path) ?? path;
  for (const key of ['refImages', 'refAudios', 'refVideos']) payload[key] = paths(payload[key]).map(replace);
  for (const key of ['firstFrame', 'lastFrame']) {
    const path = payload[key];
    if (typeof path === 'string') payload[key] = replace(path);
  }
  return 'ready';
}

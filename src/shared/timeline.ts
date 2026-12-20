import type {
  CanvasDocument,
  CanvasNode,
  EpisodeRecord,
  TimelineClipEdits,
  TimelineColorFilterPreset,
  TimelineTransitionPreset,
} from './studio-types';
import { frameSlots } from './frames';
import { inputPortForEdge } from './studio-types';
import { storyboardOrder } from './storyboard';

/** A blank board can start with dialogue. Only compare its length against real picture. */
export function dialogueTiming(video: number, audio: number, fps: number) {
  if (!(video > 0 && audio > 0 && fps > 0) || Math.abs(video - audio) * fps <= 1 + 1e-6) return null;
  return audio < video ? '尾部会补静音' : '超出部分会截去';
}

const MIN_SPEED = 0.25;
const MAX_SPEED = 4.0;
const MIN_TRANSITION_SEC = 0.1;
const MAX_TRANSITION_SEC = 3.0;
export const MIN_SPLIT_SOURCE_SPAN = 0.4;
const MIN_SPLIT_HALF_SEC = 0.2;
export const MIN_EFFECTIVE_DUR_SEC = 0.2;

export const SPEED_PRESETS = [0.5, 1, 1.5, 2] as const;

export const TRANSITION_OPTIONS: ReadonlyArray<{ value: TimelineTransitionPreset; label: string }> = [
  { value: 'none', label: '无' },
  { value: 'fade', label: '淡入淡出' },
  { value: 'dissolve', label: '叠化' },
  { value: 'wipeleft', label: '左擦除' },
];

export const TRANSITION_DURATION_OPTIONS = [0.3, 0.5, 1.0] as const;

export const COLOR_FILTER_OPTIONS: ReadonlyArray<{ value: TimelineColorFilterPreset; label: string }> = [
  { value: 'none', label: '无' },
  { value: 'warm', label: '暖调' },
  { value: 'cool', label: '冷调' },
  { value: 'bw', label: '黑白' },
  { value: 'cinematic', label: '电影' },
];

const VALID_TRANSITIONS = new Set<string>(TRANSITION_OPTIONS.map((o) => o.value));
const VALID_COLOR_FILTERS = new Set<string>(COLOR_FILTER_OPTIONS.map((o) => o.value));

export function round2(value: number): number {
  const r = Number(value.toFixed(2));
  return Object.is(r, -0) ? 0 : r;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function clampVolume(value: number, fallback = 0.8): number {
  if (!Number.isFinite(value)) return clamp(fallback, 0, 1);
  return round2(clamp(value, 0, 1));
}

export function clampClipEdits(
  edits: TimelineClipEdits,
  rawDurationSec: number,
): Required<TimelineClipEdits> {
  const rawDur = Number.isFinite(rawDurationSec) && rawDurationSec > 0 ? rawDurationSec : 0.5;
  const minSpan = Math.min(0.2, rawDur);

  const rawStart =
    typeof edits.trimStartSec === 'number' && Number.isFinite(edits.trimStartSec) ? edits.trimStartSec : 0;
  const trimStartSec = clamp(rawStart, 0, Math.max(0, rawDur - minSpan));

  const rawEnd =
    typeof edits.trimEndSec === 'number' && Number.isFinite(edits.trimEndSec) ? edits.trimEndSec : rawDur;
  const minEnd = Math.min(rawDur, trimStartSec + minSpan);
  const trimEndSec = clamp(rawEnd, minEnd, rawDur);

  const rawSpeed = typeof edits.speed === 'number' && Number.isFinite(edits.speed) ? edits.speed : 1;
  const speed = round2(clamp(rawSpeed, MIN_SPEED, MAX_SPEED));

  const transition: TimelineTransitionPreset =
    typeof edits.transition === 'string' && VALID_TRANSITIONS.has(edits.transition)
      ? (edits.transition as TimelineTransitionPreset)
      : 'none';

  const rawTrDur =
    typeof edits.transitionDurationSec === 'number' && Number.isFinite(edits.transitionDurationSec)
      ? edits.transitionDurationSec
      : 0.5;
  const transitionDurationSec = round2(clamp(rawTrDur, MIN_TRANSITION_SEC, MAX_TRANSITION_SEC));

  const colorFilter: TimelineColorFilterPreset =
    typeof edits.colorFilter === 'string' && VALID_COLOR_FILTERS.has(edits.colorFilter)
      ? (edits.colorFilter as TimelineColorFilterPreset)
      : 'none';

  return {
    trimStartSec,
    trimEndSec,
    speed,
    transition,
    transitionDurationSec,
    colorFilter,
  };
}

export function computeEffectiveClipDuration(
  rawDurationSec: number,
  edits?: TimelineClipEdits | null,
  outputFps?: number,
): number {
  const c = clampClipEdits(edits ?? {}, rawDurationSec);
  const trimmed = Math.max(0.1, c.trimEndSec - c.trimStartSec);
  const seconds = Math.max(MIN_EFFECTIVE_DUR_SEC, trimmed / c.speed);
  return outputFps ? Math.max(1, Math.round(seconds * outputFps)) / outputFps : seconds;
}

export function splitClipEdits(
  rawDurationSec: number,
  edits?: TimelineClipEdits | null,
  splitAtTimelineSec?: number,
): { left: Required<TimelineClipEdits>; right: Required<TimelineClipEdits> } | null {
  const c = clampClipEdits(edits ?? {}, rawDurationSec);
  const sourceSpan = c.trimEndSec - c.trimStartSec;
  if (sourceSpan < MIN_SPLIT_SOURCE_SPAN - 1e-6) {
    return null;
  }

  let splitSourceSec = (c.trimStartSec + c.trimEndSec) / 2;
  if (typeof splitAtTimelineSec === 'number' && Number.isFinite(splitAtTimelineSec)) {
    const candidate = c.trimStartSec + splitAtTimelineSec * c.speed;
    if (
      candidate >= c.trimStartSec + MIN_SPLIT_HALF_SEC - 1e-6 &&
      candidate <= c.trimEndSec - MIN_SPLIT_HALF_SEC + 1e-6
    ) {
      splitSourceSec = candidate;
    }
  }

  const clampedSplit = clamp(
    splitSourceSec,
    c.trimStartSec + MIN_SPLIT_HALF_SEC,
    c.trimEndSec - MIN_SPLIT_HALF_SEC,
  );

  return {
    left: {
      ...c,
      trimStartSec: c.trimStartSec,
      trimEndSec: clampedSplit,
      transition: 'none',
    },
    right: {
      ...c,
      trimStartSec: clampedSplit,
      trimEndSec: c.trimEndSec,
      transition: c.transition,
    },
  };
}

export function overlapSec(
  previous: number,
  next: number,
  transition?: TimelineClipEdits,
  outputFps?: number,
): number {
  if (!transition?.transition || transition.transition === 'none') return 0;
  const seconds = transition.transitionDurationSec ?? 0.5;
  const shorter = Math.min(previous, next);
  if (!outputFps) return Math.max(0, Math.min(seconds, shorter / 2 - 0.001));
  const maxFrames = Math.floor(Math.round(shorter * outputFps) / 2);
  return Math.max(0, Math.min(Math.round(seconds * outputFps), maxFrames)) / outputFps;
}

function primaryAsset(node?: CanvasNode): string | null {
  if (!node) return null;
  const take = node.takes.find((t) => t.takeId === node.selectedTakeId) ?? node.takes.at(-1);
  return take?.outputAssets[0] ?? node.outputPath ?? node.stage3d?.snapshotPath ?? null;
}

export interface ShotSpan {
  node: CanvasNode;
  index: number;
  startSec: number;
  rawDurSec: number;
  durSec: number;
  endSec: number;
  fps: number;
  edits: Required<TimelineClipEdits>;
  posterRel: string | null;
  videoRel: string | null;
  overlapSec: number;
}

/** Older clips stored a post-seek duration in lengthFrames. On the first explicit
 * edit preserve the full source span, including the head that was already trimmed. */
export function trimVideoPatch(span: ShotSpan, trimStartSec = span.edits.trimStartSec): Partial<CanvasNode> {
  const video = span.node.video;
  if (!video) return {};
  const legacy = span.node.shotMeta?.trimStartSec === undefined && (video.trimStartSec ?? 0) > 0;
  if (!legacy && trimStartSec === span.edits.trimStartSec) return {};
  return {
    video: {
      ...video,
      ...(legacy && { lengthFrames: Math.ceil(span.rawDurSec * span.fps - 1e-6) }),
      trimStartSec,
    },
  };
}

/** The overview, live monitor, timeline and both export entry points share this clock. */
export function timelineSpans(episode: EpisodeRecord, canvas: CanvasDocument): ShotSpan[] {
  const nodes = new Map(canvas.nodes.map((n) => [n.id, n]));
  const spans: ShotSpan[] = [];
  const outputFps = episode.master?.fps || 24;
  let cursorFrames = 0;
  for (const id of storyboardOrder(episode, canvas)) {
    const node = nodes.get(id);
    if (node?.kind !== 'Video') continue;
    const fps = node.video?.fps || 24;
    const legacyStart = Math.max(0, node.video?.trimStartSec ?? 0);
    const rawDurSec = Math.max(
      0.2,
      (node.video?.lengthFrames ?? 120) / fps + (node.shotMeta?.trimStartSec === undefined ? legacyStart : 0),
    );
    const edits = clampClipEdits(
      { ...node.shotMeta, trimStartSec: node.shotMeta?.trimStartSec ?? legacyStart },
      rawDurSec,
    );
    const durSec = computeEffectiveClipDuration(rawDurSec, edits, outputFps);
    const previous = spans.at(-1);
    const overlap = previous ? overlapSec(previous.durSec, durSec, previous.edits, outputFps) : 0;
    cursorFrames -= Math.round(overlap * outputFps);
    const startSec = cursorFrames / outputFps;
    cursorFrames += Math.round(durSec * outputFps);
    const asset = primaryAsset(node);
    const videoRel = asset && /\.(mp4|mov|webm|m4v)$/i.test(asset) ? asset : null;
    const edge = canvas.edges.find(
      (e) =>
        e.toNodeId === node.id &&
        e.toChannel === 'Image' &&
        inputPortForEdge(node, e, canvas.edges)?.id !== 'last_frame',
    );
    const [start] = frameSlots(node, canvas.edges);
    const posterRel =
      node.shotMeta?.blocking?.keyframePath ??
      (node.shotMeta?.blocking?.control ? node.shotMeta.blocking.snapshotPath : undefined) ??
      (start?.edge ? primaryAsset(nodes.get(start.edge.fromNodeId)) : start?.path) ??
      node.video?.refImages[0] ??
      primaryAsset(edge && nodes.get(edge.fromNodeId)) ??
      (videoRel ? null : asset);
    spans.push({
      node,
      index: spans.length,
      fps,
      rawDurSec,
      durSec,
      edits,
      startSec,
      endSec: cursorFrames / outputFps,
      posterRel,
      videoRel,
      overlapSec: overlap,
    });
  }
  return spans;
}

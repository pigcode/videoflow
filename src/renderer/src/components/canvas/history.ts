import {isStoryboardShot} from '@shared/storyboard';
import type {
  CanvasDocument,
  CanvasMutationOp,
  CanvasNode,
  PortChannel,
} from '@shared/studio-types';

interface HistoryBucket {
  past: CanvasDocument[];
  future: CanvasDocument[];
}

/**
 * Renderer-safe per-canvas undo/redo history stack.
 * Uses deep clones via structuredClone so external mutations cannot corrupt snapshots.
 */
export class CanvasHistoryStack {
  private readonly maxDepth: number;
  private readonly stacks = new Map<string, HistoryBucket>();

  constructor(maxDepth = 50) {
    this.maxDepth = Math.max(1, maxDepth);
  }

  private getOrCreate(key: string): HistoryBucket {
    let bucket = this.stacks.get(key);
    if (!bucket) {
      bucket = { past: [], future: [] };
      this.stacks.set(key, bucket);
    }
    return bucket;
  }

  push(key: string, doc: CanvasDocument): void {
    const bucket = this.getOrCreate(key);
    bucket.past.push(structuredClone(doc));
    while (bucket.past.length > this.maxDepth) {
      bucket.past.shift();
    }
    bucket.future = [];
  }

  undo(key: string, current: CanvasDocument): CanvasDocument | null {
    const bucket = this.stacks.get(key);
    if (!bucket || bucket.past.length === 0) {
      return null;
    }
    const prev = bucket.past.pop()!;
    bucket.future.push(structuredClone(current));
    while (bucket.future.length > this.maxDepth) {
      bucket.future.shift();
    }
    return structuredClone(prev);
  }

  redo(key: string, current: CanvasDocument): CanvasDocument | null {
    const bucket = this.stacks.get(key);
    if (!bucket || bucket.future.length === 0) {
      return null;
    }
    const next = bucket.future.pop()!;
    bucket.past.push(structuredClone(current));
    while (bucket.past.length > this.maxDepth) {
      bucket.past.shift();
    }
    return structuredClone(next);
  }

  canUndo(key: string): boolean {
    return (this.stacks.get(key)?.past.length ?? 0) > 0;
  }

  canRedo(key: string): boolean {
    return (this.stacks.get(key)?.future.length ?? 0) > 0;
  }

  clear(key: string): void {
    this.stacks.delete(key);
  }
}

function stableEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === undefined && b === undefined) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, idx) => stableEqual(item, b[idx]));
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(objA), ...Object.keys(objB)]);
  for (const k of keys) {
    if (!stableEqual(objA[k], objB[k])) return false;
  }
  return true;
}

function mergeClearedRecord<T extends Record<string, unknown>>(
  curr: T | null | undefined,
  next: T | null | undefined,
): T | null {
  if (next === null || next === undefined) return null;
  const result: Record<string, unknown> = { ...next };
  if (curr) {
    for (const key of Object.keys(curr)) {
      if (!(key in next) && curr[key] !== undefined && curr[key] !== null) {
        result[key] = null;
      }
    }
  }
  return result as T;
}

function toPersistedAddPayload(node: CanvasNode): Partial<CanvasNode> & { kind: CanvasNode['kind']; title: string } {
  return {
    id: node.id,
    kind: node.kind,
    title: node.title,
    position: structuredClone(node.position),
    prompt: node.prompt,
    textContent: node.textContent,
    outputPath: node.outputPath ?? null,
    entityIds: node.entityIds ? [...node.entityIds] : [],
    consistencyLock: node.consistencyLock ? structuredClone(node.consistencyLock) : null,
    compute: node.compute ? structuredClone(node.compute) : null,
    video: node.video ? structuredClone(node.video) : null,
    shotMeta: node.shotMeta ? structuredClone(node.shotMeta) : null,
    plugin: node.plugin ? structuredClone(node.plugin) : null,
    frame: node.frame ? structuredClone(node.frame) : null,
    groupId: node.groupId ?? null,
    abBranchLabel: node.abBranchLabel ?? null,
    stylePresets: node.stylePresets ? structuredClone(node.stylePresets) : null,
    directorNode: node.directorNode ? structuredClone(node.directorNode) : null,
    stage3d: node.stage3d ? structuredClone(node.stage3d) : null,
    takes: structuredClone(node.takes ?? []),
    selectedTakeId: node.selectedTakeId ?? null,
  };
}

/**
 * Computes ordered CanvasMutationOp steps to transition `current` into `target`.
 * Ordering: deleteEdge -> deleteNode -> addNode -> updateNode / selectTake -> setConsistencyLock -> addEdge.
 */
export function buildCanvasRestoreOps(
  current: CanvasDocument,
  target: CanvasDocument,
): CanvasMutationOp[] {
  const ops: CanvasMutationOp[] = [];
  const currNodes = new Map(current.nodes.map((n) => [n.id, n]));
  const targetNodes = new Map(target.nodes.map((n) => [n.id, n]));
  const edgeSig = (e: CanvasDocument['edges'][number]) =>
    `${e.id}|${e.fromNodeId}|${e.fromChannel}|${e.toNodeId}|${e.toChannel}|${e.toPortId ?? ''}`;
  const currEdgeSigs = new Set(current.edges.map(edgeSig));
  const targetEdgeSigs = new Set(target.edges.map(edgeSig));

  // 1. Delete edges not identically present in target (prevents dangling/cycle errors)
  for (const edge of current.edges) {
    if (!targetEdgeSigs.has(edgeSig(edge))) {
      ops.push({ type: 'deleteEdge', edgeId: edge.id });
    }
  }

  // 2. Delete nodes removed in target (or replaced with a different kind)
  for (const node of current.nodes) {
    const next = targetNodes.get(node.id);
    if (!next || next.kind !== node.kind) {
      ops.push({ type: 'deleteNode', nodeId: node.id });
    }
  }

  // 3. Add nodes missing in current (or re-add if kind changed)
  for (const [atIndex, node] of target.nodes.entries()) {
    const prev = currNodes.get(node.id);
    if (!prev || prev.kind !== node.kind) {
      ops.push({ type: 'addNode', node: toPersistedAddPayload(node), atIndex });
    }
  }

  // 4. Patch surviving nodes whose persisted fields changed
  for (const next of target.nodes) {
    const prev = currNodes.get(next.id);
    if (!prev || prev.kind !== next.kind) continue;

    const patch: Partial<CanvasNode> = {};
    if (prev.title !== next.title) patch.title = next.title;
    if (!stableEqual(prev.compute, next.compute)) patch.compute = next.compute ?? null;
    if (!stableEqual(prev.position, next.position)) patch.position = structuredClone(next.position);
    if (prev.prompt !== next.prompt) patch.prompt = next.prompt;
    if ((prev.textContent ?? '') !== (next.textContent ?? '') && prev.textContent !== next.textContent) {
      patch.textContent = next.textContent ?? '';
    }
    if ((prev.outputPath ?? null) !== (next.outputPath ?? null)) patch.outputPath = next.outputPath ?? null;
    if (!stableEqual(prev.entityIds ?? [], next.entityIds ?? [])) {
      patch.entityIds = next.entityIds ? [...next.entityIds] : [];
    }
    if (!stableEqual(prev.consistencyLock ?? null, next.consistencyLock ?? null)) {
      patch.consistencyLock = next.consistencyLock ? structuredClone(next.consistencyLock) : null;
    }
    if (!stableEqual(prev.video ?? null, next.video ?? null)) {
      patch.video = mergeClearedRecord(
        prev.video as unknown as Record<string, unknown> | null | undefined,
        next.video ? (structuredClone(next.video) as unknown as Record<string, unknown>) : null,
      ) as CanvasNode['video'];
    }
    if (!stableEqual(prev.shotMeta ?? null, next.shotMeta ?? null)) {
      patch.shotMeta = mergeClearedRecord(
        prev.shotMeta as unknown as Record<string, unknown> | null | undefined,
        next.shotMeta ? (structuredClone(next.shotMeta) as unknown as Record<string, unknown>) : null,
      ) as CanvasNode['shotMeta'];
    }
    if (!stableEqual(prev.plugin ?? null, next.plugin ?? null)) {
      patch.plugin = mergeClearedRecord(
        prev.plugin as unknown as Record<string, unknown> | null | undefined,
        next.plugin ? (structuredClone(next.plugin) as unknown as Record<string, unknown>) : null,
      ) as CanvasNode['plugin'];
    }
    if (!stableEqual(prev.frame ?? null, next.frame ?? null)) {
      patch.frame = mergeClearedRecord(
        prev.frame as unknown as Record<string, unknown> | null | undefined,
        next.frame ? (structuredClone(next.frame) as unknown as Record<string, unknown>) : null,
      ) as CanvasNode['frame'];
    }
    if ((prev.groupId ?? null) !== (next.groupId ?? null)) patch.groupId = next.groupId ?? null;
    if ((prev.abBranchLabel ?? null) !== (next.abBranchLabel ?? null)) {
      patch.abBranchLabel = next.abBranchLabel ?? null;
    }
    if (!stableEqual(prev.stylePresets ?? null, next.stylePresets ?? null)) {
      patch.stylePresets = mergeClearedRecord(
        prev.stylePresets as Record<string, unknown> | null | undefined,
        next.stylePresets ? (structuredClone(next.stylePresets) as Record<string, unknown>) : null,
      ) as CanvasNode['stylePresets'];
    }
    if (!stableEqual(prev.directorNode ?? null, next.directorNode ?? null)) {
      patch.directorNode = mergeClearedRecord(
        prev.directorNode as Record<string, unknown> | null | undefined,
        next.directorNode ? (structuredClone(next.directorNode) as Record<string, unknown>) : null,
      ) as CanvasNode['directorNode'];
    }
    if (!stableEqual(prev.stage3d ?? null, next.stage3d ?? null)) {
      patch.stage3d = mergeClearedRecord(
        prev.stage3d as unknown as Record<string, unknown> | null | undefined,
        next.stage3d ? (structuredClone(next.stage3d) as unknown as Record<string, unknown>) : null,
      ) as CanvasNode['stage3d'];
    }

    if (Object.keys(patch).length > 0) {
      ops.push({ type: 'updateNode', nodeId: next.id, patch });
    }

    if (
      (prev.selectedTakeId ?? null) !== (next.selectedTakeId ?? null) &&
      next.selectedTakeId &&
      next.takes.some((t) => t.takeId === next.selectedTakeId)
    ) {
      ops.push({ type: 'selectTake', nodeId: next.id, takeId: next.selectedTakeId });
    }
  }

  // 5. Document-level audio and consistency lock
  if (current.dialoguePath !== target.dialoguePath) {
    ops.push({ type: 'setDialogueTrack', path: target.dialoguePath ?? null });
  }
  if (!stableEqual(current.consistencyLock ?? null, target.consistencyLock ?? null)) {
    ops.push({
      type: 'setConsistencyLock',
      nodeId: null,
      lock: target.consistencyLock ? structuredClone(target.consistencyLock) : null,
    });
  }

  // 6. Add edges missing in current
  for (const [atIndex, edge] of target.edges.entries()) {
    if (!currEdgeSigs.has(edgeSig(edge))) {
      ops.push({
        type: 'addEdge',
        atIndex,
        edge: {
          id: edge.id,
          fromNodeId: edge.fromNodeId,
          fromChannel: edge.fromChannel,
          toNodeId: edge.toNodeId,
          toChannel: edge.toChannel,
          ...(edge.toPortId && { toPortId: edge.toPortId }),
        },
      });
    }
  }

  const orderedVideos = (doc: CanvasDocument) => doc.storyboardOrder ?? doc.nodes
    .filter(isStoryboardShot)
    .sort((a, b) => (a.shotMeta?.shotIndex ?? 0) - (b.shotMeta?.shotIndex ?? 0))
    .map(n => n.id);
  if (!stableEqual(orderedVideos(current), orderedVideos(target))) {
    ops.push({ type: 'reorderStoryboard', nodeIds: orderedVideos(target) });
  }
  return ops;
}

/**
 * Computes clamped top-left pixel coordinates for anchoring a floating prompt bar
 * centered horizontally beneath `anchor` (bottom-center of selected node).
 */
export function clampFloatingBarPosition(
  anchor: { x: number; y: number },
  barWidth: number,
  barHeight: number,
  container: { width: number; height: number },
  pad = 16,
  gapBelowNode = 14,
): { left: number; top: number } {
  const maxLeft = Math.max(pad, container.width - barWidth - pad);
  const maxTop = Math.max(pad, container.height - barHeight - pad);
  const desiredLeft = anchor.x - barWidth / 2;
  const desiredTop = anchor.y + gapBelowNode;
  return {
    left: Math.round(Math.min(maxLeft, Math.max(pad, desiredLeft))),
    top: Math.round(Math.min(maxTop, Math.max(pad, desiredTop))),
  };
}

/**
 * Returns a unique React Flow handle ID for a dynamic input port.
 * The first port of each channel keeps `in-<Channel>` for backwards compatibility
 * with existing edges; additional slots of the same channel use `in-<Channel>-<id>`.
 */
export function resolveInputHandleId(
  ports: ReadonlyArray<{ id: string; channel: PortChannel }>,
  index: number,
): string {
  const port = ports[index];
  if (!port) return 'in-Text';
  const priorSameChannel = ports
    .slice(0, index)
    .some((candidate) => candidate.channel === port.channel);
  return priorSameChannel ? `in-${port.channel}-${port.id}` : `in-${port.channel}`;
}

/**
 * Parses a PortChannel back from `in-<Channel>`, `in-<Channel>-<slot>`, or `out-<Channel>`.
 */
export function parsePortChannel(
  handleId: string | null | undefined,
  fallback: PortChannel,
): PortChannel {
  if (!handleId) return fallback;
  const match = /^(?:in|out)-(Text|Image|Video|Audio)(?:-.+)?$/.exec(handleId);
  if (match) {
    return match[1] as PortChannel;
  }
  return fallback;
}

/**
 * Evenly distributes vertical handle anchor percentages along a node card edge.
 */
export function getPortPercentTop(index: number, count: number): string {
  if (count <= 1) return '50%';
  const start = count >= 4 ? 22 : count === 3 ? 26 : 34;
  const end = 100 - start;
  const step = (end - start) / (count - 1);
  return `${Math.round(start + step * index)}%`;
}

type Position = CanvasNode['position'];

/** React Flow supplies absolute positions. Translate other group members exactly once. */
export function withGroupMembers(nodes: CanvasNode[], positions: Record<string, Position>): Record<string, Position> {
  const updates = { ...positions };
  const frames = new Map(nodes.filter(n => n.kind === 'Frame' && positions[n.id]).map(n => [n.id, n]));
  if (!frames.size) return updates;
  for (const child of nodes) {
    if (positions[child.id] || child.kind === 'Frame') continue;
    // Early starter canvases drew frames around their members without serializing groupId.
    const frame = child.groupId ? frames.get(child.groupId) : [...frames.values()].find(f =>
      f.id.startsWith('frame-') && child.position.x >= f.position.x && child.position.y >= f.position.y &&
      child.position.x < f.position.x + (f.frame?.width ?? 0) &&
      child.position.y < f.position.y + (f.frame?.height ?? 0));
    if (!frame) continue;
    updates[child.id] = {
      x: child.position.x + positions[frame.id].x - frame.position.x,
      y: child.position.y + positions[frame.id].y - frame.position.y,
    };
  }
  return updates;
}

import type { VideoflowApi } from '@shared/ipc';
import type { CanvasDocument, CanvasMutationOp, CanvasNode } from '@shared/studio-types';

type Saved = Awaited<ReturnType<VideoflowApi['mutateCanvas']>>;
interface EditChain {
  revisions: Set<string>;
  tail: Promise<Saved>;
}
const pending = new Map<string, EditChain>();
const keyFor = (doc: CanvasDocument) => JSON.stringify([doc.seriesId, doc.episodeId, doc.id]);

// Controls often provide a complete video/shot record. Only replay the fields the user
// actually changed when another control has already committed parts of the same record.
function applyLocalChanges(before: unknown, after: unknown, saved: unknown): unknown {
  if (JSON.stringify(before) === JSON.stringify(after)) return saved;
  if (
    Array.isArray(before) &&
    Array.isArray(after) &&
    Array.isArray(saved) &&
    before.length === after.length &&
    after.length === saved.length
  ) {
    return after.map((value, i) => applyLocalChanges(before[i], value, saved[i]));
  }
  if (
    before &&
    after &&
    saved &&
    typeof before === 'object' &&
    typeof after === 'object' &&
    typeof saved === 'object' &&
    !Array.isArray(before) &&
    !Array.isArray(after) &&
    !Array.isArray(saved)
  ) {
    const merged: Record<string, unknown> = { ...saved };
    for (const [key, value] of Object.entries(after))
      merged[key] = applyLocalChanges((before as Record<string, unknown>)[key], value, merged[key]);
    return merged;
  }
  return after;
}
function changedFields(
  op: CanvasMutationOp,
  original: CanvasDocument,
  saved: CanvasDocument,
): CanvasMutationOp {
  if (op.type !== 'updateNode') return op;
  const node = original.nodes.find((n) => n.id === op.nodeId);
  if (!node) return op;
  const patch: Partial<CanvasNode> = { ...op.patch };
  for (const key of [
    'video',
    'shotMeta',
    'plugin',
    'frame',
    'stage3d',
    'stylePresets',
    'directorNode',
  ] as const) {
    const previous = node[key];
    const next = patch[key];
    if (!previous || !next) continue;
    const entries = Object.entries(next).filter(
      ([field, value]) =>
        JSON.stringify(value) !== JSON.stringify((previous as Record<string, unknown>)[field]),
    );
    Object.assign(patch, { [key]: Object.fromEntries(entries) });
  }
  if (patch.shotMeta?.blocking && node.shotMeta?.blocking) {
    const latest = saved.nodes.find((n) => n.id === node.id)?.shotMeta?.blocking;
    if (
      latest &&
      latest.snapshotId === node.shotMeta.blocking.snapshotId &&
      latest.snapshotId === patch.shotMeta.blocking.snapshotId
    ) {
      patch.shotMeta.blocking = applyLocalChanges(
        node.shotMeta.blocking,
        patch.shotMeta.blocking,
        latest,
      ) as typeof latest;
    }
  }
  return { ...op, patch };
}

/** Only advance versions returned by this renderer's own in-flight edits. Never
 * reload and retry over changes from another window or a director tool. */
export function editCanvas(doc: CanvasDocument, ops: CanvasMutationOp[]): Promise<Saved> {
  const key = keyFor(doc);
  const previous = pending.get(key);
  const revisions = previous?.revisions ?? new Set([doc.revision]);
  const invoke = (version: string, changes: CanvasMutationOp[]) =>
    window.videoflow.mutateCanvas(doc.seriesId, doc.episodeId, version, changes, doc.id);
  const request = previous
    ? previous.tail.then((saved) => {
        if (!revisions.has(doc.revision)) return invoke(doc.revision, ops);
        return invoke(
          saved.canvas.revision,
          ops.map((op) => changedFields(op, doc, saved.canvas)),
        );
      })
    : invoke(doc.revision, ops);
  const tail = request
    .then((result) => {
      revisions.add(result.canvas.revision);
      return result;
    })
    .finally(() => {
      if (pending.get(key)?.tail === tail) pending.delete(key);
    });
  pending.set(key, { revisions, tail });
  return tail;
}

export async function waitForCanvasEdits(doc: CanvasDocument) {
  const key = keyFor(doc);
  let current = doc;
  while (pending.has(key)) {
    const edits = pending.get(key)!;
    const result = await edits.tail;
    if (edits.revisions.has(doc.revision)) current = result.canvas;
  }
  return current;
}

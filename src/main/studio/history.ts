import type { CanvasDocument } from '@shared/studio-types';

interface HistoryBucket {
  past: CanvasDocument[];
  future: CanvasDocument[];
}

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

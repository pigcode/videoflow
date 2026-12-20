import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import type {
  CanvasDocument,
  CanvasMutationOp,
  CanvasNode,
  PortChannel,
} from '@shared/studio-types';
import { getDynamicInputPorts } from '@shared/studio-types';

interface CanvasHistoryStackLike {
  push(key: string, doc: CanvasDocument): void;
  undo(key: string, current: CanvasDocument): CanvasDocument | null;
  redo(key: string, current: CanvasDocument): CanvasDocument | null;
  canUndo(key: string): boolean;
  canRedo(key: string): boolean;
  clear(key: string): void;
}

interface HistoryModule {
  CanvasHistoryStack: new (maxDepth?: number) => CanvasHistoryStackLike;
  buildCanvasRestoreOps: (current: CanvasDocument, target: CanvasDocument) => CanvasMutationOp[];
  clampFloatingBarPosition: (
    anchor: { x: number; y: number },
    barWidth: number,
    barHeight: number,
    container: { width: number; height: number },
    pad?: number,
    gapBelowNode?: number,
  ) => { left: number; top: number };
  getPortPercentTop: (index: number, count: number) => string;
  parsePortChannel: (handleId: string | null | undefined, fallback: PortChannel) => PortChannel;
  resolveInputHandleId: (
    ports: ReadonlyArray<{ id: string; channel: PortChannel }>,
    index: number,
  ) => string;
}

const RENDERER_ROOT = resolve(import.meta.dirname, '../src/renderer/src');
const HISTORY_MODULE_PATH = resolve(RENDERER_ROOT, 'components/canvas/history.ts');

let historyMod!: HistoryModule;

beforeAll(async () => {
  historyMod = (await import(HISTORY_MODULE_PATH)) as HistoryModule;
});

const OWNED_RENDERER_FILES = [
  'components/canvas/history.ts',
  'components/canvas/StudioNodes.tsx',
  'components/canvas/FloatingNodePromptBar.tsx',
  'components/canvas/CanvasWorkspace.tsx',
  'components/canvas/AssetDrawer.tsx',
  'components/canvas/NodeInspectorDrawer.tsx',
  'components/canvas/StoryboardView.tsx',
  'components/DirectorPanel.tsx',
] as const;

function makeNode(id: string, overrides: Partial<CanvasNode> = {}): CanvasNode {
  return {
    id,
    kind: 'Text',
    title: `Node ${id}`,
    position: { x: 100, y: 120 },
    prompt: '',
    takes: [],
    status: 'idle',
    stale: false,
    ...overrides,
  };
}

function makeDoc(revision: string, overrides: Partial<CanvasDocument> = {}): CanvasDocument {
  return {
    schemaVersion: 1,
    id: 'main',
    seriesId: 'series-1',
    episodeId: 'ep-1',
    revision,
    consistencyLock: null,
    nodes: [],
    edges: [],
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('CanvasHistoryStack (renderer-safe)', () => {
  it('supports push, undo, redo with deep-clone isolation', () => {
    const stack = new historyMod.CanvasHistoryStack();
    const key = 's1:e1:main';
    const d0 = makeDoc('r0', { nodes: [makeNode('n1', { title: 'Initial' })] });
    const d1 = makeDoc('r1', { nodes: [makeNode('n1', { title: 'Updated' })] });

    expect(stack.canUndo(key)).toBe(false);
    expect(stack.canRedo(key)).toBe(false);
    expect(stack.undo(key, d0)).toBeNull();
    expect(stack.redo(key, d0)).toBeNull();

    stack.push(key, d0);
    // Mutating original input after push must not affect stored snapshot
    d0.nodes[0].title = 'MutatedOutside';

    expect(stack.canUndo(key)).toBe(true);
    expect(stack.canRedo(key)).toBe(false);

    const undone = stack.undo(key, d1);
    expect(undone).not.toBeNull();
    expect(undone?.nodes[0].title).toBe('Initial');
    expect(stack.canUndo(key)).toBe(false);
    expect(stack.canRedo(key)).toBe(true);

    // Mutating returned undo doc must not corrupt redo snapshot
    undone!.nodes[0].title = 'MutatedReturn';
    const redone = stack.redo(key, makeDoc('r0'));
    expect(redone?.nodes[0].title).toBe('Updated');
    expect(stack.canUndo(key)).toBe(true);
    expect(stack.canRedo(key)).toBe(false);
  });

  it('clears redo future when pushing a new snapshot after undo', () => {
    const stack = new historyMod.CanvasHistoryStack();
    const key = 'k';
    stack.push(key, makeDoc('r0'));
    stack.push(key, makeDoc('r1'));
    expect(stack.undo(key, makeDoc('r2'))?.revision).toBe('r1');
    expect(stack.canRedo(key)).toBe(true);

    stack.push(key, makeDoc('r1-branch'));
    expect(stack.canRedo(key)).toBe(false);
    expect(stack.redo(key, makeDoc('r3'))).toBeNull();
  });

  it('enforces maxDepth cap for past and future stacks', () => {
    const stack = new historyMod.CanvasHistoryStack(3);
    const key = 'capped';
    stack.push(key, makeDoc('r0'));
    stack.push(key, makeDoc('r1'));
    stack.push(key, makeDoc('r2'));
    stack.push(key, makeDoc('r3'));
    stack.push(key, makeDoc('r4'));

    expect(stack.undo(key, makeDoc('r5'))?.revision).toBe('r4');
    expect(stack.undo(key, makeDoc('r4'))?.revision).toBe('r3');
    expect(stack.undo(key, makeDoc('r3'))?.revision).toBe('r2');
    expect(stack.undo(key, makeDoc('r2'))).toBeNull();
    expect(stack.canUndo(key)).toBe(false);
    expect(stack.canRedo(key)).toBe(true);
  });

  it('isolates buckets per canvas key and clears only the target key', () => {
    const stack = new historyMod.CanvasHistoryStack();
    stack.push('ep1:main', makeDoc('a0'));
    stack.push('ep1:alt', makeDoc('b0'));

    stack.clear('ep1:main');
    expect(stack.canUndo('ep1:main')).toBe(false);
    expect(stack.canUndo('ep1:alt')).toBe(true);
    expect(stack.undo('ep1:alt', makeDoc('b1'))?.revision).toBe('b0');
  });
});

describe('buildCanvasRestoreOps', () => {
  it('returns empty ops when only transient metadata or revision differs', () => {
    const a = makeDoc('r1', {
      nodes: [makeNode('n1', { status: 'running', stale: true, staleReason: 'x' })],
      updatedAt: '2026-01-01T00:00:00.000Z',
    });
    const b = makeDoc('r2', {
      nodes: [makeNode('n1', { status: 'idle', stale: false, staleReason: null })],
      updatedAt: '2026-01-02T00:00:00.000Z',
    });
    expect(historyMod.buildCanvasRestoreOps(a, b)).toEqual([]);
  });

  it('orders deleteEdge before deleteNode and addNode before addEdge', () => {
    const current = makeDoc('r2', {
      nodes: [makeNode('n1', { title: 'After' }), makeNode('n3')],
      edges: [{ id: 'e2', fromNodeId: 'n1', fromChannel: 'Text', toNodeId: 'n3', toChannel: 'Text' }],
    });
    const target = makeDoc('r1', {
      nodes: [makeNode('n1', { title: 'Before' }), makeNode('n2')],
      edges: [{ id: 'e1', fromNodeId: 'n1', fromChannel: 'Text', toNodeId: 'n2', toChannel: 'Text' }],
    });

    const ops = historyMod.buildCanvasRestoreOps(current, target);
    const types = ops.map((o) => o.type);
    expect(types.indexOf('deleteEdge')).toBeGreaterThanOrEqual(0);
    expect(types.indexOf('deleteEdge')).toBeLessThan(types.indexOf('deleteNode'));
    expect(types.indexOf('addNode')).toBeLessThan(types.indexOf('addEdge'));
    expect(types).toContain('updateNode');
  });

  it('clears removed stylePreset keys with explicit null and restores consistencyLock', () => {
    const current = makeDoc('r2', {
      consistencyLock: { entityIds: ['c1'], bibleIncluded: true },
      nodes: [makeNode('n1', { stylePresets: { style: '电影写实', color: '冷暖青橙' } })],
    });
    const target = makeDoc('r1', {
      consistencyLock: null,
      nodes: [makeNode('n1', { stylePresets: { style: '电影写实' } })],
    });
    const ops = historyMod.buildCanvasRestoreOps(current, target);
    const updateOp = ops.find((o) => o.type === 'updateNode');
    expect(updateOp).toBeDefined();
    if (updateOp?.type === 'updateNode') {
      expect(updateOp.patch.stylePresets).toEqual({ style: '电影写实', color: null });
    }
    expect(ops).toContainEqual({ type: 'setConsistencyLock', nodeId: null, lock: null });
  });
});

describe('Canvas UI geometry and port helpers', () => {
  it('clamps floating prompt bar inside container bounds', () => {
    const topLeft = historyMod.clampFloatingBarPosition({ x: 10, y: 10 }, 600, 220, { width: 1000, height: 700 }, 16);
    expect(topLeft.left).toBe(16);
    expect(topLeft.top).toBe(24);

    const bottomRight = historyMod.clampFloatingBarPosition({ x: 980, y: 690 }, 600, 220, { width: 1000, height: 700 }, 16);
    expect(bottomRight.left).toBe(384);
    expect(bottomRight.top).toBe(464);

    const centered = historyMod.clampFloatingBarPosition({ x: 500, y: 200 }, 600, 220, { width: 1000, height: 700 }, 16);
    expect(centered.left).toBe(200);
    expect(centered.top).toBe(214);
  });

  it('produces unique handle IDs for multi-slot channels like Fl2va and parses channels back', () => {
    const fl2vaPorts = getDynamicInputPorts({
      kind: 'Video',
      video: {
        mode: 'Fl2va',
        refImages: [],
        refAudios: [],
        nativeAudio: true,
        steps: 4,
        seed: 1,
        fps: 24,
        lengthFrames: 96,
        width: 1280,
        height: 720,
      },
    });
    const ids = fl2vaPorts.map((_, idx) => historyMod.resolveInputHandleId(fl2vaPorts, idx));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids[1]).toBe('in-Image');
    expect(ids[2]).toBe('in-Image-last_frame');
    expect(historyMod.parsePortChannel(ids[1], 'Text')).toBe('Image');
    expect(historyMod.parsePortChannel(ids[2], 'Text')).toBe('Image');
    expect(historyMod.parsePortChannel('out-Video', 'Text')).toBe('Video');
    expect(historyMod.parsePortChannel('unknown', 'Audio')).toBe('Audio');
  });

  it('computes centered and evenly distributed vertical port percentages', () => {
    expect(historyMod.getPortPercentTop(0, 1)).toBe('50%');
    expect(historyMod.getPortPercentTop(0, 3)).toBe('26%');
    expect(historyMod.getPortPercentTop(1, 3)).toBe('50%');
    expect(historyMod.getPortPercentTop(2, 3)).toBe('74%');
  });
});

describe('Canvas UI static hygiene and contract checks', () => {
  const forbiddenImportRe = /from\s+['"](?:\.\.?\/.*main\/|src\/main\/|node:|electron['"])/;
  const hardcodedHexRe = /(?:^|[\s:'"`(,])#[0-9a-fA-F]{3,8}\b/gm;
  const homePathPrefix = ['/', 'Users', '/'].join('');
  const forbiddenStrings = [
    homePathPrefix,
    ['videoflow', 'workspace'].join('-'),
    ['videoflow', 'server'].join('-'),
    ['npm', 'mirror'].join(''),
  ];

  for (const rel of OWNED_RENDERER_FILES) {
    it(`${rel} has zero src/main, node:*, electron imports, zero hardcoded #hex, and zero forbidden strings`, () => {
      const content = readFileSync(resolve(RENDERER_ROOT, rel), 'utf8');
      expect(content).not.toMatch(forbiddenImportRe);
      expect(content.match(hardcodedHexRe) ?? []).toEqual([]);
      for (const bad of forbiddenStrings) {
        expect(content).not.toContain(bad);
      }
    });
  }

  it('StudioNodes registers all 10 node kinds and uses dynamic input ports + neutral selection token', () => {
    const src = readFileSync(resolve(RENDERER_ROOT, 'components/canvas/StudioNodes.tsx'), 'utf8');
    expect(src).toContain('getDynamicInputPorts');
    expect(src).toContain('@shared/studio-types');
    expect(src).toContain('--line-selected');
    expect(src).toContain('vf-port-plus');
    for (const kind of ['Text', 'Script', 'Director', 'Image', 'Video', 'Audio', 'Editor', 'Stage3D', 'ColabPlugin', 'Frame']) {
      expect(src).toMatch(new RegExp(`\\b${kind}:`));
    }
  });

  it('CanvasWorkspace wires AnimatedGlowEdge, 16px dots, onboarding cards, and required Wave 2B props', () => {
    const src = readFileSync(resolve(RENDERER_ROOT, 'components/canvas/CanvasWorkspace.tsx'), 'utf8');
    expect(src).toContain('AnimatedGlowEdge');
    expect(src).toContain("type: 'glow'");
    expect(src).toContain('gap={16}');
    expect(src).toContain('size={1}');
    expect(src).toContain('vf-otv-card');
    expect(src).toContain('externalPanel');
    expect(src).toContain('hideLeftDock');
    expect(src).toContain('historyActionRef');
    expect(src).toContain('previewsByNode');
    expect(src).toContain('canvasId');
  });

  it('DirectorPanel and NodeInspectorDrawer include required Wave 2B features', () => {
    const dp = readFileSync(resolve(RENDERER_ROOT, 'components/DirectorPanel.tsx'), 'utf8');
    expect(dp).toContain('w-[405px]');
    expect(dp).toContain('vf-agent-orb');
    expect(dp).toContain('onToggleDock');
    expect(dp).toContain('initialPrompt');
    expect(dp).toContain('onInitialPromptConsumed');

    const insp = readFileSync(resolve(RENDERER_ROOT, 'components/canvas/NodeInspectorDrawer.tsx'), 'utf8');
    expect(insp).toContain('duplicateAsAbBranch');
    expect(insp).toContain('directorNode');
    expect(insp).toContain('stage3d');
  });

  it('StudioNodes anchors port handles flush at card borders with hover-bridge instead of -24px offsets', () => {
    const src = readFileSync(resolve(RENDERER_ROOT, 'components/canvas/StudioNodes.tsx'), 'utf8');
    expect(src).toContain('vf-port-anchor');
    expect(src).toContain('vf-port-bridge');
    expect(src).toContain('vf-port-plus');
    expect(src).not.toContain('left: -24');
    expect(src).not.toContain('right: -24');
  });

  it('CanvasWorkspace wires edge selection, valid connections, connecting state, and symmetric starter spacing', () => {
    const src = readFileSync(resolve(RENDERER_ROOT, 'components/canvas/CanvasWorkspace.tsx'), 'utf8');
    expect(src).toContain('onEdgeClick');
    expect(src).toContain('isValidConnection');
    expect(src).toContain('connectionRadius');
    expect(src).toContain('vf-connecting');
    expect(src).toContain('frame: { width: 720, height: 390 }');
    expect(src).toContain('position: { x: 1214, y: 146 }');
  });
});

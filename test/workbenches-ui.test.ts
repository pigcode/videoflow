import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type {
  InteractiveStory,
  RemakeShot,
  Stage3DCamera,
  Vec3,
} from '@shared/ipc';
import type {
  CanvasDocument,
  EpisodeRecord,
  SeriesDetail,
  TimelineClipEdits,
} from '@shared/studio-types';

const ROOT = resolve(import.meta.dirname, '..');
const TIMELINE_PATH = resolve(ROOT, 'src/renderer/src/components/TimelineEditor.tsx');
const STAGE3D_PATH = resolve(ROOT, 'src/renderer/src/components/workbenches/Stage3DWorkbench.tsx');
const REMAKE_PATH = resolve(ROOT, 'src/renderer/src/components/workbenches/RemakeWorkbench.tsx');
const INTERACTIVE_PATH = resolve(ROOT, 'src/renderer/src/components/workbenches/InteractiveWorkbench.tsx');
const THIS_TEST_PATH = resolve(import.meta.dirname, 'workbenches-ui.test.ts');

const ALL_TSX_PATHS = [TIMELINE_PATH, STAGE3D_PATH, REMAKE_PATH, INTERACTIVE_PATH];
const STRICT_NO_HEX_PATHS = [TIMELINE_PATH, REMAKE_PATH, INTERACTIVE_PATH];

const HEX_COLOR_RE = /#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\b/g;
const MAIN_IMPORT_RE = /(?:from\s+['"]|import\s*\(\s*['"]|require\s*\(\s*['"])(?:[^'"]*\/)?(?:src\/main|main\/|node:)/g;

const FORBIDDEN_SUBSTRINGS = [
  `/${'Users'}/`,
  `${'videoflow'}-${'workspace'}`,
  `${'videoflow'}-${'server'}`,
  `${'npm'}${'mirror'}`,
];

function stripLineAndBlockComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function makeFixtureEpisode(): {
  detail: SeriesDetail;
  episode: EpisodeRecord;
  canvas: CanvasDocument;
} {
  const now = '2026-01-01T00:00:00.000Z';
  const detail: SeriesDetail = {
    index: {
      seriesId: 'ser-1',
      name: '测试剧集',
      rootPath: '/virtual/ser-1',
      status: 'ok',
      lastOpenedAt: 1,
      createdAt: 1,
    },
    series: {
      schemaVersion: 1,
      id: 'ser-1',
      name: '测试剧集',
      slug: 'test-series',
      defaults: {
        width: 1280,
        height: 720,
        fps: 24,
        aspectRatio: '16:9',
        defaultSteps: 8,
        defaultLengthFrames: 96,
      },
      episodes: [],
      createdAt: now,
      updatedAt: now,
    },
    entities: [],
    batches: [],
    brollAssets: [],
    sceneAssets: [],
    voiceAssets: [],
    bibleExcerpt: '',
  };

  const episode: EpisodeRecord = {
    schemaVersion: 1,
    id: 'ep-1',
    seriesId: 'ser-1',
    title: '第 1 集',
    episodeNumber: 1,
    storyboardOrder: ['shot-1'],
    master: {
      width: 1280,
      height: 720,
      fps: 24,
      subtitleMode: 'hard_png_overlay',
      loudnessLufs: -16,
      bgmPath: null,
      bgmVolume: 0.35,
      sfxPath: null,
      sfxVolume: 0.8,
    },
    exports: [],
    stats: { totalCostUsd: 0, totalComputeUnits: 0 },
    createdAt: now,
    updatedAt: now,
  };

  const canvas: CanvasDocument = {
    schemaVersion: 1,
    id: 'main',
    seriesId: 'ser-1',
    episodeId: 'ep-1',
    revision: 'rev-1',
    nodes: [
      {
        id: 'shot-1',
        kind: 'Video',
        title: '开场雨夜',
        position: { x: 0, y: 0 },
        prompt: 'rainy street',
        video: {
          mode: 'T2v',
          refImages: [],
          refAudios: [],
          nativeAudio: true,
          steps: 8,
          seed: 42,
          fps: 24,
          lengthFrames: 96,
          width: 1280,
          height: 720,
        },
        shotMeta: {
          shotIndex: 1,
          sceneLabel: 'S01',
          dialogue: '',
          subtitles: [],
          audioDuckBgm: true,
        },
        takes: [],
        status: 'idle',
        stale: false,
      },
    ],
    edges: [],
    updatedAt: now,
  };

  return { detail, episode, canvas };
}

describe('workbenches-ui static guards', () => {
  it('contains all 4 owned TSX component files', () => {
    for (const filePath of ALL_TSX_PATHS) {
      expect(existsSync(filePath), `Missing ${filePath}`).toBe(true);
    }
  });

  it('never imports from src/main/* or node:* in renderer TSX files', () => {
    for (const filePath of ALL_TSX_PATHS) {
      const src = stripLineAndBlockComments(readFileSync(filePath, 'utf8'));
      const matches = src.match(MAIN_IMPORT_RE) ?? [];
      expect(matches, `Forbidden import in ${filePath}: ${matches.join(', ')}`).toEqual([]);
    }
  });

  it('contains zero hardcoded #hex colors in TimelineEditor, RemakeWorkbench, InteractiveWorkbench', () => {
    for (const filePath of STRICT_NO_HEX_PATHS) {
      const src = stripLineAndBlockComments(readFileSync(filePath, 'utf8'));
      const matches = src.match(HEX_COLOR_RE) ?? [];
      expect(matches, `Hardcoded hex in ${filePath}: ${matches.join(', ')}`).toEqual([]);
    }
  });

  it('contains zero hardcoded #hex colors inside JSX style/className chrome in Stage3DWorkbench', () => {
    const src = stripLineAndBlockComments(readFileSync(STAGE3D_PATH, 'utf8'));
    const styleBlocks = src.match(/style=\{\{[\s\S]*?\}\}/g) ?? [];
    for (const block of styleBlocks) {
      const matches = block.match(HEX_COLOR_RE) ?? [];
      expect(matches, `Hardcoded hex in Stage3DWorkbench style block: ${block}`).toEqual([]);
    }
    const classBlocks = src.match(/className=(?:"[^"]*"|\{`[\s\S]*?`\})/g) ?? [];
    for (const block of classBlocks) {
      const matches = block.match(HEX_COLOR_RE) ?? [];
      expect(matches, `Hardcoded hex in Stage3DWorkbench className: ${block}`).toEqual([]);
    }
    expect(src).toContain('data-theme');
  });

  it('contains zero forbidden path/workspace/mirror strings across all 5 owned files', () => {
    for (const filePath of [...ALL_TSX_PATHS, THIS_TEST_PATH]) {
      const src = readFileSync(filePath, 'utf8');
      for (const token of FORBIDDEN_SUBSTRINGS) {
        expect(src.includes(token), `Forbidden token "${token}" in ${filePath}`).toBe(false);
      }
    }
  });

  it('uses the real preload IPC method simulateInteractiveStory (not simulatePlaythrough)', () => {
    const src = readFileSync(INTERACTIVE_PATH, 'utf8');
    expect(src).toContain('simulateInteractiveStory');
    expect(src).not.toContain('window.videoflow.simulatePlaythrough');
  });
});

describe('TimelineEditor helpers and SSR render', () => {
  it('clamps clip trim, speed, transition, and color filter edits safely', async () => {
    const mod = (await import(TIMELINE_PATH)) as {
      clampClipEdits: (edits: TimelineClipEdits, rawDurationSec: number) => Required<TimelineClipEdits>;
    };

    expect(mod.clampClipEdits({}, 4)).toEqual({
      trimStartSec: 0,
      trimEndSec: 4,
      speed: 1,
      transition: 'none',
      transitionDurationSec: 0.5,
      colorFilter: 'none',
    });

    const clamped = mod.clampClipEdits(
      {
        trimStartSec: -2,
        trimEndSec: 99,
        speed: 10,
        transition: 'unknown' as TimelineClipEdits['transition'],
        transitionDurationSec: 0.01,
        colorFilter: 'invalid' as TimelineClipEdits['colorFilter'],
      },
      4,
    );
    expect(clamped).toEqual({
      trimStartSec: 0,
      trimEndSec: 4,
      speed: 4,
      transition: 'none',
      transitionDurationSec: 0.1,
      colorFilter: 'none',
    });

    const inverted = mod.clampClipEdits({ trimStartSec: 3.5, trimEndSec: 1.0, speed: 0.05 }, 4);
    expect(inverted.trimStartSec).toBe(3.5);
    expect(inverted.trimEndSec).toBeGreaterThanOrEqual(3.7);
    expect(inverted.trimEndSec).toBeLessThanOrEqual(4);
    expect(inverted.speed).toBe(0.25);

    const pastEnd = mod.clampClipEdits({ trimStartSec: 10, trimEndSec: 12 }, 4);
    expect(pastEnd.trimStartSec).toBeLessThan(4);
    expect(pastEnd.trimEndSec).toBe(4);
  });

  it('computes effective clip duration with trim and speed', async () => {
    const mod = (await import(TIMELINE_PATH)) as {
      computeEffectiveClipDuration: (rawDurationSec: number, edits?: TimelineClipEdits | null) => number;
    };

    expect(mod.computeEffectiveClipDuration(4)).toBe(4);
    expect(mod.computeEffectiveClipDuration(4, { trimStartSec: 1, trimEndSec: 3, speed: 2 })).toBe(1);
    expect(mod.computeEffectiveClipDuration(4, { trimStartSec: 0, trimEndSec: 4, speed: 0.5 })).toBe(8);
    expect(mod.computeEffectiveClipDuration(0.3, { speed: 4 })).toBeGreaterThanOrEqual(0.2);
  });

  it('splits a clip into two contiguous trimmed halves in source time', async () => {
    const mod = (await import(TIMELINE_PATH)) as {
      splitClipEdits: (
        rawDurationSec: number,
        edits?: TimelineClipEdits | null,
        splitAtTimelineSec?: number,
      ) => { left: Required<TimelineClipEdits>; right: Required<TimelineClipEdits> } | null;
    };

    const mid = mod.splitClipEdits(4, { transition: 'fade', colorFilter: 'warm' });
    expect(mid).not.toBeNull();
    expect(mid!.left.trimStartSec).toBe(0);
    expect(mid!.left.trimEndSec).toBe(2);
    expect(mid!.right.trimStartSec).toBe(2);
    expect(mid!.right.trimEndSec).toBe(4);
    expect(mid!.left.transition).toBe('none');
    expect(mid!.right.transition).toBe('fade');
    expect(mid!.left.colorFilter).toBe('warm');
    expect(mid!.right.colorFilter).toBe('warm');

    // Timeline offset 0.5s at 2x speed equals 1.0s into trimmed source [1, 5] -> split at 2.0s
    const atPlayhead = mod.splitClipEdits(6, { trimStartSec: 1, trimEndSec: 5, speed: 2 }, 0.5);
    expect(atPlayhead).not.toBeNull();
    expect(atPlayhead!.left.trimStartSec).toBe(1);
    expect(atPlayhead!.left.trimEndSec).toBe(2);
    expect(atPlayhead!.right.trimStartSec).toBe(2);
    expect(atPlayhead!.right.trimEndSec).toBe(5);

    // Too short to split
    expect(mod.splitClipEdits(4, { trimStartSec: 1, trimEndSec: 1.3 })).toBeNull();
  });

  it('maps preview CSS filters and clamps audio volume', async () => {
    const mod = (await import(TIMELINE_PATH)) as {
      getPreviewCssFilter: (preset?: TimelineClipEdits['colorFilter']) => string;
      clampVolume: (value: number, fallback?: number) => number;
    };

    expect(mod.getPreviewCssFilter('none')).toBe('none');
    expect(mod.getPreviewCssFilter('bw')).toContain('grayscale');
    expect(mod.getPreviewCssFilter('warm')).not.toBe('none');
    expect(mod.getPreviewCssFilter('cool')).not.toBe('none');
    expect(mod.getPreviewCssFilter('cinematic')).not.toBe('none');
    expect(mod.clampVolume(-0.2)).toBe(0);
    expect(mod.clampVolume(1.8)).toBe(1);
    expect(mod.clampVolume(Number.NaN, 0.7)).toBe(0.7);
  });

  it('renders 3 audio tracks (A1 VO, A2 BGM, A3 SFX) and clip edit controls on selection', async () => {
    const { TimelineEditor } = await import(TIMELINE_PATH);
    const { detail, episode, canvas } = makeFixtureEpisode();
    canvas.nodes[0].outputPath = 'a.mp4';
    for (const id of ['shot-2', 'shot-3']) {
      canvas.nodes.push({ ...canvas.nodes[0], id, outputPath: id + '.mp4' });
      episode.storyboardOrder.push(id);
    }
    const noop = () => {};

    const html = renderToStaticMarkup(
      React.createElement(TimelineEditor, {
        detail,
        episode,
        canvas,
        selectedNodeId: 'shot-1',
        mediaProgress: null,
        layoutMode: 'expanded',
        onSelectNode: noop,
        onInspectNode: noop,
        onCanvasUpdated: noop,
        onEpisodeUpdated: noop,
        onNotify: noop,
      }),
    );

    expect(html).toContain('A1 VO');
    expect(html).toContain('A2 BGM');
    expect(html).toContain('A3 SFX');
    expect(html).toContain('分割');
    expect(html).toContain('衔接镜头');
    // Only the current clip and the next one are warmed up. The strip uses metadata thumbnails.
    expect(html.match(/<video [^>]*preload="auto"/g)).toHaveLength(2);
    expect(html).toContain('用当前镜尾帧与下一镜首帧衔接');
    expect(html).toContain('0.5x');
    expect(html).toContain('淡入淡出');
    expect(html).toContain('电影');
  });
});

describe('Stage3DWorkbench helpers and SSR render', () => {
  it('exposes exact theme clear hex colors and angle conversions', async () => {
    const mod = (await import(STAGE3D_PATH)) as {
      STAGE3D_CLEAR_HEX: Record<'dark' | 'light', string>;
      radToDeg: (rad: number) => number;
      degToRad: (deg: number) => number;
    };

    expect(mod.STAGE3D_CLEAR_HEX).toEqual({ dark: '#191919', light: '#ededf0' });
    expect(mod.radToDeg(-Math.PI / 2)).toBeCloseTo(-90, 1);
    expect(mod.degToRad(90)).toBeCloseTo(Math.PI / 2, 4);
  });

  it('orbits and zooms camera around target without NaN or flipping', async () => {
    const mod = (await import(STAGE3D_PATH)) as {
      orbitCamera: (camera: Stage3DCamera, deltaX: number, deltaY: number) => Stage3DCamera;
      zoomCamera: (camera: Stage3DCamera, deltaY: number) => Stage3DCamera;
      projectPointToCanvas: (
        point: Vec3,
        camera: Stage3DCamera,
        width: number,
        height: number,
      ) => { x: number; y: number; depth: number } | null;
    };

    const cam: Stage3DCamera = { pos: [0, 2, 6], target: [0, 1, 0], fov: 45 };
    const dist = (a: Vec3, b: Vec3) =>
      Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

    const orbited = mod.orbitCamera(cam, 120, -4000);
    expect(orbited.pos.every(Number.isFinite)).toBe(true);
    expect(dist(orbited.pos, orbited.target)).toBeCloseTo(dist(cam.pos, cam.target), 3);
    expect(orbited.target).toEqual(cam.target);

    const zoomedIn = mod.zoomCamera(cam, -50000);
    expect(dist(zoomedIn.pos, zoomedIn.target)).toBeGreaterThanOrEqual(1.19);
    const zoomedOut = mod.zoomCamera(cam, 50000);
    expect(dist(zoomedOut.pos, zoomedOut.target)).toBeLessThanOrEqual(40.01);

    const projected = mod.projectPointToCanvas([0, 1, 0], cam, 800, 600);
    expect(projected).not.toBeNull();
    expect(projected!.x).toBeCloseTo(400, 1);
    expect(projected!.y).toBeCloseTo(300, 1);

    const behind = mod.projectPointToCanvas([0, 2, 20], cam, 800, 600);
    expect(behind).toBeNull();
  });

  it('renders cleanly in SSR without WebGL or window', async () => {
    const { Stage3DWorkbench } = await import(STAGE3D_PATH);
    const html = renderToStaticMarkup(
      React.createElement(Stage3DWorkbench, { seriesId: 'ser-1', episodeId: 'ep-1' }),
    );
    expect(html).toContain('3D');
    expect(html).toContain('保存场景');
    expect(html).toContain('拍摄快照');
  });
});

describe('RemakeWorkbench helpers and SSR render', () => {
  it('clamps sensitivity threshold, formats timecodes, and summarizes shot statuses', async () => {
    const mod = (await import(REMAKE_PATH)) as {
      clampRemakeThreshold: (value: number) => number;
      formatTimecode: (sec: number) => string;
      summarizeRemakeShots: (shots: RemakeShot[]) => {
        pending: number;
        approved: number;
        skip: number;
        total: number;
      };
    };

    expect(mod.clampRemakeThreshold(0.01)).toBe(0.15);
    expect(mod.clampRemakeThreshold(0.99)).toBe(0.65);
    expect(mod.clampRemakeThreshold(Number.NaN)).toBe(0.35);
    expect(mod.clampRemakeThreshold(0.42)).toBe(0.42);

    expect(mod.formatTimecode(0)).toBe('0.0s');
    expect(mod.formatTimecode(2.44)).toBe('2.4s');
    expect(mod.formatTimecode(-3)).toBe('0.0s');

    const shots: RemakeShot[] = [
      { id: '1', index: 1, startSec: 0, endSec: 2, durationSec: 2, notes: '', promptDraft: '', status: 'approved' },
      { id: '2', index: 2, startSec: 2, endSec: 4, durationSec: 2, notes: '', promptDraft: '', status: 'pending' },
      { id: '3', index: 3, startSec: 4, endSec: 5, durationSec: 1, notes: '', promptDraft: '', status: 'skip' },
      { id: '4', index: 4, startSec: 5, endSec: 7, durationSec: 2, notes: '', promptDraft: '', status: 'approved' },
    ];
    expect(mod.summarizeRemakeShots(shots)).toEqual({
      pending: 1,
      approved: 2,
      skip: 1,
      total: 4,
    });
  });

  it('renders cleanly in SSR without window', async () => {
    const { RemakeWorkbench } = await import(REMAKE_PATH);
    const html = renderToStaticMarkup(
      React.createElement(RemakeWorkbench, { seriesId: 'ser-1', episodeId: 'ep-1' }),
    );
    expect(html).toContain('选择参考视频');
    expect(html).toContain('自动检测镜头');
    expect(html).toContain('导入画布');
  });
});

describe('InteractiveWorkbench helpers and SSR render', () => {
  it('removes a node, clears broken targets, promotes startNodeId, and formats breadcrumbs', async () => {
    const mod = (await import(INTERACTIVE_PATH)) as {
      createEmptyInteractiveNode: (index: number) => InteractiveStory['nodes'][number];
      removeInteractiveNode: (story: InteractiveStory, nodeId: string) => InteractiveStory;
      formatPlaythroughBreadcrumb: (story: InteractiveStory, path: string[]) => string[];
    };

    const n1 = mod.createEmptyInteractiveNode(1);
    const n2 = mod.createEmptyInteractiveNode(2);
    expect(n1.id).not.toBe(n2.id);

    const story: InteractiveStory = {
      schemaVersion: 1,
      episodeId: 'ep-1',
      title: '测试互动剧',
      startNodeId: n1.id,
      nodes: [
        { ...n1, title: '序章', choices: [{ id: 'c1', label: '前进', targetNodeId: n2.id }] },
        { ...n2, title: '终章', isEnding: true, choices: [{ id: 'c2', label: '回到序章', targetNodeId: n1.id }] },
      ],
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    expect(mod.formatPlaythroughBreadcrumb(story, [n1.id, n2.id, 'missing'])).toEqual([
      '序章',
      '终章',
      'missing',
    ]);

    const afterDeleteStart = mod.removeInteractiveNode(story, n1.id);
    expect(afterDeleteStart.nodes).toHaveLength(1);
    expect(afterDeleteStart.startNodeId).toBe(n2.id);
    expect(afterDeleteStart.nodes[0].choices[0].targetNodeId).toBe('');
  });

  it('renders cleanly in SSR without window', async () => {
    const { InteractiveWorkbench } = await import(INTERACTIVE_PATH);
    const html = renderToStaticMarkup(
      React.createElement(InteractiveWorkbench, { seriesId: 'ser-1', episodeId: 'ep-1' }),
    );
    expect(html).toContain('新增节点');
    expect(html).toContain('校验分支');
    expect(html).toContain('剧情模拟器');
  });
});

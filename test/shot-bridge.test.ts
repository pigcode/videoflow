import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { timelineSpans } from '@shared/timeline';
import { VideoFlowDb } from '../src/main/db';
import { StudioStore } from '../src/main/studio/store';
import { probeCapabilities, resolveFfmpeg } from '../src/main/media/ffmpeg';
import { exportEpisodeMedia } from '../src/main/media/episode-export';
import { prepareShotBridge } from '../src/main/media/shot-bridge';
import type { CanvasNode, ShotMeta } from '@shared/studio-types';

const binaries = resolveFfmpeg({ managedDir: join(tmpdir(), 'vf-no-managed') });
let root: string;
let database: VideoFlowDb;
afterEach(() => {
  database?.close();
  if (root) rmSync(root, { recursive: true, force: true });
});

async function scene() {
  root = mkdtempSync(join(tmpdir(), 'vf-continuity-'));
  database = new VideoFlowDb(':memory:');
  const store = new StudioStore(database);
  store.setDefaultSeriesRoot(root);
  const {
    series: { id: sid },
    index,
  } = await store.createSeries({ name: '连贯剪辑' });
  const {
    episode: { id: eid },
  } = await store.createEpisode(sid, '过桥');
  const { canvas: first } = await store.createCanvas(sid, eid, '连贯版');
  const ff = await probeCapabilities(binaries.ffmpegPath!, binaries.ffprobePath!, binaries.source);
  const run = (...args: string[]) => execFileSync(ff.ffmpegPath!, ['-v', 'error', '-y', ...args]);
  const path = `episodes/${eid}/assets/clips/steps.mov`;
  run(
    '-f',
    'lavfi',
    '-i',
    'nullsrc=size=320x192:rate=24:d=4,geq=lum=28+2*N:cb=128:cr=128',
    '-c:v',
    'mpeg4',
    '-q:v',
    '1',
    join(index.rootPath, path),
  );
  const luma = (file: string) =>
    run(
      '-i',
      join(index.rootPath, file),
      '-vf',
      'scale=2:2:out_range=tv,format=yuv420p',
      '-f',
      'rawvideo',
      '-',
    )[0];
  const make = (id: string, start: number, end: number): CanvasNode => ({
    id,
    kind: 'Video',
    title: id,
    outputPath: path,
    position: { x: 100, y: id === 'canal' ? 80 : 580 },
    prompt: '纸船',
    status: 'completed',
    stale: false,
    takes: [],
    video: {
      mode: 'T2v',
      lengthFrames: 96,
      fps: 24,
      width: 320,
      height: 192,
      nativeAudio: false,
      steps: 8,
      seed: 123,
      refImages: [],
      refAudios: [],
    },
    shotMeta: {
      trimStartSec: start,
      trimEndSec: end,
      subtitles: [],
      shotIndex: 1,
      sceneLabel: '',
      dialogue: '',
      audioDuckBgm: true,
    },
  });
  const left = make('canal', 0, 3);
  left.outputPath = 'missing.mp4';
  left.takes = [
    { takeId: 'chosen', outputAssets: [path] },
    { takeId: 'latest', outputAssets: ['missing.mp4'] },
  ] as CanvasNode['takes'];
  left.selectedTakeId = 'chosen';
  const right = make('sea', 0.25, 3.25);
  right.shotMeta!.subtitles = [{ id: 'voice', startSec: 1.5, endSec: 2, text: '海面' }];
  await store.updateEpisodeMaster(sid, eid, { width: 320, height: 192, fps: 24 });
  const { canvas, episode } = await store.mutateCanvas(
    sid,
    eid,
    first.revision,
    [
      { type: 'addNode', node: right },
      { type: 'addNode', node: left },
      { type: 'reorderStoryboard', nodeIds: ['canal', 'sea'] },
      { type: 'addNode', node: { kind: 'Editor', id: 'mix', title: '合成', position: { x: 775, y: 580 } } },
      ...['canal', 'sea'].map((fromNodeId) => ({
        type: 'addEdge' as const,
        edge: { fromNodeId, toNodeId: 'mix', fromChannel: 'Video' as const, toChannel: 'Video' as const },
      })),
    ],
    first.id,
  );
  const prepare = (overrides = {}, previewOnly = false) =>
    prepareShotBridge(
      store,
      ff,
      {
        seriesId: sid,
        episodeId: eid,
        canvasId: first.id,
        expectedRevision: canvas.revision,
        nodeId: 'canal',
        lengthFrames: 56,
        keepDuration: true,
        ...overrides,
      },
      undefined,
      previewOnly,
    );
  return { store, sid, eid, canvas, episode, prepare, luma, ff, run, seriesRoot: index.rootPath, path };
}

describe.skipIf(!binaries.ffmpegPath || !binaries.ffprobePath)('镜头衔接', () => {
  it('沿时间线取选中版本的末帧和导入视频的首帧，去掉重复帧并保持片长与字幕的绝对时间', async () => {
    const { store, sid, eid, canvas, episode, prepare, luma } = await scene();
    const preview = await prepare();
    expect((await store.getCanvas(sid, eid, canvas.id)).revision).toBe(canvas.revision);
    expect(preview.durationSec).toBe(2.25);
    expect(preview.addedSec).toBe(0);
    expect(Math.abs(luma(preview.first.assetPath) - (28 + 44 * 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(luma(preview.last.assetPath) - (28 + 33 * 2))).toBeLessThanOrEqual(1);
    expect(preview.first.assetPath).not.toBe(preview.last.assetPath);
    const res = await store.mutateCanvas(sid, eid, canvas.revision, preview.ops, canvas.id);
    const spans = timelineSpans(res.episode, res.canvas);
    expect(spans.map((s) => s.node.id)).toEqual(['canal', preview.nodeId, 'sea']);
    expect(spans[2].endSec).toBe(timelineSpans(episode, canvas).at(-1)!.endSec);
    expect(spans[1].node.video).toMatchObject({
      mode: 'Fl2va',
      firstFrame: preview.first.assetPath,
      lastFrame: preview.last.assetPath,
      nativeAudio: false,
      steps: 8,
      lengthFrames: 56,
    });
    expect(spans[1].node.position).toEqual({ x: 100, y: 330 });
    expect(spans[1].edits.trimStartSec).toBeCloseTo(1 / 24, 8);
    expect(spans[2].startSec + spans[2].node.shotMeta!.subtitles[0].startSec).toBe(4.5);
    expect(
      res.canvas.edges.filter((e) => e.fromNodeId === preview.nodeId && e.toNodeId === 'mix'),
    ).toHaveLength(1);
    expect((await store.getCanvas(sid, eid)).nodes).toEqual([]);
    await expect(prepare()).rejects.toThrow('画布版本冲突');
  });
  it('衔接镜头尚未生成时，导出母版不能悄悄使用静态首帧', async () => {
    const { store, sid, eid, canvas, prepare, ff } = await scene();
    const preview = await prepare();
    await store.mutateCanvas(sid, eid, canvas.revision, preview.ops, canvas.id);
    await expect(exportEpisodeMedia(store, ff, sid, eid, 'master', { canvasId: canvas.id })).rejects.toThrow(
      '衔接镜头尚未生成',
    );
    expect((await store.getEpisode(sid, eid)).exports).toHaveLength(0);
  });
  // This case encodes and then decodes a real master while other FFmpeg suites may be running.
  it('变速和已有转场按输出帧计算，抽出的两张画面与最终剪辑点一致', { timeout: 20_000 }, async () => {
    const { store, sid, eid, canvas, prepare, ff, seriesRoot, path, run, luma } = await scene();
    const edited = await store.mutateCanvas(
      sid,
      eid,
      canvas.revision,
      [
        {
          type: 'updateNode',
          nodeId: 'canal',
          patch: {
            shotMeta: {
              ...canvas.nodes.find((n) => n.id === 'canal')!.shotMeta!,
              speed: 1.5,
              transition: 'fade',
              transitionDurationSec: 0.3,
            },
          },
        },
        {
          type: 'updateNode',
          nodeId: 'sea',
          patch: {
            shotMeta: { ...canvas.nodes.find((n) => n.id === 'sea')!.shotMeta!, speed: 0.5, subtitles: [] },
          },
        },
      ],
      canvas.id,
    );
    const duration = timelineSpans(edited.episode, edited.canvas).at(-1)!.endSec;
    const preview = await prepare({ expectedRevision: edited.canvas.revision });
    expect(preview.replacesTransition).toBe(true);
    const res = await store.mutateCanvas(
      sid,
      eid,
      edited.canvas.revision,
      [...preview.ops, { type: 'updateNode', nodeId: preview.nodeId, patch: { outputPath: path } }],
      canvas.id,
    );
    const spans = timelineSpans(res.episode, res.canvas);
    expect(spans.at(-1)!.endSec).toBe(duration);
    const { assetPath } = await exportEpisodeMedia(store, ff, sid, eid, 'master', { canvasId: canvas.id });
    const bytes = run(
      '-i',
      join(seriesRoot, assetPath),
      '-vf',
      'crop=2:2',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'yuv420p',
      '-f',
      'rawvideo',
      '-',
    );
    expect(bytes.length / 6).toBe(185);
    expect(
      Math.abs(luma(preview.first.assetPath) - bytes[(Math.round(spans[0].endSec * 24) - 1) * 6]),
    ).toBeLessThanOrEqual(2);
    expect(
      Math.abs(luma(preview.last.assetPath) - bytes[Math.round(spans[2].startSec * 24) * 6]),
    ).toBeLessThanOrEqual(2);
  });
  it('预览和切换衔接时长不会把无用图片写入项目', async () => {
    const { prepare, seriesRoot, eid } = await scene();
    const dir = join(seriesRoot, 'episodes', eid, 'assets', 'keyframes');
    const initial = readdirSync(dir);
    const preview = await prepare({}, true);
    expect(readdirSync(dir)).toEqual(initial);
    expect(preview.first.previewUrl).toMatch(/^data:image\/jpeg;base64,/);
    expect(preview.last.previewUrl).toMatch(/^data:image\/jpeg;base64,/);
    const final = await prepare();
    expect(readdirSync(dir)).toHaveLength(initial.length + 2);
    expect(final.first.assetPath).toBe(preview.first.assetPath);
    expect(final.last.assetPath).toBe(preview.last.assetPath);
  });
  it('从仅保存旧片头偏移的项目补镜时保留真实片尾', async () => {
    const { store, sid, eid, canvas, prepare } = await scene();
    const right = canvas.nodes.find((n) => n.id === 'sea')!;
    const legacy = await store.mutateCanvas(
      sid,
      eid,
      canvas.revision,
      [
        {
          type: 'updateNode',
          nodeId: right.id,
          patch: {
            video: { ...right.video!, lengthFrames: 84, trimStartSec: 0.5 },
            shotMeta: { ...right.shotMeta!, trimStartSec: undefined, trimEndSec: undefined, subtitles: [] },
          },
        },
      ],
      canvas.id,
    );
    const oldSpans = timelineSpans(legacy.episode, legacy.canvas);
    expect(oldSpans.at(-1)?.endSec).toBe(6.5);
    const preview = await prepare({ expectedRevision: legacy.canvas.revision });
    const res = await store.mutateCanvas(sid, eid, legacy.canvas.revision, preview.ops, canvas.id);
    const last = timelineSpans(res.episode, res.canvas).at(-1)!;
    expect(last.edits.trimEndSec).toBe(4);
    expect(last.endSec).toBe(6.5);
  });
  it('只插入时保留两侧素材，不改入出点，丢弃非法请求', async () => {
    const { prepare, luma } = await scene();
    const preview = await prepare({ keepDuration: false });
    expect(preview.addedSec).toBe(2.25);
    expect(preview.ops.some((op) => op.type === 'updateNode')).toBe(false);
    expect(Math.abs(luma(preview.first.assetPath) - (28 + 71 * 2))).toBeLessThanOrEqual(1);
    expect(Math.abs(luma(preview.last.assetPath) - (28 + 6 * 2))).toBeLessThanOrEqual(1);
    await expect(prepare({ nodeId: 'sea' })).rejects.toThrow('下一镜');
    await expect(prepare({ lengthFrames: 24 })).rejects.toThrow('帧数');
  });
  it('保护切点附近的字幕并识别没有实际视频的镜头', async () => {
    const { store, sid, eid, canvas, prepare } = await scene();
    const patch = (revision: string, node: Partial<CanvasNode>) =>
      store.mutateCanvas(sid, eid, revision, [{ type: 'updateNode', nodeId: 'sea', patch: node }], canvas.id);
    const updated = await patch(canvas.revision, {
      shotMeta: { subtitles: [{ id: 'close', startSec: 0, endSec: 1, text: '水声' }] } as ShotMeta,
    });
    await expect(prepare({ expectedRevision: updated.canvas.revision })).rejects.toThrow('字幕');
    const noFilm = await patch(updated.canvas.revision, { outputPath: null });
    await expect(prepare({ expectedRevision: noFilm.canvas.revision })).rejects.toThrow('视频');
  });
});

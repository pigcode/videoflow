import { expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { proposeStaging } from '../src/main/mcp/staging-ops';
import type { TurnBinding } from '../src/main/mcp/server';
import { VideoFlowDb } from '../src/main/db';
import { StudioStore } from '../src/main/studio/store';
import { starterStage } from '../src/shared/stage-tools';
import { selectCamera, stageView } from '../src/shared/staging';
import { placeViews, placeCameraMove } from '../src/shared/stage-publish';
import { captureForNode, shotWithStage } from '../src/shared/continuity';
import { resolveNodeInputs, preflightShot } from '../src/main/orders/fingerprint';
import { timelineSpans } from '../src/shared/timeline';
import type { CanvasMutationOp } from '../src/shared/studio-types';
it('机位批量同步到独立图像节点，刷新未用的图片，保留已排分镜的旧图和对应截图', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vf-pins-')),
    db = new VideoFlowDb(':memory:');
  try {
    const store = new StudioStore(db);
    const {
      series: { id: s },
      index,
    } = await store.createSeries({ name: '片场', parentDir: root });
    const { episode, canvas } = await store.createEpisode(s, '一');
    let doc = canvas;
    const edit = async (ops: CanvasMutationOp[]) => {
      doc = (await store.mutateCanvas(s, episode.id, doc.revision, ops)).canvas;
    };
    const room = starterStage('room');
    const captures = (version: number) =>
      room.cameras!.map((cam, i) => ({
        id: 'p' + i + '-' + version,
        label: cam.name,
        view: stageView(selectCamera(room, cam.id), 1280, 720),
        assetRelPath: 'pin' + i + '-' + version + '.png',
        createdAt: '',
      }));
    await edit(placeViews(doc, room, captures(1), 'sync').ops);
    const pins = () => doc.nodes.filter((n) => n.kind === 'Image' && n.stage3d);
    expect(pins()).toHaveLength(4);
    expect(doc.nodes.filter((n) => n.kind === 'Stage3D')).toHaveLength(1);
    const one = pins()[0],
      second = pins()[1];
    const binding = { seriesId: s, episodeId: episode.id, canvasId: 'main' } as TurnBinding;
    const planned = await proposeStaging([{ type: 'stageShot', stageNodeId: one.id }], store, binding);
    expect(planned?.result.shotNodeId).toBeTruthy();
    const fresh = await proposeStaging(
      [{ type: 'buildStage', prompt: '雨夜小巷，两人追逐，低机位', names: ['甲', '乙'] }],
      store,
      binding,
    );
    expect(fresh?.newScene?.environment?.light).toEqual('neon');
    expect(fresh?.newScene?.actors.filter((a) => a.kind === 'character').map((a) => a.name)).toEqual([
      '甲',
      '乙',
    ]);
    expect(fresh?.newScene?.cameras).toHaveLength(4);
    expect(captureForNode(one)?.view?.camera.id).toEqual('wide');
    await edit(shotWithStage(doc, one, episode).ops);
    await edit(placeViews(doc, room, captures(2), 'sync').ops);
    expect(pins()).toHaveLength(5);
    expect(doc.nodes.find((n) => n.id === one.id)?.outputPath).toBe(one.outputPath);
    expect(doc.nodes.find((n) => n.id === second.id)?.outputPath).toBe('pin1-2.png');
    await edit(placeViews(doc, room, captures(3), 'sync').ops);
    expect(pins()).toHaveLength(5);
    expect(doc.nodes.find((n) => n.shotMeta)?.shotMeta?.blocking?.keyframePath).toBeFalsy();
    await edit(placeViews(doc, room, [captures(4)[0]], 'movie').ops);
    expect(doc.edges.find((edge) => edge.toPortId === 'first_frame')).toBeDefined();
    await edit(
      placeCameraMove(doc, room, {
        videoPath: 'move.mp4',
        depthPath: 'depth.mp4',
        width: 1280,
        height: 720,
        frames: 72,
      }).ops,
    );
    for (const p of ['move.mp4', 'depth.mp4']) writeFileSync(join(index.rootPath, p), 'media');
    const clip = doc.nodes.find((n) => n.stage3d?.role === 'move')!;
    const repaint = doc.nodes.find((n) => n.video?.motion?.kind === 'depth')!;
    expect(clip.outputPath).toBe('move.mp4');
    expect(repaint.video?.motion?.path).toBe('depth.mp4');
    expect(
      timelineSpans(
        { ...episode, storyboardOrder: (await store.getEpisode(s, episode.id)).storyboardOrder },
        doc,
      ).map((s) => s.node.id),
    ).not.toContain(clip.id);
    expect((await store.getSeriesDetail(s)).series.episodes[0].shotCount).toBe(3);
    await edit([{ type: 'reorderStoryboard', nodeIds: [clip.id, repaint.id] }]);
    expect((await store.getEpisode(s, episode.id)).storyboardOrder).not.toContain(clip.id);
    expect(resolveNodeInputs(repaint, doc).refVideos).toEqual([]);
    expect(preflightShot(repaint, index.rootPath, 1, doc).errors).toEqual([]);
    expect(doc.edges.some((x) => x.fromNodeId === clip.id && x.toNodeId === repaint.id)).toBe(true);
    const edge = doc.edges.find((x) => x.fromNodeId === clip.id)!;
    await edit([{ type: 'deleteEdge', edgeId: edge.id }]);
    expect(doc.nodes.find((n) => n.id === repaint.id)?.video?.motion).toBeNull();
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

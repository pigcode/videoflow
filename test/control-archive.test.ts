import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { unzipSync } from 'fflate';
import { VideoFlowDb } from '../src/main/db';
import { StudioStore, sha256File } from '../src/main/studio/store';
import { exportSeriesZip } from '../src/main/studio/import-export';
import { exportBatchPackage } from '../src/main/orders/batch';
import { dialogueScene } from '../src/shared/staging';
import { directScript, meetingExample } from '../src/shared/acting/score';
import { planShots, frameInShot } from '../src/shared/control/plan';
import { type ControlFrame } from '../src/shared/control/tracks';
import { type ShotFiles, type TransferRecord } from '../src/shared/control/types';
import { drafts } from '../src/main/control/drafts';
import {
  release,
  releasePath,
  infoOf,
  indexVersion,
  catalog,
  vault,
  checkAssets,
} from '../src/main/control/library';
import { decideReview, gateForGeneration } from '../src/main/continuity/gate';
import { timelineSpans } from '../src/shared/timeline';

it('实际控制版本随工程归档和跨系列移动，保留紧凑 JSON 摘要，排除中间帧和非项目文件', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vf-control-vault-'));
  const db = new VideoFlowDb(':memory:');
  try {
    const store = new StudioStore(db);
    const from = await store.createSeries({ name: '演出', parentDir: root }),
      to = await store.createSeries({ name: '第二季', parentDir: root });
    const s = from.series.id,
      dir = from.index.rootPath;
    const { episode } = await store.createEpisode(s, '录制');
    const path = releasePath(episode.id, 'control-d007');
    const tree = join(dir, path);
    const raw = '[{"frame":8,"tracks":[1,2,4]}]';
    mkdirSync(join(tree, 'tracks'), { recursive: true });
    writeFileSync(join(tree, 'tracks/S01.json'), raw);
    const asset = 'library/scenes/demo.jpg';
    mkdirSync(dirname(join(dir, asset)), { recursive: true });
    writeFileSync(join(dir, asset), 'material');
    const item = await vault(dir, 'set', '场景', asset);
    const rec = {
      id: 'control-d007',
      path,
      episodeId: episode.id,
      source: dialogueScene('x'),
      assets: [item],
      count: 0,
      files: { 'tracks/S01.json': await sha256File(join(tree, 'tracks/S01.json')) },
      shots: [],
      createdAt: new Date().toISOString(),
    } as unknown as TransferRecord;
    await indexVersion(dir, infoOf(rec));
    writeFileSync(join(tree, 'control.json'), JSON.stringify(rec));
    writeFileSync(join(tree, 'secret.json'), '{}');
    mkdirSync(tree + '.partial');
    writeFileSync(join(tree + '.partial', 'partial.jpg'), 'partial');
    await exportSeriesZip(dir, join(root, 'test.zip'));
    const all = unzipSync(readFileSync(join(root, 'test.zip')));
    expect(new TextDecoder().decode(all[path + '/tracks/S01.json'])).toBe(raw);
    expect(
      Object.keys(all).some((p) => p.endsWith('.partial/partial.jpg') || p.endsWith('/secret.json')),
    ).toBe(false);
    await store.moveEpisode({ fromSeriesId: s, toSeriesId: to.series.id, episodeId: episode.id });
    const dest = to.index.rootPath,
      restored = await release(dest, rec.id);
    expect((await catalog(dir)).history).toHaveLength(0);
    expect(restored.assets).toEqual([item]);
    await checkAssets(dest, restored);
    expect(existsSync(join(dir, item.path))).toBe(true);
    writeFileSync(join(dest, item.path), 'changed');
    await expect(checkAssets(dest, restored)).rejects.toThrow('资产内容改变');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it('校验构图后离线批处理使用回剪起点和对白，改动引导会使审核过期', async () => {
  const root = mkdtempSync(join(tmpdir(), 'vf-control-batch-'));
  const db = new VideoFlowDb(':memory:');
  try {
    const store = new StudioStore(db);
    const { series, index } = await store.createSeries({ name: '合成测试', parentDir: root });
    const s = series.id,
      dir = index.rootPath;
    const { episode, canvas } = await store.createEpisode(s, '入档');
    const stage = dialogueScene('x');
    const score = directScript(stage, meetingExample);
    stage.performance = score;
    const selected = planShots(stage, score, '9:16')[4];
    const entry: ShotFiles = {
      ...selected,
      clips: { clay: 'c.mp4', depth: 'd.mp4', matte: 'm.mp4', pose: 'p.mp4' },
      tracks: 'tracks/S05.json',
      voices: [],
      refs: [],
      sound: 'timing.wav',
      still: 'still.jpg',
      prompt: '桌边接过表格',
      seed: 14,
      workflow: '',
      check: '',
      repairs: {},
    };
    const pack = {
      source: stage,
      id: 'control-d007',
      path: releasePath(episode.id, 'control-d007'),
      width: 576,
      height: 1024,
      name: stage.title,
      createdAt: stage.updatedAt,
      shots: [entry],
      settings: { strength: 1, steps: 8 },
    } as TransferRecord;
    const base = join(dir, pack.path);
    mkdirSync(join(base, 'inputs'), { recursive: true });
    mkdirSync(join(base, 'tracks'));
    for (const f of ['still.jpg', 'target.jpg', 'inputs/timing.wav', 'inputs/d.mp4'])
      writeFileSync(join(base, f), f);
    const controls = Array.from({ length: 124 }, (_, i) => {
      const { frame, cam } = frameInShot(stage, score, entry, i, '9:16');
      return { frame, camera: cam, index: i, people: [] } as unknown as ControlFrame;
    });
    writeFileSync(join(base, entry.tracks), JSON.stringify(controls));
    const add = await drafts(dir, canvas, pack);
    const next = await store.mutateCanvas(s, episode.id, canvas.revision, add.ops);
    let doc = next.canvas;
    const span = timelineSpans(next.episode, doc)[0];
    expect(span.durSec).toBeCloseTo(54 / 24);
    expect(span.posterRel).toContain('/still.jpg');
    const node = doc.nodes[0];
    expect((await drafts(dir, doc, pack)).ops).toHaveLength(0);
    await expect(exportBatchPackage(store, s, episode.id, { all: true })).rejects.toThrow('关键帧');
    const changed = await store.mutateCanvas(s, episode.id, doc.revision, [
      {
        type: 'updateNode',
        nodeId: node.id,
        patch: {
          shotMeta: {
            ...node.shotMeta!,
            blocking: { ...node.shotMeta!.blocking!, keyframePath: pack.path + '/target.jpg' },
          },
        },
      },
    ]);
    doc = changed.canvas;
    const context = await store.generationContext(s);
    await store.updateReview(s, episode.id, 'main', node.id, (n, c) =>
      decideReview(n, c, dir, 'keyframe', 'approved', '合成样例，已核对', context),
    );
    const batch = await exportBatchPackage(store, s, episode.id, { all: true });
    const job = JSON.parse(readFileSync(join(batch.batchDir, 'batch_jobs.json'), 'utf8'))[0];
    const graph = JSON.parse(readFileSync(join(batch.batchDir, 'workflows', job.id + '.json'), 'utf8'));
    expect(graph['110'].inputs.frame_idx).toBe(35);
    expect(graph['112'].inputs.positive).toEqual(['110', 0]);
    expect(job.controls).toHaveLength(2);
    expect(graph['111'].inputs.audio).toBe(job.controls[1]);
    const original = await store.getCanvas(s, episode.id, 'main');
    const action = { path: pack.path + '/received.png', frame: 65 };
    writeFileSync(join(base, 'received.png'), 'both hands');
    const withAction = await store.mutateCanvas(s, episode.id, original.revision, [
      {
        type: 'updateNode',
        nodeId: node.id,
        patch: { video: { ...node.video!, motion: { ...node.video!.motion!, actionGuide: action } } },
      },
    ]);
    expect(gateForGeneration(withAction.canvas.nodes[0], withAction.canvas, dir, context).join()).toContain(
      '重新审核',
    );
    await store.updateReview(s, episode.id, 'main', node.id, (n, c) =>
      decideReview(n, c, dir, 'keyframe', 'approved', '测试动作图', context),
    );
    const checked = await exportBatchPackage(store, s, episode.id, { all: true });
    const revised = JSON.parse(readFileSync(join(checked.batchDir, 'batch_jobs.json'), 'utf8'))[0];
    const wf = JSON.parse(readFileSync(join(checked.batchDir, 'workflows', revised.id + '.json'), 'utf8'));
    expect(revised.controls).toHaveLength(3);
    expect(wf['114'].inputs.image).toBe(revised.controls[2]);
    expect(wf['115'].inputs.frame_idx).toBe(65);
    expect(wf['112'].inputs.positive).toEqual(['115', 0]);
    expect(readFileSync(join(checked.batchDir, 'inputs', wf['114'].inputs.image), 'utf8')).toBe('both hands');
    const final = await store.getCanvas(s, episode.id, 'main');
    writeFileSync(join(base, 'received.png'), 'modified hands');
    expect(gateForGeneration(final.nodes[0], final, dir, context).join()).toContain('重新审核');
    writeFileSync(join(base, 'received.png'), 'both hands');
    writeFileSync(join(base, 'inputs/timing.wav'), 'new audio');
    expect(gateForGeneration(final.nodes[0], final, dir, context).join()).toContain('重新审核');
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

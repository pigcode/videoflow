import { readFileSync, mkdirSync, writeFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { it, expect } from 'vitest';
import { unzipSync } from 'fflate';
import { availableModels, readStageModel, importModel } from '../src/main/stage3d/assets';
import { exportSeriesZip } from '../src/main/studio/import-export';
import { editScene, type History } from '../src/shared/stage-history';
import { starterStage } from '../src/shared/stage-tools';

it('glTF 导入会内嵌同目录的二进制与贴图，重开和归档不依赖原始路径', async () => {
  const base = mkdtempSync(join(tmpdir(), 'vf-scene-model-'));
  try {
    const root = join(base, 'series'),
      dir = join(base, 'downloads'),
      path = join(dir, 'demo.gltf');
    mkdirSync(root);
    mkdirSync(dir);
    writeFileSync(join(dir, 'points.bin'), Buffer.from([0, 1, 2, 3]));
    writeFileSync(join(dir, 'test.png'), 'test-map');
    const make = (uri: string) =>
      writeFileSync(
        path,
        JSON.stringify({ asset: { version: '2.0' }, buffers: [{ uri }], images: [{ uri: 'test.png' }] }),
      );
    for (const ref of [
      '../points.bin',
      'https://example.org/blob.bin',
      'file:/plain.bin',
      '%2e%2e/mesh.bin',
    ]) {
      make(ref);
      await expect(importModel(root, 'one', path)).rejects.toThrow();
    }
    make('points.bin');
    const result = await importModel(root, 'one', path);
    const broken = join(dir, 'bad.glb');
    writeFileSync(broken, 'not a glb');
    await expect(importModel(root, 'one', broken)).rejects.toThrow(/GLB/);
    const obj = join(dir, 'cube.obj');
    writeFileSync(obj, 'v 1 0 0\nv 0 1 0\nv 0 0 0\nf 1 2 3');
    const imported = await importModel(root, 'one', obj);
    rmSync(dir, { recursive: true });
    expect((await availableModels(root, 'one')).map((x) => x.path)).toContain(result.path);
    const json = JSON.parse(new TextDecoder().decode(await readStageModel(root, result.path)));
    expect(json.buffers[0].uri).toBe('data:application/octet-stream;base64,AAECAw==');
    expect(json.images[0].uri).toMatch(/^data:image\/png;base64,/);
    const archive = join(base, 'project.zip');
    await exportSeriesZip(root, archive);
    const files = unzipSync(readFileSync(archive));
    expect(files[result.path]).toBeTruthy();
    expect(files[imported.path]).toBeTruthy();
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
it('一次拖动作为一次编辑，撤销保留已经输出的截图，后续更改清除重做', () => {
  const initial = starterStage('test');
  let h: History = { scene: initial, past: [], future: [], changedAt: 0 };
  for (let i = 0; i < 12; i++)
    h = editScene(h, { type: 'edit', time: i * 45, key: 'yaw', scene: { ...initial, title: String(i) } });
  expect(h.past).toHaveLength(1);
  h = editScene(h, {
    type: 'captured',
    scene: { ...h.scene, snapshots: [{ id: 'keep', label: 'a', assetRelPath: 'a.png', createdAt: 'now' }] },
  });
  const undone = editScene(h, { type: 'undo' });
  expect(undone.scene.title).toBe(initial.title);
  expect(undone.scene.snapshots[0].id).toBe('keep');
  expect(editScene(undone, { type: 'redo' }).scene.title).toBe('11');
  expect(
    editScene(undone, { type: 'edit', time: 980, scene: { ...initial, title: 'next' } }).future,
  ).toHaveLength(0);
});

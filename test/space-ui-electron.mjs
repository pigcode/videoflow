/* global window */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, delimiter } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const project = resolve(import.meta.dirname, '..');
const t = mkdtempSync(join(tmpdir(), 'vf-space-test-')),
  profile = join(t, 'profile');
mkdirSync(profile);
if (process.platform !== 'win32') writeFileSync(join(t, 'colab'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const bin = process.env.VIDEOFLOW_E2E_APP;
const app = await _electron.launch({
  executablePath: bin || electron,
  args: bin ? [] : [project],
  cwd: project,
  env: {
    ...process.env,
    VIDEOFLOW_USER_DATA_DIR: profile,
    PATH: t + delimiter + process.env.PATH,
    ELECTRON_RENDERER_URL: '',
    ELECTRON_ENABLE_LOGGING: '0',
  },
});
const p = await app.firstWindow();
const errors = [];
p.on('pageerror', (e) => errors.push(e.message));
p.setDefaultTimeout(17000);
const call = (f, ...args) => p.evaluate(([method, params]) => window.videoflow[method](...params), [f, args]);
const button = (name) => p.getByRole('button', { name, exact: true }).first();
const label = (s) => p.getByLabel(s, { exact: true }).first();
const lab = p.getByTestId('space-lab');
const evidence = process.env.VIDEOFLOW_QA_OUTPUT;
const capture = async (name) => {
  if (evidence) {
    mkdirSync(evidence, { recursive: true });
    await p.screenshot({ path: join(evidence, 'space-' + name + '.png'), scale: 'css' });
  }
};
try {
  await p.waitForFunction(() => !!window.videoflow);
  await call('setSetting', 'studio.defaultRoot', join(t, 'work'));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1270, 760));
  await call('upsertAgentInstance', {
    instanceId: 'room-test',
    adapterId: 'acp',
    label: '测试片场',
    isDefault: true,
    enabled: true,
    config: {
      binaryPath: process.execPath,
      launchArgs: [
        join(project, 'test/fixtures/space-acp.mjs'),
        join(project, 'build/icon.png'),
        join(t, 'second.jpg'),
      ],
      defaultModelId: 'local',
    },
  });
  const s = (await call('createSeries', { name: '城市' })).series.id;
  const ep = await call('createEpisode', s, '固定工位测试'),
    e = ep.episode.id;
  const doc = () => call('getCanvas', s, e, 'main');
  await p.reload();
  await p.getByText('固定工位测试', { exact: true }).first().click();
  await button('空间还原').click();
  await lab
    .getByText(/测试片场/)
    .first()
    .waitFor();
  await app.evaluate(
    ({ dialog }, file) => {
      const old = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = old;
        return { canceled: false, filePaths: [file] };
      };
    },
    join(project, 'build/icon.png'),
  );
  await button('选择照片').click();
  await lab.locator('.sp-thumbs img').waitFor();
  await label('已知空间条件').fill('测试');
  await button('让导演分析空间').click();
  await lab.locator('[data-seat="D01"]').waitFor();
  assert.equal(await lab.locator('[data-seat]').count(), 4);
  await label('工位归属').fill('小林');
  assert(await button('锁定系列片场').isDisabled());
  await label('工位归属').fill('小墨');
  await button('三维校对').click();
  await lab.locator('canvas.sp-render').waitFor();
  await capture('preview');
  await button('工位平面图').click();
  await button('锁定系列片场').click();
  await label('工位对话剧本').fill('小墨走向小林的工位。');
  await label('到访人').selectOption('D01');
  await label('留守人').selectOption('W02');
  const first = (await call('spaceLibrary', s))[0];
  assert.equal(first.version, 1);
  const empty = join(t, 'floor.glb');
  await app.evaluate(({ dialog }, file) => {
    const old = dialog.showSaveDialog;
    dialog.showSaveDialog = async () => {
      dialog.showSaveDialog = old;
      return { canceled: false, filePath: file };
    };
  }, empty);
  await button('导出空场 GLB').click();
  await lab.getByText(/空场模型已导出/).waitFor();
  const bytes = readFileSync(empty),
    json = bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)),
    asset = JSON.parse(json);
  assert.equal(asset.scenes[asset.scene].extras.signature, first.signature);
  assert(!asset.skins && !asset.animations && !json.includes('小墨') && !json.includes('photos/'));
  for (const seat of first.seats) {
    const table = asset.nodes.find((n) => n.name === 'Office_table-' + seat.id);
    assert(table);
    assert.deepEqual(table.translation, [seat.x, 0, seat.z]);
    assert.equal(table.extras.seatId, seat.id);
    assert(asset.nodes.some((n) => n.name === 'Office_chair-' + seat.id));
  }
  await capture('map');
  await button('让导演排演').click();
  await p.getByTestId('acting-studio').waitFor();
  const now = await doc(),
    stage = now.nodes.find((n) => n.kind === 'Stage3D');
  const scene = await call('loadStage3DScene', s, e, stage.stage3d.sceneId);
  assert.equal(scene.space.floor.signature, first.signature);
  assert.equal(scene.space.visit.from, 'D01');
  assert(scene.performance.actions.some((a) => a.kind === 'rise'));
  assert(scene.performance.actions.some((a) => a.kind === 'move'));
  const moved = JSON.parse(JSON.stringify(scene));
  moved.actors.find((a) => a.id === 'table-D01').pos[0] += 1;
  await assert.rejects(() => call('saveStage3DScene', s, e, moved), /锁定/);
  assert.equal(await button('规则草稿').count(), 0);
  await label('排演剧本').fill('小林走向小墨的工位。');
  await button('按固定工位重新排演').click();
  await label('工位对话剧本').waitFor();
  assert.equal(await label('工位对话剧本').inputValue(), '小林走向小墨的工位。');
  assert.equal(await label('到访人').inputValue(), 'W02');
  assert.equal(await label('留守人').inputValue(), 'D01');
  assert.equal((await doc()).nodes.filter((n) => n.kind === 'Stage3D').length, 1);
  await p.reload();
  await p.getByText('固定工位测试', { exact: true }).first().click();
  await button('Agent 生图').click();
  await lab
    .getByText(/测试片场/)
    .first()
    .waitFor();
  await label('Agent 生图要求').fill('离线测试，回传一张占位图');
  await label('出图画幅').selectOption('1:1');
  await button('确认生成 1 张图片').click();
  await button('查看画布').click();
  const images = (await doc()).nodes.filter(
    (n) => n.kind === 'Image' && n.outputPath?.includes('/keyframes/agent-'),
  );
  assert.equal(images.length, 1);
  assert.equal(images[0].takes[0].providerId, 'agent:room-test');
  const prior = await doc();
  const ref = (await call('spaceLibrary', s))[0].photos[0].path;
  await call(
    'mutateCanvas',
    s,
    e,
    prior.revision,
    [
      { type: 'addNode', node: { kind: 'Image', id: 'origin', title: '原节点', outputPath: ref } },
      { type: 'addNode', node: { kind: 'Image', id: 'downstream', title: '下一镜' } },
      {
        type: 'addEdge',
        edge: { fromNodeId: 'origin', toNodeId: 'downstream', fromChannel: 'Image', toChannel: 'Image' },
      },
    ],
    'main',
  );
  const other = await app.evaluate(
    ({ nativeImage }, file) => Array.from(nativeImage.createFromPath(file).toJPEG(80)),
    join(project, 'build/icon.png'),
  );
  writeFileSync(join(t, 'second.jpg'), new Uint8Array(other));
  const request = {
    seriesId: s,
    episodeId: e,
    canvasId: 'main',
    targetId: 'origin',
    prompt: '测试回填',
    aspect: '1:1',
    route: { instanceId: 'room-test' },
    photos: [],
    sources: ['origin'],
  };
  const image = await call('agentPicture', request);
  assert.equal(image.nodeId, 'origin');
  const next = await doc(),
    version = next.nodes.find((n) => n.id === 'origin');
  assert.equal(version.takes.length, 2);
  assert.equal(version.takes[0].outputAssets[0], ref);
  assert.equal(version.outputPath, image.path);
  assert.equal(version.selectedTakeId, version.takes[1].takeId);
  assert(next.edges.some((e) => e.fromNodeId === 'origin' && e.toNodeId === 'downstream'));
  await assert.rejects(call('agentPicture', request), /已有版本|原始参考/);
  assert.equal((await doc()).revision, next.revision);
  await call(
    'mutateCanvas',
    s,
    e,
    next.revision,
    [{ type: 'selectTake', nodeId: 'origin', takeId: version.takes[0].takeId }],
    'main',
  );
  assert.equal((await doc()).nodes.find((n) => n.id === 'origin').outputPath, ref);
  assert.equal((await call('listOrders', { seriesId: s })).length, 0);
  await p.reload();
  await p.getByText('固定工位测试', { exact: true }).first().click();
  await p.getByText('3D 场景', { exact: true }).first().click();
  await button('＋ 双人对谈').click();
  await p.getByText('角色甲近景', { exact: true }).first().waitFor();
  await button('表演预演').click();
  await label('排演剧本').fill('角色甲说话，签字，放下笔，递表给角色乙。角色乙接过表，收进文件夹。');
  await button('用所选 Agent 排演').click();
  await p.locator('.act-cue').nth(8).waitFor();
  await capture('agent-perform');
  assert.deepEqual(errors, []);
  console.log('SPACE_UI_OK', {
    seats: first.seats.length,
    cues: scene.performance.actions.length,
    packaged: !!bin,
    orders: 0,
  });
} catch (e) {
  await capture('failure');
  console.error((await p.locator('body').innerText()).slice(-550));
  throw e;
} finally {
  await app.close();
  rmSync(t, { recursive: true, force: true });
}

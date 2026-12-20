import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

function tiny(ff, path, index = 0) {
  const out = execFileSync(ff, [
    '-v',
    'error',
    '-i',
    path,
    '-vf',
    'select=eq(n\\,' + index + '),scale=96:64:flags=area',
    '-frames:v',
    '1',
    '-pix_fmt',
    'rgb24',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
  assert.equal(out.length, 96 * 64 * 3);
  return out;
}
function difference(a, b) {
  return a.reduce((sum, x, i) => sum + Math.abs(x - b[i]), 0) / a.length;
}

export async function verifyDesk({
  page,
  app,
  invoke,
  temp,
  profile,
  check,
  button,
  text,
  click,
  label,
  size,
  screenshot,
}) {
  await page.waitForLoadState('domcontentloaded');
  await app.evaluate(({ app }) => app.dock?.hide());
  const parentDir = join(temp, 'workspace');
  await invoke('setSetting', 'studio.defaultRoot', parentDir);
  const {
    series: { id: s },
    index: { rootPath: root },
  } = await invoke('createSeries', { name: '机舱', parentDir, aspectRatio: '16:9' });
  const {
    episode: { id: e },
  } = await invoke('createEpisode', s, '轨道站');
  const doc = () => invoke('getCanvas', s, e, 'main');
  const stage = () => invoke('loadStage3DScene', s, e, 'default');
  const changes = async () => {
    await page.getByTitle('保存场景').click();
    await delay(150);
    return stage();
  };
  const rail = (title) =>
    page.locator('.desk-rail').getByRole('button', { name: title, exact: true }).click();
  const pin = (name) => page.locator('.desk-resources .desk-item').getByText(name, { exact: true }).click();
  const stroke = async (key) => {
    await page.keyboard.press(key);
    await delay(140);
  };
  await page.reload();
  await click('轨道站');
  await click('3D 场景');
  await text('Cam 2 过肩').waitFor();
  await check(async () => page.locator('[data-testid="director-viewport"] canvas').count(), '视口没有初始化');
  assert.equal(await page.locator('.desk-rail button').count(), 6);
  await screenshot('desk-initial');
  await label('场景描述').fill('科幻轨道站，气闸门前三人会合，低机位');
  await button('搭建').click();
  await pin('Cam 3 低仰拍');
  let t = await changes();
  assert.equal(t.actors.filter((a) => a.kind === 'character').length, 3);
  assert.equal(t.cameras.length, 4);
  assert(t.actors.some((a) => a.shape === 'airlock'));
  const pose = t.director;
  await screenshot('desk-scene');
  await stroke('e');
  assert.equal(await page.getByTitle('旋转 (E)').getAttribute('aria-pressed'), 'true');
  await stroke('r');
  assert.equal(await page.getByTitle('缩放 (R)').getAttribute('aria-pressed'), 'true');
  await stroke('w');
  await pin('角色 A');
  await click('姿势');
  await button('奔跑').click();
  await label('右肘弯曲').press('ArrowLeft');
  t = await changes();
  assert.equal(t.actors[0].joints.elbowR, 64);
  assert.equal(t.actors[0].performance, 'run');
  await stroke((process.platform === 'darwin' ? 'Meta' : 'Control') + '+z');
  assert.equal(await label('右肘弯曲').inputValue(), '65');
  await stroke((process.platform === 'darwin' ? 'Meta' : 'Control') + '+Shift+z');
  assert.equal(await label('右肘弯曲').inputValue(), '64');
  await screenshot('desk-poses');
  await button('指引').click();
  await rail('白模');
  await button('立方体').click();
  await label('位置 Position (m) X').fill('1.9');
  await label('位置 Position (m) X').blur();
  await button('复制道具').click();
  await button('删除道具').click();
  assert.equal((await changes()).actors.at(-1).pos[0], 1.9);
  await rail('灯光');
  await button('落日 Golden').click();
  await label('主光方向角').press('ArrowLeft');
  t = await changes();
  assert.equal(t.environment.light, 'sunset');
  assert.equal(t.environment.azimuth, 314);
  await button('棚拍 Studio').click();
  const source = join(temp, 'block.obj');
  writeFileSync(source, 'v 0 0 0\nv .4 0 0\nv 0 .75 0\nf 1 2 3\nf 3 2 1\n');
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
  }, source);
  await rail('白模');
  await button('上传 GLB / OBJ').click();
  await label('道具名称').waitFor();
  const obj = await check(async () => (await stage()).actors.find((a) => a.asset), 'OBJ 未写入场景');
  assert(existsSync(join(root, obj.asset)));
  await rail('机位');
  await button('50mm 标准镜头').click();
  const current = (await changes()).camera;
  assert(Math.abs(current.fov - 26.991) < 0.02);
  await button('24mm 广角全景').click();
  await label('运镜时长').press('Home');
  await label('运镜起点 A').selectOption('wide');
  await label('运镜终点 B').selectOption('low');
  await page.locator('.desk-pin').first().click();
  await button('机位视角').click();
  assert.deepEqual((await changes()).director, pose);
  await button('A→B 预演').click();
  await text('预演中').waitFor();
  await text('预演中').waitFor({ state: 'hidden' });
  const ff = await invoke('getFfmpegStatus');
  const shapes = [];
  for (const [ratio, index] of [
    ['16:9', 0],
    ['9:16', 1],
    ['1:1', 2],
    ['2.39:1', 3],
  ]) {
    if (index === 1) await size(1080, 680);
    if (index === 2) await size(1280, 800);
    await button(ratio).click();
    await delay(280);
    const holder = page.getByTestId('director-viewport');
    const box = await holder.boundingBox();
    const [w, h] = ratio.split(':').map(Number);
    assert(Math.abs(box.width / box.height - w / h) < 0.007);
    assert(await page.locator('.desk-bar').evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
    await button('截取当前视角 → 画布').click();
    const still = await check(
      async () => (await doc()).nodes.filter((n) => n.stage3d?.role === 'still')[index],
      '截图没有回传画布',
    );
    const imagePath = join(root, still.outputPath),
      png = readFileSync(imagePath);
    assert(Math.abs(png.readUInt32BE(16) / png.readUInt32BE(20) - w / h) < 0.007);
    assert.equal(still.stage3d.cameraId, 'wide');
    await screenshot('desk-aspect-' + index);
    if (!ff.ffmpegPath || !ff.preferredEncoder) continue;
    await page.getByTitle('录制 A→B 运镜').click();
    const source = await check(
      async () => (await doc()).nodes.filter((n) => n.stage3d?.role === 'move')[index],
      '没有录制运镜',
      55000,
    );
    const flow = await doc(),
      edge = flow.edges.find((e) => e.fromNodeId === source.id);
    assert.equal(edge.toPortId, 'stage_depth');
    const target = flow.nodes.find((n) => n.id === edge.toNodeId);
    assert.equal(target.video.motion.path, source.stage3d.depthPath);
    const details = await invoke('probeMedia', s, source.outputPath);
    assert(Math.abs(details.width / details.height - w / h) < 0.008);
    assert.equal(details.videoCodec, 'h264');
    assert.equal(details.fps, 24);
    assert(Math.abs(details.durationSec - 1) < 0.01);
    const a = tiny(ff.ffmpegPath, join(root, source.outputPath));
    const b = tiny(ff.ffmpegPath, join(root, source.outputPath), 23);
    const map = tiny(ff.ffmpegPath, join(root, source.stage3d.depthPath));
    const stillFrame = tiny(ff.ffmpegPath, imagePath);
    const mad = difference(a, stillFrame);
    assert(mad < 9, '起点与截图不一致 ' + ratio + ' ' + mad);
    assert(difference(a, b) > 5, '相机没有移动');
    assert(Math.max(...map) - Math.min(...map) > 35, '深度视频没有有效反差');
    for (let j = 0; j < map.length; j += 3) assert(Math.abs(map[j] - map[j + 1]) < 9, '深度通道出现彩色帧');
    shapes.push([details.width, details.height, Number(mad.toFixed(2))]);
  }
  await size(1440, 900);
  await rail('画廊');
  await check(async () => (await page.locator('.desk-shot').count()) === 4, '没有四张快照');
  await page.getByTitle('恢复拍摄时的布置').first().click();
  await page.getByTitle('关闭 3D 片场').click();
  await page.getByTestId('director-desk').waitFor({ state: 'hidden' });
  await check(async () => (await page.locator('.react-flow__node').count()) >= 5, '画布未刷新');
  const loaded = await doc();
  const ep = await invoke('getEpisode', s, e);
  assert.equal(ep.storyboardOrder.length, shapes.length);
  assert.equal((await invoke('getSeriesDetail', s)).series.episodes[0].shotCount, shapes.length);
  const reordered = await invoke(
    'mutateCanvas',
    s,
    e,
    loaded.revision,
    [{ type: 'reorderStoryboard', nodeIds: loaded.nodes.map((n) => n.id) }],
    'main',
  );
  assert.equal(reordered.episode.storyboardOrder.length, shapes.length);
  if (shapes.length) {
    const pack = await invoke('exportBatchPackage', s, e, { all: true, canvasId: 'main' });
    assert.equal(pack.jobCount, 4);
    for (const job of JSON.parse(readFileSync(join(pack.batchDir, 'batch_jobs.json'), 'utf8'))) {
      assert.equal(job.controls.length, 1);
      assert.match(
        readFileSync(join(pack.batchDir, 'workflows', job.id + '.json'), 'utf8'),
        /MiniMaxH3FunControlNetApply/,
      );
    }
  }
  await button('打开 3D 导演台').click();
  await page.locator('.desk-resources .desk-item').getByText('block', { exact: true }).waitFor();
  assert.equal((await stage()).snapshots.length, 4);
  if (shapes.length) {
    // A texture can show in an <img> and still be rejected by WebGL. Read
    // pixels from actual captures so a blank texture cannot pass this test.
    const panorama = join(temp, 'swatch.png'),
      mesh = join(temp, 'swatch.gltf');
    execFileSync(ff.ffmpegPath, [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=0xeb8246:s=512x256',
      '-frames:v',
      '1',
      panorama,
    ]);
    const geo = Buffer.concat([
      Buffer.from(new Float32Array([-1, 0, 0, 1, 0, 0, 1, 2, 0, -1, 2, 0, 0, 0, 1, 0, 1, 1, 0, 1]).buffer),
      Buffer.from(new Uint16Array([0, 1, 2, 2, 3, 0]).buffer),
    ]);
    writeFileSync(join(temp, 'tile.bin'), geo);
    writeFileSync(
      mesh,
      JSON.stringify({
        asset: { version: '2.0' },
        buffers: [{ uri: 'tile.bin', byteLength: geo.length }],
        bufferViews: [
          [0, 48],
          [48, 32],
          [80, 12],
        ].map(([byteOffset, byteLength]) => ({ buffer: 0, byteOffset, byteLength })),
        accessors: [
          { bufferView: 0, componentType: 5126, count: 4, type: 'VEC3', min: [-1, 0, 0], max: [1, 2, 0] },
          { bufferView: 1, componentType: 5126, count: 4, type: 'VEC2' },
          { bufferView: 2, componentType: 5123, count: 6, type: 'SCALAR' },
        ],
        images: [{ uri: 'swatch.png' }],
        textures: [{ source: 0 }],
        materials: [
          { doubleSided: true, pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicFactor: 0 } },
        ],
        meshes: [{ primitives: [{ attributes: { POSITION: 0, TEXCOORD_0: 1 }, indices: 2, material: 0 }] }],
        nodes: [{ mesh: 0 }],
        scenes: [{ nodes: [0] }],
        scene: 0,
      }),
    );
    await app.evaluate(
      ({ dialog }, files) => {
        dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.shift()] });
      },
      [panorama, mesh],
    );
    await rail('灯光');
    await button('上传全景图').click();
    await button('清除背景').waitFor();
    await button('+X').click();
    await delay(380);
    await button('截图').click();
    const fifth = await check(
      async () => (await doc()).nodes.filter((n) => n.kind === 'Image')[4],
      '全景视角未保存',
    );
    const sky = tiny(ff.ffmpegPath, join(root, fifth.outputPath));
    assert(sky[0] > 180 && sky[0] > sky[2] + 60, '全景纹理加载失败');
    await rail('白模');
    await button('建模代码').click();
    await button('导入模型').click();
    await page
      .locator('.desk-modeler option')
      .getByText('swatch', { exact: true })
      .waitFor({ state: 'attached' });
    await page.locator('.desk-model-nav').getByText('正面', { exact: true }).click();
    await delay(600);
    await button('截取当前机位 → 图片').click();
    const sixth = await check(
      async () => (await doc()).nodes.filter((n) => n.kind === 'Image')[5],
      '未生成贴图模型快照',
    );
    const tile = tiny(ff.ffmpegPath, join(root, sixth.outputPath)),
      center = (32 * 96 + 48) * 3;
    assert(tile[center] > 140 && tile[center] > tile[center + 2] + 40, 'glTF 贴图未写入截图');
    await screenshot('desk-texture');
    await button('返回导演台').click();
  }
  assert.deepEqual(await invoke('listOrders', { seriesId: s }), []);
  assert(!existsSync(join(profile, 'cloud')) && !existsSync(join(profile, 'queried')));
  return {
    screen: 'desktop',
    viewport: 'WebGL',
    measured: shapes,
    connections: loaded.edges.length,
    orders: 0,
  };
}

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

export async function verifyActing({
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
  await page.waitForFunction(() => !!globalThis.videoflow);
  await app.evaluate(({ app }) => app.dock?.hide());
  const parentDir = join(temp, 'acting');
  await invoke('setSetting', 'studio.defaultRoot', parentDir);
  const {
    series: { id: s },
    index: { rootPath },
  } = await invoke('createSeries', { name: '双人排演', parentDir, aspectRatio: '9:16' });
  const {
    episode: { id: e },
  } = await invoke('createEpisode', s, '签字交接');
  for (const [id, name] of [
    ['left', '甲'],
    ['right', '乙'],
  ])
    await invoke('mutateEntity', s, { type: 'upsert', entity: { id, name, kind: 'Character' } });
  const doc = () => invoke('getCanvas', s, e, 'main');
  const load = async () => {
    const role = (await invoke('listStage3DScenes', s, e)).find((a) => a.id.startsWith('dialogue-'));
    assert(role);
    return invoke('loadStage3DScene', s, e, role.id);
  };
  await page.reload();
  await click('签字交接');
  await size(1420, 900);
  await click('3D 场景');
  await button('＋ 双人对谈').click();
  await text('甲近景').waitFor();
  await button('表演预演').click();
  const studio = page.getByTestId('acting-studio');
  await label('排演剧本').fill('甲说话，签字，放下笔，递表给乙。乙接过表，收进文件夹。');
  await button('规则草稿').click();
  await button('播放表演').waitFor();
  await check(
    async () =>
      studio
        .locator('.act-cue')
        .count()
        .then((n) => n > 20),
    '缺少调度动作',
  );
  const frames = studio.locator('canvas');
  await label('表演时间').fill('0');
  const one = await frames.screenshot();
  await button('播放表演').click();
  await delay(370);
  await button('暂停表演').click();
  assert(Number(await label('表演时间').inputValue()) > 0);
  await label('表演时间').fill('7.81');
  const other = await frames.screenshot();
  assert(!one.equals(other));
  await button('骨骼与视线').click();
  assert(!(await frames.screenshot()).equals(other));
  await screenshot('acting-bones');
  await button('骨骼与视线').click();
  await label('动作使用手').selectOption('left');
  await check(
    async () =>
      (await load()).performance?.actions.filter(
        (c) => ['pick', 'sign', 'put'].includes(c.kind) && c.hand === 'left',
      ).length === 3,
    '换手未同步',
  );
  await button('撤销表演编辑').click();
  await button('分镜').click();
  await label('表演时间').fill('4.71');
  await screenshot('acting-insert');
  await button('骨骼 GLB').click();
  const [model] = await check(
    async () => {
      const list = await invoke('listSetModels', s, e);
      return list.length && list;
    },
    '缺少骨骼动画',
    30000,
  );
  const file = readFileSync(join(rootPath, model.path));
  assert.equal(file.readUInt32LE(0), 0x46546c67);
  assert.equal(file.length, file.readUInt32LE(8));
  const json = JSON.parse(file.subarray(20, 20 + file.readUInt32LE(12)).toString('utf8'));
  assert.deepEqual(
    json.skins.map((skin) => skin.joints.length),
    [54, 54],
  );
  assert(json.animations[0].channels.length >= 70);
  await label('片长（秒）').fill('3');
  await label('片长（秒）').press('Enter');
  await check(async () => (await load()).performance?.seconds === 3, '片长修改未保存');
  await button('导出预演').click();
  const clip = await check(
    async () => (await doc()).nodes.find((a) => a.stage3d?.performanceId),
    '缺少本机预演素材',
    120000,
  );
  assert(!clip.shotMeta);
  assert.equal(clip.video.lengthFrames, 72);
  assert.equal((await doc()).nodes.filter((n) => n.kind === 'Video').length, 1);
  for (const path of [clip.outputPath, clip.stage3d.depthPath]) {
    assert(existsSync(join(rootPath, path)));
    const rows = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', join(rootPath, path)], {
        encoding: 'utf8',
      }),
    );
    const info = rows.streams.find((s) => s.codec_type === 'video');
    assert.equal(+info.nb_frames, 72);
    assert.equal(info.codec_name, 'h264');
    assert.equal(+info.width, 1080);
    assert.equal(+info.height, 1920);
  }
  await button('查看画布').click();
  await button('打开表演预演').click();
  await button('播放表演').waitFor();
  assert.equal(await label('片长（秒）').inputValue(), '3');
  const stored = await load();
  assert.equal(stored.performance.actions.find((k) => k.kind === 'sign').hand, 'right');
  await button('ComfyUI 转绘').click();
  const controls = page.getByTestId('control-studio');
  await label('导出镜头').selectOption('4');
  await controls.getByRole('button', { name: '生成本地控制包' }).click();
  const shelf = await check(
    async () => {
      const kit = await invoke('controlLibrary', s);
      return kit.history.length === 1 && kit;
    },
    '未写入独立转绘版',
    120000,
  );
  const record = (await invoke('controlVersion', s, shelf.history[0].id)).record;
  assert.equal(record.shots.length, 1);
  const target = record.shots[0];
  assert.equal(target.key, 'S05');
  assert.equal(target.length, 124);
  assert.equal(target.mode, 'depth');
  for (const name of Object.values(target.clips)) {
    const file = join(rootPath, record.path, 'inputs', name);
    const info = JSON.parse(
      execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', file], { encoding: 'utf8' }),
    ).streams[0];
    assert.equal(+info.nb_frames, 124);
    assert.equal(info.avg_frame_rate, '24/1');
  }
  await controls.locator('.ctl-tools button').first().click();
  await screenshot('control-clip');
  await controls.locator('.act-primary').click();
  const linked = await check(
    async () => (await doc()).nodes.find((n) => n.shotMeta?.blocking?.control),
    '待审转绘草稿缺失',
  );
  assert.equal(linked.video.motion.anchorFrame, target.head);
  assert.equal(linked.shotMeta.trimStartSec, target.head / 24);
  assert.equal(linked.shotMeta.trimEndSec, (target.length - target.tail) / 24);
  await assert.rejects(invoke('exportBatchPackage', s, e, { nodeIds: [linked.id] }), /关键帧/);
  await controls.locator('.act-primary').click();
  await check(async () => (await controls.innerText()).includes('保留已有编辑'), '重复操作未复用草稿');
  assert.equal((await doc()).nodes.filter((n) => n.shotMeta?.blocking?.control).length, 1);
  await button('返回表演').click();
  await button('ComfyUI 转绘').click();
  await controls.locator('.ctl-watch video').waitFor();
  await button('拆镜与参考').click();
  await label('导出镜头').selectOption('4');
  await controls.getByRole('button', { name: '生成本地控制包' }).click();
  await controls.getByRole('button', { name: '取消导出' }).click();
  await check(async () => (await controls.innerText()).includes('已取消'), '取消导出未完成', 30000);
  assert.equal((await invoke('controlLibrary', s)).history.length, 1);
  assert.deepEqual(await invoke('listOrders', { seriesId: s }), []);
  assert(!existsSync(join(profile, 'cloud')));
  return {
    controlFrames: 124,
    pendingDraft: true,
    cast: 2,
    bones: json.skins[0].joints.length,
    channels: json.animations[0].channels.length,
    frames: 72,
    reopened: true,
    orders: 0,
  };
}

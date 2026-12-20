/* global window, Event */
import assert from 'node:assert/strict';
import {verifyActing} from './acting-interactions.mjs';
import { verifyDesk } from './desk-interactions.mjs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, delimiter, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import electron from 'electron';
import { _electron } from 'playwright-core';

const temp = mkdtempSync(join(tmpdir(), 'vf-staging-'));
const project = resolve(import.meta.dirname, '..'),
  profile = join(temp, 'profile');
const packaged = process.env.VIDEOFLOW_E2E_APP;
const evidence = process.env.VIDEOFLOW_QA_OUTPUT;
if (evidence) mkdirSync(evidence, { recursive: true });
mkdirSync(profile);
if (process.platform !== 'win32')
  writeFileSync(
    join(temp, 'colab'),
    '#!/bin/sh\nif [ "$1" = "version" ]; then echo "Version: 0.8.1"; elif [ "$1" = "sessions" ]; then touch "$VIDEOFLOW_USER_DATA_DIR/queried"; echo "[?] demo-local-only | Hardware: L4 | Shape: Standard | Variant: GPU"; else touch "$VIDEOFLOW_USER_DATA_DIR/cloud"; exit 1; fi\n',
    { mode: 0o755 },
  );
const app = await _electron.launch({
  executablePath: packaged || electron,
  args: packaged ? [] : [project],
  cwd: project,
  timeout: 30000,
  env: {
    ...process.env,
    PATH: temp + delimiter + process.env.PATH,
    VIDEOFLOW_USER_DATA_DIR: profile,
    ELECTRON_RENDERER_URL: '',
    ELECTRON_ENABLE_LOGGING: '0',
  },
});
const page = await app.firstWindow();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.setDefaultTimeout(8000);
const invoke = (method, ...args) =>
  page.evaluate(({ method, args }) => window.videoflow[method](...args), { method, args });
const button = (name) => page.getByRole('button', { name, exact: true }).first();
const text = (name) => page.getByText(name, { exact: true }).first();
const label = (name) => page.getByLabel(name, { exact: true }).first();
const click = async (name) => {
  await text(name).click();
  await delay(180);
};
const size = async (w, h) => {
  await app.evaluate(({ BrowserWindow }, sz) => BrowserWindow.getAllWindows()[0].setSize(...sz), [w, h]);
  await delay(360);
};
async function check(fn, description, ms = 12000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const r = await fn();
    if (r) return r;
    await delay(140);
  }
  assert.fail(description);
}
async function screenshot(id) {
  if (evidence) await page.screenshot({ path: join(evidence, 'staging-' + id + '.png') });
}
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');

async function scenario() {
  await page.waitForFunction(() => !!window.videoflow);
  await app.evaluate(({ app }) => app.dock?.hide());
  const lib = join(temp, 'projects');
  await invoke('setSetting', 'studio.defaultRoot', lib);
  const {
    series: { id: s },
    index: { rootPath },
  } = await invoke('createSeries', { name: '过肩对话', parentDir: lib, aspectRatio: '9:16' });
  const {
    episode: { id: e },
  } = await invoke('createEpisode', s, '同场追问');
  await invoke('updateEpisodeMaster', s, e, { width: 576, height: 1024, fps: 24 });
  for (const [id, name] of [
    ['main-a', '甲'],
    ['main-b', '乙'],
    ['guest', '丙'],
  ])
    await invoke('mutateEntity', s, { type: 'upsert', entity: { id, name, kind: 'Character' } });
  const load = () => invoke('getCanvas', s, e, 'main');
  const reviews = () => invoke('listShotReviews', s, e, 'main');
  const open = async () => {
    await page.reload();
    await click('同场追问');
    await button('3D 场景').waitFor();
  };
  const edit = async (ops) => invoke('mutateCanvas', s, e, (await load()).revision, ops, 'main');
  const shot = async () => (await load()).nodes.find((n) => n.kind === 'Video');
  await open();
  await size(1420, 910);
  await click('3D 场景');
  await button('＋ 双人对谈').click();
  await label('画左角色').selectOption('main-a');
  await label('画右角色').selectOption('main-b');
  await button('建双人片场').click();
  await text('甲近景').waitFor();
  await button('批量同步全部机位').click();
  const angles = await check(
    async () => {
      const nodes = (await load()).nodes.filter((n) => n.stage3d?.role === 'still');
      return nodes.length === 5 && nodes;
    },
    '全机位快照未写入',
    18000,
  );
  const camera = angles[0].stage3d;
  assert.equal(new Set(angles.map((a) => a.outputPath)).size, 5);
  assert.equal(new Set(angles.map((a) => a.stage3d.sceneId)).size, 1);
  assert.deepEqual(
    angles.map((n) => n.stage3d.cameraId),
    ['main', 'close-a', 'close-b', 'insert', 'plan'],
  );
  const images = angles.map((n) => join(rootPath, n.outputPath));
  const hashes = images.map(digest);
  assert.equal(new Set(hashes).size, 5);
  for (const file of images) {
    const png = readFileSync(file);
    assert.equal(png.readUInt32BE(16), 576);
    assert.equal(png.readUInt32BE(20), 1024);
  }
  const room = await invoke('loadStage3DScene', s, e, camera.sceneId);
  assert.equal(room.snapshots.length, 5);
  assert(room.snapshots[1].layout.actors.length > 2);
  await screenshot('room');
  await size(1110, 755);
  await button('机位视角').click();
  await button('截取当前视角 → 画布').click();
  const repeated = await check(
    async () => (await load()).nodes.filter((n) => n.stage3d?.role === 'still')[5],
    '小窗口快照未保存',
  );
  assert.equal(digest(join(rootPath, repeated.outputPath)), hashes[0]);
  assert.deepEqual(images.map(digest), hashes);
  await button('分镜与场记').click();
  await button('从快照开始').click();
  await text('甲近景').click();
  await button('新建分镜').click();
  const actor = await check(shot, '缺少镜头');
  assert.equal(actor.shotMeta.blocking.view.camera.id, 'close-a');
  const id = actor.id;
  const request = async () => ({
    seriesId: s,
    episodeId: e,
    canvasId: 'main',
    nodeId: id,
    expectedRevision: (await load()).revision,
  });
  const pack = () => invoke('exportBatchPackage', s, e, { canvasId: 'main', nodeIds: [id] });
  await assert.rejects(pack(), /关键帧/);
  await label('动作 1 说话者').selectOption('actor-a');
  await check(async () => (await shot()).shotMeta.blocking.beats[0].speakerId === 'actor-a', '说话人未写入');
  await button('手部动作').click();
  await label('动作 1 目标道具').selectOption('pen');
  await check(
    async () => (await shot()).shotMeta.blocking.beats[0].gesture?.targetId === 'pen',
    '动作未写入',
  );
  await screenshot('plan');
  const ff = await invoke('getFfmpegStatus');
  if (!ff.ffmpegPath || !ff.ffprobePath || !ff.preferredEncoder)
    return { views: 6, media: 'skipped, requires local FFmpeg, FFprobe and H.264' };
  const clip = join(temp, 'rehearsal.mp4'),
    still = join(temp, 'frame.png');
  execFileSync(ff.ffmpegPath, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=288x512:r=30:d=5',
    '-f',
    'lavfi',
    '-i',
    'sine=frequency=350:duration=5',
    '-c:a',
    'aac',
    '-c:v',
    ff.preferredEncoder,
    '-pix_fmt',
    'yuv420p',
    clip,
  ]);
  execFileSync(ff.ffmpegPath, ['-v', 'error', '-i', clip, '-frames:v', '1', still]);
  const sourceHash = digest(clip);
  await app.evaluate(
    ({ dialog }, files) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.shift()] });
    },
    [clip, still],
  );
  await click('H3 动作引导 · 可选');
  await button('导入引导').click();
  const guide = await check(async () => (await shot()).video.motion, '没有保存排练引导');
  assert.equal(guide.kind, 'rehearsal');
  const guideInfo = await invoke('probeMedia', s, guide.path);
  assert.equal(guideInfo.hasAudio, false);
  assert.equal(guideInfo.fps, 24);
  assert.equal(digest(clip), sourceHash);
  await button('关键帧').click();
  await button('导入图片').click();
  await check(async () => (await shot()).shotMeta.blocking.keyframePath, '没有指定关键帧');
  await button('检查关键帧').click();
  await check(async () => (await reviews())[0].keyframe.status === 'flagged', 'CPU 未识别测试图缺人', 32000);
  await assert.rejects(pack(), /关键帧审核/);
  await label('复核意见').fill('这是无人物的本地测试图，验证人工复核');
  await button('确认关键帧').click();
  await check(async () => (await reviews())[0].keyframe.status === 'approved', '人工确认未保存');
  await screenshot('keyframe');
  const bundle = await pack();
  assert.equal(bundle.jobCount, 1);
  const [job] = JSON.parse(readFileSync(join(bundle.batchDir, 'batch_jobs.json'), 'utf8'));
  const workflow = readFileSync(join(bundle.batchDir, 'workflows', job.id + '.json'), 'utf8');
  assert.match(workflow, /SDPoseKeypointExtractor/);
  assert.match(workflow, /MiniMaxH3FunControlNetApply/);
  assert.match(job.prompt, /甲说话/);
  assert.match(job.prompt, /甲右手接触黑笔/);
  assert.equal(job.controls.length, 1);
  const asset = await invoke('importAssetFile', {
    seriesId: s,
    episodeId: e,
    target: 'episode_clip',
    sourcePath: clip,
  });
  await edit([{ type: 'updateNode', nodeId: id, patch: { outputPath: asset.assetPath } }]);
  await open();
  await click('场记');
  const master = () => invoke('renderMaster', s, e, { canvasId: 'main', subtitleMode: 'soft' });
  await assert.rejects(master(), /视频|复核/);
  await button('抽检视频与尾段').click();
  await check(async () => (await reviews())[0].take.status === 'flagged', '源视频应提示缺人', 35000);
  await screenshot('findings');
  await label('复核意见').fill('色条测试视频，已人工检查片尾');
  await button('确认版本').click();
  await check(async () => (await reviews())[0].take.status === 'approved', '审批结果未保存');
  const delivered = await master();
  const probed = await invoke('probeMedia', s, delivered.assetPath);
  assert(probed.hasAudio && Math.abs(probed.durationSec - 5) < 0.09);
  await button('保留原声换画面').click();
  await label('替换开始').fill('1');
  await label('替换结束').fill('3');
  await label('素材入点').fill('1');
  await label('放大').evaluate((el) => {
    el.value = '1.4';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await label('放大').press('ArrowRight');
  await button('另存为新版本').waitFor();
  await screenshot('cutaway');
  await button('另存为新版本').click();
  const fixed = await check(
    async () => {
      const n = await shot();
      return n.takes.length === 2 && n;
    },
    '没有追加版本',
    25000,
  );
  assert.equal(fixed.takes[1].origin, 'LocalEdit');
  assert.equal(fixed.takes[0].outputAssets[0], asset.assetPath);
  await check(
    async () => {
      const r = (await reviews())[0];
      return !r.take.running && r.take.status === 'flagged';
    },
    '新版本未自动抽检',
    38000,
  );
  await assert.rejects(master(), /复核/);
  const player = page.getByTestId('continuity').locator('main video').first();
  await player.evaluate((el) => {
    el.currentTime = 1.75;
  });
  await label('视频版本').selectOption(fixed.takes[0].takeId);
  await check(
    async () => (await reviews())[0].take.note === '色条测试视频，已人工检查片尾',
    '原版本意见丢失',
  );
  await check(
    async () => player.evaluate((el) => el.readyState >= 2 && Math.abs(el.currentTime - 1.75) < 0.08),
    '切版本未保留播放位置',
  );
  const stillAtStart = await invoke('captureReviewFrame', await request(), false);
  assert(existsSync(join(rootPath, stillAtStart.assetPath)));
  // The next shot must bind the exact verified end of this version. A version
  // change invalidates the old tail even when the camera and title are identical.
  const current = await shot();
  const nextPlan = { ...current.shotMeta.blocking, entry: 'continuous', keyframePath: null };
  const nextId = 'continuation';
  await edit([
    {
      type: 'addNode',
      node: {
        id: nextId,
        kind: 'Video',
        title: '续拍',
        prompt: '继续说话',
        video: { ...current.video, motion: null },
        shotMeta: { ...current.shotMeta, blocking: nextPlan },
      },
    },
  ]);
  const nextRequest = async () => ({ ...(await request()), nodeId: nextId });
  const boundary = await invoke('captureReviewFrame', await nextRequest(), true);
  assert.equal(boundary.tail.nodeId, id);
  assert(existsSync(join(rootPath, boundary.tail.path)));
  const setFrame = (keyframePath) =>
    edit([
      {
        type: 'updateNode',
        nodeId: nextId,
        patch: {
          shotMeta: { ...current.shotMeta, blocking: { ...nextPlan, tail: boundary.tail, keyframePath } },
        },
      },
    ]);
  await setFrame(boundary.assetPath);
  await invoke('decideShot', await nextRequest(), 'keyframe', 'approved', '核对过该测试片的最后一帧');
  assert.equal((await invoke('preflightShot', s, e, nextId, 'main')).ok, true);
  const continued = await invoke('exportBatchPackage', s, e, { nodeIds: [nextId] });
  const [nextJob] = JSON.parse(readFileSync(join(continued.batchDir, 'batch_jobs.json'), 'utf8'));
  assert.equal(nextJob.anchorIndex, 0);
  assert.match(
    readFileSync(join(continued.batchDir, 'workflows', nextJob.id + '.json'), 'utf8'),
    /MiniMaxH3AddGuide/,
  );
  await edit([{ type: 'selectTake', nodeId: id, takeId: fixed.takes[1].takeId }]);
  await assert.rejects(invoke('captureReviewFrame', await nextRequest(), true), /复核/);
  const invalid = await invoke('preflightShot', s, e, nextId, 'main');
  assert.equal(invalid.ok, false);
  assert.match(invalid.errors.join(' '), /尾帧/);
  await open();
  await page.getByTitle('Google Colab 算力中心').click();
  await click('离线批处理');
  const existing = label('导出镜头 甲近景');
  await existing.waitFor();
  assert.equal(await existing.isChecked(), false);
  assert.equal(await existing.isDisabled(), false);
  assert.equal(await label('导出镜头 续拍').isDisabled(), true);
  await existing.check();
  await button('导出所选镜头（1）').click();
  await page
    .getByText(/已导出 1 条任务/)
    .first()
    .waitFor();
  await screenshot('batch');
  assert.equal(existsSync(join(profile, 'queried')), false, '离线工作流不应查询 Colab 会话');
  if (process.platform !== 'win32') {
    await click('Colab CLI');
    await button('刷新会话').click();
    await button('接入网页 GPU').waitFor();
    assert(existsSync(join(profile, 'queried')));
  }
  await page.keyboard.press('Escape');
  assert.deepEqual(await invoke('listOrders', { seriesId: s }), []);
  assert(!existsSync(join(profile, 'cloud')));
  return {
    views: 6,
    media: 'verified',
    originalKept: true,
    offlineJobs: bundle.jobCount,
    orders: 0,
    duration: probed.durationSec,
  };
}
try {
  const desk = process.argv.includes('--desk');
  const acting=process.argv.includes('--acting');
  const result = desk||acting
    ? await (acting?verifyActing:verifyDesk)({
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
      })
    : await scenario();
  assert.deepEqual(errors, []);
  console.log(acting?'ACTING_UI_OK':desk ? 'DESK_UI_OK' : 'CONTINUITY_UI_OK', JSON.stringify(result));
} catch (error) {
  await screenshot('error').catch(() => {});
  console.error((await page.locator('body').innerText()).slice(-420), errors);
  throw error;
} finally {
  await app.close().catch(() => {});
  rmSync(temp, { recursive: true, force: true });
}

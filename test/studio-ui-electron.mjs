/* global window, document */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import electronPath from 'electron';
import { _electron } from 'playwright-core';

const project = resolve(import.meta.dirname, '..');
const temp = mkdtempSync(join(tmpdir(), 'videoflow-ui-'));
const data = join(temp, 'profile');
const series = join(temp, 'projects');
const evidence = process.env.VIDEOFLOW_QA_OUTPUT;
for (const dir of [data, series, evidence]) if (dir) mkdirSync(dir, { recursive: true });
// Keep discovery offline when a developer has a real Colab CLI on PATH.
if (process.platform !== 'win32') {
  writeFileSync(
    join(temp, 'colab'),
    '#!/bin/sh\nif [ "$1" = "version" ]; then echo "Version: 0.8.1"; else touch "$VIDEOFLOW_USER_DATA_DIR/cli-queried"; echo "[colab] No active sessions."; fi\n',
    { mode: 0o755 },
  );
}
const packaged = process.env.VIDEOFLOW_E2E_APP;
const app = await _electron.launch({
  executablePath: packaged || electronPath,
  args: packaged ? [] : [project],
  cwd: project,
  timeout: 25000,
  env: {
    ...process.env,
    PATH: temp + delimiter + process.env.PATH,
    VIDEOFLOW_USER_DATA_DIR: data,
    ELECTRON_RENDERER_URL: '',
    ELECTRON_ENABLE_LOGGING: '0',
  },
});
const page = await app.firstWindow();
const failures = [];
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const media = createServer((req, res) => {
  req.resume();
  if (req.url !== '/v1/images/generations') {
    res.writeHead(404);
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ data: [{ b64_json: png }] }));
});
page.on('pageerror', (e) => failures.push(e.message));
page.on('console', (message) => {
  if (message.type() === 'error') failures.push(message.text());
});
page.setDefaultTimeout(9000);
const byText = (text) => page.getByText(text, { exact: true }).first();
const byNode = (id) => page.locator(`.react-flow__node[data-id="${id}"]`);
const shortcut = process.platform === 'darwin' ? 'Meta' : 'Control';
const setSize = (w, h) =>
  app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [w, h]);
async function capture(name) {
  if (!evidence) return;
  await page.mouse.move(4, 4);
  await page.screenshot({ path: join(evidence, name + '.png') });
}

async function eventually(check, message) {
  const deadline = Date.now() + 6000;
  do {
    if (await check()) return;
    await delay(60);
  } while (Date.now() < deadline);
  assert.fail(message);
}

async function drag(from, to) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 22 });
  await page.mouse.up();
}

async function waitForViewport() {
  await eventually(
    async () =>
      page.evaluate(async () => {
        const canvas = document.querySelector('.react-flow__viewport');
        if (!canvas || canvas.querySelectorAll('.react-flow__node').length !== 4) return false;
        const transform = canvas.style.transform;
        const stable = await new Promise((resolve) =>
          window.requestAnimationFrame(() =>
            window.requestAnimationFrame(() => resolve(canvas.style.transform === transform)),
          ),
        );
        return (
          stable &&
          [...canvas.querySelectorAll('.react-flow__node')].every((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 0 && r.height > 0 && window.getComputedStyle(el).visibility === 'visible';
          })
        );
      }),
    '画布没有完成布局',
  );
}

async function connect(from, target) {
  await waitForViewport();
  const source = byNode(from);
  await source.hover();
  const center = async (loc) => {
    const bounds = await loc.boundingBox();
    assert.ok(bounds, '未找到连线手柄');
    return { x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2 };
  };
  const handle = byNode('video').locator(`[aria-label="${target}"] .vf-port-plus`);
  const origin = source.locator('.source .vf-port-plus');
  await handle.waitFor({ state: 'attached' });
  // The visible plus button sits over a draggable frame. Only start when
  // Chromium hit-tests the actual output, then wait for connection mode.
  await origin.hover();
  await waitForViewport();
  const start = await center(origin);
  const end = await center(handle);
  await page.mouse.move(start.x, start.y);
  const hit = (point, selector) =>
    page.evaluate(
      ({ point, selector }) => {
        const input = document.elementFromPoint(point.x, point.y)?.closest('.react-flow__handle');
        return input?.matches(selector) && input.closest('.react-flow__node')?.getAttribute('data-id');
      },
      { point, selector },
    );
  assert.equal(await hit(start, '.source'), from, '鼠标没有命中输出端口');
  await page.mouse.down();
  await page.mouse.move(start.x + 8, start.y, { steps: 3 });
  await page.locator('.vf-connecting').waitFor({ state: 'attached', timeout: 2500 });
  await page.mouse.move(end.x, end.y, { steps: 22 });
  assert.equal(await hit(end, '[aria-label="' + target + '"]'), 'video', '鼠标没有命中预期帧端口');
  await page.mouse.up();
}

async function checkShotBridge([seriesId, episodeId]) {
  const ff = await page.evaluate(() => window.videoflow.getFfmpegStatus());
  if (!ff.ffmpegPath || !ff.preferredEncoder) return 'skipped (no H.264 encoder)';
  const sourcePath = join(temp, 'cut.mp4');
  execFileSync(ff.ffmpegPath, [
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x192:r=24:d=4',
    '-c:v',
    ff.preferredEncoder,
    '-pix_fmt',
    'yuv420p',
    sourcePath,
  ]);
  const id = await page.evaluate(
    async ({ seriesId: s, episodeId: e, sourcePath }) => {
      const api = window.videoflow;
      const { canvas } = await api.createCanvas(s, e, '连续剪辑');
      const { assetPath } = await api.importAssetFile({
        seriesId: s,
        episodeId: e,
        sourcePath,
        target: 'episode_clip',
      });
      await api.mutateCanvas(
        s,
        e,
        canvas.revision,
        [
          ...['进桥', '出桥'].map((title, i) => ({
            type: 'addNode',
            node: {
              kind: 'Video',
              id: 'v' + i,
              title,
              outputPath: assetPath,
              position: { x: 90, y: i * 500 },
              video: { lengthFrames: 72, fps: 24, nativeAudio: false },
            },
          })),
          {
            type: 'addNode',
            node: { kind: 'Editor', id: 'output', title: '输出', position: { x: 680, y: 250 } },
          },
        ],
        canvas.id,
      );
      return canvas.id;
    },
    { seriesId, episodeId, sourcePath },
  );
  await page.reload();
  await page.getByRole('tab', { name: /第一集 · 雨后/ }).click();
  await page.getByRole('tab', { name: '连续剪辑' }).click();
  await byText('打开时间线合成').click();
  await byText('展开全屏').click();
  const warm = page.locator('video[preload="auto"]');
  await eventually(
    () => warm.evaluateAll((v) => v.length === 2 && v.every((el) => el.readyState >= 2 && el.paused)),
    '没有预加载当前镜头和下一镜',
  );
  await page.locator('div[draggable="true"]').filter({ hasText: '#01 进桥' }).last().click();
  await byText('衔接镜头').click();
  await page.getByLabel('衔接时长').selectOption('56');
  await page.getByText(/前镜收短 1\.125 秒/).waitFor();
  for (const label of ['当前镜尾帧', '下一镜首帧']) {
    await eventually(
      () => page.getByAltText(label).evaluate((img) => img.naturalWidth > 0),
      '衔接帧预览加载失败',
    );
  }
  await page.getByLabel('运动与声音').fill('跟随同一只纸船向右漂');
  await capture('14-bridge');
  await byText('添加衔接镜头').click();
  await byText('3 镜 · 6.0s').waitFor();
  const current = await page.evaluate(
    (args) => window.videoflow.getCanvas(...args),
    [seriesId, episodeId, id],
  );
  const bridge = current.nodes.find((n) => n.id === current.storyboardOrder[1]);
  assert.equal(bridge.video.mode, 'Fl2va');
  assert.equal(bridge.video.lengthFrames, 56);
  assert.notEqual(bridge.video.firstFrame, bridge.video.lastFrame);
  assert.equal(bridge.prompt, '跟随同一只纸船向右漂');
  assert.equal(
    (await page.evaluate(() => window.videoflow.listOrders({}))).length,
    1,
    '添加衔接不应触发生成',
  );
  await byText('衔接镜头待生成 · 在画布查看').click();
  await byNode(bridge.id).waitFor();
  return 'passed';
}

try {
  await page.waitForFunction(() => Boolean(window.videoflow));
  const ids = await page.evaluate(
    async ({ series, bin, agent }) => {
      const api = window.videoflow;
      await api.setSetting('studio.defaultRoot', series);
      // Simulate an old probe from a GPU that has already been released.
      await api.upsertProvider({
        providerId: 'old-comfy',
        kind: 'comfyui',
        label: '已释放',
        enabled: true,
        config: {
          endpoints: [
            {
              id: 'colab-cli:old',
              baseUrl: 'http://127.0.0.1:1',
              label: '旧转发',
              enabled: false,
              cuPerHour: 2.73,
              lastProbe: { ok: true, probedAt: 1 },
            },
          ],
        },
      });
      await api.upsertAgentInstance({
        instanceId: 'fixture',
        label: '本地测试导演',
        adapterId: 'acp',
        config: { binaryPath: bin, launchArgs: [agent] },
        enabled: true,
        isDefault: true,
      });
      const {
        series: { id: sid },
      } = await api.createSeries({ name: '城市来信' });
      const {
        episode: { id: eid },
      } = await api.createEpisode(sid, '第一集 · 雨后');
      const { canvas } = await api.createCanvas(sid, eid, '备选镜头');
      await api.mutateCanvas(
        sid,
        eid,
        canvas.revision,
        [
          {
            type: 'addNode',
            node: { kind: 'Image', id: 'dawn', title: '清晨', position: { x: 100, y: 100 } },
          },
          {
            type: 'addNode',
            node: { kind: 'Image', id: 'night', title: '入夜', position: { x: 100, y: 425 } },
          },
          {
            type: 'addNode',
            node: {
              kind: 'Video',
              id: 'video',
              title: '延时镜头',
              position: { x: 690, y: 170 },
              prompt: '从日出到夜幕降临',
              video: { mode: 'Fl2va', lengthFrames: 120, fps: 24 },
            },
          },
          { type: 'groupNodes', nodeIds: ['night', 'dawn'], title: '首尾帧', frameId: 'frames' },
        ],
        canvas.id,
      );
      return [sid, eid, canvas.id];
    },
    { series, bin: process.execPath, agent: join(project, 'test/fixtures/mock-acp-mcp.mjs') },
  );
  const readCanvas = () => page.evaluate((ids) => window.videoflow.getCanvas(...ids), ids);
  await page.reload();
  await byText('第一集 · 雨后').click();
  await page.getByRole('tab', { name: '备选镜头' }).click();
  await byNode('video').waitFor();
  await page.getByText(/时间线 · 1 镜 · 5.0s/).waitFor();
  assert.equal(await page.getByLabel('删除 画布 1').count(), 0);
  assert.equal(
    (await page.getByTitle('Google Colab 算力中心').innerText()).trim(),
    'Colab',
    '已释放的会话不应显示为在线',
  );
  await connect('night', '尾帧');
  await eventually(async () => (await readCanvas()).edges[0]?.toPortId === 'last_frame', '尾帧连线未保存');
  await page.locator('path.vf-edge-base').first().waitFor({ state: 'attached' });
  await connect('dawn', '首帧');
  await eventually(async () => (await readCanvas()).edges[1]?.toPortId === 'first_frame', '首帧连线未保存');

  await page.locator('path.vf-edge-base').nth(1).waitFor({ state: 'attached' });
  assert.deepEqual(
    (await readCanvas()).nodes.slice(0, 2).map((n) => n.position),
    [
      { x: 100, y: 100 },
      { x: 100, y: 425 },
    ],
    '连线不应移动分组',
  );
  const first = page.locator('path.vf-edge-base').first();
  const point = await first.evaluate((path) => {
    const at = (distance) => path.getPointAtLength(distance).matrixTransform(path.getScreenCTM());
    const total = path.getTotalLength();
    const source = document.querySelector('[data-id="night"].react-flow__node').getBoundingClientRect();
    const target = document.querySelector('[data-id="video"].react-flow__node').getBoundingClientRect();
    const mid = at(total / 2);
    return {
      dx: Math.abs(at(0).x - source.right),
      dy: Math.abs(at(total).x - target.left),
      x: mid.x,
      y: mid.y,
    };
  });
  assert.ok(point.dx < 2 && point.dy < 2, '连线必须贴紧两端卡片');
  await page.mouse.click(point.x, point.y);
  await page.keyboard.press('Backspace');
  await eventually(async () => (await readCanvas()).edges.length === 1, '不能删除选中的连线');
  await page.keyboard.press(shortcut + '+z');
  await eventually(async () => (await readCanvas()).edges.length === 2, '无法撤销连线删除');

  await page.locator('path.vf-edge-base').nth(1).waitFor({ state: 'attached' });
  await page.getByTitle('适应视图', { exact: true }).click();
  const before = (await readCanvas()).nodes;
  await eventually(
    async () =>
      byNode('frames').evaluate((el) => {
        const rect = el.getBoundingClientRect();
        return rect.left > 55 && rect.bottom < window.innerHeight - 45;
      }),
    '适应视图没有完整显示分组框',
  );
  await waitForViewport();
  const group = await byNode('frames').boundingBox();
  const handle = { x: group.x + group.width - 19, y: group.y + group.height * 0.6 };
  const hitNode = await page.evaluate(
    ({ x, y }) => document.elementFromPoint(x, y)?.closest('.react-flow__node')?.dataset.id,
    handle,
  );
  assert.equal(hitNode, 'frames', '拖拽坐标应在分组框内');
  await drag(handle, { x: handle.x + 46, y: handle.y - 38 });
  await eventually(async () => (await readCanvas()).nodes[3].position.x !== before[3].position.x, '框未移动');
  const after = (await readCanvas()).nodes;
  const dx = (i) => after[i].position.x - before[i].position.x;
  assert.deepEqual([dx(0), dx(1), dx(2)], [dx(3), dx(3), 0]);
  await page.keyboard.press(shortcut + '+z');
  await eventually(
    async () => (await readCanvas()).nodes[0].position.x === before[0].position.x,
    '分组移动无法撤销',
  );

  await byNode('video').click();
  const generate = page.getByRole('button', { name: '生成', exact: true });
  await generate.waitFor();
  async function checkLayout(width, height) {
    await setSize(width, height);
    await page.waitForFunction((w) => window.innerWidth === w, width);
    await eventually(
      () =>
        generate.evaluate((button) => {
          const node = document.querySelector('.react-flow__node[data-id="video"]').getBoundingClientRect();
          const bar = button.closest('.nodrag.nopan.absolute').getBoundingClientRect();
          const rect = button.getBoundingClientRect();
          return (
            node.bottom < bar.top &&
            bar.bottom < window.innerHeight &&
            bar.left > 0 &&
            button.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
          );
        }),
      '生成栏被遮挡或盖住了选中的镜头',
    );
  }
  await checkLayout(1440, 900);
  const frameTiles = page.locator('[data-frame-role]');
  assert.deepEqual(
    await frameTiles.evaluateAll((tiles) => tiles.map((tile) => tile.title)),
    ['首帧 · 清晨', '尾帧 · 入夜'],
    '生成栏应按首尾帧显示，不按拖线顺序',
  );
  await capture('canvas-dark');
  // Trigger both edits in the same event loop turn, when the mode picker steals focus.
  await page.locator('textarea[placeholder^="描述你想"]').fill('日光逐渐变成夜色');
  await page.evaluate(() => {
    document.querySelector('textarea[placeholder^="描述你想"]').blur();
    const mode = document.querySelector('select[aria-label="视频生成模式"]');
    mode.value = 'T2v';
    mode.dispatchEvent(new window.Event('change', { bubbles: true }));
  });
  await eventually(async () => {
    const shot = (await readCanvas()).nodes.find((n) => n.id === 'video');
    return shot.prompt === '日光逐渐变成夜色' && shot.video.mode === 'T2v';
  }, '切换模式时提示词被覆盖');
  await byNode('video').locator('[data-handleid="in-Image"]').waitFor({ state: 'attached', timeout: 2400 });
  assert.equal(await page.locator('path.vf-edge-base').count(), 2);
  await page.getByLabel('视频生成模式').selectOption('Fl2va');
  await eventually(async () => (await readCanvas()).nodes[2].video.mode === 'Fl2va', '无法恢复首尾帧模式');
  await byNode('video').getByLabel('尾帧').waitFor({ state: 'attached' });
  assert.deepEqual(
    (await readCanvas()).edges.map((e) => e.toPortId),
    ['last_frame', 'first_frame'],
  );
  await byText('展开 Agent').click();
  await page.getByTitle('停靠右侧栏').waitFor();
  await checkLayout(1440, 900);
  await page.getByRole('button', { name: /暗色主题/ }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await checkLayout(1080, 680);
  await capture('agent-light');
  await setSize(1440, 900);
  await page.getByPlaceholder(/描述你要怎么调整这集/).fill('/canvas-wiring-auditor 检查连线');
  await page.getByTitle('发送 (⌘Enter)').click();
  await byText('允许一次').waitFor();
  await page.keyboard.press(shortcut + '+j');
  await byText('展开 Agent').click();
  await byText('允许一次').click();
  await page.getByText(/doctor（结构化结果）/).waitFor();
  const thread = await page.evaluate(async ([s, e]) => {
    const api = window.videoflow;
    const [t] = await api.listDirectorThreads(s, e);
    const events = await api.listDirectorEvents(t.threadId);
    return {
      state: await api.getDirectorRunState(t.threadId),
      user: events.find((ev) => ev.kind === 'user-message').payload,
    };
  }, ids);
  assert.deepEqual(thread.user.skillIds, ['canvas-wiring-auditor']);
  assert.equal(thread.state.approvals.length + thread.state.interactions.length, 0);
  await byText('新对话').click();
  await page.getByLabel('新对话使用的导演').selectOption('default-codex', { timeout: 2000 });
  await byText('新建对话').click();
  await eventually(
    async () =>
      page.evaluate(async ([s, e]) => {
        const chats = await window.videoflow.listDirectorThreads(s, e);
        return (
          chats.length === 2 && chats[0].instanceId === 'default-codex' && chats[1].instanceId === 'fixture'
        );
      }, ids),
    '切换导演应创建新会话并保留原对话',
  );
  assert.equal((await page.evaluate(([s, e]) => window.videoflow.getCanvas(s, e), ids)).nodes.length, 0);
  await page.evaluate(async ([sid, eid]) => {
    const api = window.videoflow;
    const doc = await api.loadRemake(sid, eid);
    doc.sourceVideoRelPath = `episodes/${eid}/assets/clips/fixture.mp4`;
    doc.shots = [
      {
        id: 's1',
        index: 1,
        startSec: 5,
        endSec: 7,
        durationSec: 2,
        notes: '序幕',
        promptDraft: '广角',
        status: 'approved',
      },
    ];
    await api.saveRemake(sid, eid, doc);
  }, ids);
  await byText('拉片').click();
  assert.equal(await page.getByTitle('停靠右侧栏').count(), 0, '工作台不应被浮动导演面板遮挡');
  await page.getByPlaceholder(/导入画布后将作为视频节点/).fill('雨中长镜头');
  await page.getByTitle('关闭拉片改片').click();
  await byText('互动').click();
  await byText('新增节点').click();
  await page.getByPlaceholder('输入场景或节点名称').fill('雨后车站');
  await page.getByTitle('关闭互动影游').click();
  await byText('3D 场景').click();
  await page.getByPlaceholder('场景名称', { exact: true }).fill('夜景片场');
  await page.getByTitle('关闭 3D 片场').click();
  const drafts = await page.evaluate(async ([sid, eid]) => {
    const api = window.videoflow;
    return [
      (await api.loadRemake(sid, eid)).shots[0].promptDraft,
      (await api.loadInteractiveStory(sid, eid)).nodes.at(-1)?.title,
      (await api.loadStage3DScene(sid, eid, 'default')).title,
    ];
  }, ids);
  assert.deepEqual(drafts, ['雨中长镜头', '雨后车站', '夜景片场'], '关闭工作台丢失编辑内容');
  assert.equal(existsSync(join(data, 'cli-queried')), false, '本地创作不应自动请求云端会话或登录');
  // Simulate just the native dialog. Exercise real file copying, IPC and frame thumbnail order.
  await new Promise((resolve) => media.listen(0, '127.0.0.1', resolve));
  const images = ['first', 'last'].map((name) => {
    const file = join(temp, name + '.png');
    writeFileSync(file, Buffer.from(png, 'base64'));
    return file;
  });
  await app.evaluate(({ dialog }, files) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [files.shift()] });
  }, images);
  const orderId = await page.evaluate(
    async ({ ids: [sid, eid, canvasId], port }) => {
      const v = window.videoflow;
      const canvas = await v.getCanvas(sid, eid, canvasId);
      await v.mutateCanvas(
        sid,
        eid,
        canvas.revision,
        [
          ...canvas.edges.map((edge) => ({ type: 'deleteEdge', edgeId: edge.id })),
          { type: 'updateNode', nodeId: 'night', patch: { prompt: '夜色' } },
        ],
        canvasId,
      );
      await v.upsertProvider({
        providerId: 'test-image',
        kind: 'openai_compat',
        label: '本机测试',
        enabled: true,
        config: { baseUrl: 'http://127.0.0.1:' + port },
      });
      const run = await v.runWorkflow(sid, eid, { nodeIds: ['night'], canvasId, providerId: 'test-image' });
      return run.orderIds[0];
    },
    { ids, port: media.address().port },
  );
  assert.ok(orderId, '未生成本地测试订单');
  await eventually(
    () =>
      page.evaluate(
        async (id) =>
          (await window.videoflow.listOrders({})).some((o) => o.orderId === id && o.status === 'Saved'),
        orderId,
      ),
    '本地测试订单未保存',
  );
  await waitForViewport();
  assert.equal(
    await page.locator('.react-flow__node:visible').count(),
    4,
    '订单刷新后节点应保留已测量的尺寸',
  );
  await page.reload();
  await page.getByRole('tab', { name: /第一集 · 雨后/ }).click();
  await byNode('video').waitFor();
  await waitForViewport();
  await byNode('video').click();
  for (const role of ['first_frame', 'last_frame']) {
    await byText('上传').click();
    await page.locator(`[data-frame-role="${role}"] img`).waitFor();
  }
  const params = (await readCanvas()).nodes.find((n) => n.id === 'video').video;
  assert.match(params.firstFrame, /first[-.]/);
  assert.match(params.lastFrame, /last[-.]/);
  await page.getByTitle('任务队列', { exact: true }).first().click();
  await page.getByText(orderId.slice(-8) + ' · test-image', { exact: true }).waitFor({ timeout: 2500 });
  const bridgeTest = await checkShotBridge(ids);
  assert.deepEqual(failures, []);
  console.log('STUDIO_UI_OK', {
    bridgeTest,
    edgeGapsPx: [point.dx, point.dy],
    windows: 2,
    approvals: 1,
    draftSaves: drafts.length,
    frameUploads: 2,
    packaged: Boolean(packaged),
  });
} catch (error) {
  await capture('failure');
  throw error;
} finally {
  media.close();
  await app.close();
  rmSync(temp, { recursive: true, force: true });
}

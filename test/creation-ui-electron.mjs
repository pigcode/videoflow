/* global window */
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve, join, delimiter } from 'node:path';
import { tmpdir } from 'node:os';
import assert from 'node:assert/strict';
import electronPath from 'electron';
import { _electron } from 'playwright-core';

const cwd = resolve(import.meta.dirname, '..');
const temp = mkdtempSync(join(tmpdir(), 'vf-create-')),
  profile = join(temp, 'profile');
mkdirSync(profile);
if (process.platform !== 'win32') writeFileSync(join(temp, 'colab'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
const evidence = process.env.VIDEOFLOW_QA_OUTPUT;
if (evidence) mkdirSync(evidence, { recursive: true });
const initial = '（陆晴低头签字，放笔向右递表）陆晴：「四点去河边。」\n（许冬接表放进红夹）许冬：「等我。」';
const rewrite = '陆晴：「咱们四点河边见！」\n许冬：「好。」';
const turns = [],
  failures = [];
const server = createServer(async (req, res) => {
  try {
    const send = (data) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify(data));
    };
    assert.equal(req.headers.authorization, undefined);
    if (req.url === '/v1/models')
      return send({ data: [{ id: 'short-text' }, { id: 'another-text' }, { id: 'studio-image' }] });
    assert.equal(req.url, '/v1/chat/completions');
    const bytes = [];
    for await (const part of req) bytes.push(part);
    const body = JSON.parse(Buffer.concat(bytes));
    turns.push({ model: body.model, text: body.messages[0].content });
    const text = [initial, rewrite.replace('四点', '五点'), '接续成功', '新上下文'][turns.length - 1];
    send({ choices: [{ message: { role: 'assistant', content: text } }] });
  } catch (e) {
    failures.push(String(e));
    res.writeHead(400);
    res.end();
  }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = 'http://127.0.0.1:' + server.address().port;
const bin = process.env.VIDEOFLOW_E2E_APP;
const app = await _electron.launch({
  executablePath: bin || electronPath,
  cwd,
  args: bin ? [] : [cwd],
  env: {
    ...process.env,
    PATH: temp + delimiter + process.env.PATH,
    VIDEOFLOW_USER_DATA_DIR: profile,
    ELECTRON_RENDERER_URL: '',
    ELECTRON_ENABLE_LOGGING: '0',
  },
});
const p = await app.firstWindow();
p.setDefaultTimeout(9500);
p.on('pageerror', (e) => failures.push(e.message));
const title = (s) => p.getByTitle(s, { exact: true }).first();
const btn = (name) => p.getByRole('button', { name, exact: true }).first();
const label = (name) => p.getByLabel(name, { exact: true }).first();
const click = async (s) => p.getByText(s, { exact: true }).first().click();
const call = (method, ...args) =>
  p.evaluate(([method, args]) => window.videoflow[method](...args), [method, args]);
const capture = async (name) => {
  if (evidence) {
    await p.mouse.move(4, 5);
    await p.screenshot({ path: join(evidence, 'creation-' + name + '.png'), scale: 'css' });
  }
};
const resize = (w, h) =>
  app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0].setSize(...size), [w, h]);
const send = async (text) => {
  await p.locator('textarea:visible').last().fill(text);
  await title('发送 (⌘Enter)').click();
};
const setup = async (name, makeDefault) => {
  await btn('添加 Agent').click();
  await label('实例类型').selectOption('vf-chat');
  await label('Agent 名称').fill(name);
  await label('文本供应商').selectOption({ label: '本机兼容接口' });
  assert.equal(await label('Agent 默认模型').inputValue(), 'short-text');
  await label('额外模型 ID').fill('another-text');
  if (makeDefault) await p.getByText('作为新对话默认', { exact: true }).click();
  await btn('保存 Agent').click();
  await p.getByText('已保存 ' + name, { exact: true }).waitFor();
};
const picker = async () => {
  await btn('切换 Agent 和模型').click();
  await p.getByRole('dialog', { name: '选择导演和模型' }).waitFor();
};
try {
  await p.waitForFunction(() => !!window.videoflow);
  await call('setSetting', 'studio.defaultRoot', join(temp, 'library'));
  await resize(1450, 956);
  await click('设置');
  await click('模型供应商');
  await btn('添加 openai_compat').click();
  await label('供应商名称').fill('本机兼容接口');
  await label('供应商地址').fill(base);
  await label('提供方文本模型').fill('short-text');
  await label('提供方出图模型').fill('studio-image');
  await btn('保存服务').click();
  await p.getByText('已保存 本机兼容接口', { exact: true }).waitFor();
  await btn('测试连接').click();
  await p
    .getByText(/连接正常/)
    .first()
    .waitFor();
  await click('本机 Agent');
  await setup('编剧 A', true);
  await setup('编剧 B', false);
  await btn('刷新模型').click();
  await p.getByText('已获取 2 个模型', { exact: true }).waitFor();
  await capture('instances');
  await click('默认 Agent 与模型');
  await label('真人定帧提供方').selectOption({ label: '本机兼容接口' });
  await title('保存真人定帧').click();
  await p
    .getByText(/已保存真人定帧/)
    .first()
    .waitFor();
  assert.equal((await call('getSetting', 'director.imageRoute')).modelId, 'studio-image');
  await capture('defaults');
  await p.reload();
  await btn('先写剧本').click();
  await label('新项目画幅').selectOption('9:16');
  await picker();
  await title('编剧 A').click();
  await p.locator('.vf-pick-option[title="another-text"]').click();
  await btn('收藏 another-text').click();
  await capture('picker');
  await btn('应用选择').click();
  await p.getByPlaceholder(/写下故事、角色和冲突/).fill('签字、递表和收表，一场双人走廊戏');
  await btn('发送创意').click();
  await btn('继续打磨').waitFor();
  assert.equal(turns.length, 1);
  assert.equal(turns[0].model, 'another-text');
  const inbox = await call('ensureInboxSeries');
  const s = inbox.series.id,
    e = inbox.series.episodes[0].id;
  const canvas = () => call('getCanvas', s, e, 'main');
  const ep = await call('getEpisode', s, e);
  assert.equal(ep.master.height, 1920);
  assert.equal(ep.master.width, 1080);
  assert.equal((await canvas()).nodes.find((n) => n.kind === 'Script').textContent, initial);
  await btn('继续打磨').click();
  await label('打磨范围').selectOption('actions');
  await label('锁定关键词').fill('四点');
  await send('帮我压短对白');
  await btn('校订后另存').waitFor();
  assert.equal((await canvas()).nodes.length, 1);
  await btn('校订后另存').click();
  await label('校订剧本').fill(rewrite);
  await btn('另存剧本').click();
  await p.getByText(/校订内容已存为/).waitFor();
  const revised = (await canvas()).nodes.filter((n) => n.kind === 'Script');
  assert.equal(revised.length, 2);
  assert(revised[1].textContent.includes('陆晴低头签字'));
  assert(revised[1].textContent.includes('咱们四点'));
  assert.equal(turns.length, 2);
  await capture('correction');
  await btn('智能').click();
  await picker();
  await title('编剧 B').click();
  await label('自定义模型 ID').fill('custom-text');
  await btn('选用').click();
  assert(await label('让新模型接续最近对话').isChecked());
  await btn('应用选择').click();
  await send('我们刚刚讨论了什么？');
  await p.getByText('接续成功', { exact: true }).waitFor();
  assert.equal(turns[2].model, 'custom-text');
  assert(turns[2].text.includes('咱们四点'));
  await picker();
  await title('编剧 A').click();
  await label('让新模型接续最近对话').uncheck();
  await btn('应用选择').click();
  await send('只说你好');
  await p.getByText('新上下文', { exact: true }).waitFor();
  assert.equal(turns[3].text, '只说你好');
  await resize(1120, 720);
  await picker();
  await capture('compact');
  const box = await p.locator('.vf-pick').boundingBox();
  assert(
    box &&
      box.x >= 0 &&
      box.y >= 0 &&
      (await p.evaluate(
        (b) => b.x + b.width <= window.innerWidth && b.y + b.height <= window.innerHeight,
        box,
      )),
  );
  await p.keyboard.press('Escape');
  const performances = p.getByRole('button', { name: '排演这版', exact: true });
  assert.equal(await performances.count(), 2);
  await performances.last().click();
  await p.getByTestId('acting-studio').waitFor();
  const doc = await canvas();
  const actor = doc.nodes.find((n) => n.kind === 'Stage3D');
  assert(actor);
  assert.equal(
    (await call('loadStage3DScene', s, e, actor.stage3d.sceneId)).performance.script,
    revised[1].textContent,
  );
  assert.equal((await call('listOrders', { seriesId: s })).length, 0);
  assert.deepEqual(failures, []);
  console.log('CREATION_UI_OK', { turns: turns.length, drafts: revised.length, packaged: Boolean(bin) });
} catch (err) {
  await capture('failure');
  console.error(String(await p.locator('body').innerText()).slice(-490));
  throw err;
} finally {
  await app.close();
  server.closeAllConnections();
  server.close();
  rmSync(temp, { recursive: true, force: true });
}

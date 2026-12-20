/* global window */
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, delimiter } from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const project = resolve(import.meta.dirname, '..');
const t = mkdtempSync(join(tmpdir(), 'vf-identity-test-')),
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
    await p.screenshot({ path: join(evidence, 'identity-' + name + '.png'), scale: 'css' });
  }
};
const pick = async (file) =>
  app.evaluate(({ dialog }, name) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [name] };
    };
  }, file);
const fixture = join(project, 'build/icon.png'),
  other = join(t, 'result.jpg'),
  sound = join(t, 'voice.wav');
try {
  await p.waitForFunction(() => !!window.videoflow);
  await call('setSetting', 'studio.defaultRoot', join(t, 'series'));
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1350, 842));
  writeFileSync(
    other,
    new Uint8Array(
      await app.evaluate(
        ({ nativeImage }, path) => Array.from(nativeImage.createFromPath(path).toJPEG(75)),
        fixture,
      ),
    ),
  );
  const wav = Buffer.alloc(16044);
  wav.write('RIFF');
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(16000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(16000, 40);
  for (let i = 44; i < wav.length; i += 2) wav.writeInt16LE(Math.round(6500 * Math.sin(i / 5)), i);
  writeFileSync(sound, wav);
  await call('upsertAgentInstance', {
    instanceId: 'fixture-actor',
    adapterId: 'acp',
    label: '本机协议夹具',
    enabled: true,
    isDefault: true,
    config: {
      binaryPath: process.execPath,
      launchArgs: [join(project, 'test/fixtures/space-acp.mjs'), fixture, other],
      defaultModelId: 'local',
    },
  });
  const detail = await call('createSeries', { name: '群像实测', aspectRatio: '9:16' }),
    s = detail.series.id;
  const e = (await call('createEpisode', s, '核对声音')).episode.id;
  await p.reload();
  await p.getByText('项目', { exact: true }).first().click();
  await p.getByText('群像实测', { exact: true }).first().click();
  await p.getByText('共享库', { exact: true }).first().click();
  const roster = p.getByTestId('character-roster'),
    editor = p.getByTestId('character-editor');
  const create = async (name, alias, voiceOnly) => {
    await button('新增角色').click();
    await label('档案名称').fill(name);
    await button('创建并绑定').click();
    await editor.waitFor();
    await label('角色别名').fill(alias);
    if (voiceOnly) await editor.getByRole('button', { name: '仅声音', exact: true }).click();
    else {
      await pick(fixture);
      await button('导入定妆照').click();
      await editor.locator('img').first().waitFor();
    }
    await pick(sound);
    await button('导入声音').click();
    await editor.locator('audio').waitFor();
    await capture(voiceOnly ? 'offscreen' : 'actor');
    await button('保存并锁定').click();
    await editor.waitFor({ state: 'hidden' });
  };
  await create('梁然', '小梁', false);
  await create('方明', '方总', true);
  await roster.getByText('已锁定 2 / 2').waitFor();
  await capture('roster');
  await button('试配台词').click();
  const test = p.getByTestId('casting-check');
  await label('试配镜头与台词').fill('方总（免提音）：「小梁，别急。」小梁：「好。」');
  assert.equal(await test.locator('[data-cast-face]').count(), 1);
  assert.deepEqual(await test.locator('[data-cast-voice] b').allInnerTexts(), ['方明', '梁然']);
  await test.getByRole('button', { name: '完成', exact: true }).click();
  const rows = await call('listEntities', s);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].identity.mode, 'actor');
  assert.equal(rows[1].identity.mode, 'voice');
  const folder = join(t, 'archive');
  mkdirSync(folder);
  writeFileSync(join(folder, 'profile.json'), JSON.stringify({ id: 'p1', name: '梁然' }));
  await pick(folder);
  await button('导入角色包').click();
  await p.getByText(/未新增素材/).waitFor();
  assert.equal((await call('listEntities', s)).length, 2);
  await p.reload();
  await p.getByText('核对声音', { exact: true }).first().click();
  await button('Agent 生图').click();
  await label('Agent 生图要求').fill('固定角色验收。小梁在窗边，方总打来电话。');
  await lab.getByTestId('image-attachment-preview').locator('img').waitFor();
  assert.equal(await lab.locator('[data-cast-id]').count(), 1);
  assert.equal(await label('出图画幅').inputValue(), '9:16');
  await label('出图画幅').selectOption('1:1');
  await capture('selected');
  await button('确认生成 1 张图片').click();
  await button('查看画布').click();
  const media = (await call('getCanvas', s, e, 'main')).nodes.find((n) => n.kind === 'Image' && n.outputPath);
  assert.equal(media.characterCast.length, 1);
  assert.equal(media.characterCast[0].entityId, rows[0].id);
  assert(media.takes[0].tags.includes('梁然 V1'));
  assert.equal((await call('listOrders', { seriesId: s })).length, 0);
  assert.deepEqual(errors, []);
  console.log('IDENTITY_UI_OK', { profiles: rows.length, agentInput: 1, orders: 0, packaged: !!bin });
} catch (e) {
  await capture('failed');
  console.error((await p.locator('body').innerText()).slice(-530));
  throw e;
} finally {
  await app.close();
  rmSync(t, { recursive: true, force: true });
}

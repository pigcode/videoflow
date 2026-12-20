import { afterEach, describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { VideoFlowDb } from '../src/main/db';
import { preparePortrait } from '../src/main/media/portrait';
import { dialogueTiming } from '@shared/timeline';
import { StudioStore, sha256File } from '../src/main/studio/store';
import {
  autoCast,
  matchCharacters,
  findCharacter,
  imageRoles,
  faceFor,
  voiceFor,
  identityMode,
} from '../src/shared/identity';
import { exportSeriesZip } from '../src/main/studio/import-export';
import { unzipSync } from 'fflate';
import { resolveNodeInputs, preflightShot } from '../src/main/orders/fingerprint';
import { castBindings } from '../src/main/continuity/casting';
import { buildMinimaxH3Ref2vaWorkflow } from '../src/main/providers/comfyui';
import { dialogueScene } from '../src/shared/staging';
import { inheritStyle, transferMatches } from '../src/shared/control/reuse';
import { freezeAssets } from '../src/main/control/library';
import type { TransferInfo } from '../src/shared/control/types';
import { directScript } from '../src/shared/acting/score';
import type { StoryEntity } from '../src/shared/studio-types';

const clean: Array<() => void> = [];
afterEach(() => {
  for (const fn of clean.splice(0)) fn();
});
function wav(seed: number) {
  const buf = Buffer.alloc(44 + 1600);
  buf.write('RIFF');
  buf.writeUInt32LE(buf.length - 8, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(16000, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(buf.length - 44, 40);
  for (let i = 44; i < buf.length; i += 2) buf.writeInt16LE(Math.round(Math.sin(seed * i * 0.15) * 7400), i);
  return buf;
}
async function setup(lock = true) {
  const path = mkdtempSync(join(tmpdir(), 'vf-roles-')),
    db = new VideoFlowDb(':memory:'),
    store = new StudioStore(db);
  clean.push(() => {
    db.close();
    rmSync(path, { recursive: true, force: true });
  });
  const item = await store.createSeries({ name: '演员', parentDir: path }),
    s = item.series.id,
    root = item.index.rootPath;
  const first = (await store.mutateEntity(s, { type: 'upsert', entity: { kind: 'Character', name: '梁然' } }))
    .entities[0];
  const bank = join(path, 'cast'),
    asset = readFileSync(join(process.cwd(), 'build/icon.png'));
  for (const [i, name] of ['梁然', '林可', '方明'].entries()) {
    const folder = join(bank, 'p' + i);
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, 'profile.json'),
      JSON.stringify({
        id: 'role-' + i,
        name,
        role: '新人' + i,
        nickname: ['小梁', '可可', '方总'][i],
        status: i === 2 ? 'voice_locked_offscreen' : 'fully_locked',
        voice_ref_duration_s: 0.1,
      }),
    );
    if (i !== 2) writeFileSync(join(folder, 'hero_locked.jpg'), asset);
    writeFileSync(join(folder, 'voice_ref.wav'), wav(i + 1));
  }
  await store.importFolderToBatch(s, bank);
  const all = await store.listEntities(s);
  if (lock)
    await store.editCharacters(
      s,
      all.map((e) => ({ id: e.id, updatedAt: e.updatedAt, action: 'lock' })),
    );
  const roles = await store.listEntities(s);
  const { episode, canvas } = await store.createEpisode(s, '第一集');
  const e = episode.id;
  const doc = (
    await store.mutateCanvas(s, e, canvas.revision, [
      {
        type: 'addNode',
        node: {
          kind: 'Video',
          id: 'shot',
          title: '对话',
          prompt: '梁然在旁边。方总（电话音）：「小梁！你那边怎么样？」小梁：「马上好。」',
        },
      },
    ])
  ).canvas;
  const n = doc.nodes[0];
  return {
    db,
    store,
    path,
    s,
    e,
    bank,
    root,
    first,
    all,
    roles,
    doc,
    n,
    context: await store.generationContext(s),
  };
}
describe('固定角色', () => {
  it('对白可以先于画面导入，只有真实片长相差超过一帧才提示', () => {
    expect(dialogueTiming(0, 275, 24)).toBeNull();
    expect(dialogueTiming(275, 275 + 1 / 24, 24)).toBeNull();
    expect(dialogueTiming(275, 265, 24)).toContain('补静音');
    expect(dialogueTiming(275, 279, 24)).toContain('截去');
  });
  it('预览不改档，接受后才选择新主图并保留声音，不能重复接受过期版本', async () => {
    const { roles, root, store, s } = await setup();
    const [role] = roles;
    const request = { id: role.id, image: role.identity!.face!.id, updatedAt: role.updatedAt, crop: 'tight' };
    const result = await preparePortrait(store, s, request, async (file, crop) => {
      expect(file).toBe(join(root, role.identity!.face!.path));
      expect(crop).toBe('tight');
      return Buffer.concat([readFileSync(file), Buffer.from('cutout')]);
    });
    expect((await store.listEntities(s))[0]).toEqual(role);
    const accepted = await store.acceptPortrait(result);
    expect(accepted.role.identity?.voice).toEqual(role.identity?.voice);
    expect(accepted.role.identity?.version).toBe(role.identity!.version + 1);
    expect(faceFor(accepted.role)).toBe(accepted.portraitPath);
    expect(accepted.role.images.find((e) => e.id === request.image)?.role).toBe('Angle');
    await expect(store.acceptPortrait(result)).rejects.toThrow('已变化');
  });
  it('未锁定的定型照保持候选状态，拒绝未绑定图与预览之后被换过的文件', async () => {
    const { roles, root, store, s } = await setup(false);
    const [role] = roles;
    const request = { id: role.id, image: role.images[0].id, updatedAt: role.updatedAt, crop: 'shoulders' };
    const run = async (file: string) => Buffer.concat([readFileSync(file), Buffer.from('variant')]);
    await expect(preparePortrait(store, s, { ...request, image: '../missing.png' }, run)).rejects.toThrow(
      '已有的定妆照',
    );
    const result = await preparePortrait(store, s, request, run);
    const { role: updated, portraitPath } = await store.acceptPortrait(result);
    expect(updated.identity).toBeUndefined();
    expect(faceFor(updated)).toEqual(faceFor(role));
    expect(updated.images.find((e) => e.assetPath === portraitPath)?.role).toBe('Candidate');
    const next = await preparePortrait(store, s, { ...request, updatedAt: updated.updatedAt }, run);
    writeFileSync(join(root, role.images[0].assetPath), Buffer.from('modified'));
    await expect(store.acceptPortrait(next)).rejects.toThrow('源图已变化');
  });
  it('替换去底主图保留原照和声音，按锁定版本同步更新', async () => {
    const { roles, root, store, s } = await setup();
    const [person] = roles;
    const f = 'library/cast/' + person.id + '/isolated.png';
    mkdirSync(join(root, 'library/cast', person.id), { recursive: true });
    const old = readFileSync(join(root, person.identity!.face!.path));
    writeFileSync(join(root, f), Buffer.concat([old, Buffer.from('test')]));
    const change = { id: person.id, updatedAt: person.updatedAt, action: 'replacePortrait', portraitPath: f };
    await expect(store.editCharacters(s, [{ ...change, portraitPath: 'other.png' }])).rejects.toThrow(
      '角色目录',
    );
    const result = (await store.editCharacters(s, [change])).entities[0];
    expect(result.identity?.face?.path).toBe(f);
    expect(result.identity?.version).toBe(2);
    expect(result.identity?.voice).toEqual(person.identity?.voice);
    expect(result.images.some((p) => p.role === 'Angle' && p.assetPath === person.identity?.face?.path)).toBe(
      true,
    );
    expect((await store.generationContext(s)).identityErrors).toBeUndefined();
    await expect(store.editCharacters(s, [change])).rejects.toThrow('角色档案已变化');
  });
  it('导入带编号的角色档案时补全已有手建人物，保留 ID，锁定后重导不能覆盖照片和声线', async () => {
    const { roles, first, bank, root, store, s } = await setup();
    expect(roles).toHaveLength(3);
    expect(roles[0].id).toBe(first.id);
    expect(roles[0].description).toBe('新人0');
    expect(roles[2].images).toHaveLength(0);
    expect(identityMode(roles[2])).toBe('voice');
    expect(roles[0].identity?.version).toBe(1);
    expect(roles[0].aliases).toEqual(['小梁']);
    writeFileSync(join(bank, 'p0', 'hero_locked.jpg'), 'replacement');
    const again = await store.importFolderToBatch(s, bank);
    expect(again.importedEntities).toEqual([]);
    expect(await store.listEntities(s)).toEqual(roles);
    expect(await sha256File(join(root, faceFor(roles[0])!))).toBe(roles[0].identity!.face!.hash);
    await expect(
      store.mutateEntity(s, { type: 'upsert', entity: { name: '小梁', kind: 'Character' } }),
    ).rejects.toThrow('别名');
    await expect(store.mutateEntity(s, { type: 'delete', entityId: first.id })).rejects.toThrow('锁定');
    await expect(
      store.mutateEntity(s, {
        type: 'bindImage',
        role: 'Primary',
        assetPath: 'fake.jpg',
        entityId: first.id,
      }),
    ).rejects.toThrow('锁定');
    await expect(
      store.mutateEntity(s, { type: 'setDefaultVoice', voiceId: 'wrong', entityId: first.id }),
    ).rejects.toThrow('锁定');
  });
  it('整批校验失败不留下半锁定状态，过期版本不能写回，改锁版本递增', async () => {
    const { all, store, s } = await setup(false);
    const [a, b, c] = all;
    const lock = (v: StoryEntity) => ({ id: v.id, action: 'lock' as const, updatedAt: v.updatedAt });
    await expect(store.editCharacters(s, [lock(a), { ...lock(c), mode: 'actor' }])).rejects.toThrow(
      '定妆主图',
    );
    await expect(store.editCharacters(s, [{ ...lock(a), aliases: ['可可'] }, lock(b)])).rejects.toThrow(
      '可可',
    );
    expect(await store.listEntities(s)).toEqual(all);
    const frozen = (await store.editCharacters(s, [lock(a)])).entities[0];
    await expect(store.editCharacters(s, [lock(a)])).rejects.toThrow('刷新');
    const editable = (await store.editCharacters(s, [{ ...lock(frozen), action: 'unlock' }])).entities[0];
    const again = (await store.editCharacters(s, [{ ...lock(editable), mode: 'silent' }])).entities[0];
    expect(again.identity?.version).toBe(2);
    expect(again.identity?.face).toBeDefined();
    expect(again.identity?.voice).toBeUndefined();
  });
  it('台词中提及他人与角色别名不会多造一张脸，声音角色在画外', async () => {
    const { roles } = await setup();
    const [a, b, c] = roles;
    expect(findCharacter(roles, '小梁')?.id).toBe(a.id);
    expect(autoCast('**小梁**（笑）：「可可，你替方总来开会？」', roles, 'Image')).toEqual([
      { entityId: a.id, use: 'face' },
    ]);
    expect(matchCharacters('梁然走向小梁。小梁抬头。', roles)).toHaveLength(1);
    expect(imageRoles('方总在电话里说话。小梁看着可可。', roles)).toEqual([
      { entityId: a.id, use: 'face' },
      { entityId: b.id, use: 'face' },
    ]);
    expect(autoCast('方总（电话音）：「梁然过来。」', roles, 'Video')).toEqual([
      { entityId: c.id, use: 'voice' },
    ]);
    expect(autoCast('小梁站在窗边。可可：「小梁你看！」', roles, 'Video')).toEqual([
      { entityId: a.id, use: 'face' },
      { entityId: b.id, use: 'both' },
    ]);
    expect(autoCast('小梁对可可说：「慢一点。」', roles, 'Video')).toEqual([
      { entityId: a.id, use: 'both' },
      { entityId: b.id, use: 'face' },
    ]);
    expect(autoCast('小梁只是点头。', roles, 'Video')).toEqual([{ entityId: a.id, use: 'face' }]);
    expect(autoCast('林可走过来，不要画小梁。', roles, 'Image')).toEqual([{ entityId: b.id, use: 'face' }]);
  });
  it('同镜先出场和先开口分开排序，H3 的图片与声音端口一一对应', async () => {
    const { n, doc, context, roles, root } = await setup();
    const r = resolveNodeInputs(n, doc, context);
    expect(r.refImages).toEqual([faceFor(roles[0])]);
    expect(r.refAudios).toEqual([voiceFor(roles[2]), voiceFor(roles[0])]);
    expect(r.effectivePrompt).toContain('方明的声音参考 <Audio 1>');
    expect(r.effectivePrompt).toContain('梁然的声音参考 <Audio 2>');
    const check = preflightShot(n, root, 1, doc, r, undefined, context);
    expect(check.ok, check.errors.join(' ')).toBe(true);
    const wf = buildMinimaxH3Ref2vaWorkflow({
      prompt: r.effectivePrompt,
      refImages: r.refImages,
      refAudios: r.refAudios,
      width: 768,
      height: 1344,
      steps: 4,
      seed: 1,
      length: 192,
    });
    expect(wf[8].inputs['ref_images.ref_image_0']).toEqual(['20', 0]);
    expect(wf[8].inputs['ref_audios.ref_audio_0']).toEqual(['21', 0]);
    expect(wf[21].inputs.audio).toBe(voiceFor(roles[2]));
    expect(wf[22].inputs.audio).toBe(voiceFor(roles[0]));
  });
  it('逐镜手工选择优先，默认声线与定妆照按镜头用途分离，显式空选不回填', async () => {
    const { n, doc, context, roles } = await setup();
    n.characterCast = [
      { entityId: roles[0].id, use: 'voice' },
      { entityId: roles[1].id, use: 'face' },
    ];
    const inputs = resolveNodeInputs(n, doc, context);
    expect(inputs.refImages).toEqual([faceFor(roles[1])]);
    expect(inputs.refAudios).toEqual([voiceFor(roles[0])]);
    n.characterCast = [{ entityId: roles[2].id, use: 'face' }];
    expect(castBindings(n, doc, context).errors?.join()).toContain('不能出镜');
    n.characterCast = [];
    expect(castBindings(n, doc, context).refs).toEqual([]);
    n.characterCast = null;
    expect(castBindings(n, doc, context).refs).toHaveLength(2);
  });
  it('同路径替换样本、镜头缺少角色和首尾帧不支持声线时都能预检拦截', async () => {
    const { n, doc, roles, store, s, root, context } = await setup();
    n.video!.mode = 'Fl2va';
    expect(castBindings(n, doc, context).errors?.join()).toContain('Ref2va');
    n.video!.mode = 'Ref2va';
    writeFileSync(join(root, voiceFor(roles[0])!), wav(6));
    const changed = await store.generationContext(s);
    const r = resolveNodeInputs(n, doc, changed);
    expect(preflightShot(n, root, 1, doc, r, undefined, changed).errors.join()).toContain('变化');
    n.characterCast = [{ entityId: 'missing', use: 'both' }];
    expect(castBindings(n, doc, changed).errors?.join()).toContain('不存在');
  });
  it('先前镜头缓存不能覆盖已锁演员，归档素材和版本都要匹配', async () => {
    const { roles, root } = await setup();
    const scene = dialogueScene(
      'rec',
      ['梁然', '林可'],
      roles.slice(0, 2).map((p) => p.id),
    );
    scene.performance = directScript(scene, '梁然签字递给林可，林可接过纸。');
    const dummy = {
      assets: [{ actorId: 'first', entityId: roles[0].id }],
      style: { cast: [{ actorId: 'first', portrait: 'old.jpg', voice: 'old.wav' }] },
    } as TransferInfo;
    const look = inheritStyle(scene, roles, dummy);
    expect(look.cast[0].portrait).toBe(faceFor(roles[0]));
    expect(look.cast[0].voice).toBe(voiceFor(roles[0]));
    expect(transferMatches(scene, roles, dummy)).toBe(false);
    const dest = join(root, 'work');
    mkdirSync(join(dest, 'inputs'), { recursive: true });
    const frozen = await freezeAssets(root, scene, look, dest, roles);
    expect(transferMatches(scene, roles, { ...dummy, assets: frozen.assets })).toBe(true);
    const changed = structuredClone(roles);
    changed[0].identity!.version++;
    expect(transferMatches(scene, changed, { ...dummy, assets: frozen.assets })).toBe(false);
    look.cast[0].voice = look.cast[1].voice;
    await expect(freezeAssets(root, scene, look, dest, roles)).rejects.toThrow('已锁定');
  });
  it('独立工程包可以带走人脸与声音，保留相对路径和锁定摘要', async () => {
    const { root, path, roles } = await setup();
    const zip = join(path, 's.zip');
    await exportSeriesZip(root, zip);
    const archive = unzipSync(readFileSync(zip));
    const manifest = Buffer.from(archive['library/entities.json']).toString();
    expect(manifest).not.toContain(path);
    expect(JSON.parse(manifest).entities).toEqual(roles);
    for (const p of roles.flatMap((r) => [r.identity?.face, r.identity?.voice]))
      if (p) expect(archive[p.path]).toBeDefined();
  });
});

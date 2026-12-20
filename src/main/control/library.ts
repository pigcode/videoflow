import type { StoryEntity } from '@shared/studio-types';
import { actorRole, actors, transferMatches } from '@shared/control/reuse';
import { faceFor, voiceFor } from '@shared/identity';
import { verifyProfile } from '../studio/identity';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, readFile, mkdir, readdir, stat } from 'node:fs/promises';
import { join, dirname, extname, basename } from 'node:path';
import { type Stage3DScene, sceneSchema } from '@shared/staging';
import type { LiveStyle } from '@shared/control/plan';
import type { AssetRef, TransferInfo, TransferRecord, LibraryResponse } from '@shared/control/types';
import { resolveAssetAbsPath as absolute, sha256File, writeJsonAtomic } from '../studio/store';

export const pool = 'library/performance';
const book = pool + '/versions';
export const releasePath = (ep: string, id: string) => 'episodes/' + ep + '/assets/controls/' + id;
export const token = (x: string) => {
  if (!/^[A-Za-z0-9_-]{1,96}$/.test(x)) throw new Error('转绘版本编号无效');
  return x;
};
export function poseKey(scene: Stage3DScene) {
  const { actors, lights, camera, cameras, environment, performance } = scene;
  return createHash('sha256')
    .update(JSON.stringify({ actors, lights, camera, cameras, environment, performance, space: scene.space }))
    .digest('hex');
}
export async function vault(
  root: string,
  kind: AssetRef['kind'],
  label: string,
  path: string,
): Promise<AssetRef> {
  const ext = extname(path).toLowerCase();
  const allow =
    kind === 'voice' || kind === 'audio'
      ? ['.wav', '.m4a', '.mp3', '.aac', '.ogg', '.flac']
      : kind === 'rig' || kind === 'setModel'
        ? ['.obj', '.glb', '.gltf']
        : kind === 'result'
          ? ['.mp4', '.mov', '.webm']
          : ['.jpg', '.jpeg', '.png', '.webp'];
  if (!allow.includes(ext)) throw new Error(label + ' 格式不支持');
  const file = absolute(root, path);
  const st = await stat(file);
  if (!st.isFile() || !st.size) throw new Error(label + ' 缺失');
  const sha256 = await sha256File(file);
  const rel = pool + '/objects/' + sha256.slice(0, 2) + '/' + sha256 + ext;
  const target = absolute(root, rel);
  if (target !== file) {
    await mkdir(dirname(target), { recursive: true });
    try {
      await copyFile(file, target, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    if ((await sha256File(target)) !== sha256) throw new Error(label + ' 的归档副本不一致，请检查系列库');
  }
  return { kind, label, path: rel, sha256, bytes: st.size };
}
export async function checkTransferIdentities(root: string, r: TransferRecord, roles: StoryEntity[]) {
  if (!transferMatches(r.source, roles, r))
    throw Error('转绘引用与当前固定人脸或声线不一致，请按最新角色档案重新拆镜');
  for (const actor of actors(r.source)) {
    const role = actorRole(actor, roles);
    if (role?.identity) await verifyProfile(root, role);
  }
}
export async function freezeAssets(
  root: string,
  scene: Stage3DScene,
  live: LiveStyle,
  folder: string,
  roles: StoryEntity[] = [],
) {
  const source = sceneSchema.parse({ ...scene, snapshots: [] });
  const style = structuredClone(live);
  const assets: AssetRef[] = [];
  for (const actor of actors(source)) {
    const role = actorRole(actor, roles);
    if (!role) continue;
    if (!role.identity && role.identityVersion) throw Error(role.name + ' 已解锁，请重新确认角色档案');
    if (!role.identity) continue;
    if (role.identity.mode === 'voice') throw Error(role.name + ' 是仅声音角色，不能作为出镜演员');
    if (
      role.identity.mode === 'silent' &&
      source.performance?.actions.some((a) => a.actorId === actor.id && a.kind === 'speak')
    )
      throw Error(role.name + ' 有对白，请先锁定声线');
    await verifyProfile(root, role);
    const item = style.cast.find((c) => c.actorId === actor.id);
    if (!item || item.portrait !== faceFor(role) || item.voice !== voiceFor(role))
      throw Error(role.name + ' 已锁定，请在角色与场景中重新载入共享库参考');
    actor.entityId = role.id;
  }
  async function keep(path: string, kind: AssetRef['kind'], label: string, actorId?: string) {
    const actor = source.actors.find((a) => a.id === actorId);
    const asset = await vault(root, kind, label, path);
    const profile = actor && roles.find((r) => r.id === actor.entityId)?.identity;
    if (
      profile &&
      (kind === 'portrait' || kind === 'voice') &&
      asset.sha256 !== (kind === 'portrait' ? profile.face : profile.voice)?.hash
    )
      throw Error(actor?.name + ' 的身份参考在归档时发生变化');
    assets.push({
      ...asset,
      actorId,
      entityId: actor?.entityId ?? undefined,
      ...(profile ? { identityVersion: profile.version } : {}),
    });
    if (['portrait', 'voice', 'set', 'outfit'].includes(kind)) {
      const input = join(folder, 'inputs', basename(asset.path));
      if (
        !assets
          .slice(0, -1)
          .some((a) => a.path === asset.path && ['portrait', 'voice', 'set', 'outfit'].includes(a.kind))
      )
        await copyFile(absolute(root, asset.path), input, constants.COPYFILE_FICLONE);
    }
    return asset.path;
  }
  for (const r of style.cast) {
    const actor = source.actors.find((a) => a.id === r.actorId && a.kind === 'character' && !a.hidden);
    if (!actor) throw new Error('服化或参考素材与当前演员不符');
    for (const slot of ['portrait', 'voice', 'outfit'] as const)
      if (r[slot]) r[slot] = await keep(r[slot], slot, actor.name, r.actorId);
  }
  if (style.set) style.set = await keep(style.set, 'set', scene.title);
  if (source.performance?.dialogue)
    source.performance.dialogue = await keep(source.performance.dialogue, 'audio', '原始声轨');
  for (const a of source.actors) {
    if (a.rig) a.rig.path = await keep(a.rig.path, 'rig', a.name, a.id);
    if (a.asset && a.shape === 'model') a.asset = await keep(a.asset, 'setModel', a.name, a.id);
  }
  if (source.environment?.panorama)
    source.environment.panorama = await keep(source.environment.panorama, 'background', '全景');
  return { source, style, assets };
}
export function infoOf(rec: TransferRecord): TransferInfo {
  const { settings: _settings, shots: _shots, files: _files, source: _source, ...info } = rec;
  return info;
}
export async function indexVersion(root: string, info: TransferInfo) {
  await writeJsonAtomic(absolute(root, book + '/' + token(info.id) + '.json'), info);
}
export async function catalog(root: string): Promise<LibraryResponse> {
  const files = await readdir(absolute(root, book)).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const history: TransferInfo[] = [];
  const seen = new Map<string, number>();
  for (const file of files.filter((f) => /^control-[a-z0-9-]+\.json$/.test(f))) {
    const item = JSON.parse(await readFile(absolute(root, book + '/' + file), 'utf8')) as TransferInfo;
    if (item.path !== releasePath(token(item.episodeId), token(item.id)) || file !== item.id + '.json')
      throw new Error('表演资产目录损坏');
    history.push(item);
    for (const asset of item.assets) seen.set(asset.sha256, asset.bytes);
  }
  history.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const accepted: LibraryResponse['accepted'] = [];
  const ok = await readdir(absolute(root, pool + '/accepted')).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  for (const file of ok.filter((v) => v.endsWith('.json'))) {
    const x = JSON.parse(await readFile(absolute(root, pool + '/accepted/' + file), 'utf8'));
    accepted.push({ release: x.release, shot: x.shot, title: x.title, path: x.asset.path, date: x.date });
  }
  return {
    history,
    unique: seen.size,
    bytes: Array.from(seen.values()).reduce((s, n) => s + n, 0),
    accepted,
  };
}
export async function release(root: string, id: string) {
  const index = JSON.parse(
    await readFile(absolute(root, book + '/' + token(id) + '.json'), 'utf8'),
  ) as TransferInfo;
  const path = releasePath(token(index.episodeId), id);
  const result: TransferRecord = JSON.parse(await readFile(absolute(root, path + '/control.json'), 'utf8'));
  if (
    result.id !== id ||
    result.path !== path ||
    result.episodeId !== index.episodeId ||
    result.shots.length !== result.count
  )
    throw new Error('控制版本的来源记录不完整');
  result.source = sceneSchema.parse(result.source);
  return result;
}
export async function checkAssets(root: string, record: TransferRecord) {
  for (const a of record.assets)
    if ((await sha256File(absolute(root, a.path))) !== a.sha256)
      throw new Error('资产内容改变，请检查 ' + a.label);
  for (const [rel, digest] of Object.entries(record.files)) {
    if ((await sha256File(absolute(root, record.path + '/' + rel))) !== digest)
      throw new Error('控制文件已变更 ' + rel);
  }
}

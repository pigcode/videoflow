import { createHash } from 'node:crypto';
import { lstat, readFile } from 'node:fs/promises';
import { z } from 'zod';
import { characterEdit, identityMode, namesFor, normalName, type IdentityAsset } from '@shared/identity';
import type { EntitiesDocument, StoryEntity } from '@shared/studio-types';
import { resolveAssetAbsPath, sha256File } from './store';

export function assertUniqueNames(roles: StoryEntity[], entity: StoryEntity) {
  const names = namesFor(entity).map(normalName);
  if (!names.length || new Set(names).size !== names.length)
    throw Error(entity.name + ' 的姓名与别名不能重复');
  for (const other of roles) {
    if (other.kind !== 'Character' || other.id === entity.id) continue;
    const conflict = namesFor(other).find((a) => names.includes(normalName(a)));
    if (conflict) throw Error('「' + conflict + '」已是 ' + other.name + ' 的姓名或别名，请更换称呼');
  }
}
async function pin(root: string, id: string, path: string, face: boolean): Promise<IdentityAsset> {
  const file = resolveAssetAbsPath(root, path);
  const stat = await lstat(file).catch(() => null);
  const label = face ? '定妆主图' : '默认声线';
  if (!stat?.isFile() || stat.size < 32 || stat.size > 50 * 1024 * 1024)
    throw Error(label + '缺失或超过 50 MB，请重新选择');
  const bytes = await readFile(file);
  const head = (p: number, n: number) => bytes.toString('ascii', p, p + n);
  if (face) {
    const jpeg = bytes[0] === 255 && bytes[1] === 216;
    const png = bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    if (!/\.(?:png|jpe?g|webp)$/i.test(path) || !(jpeg || png || head(8, 4) === 'WEBP'))
      throw Error('主图仅支持有效的 PNG、JPEG 或 WebP');
  } else if (
    !/\.(?:wav|mp3|m4a|aac|flac|ogg)$/i.test(path) ||
    !(
      head(8, 4) === 'WAVE' ||
      head(0, 3) === 'ID3' ||
      head(4, 4) === 'ftyp' ||
      head(0, 4) === 'OggS' ||
      head(0, 4) === 'fLaC' ||
      (bytes[0] === 255 && (bytes[1] & 224) === 224)
    )
  )
    throw Error('请使用可读取的声线样本');
  return { id, path, hash: createHash('sha256').update(bytes).digest('hex') };
}
export async function editCharacters(root: string, document: EntitiesDocument, raw: unknown) {
  const edits = z.array(characterEdit).min(1).max(256).parse(raw);
  const copy = structuredClone(document);
  const seen = new Set<string>();
  for (const q of edits) {
    if (seen.has(q.id)) throw Error('本次重复提交同一角色');
    seen.add(q.id);
    const e = copy.entities.find((x) => x.kind === 'Character' && x.id === q.id);
    if (!e || e.updatedAt !== q.updatedAt) throw Error('角色档案已变化，请刷新共享库');
    const stamp = new Date(Math.max(Date.now(), (Date.parse(e.updatedAt) || 0) + 1)).toISOString();
    if (q.action === 'replacePortrait') {
      if (!e.identity?.face || e.identity.mode === 'voice') throw Error(e.name + ' 需先锁定原定妆主图');
      const path = q.portraitPath;
      if (!path || !path.startsWith('library/cast/' + e.id + '/') || /[/\\]/.test(path.slice(('library/cast/' + e.id + '/').length)))
        throw Error('请使用当前角色目录中的定型图');
      await verifyProfile(root, e);
      const face = await pin(root, 'portrait-' + (e.identity.version + 1), path, true);
      if (e.identity.face.hash === face.hash) throw Error(e.name + ' 的新定型图与当前主图相同');
      for (const photo of e.images) {
        if (photo.role === 'Primary') photo.role = 'Angle';
      }
      e.identityVersion = e.identity.version + 1;
      e.identity = { ...e.identity, version: e.identityVersion, lockedAt: stamp, face };
      e.images.unshift({ id: face.id, assetPath: path, role: 'Primary', starred: true, label: '去背景定型', createdAt: stamp });
      e.updatedAt = stamp;
      continue;
    }
    if (q.action === 'unlock') {
      if (!e.identity) throw Error('此角色未锁定');
      e.identityVersion = e.identity.version;
      delete e.identity;
      e.updatedAt = stamp;
      continue;
    }
    if (e.identity) throw Error(e.name + ' 已锁定，请先解锁再修改');
    e.castMode = q.mode ?? identityMode(e);
    if (q.aliases) e.aliases = q.aliases;
    if (q.description !== undefined) e.description = q.description;
    if (q.faceAnchor !== undefined) e.faceAnchor = q.faceAnchor;
    if (q.voiceTarget !== undefined) e.voiceTarget = q.voiceTarget;
    if (q.wardrobe) e.wardrobe = q.wardrobe.filter(Boolean);
    if (q.faceId) {
      if (!e.images.some((a) => a.id === q.faceId)) throw Error('找不到所选定妆主图');
      for (const pic of e.images) {
        if (pic.id === q.faceId) {
          pic.role = 'Primary';
          pic.starred = true;
        } else if (pic.role === 'Primary') pic.role = 'Angle';
      }
    }
    if (q.voiceId) {
      if (!e.voiceAnchors.some((v) => v.id === q.voiceId)) throw Error('找不到所选声线');
      for (const v of e.voiceAnchors) v.isDefault = v.id === q.voiceId;
    }
    if (q.action === 'lock') {
      const photos = e.images.filter((i) => i.role === 'Primary'),
        voices = e.voiceAnchors.filter((v) => v.isDefault);
      if (e.castMode !== 'voice' && photos.length !== 1) throw Error(e.name + ' 需要一张定妆主图');
      if (e.castMode !== 'silent' && voices.length !== 1) throw Error(e.name + ' 需要一条默认声线');
      const [p] = photos,
        [v] = voices;
      const face = e.castMode === 'voice' ? undefined : await pin(root, p.id, p.assetPath, true);
      const voice = e.castMode === 'silent' ? undefined : await pin(root, v.id, v.assetPath, false);
      const version = (e.identityVersion ?? 0) + 1;
      e.identity = { version, mode: e.castMode, lockedAt: stamp, face, voice };
      e.identityVersion = version;
    }
    e.updatedAt = stamp;
  }
  for (const e of copy.entities) if (seen.has(e.id)) assertUniqueNames(copy.entities, e);
  copy.updatedAt = new Date().toISOString();
  return copy;
}
export async function verifyProfile(
  root: string,
  role: StoryEntity,
  parts: ('face' | 'voice')[] = ['face', 'voice'],
) {
  const lock = role.identity;
  if (!lock) return;
  for (const part of parts) {
    const ref = lock[part],
      image = part === 'face';
    if ((image && lock.mode === 'voice') || (!image && lock.mode === 'silent')) continue;
    const desc = role.name + (image ? '的定妆主图' : '的默认声线');
    const originals = image
      ? role.images.filter((i) => i.role === 'Primary')
      : role.voiceAnchors.filter((v) => v.isDefault);
    if (!ref || originals.length !== 1 || ref.id !== originals[0].id || ref.path !== originals[0].assetPath)
      throw Error(desc + '已更换，请在共享库重新确认');
    if ((await sha256File(resolveAssetAbsPath(root, ref.path)).catch(() => null)) !== ref.hash)
      throw Error(desc + '缺失或内容发生变化，请在共享库重新确认');
  }
}

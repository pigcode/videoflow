import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { resolveAssetAbsPath, sha256File, type StudioStore } from '../studio/store';
import { verifyProfile } from '../studio/identity';

const query = z
  .object({
    id: z
      .string()
      .min(1)
      .max(180)
      .regex(/^[^/\\\0]+$/),
    image: z.string().min(1).max(180),
    updatedAt: z.string().min(1).max(180),
    crop: z.enum(['shoulders', 'tight']),
  })
  .strict();
export type PortraitDraft = {
  seriesId: string;
  request: z.infer<typeof query>;
  sourceHash: string;
  bytes: Buffer;
  token: string;
};
const messages: Record<string, string> = {
  multiple: '画面中有多张人脸，请选择单人照。',
  missing: '未检测到清晰的人脸，请改用正面或微侧面的定妆照。',
  invalid: '无法解码这张定妆照。',
  small: '人脸太小或不完整，请换用更近的单人照。',
  mask: '未能分离人像，请换用清晰、光线均匀的单人照。',
  unsupported: '自动去背景需要支持此功能的 macOS 12 或更新版本。你也可以导入已处理的定型图。',
};
export function localPortrait(resources: string, file: string, crop: 'shoulders' | 'tight') {
  const helper = join(resources, 'bin', 'videoflow-portrait');
  return new Promise<Buffer>((ok, fail) => {
    if (process.platform !== 'darwin') return fail(Error(messages.unsupported));
    execFile(
      helper,
      [file, crop],
      { encoding: 'buffer', maxBuffer: 6 * 1024 * 1024, timeout: 35_000 },
      (error, bytes, stderr) => {
        if (error) {
          const reason = stderr.toString().trim();
          const hint = Object.hasOwn(messages, reason)
            ? messages[reason]
            : error.code === 'ENOENT'
              ? messages.unsupported
              : '本机去背景失败，请换一张照片或手动导入定型图。';
          return fail(Error(hint));
        }
        if (!bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')))
          return fail(Error(messages.mask));
        ok(bytes);
      },
    );
  });
}

// The renderer supplies a bound role/image ID, never an arbitrary input path or an output filename.
export async function preparePortrait(
  store: StudioStore,
  seriesId: string,
  raw: unknown,
  run: (file: string, crop: 'shoulders' | 'tight') => Promise<Buffer>,
): Promise<PortraitDraft> {
  const request = query.parse(raw);
  const root = store.requireSeriesRoot(seriesId);
  const role = (await store.listEntities(seriesId)).find(
    (e) => e.id === request.id && e.kind === 'Character',
  );
  if (!role || role.updatedAt !== request.updatedAt) throw Error('角色档案已变化，请刷新共享库');
  if (role.identity?.mode === 'voice') throw Error('仅声音的角色不使用人脸');
  const image = role.images.find((i) => i.id === request.image);
  if (!image || !/\.(?:jpe?g|png|webp)$/i.test(image.assetPath)) throw Error('请选择角色已有的定妆照');
  const path = resolveAssetAbsPath(root, image.assetPath);
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size < 32 || stat.size > 50 * 1024 * 1024)
    throw Error('请使用 50 MB 以内的单人定妆照');
  if (role.identity) await verifyProfile(root, role);
  const sourceHash = await sha256File(path);
  const bytes = await run(path, request.crop);
  return { seriesId, request, sourceHash, bytes, token: randomUUID() };
}

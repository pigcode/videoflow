import { execFile } from 'node:child_process';
import { access, mkdir, readFile, readdir, stat, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { basename, extname, join, dirname, delimiter } from 'node:path';
import { z } from 'zod';
import { slugify, uuidv7 } from '@shared/ids';
import { resolveAssetAbsPath, writeFileAtomic } from '../studio/store';
import { probeSculta } from './service';

const model = /\.(?:glb|gltf|obj)$/i;
const limit = 160 * 1024 * 1024;
const folder = (id: string) => `episodes/${id}/assets/sets`;
async function sizeCheck(path: string, max = limit) {
  const info = await stat(path);
  if (!info.isFile() || info.size > max || !info.size) throw new Error('模型文件为空、过大或无法访问');
  return info.size;
}
export async function readStageModel(root: string, rel: string) {
  if (!model.test(rel)) throw new Error('仅支持 GLB、glTF 或 OBJ');
  const path = resolveAssetAbsPath(root, rel);
  await sizeCheck(path);
  return new Uint8Array(await readFile(path));
}
export async function readPanorama(root: string, rel: string) {
  const path = resolveAssetAbsPath(root, rel);
  if (!/\.(?:png|webp|jpe?g)$/i.test(path)) throw new Error('全景背景需要 PNG、JPEG 或 WebP');
  await sizeCheck(path, 48 * 1024 * 1024);
  return new Uint8Array(await readFile(path));
}
export async function availableModels(root: string, e: string) {
  const dir = resolveAssetAbsPath(root, folder(e));
  const files = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return files
    .filter((x) => x.isFile() && model.test(x.name))
    .map((x) => ({ label: x.name, path: folder(e) + '/' + x.name }));
}

// Pack sibling files into the selected glTF. The renderer never follows URLs
// from a scene, including links embedded in a model imported from another series.
async function embedGltf(input: string, data: Buffer) {
  const gltf = JSON.parse(data.toString('utf8'));
  if (gltf.asset?.version !== '2.0') throw new Error('请使用 glTF 2.0 模型');
  let size = data.length;
  for (const resource of [...(gltf.images ?? []), ...(gltf.buffers ?? [])]) {
    if (!resource.uri || resource.uri.startsWith('data:')) continue;
    const name = decodeURIComponent(resource.uri);
    const ext = extname(name).toLowerCase();
    const mime: Record<string, string> = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.bin': 'application/octet-stream',
    };
    if (!Object.hasOwn(mime, ext) || name.includes(':'))
      throw new Error('外部材质或数据格式不支持，请导出自包含 GLB');
    const path = resolveAssetAbsPath(dirname(input), name);
    size += await sizeCheck(path);
    if (size * 1.4 > limit) throw new Error('模型与材质过大，请先压缩');
    resource.uri = 'data:' + mime[ext] + ';base64,' + (await readFile(path)).toString('base64');
  }
  return Buffer.from(JSON.stringify(gltf));
}
export async function importModel(root: string, e: string, source: string) {
  const ext = extname(source).toLowerCase();
  if (!model.test(source)) throw new Error('请选择 GLB、glTF 或 OBJ 模型');
  const size = await sizeCheck(source);
  let content: Buffer = await readFile(source);
  if (ext === '.gltf') content = await embedGltf(source, content);
  if (
    ext === '.glb' &&
    (size < 20 ||
      content.readUInt32LE(0) !== 0x46546c67 ||
      content.readUInt32LE(4) !== 2 ||
      content.readUInt32LE(8) !== size)
  )
    throw new Error('GLB 文件头或文件长度不正确');
  if (ext === '.obj' && !/^v\s+[-.+0-9]/m.test(content.toString('utf8')))
    throw new Error('OBJ 没有可供显示的顶点');
  const label = basename(source, extname(source));
  const path = folder(e) + '/' + slugify(label).slice(0, 64) + '-' + uuidv7().slice(-10) + ext;
  await writeFileAtomic(resolveAssetAbsPath(root, path), content);
  return { label, path };
}

export const designSchema = z.object({
  title: z.string().trim().max(100),
  code: z.string().trim().min(1).max(32000),
  unit: z.enum(['m', 'cm', 'mm', 'in', 'ft']),
  view: z.enum(['quad', 'iso', 'front', 'back', 'left', 'right', 'top']),
  draw: z.boolean(),
  allowPackage: z.boolean(),
});
async function npmBinary() {
  const folders = [
    ...(process.env.PATH ?? '').split(delimiter),
    join(homedir(), '.local', 'bin'),
    join(homedir(), '.local', 'share', 'mise', 'shims'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  for (const directory of folders) {
    if (!directory) continue;
    const path = join(directory, process.platform === 'win32' ? 'npx.cmd' : 'npx');
    if (
      await access(path, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return path;
  }
}
export async function modelingSupport() {
  const native = await probeSculta();
  return { native: native.available, npx: Boolean(await npmBinary()) };
}
export async function modelFromScript(root: string, e: string, raw: unknown) {
  const opt = designSchema.parse(raw);
  const installed = await probeSculta();
  const command = installed.command ?? (opt.allowPackage ? await npmBinary() : null);
  if (!command) throw new Error('未找到 Sculta。可在本机安装 sculta-3d 后重试，或使用白模栏的离线预设');
  // Restrict the script to geometry. Do not let a model fetch other local files.
  if (/\b(import|include|load|read|fetch|open|export|save|write)\s*\(/i.test(opt.code))
    throw new Error('建模只支持几何表达式，现有文件请从白模栏导入');
  const label = opt.title || '白模';
  const stem = folder(e) + '/' + slugify(label).slice(0, 56) + '-' + uuidv7().slice(-10);
  const path = stem + '.glb',
    preview = stem + '.png',
    blueprint = opt.draw ? stem + '.svg' : undefined;
  const target = resolveAssetAbsPath(root, path);
  await mkdir(dirname(target), { recursive: true });
  const args = [
    ...(!installed.command ? ['--yes', '--package=sculta-3d@0.4.7', '--', 'sculta'] : []),
    'eval',
    '--scene',
    '--unit',
    opt.unit,
    '--out',
    basename(path),
    '--render',
    basename(preview),
    '--view',
    opt.view,
    '--size',
    '768',
    ...(blueprint ? ['--draw', basename(blueprint)] : []),
    '--json',
    '-',
  ];
  try {
    await new Promise<void>((resolve, reject) => {
      const child = execFile(
        command,
        args,
        {
          cwd: dirname(target),
          timeout: 100000,
          windowsHide: true,
          maxBuffer: 4 * 1024 * 1024,
          env: {
            ...process.env,
            npm_config_ignore_scripts: 'true',
            PATH: dirname(command) + delimiter + (process.env.PATH ?? ''),
          },
        },
        (error, stdout, stderr) => {
          if (error) {
            const reason = String(stderr || stdout || error.message);
            if (/ENOTCACHED|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|ECONNREFUSED/.test(reason))
              return reject(
                new Error('无法获取建模工具。首次使用需能访问当前 npm 软件源，或在本机安装 sculta-3d。'),
              );
            return reject(new Error('建模失败。' + reason.slice(0, 660)));
          }
          resolve();
        },
      );
      child.stdin?.on('error', reject);
      child.stdin?.end(opt.code + '\n');
    });
    await sizeCheck(target);
    await sizeCheck(resolveAssetAbsPath(root, preview));
    if (blueprint) await sizeCheck(resolveAssetAbsPath(root, blueprint));
    await writeFileAtomic(resolveAssetAbsPath(root, stem + '.sculta'), opt.code + '\n');
    return { label, path, preview, blueprint };
  } catch (err) {
    await Promise.all(
      [path, preview, blueprint].map((rel) => rel && rm(resolveAssetAbsPath(root, rel), { force: true })),
    );
    throw err;
  }
}

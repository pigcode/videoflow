import { ipcMain, nativeImage, dialog } from 'electron';
import { join } from 'node:path';
import { readdir, stat, readFile } from 'node:fs/promises';
import { z } from 'zod';
import { routingSchema } from '@shared/director-choice';
import { IPC } from '@shared/ipc';
import type { DirectorRuntime } from '../director/runtime';
import type { VideoFlowDb } from '../db';
import type { ProviderRegistry } from '../providers/registry';
import type { StudioStore } from '../studio/store';
import { spaceReport } from '../space/report';
import { writeFileAtomic } from '../studio/store';
import { FrameService } from './service';

const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9_-]+$/);
const scope = z.object({ seriesId: id, episodeId: id, sceneId: id, canvasId: id, release: id });
const item = scope.extend({ key: z.string().regex(/^S[0-9]+$/) });
const make = item.extend({
  route: z.object({ providerId: z.string().min(1).max(160), modelId: z.string().trim().min(1).max(200) }),
  note: z.string().max(2400).optional(),
  continuityId: id.optional(),
});
const selection = z
  .array(z.object({ key: id, id, previous: z.string().max(512).optional() }))
  .min(1)
  .max(256);
const generated = z.object({ model: z.string().max(200), prompt: z.string().max(24000) });
export function registerFrames(
  store: StudioStore,
  db: VideoFlowDb,
  providers: ProviderRegistry,
  director: DirectorRuntime,
  notify: (s: string, e: string) => void,
) {
  const service = new FrameService(
    store,
    db,
    providers,
    (b) => nativeImage.createFromBuffer(b).getSize(),
    notify,
    director,
  );
  ipcMain.handle(IPC.frameBoard, (_e, raw) => service.board(scope.parse(raw)));
  ipcMain.handle(IPC.frameStop, (e) => service.cancel(e.sender.id));
  ipcMain.handle(IPC.frameGenerate, async (e, raw) => {
    const owner = e.sender;
    const stop = () => service.cancel(owner.id);
    owner.once('destroyed', stop);
    try {
      return await service.generate(owner.id, make.parse(raw));
    } finally {
      owner.removeListener('destroyed', stop);
    }
  });
  ipcMain.handle(IPC.spaceReuse, (_, raw) => service.reuse(scope.parse(raw)));
  ipcMain.handle(IPC.spaceReport, async (_, raw) => {
    const q = scope.parse(raw);
    const { root, r } = await service.source(q, true);
    if (!r.source.space) throw Error('请先从空间片场排演');
    const path = await dialog.showSaveDialog({
      title: '导出空间审片页',
      defaultPath: '空间走位-' + r.id.slice(-6) + '.html',
      filters: [{ name: '离线审片页', extensions: ['html'] }],
    });
    if (path.canceled || !path.filePath) return null;
    if (!/\.html$/i.test(path.filePath)) throw Error('请选择 HTML 文件名');
    await writeFileAtomic(path.filePath, await spaceReport(root, r, await service.board(q)));
    return path.filePath;
  });
  ipcMain.handle(IPC.frameAssessment, async (e, raw, version, route) => {
    const q = item.parse(raw),
      owner = e.sender;
    const stop = () => service.cancel(owner.id);
    owner.once('destroyed', stop);
    try {
      return await service.review(owner.id, q, q.key, id.parse(version), routingSchema.parse(route));
    } finally {
      owner.removeListener('destroyed', stop);
    }
  });
  ipcMain.handle(IPC.frameSelect, (_event, raw, picks) =>
    service.attach(scope.parse(raw), selection.parse(picks)),
  );
  ipcMain.handle(IPC.frameReceive, async (_event, raw, key?: string) => {
    const q = scope.parse(raw);
    const one = key ? item.parse({ ...q, key }).key : undefined;
    const selected = await dialog.showOpenDialog(
      one
        ? {
            title: '导入 ' + one + ' 真人定帧',
            properties: ['openFile'],
            filters: [{ name: '定帧图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
          }
        : { title: '选择按 S01.png、S02.png 命名的定帧目录', properties: ['openDirectory'] },
    );
    if (selected.canceled || !selected.filePaths[0]) return [];
    const path = selected.filePaths[0];
    if (one) return [await service.importFile(q, one, path)];
    const { r } = await service.source(q, true);
    const list = await readdir(path, { withFileTypes: true });
    const results = [];
    for (const shot of r.shots) {
      const matches = list.filter(
        (x) =>
          x.isFile() && x.name.replace(/\.(?:png|jpe?g|webp)$/i, '') === shot.key && x.name.includes('.'),
      );
      if (matches.length > 1) throw Error(shot.key + ' 有多张同名图片，请只保留一个后缀');
      const name = matches[0];
      if (!name) continue;
      const sidecar = list.find((a) => a.isFile() && a.name === shot.key + '.json');
      const details = sidecar ? join(path, sidecar.name) : null;
      let meta;
      if (details && (await stat(details)).size < 100000) {
        const text = await readFile(details, 'utf8');
        try {
          meta = generated.parse(JSON.parse(text));
        } catch {
          throw Error(shot.key + '.json 需要 model 和 prompt 字段，请核对或移除该说明文件');
        }
      }
      results.push(await service.importFile(q, shot.key, join(path, name.name), meta));
    }
    if (!results.length) throw new Error('未找到与本版镜号对应的图片，请使用 S01.png、S02.png 等名称');
    return results;
  });
}

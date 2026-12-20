import { app, dialog, ipcMain } from 'electron';
import { z } from 'zod';
import { join } from 'node:path';
import { IPC } from '@shared/ipc';
import { placeViews } from '@shared/stage-publish';
import type { FfmpegStatus } from '@shared/studio-types';
import { type StudioStore, resolveAssetAbsPath, writeFileAtomic } from '../studio/store';
import {
  availableModels,
  importModel,
  modelFromScript,
  modelingSupport,
  readPanorama,
  readStageModel,
} from './assets';
import { MoveRecorder } from './motion';
import { sceneSchema } from '@shared/staging';
import { uuidv7 } from '@shared/ids';
import { configuredDirector, inspectLocalDirector, inferOnCpu } from './local-director';
import { loadStage3DScene } from './service';
const key = z.string().min(1).max(256);
const context = z.object({ seriesId: key, episodeId: key, canvasId: key, sceneId: key });
const even = z.number().int().min(2).max(2048).multipleOf(2);
const move = context
  .extend({
    from: key,
    to: key,
    width: even,
    height: even,
    frames: z.number().int().min(24).max(2880),
    acting: z
      .object({
        id: key,
        view: z.enum(['cut', 'stage', 'free']),
        guides: z.boolean(),
        audio: z.string().max(512).optional(),
      })
      .optional(),
  })
  .refine((req) => req.acting || req.frames <= 360, { message: '相机运镜最长 15 秒' });
const publish = context.extend({
  mode: z.enum(['still', 'sync', 'gallery', 'movie']),
  snapshotIds: z.array(key).min(1).max(100),
});
export function registerDesk(
  store: StudioStore,
  media: () => Promise<FfmpegStatus>,
  notify: (s: string, e: string) => void,
) {
  const recorder = new MoveRecorder(store);
  const config = () => join(app.getPath('userData'), 'local-director-path.txt');
  let thinking = false;
  ipcMain.handle(IPC.playEngine, async (_ev, choose: boolean) => {
    let dir = await configuredDirector(config());
    if (choose === true) {
      const result = await dialog.showOpenDialog({
        title: '选择受信任的本机导演目录',
        message: '将运行所选目录下的 engine/llama-completion，只选择你信任的程序。',
        properties: ['openDirectory'],
      });
      if (result.canceled || !result.filePaths.length) return null;
      dir = result.filePaths[0];
      await inspectLocalDirector(dir);
      await writeFileAtomic(config(), dir);
    }
    if (!dir) return null;
    return (await inspectLocalDirector(dir)).model;
  });
  ipcMain.handle(IPC.playDirect, async (_ev, input) => {
    const { scene, script, seconds } = z
      .object({
        scene: sceneSchema,
        script: z.string().min(1).max(3600),
        seconds: z.number().min(1).max(120),
      })
      .parse(input);
    const dir = await configuredDirector(config());
    if (!dir) throw new Error('请先选择本机导演目录');
    if (thinking) throw new Error('本机导演正在排演另一段剧本');
    thinking = true;
    try {
      return await inferOnCpu(dir, scene, script, seconds);
    } finally {
      thinking = false;
    }
  });
  ipcMain.handle(IPC.playSave, async (_ev, scope, bytes: Uint8Array) => {
    const { seriesId: s, episodeId: e, sceneId } = context.parse(scope);
    await store.getEpisode(s, e);
    const root = store.requireSeriesRoot(s);
    const scene = await loadStage3DScene(join(root, 'episodes', e), sceneId);
    if (!scene.performance) throw new Error('请先保存表演');
    if (!(bytes instanceof Uint8Array) || bytes.byteLength < 20 || bytes.byteLength > 160 * 1024 * 1024)
      throw new Error('GLB 过大或无效');
    const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (
      data.readUInt32LE(0) !== 0x46546c67 ||
      data.readUInt32LE(4) !== 2 ||
      data.readUInt32LE(8) !== data.length
    )
      throw new Error('GLB 数据格式无效');
    const path = 'episodes/' + e + '/assets/sets/acting-' + uuidv7() + '.glb';
    await writeFileAtomic(resolveAssetAbsPath(root, path), data);
    return path;
  });
  ipcMain.handle(IPC.deskPublish, async (_e, input) => {
    const { seriesId: s, episodeId: e, canvasId: c, sceneId, mode, snapshotIds } = publish.parse(input);
    const doc = await store.getCanvas(s, e, c);
    const scene = await loadStage3DScene(join(store.requireSeriesRoot(s), 'episodes', e), sceneId);
    const picks = snapshotIds.map((id) => {
      const item = scene.snapshots.find((x) => x.id === id);
      if (!item) throw new Error('找不到该机位的历史快照');
      return item;
    });
    const { ops, ...result } = placeViews(doc, scene, picks, mode);
    await store.mutateCanvas(s, e, doc.revision, ops, c);
    notify(s, e);
    return result;
  });
  ipcMain.handle(IPC.deskMoveStart, async (ev, input) => {
    const req = move.parse(input);
    const owner = ev.sender;
    return recorder.start(owner.id, req, await media(), (onClose) => {
      owner.once('destroyed', onClose);
      return () => owner.removeListener('destroyed', onClose);
    });
  });
  ipcMain.handle(IPC.deskMoveFrame, (ev, id, n, rgb, depth) =>
    recorder.put(ev.sender.id, key.parse(id), z.number().int().nonnegative().parse(n), rgb, depth),
  );
  ipcMain.handle(IPC.deskMoveFinish, async (ev, id) => {
    const result = await recorder.finish(ev.sender.id, key.parse(id));
    notify(result.seriesId, result.episodeId);
    return result;
  });
  ipcMain.handle(IPC.deskMoveCancel, (ev, id) => recorder.cancel(ev.sender.id, key.parse(id)));
  ipcMain.handle(IPC.deskSupport, () => modelingSupport());
  ipcMain.handle(IPC.deskModels, async (_e, s: string, e: string) => {
    await store.getEpisode(s, e);
    return availableModels(store.requireSeriesRoot(s), e);
  });
  ipcMain.handle(IPC.deskReadPanorama, (_e, series: string, path: string) =>
    readPanorama(store.requireSeriesRoot(series), path),
  );
  ipcMain.handle(IPC.deskReadModel, (_e, s: string, rel: string) =>
    readStageModel(store.requireSeriesRoot(s), rel),
  );
  ipcMain.handle(IPC.deskImport, async (_e, s: string, e: string, file?: string) => {
    await store.getEpisode(s, e);
    if (file) return importModel(store.requireSeriesRoot(s), e, file);
    const r = await dialog.showOpenDialog({
      title: '导入片场模型',
      properties: ['openFile'],
      filters: [{ name: '三维模型', extensions: ['glb', 'gltf', 'obj'] }],
    });
    if (r.canceled || !r.filePaths[0]) return null;
    return importModel(store.requireSeriesRoot(s), e, r.filePaths[0]);
  });
  ipcMain.handle(IPC.deskBuild, async (_e, s: string, e: string, request) => {
    await store.getEpisode(s, e);
    return modelFromScript(store.requireSeriesRoot(s), e, request);
  });
}

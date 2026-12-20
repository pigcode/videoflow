import { dialog, ipcMain } from 'electron';
import { z } from 'zod';
import { IPC } from '@shared/ipc';
import { transferSettings } from '@shared/control/plan';
import type { FfmpegStatus } from '@shared/studio-types';
import type { CandidateRequest } from '@shared/control/types';
import { type StudioStore,resolveAssetAbsPath } from '../studio/store';
import {loadStage3DScene} from '../stage3d/service';
import { TransferWriter } from './store';
import { catalog, release, checkAssets,poseKey } from './library';
import { drafts } from './drafts';
import { applyCandidate, candidates, makeComparison, promote } from './compare';
const id = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[a-zA-Z0-9_-]+$/);
const scope = z.object({ seriesId: id, episodeId: id, canvasId: id, sceneId: id });
const start = scope.extend({ performanceId: id, settings: transferSettings });
const choice = scope.extend({ release: id, shot: id });
export function registerControl(
  store: StudioStore,
  media: () => Promise<FfmpegStatus>,
  resources: string,
  notify: (s: string, e: string) => void,
) {
  const writer = new TransferWriter(store);
  ipcMain.handle(IPC.controlBegin, async (event, raw) => {
    const owner = event.sender;
    return writer.begin(owner.id, start.parse(raw), await media(), (stop) => {
      owner.once('destroyed', stop);
      return () => owner.removeListener('destroyed', stop);
    });
  });
  ipcMain.handle(IPC.controlFrame, (e, job, key, data) =>
    writer.frame(e.sender.id, id.parse(job), id.parse(key), data),
  );
  ipcMain.handle(IPC.controlEnd, (e, job) => writer.finish(e.sender.id, id.parse(job)));
  ipcMain.handle(IPC.controlCancel, (e, job) => writer.cancel(e.sender.id, id.parse(job)));
  ipcMain.handle(IPC.controlLibrary, async (_e,series,raw)=>{
    const root=store.requireSeriesRoot(id.parse(series));
    if(!raw)return catalog(root);
    const {episodeId,sceneId}=scope.pick({episodeId:true,sceneId:true}).parse(raw);
    const stage=await loadStage3DScene(resolveAssetAbsPath(root,'episodes/'+episodeId),sceneId);
    return {...await catalog(root),sceneSignature:poseKey(stage)};
  });
  ipcMain.handle(IPC.controlVersion, async (_, s, key) => {
    const root = store.requireSeriesRoot(id.parse(s)),
      record = await release(root, id.parse(key));
    return { record, candidates: await candidates(root, record) };
  });
  async function source(req: CandidateRequest) {
    const root = store.requireSeriesRoot(req.seriesId);
    const r = await release(root, req.release);
    if (r.episodeId !== req.episodeId) throw new Error('请选择当前集生成的版本');
    const s = r.shots.find((x) => x.key === req.shot);
    if (!s) throw new Error('找不到该镜头');
    await checkAssets(root, r);
    return { root, r, s };
  }
  ipcMain.handle(IPC.controlDraft, async (_, raw) => {
    const opts = scope.extend({ release: id }).parse(raw),
      { seriesId: s, episodeId: e, canvasId: c } = opts;
    const root = store.requireSeriesRoot(s),
      r = await release(root, opts.release);
    if (r.episodeId !== e || r.sceneId !== opts.sceneId)
      throw new Error('请打开该预演的原始片场再创建转绘草稿');
    await checkAssets(root, r);
    const canvas = await store.getCanvas(s, e, c);
    const result = await drafts(root, canvas, r);
    if (result.ops.length) {
      await store.mutateCanvas(s, e, canvas.revision, result.ops, c);
      notify(s, e);
    }
    return { nodes: result.nodes, added: result.ops.length };
  });
  ipcMain.handle(IPC.controlInspect, async (_, raw) => {
    const req = choice.parse(raw);
    const pick = await dialog.showOpenDialog({
      properties: ['openFile'],
      title: '选择该镜完整真人候选视频',
      filters: [{ name: '未剪辑视频', extensions: ['mp4', 'mov', 'webm'] }],
    });
    if (pick.canceled || !pick.filePaths[0]) return null;
    const { root, r, s } = await source(req);
    return makeComparison(root, r, s, pick.filePaths[0], await media(), resources);
  });
  ipcMain.handle(IPC.controlUse, async (_, raw, candidate) => {
    const req = choice.parse(raw);
    const { r, s } = await source(req);
    const node = await applyCandidate(store, req, r, s, id.parse(candidate));
    notify(req.seriesId, req.episodeId);
    return node;
  });
  ipcMain.handle(IPC.controlPromote, async (_, raw) => {
    const req = choice.parse(raw),
      { r, s } = await source(req);
    return promote(store, req, r, s);
  });
}

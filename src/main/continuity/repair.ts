import { rm } from 'node:fs/promises';
import { uuidv7 } from '@shared/ids';
import { type ReviewRequest, selectedVideo, type PictureRepair } from '@shared/continuity';
import type { FfmpegStatus, NodeTake } from '@shared/studio-types';
import { timelineSpans } from '@shared/timeline';
import { replacePicture } from '../media/ffmpeg';
import { resolveAssetAbsPath, sha256File, type StudioStore } from '../studio/store';
import { takeSignature } from './gate';

function localTake(rel: string, digest: string, prompt: string, repair?: PictureRepair): NodeTake {
  return {
    takeId: uuidv7(),
    providerId: 'local',
    modelId: repair ? 'cutaway' : 'source-clip',
    inputFingerprint: digest,
    outputAssets: [rel],
    outputDigest: digest,
    durationMs: 0,
    computeUnits: 0,
    costUsd: 0,
    tags: [],
    prompt,
    origin: repair ? 'LocalEdit' : 'ManualImport',
    createdAt: new Date().toISOString(),
    repair,
  };
}

export async function repairShot(
  store: StudioStore,
  ff: FfmpegStatus,
  req: ReviewRequest,
  options: PictureRepair,
) {
  const { seriesId: s, episodeId: e, canvasId: c, nodeId: id, expectedRevision } = req;
  const root = store.requireSeriesRoot(s);
  const [doc, ep] = await Promise.all([store.getCanvas(s, e, c), store.getEpisode(s, e)]);
  if (doc.revision !== expectedRevision) throw new Error('镜头已更新，请重新确认补画面范围');
  const span = timelineSpans(ep, doc).find((shot) => shot.node.id === id);
  if (!span || !selectedVideo(span.node) || !span.videoRel) throw new Error('没有可替换画面的视频');
  if (
    options.startSec < span.edits.trimStartSec - 0.5 / span.fps ||
    options.endSec > span.edits.trimEndSec + 0.5 / span.fps
  )
    throw new Error('补画面范围需在当前剪辑入点和出点之间');
  if (!/\.(mp4|mov|m4v|webm)$/i.test(options.sourcePath)) throw new Error('请选择补拍视频素材');
  const input = resolveAssetAbsPath(root, span.videoRel);
  const insert = resolveAssetAbsPath(root, options.sourcePath);
  const signature = takeSignature(span.node, doc, root);
  const rel = `episodes/${e}/assets/clips/cutaway-${uuidv7()}.mp4`;
  const out = resolveAssetAbsPath(root, rel);
  const range = await replacePicture(ff, input, insert, out, options);
  try {
    const digest = await sha256File(out);
    const original = !span.node.takes.length
      ? localTake(span.videoRel, await sha256File(input), span.node.prompt)
      : undefined;
    if (signature !== takeSignature(span.node, doc, root)) throw new Error('原视频已更换，请重新选取版本');
    const take = localTake(rel, digest, span.node.prompt, { ...options, ...range });
    const saved = await store.appendTake(s, e, id, take, true, c, { expectedRevision, original });
    if (saved.skippedDuplicate) throw new Error('已有相同的版本，请在审片中选择');
    return saved;
  } catch (error) {
    await rm(out, { force: true }).catch(() => {});
    throw error;
  }
}

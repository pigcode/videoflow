import { existsSync } from 'node:fs';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uuidv7 } from '@shared/ids';
import { gateForOutput } from '../continuity/gate';
import { timelineSpans } from '@shared/timeline';
import type { ExportArtifact, FfmpegStatus, SubtitleMode } from '@shared/studio-types';
import { resolveAssetAbsPath, type StudioStore } from '../studio/store';
import {
  extractFrame,
  renderAnimatic,
  renderMaster,
  renderQcSheet,
  type ShotRenderInput,
  type SubtitlePngRenderer,
} from './ffmpeg';

export interface ExportOptions {
  canvasId?: string;
  subtitleMode?: SubtitleMode;
  bgmPath?: string | null;
  bgmVolume?: number;
  sfxPath?: string | null;
  sfxVolume?: number;
}

/** Both renderer IPC and director tools export the same storyboard and record the same history. */
export async function exportEpisodeMedia(
  store: StudioStore,
  ff: FfmpegStatus,
  seriesId: string,
  episodeId: string,
  kind: ExportArtifact['kind'],
  opts: ExportOptions = {},
  subtitleRenderer?: SubtitlePngRenderer,
  onProgress?: (percent: number, stage: string) => void,
) {
  if (!ff.ffmpegPath) throw new Error('未检测到 FFmpeg');
  const root = store.requireSeriesRoot(seriesId);
  const { episode, canvas } = await store.withSeriesLock(seriesId, async () => ({
    episode: await store.getEpisode(seriesId, episodeId),
    canvas: await store.getCanvas(seriesId, episodeId, opts.canvasId),
  }));
  const spans = timelineSpans(episode, canvas);
  if (!spans.length) throw new Error('当前画布没有可渲染的镜头');
  const fullPath = (rel?: string | null) => (rel ? resolveAssetAbsPath(root, rel) : null);
  const id = uuidv7();
  const assets = `episodes/${episodeId}/assets`;
  const workDir = await mkdtemp(join(tmpdir(), 'videoflow-render-'));
  const { master } = episode;
  try {
    const shots: ShotRenderInput[] = [];
    for (const { node, index, videoRel, posterRel, rawDurSec, edits } of spans) {
      if (kind === 'master') {
        const blocked = gateForOutput(node, canvas, root);
        if (blocked) throw new Error(blocked);
      }
      const videoPath = fullPath(videoRel);
      let keyframePath = fullPath(posterRel);
      if (videoPath && !existsSync(videoPath)) throw new Error(`镜头「${node.title}」的视频文件缺失`);
      if (kind !== 'master' && videoPath && (!keyframePath || !existsSync(keyframePath))) {
        keyframePath = join(workDir, `poster-${index}.png`);
        await extractFrame(ff.ffmpegPath, videoPath, edits.trimStartSec, keyframePath);
      }
      if (kind === 'master' && !videoPath && node.shotMeta?.bridge) {
        throw new Error(`「${node.title}」衔接镜头尚未生成，请先生成或导入视频`);
      }
      if (kind === 'master' && !videoPath && !keyframePath && !node.shotMeta?.titleCard) {
        throw new Error(`镜头「${node.title}」没有画面，请先生成镜头、导入视频或绑定参考图`);
      }
      if (!videoPath && keyframePath && !existsSync(keyframePath)) {
        throw new Error(`镜头「${node.title}」的参考图文件缺失`);
      }
      shots.push({
        id: node.id,
        videoPath,
        keyframePath,
        durationSec: rawDurSec,
        ...edits,
        subtitles: node.shotMeta?.subtitles,
        titleCard: node.shotMeta?.titleCard,
        hasNativeAudio: node.video?.nativeAudio ?? true,
      });
    }

    if (kind === 'qc_sheet') {
      const assetPath = `${assets}/qc/qc-${id}.png`;
      const out = resolveAssetAbsPath(root, assetPath);
      await renderQcSheet(
        ff.ffmpegPath,
        shots.flatMap((s) => (s.keyframePath ? [s.keyframePath] : [])),
        out,
      );
      await store.recordExportArtifact(seriesId, episodeId, {
        id,
        kind,
        canvasId: canvas.id,
        assetPath,
        sizeBytes: (await stat(out)).size,
        createdAt: new Date().toISOString(),
      });
      return { assetPath };
    }

    const assetPath = `${assets}/exports/${kind}-${id}.mp4`;
    const subtitlePath = `${assets}/subtitles/${kind}-${id}.srt`;
    const outPath = resolveAssetAbsPath(root, assetPath);
    const render = kind === 'animatic' ? renderAnimatic : renderMaster;
    const { durationSec, effectiveSubtitleMode } = await render(ff.ffmpegPath, {
      shots,
      outPath,
      srtPath: resolveAssetAbsPath(root, subtitlePath),
      workDir,
      width: master.width,
      height: master.height,
      fps: master.fps,
      subtitleMode: opts.subtitleMode ?? master.subtitleMode,
      hasLibass: ff.hasLibass,
      preferredEncoder: ff.preferredEncoder,
      ffprobePath: ff.ffprobePath,
      loudnessLufs: master.loudnessLufs,
      dialoguePath: fullPath(canvas.dialoguePath),
      subtitleRenderer,
      onProgress,
      bgmPath: fullPath(opts.bgmPath === undefined ? master.bgmPath : opts.bgmPath),
      bgmVolume: opts.bgmVolume ?? master.bgmVolume,
      sfxPath: fullPath(opts.sfxPath === undefined ? master.sfxPath : opts.sfxPath),
      sfxVolume: opts.sfxVolume ?? master.sfxVolume,
    });
    const result = { assetPath, subtitlePath, effectiveSubtitleMode, durationSec };
    await store.recordExportArtifact(seriesId, episodeId, {
      id,
      kind,
      canvasId: canvas.id,
      ...result,
      sizeBytes: (await stat(outPath)).size,
      createdAt: new Date().toISOString(),
    });
    return result;
  } catch (error) {
    onProgress?.(100, '导出失败');
    throw error;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

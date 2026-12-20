import {starterStage,makeProp,uid} from '@shared/stage-tools';
import type { CanvasMutationOp, VideoNodeParams, CanvasNode } from '@shared/studio-types';

export async function videoParamsFromFile(
  seriesId: string,
  path: string,
): Promise<VideoNodeParams | undefined> {
  const info = await window.videoflow.probeMedia(seriesId, path).catch(() => null);
  if (!info?.videoCodec || !info.durationSec) return;
  const fps = info.fps || 24;
  return {
    mode: 'Ref2va',
    refImages: [],
    refAudios: [],
    nativeAudio: info.hasAudio,
    lengthFrames: Math.max(1, Math.round(info.durationSec * fps)),
    fps,
    width: info.width,
    height: info.height,
    steps: 4,
    seed: Math.floor(Math.random() * 1e6),
  };
}

export const localModel = /\.(?:glb|gltf|obj)$/i;
export async function modelNodeForFile(seriesId: string, episodeId: string, file: File) {
  const api = window.videoflow;
  const model = await api.importSetModel(seriesId, episodeId, file);
  if (!model) throw new Error('请选择模型文件');
  const scene = starterStage(uid('model'));
  scene.title = model.label;
  scene.axis = undefined;
  scene.actors = [makeProp('model', { name: model.label, asset: model.path })];
  await api.saveStage3DScene(seriesId, episodeId, scene);
  const node: Pick<CanvasNode, 'kind' | 'stage3d' | 'title'> = {
    kind: 'Stage3D',
    title: model.label,
    stage3d: {
      sceneId: scene.id,
      role: 'desk',
      cameras: scene.cameras?.length,
      cast: 0,
      setLabel: '已载模型',
    },
  };
  return node;
}
export async function createEpisodeFromFiles(files: File[]) {
  const supported = files.filter((f) =>
    /\.(?:png|jpe?g|webp|gif|mov|mp4|m4v|webm|wav|mp3|m4a|ogg|flac|txt|md|srt|glb|gltf|obj)$/i.test(f.name),
  );
  if (!supported.length) throw new Error('请选择图片、视频、音频、三维模型或文本剧本');
  const api = window.videoflow;
  const {
    series: { id: seriesId },
  } = await api.ensureInboxSeries();
  const title = supported[0].name.replace(/\.[^.]+$/, '');
  const { episode, canvas } = await api.createEpisode(seriesId, title);
  const ops: CanvasMutationOp[] = [];
  try {
    for (const [index, file] of supported.entries()) {
      const position = { x: 100 + (index % 4) * 392, y: 100 + Math.floor(index / 4) * 340 };
      if (/\.(txt|md|srt)$/i.test(file.name)) {
        ops.push({
          type: 'addNode',
          node: { kind: 'Script', title: file.name, textContent: await file.text(), position },
        });
        continue;
      }
      if (localModel.test(file.name)) {
        const node = await modelNodeForFile(seriesId, episode.id, file);
        ops.push({ type: 'addNode', node: { ...node, position } });
        continue;
      }
      const kind = /\.(mp4|mov|m4v|webm)$/i.test(file.name)
        ? 'Video'
        : /\.(wav|mp3|m4a|ogg|flac)$/i.test(file.name)
          ? 'Audio'
          : 'Image';
      const { assetPath } = await api.importAssetFile({
        seriesId,
        episodeId: episode.id,
        sourcePath: api.getPathForFile(file),
        target: kind === 'Video' ? 'episode_clip' : kind === 'Audio' ? 'episode_audio' : 'episode_keyframe',
      });
      const video = kind === 'Video' ? await videoParamsFromFile(seriesId, assetPath) : undefined;
      if (video && index === 0 && video.width && video.height) {
        await api.updateEpisodeMaster(seriesId, episode.id, {
          width: video.width,
          height: video.height,
          fps: video.fps,
        });
      }
      ops.push({ type: 'addNode', node: { kind, title: file.name, outputPath: assetPath, video, position } });
    }
    await api.mutateCanvas(seriesId, episode.id, canvas.revision, ops);
    return { episode, count: ops.length };
  } catch (error) {
    await api.trashEpisode(seriesId, episode.id).catch(() => {});
    throw error;
  }
}

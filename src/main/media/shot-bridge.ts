import { gateForOutput } from '../continuity/gate';
import { stat } from 'node:fs/promises';
import { randomInt } from 'node:crypto';
import { estimateNodeSize, VIDEO_CARD } from '@shared/canvas-layout';
import { uuidv7 } from '@shared/ids';
import type { CanvasDocument, CanvasMutationOp, FfmpegStatus, ShotMeta } from '@shared/studio-types';
import {
  BRIDGE_FPS,
  BRIDGE_LENGTHS,
  DEFAULT_BRIDGE_PROMPT,
  type ShotBridgeRequest,
  type ShotBridgePreview,
} from '@shared/shot-bridge';
import {
  computeEffectiveClipDuration,
  overlapSec,
  timelineSpans,
  trimVideoPatch,
  type ShotSpan,
} from '@shared/timeline';
import {
  CanvasRevisionConflictError,
  resolveAssetAbsPath,
  writeFileAtomic,
  type StudioStore,
} from '../studio/store';
import { extractClipBoundary, frameFileName } from './ffmpeg';

function placeBridge(canvas: CanvasDocument, left: ShotSpan, right: ShotSpan) {
  const a = left.node.position;
  const b = right.node.position;
  const x = (a.x + b.x) / 2;
  const y = (a.y + b.y) / 2;
  const cards = canvas.nodes
    .filter((n) => n.kind !== 'Frame')
    .map((n) => ({ ...n.position, ...estimateNodeSize(n) }));
  const free = (cx: number, cy: number) =>
    cards.every(
      (n) =>
        cx >= n.x + n.width + 60 ||
        n.x >= cx + VIDEO_CARD.width + 60 ||
        cy >= n.y + n.height + 10 ||
        n.y >= cy + VIDEO_CARD.height + 10,
    );
  if (free(x, y)) return { x, y };
  // Use a nearby free lane without shifting any existing node or burying the bridge below a tall column.
  const vertical = Math.abs(a.y - b.y) > Math.abs(a.x - b.x);
  for (let lane = 1; lane <= cards.length + 1; lane++) {
    const dx = lane * (VIDEO_CARD.width + 80);
    const dy = lane * (VIDEO_CARD.height + 55);
    const rows = [
      { x, y: y + dy },
      { x, y: y - dy },
    ];
    const columns = [
      { x: x + dx, y },
      { x: x - dx, y },
    ];
    const candidate = (vertical ? [...columns, ...rows] : [...rows, ...columns]).find((p) => free(p.x, p.y));
    if (candidate) return candidate;
  }
  return { x, y: cards.reduce((max, n) => Math.max(max, n.y + n.height), y) + 55 };
}

function shorterClip(span: ShotSpan, startCut: number, endCut: number, fps: number) {
  const { edits, node, durSec, rawDurSec } = span;
  const trimStartSec = edits.trimStartSec + startCut * edits.speed;
  const trimEndSec = edits.trimEndSec - endCut * edits.speed;
  const next = { ...edits, trimStartSec, trimEndSec };
  const newDuration = computeEffectiveClipDuration(rawDurSec, next, fps);
  if (trimEndSec - trimStartSec < 0.2 - 1e-6 || Math.abs(newDuration - (durSec - startCut - endCut)) > 1e-6)
    throw new Error('相邻镜头长度不足，请缩短衔接或选择「插入镜头」');
  const cues = node.shotMeta?.subtitles ?? [];
  const card = node.shotMeta?.titleCard;
  if (
    [...cues, ...(card ? [card] : [])].some(
      (c) =>
        (startCut > 0 && c.startSec < startCut - 1e-6) || (endCut > 0 && c.endSec > durSec - endCut + 1e-6),
    )
  )
    throw new Error('衔接范围内有字幕或标题，请缩短衔接或选择「插入镜头」');
  const shift = <T extends { startSec: number; endSec: number }>(cue: T) => ({
    ...cue,
    startSec: Math.max(0, cue.startSec - startCut),
    endSec: cue.endSec - startCut,
  });
  const meta: ShotMeta = {
    shotIndex: span.index + 1,
    sceneLabel: '',
    dialogue: '',
    audioDuckBgm: true,
    ...node.shotMeta,
    ...next,
    subtitles: cues.map(shift),
    titleCard: card ? shift(card) : null,
  };
  return { meta, durationSec: newDuration };
}

/** The editor and director both stage the same non-billable, revision-checked edit. */
export async function prepareShotBridge(
  store: StudioStore,
  ff: FfmpegStatus,
  request: ShotBridgeRequest,
  prompt = DEFAULT_BRIDGE_PROMPT,
  previewOnly = false,
): Promise<ShotBridgePreview> {
  const { seriesId, episodeId, canvasId, expectedRevision, nodeId, lengthFrames, keepDuration } = request;
  if (!ff.ffmpegPath) throw new Error('未检测到 FFmpeg，无法抽取衔接帧');
  const binary = ff.ffmpegPath;
  if (!BRIDGE_LENGTHS.some((n) => n === lengthFrames)) throw new Error('衔接帧数无效');
  if (typeof keepDuration !== 'boolean' || !prompt.trim()) throw new Error('请指定剪辑方式和运动描述');
  const { episode, canvas } = await store.withSeriesLock(seriesId, async () => ({
    episode: await store.getEpisode(seriesId, episodeId),
    canvas: await store.getCanvas(seriesId, episodeId, canvasId),
  }));
  if (canvas.revision !== expectedRevision)
    throw new CanvasRevisionConflictError(expectedRevision, canvas.revision, '请重新预览衔接');
  const spans = timelineSpans(episode, canvas);
  const index = spans.findIndex((span) => span.node.id === nodeId);
  const left = spans[index],
    right = spans[index + 1];
  if (!left || !right) throw new Error('请选择时间线上有下一镜的片段');
  if (!left.videoRel || !right.videoRel) throw new Error('请先生成或导入前后两个镜头的视频');
  for (const shot of [left, right]) {
    const warning = gateForOutput(shot.node, canvas, store.requireSeriesRoot(seriesId));
    if (warning) throw new Error(warning);
  }
  const { width, height, fps } = episode.master;
  // H3 returns both boundary frames. They already exist on the two sides of the cut.
  const frames = Math.round(((lengthFrames - 2) * fps) / BRIDGE_FPS);
  const durationSec = frames / fps;
  const extra = frames + Math.round(right.overlapSec * fps);
  const leftCut = keepDuration ? Math.floor(extra / 2) / fps : 0;
  const rightCut = keepDuration ? Math.ceil(extra / 2) / fps : 0;
  const before = shorterClip(left, 0, leftCut, fps);
  const after = shorterClip(right, rightCut, 0, fps);
  const prev = spans[index - 1],
    next = spans[index + 2];
  if (
    (prev && overlapSec(prev.durSec, before.durationSec, prev.edits, fps) !== left.overlapSec) ||
    (next && overlapSec(after.durationSec, next.durSec, right.edits, fps) !== next.overlapSec)
  )
    throw new Error('衔接会改变相邻转场，请缩短衔接或选择「插入镜头」');
  const root = store.requireSeriesRoot(seriesId);
  const boundary = async (
    span: ShotSpan,
    clip: ReturnType<typeof shorterClip>,
    side: 'first' | 'last',
    cutSec: number,
  ) => {
    const videoPath = resolveAssetAbsPath(root, span.videoRel!);
    const file = await stat(videoPath).catch(() => null);
    if (!file?.isFile()) throw new Error(`「${span.node.title}」的视频素材缺失`);
    const { trimStartSec, trimEndSec, speed, colorFilter } = clip.meta;
    const key = JSON.stringify([
      span.videoRel,
      file.size,
      file.mtimeMs,
      side,
      trimStartSec,
      trimEndSec,
      speed,
      colorFilter,
      width,
      height,
      fps,
    ]);
    const name = frameFileName(key, side === 'last' ? clip.durationSec - 1 / fps : 0);
    const assetPath = `episodes/${episodeId}/assets/keyframes/${name}`;
    const bytes = await extractClipBoundary(
      binary,
      {
        id: span.node.id,
        videoPath,
        durationSec: clip.durationSec,
        trimStartSec,
        trimEndSec,
        speed,
        colorFilter,
      },
      episode.master,
      side,
      previewOnly,
    );
    return {
      frame: {
        title: span.node.title,
        assetPath,
        cutSec,
        ...(previewOnly && { previewUrl: `data:image/jpeg;base64,${bytes.toString('base64')}` }),
      },
      bytes,
    };
  };
  const images = await Promise.all([
    boundary(left, before, 'last', leftCut),
    boundary(right, after, 'first', rightCut),
  ]);
  // Do not put discarded choices in the user's project or its export archive.
  if (!previewOnly)
    await Promise.all(
      images.map(({ frame, bytes }) => writeFileAtomic(resolveAssetAbsPath(root, frame.assetPath), bytes)),
    );
  const [first, last] = images.map((image) => image.frame);
  const id = `bridge-${uuidv7().slice(-12)}`;
  const providers = store.db.listProviders().filter((p) => p.enabled && p.kind === 'comfyui');
  const provider =
    providers.find((p) => p.providerId === left.node.video?.providerId) ??
    providers.find((p) => p.providerId === right.node.video?.providerId) ??
    providers[0];
  const ops: CanvasMutationOp[] = [];
  if (leftCut || right.overlapSec)
    ops.push({
      type: 'updateNode',
      nodeId: left.node.id,
      patch: { ...trimVideoPatch(left), shotMeta: { ...before.meta, transition: 'none' } },
    });
  if (rightCut)
    ops.push({
      type: 'updateNode',
      nodeId: right.node.id,
      patch: { ...trimVideoPatch(right, after.meta.trimStartSec), shotMeta: after.meta },
    });
  ops.push({
    type: 'addNode',
    afterNodeId: left.node.id,
    node: {
      id,
      kind: 'Video',
      title: `衔接 · ${index + 1} → ${index + 2}`,
      position: placeBridge(canvas, left, right),
      prompt: prompt.trim(),
      video: {
        mode: 'Fl2va',
        modelId: 'minimax_h3_fl2va',
        providerId: provider?.providerId ?? 'comfyui-h3-pool',
        firstFrame: first.assetPath,
        lastFrame: last.assetPath,
        refImages: [],
        refAudios: [],
        nativeAudio: left.node.video?.nativeAudio !== false || right.node.video?.nativeAudio !== false,
        width,
        height,
        fps: BRIDGE_FPS,
        lengthFrames,
        steps: 8,
        seed: randomInt(100000, 1000000),
      },
      shotMeta: {
        shotIndex: index + 2,
        bridge: { fromNodeId: left.node.id, toNodeId: right.node.id },
        sceneLabel: '',
        dialogue: '',
        subtitles: [],
        audioDuckBgm: true,
        trimStartSec: 1 / BRIDGE_FPS,
        trimEndSec: (lengthFrames - 1) / BRIDGE_FPS,
        transition: 'none',
      },
    },
  });
  for (const editor of canvas.nodes.filter((n) => n.kind === 'Editor')) {
    if (
      canvas.edges.some(
        (edge) =>
          edge.toNodeId === editor.id &&
          edge.toChannel === 'Video' &&
          (edge.fromNodeId === left.node.id || edge.fromNodeId === right.node.id),
      )
    ) {
      ops.push({
        type: 'addEdge',
        edge: { fromNodeId: id, toNodeId: editor.id, fromChannel: 'Video', toChannel: 'Video' },
      });
    }
  }
  return {
    first,
    last,
    nodeId: id,
    ops,
    durationSec,
    addedSec: keepDuration ? 0 : extra / fps,
    replacesTransition: right.overlapSec > 0,
  };
}

import type {
  CanvasDocument,
  CanvasMutationOp,
  CanvasNode,
  Stage3DNodeParams,
  VideoNodeParams,
} from './studio-types';
import { cameraList, currentCamera, type Stage3DScene, type Stage3DSnapshot } from './staging';
import { positionForNewNode } from './continuity';
import { uid, splitAction } from './stage-tools';

export type StillTarget = 'sync' | 'still' | 'movie' | 'gallery';
export interface MoveFiles {
  videoPath: string;
  depthPath: string;
  width: number;
  height: number;
  frames: number;
}
export interface DeskScope {
  seriesId: string;
  episodeId: string;
  canvasId: string;
  sceneId: string;
}
export interface StagePublish extends DeskScope {
  mode: StillTarget;
  snapshotIds: string[];
}
export interface StageResult {
  nodeIds: string[];
  updated: number;
  created: number;
}
export interface PlayCapture {
  id: string;
  view: 'stage' | 'cut' | 'free';
  guides: boolean;
  audio?: string;
}
export interface MoveRequest extends DeskScope {
  acting?: PlayCapture;
  width: number;
  height: number;
  frames: number;
  from: string;
  to: string;
}
export function deskNode(canvas: CanvasDocument, id: string) {
  return canvas.nodes.find(
    (n) =>
      n.kind === 'Stage3D' && n.stage3d?.sceneId === id && !n.stage3d.snapshotId && !n.stage3d.snapshotPath,
  );
}
function reserved(doc: CanvasDocument, node: CanvasNode) {
  const path = node.stage3d?.snapshotPath;
  return (
    !path ||
    node.outputPath !== path ||
    node.takes.length > 0 ||
    doc.edges.some((e) => e.fromNodeId === node.id || e.toNodeId === node.id) ||
    doc.nodes.some(
      (n) =>
        n.id !== node.id &&
        (n.shotMeta?.blocking?.snapshotPath === path ||
          n.shotMeta?.blocking?.keyframePath === path ||
          n.video?.firstFrame === path ||
          n.video?.lastFrame === path ||
          n.video?.refImages.includes(path)),
    )
  );
}
function videoDefaults(width: number, height: number, frames: number): VideoNodeParams {
  return {
    mode: 'Ref2va',
    width,
    height,
    fps: 24,
    lengthFrames: frames,
    steps: 4,
    seed: Math.floor(100000 + Math.random() * 899999),
    nativeAudio: true,
    refImages: [],
    refAudios: [],
  };
}
function planner(canvas: CanvasDocument, scene: Stage3DScene) {
  const ops: CanvasMutationOp[] = [];
  const draft = { ...canvas, nodes: canvas.nodes.slice() };
  const root = deskNode(canvas, scene.id);
  const origin = root?.position ?? positionForNewNode(canvas, { x: 88, y: 88 }, 430, 384);
  const add = (
    node: Partial<CanvasNode> & { kind: CanvasNode['kind']; title: string; id: string },
    x: number,
    y: number,
  ) => {
    const position = positionForNewNode(draft, { x: origin.x + x, y: origin.y + y }, 378, 364);
    draft.nodes.push({ ...node, position } as CanvasNode);
    ops.push({ type: 'addNode', node: { ...node, position } });
    return position;
  };
  const cover = (thumb?: string) => {
    const camera = currentCamera(scene);
    const stage3d: Stage3DNodeParams = {
      sceneId: scene.id,
      role: 'desk',
      cameraId: camera.id,
      fov: camera.fov,
      thumb: thumb ?? root?.stage3d?.thumb,
      cameras: cameraList(scene).length,
      cast: scene.actors.filter((a) => a.kind === 'character' && !a.hidden).length,
      setLabel: scene.performance ? '表演预演 · ' + scene.performance.seconds + ' 秒' : scene.title,
    };
    // A wire from the desk carries the image that was active when wired.
    // Keep its exact path stable while still refreshing the other pins.
    const wired = root?.outputPath && canvas.edges.some((e) => e.fromNodeId === root.id);
    const outputPath = wired ? root.outputPath : (stage3d.thumb ?? root?.outputPath);
    if (!root) add({ kind: 'Stage3D', id: uid('stage'), title: scene.title, stage3d, outputPath }, 0, 0);
    else
      ops.push({
        type: 'updateNode',
        nodeId: root.id,
        patch: {
          stage3d,
          ...(root.outputPath !== outputPath && { outputPath }),
          title: scene.title || root.title,
        },
      });
  };
  return { ops, origin, add, cover };
}
export function placeViews(
  doc: CanvasDocument,
  scene: Stage3DScene,
  items: Stage3DSnapshot[],
  mode: StillTarget,
) {
  if (!items.length) throw new Error('请选择要送到画布的机位');
  const { ops, origin, add, cover } = planner(doc, scene);
  cover(items.find((s) => s.view?.camera.id === scene.activeCameraId)?.assetRelPath ?? items[0].assetRelPath);
  const nodeIds: string[] = [];
  let updated = 0;
  for (const [i, snap] of items.entries()) {
    const v = snap.view;
    if (v && v.sceneId !== scene.id) throw new Error('快照与片场不匹配');
    const pin = v?.camera;
    const previous =
      mode === 'sync' && pin
        ? [...doc.nodes]
            .reverse()
            .find(
              (n) =>
                n.kind === 'Image' &&
                n.stage3d?.role === 'still' &&
                n.stage3d.sceneId === scene.id &&
                n.stage3d.sync &&
                n.stage3d.cameraId === pin.id,
            )
        : undefined;
    const safelyReusable = previous && !reserved(doc, previous) ? previous : undefined;
    const id = safelyReusable?.id ?? uid('angle');
    const stage3d: Stage3DNodeParams = {
      sceneId: scene.id,
      role: 'still',
      snapshotId: snap.id,
      snapshotPath: snap.assetRelPath,
      view: v,
      cameraId: pin?.id,
      fov: pin?.fov,
      sync: mode === 'sync',
    };
    const actors = v?.actors
      .filter((a) => a.visible)
      .sort((a, b) => a.x - b.x)
      .map((a) => a.name)
      .join('、');
    const patch = { outputPath: snap.assetRelPath, stage3d };
    let placed = safelyReusable?.position ?? origin;
    if (safelyReusable) {
      ops.push({ type: 'updateNode', nodeId: id, patch });
      updated++;
    } else {
      placed = add(
        {
          id,
          kind: 'Image',
          title: (pin?.name ?? snap.label) + ' · 3D',
          ...patch,
          prompt: [
            '依照机位图的透视、布景和遮挡关系绘制写实分镜。',
            actors ? '从左到右为' + actors + '。' : '',
            scene.description,
          ]
            .filter(Boolean)
            .join(' '),
        },
        468 + Math.floor(i / 4) * 400,
        (i % 4) * 364,
      );
    }
    nodeIds.push(id);
    if (mode === 'movie') {
      const next = uid('film');
      const video = videoDefaults(v?.width ?? 1280, v?.height ?? 720, 120);
      add(
        {
          id: next,
          kind: 'Video',
          title: (pin?.name ?? scene.title) + ' · 图生视频',
          video: { ...video, steps: 8, mode: 'I2v' },
          prompt: '保持机位构图与人物站位，向画面主体缓慢推近。',
        },
        placed.x - origin.x + 404,
        placed.y - origin.y,
      );
      ops.push({
        type: 'addEdge',
        edge: {
          fromNodeId: id,
          toNodeId: next,
          fromChannel: 'Image',
          toChannel: 'Image',
          toPortId: 'first_frame',
        },
      });
      nodeIds.push(next);
    }
  }
  return { ops, nodeIds, updated, created: nodeIds.length - updated };
}

export function placeCameraMove(doc: CanvasDocument, scene: Stage3DScene, files: MoveFiles) {
  const { a, b } = splitAction(scene);
  const { ops, origin, add, cover } = planner(doc, scene);
  cover(scene.snapshots.at(-1)?.assetRelPath);
  const id = uid('move'),
    target = uid('redraw');
  const params = videoDefaults(files.width, files.height, files.frames);
  const title = a.name + ' → ' + b.name;
  const stage3d: Stage3DNodeParams = {
    role: 'move',
    sceneId: scene.id,
    cameraId: a.id,
    depthPath: files.depthPath,
  };
  const location = add(
    {
      id,
      kind: 'Video',
      title: '运镜白模 · ' + title,
      prompt: '片场运镜参考',
      outputPath: files.videoPath,
      stage3d,
      video: { ...params, nativeAudio: false },
    },
    468,
    0,
  );
  add(
    {
      id: target,
      kind: 'Video',
      title: '运镜重绘 · ' + title,
      prompt: [scene.description, '沿深度引导的相机路径拍摄，保持角色站位和景物遮挡，白模换成真实材质。']
        .filter(Boolean)
        .join(' '),
      video: { ...params, motion: { kind: 'depth', path: files.depthPath, strength: 1 } },
    },
    location.x - origin.x + 414,
    location.y - origin.y,
  );
  ops.push({
    type: 'addEdge',
    edge: {
      fromNodeId: id,
      toNodeId: target,
      fromChannel: 'Video',
      toChannel: 'Video',
      toPortId: 'stage_depth',
    },
  });
  return { ops, nodeIds: [id, target], created: 2, updated: 0 };
}

/** A performance proof is a reference, never an instruction to run a video job. */
export function placePerformance(
  doc: CanvasDocument,
  scene: Stage3DScene,
  files: MoveFiles,
  acting: PlayCapture,
) {
  const { ops, add, cover } = planner(doc, scene);
  cover(scene.snapshots.at(-1)?.assetRelPath);
  const id = uid('play');
  const label = acting.guides
    ? '骨骼检查'
    : acting.view === 'cut'
      ? '表演分镜'
      : acting.view === 'stage'
        ? '固定全景'
        : '自由视角';
  add(
    {
      id,
      kind: 'Video',
      title: label + ' · ' + scene.title,
      prompt: '三维表演预演参考，24 fps',
      outputPath: files.videoPath,
      stage3d: { role: 'move', sceneId: scene.id, performanceId: acting.id, depthPath: files.depthPath },
      video: { ...videoDefaults(files.width, files.height, files.frames), nativeAudio: false },
    },
    468,
    0,
  );
  return { ops, nodeIds: [id], created: 1, updated: 0 };
}

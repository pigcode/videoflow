import { dialogueScene, type Stage3DScene } from '@shared/staging';
import { directScript, isPaperwork } from '@shared/acting/score';
import { uid, nearestRatio, starterStage, stageFromText } from '@shared/stage-tools';
import { positionForNewNode } from '@shared/continuity';
import { type StudioStore, resolveAssetAbsPath } from '../studio/store';
import { loadStage3DScene } from '../stage3d/service';
import { scriptText } from './writing';

export async function prepareStage(
  store: StudioStore,
  options: { seriesId: string; episodeId: string; canvasId: string; nodeId: string; seconds?: number },
) {
  const { seriesId: s, episodeId: e, canvasId: c } = options;
  const doc = await store.getCanvas(s, e, c),
    node = doc.nodes.find((n) => n.id === options.nodeId);
  const text = scriptText(node);
  if (!text || !node) throw Error('请先选择本集的剧本或文本节点');
  if (text.length > 18000) throw Error('请按场拆分剧本后再排演');
  const { entities } = await store.getSeriesDetail(s);
  const mentioned = entities
    .filter((v) => v.kind === 'Character' && text.includes(v.name))
    .sort((a, b) => text.indexOf(a.name) - text.indexOf(b.name));
  const actors = mentioned.map((a) => ({ id: a.id, name: a.name }));
  for (const match of text.matchAll(
    /(?:^|[\n。！？）])\s*([\u4e00-\u9fffA-Za-z0-9·]{1,10})\s*[:：]\s*[「“‘"]/g,
  )) {
    if (!actors.find((a) => a.name === match[1])) actors.push({ id: '', name: match[1] });
  }
  const cast = actors.length ? actors : entities.filter((a) => a.kind === 'Character').slice(0, 2);
  const ep = await store.getEpisode(s, e);
  const id = uid('take');
  const paper = isPaperwork(text);
  const old = doc.nodes.filter((n) => n.kind === 'Stage3D' && n.stage3d?.sceneId && !n.stage3d.snapshotId);
  let base: Stage3DScene | undefined;
  for (const candidate of old.slice().reverse()) {
    const room = await loadStage3DScene(
      resolveAssetAbsPath(store.requireSeriesRoot(s), 'episodes/' + e),
      candidate.stage3d!.sceneId,
    );
    const visible = room.actors.filter((a) => !a.hidden && a.kind === 'character');
    if (!visible.length || !cast.every((person) => visible.some((a) => a.name === person.name))) continue;
    if (paper && (!room.actors.some((p) => p.id === 'paper') || !room.actors.some((p) => p.id === 'desk')))
      continue;
    if (!paper && /走|迈|跑/.test(text) && visible.every((a) => a.pose === 'seated')) continue;
    base = room;
    break;
  }
  const players = cast.map((a) => ({ id: a.id || undefined, name: a.name }));
  if (!base) {
    if (paper) {
      const names = [cast[0]?.name || '甲', cast[1]?.name || '乙'];
      base = dialogueScene(
        id,
        names,
        cast.slice(0, 2).map((a) => a.id || null),
      );
    } else
      base = stageFromText(
        starterStage(id, nearestRatio(ep.master.width, ep.master.height), players),
        text,
        players,
      );
  }
  const scene: Stage3DScene = {
    ...base,
    id,
    title: node.title.slice(0, 68) + ' · 排演',
    snapshots: [],
    description: text.slice(0, 4000),
  };
  const score = directScript(scene, text, { seconds: options.seconds || base.performance?.seconds || 16 });
  // A revision must not silently read the previous take's recording.
  if (base.performance?.script.trim() === text.trim()) score.dialogue = base.performance.dialogue;
  scene.performance = score;
  const next = uid('perform');
  const position = positionForNewNode(doc, { x: node.position.x + 422, y: node.position.y }, 410, 426);
  await store.mutateCanvas(
    s,
    e,
    doc.revision,
    [
      {
        type: 'addNode',
        node: {
          id: next,
          kind: 'Stage3D',
          title: scene.title,
          position,
          stage3d: {
            role: 'desk',
            sceneId: id,
            cameraId: scene.activeCameraId,
            cameras: scene.cameras?.length,
            cast: scene.actors.filter((a) => a.kind === 'character' && !a.hidden).length,
          },
        },
      },
      {
        type: 'addEdge',
        edge: { fromNodeId: node.id, toNodeId: next, fromChannel: 'Text', toChannel: 'Text' },
      },
    ],
    c,
    scene,
  );
  return { nodeId: next, sceneId: id };
}

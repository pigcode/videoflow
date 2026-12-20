import {matchCharacters,identityMode,findCharacter} from '@shared/identity';
import { z } from 'zod';
import type { DirectorRuntime } from './runtime';
import { type Route, writerOnly } from '@shared/director-choice';
import { cueSchema, localCastSchema, cutSchema } from '@shared/acting/types';
import { parseObject } from '@shared/space/types';
import { dialogueScene, type Stage3DScene } from '@shared/staging';
import { directScript, isPaperwork } from '@shared/acting/score';
import { uid, nearestRatio, starterStage, stageFromText } from '@shared/stage-tools';
import { positionForNewNode } from '@shared/continuity';
import { type StudioStore, resolveAssetAbsPath } from '../studio/store';
import { loadStage3DScene } from '../stage3d/service';
import { scriptText } from './writing';

export async function agentPlay(
  director: DirectorRuntime,
  route: Route,
  scene: Stage3DScene,
  text: string,
  seconds: number,
  signal: AbortSignal,
) {
  if (scene.space) throw Error('请按固定工位重新排演');
  const paper = isPaperwork(text);
  let score;
  const data = scene.actors
    .filter((a) => !a.hidden && (a.kind === 'character' || a.tracked))
    .map(({ id, name, kind, pose, pos }) => ({ id, name, kind, pose, pos }));
  const names = scene.cameras?.map((c) => ({ id: c.id, name: c.name })) ?? [];
  const ask = [
    '你是现场导演，请把以下剧本安排为可以直接执行的表演。禁止增加演员或移动固定物体。仅返回严格 JSON，不写分析。',
    '剧本 ' + text,
    '演员和道具 ' + JSON.stringify(data),
    '时长 ' + seconds + ' 秒。可用机位 ' + JSON.stringify(names),
    paper
      ? '隔桌签字和文件交接。判定签字方、接收方和动作手，姓名须使用上方角色原名，document 写标题，交接细节由引擎按握笔和接触约束完成。只输出 {"writer":"角色名","receiver":"角色名","document":"标题","sign":"right","pass":"right","receive":"right","file":"right"}。手只可填 left 或 right。'
      : '输出 {"actions":[{"actorId":"已有角色id","kind":"gaze","targetId":"另一个演员id","start":0,"duration":0.5}],"cuts":[]}。每条都写起点与秒数。kind 可用 move、gaze、lean、nod、point、relax、speak。视线和指向用 targetId，手势用 hand 为 left 或 right，走位用 to:[x,0,z] 公尺。不要安排坐姿角色行走。禁止超时或把同一人的两个移动重叠。cuts 可在明确需要时使用已有机位的 {start,cameraId}。',
  ].join('\n');
  const res = await director.focused(route, ask, [], signal);
  const json = parseObject(res.answer);
  if (paper) {
    const decision = localCastSchema.parse(json);
    score = directScript(scene, text, { seconds, decision, origin: 'assistant' });
  } else {
    const intent = z
      .object({ actions: z.array(cueSchema).min(1).max(192), cuts: z.array(cutSchema).max(24).default([]) })
      .parse(json);
    score = directScript(scene, text, { seconds, ...intent, origin: 'assistant' });
  }
  score.proposal = {
    raw: res.answer.slice(0, 8192),
    model: (res.agent + ' · ' + res.model).slice(0, 250),
    notes: ['本机 Agent 编排，已校验角色、动作和时长。'],
  };
  signal.throwIfAborted();
  return score;
}

export async function prepareStage(
  store: StudioStore,
  options: {
    seriesId: string;
    episodeId: string;
    canvasId: string;
    nodeId: string;
    seconds?: number;
    route?: Route;
  },
  director?: DirectorRuntime,
  signal: AbortSignal = new AbortController().signal,
) {
  const { seriesId: s, episodeId: e, canvasId: c } = options;
  const doc = await store.getCanvas(s, e, c),
    node = doc.nodes.find((n) => n.id === options.nodeId);
  const text = scriptText(node);
  if (!text || !node) throw Error('请先选择本集的剧本或文本节点');
  if (text.length > 18000) throw Error('请按场拆分剧本后再排演');
  const { entities } = await store.getSeriesDetail(s);
  const onScreen=entities.filter(x=>x.kind==='Character'&&identityMode(x)!=='voice');
  const detected=matchCharacters(text,entities);
  const mentioned=detected.filter(a=>!a.voiceOnly).map(a=>a.entity);
  const actors = mentioned.map((a) => ({ id: a.id, name: a.name }));
  for (const match of text.matchAll(
    /(?:^|[\n。！？）])\s*([\u4e00-\u9fffA-Za-z0-9·]{1,10})\s*[:：]\s*[「“‘"]/g,
  )) {
    if (!findCharacter(entities,match[1])&&!actors.find((a) => a.name === match[1])) actors.push({ id: '', name: match[1] });
  }
  if(!actors.length&&detected.length)throw Error('剧本只标出了画外音，请指定出镜演员或改用空镜。');
  const cast = actors.length ? actors : onScreen.slice(0, 2);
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
    if (room.space) continue;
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
  const seconds = options.seconds || base.performance?.seconds || 16;
  const route = options.route;
  const runner =
    route && director?.listInstances().find((a) => a.instanceId === route.instanceId && a.enabled);
  if (route && (!director || !runner)) throw Error('选中的导演不可用，请重新选择');
  let score;
  if (director && route && runner && !writerOnly(runner.adapterId)) {
    score = await agentPlay(director, route, scene, text, seconds, signal);
  } else score = directScript(scene, text, { seconds });
  signal.throwIfAborted();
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

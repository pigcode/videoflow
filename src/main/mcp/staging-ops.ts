import {identityMode,findCharacter} from '@shared/identity';
import {visitSchema} from '@shared/space/types';
import {stageForFloor,spaceTake,auditWalk} from '@shared/space/take';
import {readFloor,verifyBinding} from '../space/library';
import { join } from 'node:path';
import { loadStage3DScene } from '../stage3d/service';
import { directScript, validatePerformance } from '@shared/acting/score';
import { cueSchema, cutSchema } from '@shared/acting/types';
import { z } from 'zod';
import { stageFromText, starterStage, nearestRatio } from '@shared/stage-tools';
import { captureForNode, imageDraft, positionForNewNode, shotWithStage } from '@shared/continuity';
import { uuidv7 } from '@shared/ids';
import { beatSchema, dialogueScene, type Stage3DScene } from '@shared/staging';
import type { CanvasMutationOp } from '@shared/studio-types';
import type { StudioStore } from '../studio/store';
import type { TurnBinding } from './server';

const id = z.string().trim().min(1).max(256);
export const stagingOperations = [
  'spaceStage',
  'dialogueStage',
  'buildStage',
  'stageShot',
  'draftFrame',
  'directPerformance',
] as const;
const operation = z.discriminatedUnion('type', [
  z.object({type:z.literal('spaceStage'),spaceId:id,version:z.number().int().positive(),seconds:z.number().min(7).max(90).optional(),
    visit:visitSchema.optional(),script:z.string().min(1).max(16000).optional(),scriptNodeId:id.optional()}).strict(),
  z
    .object({
      type: z.literal('directPerformance'),
      stageNodeId: id,
      title: id.optional(),
      script: z.string().min(1).max(18000).optional(),
      scriptNodeId: id.optional(),
      seconds: z.number().min(1).max(120).optional(),
      actions: z.array(cueSchema.strict()).min(1).max(512).optional(),
      cuts: z.array(cutSchema.strict()).max(128).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('buildStage'),
      title: id.optional(),
      prompt: z.string().trim().min(1).max(4000),
      names: z.array(id).min(1).max(3).optional(),
    })
    .strict(),
  z.object({ type: z.literal('dialogueStage'), title: id.optional(), names: z.tuple([id, id]) }).strict(),
  z
    .object({
      type: z.literal('stageShot'),
      stageNodeId: id,
      nodeId: id.optional(),
      title: id.optional(),
      prompt: z.string().optional(),
      dialogue: z.string().optional(),
      entry: z.enum(['cut', 'insert', 'reset', 'continuous']).optional(),
      beats: z.array(beatSchema).min(1).max(100).optional(),
    })
    .strict(),
  z.object({ type: z.literal('draftFrame'), nodeId: id }).strict(),
]);
export async function readDirection(store: StudioStore, binding: TurnBinding, id: string) {
  const scene = await loadStage3DScene(
    join(store.requireSeriesRoot(binding.seriesId), 'episodes', binding.episodeId),
    id,
  );
  return {
    title: scene.title,
    ...(scene.space&&{lockedSpace:{id:scene.space.floor.id,version:scene.space.floor.version,signature:scene.space.floor.signature,
      seats:scene.space.floor.seats.map(({id,owner,x,z,yaw})=>({id,owner,x,z,yaw})),arrival:scene.space.visit,trajectory:scene.space.route,
      check:scene.performance?auditWalk(scene,scene.performance):undefined}}),
    cast: scene.actors
      .filter((a) => a.kind === 'character' && !a.hidden)
      .map(({ id, name, pos, rot, pose, rig }) => ({
        id,
        name,
        pos,
        yaw: rot[1],
        pose,
        rig: rig?.mode ?? 'builtin',
      })),
    props: scene.actors
      .filter((a) => a.kind === 'prop' && !a.hidden)
      .map(({ id, name, pos }) => ({ id, name, pos })),
    cameras: scene.cameras?.map(({ id, name }) => ({ id, name })),
    performance: scene.performance && {
      id: scene.performance.id,
      seconds: scene.performance.seconds,
      actions: scene.performance.actions,
      cuts: scene.performance.cuts,
      issues: validatePerformance(scene, scene.performance),
    },
  };
}
interface Proposed {
  ops: CanvasMutationOp[];
  newScene?: Stage3DScene;
  result: Record<string, string>;
}
export async function proposeStaging(
  raw: unknown,
  store: StudioStore,
  binding: TurnBinding,
): Promise<Proposed | null> {
  if (!Array.isArray(raw) || !raw.some((op) => stagingOperations.includes(op?.type))) return null;
  if (raw.length !== 1) throw new Error('请单独提交片场操作，再使用返回的 revision');
  const parsed = operation.safeParse(raw[0]);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`ops[0].${issue.path.join('.')} 无效，${issue.message}`);
  }
  const op = parsed.data;
  const { seriesId: s, episodeId: e, canvasId: c } = binding;
  const canvas = await store.getCanvas(s, e, c);
  if(op.type==='spaceStage'){
    const f=await readFloor(store.requireSeriesRoot(s),op.spaceId,op.version);
    const origin=op.scriptNodeId?canvas.nodes.find(n=>n.id===op.scriptNodeId&&['Text','Script'].includes(n.kind)):undefined;
    if(op.scriptNodeId&&!origin)throw Error('源稿不存在');
    const script=(origin?.textContent||origin?.prompt||op.script||'').trim();
    if(op.visit&&!script)throw Error('排演需要提供剧本');
    const sceneId='take-'+uuidv7();
    const scene=op.visit?spaceTake(f,op.visit,script,op.seconds??12,sceneId,'play-'+uuidv7(),'AI 导演','对话模型'):stageForFloor(f,sceneId);
    verifyBinding(scene);
    if(scene.performance){
      const issues=validatePerformance(scene,scene.performance);
      if(issues.length)throw Error(issues.join('，'));
    }
    const nodeId='stage-'+uuidv7().slice(-12);
    const ops:CanvasMutationOp[]=[{type:'addNode',node:{kind:'Stage3D',id:nodeId,title:scene.title,position:positionForNewNode(canvas,{x:416,y:90},430,426),
      stage3d:{role:'desk',sceneId,cameraId:scene.activeCameraId,cameras:scene.cameras?.length,cast:scene.actors.filter(a=>a.kind==='character').length,setLabel:'工位锁定 · V'+f.version}}}];
    if(origin)ops.push({type:'addEdge',edge:{fromNodeId:origin.id,toNodeId:nodeId,fromChannel:'Text',toChannel:'Text'}});
    return {newScene:scene,ops,result:{stageNodeId:nodeId,sceneId}};
  }
  if (op.type === 'dialogueStage' || op.type === 'buildStage') {
    const { entities } = await store.getSeriesDetail(s);
    const names =
      op.names ??
      entities
        .filter((n) => n.kind === 'Character'&&identityMode(n)!=='voice')
        .slice(0, 3)
        .map((n) => n.name);
    const roles = names.map((name) => {
      const role=findCharacter(entities,name);
      if(role&&identityMode(role)==='voice')throw Error(name+' 仅作画外音，不能添加为出镜演员');
      return role;
    });
    if (new Set(names.map((n, i) => roles[i]?.id ?? n)).size !== names.length)
      throw new Error('请指定不同的角色');
    const cast = names.map((n, i) => ({ name: roles[i]?.name ?? n, id: roles[i]?.id }));
    const ep = await store.getEpisode(s, e);
    const scene =
      op.type === 'dialogueStage'
        ? dialogueScene(
            'dialogue-' + uuidv7().slice(-12),
            cast.map((p) => p.name),
            cast.map((p) => p.id ?? null),
          )
        : stageFromText(
            starterStage('set-' + uuidv7().slice(-12), nearestRatio(ep.master.width, ep.master.height), cast),
            op.prompt + (names.length === 3 && !/三人|3人|单人|两人/.test(op.prompt) ? ' 三人' : ''),
            cast,
          );
    if (op.title) scene.title = op.title;
    const id = 'stage-' + uuidv7().slice(-10);
    return {
      newScene: scene,
      ops: [
        {
          type: 'addNode',
          node: {
            id,
            title: scene.title,
            kind: 'Stage3D',
            position: positionForNewNode(canvas, { x: 96, y: 96 }),
            stage3d: {
              role: 'desk',
              sceneId: scene.id,
              cameraId: scene.activeCameraId,
              cameras: scene.cameras?.length,
              cast: scene.actors.filter((n) => n.kind === 'character').length,
              setLabel: scene.actors.find((n) => n.kind === 'prop')?.name,
            },
          },
        },
      ],
      result: {
        sceneId: scene.id,
        stageNodeId: id,
        next: '在 3D 场景中核对站位，拍摄所需机位，随后用 stageShot 排镜',
      },
    };
  }
  if (op.type === 'directPerformance') {
    const parent = canvas.nodes.find(
      (n) => n.kind === 'Stage3D' && n.id === op.stageNodeId && n.stage3d?.sceneId && !n.stage3d.snapshotId,
    );
    if (!parent?.stage3d) throw new Error('请选当前画布内的 3D 片场入口');
    const input = op.scriptNodeId
      ? canvas.nodes.find((n) => ['Text', 'Script', 'Director'].includes(n.kind) && n.id === op.scriptNodeId)
      : undefined;
    if (op.scriptNodeId && !input) throw new Error('当前画布没有指定的剧本节点');
    const script = (op.script ?? input?.textContent ?? input?.prompt ?? '').trim();
    if (!script) throw new Error('请传入 script 或有内容的 scriptNodeId');
    const source = await loadStage3DScene(
      join(store.requireSeriesRoot(s), 'episodes', e),
      parent.stage3d.sceneId,
    );
    if(source.space&&!op.actions)throw Error('固定空间请通过 spaceStage 的 visit 编排，避免重新生成工位。');
    const score = directScript(source, script, {
      actions: op.actions,
      seconds: op.seconds,
      cuts: op.cuts,
      origin: op.actions ? 'assistant' : 'rules',
    });
    const scene = {
      ...source,
      id: 'acting-' + uuidv7().slice(-12),
      title: op.title ?? source.title + ' · 表演',
      snapshots: [],
      performance: score,
    };
    const nodeId = 'play-' + uuidv7().slice(-12);
    const stage3d = {
      role: 'desk' as const,
      sceneId: scene.id,
      cameraId: scene.activeCameraId,
      cameras: scene.cameras?.length,
      cast: scene.actors.filter((a) => a.kind === 'character' && !a.hidden).length,
      setLabel: '表演预演 · ' + score.seconds + ' 秒',
    };
    const ops: CanvasMutationOp[] = [
      {
        type: 'addNode',
        node: {
          id: nodeId,
          kind: 'Stage3D',
          stage3d,
          title: scene.title,
          position: positionForNewNode(canvas, { x: parent.position.x + 454, y: parent.position.y }),
        },
      },
    ];
    return {
      newScene: scene,
      ops,
      result: {
        sceneId: scene.id,
        stageNodeId: nodeId,
        performanceId: score.id,
        next: '在新片场打开「表演预演」检查动作、骨骼和视线。已保留原片场。',
      },
    };
  }
  const shot = canvas.nodes.find((n) => n.kind === 'Video' && n.id === op.nodeId);
  if (op.nodeId && !shot) throw new Error('当前画布找不到指定视频镜头');
  if (op.type === 'draftFrame') {
    if (!shot) throw new Error('缺少视频镜头');
    const draft = imageDraft(canvas, shot);
    return {
      ops: draft.ops,
      result: {
        imageNodeId: draft.id,
        shotNodeId: shot.id,
        next: '定帧草稿已连到片场快照。出图后由用户在场记中选择和确认',
      },
    };
  }
  const view = canvas.nodes.find((n) => n.id === op.stageNodeId && !!captureForNode(n));
  if (!view) throw new Error('当前画布找不到该机位，请先拍摄片场快照');
  const { ops, nodeId } = shotWithStage(canvas, view, await store.getEpisode(s, e), shot);
  const change = ops[0];
  const node =
    change.type === 'addNode' ? change.node : change.type === 'updateNode' ? change.patch : undefined;
  const plan = node?.shotMeta?.blocking;
  if (!plan || !node?.shotMeta) throw new Error('创建分镜失败');
  if (op.title) node.title = op.title;
  if (op.prompt !== undefined) node.prompt = op.prompt;
  if (op.dialogue !== undefined) node.shotMeta.dialogue = op.dialogue;
  if (op.entry) plan.entry = op.entry;
  if (op.beats) plan.beats = op.beats;
  return { ops, result: { shotNodeId: nodeId, next: '请在场记核对调度和写实关键帧，确认后才能生成视频' } };
}

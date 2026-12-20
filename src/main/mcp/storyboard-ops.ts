import { stagingOperations } from './staging-ops';
import {castSchema} from '@shared/identity';
import { z } from 'zod';
import { BRIDGE_LENGTHS } from '@shared/shot-bridge';
import type { CanvasMutationOp } from '@shared/studio-types';

const id = z.string().min(1);
const channel = z.enum(['Image', 'Audio', 'Text', 'Video']);
const kinds = [
  'Text',
  'Script',
  'Director',
  'Image',
  'Video',
  'Audio',
  'Editor',
  'Stage3D',
  'ColabPlugin',
  'Frame',
] as const;
const modes = ['T2v', 'Ref2va', 'Fl2va', 'I2v', 'Extend', 'Lipsync'] as const;
const video = z
  .object({
    mode: z.enum(modes),
    fps: z.number().positive(),
    lengthFrames: z.number().int().positive(),
    steps: z.number().int().positive(),
    seed: z.number().int().nonnegative(),
    nativeAudio: z.boolean(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    providerId: id.nullable(),
    modelId: id.nullable(),
    refImages: z.array(id),
    refAudios: z.array(id),
  })
  .partial()
  .passthrough();
const patch = z
  .object({
    prompt: z.string(),
    title: id,
    textContent: z.string(),
    characterCast:castSchema.nullable(),
    position: z.object({ x: z.number(), y: z.number() }),
    video,
    shotMeta: z
      .object({
        subtitles: z
          .array(
            z
              .object({ startSec: z.number().nonnegative(), endSec: z.number().positive(), text: z.string() })
              .passthrough(),
          )
          .optional(),
      })
      .passthrough(),
  })
  .partial()
  .passthrough();
const edge = z
  .object({
    fromNodeId: id,
    toNodeId: id,
    fromChannel: channel,
    toChannel: channel,
    toPortId: z.enum(['first_frame', 'last_frame']).optional(),
  })
  .passthrough();
const supported: Record<CanvasMutationOp['type'], z.ZodType> = {
  addNode: z.object({ node: patch.extend({ kind: z.enum(kinds), title: id, id: id.optional() }) }),
  updateNode: z.object({ nodeId: id, patch }),
  deleteNode: z.object({ nodeId: id }),
  addEdge: z.object({ edge }),
  deleteEdge: z.object({ edgeId: id }),
  reorderStoryboard: z.object({ nodeIds: z.array(id) }),
  setDialogueTrack: z.object({ path: z.string().min(1).max(512).nullable() }),
  setConsistencyLock: z.object({ lock: z.object({ entityIds: z.array(id) }).nullable() }),
  selectTake: z.object({ nodeId: id, takeId: id }),
  updateTakeTags: z.object({ nodeId: id, takeId: id, tags: z.array(id) }),
  groupNodes: z.object({ nodeIds: z.array(id) }),
  ungroupNodes: z.object({ groupId: id }),
  duplicateAsAbBranch: z.object({ nodeId: id }),
};

const bridgeOp = z
  .object({
    type: z.literal('bridgeShots'),
    nodeId: id,
    prompt: z.string().trim().min(1).optional(),
    lengthFrames: z
      .number()
      .refine((n) => BRIDGE_LENGTHS.some((length) => length === n))
      .default(39),
    keepDuration: z.boolean().default(true),
  })
  .strict();

export function parseBridgeOp(raw: unknown) {
  if (!Array.isArray(raw) || !raw.some((op) => op?.type === 'bridgeShots')) return null;
  if (raw.length !== 1) throw new Error('bridgeShots 请单独提交，以便按当前剪辑点抽帧');
  const result = bridgeOp.safeParse(raw[0]);
  if (!result.success) {
    const issue = result.error.issues[0];
    throw new Error(`ops[0].${issue.path.join('.')} 无效，${issue.message}`);
  }
  return result.data;
}

export const editOpsSchema = {
  type: 'array',
  minItems: 1,
  description:
    '依次执行。新增镜头使用 type=addNode，node.kind=Video，提示词在 node.prompt，参数在 node.video。合成输出使用 Editor，用 addEdge 逐个连接。修改使用 updateNode + nodeId + patch，按 nodeIds 重排。单独提交 bridgeShots 在 nodeId 与下一镜之间补首尾帧镜头，prompt 写运动描述，keepDuration 默认保持总时长。片场操作单独提交。directPerformance 用 stageNodeId 与 script 或 scriptNodeId 排演，actions 可传计时动作，省略时按文本编排。dialogueStage 用 names 指定两名角色建片场。buildStage 用 prompt 搭景，可含 1–3 名演员 names。stageShot 用 stageNodeId 绑定已拍快照，省略 nodeId 新建镜头，beats 写调度。draftFrame 用 nodeId 连线定帧草稿。场记确认后才可 studio_run。',
  items: {
    type: 'object',
    required: ['type'],
    properties: {
      type: { type: 'string', enum: [...Object.keys(supported), 'bridgeShots', ...stagingOperations] },
      lengthFrames: { type: 'integer', enum: BRIDGE_LENGTHS },
      keepDuration: { type: 'boolean' },
      path: {
        type: ['string', 'null'],
        description: 'setDialogueTrack 使用系列内音频相对路径，从零秒替换当前画布的镜头原声。传 null 恢复各镜原声。',
      },
      title: { type: 'string' },
      stageNodeId: { type: 'string' },
      spaceId:{type:'string'},version:{type:'integer'},visit:{type:'object',description:'from,to,approach,leave,arrive,reverse,speaker,visitorLine,hostLine,gesture,note'},
      script:{type:'string'},scriptNodeId:{type:'string'},seconds:{type:'number'},
      actions:{type:'array',items:{type:'object',description:'actorId,kind,start,duration(秒)，可选to:[x,y,z],hand:left/right,targetId,value(度),yaw(弧度)。kind=move/rise/sit/pivot/gaze/lean/nod/point/reach/relax/speak/pick/sign/put/pass/receive/file/close'}},
      cuts:{type:'array',items:{type:'object',description:'start,cameraId'}},
      names: { type: 'array', items: { type: 'string' } },
      entry: { type: 'string', enum: ['cut', 'insert', 'reset', 'continuous'] },
      dialogue: { type: 'string' },
      beats: {
        type: 'array',
        items: {
          type: 'object',
          description:
            'startSec 从0起递增、speakerId 或 null、looks 按演员ID指向目标ID、action 字符串，可选 listenerId 和 gesture{actorId,hand,verb,targetId}',
        },
      },
      prompt: { type: 'string' },
      node: {
        type: 'object',
        required: ['kind', 'title'],
        properties: {
          id: { type: 'string' },
          kind: { type: 'string', enum: kinds },
          title: { type: 'string' },
          prompt: { type: 'string' },
          characterCast:{type:'array',items:{type:'object',description:'entityId, use=face(出镜)/voice(画外音)/both(出镜说话)'}},
          position: { type: 'object', properties: { x: { type: 'number' }, y: { type: 'number' } } },
          video: {
            type: 'object',
            properties: {
              mode: { type: 'string', enum: modes },
              width: { type: 'integer' },
              height: { type: 'integer' },
              lengthFrames: { type: 'integer' },
              fps: { type: 'number' },
              steps: { type: 'integer' },
              nativeAudio: { type: 'boolean' },
              seed: { type: 'integer' },
              modelId: { type: 'string' },
              providerId: { type: 'string' },
            },
          },
          shotMeta: {
            type: 'object',
            description:
              'dialogue、subtitles[{startSec,endSec,text}]、trimStartSec、trimEndSec、speed、transition',
          },
        },
      },
      nodeId: { type: 'string' },
      nodeIds: { type: 'array', items: { type: 'string' } },
      patch: { type: 'object' },
      edge: {
        type: 'object',
        required: ['fromNodeId', 'fromChannel', 'toNodeId', 'toChannel'],
        properties: {
          fromNodeId: { type: 'string' },
          toNodeId: { type: 'string' },
          fromChannel: { type: 'string', enum: channel.options },
          toChannel: { type: 'string', enum: channel.options },
          toPortId: { type: 'string', enum: ['first_frame', 'last_frame'] },
        },
      },
      edgeId: { type: 'string' },
      takeId: { type: 'string' },
    },
  },
};

export function parseEditOps(raw: unknown): CanvasMutationOp[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('ops 需要至少一个有效操作');
  for (const [index, item] of raw.entries()) {
    const type = item?.type;
    if (typeof type !== 'string' || !Object.hasOwn(supported, type)) {
      throw new Error(
        `ops[${index}].type 无效，使用 {"type":"addNode","node":{"id":"s1","kind":"Video","title":"镜头","prompt":"...","video":{"mode":"T2v","lengthFrames":120,"fps":24}}}`,
      );
    }
    const data = type === 'updateNode' ? item.patch : type === 'addNode' ? item.node : null;
    if (
      data &&
      (data.review !== undefined ||
        data.shotMeta?.blocking !== undefined ||
        data.shotMeta === null ||
        data.stage3d?.view !== undefined ||
        (type === 'updateNode' && data.stage3d !== undefined))
    )
      throw new Error('机位请用 stageShot，审核与解除绑定需要用户在场记中操作');
    const checked = supported[type as CanvasMutationOp['type']].safeParse(item);
    if (!checked.success) {
      const issue = checked.error.issues[0];
      throw new Error(`ops[${index}].${issue.path.join('.')} 无效，${issue.message}`);
    }
  }
  return raw as CanvasMutationOp[];
}

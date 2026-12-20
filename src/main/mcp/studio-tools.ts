import type {
  FfmpegStatus,
  MediaProbeInfo,
  SpendApprovalRequest,
  SubtitleMode,
} from '@shared/studio-types';
import { setTimeout as delay } from 'node:timers/promises';
import { attachImage } from '@shared/frames';
import { assessShot } from '../continuity/gate';
import { proposeStaging,readDirection } from './staging-ops';
import { prepareShotBridge } from '../media/shot-bridge';
import { editOpsSchema, parseBridgeOp, parseEditOps } from './storyboard-ops';
import { storyboardOrder } from '@shared/storyboard';
import { orderCanvasId } from '@shared/studio-types';
import { uuidv7 } from '@shared/ids';
import type { VideoFlowDb } from '../db';
import { extractAudioClip, extractFrame, frameFileName, probeMedia, type SubtitlePngRenderer } from '../media/ffmpeg';
import { exportEpisodeMedia } from '../media/episode-export';
import {writerOnly,type Route} from '@shared/director-choice';
import {spaceLibrary} from '../space/library';
import { exportBatchPackage, importBatchOutputs } from '../orders/batch';
import type { OrderManager } from '../orders/manager';
import type { ProviderRegistry } from '../providers/registry';
import { resolveAssetAbsPath, type StudioStore } from '../studio/store';
import type { LocalMcpServer, TurnBinding } from './server';

export interface StudioToolsDeps {
  db: VideoFlowDb;
  store: StudioStore;
  providers: ProviderRegistry;
  orders: OrderManager;
  getFfmpegStatus: () => Promise<FfmpegStatus>;
  getAdaptersCount: () => Promise<number>;
  getSubtitleRenderer: () => SubtitlePngRenderer | undefined;
  requestSpendApproval: (req: SpendApprovalRequest) => Promise<{ approved: boolean; reason?: string }>;
  getTurnSpend: (bindingKey: string) => { cu: number; usd: number };
  addTurnSpend: (bindingKey: string, cu: number, usd: number) => void;
  getRunIdForBinding?: (binding: TurnBinding) => string;
  offerImage?:(binding:TurnBinding,request:{nodeId:string;route:Route;sources:string[];agent:string})=>void;
  onMutated?: (seriesId: string, episodeId: string, kind: 'canvas' | 'entities') => void;
}

function assertSeriesScope(args: Record<string, unknown>, binding: TurnBinding): void {
  if (args.canvasId !== undefined && args.canvasId !== binding.canvasId) {
    throw new Error('TurnGuard 拒绝跨画布操作');
  }
  if (
    typeof args.seriesId === 'string' &&
    args.seriesId.trim() !== '' &&
    args.seriesId !== binding.seriesId
  ) {
    throw new Error(`TurnGuard 拒绝越权访问系列：当前绑定 ${binding.seriesId}，请求 ${args.seriesId}`);
  }
  if (
    typeof args.episodeId === 'string' &&
    args.episodeId.trim() !== '' &&
    args.episodeId !== binding.episodeId
  ) {
    throw new Error(`TurnGuard 拒绝越权切换单集：当前绑定 ${binding.episodeId}，请求 ${args.episodeId}`);
  }
}

export function bindingKey(binding: TurnBinding): string {
  return binding.runId ?? `${binding.seriesId}:${binding.episodeId}:${binding.canvasId}`;
}

export function registerStudioTools(server: LocalMcpServer, deps: StudioToolsDeps): void {
  const { db, store, providers, orders } = deps;

  // 1. studio_doctor
  server.registerTool({
    name: 'studio_doctor',
    description: '检查提供方连通性、ComfyUI池、FFmpeg与当前绑定剧集',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    handler: async (_args, binding) => {
      const ffmpeg = await deps.getFfmpegStatus();
      const adapterCount = await deps.getAdaptersCount();
      const list = providers.listConfigs();
      return {
        ok: true,
        seriesId: binding.seriesId,
        episodeId: binding.episodeId,
        adaptersCount: adapterCount,
        providers: list.map((p) => ({
          id: p.providerId,
          kind: p.kind,
          label: p.label,
          enabled: p.enabled,
          endpoints: p.config.endpoints?.map((e) => ({
            id: e.id,
            label: e.label,
            enabled: e.enabled,
            ok: e.lastProbe?.ok ?? null,
            vramFreeBytes: e.lastProbe?.vramFreeBytes ?? null,
            runningCount: e.lastProbe?.runningCount ?? 0,
            pendingCount: e.lastProbe?.pendingCount ?? 0,
          })),
        })),
        ffmpeg: {
          source: ffmpeg.source,
          hasLibass: ffmpeg.hasLibass,
          preferredEncoder: ffmpeg.preferredEncoder,
        },
        db: db.getStatus(),
      };
    },
  });

  // 2. studio_get_context
  server.registerTool({
    name: 'studio_get_context',
    description: '读取绑定系列/单集摘要、视觉圣经、分页镜头与revision',
    inputSchema: {
      type: 'object',
      properties: {
        seriesId: { type: 'string' },
        episodeId: { type: 'string' },
        offset: { type: 'number' },
        limit: { type: 'number' },
      },
      additionalProperties: false,
    },
    handler: async (args, binding) => {
      assertSeriesScope(args, binding);
      const detail = await store.getSeriesDetail(binding.seriesId);
      const episode = await store.getEpisode(binding.seriesId, binding.episodeId);
      const canvas = await store.getCanvas(binding.seriesId, binding.episodeId, binding.canvasId);
      const offset = Math.max(0, Number(args.offset ?? 0));
      const limit = Math.max(1, Math.min(50, Number(args.limit ?? 20)));
      const nodeMap = new Map(canvas.nodes.map((n) => [n.id, n]));
      const orderedShots = storyboardOrder(episode, canvas)
        .map((id) => nodeMap.get(id))
        .filter((n): n is NonNullable<typeof n> => Boolean(n));
      return {
        series: { id: detail.series.id, name: detail.series.name, defaults: detail.series.defaults },
        episode: { id: episode.id, title: episode.title, episodeNumber: episode.episodeNumber },
        canvasId: canvas.id,
        selectedNodeIds: binding.selectedNodeIds,
        imageAgents:db.listAgentInstances().filter(a=>a.enabled&&!writerOnly(a.adapterId)).map(a=>({providerId:'agent:'+a.instanceId,label:a.label})),
        spaces:(await spaceLibrary(store.requireSeriesRoot(binding.seriesId))).slice(0,12).map(f=>({spaceId:f.id,version:f.version,title:f.survey.title,
         locked:true,aisle:f.survey.aisle,window:f.survey.window,seats:f.seats.map(a=>[a.id,a.owner,a.x,a.z])})),
        nodes: canvas.nodes.slice(offset, offset + limit).map((n) => ({
          id: n.id,
          kind: n.kind,
          title: n.title,
          hasOutput: Boolean(n.outputPath),
          ...(n.stage3d&&{sceneId:n.stage3d.sceneId,camera:n.stage3d.view?.camera.name,
            actors:n.stage3d.view?.actors.map(({id,name,visible})=>({id,name,visible})),props:n.stage3d.view?.props.map(({id,name})=>({id,name}))}),
          inputs: canvas.edges
            .filter((edge) => edge.toNodeId === n.id)
            .map((edge) => ({
              nodeId: edge.fromNodeId,
              channel: edge.toChannel,
              port: edge.toPortId,
            })),
        })),
        totalNodes: canvas.nodes.length,
        bibleExcerpt: detail.bibleExcerpt,
        revision: canvas.revision,
        entities: detail.entities.map((e) => ({ id: e.id, kind: e.kind, name: e.name, slug: e.slug, aliases:e.aliases, fixed:e.identity?{version:e.identity.version,mode:e.identity.mode,face:!!e.identity.face,voice:!!e.identity.voice}:undefined })),
        totalShots: orderedShots.length,
        shots: orderedShots.slice(offset, offset + limit).map((n) => ({
          id: n.id,
          shotIndex: n.shotMeta?.shotIndex ?? 0,
          title: n.title,
          dialogue: n.shotMeta?.dialogue ?? '',
          mode: n.video?.mode ?? null,
          steps: n.video?.steps ?? null,
          status: n.status,
          stale: n.stale,
          takeCount: n.takes.length,
          ...(n.shotMeta?.blocking&&{camera:n.shotMeta.blocking.view.camera.name,staged:true}),
          selectedTakeId: n.selectedTakeId ?? null,
        })),
      };
    },
  });

  // 3. studio_get_node
  server.registerTool({
    name: 'studio_get_node',
    description: '读取指定镜头完整参数、Take历史与本机路径',
    inputSchema: {
      type: 'object',
      properties: {
        seriesId: { type: 'string' },
        nodeId: { type: 'string' },
      },
      required: ['nodeId'],
      additionalProperties: false,
    },
    handler: async (args, binding) => {
      assertSeriesScope(args, binding);
      const root = store.requireSeriesRoot(binding.seriesId);
      const canvas = await store.getCanvas(binding.seriesId, binding.episodeId, binding.canvasId);
      const node = canvas.nodes.find((n) => n.id === String(args.nodeId));
      if (!node) {
        throw new Error(`未找到节点：${String(args.nodeId)}`);
      }
      return {
        revision: canvas.revision,
        node,
        ...(node.kind==='Stage3D'&&node.stage3d?.sceneId&&{stage:await readDirection(store,binding,node.stage3d.sceneId)}),
        ...(node.kind === 'Video' && {
          assessment: assessShot(node, canvas, root, await store.generationContext(binding.seriesId)),
        }),
        resolvedOutputPaths: (node.outputPath ? [node.outputPath] : []).map((p) =>
          resolveAssetAbsPath(root, p),
        ),
      };
    },
  });

  // 4. studio_mutate_entity
  server.registerTool({
    name: 'studio_mutate_entity',
    description: '管理角色/场景/道具，绑定图或声线，或从Take抽帧抽音轨',
    inputSchema: {
      type: 'object',
      properties: {
        seriesId: { type: 'string' },
        action: { type: 'string', enum: ['upsert', 'delete', 'bindImage', 'extractFrame', 'extractVoice'] },
        entityId: { type: 'string' },
        kind: { type: 'string', enum: ['Character', 'Scene', 'Prop'] },
        name: { type: 'string' },
        description: { type: 'string' },
        assetPath: { type: 'string' },
        role: { type: 'string', enum: ['Primary', 'Sheet', 'Angle', 'Candidate'] },
        nodeId: { type: 'string' },
        takeId: { type: 'string' },
        timeSec: { type: 'number' },
        startSec: { type: 'number' },
        endSec: { type: 'number' },
        refText: { type: 'string' },
      },
      required: ['action'],
      additionalProperties: false,
    },
    handler: async (args, binding) => {
      assertSeriesScope(args, binding);
      const action = String(args.action);
      if (action === 'upsert') {
        const res = await store.mutateEntity(binding.seriesId, {
          type: 'upsert',
          entity: {
            id: typeof args.entityId === 'string' ? args.entityId : undefined,
            kind: (args.kind as 'Character' | 'Scene' | 'Prop') ?? 'Character',
            name: String(args.name ?? '未命名实体'),
            description: typeof args.description === 'string' ? args.description : '',
          },
        });
        deps.onMutated?.(binding.seriesId, binding.episodeId, 'entities');
        return res;
      }
      if (action === 'delete') {
        const res = await store.mutateEntity(binding.seriesId, {
          type: 'delete',
          entityId: String(args.entityId),
        });
        deps.onMutated?.(binding.seriesId, binding.episodeId, 'entities');
        return res;
      }
      if (action === 'bindImage') {
        const res = await store.mutateEntity(binding.seriesId, {
          type: 'bindImage',
          entityId: String(args.entityId),
          assetPath: String(args.assetPath),
          role: (args.role as 'Primary' | 'Sheet' | 'Angle' | 'Candidate') ?? 'Candidate',
        });
        deps.onMutated?.(binding.seriesId, binding.episodeId, 'entities');
        return res;
      }
      // extractFrame / extractVoice from Take
      const ffmpeg = await deps.getFfmpegStatus();
      if (!ffmpeg.ffmpegPath) throw new Error('未检测到可用的 FFmpeg');
      const root = store.requireSeriesRoot(binding.seriesId);
      const canvas = await store.getCanvas(binding.seriesId, binding.episodeId, binding.canvasId);
      const node = canvas.nodes.find((n) => n.id === String(args.nodeId));
      const take = node?.takes.find((t) => t.takeId === String(args.takeId));
      if (!node || !take || take.outputAssets.length === 0) {
        throw new Error('未找到指定的视频 Take');
      }
      const videoAbs = resolveAssetAbsPath(root, take.outputAssets[0]);
      if (action === 'extractFrame') {
        const rel = `library/cast/${String(args.entityId)}/${frameFileName(take.takeId, Number(args.timeSec ?? 0.5))}`;
        await extractFrame(
          ffmpeg.ffmpegPath,
          videoAbs,
          Number(args.timeSec ?? 0.5),
          resolveAssetAbsPath(root, rel),
        );
        await store.mutateEntity(binding.seriesId, {
          type: 'bindImage',
          entityId: String(args.entityId),
          assetPath: rel,
          role: (args.role as 'Primary' | 'Sheet' | 'Angle' | 'Candidate') ?? 'Angle',
        });
        deps.onMutated?.(binding.seriesId, binding.episodeId, 'entities');
        return { assetPath: rel };
      }
      if (action === 'extractVoice') {
        const start = Number(args.startSec ?? 0);
        const end = Number(args.endSec ?? start + 5);
        const rel = `library/voices/voice-${take.takeId.slice(-6)}.wav`;
        await extractAudioClip(ffmpeg.ffmpegPath, videoAbs, start, end, resolveAssetAbsPath(root, rel));
        await store.mutateEntity(binding.seriesId, {
          type: 'addVoiceAnchor',
          entityId: String(args.entityId),
          assetPath: rel,
          durationSec: Math.max(0.2, end - start),
          refText: typeof args.refText === 'string' ? args.refText : null,
          source: 'Extracted',
        });
        deps.onMutated?.(binding.seriesId, binding.episodeId, 'entities');
        return { assetPath: rel };
      }
      throw new Error(`不支持的 action：${action}`);
    },
  });

  // 5. studio_edit_storyboard
  server.registerTool({
    name: 'studio_edit_storyboard',
    description: '校验expectedRevision后批量增改删重排镜头/连线/字幕',
    inputSchema: {
      type: 'object',
      properties: {
        seriesId: { type: 'string' },
        expectedRevision: { type: 'string' },
        ops: editOpsSchema,
      },
      required: ['expectedRevision', 'ops'],
      additionalProperties: false,
    },
    handler: async (args, binding) => {
      assertSeriesScope(args, binding);
      const staging = await proposeStaging(args.ops, store, binding);
      const bridge = parseBridgeOp(args.ops);
      const expectedRevision = String(args.expectedRevision);
      const preview = bridge
        ? await prepareShotBridge(
            store,
            await deps.getFfmpegStatus(),
            {
              seriesId: binding.seriesId,
              episodeId: binding.episodeId,
              canvasId: binding.canvasId,
              nodeId: bridge.nodeId,
              lengthFrames: bridge.lengthFrames,
              keepDuration: bridge.keepDuration,
              expectedRevision,
            },
            bridge.prompt,
          )
        : null;
      if (!server.isActiveBinding(binding)) throw new Error('TurnGuard 导演运行已结束');
      const res = await store.mutateCanvas(
        binding.seriesId,
        binding.episodeId,
        expectedRevision,
        staging?.ops ?? preview?.ops ?? parseEditOps(args.ops),
        binding.canvasId,
        staging?.newScene,
      );
      deps.onMutated?.(binding.seriesId, binding.episodeId, 'canvas');
      return {
        revision: res.canvas.revision,
        shotCount: storyboardOrder(res.episode, res.canvas).length,
        staleMarkedIds: res.staleMarkedIds,
        ...staging?.result,
        ...(preview
          ? { bridgeNodeId: preview.nodeId, addedSec: preview.addedSec, durationSec: preview.durationSec }
          : {}),
      };
    },
  });

  // 6. studio_import_asset
  server.registerTool({
    name: 'studio_import_asset',
    description: '导入本机素材至选角批次、资产库或当前镜头。target=shot 时传入视频节点 nodeId',
    inputSchema: {
      type: 'object',
      properties: {
        seriesId: { type: 'string' },
        sourcePath: { type: 'string' },
        target: { type: 'string', enum: ['batch', 'scenes', 'broll', 'voices', 'cast', 'shot'] },
        nodeId: { type: 'string' },
        label: { type: 'string' },
        batchId: { type: 'string' },
        entityId: { type: 'string' },
      },
      required: ['sourcePath', 'target'],
      additionalProperties: false,
    },
    handler: async (args, binding) => {
      assertSeriesScope(args, binding);
      const target = String(args.target);
      if (target === 'batch') {
        const res = await store.importFolderToBatch(
          binding.seriesId,
          String(args.sourcePath),
          typeof args.label === 'string' ? args.label : undefined,
        );
        deps.onMutated?.(binding.seriesId, binding.episodeId, 'entities');
        return {
          batchId: res.batch.id,
          itemCount: res.batch.items.length,
          importedEntities: res.importedEntities.map((e) => ({ id: e.id, name: e.name })),
        };
      }
      if (target === 'shot') {
        const { seriesId, episodeId, canvasId } = binding;
        const canvas = await store.getCanvas(seriesId, episodeId, canvasId);
        const node = canvas.nodes.find((n) => n.id === args.nodeId && n.kind === 'Video');
        if (!node?.video) throw new Error('请指定当前画布上的视频镜头 nodeId');
        const sourcePath = String(args.sourcePath);
        const kind = /\.(png|jpe?g|webp|gif)$/i.test(sourcePath)
          ? 'episode_keyframe'
          : /\.(wav|ogg|m4a|mp3|flac|aac)$/i.test(sourcePath)
            ? 'episode_audio'
            : /\.(mp4|mov|m4v|webm)$/i.test(sourcePath)
              ? 'episode_clip'
              : null;
        if (!kind) throw new Error('请指定图像、音频或视频文件');
        if (!server.isActiveBinding(binding)) throw new Error('TurnGuard 导演运行已结束');
        const imported = await store.importAssetFile(seriesId, { sourcePath, target: kind, episodeId });
        if (!server.isActiveBinding(binding)) throw new Error('TurnGuard 导演运行已结束');
        const { assetPath, sha256 } = imported;
        if (kind === 'episode_clip') {
          await store.appendTake(
            seriesId,
            episodeId,
            node.id,
            {
              takeId: uuidv7(),
              providerId: 'manual',
              modelId: 'manual',
              prompt: node.prompt ?? '',
              inputFingerprint: sha256,
              outputAssets: [assetPath],
              outputDigest: sha256,
              costUsd: 0,
              computeUnits: 0,
              durationMs: 0,
              tags: [],
              origin: 'ManualImport',
              createdAt: new Date().toISOString(),
            },
            true,
            canvasId,
          );
        } else {
          const video =
            kind === 'episode_keyframe'
              ? attachImage(node, canvas.edges, assetPath)
              : { ...node.video, refAudios: [...node.video.refAudios, assetPath] };
          await store.mutateCanvas(
            seriesId,
            episodeId,
            canvas.revision,
            [{ type: 'updateNode', nodeId: node.id, patch: { video } }],
            canvasId,
          );
        }
        deps.onMutated?.(seriesId, episodeId, 'canvas');
        return { ...imported, nodeId: node.id, canvasId };
      }
      if (!['scenes', 'broll', 'voices', 'cast'].includes(target)) throw new Error('不支持的素材目标');
      const res = await store.importAssetFile(binding.seriesId, {
        sourcePath: String(args.sourcePath),
        target: target as 'scenes' | 'broll' | 'voices' | 'cast',
        batchId: typeof args.batchId === 'string' ? args.batchId : undefined,
        entityId: typeof args.entityId === 'string' ? args.entityId : undefined,
      });
      deps.onMutated?.(binding.seriesId, binding.episodeId, 'entities');
      return res;
    },
  });

  // 7. studio_list_models
  server.registerTool({
    name: 'studio_list_models',
    description: '按模态/提供方列出可用媒体模型与预估成本',
    inputSchema: {
      type: 'object',
      properties: {
        providerId: { type: 'string' },
        modality: { type: 'string', enum: ['image', 'video', 'audio', 'text'] },
      },
      additionalProperties: false,
    },
    handler: async (args) => {
      const configs = providers.listConfigs().filter((p) => p.enabled);
      const targets =
        typeof args.providerId === 'string'
          ? configs.filter((p) => p.providerId === args.providerId)
          : configs;
      const allModels = [];
      for (const p of targets) {
        const ms = await providers.listModels(p.providerId);
        allModels.push(...ms);
      }
      const filtered =
        typeof args.modality === 'string' ? allModels.filter((m) => m.modality === args.modality) : allModels;
      return { models: filtered };
    },
  });

  // 8. studio_run
  server.registerTool({
    name: 'studio_run',
    description: '生成受预算和审批保护。wait=true 最多等待10秒。单图片可用 imageAgents 的 providerId 提议出图，等用户确认',
    inputSchema: {
      type: 'object',
      properties: {
        seriesId: { type: 'string' },
        nodeIds: { type: 'array', items: { type: 'string' } },
        all: { type: 'boolean' },
        steps: { type: 'number' },
        count: { type: 'number' },
        forceNewSeed: { type: 'boolean' },
        providerId: { type: 'string' },
        wait: { type: 'boolean' },
      },
      additionalProperties: false,
    },
    handler: async (args, binding) => {
      assertSeriesScope(args, binding);
      const nodeIds = Array.isArray(args.nodeIds) ? args.nodeIds.map(String) : undefined;
      const all = args.all === true;
      if (!all && (!nodeIds || nodeIds.length === 0)) {
        throw new Error('必须提供非空 nodeIds 或显式传 all: true');
      }
      const key = bindingKey(binding);
      const checkBudget = (cu: number, usd: number) => {
        if (!server.isActiveBinding(binding)) throw new Error('TurnGuard 导演运行已结束');
        const spent = deps.getTurnSpend(key);
        const totalCu = Number((spent.cu + cu).toFixed(4));
        const totalUsd = Number((spent.usd + usd).toFixed(4));
        if (
          ![cu, usd, totalCu, totalUsd, binding.maxCuPerTurn, binding.maxUsdPerTurn].every(
            (n) => Number.isFinite(n) && n >= 0,
          )
        )
          throw new Error('TurnGuard 预算参数无效');
        if (totalCu > binding.maxCuPerTurn || totalUsd > binding.maxUsdPerTurn) {
          throw new Error(
            `TurnGuard 预算超限：本轮累计预估 ${totalCu} CU / $${totalUsd}，上限 ${binding.maxCuPerTurn} CU / $${binding.maxUsdPerTurn}`,
          );
        }
      };
      checkBudget(0, 0);
      if(!all&&nodeIds?.length===1){
         const doc=await store.getCanvas(binding.seriesId,binding.episodeId,binding.canvasId);
         const image=doc.nodes.find(n=>n.id===nodeIds[0]&&n.kind==='Image');
         const preset=db.getSetting<{providerId:string;modelId?:string}>('media.default.Image');
         const selected=typeof args.providerId==='string'?args.providerId:image?.compute?.providerId||preset?.providerId;
         if(image&&selected?.startsWith('agent:')){
           const agent=db.getAgentInstance(selected.slice(6));
           if(!agent?.enabled||writerOnly(agent.adapterId)||!deps.offerImage)throw Error('未配置可用的生图 Agent');
           if(Number(args.count??1)!==1)throw Error('Agent 任务逐张确认，请指定 count=1');
           const modelId=(image.compute?.providerId===selected?image.compute.modelId:undefined)||
             (preset?.providerId===selected?preset.modelId:undefined)||agent.config.defaultModelId;
           const sources=doc.edges.filter(e=>e.toNodeId===image.id&&e.fromChannel==='Image').map(e=>e.fromNodeId);
           if(!sources.length&&image.outputPath)sources.push(image.id);
           if(!server.isActiveBinding(binding))throw Error('本轮导演已结束');
           deps.offerImage(binding,{nodeId:image.id,agent:agent.label,sources,route:{instanceId:agent.instanceId,
             modelId:modelId==='@default'?agent.config.defaultModelId:modelId}});
           return {status:'awaiting_user_confirmation',nodeId:image.id,providerId:selected,message:'已显示用户确认入口。此图尚未生成，请结束本轮，不要轮询或重复提交。'};
         }
      }
      let reservedCu = 0;
      let reservedUsd = 0;
      try {
        const result = await orders.runWorkflow(
          binding.seriesId,
          binding.episodeId,
          {
            canvasId: binding.canvasId,
            nodeIds,
            all,
            count: Number(args.count ?? 1),
            steps: typeof args.steps === 'number' ? args.steps : undefined,
            forceNewSeed: args.forceNewSeed === true,
            providerId: typeof args.providerId === 'string' ? args.providerId : undefined,
          },
          async (estimate, planned) => {
            const { estimatedCu, estimatedUsd, estimatedDurationSec } = estimate;
            checkBudget(estimatedCu, estimatedUsd);
            // Reserve synchronously so parallel calls cannot both spend the same allowance.
            deps.addTurnSpend(key, estimatedCu, estimatedUsd);
            reservedCu = estimatedCu;
            reservedUsd = estimatedUsd;
            if (!binding.autoApproveSpend) {
              const approval = await deps.requestSpendApproval({
                approvalId: uuidv7(),
                runId: binding.runId ?? deps.getRunIdForBinding?.(binding) ?? 'mcp',
                seriesId: binding.seriesId,
                episodeId: binding.episodeId,
                shotCount: planned.length,
                providerLabel: [
                  ...new Set(planned.map((o) => db.getProvider(o.providerId)?.label ?? o.providerId)),
                ].join('、'),
                steps: Math.max(...planned.map((o) => o.steps ?? 0)),
                estimatedDurationSec,
                estimatedCu,
                estimatedUsd,
              });
              if (!approval.approved) throw new Error(`用户拒绝执行生成：${approval.reason ?? '已取消'}`);
            }
            checkBudget(0, 0);
            return () => checkBudget(0, 0);
          },
        );
        if (args.wait !== true) return result;
        // Approved orders have been accepted. Ending the wait cannot refund or cancel them.
        reservedCu = reservedUsd = 0;
        const ids = [...new Set([...result.orderIds, ...result.reusedOrderIds])];
        const deadline = Date.now() + 10_000;
        while (server.isActiveBinding(binding)) {
          const jobs = ids.map((orderId) => {
            const order = db.getOrder(orderId);
            if (
              !order ||
              order.seriesId !== binding.seriesId ||
              order.episodeId !== binding.episodeId ||
              orderCanvasId(order) !== binding.canvasId
            )
              throw new Error('TurnGuard 订单所属画布已变更');
            return { orderId, status: order.status, errorMessage: order.errorMessage };
          });
          const pending = jobs.some((job) =>
            ['Prepared', 'Submitted', 'Polling', 'Succeeded'].includes(job.status),
          );
          if (!pending || Date.now() >= deadline) return { ...result, jobs, pending };
          await delay(Math.min(150, Math.max(1, deadline - Date.now())));
        }
        throw new Error('TurnGuard 运行已结束，停止等待，已提交的订单保留在任务队列中');
      } catch (error) {
        if (server.isActiveBinding(binding) && (reservedCu || reservedUsd)) {
          deps.addTurnSpend(key, -reservedCu, -reservedUsd);
        }
        throw error;
      }
    },
  });

  // 9. studio_job_status
  server.registerTool({
    name: 'studio_job_status',
    description: '查询VideoOrder进度，或执行cancel/retry_poll',
    inputSchema: {
      type: 'object',
      properties: {
        orderId: { type: 'string' },
        action: { type: 'string', enum: ['status', 'cancel', 'retry_poll'] },
      },
      additionalProperties: false,
    },
    handler: async (args, binding) => {
      assertSeriesScope(args, binding);
      const action = typeof args.action === 'string' ? args.action : 'status';
      if (typeof args.orderId === 'string') {
        const existing = db.getOrder(args.orderId);
        if (!existing) throw new Error(`未找到订单：${args.orderId}`);
        if (
          existing.seriesId !== binding.seriesId ||
          existing.episodeId !== binding.episodeId ||
          orderCanvasId(existing) !== binding.canvasId
        ) {
          throw new Error('TurnGuard 拒绝跨系列、单集或画布操作订单');
        }
        if (action === 'cancel') {
          return orders.cancelOrder(args.orderId, true);
        }
        if (action === 'retry_poll') {
          return orders.resumePollingOrder(args.orderId);
        }
        return existing;
      }
      return {
        orders: db.listOrders({
          seriesId: binding.seriesId,
          episodeId: binding.episodeId,
          canvasId: binding.canvasId,
          limit: 30,
        }),
        queue: orders.getQueueSnapshot(),
      };
    },
  });

  // 10. studio_export
  server.registerTool({
    name: 'studio_export',
    description: '触发animatic/master/qc_sheet/batch_package/batch_import',
    inputSchema: {
      type: 'object',
      properties: {
        seriesId: { type: 'string' },
        format: { type: 'string', enum: ['animatic', 'master', 'qc_sheet', 'batch_package', 'batch_import'] },
        nodeIds: { type: 'array', items: { type: 'string' } },
        shards: { type: 'number' },
        autoUnassign: { type: 'boolean' },
        createZip: { type: 'boolean' },
        batchId: { type: 'string' },
        outputDir: { type: 'string' },
        subtitleMode: { type: 'string', enum: ['soft', 'hard_libass', 'hard_png_overlay'] },
      },
      required: ['format'],
      additionalProperties: false,
    },
    handler: async (args, binding) => {
      assertSeriesScope(args, binding);
      const format = String(args.format);
      if (format === 'batch_package') {
        return exportBatchPackage(store, binding.seriesId, binding.episodeId, {
          canvasId: binding.canvasId,
          nodeIds: Array.isArray(args.nodeIds) ? args.nodeIds.map(String) : undefined,
          all: !Array.isArray(args.nodeIds),
          shards: typeof args.shards === 'number' ? args.shards : 1,
          autoUnassign: args.autoUnassign !== false,
          createZip: args.createZip === true,
        });
      }
      const ffmpeg = await deps.getFfmpegStatus();
      if (!ffmpeg.ffmpegPath || !ffmpeg.ffprobePath) {
        throw new Error('未检测到可用的 FFmpeg / FFprobe');
      }
      if (format === 'batch_import') {
        const probeFn = (p: string): Promise<MediaProbeInfo> => probeMedia(ffmpeg.ffprobePath!, p);
        const res = await importBatchOutputs(
          store,
          db,
          probeFn,
          binding.seriesId,
          String(args.batchId),
          String(args.outputDir),
          binding,
        );
        deps.onMutated?.(binding.seriesId, binding.episodeId, 'canvas');
        return res;
      }

      if (!['animatic', 'master', 'qc_sheet'].includes(format)) throw new Error('不支持的导出格式');
      const result = await exportEpisodeMedia(
        store,
        ffmpeg,
        binding.seriesId,
        binding.episodeId,
        format as 'master' | 'animatic' | 'qc_sheet',
        { canvasId: binding.canvasId, subtitleMode: args.subtitleMode as SubtitleMode | undefined },
        deps.getSubtitleRenderer(),
      );
      deps.onMutated?.(binding.seriesId, binding.episodeId, 'canvas');
      return result;
    },
  });
}

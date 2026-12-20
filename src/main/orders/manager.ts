import {castBindings,roleSignature} from '../continuity/casting';
import { EventEmitter } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { stableStringify, uuidv7 } from '@shared/ids';
import { motionSchema, selectedVideo } from '@shared/continuity';
import { gateForGeneration, gateForOutput } from '../continuity/gate';
import { orderCanvasId } from '@shared/studio-types';
import type {
  CanvasNode,
  ComfyEndpointConfig,
  ComfyPreviewPayload,
  NodeTake,
  PoolIdleWarning,
  ProviderConfigRecord,
  QueuePausedEvent,
  RunWorkflowResult,
  VideoNodeParams,
  VideoOrderRecord,
} from '@shared/studio-types';
import { ComfyWsMonitor, type ComfyMonitorEvent, type ComfyWebSocketCtor } from '../compute/comfy-ws';
import type { ColabSessionPool } from '../compute/colab-pool';
import type { VideoFlowDb } from '../db';
import { DEFAULT_H3_WEIGHTS, h3Dimensions, selectRef2vaLora } from '../providers/comfyui';
import { assertSafeEndpointUrl } from '../providers/types';
import { getCuratedModelsByProvider } from '../providers/catalog';
import type { ProviderRegistry } from '../providers/registry';
import { resolveAssetAbsPath, sha256File, topologicalOrder, type StudioStore } from '../studio/store';
import { bindSavedOutputs, mediaInputs, orderFingerprint, plannedOutput, takeInputs } from './dependencies';
import {
  estimateOrderCu,
  estimateOrderSeconds,
  groupQueueJobs,
  preflightShot,
  resolveNodeInputs,
} from './fingerprint';

// On a Colab T4 even the first diffusion step can take several minutes. Continue
// polling the original job on the same endpoint. This never resubmits a prompt.
export function pollTimeoutMs(modelId: string, endpointId?: string | null, configured?: number): number {
  if (configured !== undefined) return configured;
  const colabH3 =
    endpointId?.startsWith('colab-cli:') &&
    (modelId === 'minimax_h3_fl2va' || modelId === 'minimax_h3_ref2va');
  return (colabH3 ? 180 : 20) * 60_000;
}

function mediaPath(order: VideoOrderRecord, index: number, output: { kind: string; suggestedExt: string }) {
  const kind = output.kind;
  const dir = kind === 'video' ? 'clips' : kind === 'audio' ? 'audio' : 'keyframes';
  const ext = output.suggestedExt.toLowerCase();
  const suffix =
    /^(?:\.(?:mp4|mov|m4v|mkv|webm|gif|png|jpg|jpeg|webp|avif|wav|flac|ogg|mp3|m4a|aac|opus))$/.test(ext)
      ? ext
      : kind === 'video'
        ? '.mp4'
        : kind === 'audio'
          ? '.wav'
          : '.png';
  if (!/^[A-Za-z0-9_-]+$/.test(order.orderId)) throw new Error('订单 ID 无效');
  return `episodes/${order.episodeId}/assets/${dir}/${order.orderId}-${index}${suffix}`;
}

interface QueuedDispatch {
  orderId: string;
  workflowKind: string;
  unet: string;
  loraName: string;
  steps: number;
}

export interface RunWorkflowOptions {
  canvasId?: string;
  colabSession?: string;
  nodeIds?: string[];
  all?: boolean;
  steps?: number;
  count?: number;
  forceNewSeed?: boolean;
  confirmNewDespiteUnknown?: boolean;
  providerId?: string;
  modelId?: string;
}

export interface OrderManagerOptions {
  comfyWsCtor?: ComfyWebSocketCtor;
}

export class OrderManager extends EventEmitter {
  private readonly db: VideoFlowDb;
  private readonly store: StudioStore;
  private readonly providers: ProviderRegistry;
  private readonly comfyWsCtor?: ComfyWebSocketCtor;
  private colabPool?: ColabSessionPool;
  private readonly sessionByOrder = new Map<string, string>();
  private readonly queue: QueuedDispatch[] = [];
  private readonly orderSlots = new Map<string, string>();
  private readonly cancelAfterSubmit = new Set<string>();
  private readonly activeByEndpoint = new Map<string, number>();
  private readonly pausedProviders = new Set<string>();
  private readonly failStreak = new Map<string, { category: string; count: number }>();
  private readonly activePollers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly activeComfyMonitors = new Map<string, ComfyWsMonitor>();
  private readonly endpointLastActiveAt = new Map<string, number>();
  private idleWatchdogTimer: ReturnType<typeof setInterval> | null = null;
  private stopped = false;

  constructor(db: VideoFlowDb, store: StudioStore, providers: ProviderRegistry, opts?: OrderManagerOptions) {
    super();
    this.db = db;
    this.store = store;
    this.providers = providers;
    this.comfyWsCtor = opts?.comfyWsCtor;
  }

  async recoverInterruptedWork(): Promise<void> {
    for (const job of this.db.recoverInterruptedWork()) {
      const waiting = job.status === 'Canceled';
      await this.store
        .setNodeRuntimeStatus(
          job.seriesId,
          job.episodeId,
          job.nodeId,
          waiting ? 'idle' : 'failed',
          waiting ? null : job.orderId,
          waiting ? null : job.errorMessage,
          orderCanvasId(job),
          job.orderId,
        )
        .catch(() => {}); // The series may be on a disconnected drive.
    }
  }

  useColabPool(pool: ColabSessionPool): void {
    this.colabPool = pool;
    pool.on('idle', () => this.pumpQueue());
  }

  /** Compatibility for older clients. Never send a blind /interrupt to a shared server. */
  async interruptEndpoint(baseUrl: string): Promise<{ ok: boolean; status: number }> {
    const url = baseUrl.trim().replace(/\/+$/, '');
    const jobs = this.db.listOrders({ statuses: ['Submitted', 'Polling'] }).filter((order) => {
      if (!order.remoteTaskId || !this.orderSlots.has(order.orderId)) return false;
      const provider = this.db.getProvider(order.providerId);
      const endpoint = provider?.config.endpoints?.find((e) => e.id === order.endpointId);
      return (
        provider?.kind === 'comfyui' &&
        provider.enabled &&
        endpoint?.enabled &&
        endpoint.baseUrl.replace(/\/+$/, '') === url
      );
    });
    if (jobs.length !== 1) return { ok: false, status: 409 };
    const result = await this.cancelOrder(jobs[0].orderId);
    return result?.status === 'Canceled' && !result.errorMessage
      ? { ok: true, status: 200 }
      : { ok: false, status: 409 };
  }

  private attachComfyMonitor(order: VideoOrderRecord, baseUrl: string, promptId: string): void {
    if (this.stopped) return;
    this.detachComfyMonitor(order.orderId);
    let monitor: ComfyWsMonitor;
    try {
      monitor = new ComfyWsMonitor({ baseUrl, clientId: order.orderId, WebSocketCtor: this.comfyWsCtor });
    } catch {
      return;
    }
    // Keep a no-op error handler so failed WS upgrades on plain HTTP servers never throw unhandled.
    monitor.on('error', () => {});
    monitor.on('event', (ev: ComfyMonitorEvent) => {
      if (this.stopped) return;
      if (ev.type === 'progress') {
        if (!ev.promptId || ev.promptId === promptId) {
          const payload: ComfyPreviewPayload = {
            ...(orderCanvasId(order) !== 'main' && { canvasId: orderCanvasId(order) }),
            seriesId: order.seriesId,
            episodeId: order.episodeId,
            nodeId: order.nodeId,
            promptId: ev.promptId ?? promptId,
            value: ev.value,
            max: ev.max,
          };
          this.emit('preview', payload);
        }
      } else if (ev.type === 'preview') {
        const payload: ComfyPreviewPayload = {
          ...(orderCanvasId(order) !== 'main' && { canvasId: orderCanvasId(order) }),
          seriesId: order.seriesId,
          episodeId: order.episodeId,
          nodeId: order.nodeId,
          promptId,
          previewDataUrl: ev.dataUrl,
        };
        this.emit('preview', payload);
      }
    });
    monitor.on('close', () => {
      if (this.activeComfyMonitors.get(order.orderId) === monitor) {
        this.activeComfyMonitors.delete(order.orderId);
      }
    });
    this.activeComfyMonitors.set(order.orderId, monitor);
    try {
      monitor.connect();
    } catch {
      this.detachComfyMonitor(order.orderId);
    }
  }

  private detachComfyMonitor(orderId: string): void {
    const monitor = this.activeComfyMonitors.get(orderId);
    if (!monitor) return;
    this.activeComfyMonitors.delete(orderId);
    monitor.removeAllListeners('event');
    monitor.removeAllListeners('close');
    try {
      monitor.close();
    } catch {
      // ignore close errors on already-closed or connecting sockets
    }
  }

  startWatchdog(intervalMs = 30_000): void {
    if (this.idleWatchdogTimer) return;
    this.idleWatchdogTimer = setInterval(() => this.checkIdlePools(), intervalMs);
    this.idleWatchdogTimer.unref?.();
  }

  private checkIdlePools(): void {
    if (this.stopped) return;
    const thresholdMin = this.db.getSetting<number>('comfy.idleWarnMinutes') ?? 5;
    const now = Date.now();
    for (const provider of this.db.listProviders()) {
      if (provider.kind !== 'comfyui' || !provider.enabled) continue;
      for (const ep of provider.config.endpoints ?? []) {
        if (!ep.enabled || !ep.lastProbe?.ok) continue;
        const active = this.activeByEndpoint.get(`${provider.providerId}:${ep.id}`) ?? 0;
        const hasPending = ep.lastProbe.runningCount > 0 || ep.lastProbe.pendingCount > 0;
        if (active > 0 || hasPending) {
          this.endpointLastActiveAt.set(`${provider.providerId}:${ep.id}`, now);
          continue;
        }
        const since =
          this.endpointLastActiveAt.get(`${provider.providerId}:${ep.id}`) ?? ep.lastProbe.probedAt;
        const idleMin = (now - since) / 60_000;
        if (idleMin >= thresholdMin) {
          const warning: PoolIdleWarning = {
            providerId: provider.providerId,
            endpointId: ep.id,
            endpointLabel: ep.label,
            idleMinutes: Math.round(idleMin),
            estimatedWastedCu: Number(((idleMin / 60) * (ep.cuPerHour || 13.1)).toFixed(2)),
          };
          this.emit('poolIdle', warning);
        }
      }
    }
  }

  private emitOrder(order: VideoOrderRecord): void {
    this.emit('order', order);
  }

  private resolveTargetProvider(
    requestedProviderId: string | null | undefined,
    node: CanvasNode,
  ): ProviderConfigRecord {
    const all = this.db.listProviders();
    const selection = node.video ?? node.compute;
    const preset = !node.video?.motion&&!selection?.customWorkflowJson&&!selection?.modelId&&node.video?.mode!=='Lipsync'?
      this.db.getSetting<{providerId:string;modelId:string}>('media.default.'+node.kind):null;
    const requested = requestedProviderId || selection?.providerId || preset?.providerId;
    if (requested) {
      const found = all.find((p) => p.providerId === requested && p.enabled);
      if (!found) throw new Error('指定的媒体提供方未启用，请重新选择');
      return found;
    }
    const enabled = all.filter(
      (p) =>
        p.enabled &&
        (p.kind !== 'comfyui' ||
          (p.config.endpoints?.some((e) => e.enabled && e.baseUrl.trim()) &&
            (node.kind === 'Video' || selection?.customWorkflowJson))),
    );
    if (node.video?.mode === 'Lipsync' && !selection?.customWorkflowJson) {
      const sync = enabled.find((p) => p.kind === 'wavespeed' || p.kind === 'fal');
      if (sync) return sync;
    }
    const preferred =
      enabled.find((p) => p.kind === 'comfyui') ??
      enabled.find((p) => node.kind !== 'Video' || p.kind !== 'openai_compat' || p.config.arkCompat);
    if (preferred) return preferred;
    throw new Error('尚未配置可用的媒体提供方，请先在「设置」中添加 ComfyUI 或云端提供方。');
  }

  async runWorkflow(
    seriesId: string,
    episodeId: string,
    opts: RunWorkflowOptions,
    authorize?: (
      estimate: Readonly<RunWorkflowResult>,
      planned: readonly VideoOrderRecord[],
    ) => Promise<void | (() => void)>,
    replay?: { prompt: string; video: VideoNodeParams;anchorIndex?:number },
  ): Promise<RunWorkflowResult> {
    if (!opts.all) {
      if (!opts.nodeIds || opts.nodeIds.length === 0) {
        throw new Error('runWorkflow 必须提供非空 nodeIds 或显式传 all: true');
      }
      const unique = new Set(opts.nodeIds);
      if (unique.size !== opts.nodeIds.length) {
        throw new Error('nodeIds 不可包含重复 ID');
      }
    }

    const seriesRoot = this.store.requireSeriesRoot(seriesId);
    const canvas = await this.store.getCanvas(seriesId, episodeId, opts.canvasId);
    const canvasId = canvas.id;
    const context = await this.store.generationContext(seriesId);
    const orderedIds = topologicalOrder(canvas.nodes, canvas.edges);
    const targetSet = opts.all
      ? new Set(
          canvas.nodes
            .filter((n) => n.kind === 'Video' || n.kind === 'Image' || n.kind === 'Audio')
            .map((n) => n.id),
        )
      : new Set(opts.nodeIds!);
    const nodeMap = new Map(canvas.nodes.map((n) => [n.id, n]));

    const result: RunWorkflowResult = {
      orderIds: [],
      reusedOrderIds: [],
      duplicateTakes: [],
      unknownOrders: [],
      skippedOffloadNodeIds: [],
      preflightErrors: [],
      estimatedCu: 0,
      estimatedUsd: 0,
      estimatedDurationSec: 0,
    };

    for (const id of targetSet) {
      const node = nodeMap.get(id);
      if (!node || !['Video', 'Audio', 'Image'].includes(node.kind)) {
        result.preflightErrors.push({ nodeId: id, errors: ['请选择当前画布上的视频、图像或音频节点'] });
        targetSet.delete(id);
      }
    }
    const planned: VideoOrderRecord[] = [];
    const byNode = new Map<string, string>();
    const byPath = new Map<string, string>();
    const remember = (order: VideoOrderRecord) => {
      if (!byNode.has(order.nodeId)) byNode.set(order.nodeId, plannedOutput(order));
      byPath.set(plannedOutput(order), order.orderId);
    };
    const toDispatch: QueuedDispatch[] = [];
    const count = Math.max(1, Math.min(8, Math.floor(opts.count ?? 1)));

    for (const nodeId of orderedIds) {
      if (!targetSet.has(nodeId)) continue;
      const source = nodeMap.get(nodeId);
      if (!source) continue;
      if (source.stage3d?.role === 'move') {
        if (!opts.all)
          result.preflightErrors.push({ nodeId, errors: [source.stage3d.performanceId?'这是表演预演参考，请返回片场编辑动作':'这是本地白模素材，请在相连的运镜重绘节点上生成'] });
        continue;
      }
      // Existing staged clips can be redone only by choosing them explicitly.
      if(opts.all&&(source.shotMeta?.blocking||source.takes.every(t=>t.origin==='ManualImport'||t.origin==='LocalEdit'))&&selectedVideo(source))continue;
      const gate = gateForGeneration(source,canvas,seriesRoot,context);
      const fixedCast=castBindings(source,canvas,context).pins??[];
      const castKey=roleSignature(fixedCast);
      if(replay&&(source.shotMeta?.blocking||fixedCast.length)){
        const original=resolveNodeInputs(source,canvas,context);
        const current=source.video!;
        const shape=h3Dimensions(current.width,current.height,current.lengthFrames,current.fps);
        if(original.anchorIndex!==replay.anchorIndex||original.effectivePrompt!==replay.prompt||shape.width!==replay.video.width||shape.height!==replay.video.height||
          shape.length!==replay.video.lengthFrames||current.nativeAudio!==replay.video.nativeAudio||
          stableStringify([original.refImages,original.refAudios,source.video?.motion])!==
          stableStringify([replay.video.refImages,replay.video.refAudios,replay.video.motion])){
          gate.push('该版本的定帧、调度或参考素材与当前审核不符，请更换版本或重新生成');
        }
      }
      if(gate.length){
        result.preflightErrors.push({nodeId,errors:gate});
        continue;
      }
      const node: CanvasNode = replay
        ? {
            ...source,
            shotMeta: source.shotMeta ? { ...source.shotMeta, blocking: null } : null,
            video: replay.video,
            prompt: replay.prompt,
            entityIds: [],
            stylePresets: null,
            consistencyLock: null,
          }
        : source;
      if (node.video?.offloadTarget === 'google_flow') {
        result.skippedOffloadNodeIds.push(nodeId);
        continue;
      }

      // Imported assets act as sources in a whole-canvas run, not implicit paid generation requests.
      if (opts.all && node.outputPath && !node.takes.length && !node.stale) continue;
      const resolved = replay ? resolveNodeInputs(node) : resolveNodeInputs(node, canvas, context, byNode);
      const unresolved =
        !replay &&
        canvas.edges
          .filter((edge) => edge.toNodeId === node.id && edge.fromChannel !== 'Text')
          .find(
            (edge) =>
              !resolved.inheritedFrom.some(
                (input) => input.nodeId === edge.fromNodeId && input.channel === edge.fromChannel,
              ),
          );
      if (unresolved) {
        result.preflightErrors.push({
          nodeId,
          errors: [`请先生成或导入「${nodeMap.get(unresolved.fromNodeId)?.title ?? '上游节点'}」的素材`],
        });
        continue;
      }
      let linkedComfyProviderId: string | undefined;
      let preferredEndpointId: string | null = null;
      const selection = node.video ?? node.compute;
      const session = opts.colabSession || selection?.colabSession || resolved.linkedColabSession;
      if (session) {
        const targetEpId = `colab-cli:${session}`;
        const matchedProvider = this.db
          .listProviders()
          .find(
            (p) =>
              p.kind === 'comfyui' &&
              p.enabled &&
              (p.config.endpoints ?? []).some((ep) => ep.id === targetEpId && ep.enabled),
          );
        if (matchedProvider) {
          linkedComfyProviderId = matchedProvider.providerId;
          preferredEndpointId = targetEpId;
        } else {
          result.preflightErrors.push({ nodeId, errors: [`Colab 会话「${session}」尚未连接或已停用`] });
          continue;
        }
      }

      let provider;
      try {
        provider = this.resolveTargetProvider(linkedComfyProviderId ?? opts.providerId, node);
      } catch (error) {
        result.preflightErrors.push({
          nodeId,
          errors: [error instanceof Error ? error.message : String(error)],
        });
        continue;
      }
      if (
        provider.kind === 'comfyui' &&
        !provider.config.endpoints?.some((e) => e.enabled && e.baseUrl.trim())
      ) {
        result.preflightErrors.push({ nodeId, errors: ['ComfyUI 工作池没有可用端点'] });
        continue;
      }
      const frameStep = provider.config.frameStep ?? 1;
      const preflight = preflightShot(
        node,
        seriesRoot,
        frameStep,
        replay ? null : canvas,
        resolved,
        new Set(byPath.keys()),
        context,
      );
      if (!preflight.ok) {
        result.preflightErrors.push({ nodeId, errors: preflight.errors });
        continue;
      }

      const mode = node.video?.mode ?? 'Ref2va';
      const builtinH3 = provider.kind === 'comfyui' && !selection?.customWorkflowJson?.trim();
      const anchorIndex = replay?.anchorIndex ?? resolved.anchorIndex;
      if (anchorIndex !== undefined && !builtinH3) {
        result.preflightErrors.push({
          nodeId,
          errors: ['多参考尾帧续拍需要内置 H3，其他模型请使用支持首帧输入的图生视频模式'],
        });
        continue;
      }
      if (node.video?.motion && !builtinH3) {
        result.preflightErrors.push({ nodeId, errors: ['动作引导仅支持内置 ComfyUI H3，请检查模型'] });
        continue;
      }
      const frameMode = mode === 'Fl2va' || mode === 'I2v';
      const baseSteps = builtinH3 && frameMode ? 8 : (opts.steps ?? node.video?.steps ?? 4);
      const baseSeed = node.video?.seed ?? 202601;
      const requested = {
        width: node.video?.width ?? 1344,
        height: node.video?.height ?? 768,
        length: node.video?.lengthFrames ?? 192,
        fps: node.video?.fps ?? 24,
      };
      const {
        width,
        height,
        length: lengthFrames,
        fps,
      } = builtinH3
        ? h3Dimensions(requested.width, requested.height, requested.length, requested.fps)
        : requested;
      const modality = node.kind === 'Image' ? 'image' : node.kind === 'Audio' ? 'audio' : 'video';
      const models = getCuratedModelsByProvider(provider.kind);
      const arkVideo = provider.kind === 'openai_compat' && modality === 'video';
      const syncModel =
        mode !== 'Lipsync'
          ? undefined
          : provider.kind === 'fal'
            ? 'fal-ai/sync-lipsync/v2'
            : provider.kind === 'wavespeed'
              ? 'wavespeed-ai/infinitetalk'
              : undefined;
      const defaultModel = arkVideo
        ? provider.config.videoModel?.trim()
        : syncModel ||
          (modality==='image'?provider.config.imageModel:modality==='audio'?provider.config.audioModel:provider.config.videoModel) ||
          provider.config.defaultModel ||
          (provider.kind === 'comfyui' && modality === 'video'
            ? mode === 'Fl2va' || mode === 'I2v'
              ? 'minimax_h3_fl2va'
              : 'minimax_h3_ref2va'
            : models.find((m) => m.modality === modality)?.id);
      const pinned=this.db.getSetting<{providerId:string;modelId:string}>('media.default.'+node.kind);
      const configured=!selection?.customWorkflowJson&&!node.video?.motion&&mode!=='Lipsync'&&pinned?.providerId===provider.providerId?
        (builtinH3&&(mode==='I2v'||mode==='Fl2va')?'minimax_h3_fl2va':pinned.modelId):undefined;
      const modelId = opts.modelId || selection?.modelId || configured || defaultModel;
      const model = models.find((m) => m.id === modelId);
      const workflow = provider.kind === 'comfyui' ? selection?.customWorkflowJson?.trim() : undefined;
      const fail = (message: string) => result.preflightErrors.push({ nodeId, errors: [message] });
      if (arkVideo && (!provider.config.arkCompat || !modelId || modelId === 'sora-2-compat')) {
        fail('请在设置中开启方舟视频接口，并指定可用的视频模型 ID');
        continue;
      }
      if (!modelId || (model && model.modality !== modality)) {
        fail('提供方或模型与节点的媒体类型不匹配');
        continue;
      }
      if (
        provider.kind === 'comfyui' &&
        !workflow &&
        (modality !== 'video' ||
          !['minimax_h3_ref2va', 'minimax_h3_fl2va'].includes(modelId) ||
          ['Lipsync', 'Extend'].includes(mode))
      ) {
        fail('该模型需要在节点属性中配置对应的 ComfyUI API 工作流');
        continue;
      }
      if(fixedCast.length){
        const requireVoice=fixedCast.some(r=>r.voice);
        const requireFace=fixedCast.some(r=>r.image);
        if(requireVoice){
          const single=provider.kind==='wavespeed'||provider.kind==='fal';
          if(!(builtinH3&&!frameMode)&&!(single&&resolved.refAudios.length===1)){
            fail('当前接口不能按所选角色传递声线样本，请选择 H3 多参考、支持声音参考的接口或改选仅人脸');
            continue;
          }
        }
        if(requireFace&&!builtinH3){
          const multi=provider.kind==='gemini'||provider.kind==='openai_compat';
          if(workflow||(!multi&&(resolved.refImages.length>1||!!resolved.firstFrame))||provider.kind==='openai_compat'&&!!resolved.firstFrame){
            fail('该接口无法传递全部已锁定的参考图，请使用支持多图的 Agent 或多参考模式');
            continue;
          }
        }
      }
      if (builtinH3 && !frameMode && resolved.refAudios.length > 3) {
        fail('H3 最多同时使用三条声线，请移除多余的参考音频');
        continue;
      }
      if (builtinH3 && (frameMode !== (modelId === 'minimax_h3_fl2va') || ![4, 8].includes(baseSteps))) {
        fail('H3 模型、生成模式或步数不匹配，请重新选择生成模式');
        continue;
      }
      if (mode === 'Lipsync' && !workflow) {
        if (!syncModel || modelId !== syncModel) {
          fail('请选择支持口型同步的模型，或绑定对应的 ComfyUI 工作流');
          continue;
        }
        if (provider.kind === 'fal' && !resolved.refVideos.length) {
          fail('Sync Lipsync 需要源视频和驱动音频');
          continue;
        }
        if (provider.kind === 'wavespeed' && !resolved.refImages.length) {
          fail('InfiniteTalk 需要人物图像和驱动音频');
          continue;
        }
      }
      if (mode === 'Extend' && !workflow && !['wavespeed', 'fal', 'gemini'].includes(provider.kind)) {
        fail('此提供方未接入视频续写，请选择支持源视频的模型或绑定 ComfyUI 工作流');
        continue;
      }
      if (workflow) {
        try {
          const json = JSON.parse(workflow);
          if (!json || typeof json !== 'object' || Array.isArray(json) || !Object.keys(json).length)
            throw new Error();
        } catch {
          fail('ComfyUI 工作流需要有效的 API 格式 JSON');
          continue;
        }
      }

      const enabledRates = (provider.config.endpoints ?? [])
        .filter((e) => e.enabled && (!preferredEndpointId || e.id === preferredEndpointId))
        .map((e) => e.cuPerHour);
      const cuPerHour = enabledRates.length
        ? Math.max(...enabledRates)
        : (this.db.getSetting<number>('default.cuPerHour') ?? 13.1);
      if (
        ![cuPerHour, baseSteps, lengthFrames, fps].every((v) => Number.isFinite(v) && v >= 0) ||
        !baseSteps ||
        !lengthFrames ||
        !fps ||
        !Number.isFinite(count)
      ) {
        throw new Error('生成参数或算力单价无效');
      }

      const targets =
        provider.kind === 'comfyui'
          ? (provider.config.endpoints ?? []).filter(
              (ep) =>
                ep.enabled && ep.baseUrl.trim() && (!preferredEndpointId || preferredEndpointId === ep.id),
            )
          : [];
      const estimates = (targets.length ? targets : [null]).map((endpoint) => {
        const samples = this.db.recentRenderTimes({
          providerId: provider.providerId,
          endpointId: endpoint?.id ?? null,
          modelId,
          modality,
          width,
          height,
          fps,
          lengthFrames,
          workflow: workflow ?? null,
        });
        const sameSteps = samples.filter((sample) => sample.steps === baseSteps);
        const comparable = sameSteps.length ? sameSteps : builtinH3 ? samples : [];
        // Scale prior H3 runs on the same GPU by the two calibrated step profiles
        // only when this machine has never run the requested step count.
        const average = comparable.length
          ? comparable.reduce((ms, sample) => {
              const scale =
                estimateOrderSeconds(baseSteps, lengthFrames) /
                estimateOrderSeconds(sample.steps, lengthFrames);
              return ms + sample.durationMs * scale;
            }, 0) / comparable.length
          : undefined;
        return estimateOrderCu(baseSteps, lengthFrames, endpoint?.cuPerHour ?? 0, average);
      });
      const est = {
        seconds: Math.max(...estimates.map((value) => value.seconds)),
        cu: Math.max(...estimates.map((value) => value.cu)),
      };
      for (let i = 0; i < count; i += 1) {
        const seed =
          i === 0 && !opts.forceNewSeed
            ? baseSeed
            : baseSeed + i * 97 + (opts.forceNewSeed ? Math.floor(Math.random() * 10000) + 1 : 0);
        const payload = {
          canvasId,
          dispatchStarted: false,
          ...(castKey?{castKey}:{}),
          ...(source.shotMeta?.blocking?{approvedLayout:source.review?.keyframe?.key}:{}),
          modality,
          mode,
          prompt: resolved.effectivePrompt,
          width,
          height,
          fps,
          lengthFrames,
          steps: baseSteps,
          seed,
          nativeAudio: node.video?.nativeAudio ?? true,
          ...(anchorIndex!==undefined?{anchorIndex}:{}),
          refImages: resolved.refImages,
          refAudios: resolved.refAudios,
          refVideos: resolved.refVideos,
          ...(node.video?.motion?{motion:node.video.motion}:{}),
          firstFrame: resolved.firstFrame,
          lastFrame: resolved.lastFrame,
          preferredEndpointId,
          customWorkflowJson: workflow ?? null,
        };
        const dependencies = [
          ...new Set(mediaInputs(payload).flatMap((path) => (byPath.has(path) ? [byPath.get(path)!] : []))),
        ];
        const inputs = dependencies.length ? { ...payload, dependencies } : payload;
        const inputFingerprint = await orderFingerprint(seriesRoot, provider.providerId, modelId, inputs);

        // 1. Active order with exact same fingerprint -> reuse / resume polling
        const activeSame = this.db.findActiveOrderByFingerprint(nodeId, inputFingerprint, {
          seriesId,
          episodeId,
          canvasId,
        });
        if (activeSame) {
          if (
            activeSame.status === 'TimeoutUnknown' &&
            this.resumePollingOrder(activeSame.orderId)?.status !== 'Polling'
          ) {
            result.unknownOrders.push({ nodeId, orderId: activeSame.orderId });
            continue;
          }
          result.reusedOrderIds.push(activeSame.orderId);
          remember(activeSame);
          continue;
        }

        // 2. Active TimeoutUnknown order with different fingerprint -> ask user unless confirmed
        if (!opts.confirmNewDespiteUnknown) {
          const unknownOther = this.db
            .listOrders({ nodeId, seriesId, episodeId, canvasId, statuses: ['TimeoutUnknown'] })
            .find((o) => o.inputFingerprint !== inputFingerprint);
          if (unknownOther) {
            result.unknownOrders.push({ nodeId, orderId: unknownOther.orderId });
            continue;
          }
        }

        // 3. Historical Take with identical recipe -> block duplicate unless forceNewSeed
        if (!opts.forceNewSeed && count === 1) {
          const dupTake = node.takes.find((t) => t.inputFingerprint === inputFingerprint);
          if (dupTake) {
            result.duplicateTakes.push({
              nodeId,
              takeId: dupTake.takeId,
              suggestedSeed: baseSeed + 1,
            });
            continue;
          }
        }

        const estimatedUsd = provider.kind === 'comfyui' ? 0 : (model?.estimatedUsd ?? 0.35);

        const now = Date.now();
        const order: VideoOrderRecord = {
          orderId: uuidv7(),
          seriesId,
          episodeId,
          nodeId,
          providerId: provider.providerId,
          endpointId: null,
          modelId,
          remoteTaskId: null,
          inputFingerprint,
          status: 'Prepared',
          steps: baseSteps,
          seed,
          estimatedCu: est.cu,
          estimatedUsd,
          actualUsd: null,
          errorMessage: null,
          payload: inputs,
          createdAt: now,
          updatedAt: now,
        };
        remember(order);
        planned.push(order);
        result.orderIds.push(order.orderId);
        result.estimatedCu = Number((result.estimatedCu + est.cu).toFixed(3));
        result.estimatedUsd = Number((result.estimatedUsd + estimatedUsd).toFixed(3));
        result.estimatedDurationSec += est.seconds;

        const ov = provider.config.weightOverrides;
        const workflowKind = mode === 'Fl2va' || mode === 'I2v' ? 'fl2va' : 'ref2va';
        const unet =
          workflowKind === 'fl2va'
            ? (ov?.fl2vaUnet ?? DEFAULT_H3_WEIGHTS.fl2vaUnet)
            : (ov?.ref2vaUnet ?? DEFAULT_H3_WEIGHTS.ref2vaUnet);
        const loraName =
          workflowKind === 'fl2va'
            ? (ov?.fl2vaLora8Step ?? DEFAULT_H3_WEIGHTS.fl2vaLora8Step)
            : selectRef2vaLora(baseSteps, ov);
        toDispatch.push({ orderId: order.orderId, workflowKind, unet, loraName, steps: baseSteps });
      }
    }

    if (!planned.length) return result;
    // Approval must cover the exact preflighted payload, before any order becomes visible.
    const beforeInsert = await authorize?.(result, planned);
    await this.store.withSeriesLock(seriesId, async () => {
      const current = await this.store.getCanvas(seriesId, episodeId, canvasId);
      if (current.revision !== canvas.revision) throw new Error('审批期间画布已变更，请重新预检');
      const checkedContext = await this.store.generationContext(seriesId);
      for (const order of planned) {
        const source = current.nodes.find((n) => n.id === order.nodeId);
        if(source){
          const check=castBindings(source,current,checkedContext);
          if(check.errors?.length||roleSignature(check.pins??[])!==order.payload.castKey)throw Error('审批期间角色档案已变化，请核对后重新生成');
        }
        if (source?.shotMeta?.blocking) {
          const gate = gateForGeneration(source, current, seriesRoot, checkedContext);
          if (gate.length) throw new Error(gate.join('；'));
        }
        if (
          this.db.findActiveOrderByFingerprint(order.nodeId, order.inputFingerprint, {
            seriesId,
            episodeId,
            canvasId,
          })
        ) {
          throw new Error('相同任务已在队列中，请勿重复提交');
        }
      }
      // This must stay synchronous with insertion. The turn can be interrupted
      // after approval while waiting for a lock or re-reading the canvas.
      beforeInsert?.();
      this.db.insertOrders(planned);
    });
    for (const order of planned) {
      if (this.db.getOrder(order.orderId)?.status !== 'Prepared') continue;
      await this.store
        .setNodeRuntimeStatus(seriesId, episodeId, order.nodeId, 'queued', order.orderId, null, canvasId)
        .catch(() => {});
      if (this.db.getOrder(order.orderId)?.status === 'Prepared') this.emitOrder(order);
    }
    const grouped = groupQueueJobs(toDispatch);
    this.queue.push(...grouped);
    this.pumpQueue();
    return result;
  }

  async upgradeTakeTo8Step(
    seriesId: string,
    episodeId: string,
    nodeId: string,
    takeId: string,
    canvasId = 'main',
  ): Promise<RunWorkflowResult> {
    const canvas = await this.store.getCanvas(seriesId, episodeId, canvasId);
    const node = canvas.nodes.find((n) => n.id === nodeId);
    const take = node?.takes.find((t) => t.takeId === takeId);
    if (!node || !take) {
      throw new Error('未找到指定的源 Take');
    }
    if (node.shotMeta?.blocking) {
      const blocked = gateForOutput(
        { ...node, selectedTakeId: takeId },
        canvas,
        this.store.requireSeriesRoot(seriesId),
      );
      if (blocked) throw new Error(blocked);
    }
    if (take.steps !== 4 || take.seed == null || take.modelId !== 'minimax_h3_ref2va') {
      throw new Error('同种子精修需要内置 H3 的 4 步版本');
    }
    const original = take.inputs
      ? undefined
      : this.db
          .listOrders({
            seriesId,
            episodeId,
            canvasId,
            nodeId,
            statuses: ['Saved'],
          })
          .find((o) => o.inputFingerprint === take.inputFingerprint);
    const inputs = take.inputs ?? (original && takeInputs(original));
    if (!inputs) throw new Error('原版本没有保留生成参数，无法原样精修');
    const mode = take.mode ?? 'Ref2va';
    const fingerprint = await orderFingerprint(
      this.store.requireSeriesRoot(seriesId),
      take.providerId,
      take.modelId,
      {
        ...inputs,
        mode,
        seed: take.seed,
        steps: 4,
        prompt: take.prompt,
        modality: 'video',
        customWorkflowJson: null,
      },
    );
    if (fingerprint !== take.inputFingerprint)
      throw new Error('原始素材或参数已变化，请恢复原始素材后再精修');
    const providerId =
      take.providerId === 'colab-batch'
        ? this.db
            .listProviders()
            .find(
              (p) =>
                p.kind === 'comfyui' &&
                p.enabled &&
                p.config.endpoints?.some((ep) => ep.enabled && ep.baseUrl.trim()),
            )?.providerId
        : take.providerId;
    if (!providerId || this.db.getProvider(providerId)?.kind !== 'comfyui')
      throw new Error('请先配置支持 H3 的 ComfyUI 端点');
    return this.runWorkflow(
      seriesId,
      episodeId,
      {
        canvasId,
        nodeIds: [nodeId],
        steps: 8,
        count: 1,
        providerId,
        modelId: take.modelId,
      },
      undefined,
      {
        prompt: take.prompt,
        anchorIndex: inputs.anchorIndex,
        video: { ...inputs, mode, seed: take.seed, steps: 8 },
      },
    );
  }

  private pickFreeEndpoint(
    provider: ProviderConfigRecord,
    preferredEndpointId?: string | null,
  ): ComfyEndpointConfig | null {
    if (provider.kind !== 'comfyui') {
      return null;
    }
    const endpoints = (provider.config.endpoints ?? []).filter(
      (e) =>
        e.enabled &&
        e.baseUrl.trim() &&
        !(e.id.startsWith('colab-cli:') && this.colabPool?.isBusy(e.id.slice('colab-cli:'.length))),
    );
    if (preferredEndpointId) {
      const pref = endpoints.find((e) => e.id === preferredEndpointId);
      if (pref && (this.activeByEndpoint.get(`${provider.providerId}:${pref.id}`) ?? 0) === 0) {
        return pref;
      }
      return null;
    }
    for (const ep of endpoints) {
      const key = `${provider.providerId}:${ep.id}`;
      // Strictly concurrency = 1 per ComfyUI endpoint
      if ((this.activeByEndpoint.get(key) ?? 0) === 0) {
        return ep;
      }
    }
    return null;
  }

  private pumpQueue(): void {
    if (this.stopped) return;
    let i = 0;
    while (i < this.queue.length) {
      const item = this.queue[i];
      const order = this.db.getOrder(item.orderId);
      if (!order || order.status !== 'Prepared') {
        this.queue.splice(i, 1);
        continue;
      }
      const readiness = bindSavedOutputs(order, this.db);
      if (readiness === 'failed') {
        this.queue.splice(i, 1);
        this.failOrder(order, '上游任务未能保存媒体，已停止下游生成', 'dependency');
        i = 0;
        continue;
      }
      if (readiness === 'waiting' || this.pausedProviders.has(order.providerId)) {
        i += 1;
        continue;
      }
      const provider = this.db.getProvider(order.providerId);
      if (!provider || !provider.enabled) {
        this.failOrder(order, '媒体提供方已停用或不存在', 'other');
        this.queue.splice(i, 1);
        continue;
      }
      if (provider.kind === 'comfyui') {
        const preferredEp =
          typeof order.payload.preferredEndpointId === 'string' ? order.payload.preferredEndpointId : null;
        if (
          !provider.config.endpoints?.some(
            (e) => e.enabled && e.baseUrl.trim() && (!preferredEp || e.id === preferredEp),
          )
        ) {
          this.queue.splice(i, 1);
          this.failOrder(order, '指定的算力端点已离线或移除', 'dependency');
          i = 0;
          continue;
        }
        const ep = this.pickFreeEndpoint(provider, preferredEp);
        if (!ep) {
          i += 1;
          continue;
        }
        this.queue.splice(i, 1);
        void this.executeOrder(order, provider, ep);
      } else {
        const maxConcurrency = Math.max(1, Math.floor(provider.config.concurrency ?? 4));
        const key = `${provider.providerId}:cloud`;
        const active = this.activeByEndpoint.get(key) ?? 0;
        if (active >= maxConcurrency) {
          i += 1;
          continue;
        }
        this.queue.splice(i, 1);
        void this.executeOrder(order, provider, undefined);
      }
    }
  }

  private adjustActive(key: string, delta: number): void {
    const next = Math.max(0, (this.activeByEndpoint.get(key) ?? 0) + delta);
    this.activeByEndpoint.set(key, next);
    this.endpointLastActiveAt.set(key, Date.now());
  }

  private releaseSlot(orderId: string): void {
    const key = this.orderSlots.get(orderId);
    if (!key) return;
    this.orderSlots.delete(orderId);
    const session = this.sessionByOrder.get(orderId);
    if (session) {
      this.sessionByOrder.delete(orderId);
      this.colabPool?.markIdle(session, orderId);
    }
    this.adjustActive(key, -1);
    this.detachComfyMonitor(orderId);
    this.pumpQueue();
  }

  private async executeOrder(
    order: VideoOrderRecord,
    provider: ProviderConfigRecord,
    endpoint?: ComfyEndpointConfig,
  ): Promise<void> {
    if (this.stopped) return;
    const slotKey = endpoint ? `${provider.providerId}:${endpoint.id}` : `${provider.providerId}:cloud`;
    this.orderSlots.set(order.orderId, slotKey);
    this.adjustActive(slotKey, 1);
    let polling = false;
    const startedAt = Date.now();
    try {
      if (this.colabPool && endpoint?.id.startsWith('colab-cli:')) {
        const name = endpoint.id.slice('colab-cli:'.length);
        this.colabPool.markBusy(name, order.orderId);
        this.sessionByOrder.set(order.orderId, name);
      }
      const seriesRoot = this.store.requireSeriesRoot(order.seriesId);
      if (Array.isArray(order.payload.dependencies)) {
        const fp = await orderFingerprint(seriesRoot, order.providerId, order.modelId, {
          ...order.payload,
          dependencies: [],
        });
        if (this.stopped || this.db.getOrder(order.orderId)?.status !== 'Prepared') return;
        order.inputFingerprint = fp;
        this.db.updateOrder(order.orderId, { inputFingerprint: fp, payload: order.payload });
      }
      const impl = this.providers.getProvider(provider.kind);
      const ctx = await this.providers.buildContext(provider, endpoint);
      if (this.stopped || this.db.getOrder(order.orderId)?.status === 'Canceled') return;
      const p = order.payload;
      if(typeof p.castKey==='string'){
        const doc=await this.store.getCanvas(order.seriesId,order.episodeId,orderCanvasId(order));
        const node=doc.nodes.find(n=>n.id===order.nodeId);
        const current=node&&castBindings(node,doc,await this.store.generationContext(order.seriesId));
        if(this.stopped||this.db.getOrder(order.orderId)?.status!=='Prepared')return;
        if(!current||current.errors?.length||roleSignature(current.pins??[])!==p.castKey){
          this.failOrder(order,'排队期间人脸或声线发生变化，请核对后重新提交','dependency');return;
        }
      }
      if (typeof p.approvedLayout === 'string') {
        const current = await this.store.getCanvas(order.seriesId, order.episodeId, orderCanvasId(order));
        const shot = current.nodes.find((n) => n.id === order.nodeId);
        const context = await this.store.generationContext(order.seriesId);
        const mismatch = !shot?.shotMeta?.blocking || shot.review?.keyframe?.key !== p.approvedLayout;
        const errors = mismatch
          ? ['排队期间机位或审核版本已变化，请重新提交']
          : gateForGeneration(shot, current, seriesRoot, context);
        if (this.stopped || this.db.getOrder(order.orderId)?.status !== 'Prepared') return;
        if (errors.length) {
          this.failOrder(order, errors.join('；'), 'dependency');
          return;
        }
      }
      const motion = p.motion ? motionSchema.parse(p.motion) : undefined;
      // Persist the boundary before POST. A crash after this point may have incurred a charge.
      p.dispatchStarted = true;
      this.db.updateOrder(order.orderId, { endpointId: endpoint?.id ?? null, payload: p });
      const submitRes = await impl.submit(ctx, {
        clientId: order.orderId,
        modality: (p.modality as 'video' | 'image' | 'audio' | 'text') ?? 'video',
        modelId: order.modelId,
        prompt: String(p.prompt ?? ''),
        mode: p.mode as CanvasNode['video'] extends infer V
          ? V extends { mode: infer M }
            ? M
            : never
          : never,
        width: typeof p.width === 'number' ? p.width : 1344,
        height: typeof p.height === 'number' ? p.height : 768,
        fps: typeof p.fps === 'number' ? p.fps : 24,
        durationSec: Number(p.lengthFrames) / (Number(p.fps) || 24),
        anchorIndex: typeof p.anchorIndex === 'number' ? p.anchorIndex : undefined,
        motion: motion
          ? {
              ...motion,
              path: resolveAssetAbsPath(seriesRoot, motion.path),
              audioPath: motion.audioPath ? resolveAssetAbsPath(seriesRoot, motion.audioPath) : undefined,
              actionGuide: motion.actionGuide
                ? { ...motion.actionGuide, path: resolveAssetAbsPath(seriesRoot, motion.actionGuide.path) }
                : undefined,
            }
          : undefined,
        refVideoPaths: Array.isArray(p.refVideos)
          ? p.refVideos.map((rel) => resolveAssetAbsPath(seriesRoot, String(rel)))
          : [],
        lengthFrames: typeof p.lengthFrames === 'number' ? p.lengthFrames : 192,
        steps: order.steps ?? 4,
        seed: order.seed ?? 202601,
        nativeAudio: typeof p.nativeAudio === 'boolean' ? p.nativeAudio : true,
        refImagePaths: Array.isArray(p.refImages)
          ? p.refImages.map((x) => resolveAssetAbsPath(seriesRoot, String(x)))
          : [],
        refAudioPaths: Array.isArray(p.refAudios)
          ? p.refAudios.map((x) => resolveAssetAbsPath(seriesRoot, String(x)))
          : [],
        firstFramePath:
          typeof p.firstFrame === 'string' ? resolveAssetAbsPath(seriesRoot, p.firstFrame) : null,
        lastFramePath: typeof p.lastFrame === 'string' ? resolveAssetAbsPath(seriesRoot, p.lastFrame) : null,
        customWorkflowJson: typeof p.customWorkflowJson === 'string' ? p.customWorkflowJson : null,
      });
      if (this.stopped) return;

      if (this.db.getOrder(order.orderId)?.status === 'Canceled') {
        if (submitRes.kind === 'queued' && this.cancelAfterSubmit.has(order.orderId)) {
          await impl.cancel(ctx, submitRes.remoteTaskId, submitRes.pollMeta).catch(() => {});
        }
        return;
      }
      if (submitRes.kind === 'immediate') {
        const outputs = submitRes.outputs.filter((out) => out.kind === p.modality && out.data.length);
        if (!outputs.length) {
          throw new Error('提供方未返回匹配节点类型的媒体');
        }
        const succeeded = this.db.updateOrder(order.orderId, { status: 'Succeeded' });
        if (succeeded) this.emitOrder(succeeded);
        const savedRelPaths: string[] = [];
        for (let i = 0; i < outputs.length; i += 1) {
          const out = outputs[i];
          const relPath = mediaPath(order, i, out);
          const absPath = resolveAssetAbsPath(seriesRoot, relPath);
          await mkdir(dirname(absPath), { recursive: true });
          await writeFile(absPath, out.data);
          savedRelPaths.push(relPath);
        }
        if (this.stopped) return;
        await this.finalizeSavedOrder(order, endpoint?.id ?? null, savedRelPaths, Date.now() - startedAt);
        return;
      }

      const submitted = this.db.updateOrder(order.orderId, {
        endpointId: endpoint?.id ?? null,
        remoteTaskId: submitRes.remoteTaskId,
        status: 'Submitted',
        payload: submitRes.pollMeta ? { ...order.payload, pollMeta: submitRes.pollMeta } : order.payload,
      });
      if (submitted) {
        this.emitOrder(submitted);
        await this.store
          .setNodeRuntimeStatus(
            order.seriesId,
            order.episodeId,
            order.nodeId,
            'running',
            order.orderId,
            null,
            orderCanvasId(order),
          )
          .catch(() => {});
        if (this.stopped || !this.orderSlots.has(order.orderId)) return;
        if (provider.kind === 'comfyui' && endpoint?.baseUrl) {
          this.attachComfyMonitor(submitted, endpoint.baseUrl, submitRes.remoteTaskId);
        }
        this.schedulePoll(
          submitted.orderId,
          startedAt,
          provider.config.pollIntervalMs ?? 3000,
          pollTimeoutMs(submitted.modelId, submitted.endpointId, provider.config.pollTimeoutMs),
        );
        polling = true;
      }
    } catch (err) {
      if (this.stopped) return;
      const msg = err instanceof Error ? err.message : String(err);
      const category = msg.toLowerCase().includes('oom')
        ? 'oom'
        : msg.toLowerCase().includes('lora')
          ? 'missing_lora'
          : /http\s*(404|502|503|504)/i.test(msg)
            ? 'tunnel_http'
            : 'network';
      const current = this.db.getOrder(order.orderId);
      if (current && current.status !== 'Canceled') {
        const ambiguous =
          current.payload.dispatchStarted === true &&
          (current.status === 'Succeeded' ||
            /fetch failed|timeout|timed? out|aborted|socket hang up|ECONNRESET/i.test(msg));
        this.failOrder(
          current,
          ambiguous ? `${msg}，请到提供方核实扣费情况，应用不会自动重提` : msg,
          category,
          ambiguous ? 'TimeoutUnknown' : 'Failed',
        );
      }
    } finally {
      this.cancelAfterSubmit.delete(order.orderId);
      if (!polling) this.releaseSlot(order.orderId);
    }
  }

  private schedulePoll(orderId: string, startedAt: number, intervalMs: number, timeoutMs: number): void {
    const existing = this.activePollers.get(orderId);
    if (existing) clearTimeout(existing);
    if (this.stopped) {
      this.detachComfyMonitor(orderId);
      this.releaseSlot(orderId);
      return;
    }

    const updated = this.db.updateOrder(orderId, { status: 'Polling' });
    if (updated) this.emitOrder(updated);

    let readFailures = 0;
    let missingReads = 0;
    const tick = async (): Promise<void> => {
      this.activePollers.delete(orderId);
      if (this.stopped) {
        this.detachComfyMonitor(orderId);
        this.releaseSlot(orderId);
        return;
      }
      const order = this.db.getOrder(orderId);
      if (!order || order.status === 'Canceled' || order.status === 'Saved') {
        this.detachComfyMonitor(orderId);
        this.releaseSlot(orderId);
        return;
      }
      if (Date.now() - startedAt > timeoutMs) {
        this.detachComfyMonitor(orderId);
        this.failOrder(
          order,
          '轮询超时或隧道断连，可续查原订单，应用不会自动重提',
          'network',
          'TimeoutUnknown',
        );
        this.releaseSlot(orderId);
        return;
      }

      const provider = this.db.getProvider(order.providerId);
      if (!provider?.enabled || !order.remoteTaskId) {
        this.failOrder(order, '原提供方不可用或缺少远端任务 ID', 'dependency', 'TimeoutUnknown');
        this.releaseSlot(orderId);
        return;
      }
      const endpoint = order.endpointId
        ? provider.config.endpoints?.find((e) => e.id === order.endpointId)
        : undefined;
      if (provider.kind === 'comfyui' && (!endpoint?.enabled || !endpoint.baseUrl.trim())) {
        this.failOrder(order, '原端点已断开，请重新连接后续查', 'dependency', 'TimeoutUnknown');
        this.releaseSlot(orderId);
        return;
      }
      try {
        const impl = this.providers.getProvider(provider.kind);
        const ctx = await this.providers.buildContext(provider, endpoint);
        const pollRes = await impl.poll(
          ctx,
          order.remoteTaskId,
          order.payload.pollMeta as Record<string, unknown> | undefined,
        );
        if (this.stopped || this.db.getOrder(orderId)?.status !== 'Polling') return;

        // Retry only the read of an accepted ComfyUI job. Keep its slot and prompt ID,
        // and retain the original deadline and the existing unknown-outcome recovery.
        const transientRead =
          pollRes.status === 'failed' &&
          provider.kind === 'comfyui' &&
          (pollRes.category === 'network' ||
            (pollRes.category === 'tunnel_http' && /HTTP (?:408|429|5\d\d)\b/.test(pollRes.error)));
        // A job can leave /queue just after an empty /history read. Never infer a
        // runtime restart from one pair of non-atomic snapshots or re-post a prompt.
        missingReads = provider.kind === 'comfyui' && pollRes.status === 'not_found' ? missingReads + 1 : 0;
        if ((missingReads > 0 && missingReads < 3) || pollRes.status === 'pending' || (transientRead && readFailures < 2)) {
          readFailures = transientRead ? readFailures + 1 : 0;
          const t = setTimeout(() => void tick(), intervalMs * 2 ** readFailures);
          this.activePollers.set(orderId, t);
          return;
        }
        if (pollRes.status === 'not_found') {
          this.detachComfyMonitor(orderId);
          if (endpoint) this.db.clearEndpointUploads(order.providerId, endpoint.baseUrl);
          this.failOrder(
            order,
            '远端连续未查到这个任务。请先续查原任务，再决定是否重新生成。',
            'dependency',
            'ExpiredRuntime',
          );
          this.releaseSlot(orderId);
          return;
        }
        if (pollRes.status === 'failed') {
          this.detachComfyMonitor(orderId);
          if (pollRes.category === 'tunnel_http' || pollRes.category === 'network') {
            this.failOrder(
              order,
              `网络异常：${pollRes.error}（重连后可续查原任务）`,
              pollRes.category,
              'TimeoutUnknown',
            );
          } else {
            this.failOrder(order, pollRes.error, pollRes.category ?? 'other');
          }
          this.releaseSlot(orderId);
          return;
        }

        const outputs = pollRes.downloads.filter(
          (spec) => spec.kind === order.payload.modality || !order.payload.modality,
        );
        if (!outputs.length) {
          this.failOrder(order, '提供方未返回匹配节点类型的媒体', 'other');
          this.releaseSlot(orderId);
          return;
        }
        // Succeeded -> download and save Take
        const succ = this.db.updateOrder(orderId, { status: 'Succeeded', errorMessage: null });
        if (succ) this.emitOrder(succ);
        const seriesRoot = this.store.requireSeriesRoot(order.seriesId);
        const savedRelPaths: string[] = [];
        for (let i = 0; i < outputs.length; i += 1) {
          const spec = outputs[i];
          const relPath = mediaPath(order, i, spec);
          const absPath = resolveAssetAbsPath(seriesRoot, relPath);
          await impl.download(ctx, spec, absPath);
          if (this.stopped) return;
          savedRelPaths.push(relPath);
        }
        await this.finalizeSavedOrder(order, order.endpointId, savedRelPaths, Date.now() - startedAt);
      } catch (err) {
        if (this.stopped || this.db.getOrder(orderId)?.status === 'Canceled') return;
        const msg = err instanceof Error ? err.message : String(err);
        this.failOrder(order, msg, 'network', 'TimeoutUnknown');
      }
      if (this.stopped) return;
      this.detachComfyMonitor(orderId);
      this.releaseSlot(orderId);
    };

    const timer = setTimeout(() => void tick(), intervalMs);
    this.activePollers.set(orderId, timer);
  }

  private async finalizeSavedOrder(
    order: VideoOrderRecord,
    endpointId: string | null,
    savedRelPaths: string[],
    durationMs: number,
  ): Promise<void> {
    if (this.stopped) return;
    this.detachComfyMonitor(order.orderId);
    const seriesRoot = this.store.requireSeriesRoot(order.seriesId);
    const digest =
      savedRelPaths.length > 0 && existsSync(join(seriesRoot, savedRelPaths[0]))
        ? await sha256File(join(seriesRoot, savedRelPaths[0]))
        : '';
    if (this.stopped) return;
    const take: NodeTake = {
      takeId: uuidv7(),
      inputs: takeInputs(order),
      providerId: order.providerId,
      endpointId,
      modelId: order.modelId,
      mode: (order.payload.mode as NodeTake['mode']) ?? null,
      steps: order.steps,
      seed: order.seed,
      prompt: String(order.payload.prompt ?? ''),
      inputFingerprint: order.inputFingerprint,
      outputAssets: savedRelPaths,
      outputDigest: digest,
      durationMs,
      costUsd: order.estimatedUsd,
      computeUnits: order.estimatedCu,
      tags: [],
      origin: 'Online',
      createdAt: new Date().toISOString(),
    };
    const { skippedDuplicate } = await this.store.appendTake(
      order.seriesId,
      order.episodeId,
      order.nodeId,
      take,
      true,
      orderCanvasId(order),
    );
    if (skippedDuplicate) {
      await this.store.setNodeRuntimeStatus(
        order.seriesId,
        order.episodeId,
        order.nodeId,
        'completed',
        order.orderId,
        null,
        orderCanvasId(order),
        order.orderId,
      );
    }
    if (this.stopped) return;
    this.db.insertUsage({
      entryId: uuidv7(),
      seriesId: order.seriesId,
      episodeId: order.episodeId,
      orderId: order.orderId,
      providerId: order.providerId,
      modelId: order.modelId,
      modality: (order.payload.modality as 'video' | 'image' | 'audio' | 'text') ?? 'video',
      durationMs,
      estimatedCu: order.estimatedCu,
      costUsd: order.estimatedUsd,
      createdAt: Date.now(),
    });
    const saved = this.db.updateOrder(order.orderId, {
      status: 'Saved',
      payload: { ...order.payload, outputAssets: savedRelPaths },
      endpointId,
      errorMessage: null,
    });
    this.failStreak.delete(order.providerId);
    if (saved) this.emitOrder(saved);
  }

  private failOrder(
    order: VideoOrderRecord,
    message: string,
    category: string,
    status: 'Failed' | 'TimeoutUnknown' | 'ExpiredRuntime' = 'Failed',
  ): void {
    this.detachComfyMonitor(order.orderId);
    if (this.stopped) return;
    const updated = this.db.updateOrder(order.orderId, { status, errorMessage: message });
    if (updated) {
      void this.store
        .setNodeRuntimeStatus(
          order.seriesId,
          order.episodeId,
          order.nodeId,
          'failed',
          order.orderId,
          message,
          orderCanvasId(order),
          order.orderId,
        )
        .catch(() => {})
        .then(() => {
          if (!this.stopped && this.db.getOrder(order.orderId)?.status === status) this.emitOrder(updated);
        });
    }

    const provider = this.db.getProvider(order.providerId);
    if (category === 'dependency') return;
    const threshold = provider?.config.failFastThreshold ?? 2;
    const prev = this.failStreak.get(order.providerId);
    const nextCount = prev && prev.category === category ? prev.count + 1 : 1;
    this.failStreak.set(order.providerId, { category, count: nextCount });
    if (nextCount >= threshold) {
      this.pausedProviders.add(order.providerId);
      const ev: QueuePausedEvent = {
        providerId: order.providerId,
        category,
        consecutiveFailures: nextCount,
        lastError: message,
      };
      this.emit('queuePaused', ev);
    }
  }

  resumeProviderQueue(providerId: string): void {
    this.pausedProviders.delete(providerId);
    this.failStreak.delete(providerId);
    this.pumpQueue();
  }

  resumePollingOrder(orderId: string): VideoOrderRecord | null {
    const order = this.db.getOrder(orderId);
    if (this.stopped || this.orderSlots.has(orderId) || !order || !order.remoteTaskId) {
      return order;
    }
    if (order.status === 'ExpiredRuntime') {
      // Retrieving an older result must not replace a newer cut on the same node.
      const [latest] = this.db.listOrders({
        seriesId: order.seriesId, episodeId: order.episodeId, canvasId: orderCanvasId(order),
        nodeId: order.nodeId, limit: 1,
      });
      if (latest?.orderId !== orderId) throw Error('本镜已有更新的任务，不能用旧任务覆盖');
    }
    if (!['TimeoutUnknown', 'ExpiredRuntime', 'Submitted', 'Polling'].includes(order.status)) {
      return order;
    }
    const provider = this.db.getProvider(order.providerId);
    const ep = provider?.config.endpoints?.find((e) => e.id === order.endpointId);
    const blocked = (message: string) => {
      const updated = this.db.updateOrder(orderId, {
        status: order.status === 'ExpiredRuntime' ? 'ExpiredRuntime' : 'TimeoutUnknown', errorMessage: message,
      });
      if (updated) this.emitOrder(updated);
      return updated;
    };
    if (!provider?.enabled || (provider.kind === 'comfyui' && (!ep?.enabled || !ep.baseUrl.trim()))) {
      return blocked('原提供方或端点不可用，请重新连接后续查');
    }
    const slotKey = `${order.providerId}:${order.endpointId ?? 'cloud'}`;
    const limit = ep ? 1 : Math.max(1, Math.floor(provider.config.concurrency ?? 4));
    if ((this.activeByEndpoint.get(slotKey) ?? 0) >= limit)
      return blocked('端点繁忙，请在当前任务完成后续查');
    if (this.colabPool && ep?.id.startsWith('colab-cli:')) {
      const name = ep.id.slice('colab-cli:'.length);
      try {
        this.colabPool.markBusy(name, orderId);
        this.sessionByOrder.set(orderId, name);
      } catch (err) {
        return blocked(err instanceof Error ? err.message : String(err));
      }
    }
    this.orderSlots.set(orderId, slotKey);
    this.adjustActive(slotKey, 1);
    const updated = this.db.updateOrder(orderId, { status: 'Polling', errorMessage: null });
    if (updated) {
      void this.store
        .setNodeRuntimeStatus(
          order.seriesId,
          order.episodeId,
          order.nodeId,
          'running',
          orderId,
          null,
          orderCanvasId(order),
        )
        .catch(() => {});
      if (ep) this.attachComfyMonitor(updated, ep.baseUrl, order.remoteTaskId);
      this.schedulePoll(
        orderId,
        Date.now(),
        provider.config.pollIntervalMs ?? 3000,
        pollTimeoutMs(updated.modelId, updated.endpointId, provider.config.pollTimeoutMs),
      );
    } else this.releaseSlot(orderId);
    return updated;
  }

  async hotSwapEndpointUrl(
    providerId: string,
    endpointId: string,
    newBaseUrl: string,
  ): Promise<{ provider: ProviderConfigRecord; resumedOrderIds: string[] }> {
    const record = this.db.getProvider(providerId);
    if (!record) throw new Error(`未找到提供方：${providerId}`);
    const endpoints = record.config.endpoints ?? [];
    const ep = endpoints.find((e) => e.id === endpointId);
    if (!ep) throw new Error(`未找到端点：${endpointId}`);
    const parsed = assertSafeEndpointUrl(newBaseUrl, ep.allowLanHttp);
    if (parsed.search || parsed.hash) throw new Error('ComfyUI 地址不能包含查询参数或片段');
    ep.baseUrl = parsed.toString().replace(/\/+$/, '');
    ep.enabled = true;
    this.db.clearEndpointUploads(providerId, ep.baseUrl);
    ep.lastProbe = null;
    const updated: ProviderConfigRecord = { ...record, updatedAt: Date.now() };
    this.db.upsertProvider(updated);
    this.providers.invalidateModelCache(providerId);
    this.pausedProviders.delete(providerId);
    this.failStreak.delete(providerId);

    const resumedOrderIds: string[] = [];
    const unknown = this.db.listOrdersByProvider(providerId, ['TimeoutUnknown']);
    for (const ord of unknown) {
      if (ord.endpointId === endpointId && this.resumePollingOrder(ord.orderId)?.status === 'Polling') {
        resumedOrderIds.push(ord.orderId);
      }
    }
    this.pumpQueue();
    return { provider: updated, resumedOrderIds };
  }

  async cancelOrder(orderId: string, cancelRemote = true): Promise<VideoOrderRecord | null> {
    const order = this.db.getOrder(orderId);
    if (!order || !['Prepared', 'Submitted', 'Polling', 'TimeoutUnknown'].includes(order.status))
      return order;
    // Mark locally before awaiting I/O. A late submit/poll must not revive a canceled job.
    const submitting = order.status === 'Prepared' && this.orderSlots.has(orderId);
    if (submitting && cancelRemote) this.cancelAfterSubmit.add(orderId);
    const updated = this.db.updateOrder(orderId, { status: 'Canceled', errorMessage: null });
    if (updated) this.emitOrder(updated);
    const timer = this.activePollers.get(orderId);
    if (timer) {
      clearTimeout(timer);
      this.activePollers.delete(orderId);
    }
    this.detachComfyMonitor(orderId);
    const qIdx = this.queue.findIndex((q) => q.orderId === orderId);
    if (qIdx >= 0) {
      this.queue.splice(qIdx, 1);
    }
    if (
      cancelRemote &&
      order.remoteTaskId &&
      ['Submitted', 'Polling', 'TimeoutUnknown'].includes(order.status)
    ) {
      const provider = this.db.getProvider(order.providerId);
      const ep = provider?.config.endpoints?.find((e) => e.id === order.endpointId);
      const remoteTaskId = order.remoteTaskId;
      const remote =
        provider?.enabled && (provider.kind !== 'comfyui' || (ep?.enabled && ep.baseUrl.trim()))
          ? await this.providers
              .buildContext(provider, ep)
              .then((ctx) =>
                this.providers
                  .getProvider(provider.kind)
                  .cancel(ctx, remoteTaskId, order.payload.pollMeta as Record<string, unknown>),
              )
              .catch(() => null)
          : null;
      if (!remote?.canceled && !this.stopped) {
        const message = '本地已取消，远端未确认停止，请检查提供方任务队列';
        this.db.updateOrder(orderId, { errorMessage: message });
        if (updated) updated.errorMessage = message;
      }
    }
    if (!submitting) {
      this.releaseSlot(orderId);
      this.pumpQueue();
    }
    await this.store
      .setNodeRuntimeStatus(
        order.seriesId,
        order.episodeId,
        order.nodeId,
        'idle',
        null,
        null,
        orderCanvasId(order),
        orderId,
      )
      .catch(() => {});
    if (updated && !this.stopped) this.emitOrder(updated);
    return updated;
  }

  getQueueSnapshot(): { queuedCount: number; pausedProviders: string[] } {
    return {
      queuedCount: this.queue.length,
      pausedProviders: [...this.pausedProviders],
    };
  }

  shutdown(): void {
    this.stopped = true;
    if (this.idleWatchdogTimer) {
      clearInterval(this.idleWatchdogTimer);
      this.idleWatchdogTimer = null;
    }
    for (const timer of this.activePollers.values()) {
      clearTimeout(timer);
    }
    this.activePollers.clear();
    this.orderSlots.clear();
    this.cancelAfterSubmit.clear();
    for (const orderId of [...this.activeComfyMonitors.keys()]) {
      this.detachComfyMonitor(orderId);
    }
  }
}

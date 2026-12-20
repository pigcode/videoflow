import { setTimeout as delay } from 'node:timers/promises';
import { localPortrait, preparePortrait, type PortraitDraft } from '../media/portrait';
import { registerRecording } from '../media/window-recording';
import { checkWebComfy } from '../compute/colab-web';
import { a100Notebook } from '../compute/a100';
import { constants as bufferLimits } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import { z } from 'zod';
import {
  IPC,
  type AppHealth,
  type ColabSessionPoolSnapshot,
  type DbRoundtripResult,
  type InteractiveStory,
  type RemakeDocument,
  type Stage3DScene,
} from '@shared/ipc';
import { uuidv7 } from '@shared/ids';
import type {
  CanvasMutationOp,
  CanvasNode,
  ColabGpuTier,
  EntityMutationOp,
  FfmpegStatus,
  MediaProbeInfo,
  NodeTake,
  ProviderConfigData,
  ProviderKind,
  SubtitleMode,
} from '@shared/studio-types';
import { gpuCuPerHour, sanitizeSessionName, type ColabCliRunner } from '../compute/colab-cli';
import { ColabSessionPool } from '../compute/colab-pool';
import type { VideoFlowDb } from '../db';
import type { AgentWorkerClient } from '../director/agent-client';
import type { DirectorRuntime } from '../director/runtime';
import {
  exportInteractiveHtml,
  exportInteractiveZip,
  loadInteractiveStory,
  saveInteractiveStory,
  simulatePlaythrough,
  validateInteractiveStory,
} from '../interactive/engine';
import {
  currentPlatformKey,
  detectSceneCuts,
  downloadManagedFfmpeg,
  extractAudioClip,
  extractFrame,
  frameFileName,
  loadFfmpegManifest,
  prepareRehearsal,
  probeCapabilities,
  probeMedia,
  resolveFfmpeg,
  type SubtitlePngRenderer,
} from '../media/ffmpeg';
import type { ShotBridgeRequest } from '@shared/shot-bridge';
import { prepareShotBridge } from '../media/shot-bridge';
import { exportEpisodeMedia, type ExportOptions } from '../media/episode-export';
import type { LocalMcpServer } from '../mcp/server';
import { exportBatchPackage, importBatchOutputs } from '../orders/batch';
import { preflightShot, resolveNodeInputs } from '../orders/fingerprint';
import type { OrderManager } from '../orders/manager';
import { searchCuratedModels } from '../providers/catalog';
import { guessMimeType } from '../protocol/media-path';
import { assertSafeEndpointUrl } from '../providers/types';
import type { ProviderRegistry } from '../providers/registry';
import {
  buildRemakeShots,
  compileRemakeToCanvasNodes,
  loadRemakeDocument,
  saveRemakeDocument,
} from '../remake/engine';
import { repairShot } from '../continuity/repair';
import { nextStagePosition, repairSchema } from '@shared/continuity';
import {inspectLocalDirector} from '../stage3d/local-director';
import {draftsIn} from '../director/writing';
import {modelKey,effortKey,routingSchema,writerOnly,localWriter,apiWriter} from '@shared/director-choice';
import {registerSpaces} from '../space/ipc';
import {registerFrames} from '../keyframes/ipc';
import {registerControl} from '../control/ipc';
import { registerDesk } from '../stage3d/ipc';
import { makeReviews } from '../continuity/service';
import type { SecretStore } from '../secrets';
import {
  listStage3DScenes,
  loadStage3DScene,
  probeSculta,
  saveStage3DScene,
  saveStage3DSnapshot,
} from '../stage3d/service';
import { exportSeriesZip, importOpenTvProject } from '../studio/import-export';
import { resolveAssetAbsPath, type StudioStore } from '../studio/store';
import {
  buildTemplateApplyOps,
  listWorkflowTemplates,
  saveCanvasAsTemplate,
} from '../studio/templates';

const detectSchema = z.object({
  adapterId: z.string().min(1).max(64),
  config: z.record(z.string(), z.unknown()).optional(),
});

const approvalResolutionSchema = z.object({
  decision: z.enum(['allow-once', 'allow-for-session', 'deny']),
  autoApproved: z.boolean().optional(),
  reason: z.string().nullable().optional(),
  updatedInput: z.unknown().optional(),
  updatedPermissions: z.unknown().optional(),
});

const questionResolutionSchema = z.object({
  answered: z.boolean(),
  answers: z
    .array(
      z.object({
        questionId: z.string(),
        selected: z.array(z.string()).optional(),
        customText: z.string().nullable().optional(),
      }),
    )
    .optional(),
  reason: z.string().nullable().optional(),
});

const resolveInteractionSchema = z.object({
  requestId: z.string().min(1).max(128),
  response: z.union([approvalResolutionSchema, questionResolutionSchema]),
});

export interface IpcDeps {
  takeWebLaunch?: () => boolean;
  db: VideoFlowDb;
  secrets: SecretStore;
  store: StudioStore;
  providers: ProviderRegistry;
  orders: OrderManager;
  director: DirectorRuntime;
  mcpServer: LocalMcpServer;
  agentClient: AgentWorkerClient;
  subtitleRenderer: SubtitlePngRenderer;
  resourcesDir: string;
  reviewWorkerPath?: string;
  managedFfmpegDir: string;
  getFfmpegStatus: () => Promise<FfmpegStatus>;
  colabRunner?: ColabCliRunner;
  colabPool?: ColabSessionPool;
  setColabPool?: (pool: ColabSessionPool) => void;
}

function broadcast(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

export function registerIpcHandlers(deps: IpcDeps) {
  const {
    db,
    secrets,
    store,
    providers,
    orders,
    director,
    mcpServer,
    agentClient,
    subtitleRenderer,
    resourcesDir,
    managedFfmpegDir,
  } = deps;

  registerRecording(deps.getFfmpegStatus);

  // Wire push events -> Renderer
  orders.on('order', (order) => broadcast(IPC.evOrdersUpdated, order));
  orders.on('queuePaused', (ev) => broadcast(IPC.evQueuePaused, ev));
  orders.on('poolIdle', (ev) => broadcast(IPC.evPoolIdle, ev));
  orders.on('preview', (payload) => broadcast(IPC.evComfyPreview, payload));
  director.on('event', (ev) => broadcast(IPC.evDirectorEvent, ev));
  director.on('runStatus', (ev) => broadcast(IPC.evDirectorRunStatus, ev));
  director.on('interaction', (payload) => broadcast(IPC.agentInteraction, payload));
  director.on('spendApproval', (req) => broadcast(IPC.evDirectorSpendApproval, req));

  ipcMain.handle(IPC.appHealth, async (): Promise<AppHealth> => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    userDataDir: app.getPath('userData'),
    defaultSeriesRoot: store.getDefaultSeriesRoot(),
    secretsEncrypted: secrets.isEncrypted(),
    db: db.getStatus(),
    mcp: mcpServer.getStatus(),
    workerCrashCount: agentClient.crashCount,
  }));

  ipcMain.handle(IPC.appSetTheme, (_e, mode: 'dark' | 'light' | 'system') => {
    const safeMode = mode === 'light' || mode === 'system' ? mode : 'dark';
    nativeTheme.themeSource = safeMode;
    db.setSetting('ui.theme', safeMode);
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        const isDark = safeMode === 'dark' || (safeMode === 'system' && nativeTheme.shouldUseDarkColors);
        win.setBackgroundColor(isDark ? '#131313' : '#f5f5f7');
      }
    }
  });

  ipcMain.handle(IPC.dbRoundtrip, (): DbRoundtripResult => {
    const key = 'phase0.ui_roundtrip';
    const value = { checkedAt: new Date().toISOString(), nonce: randomUUID() };
    db.setSetting(key, value);
    const read = db.getSetting<typeof value>(key);
    return {
      key,
      value,
      matched: read?.checkedAt === value.checkedAt && read?.nonce === value.nonce,
    };
  });

  ipcMain.handle(IPC.mcpStatus, () => mcpServer.getStatus());

  // ---- Dialogs & shell ----
  ipcMain.handle(IPC.dialogOpenDirectory, async (_e, title?: string) => {
    const res = await dialog.showOpenDialog({
      title: title || '选择文件夹',
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : (res.filePaths[0] ?? null);
  });

  ipcMain.handle(
    IPC.dialogOpenFile,
    async (_e, opts?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }) => {
      const res = await dialog.showOpenDialog({
        title: opts?.title || '选择文件',
        properties: ['openFile'],
        filters: opts?.filters,
      });
      return res.canceled ? null : (res.filePaths[0] ?? null);
    },
  );

  ipcMain.handle(
    IPC.dialogSaveFile,
    async (_e, opts?: { title?: string; defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }> }) => {
      const res = await dialog.showSaveDialog({
        title: opts?.title || '保存文件',
        defaultPath: opts?.defaultPath,
        filters: opts?.filters,
      });
      return res.canceled ? null : (res.filePath ?? null);
    },
  );

  ipcMain.handle(
    IPC.shellRevealInFolder,
    (_e, target: { absPath?: string; seriesId?: string; relPath?: string }) => {
      const p = target.absPath
        ? target.absPath
        : target.seriesId && target.relPath
          ? resolveAssetAbsPath(store.requireSeriesRoot(target.seriesId), target.relPath)
          : null;
      if (!p || !existsSync(p)) return false;
      shell.showItemInFolder(p);
      return true;
    },
  );

  // ---- Settings ----
  ipcMain.handle(IPC.settingsGet, (_e, key: string) => db.getSetting(String(key)));
  ipcMain.handle(IPC.settingsSet, (_e, key: string, value: unknown) => {
    db.setSetting(String(key), value);
  });

  // ---- Series & Episode ----
  ipcMain.handle(IPC.seriesList, () => store.refreshSeriesStatuses());
  ipcMain.handle(
    IPC.seriesCreate,
    (_e, opts: { name: string; parentDir?: string; aspectRatio?: '16:9' | '9:16' | '1:1' }) =>
      store.createSeries(opts),
  );
  ipcMain.handle(IPC.seriesLink, (_e, rootPath: string, name?: string) =>
    store.linkSeries(rootPath, name),
  );
  ipcMain.handle(IPC.seriesRelocate, (_e, seriesId: string, newRootPath: string) =>
    store.relocateSeries(seriesId, newRootPath),
  );
  ipcMain.handle(IPC.seriesDelete, (_e, seriesId: string) => db.deleteSeries(seriesId));
  ipcMain.handle(IPC.seriesGetDetail, (_e, seriesId: string) => store.getSeriesDetail(seriesId));
  ipcMain.handle(IPC.seriesReadBible, (_e, seriesId: string) => store.readBible(seriesId));
  ipcMain.handle(IPC.seriesWriteBible, (_e, seriesId: string, content: string) =>
    store.writeBible(seriesId, content),
  );
  ipcMain.handle(IPC.seriesExportZip, (_e, seriesId: string, outZipPath: string) =>
    exportSeriesZip(store.requireSeriesRoot(seriesId), outZipPath),
  );
  ipcMain.handle(
    IPC.seriesImportOpenTv,
    (_e, seriesId: string, openTvDir: string, episodeTitle?: string) =>
      importOpenTvProject(store, seriesId, openTvDir, episodeTitle),
  );
  ipcMain.handle(IPC.seriesEnsureInbox, () => store.ensureInboxSeries());

  ipcMain.handle(IPC.episodeCreate, (_e, seriesId: string, title: string) =>
    store.createEpisode(seriesId, title),
  );
  ipcMain.handle(IPC.episodeGet, (_e, seriesId: string, episodeId: string) =>
    store.getEpisode(seriesId, episodeId),
  );
  ipcMain.handle(
    IPC.episodeMove,
    async (
      _e,
      opts: { fromSeriesId: string; episodeId: string; toSeriesId: string },
    ) => {
      const res = await store.moveEpisode(opts);
      if (res.copiedLibraryFiles > 0) {
        broadcast(IPC.evCanvasUpdated, { seriesId: opts.toSeriesId, kind: 'entities' });
      }
      return res;
    },
  );
  ipcMain.handle(
    IPC.episodeUpdateMaster,
    (_e, seriesId: string, episodeId: string, patch: Record<string, unknown>) =>
      store.updateEpisodeMaster(seriesId, episodeId, patch),
  );
  const episodeIdRe = /^[a-zA-Z0-9._-]{1,128}$/;
  const resolveEpisodeDir = (seriesId: string, episodeId: string): { root: string; episodeDir: string } => {
    if (!episodeIdRe.test(episodeId) || episodeId === '.' || episodeId === '..') {
      throw new Error(`非法单集 ID：${episodeId}`);
    }
    const root = store.requireSeriesRoot(seriesId);
    return { root, episodeDir: resolveAssetAbsPath(root, `episodes/${episodeId}`) };
  };

  ipcMain.handle(IPC.episodeGetCanvas, (_e, seriesId: string, episodeId: string, canvasId?: string) =>
    store.getCanvas(seriesId, episodeId, canvasId),
  );
  ipcMain.handle(
    IPC.episodeMutateCanvas,
    (
      _e,
      seriesId: string,
      episodeId: string,
      expectedRevision: string,
      ops: CanvasMutationOp[],
      canvasId?: string,
    ) => store.mutateCanvas(seriesId, episodeId, expectedRevision, ops, canvasId),
  );

  // ---- Multi-sub-canvas ----
  ipcMain.handle(IPC.canvasList, (_e, seriesId: string, episodeId: string) =>
    store.listCanvases(seriesId, episodeId),
  );
  ipcMain.handle(IPC.canvasCreate, (_e, seriesId: string, episodeId: string, title: string) =>
    store.createCanvas(seriesId, episodeId, title),
  );
  ipcMain.handle(
    IPC.canvasRename,
    (_e, seriesId: string, episodeId: string, canvasId: string, title: string) =>
      store.renameCanvas(seriesId, episodeId, canvasId, title),
  );
  ipcMain.handle(IPC.canvasDelete, (_e, seriesId: string, episodeId: string, canvasId: string) =>
    store.deleteCanvas(seriesId, episodeId, canvasId),
  );

  // ---- Recycle bin ----
  ipcMain.handle(IPC.episodeTrash, (_e, seriesId: string, episodeId: string) =>
    store.trashEpisode(seriesId, episodeId),
  );
  ipcMain.handle(IPC.episodeListTrashed, (_e, seriesId: string) =>
    store.listTrashedEpisodes(seriesId),
  );
  ipcMain.handle(IPC.episodeRestore, (_e, seriesId: string, episodeId: string) =>
    store.restoreEpisode(seriesId, episodeId),
  );
  ipcMain.handle(IPC.episodePurge, (_e, seriesId: string, episodeId: string) =>
    store.purgeTrashedEpisode(seriesId, episodeId),
  );

  // ---- Workflow templates ----
  ipcMain.handle(IPC.templatesList, (_e, seriesId?: string | null) => {
    const seriesRoot = seriesId ? store.requireSeriesRoot(seriesId) : null;
    return listWorkflowTemplates(resourcesDir, seriesRoot);
  });
  ipcMain.handle(
    IPC.templatesSave,
    async (
      _e,
      seriesId: string,
      episodeId: string,
      opts: { name: string; description?: string; category?: string; canvasId?: string },
    ) => {
      const seriesRoot = store.requireSeriesRoot(seriesId);
      const canvas = await store.getCanvas(seriesId, episodeId, opts.canvasId);
      return saveCanvasAsTemplate(seriesRoot, canvas, {
        name: opts.name,
        description: opts.description,
        category: opts.category,
      });
    },
  );
  ipcMain.handle(
    IPC.templatesApply,
    async (
      _e,
      seriesId: string,
      episodeId: string,
      templateId: string,
      opts?: { canvasId?: string; offset?: { x: number; y: number } },
    ) => {
      const seriesRoot = store.requireSeriesRoot(seriesId);
      const templates = await listWorkflowTemplates(resourcesDir, seriesRoot);
      const template = templates.find((t) => t.id === templateId);
      if (!template) {
        throw new Error(`未找到工作流模板：${templateId}`);
      }
      const canvas = await store.getCanvas(seriesId, episodeId, opts?.canvasId);
      const ops = buildTemplateApplyOps(template, opts?.offset);
      const res = await store.mutateCanvas(seriesId, episodeId, canvas.revision, ops, opts?.canvasId);
      return { episode: res.episode, canvas: res.canvas };
    },
  );

  // ---- Entities & Casting ----
  ipcMain.handle(IPC.entitiesList, (_e, seriesId: string) => store.listEntities(seriesId));
  const portraits = new WeakMap<Electron.WebContents,PortraitDraft>();
  ipcMain.handle(IPC.portraitPreview,async ({sender},seriesId:string,request:unknown)=>{
    portraits.delete(sender);
    const draft=await preparePortrait(store,seriesId,request,(path,crop)=>localPortrait(resourcesDir,path,crop));
    portraits.set(sender,draft);
    return {token:draft.token,preview:'data:image/png;base64,'+draft.bytes.toString('base64')};
  });
  ipcMain.handle(IPC.portraitChoose, async ({sender},token:string,apply:boolean)=>{
    const draft=portraits.get(sender);
    if(!draft||draft.token!==token)throw Error('预览已过期，请重新去背景');
    portraits.delete(sender);
    if(apply!==true)return null;
    const result=await store.acceptPortrait(draft);
    broadcast(IPC.evCanvasUpdated,{seriesId:draft.seriesId,kind:'entities'});
    return result;
  });
  ipcMain.handle(IPC.characterEdit,async (_e,seriesId:string,edits:unknown)=>{
    const doc=await store.editCharacters(seriesId,edits);
    broadcast(IPC.evCanvasUpdated,{seriesId,kind:'entities'});return doc;
  });
  ipcMain.handle(IPC.entitiesMutate, async (_e, seriesId: string, op: EntityMutationOp) => {
    const doc=await store.mutateEntity(seriesId,op);
    broadcast(IPC.evCanvasUpdated,{seriesId,kind:'entities'});return doc;
  });
  ipcMain.handle(IPC.entitiesListBatches, (_e, seriesId: string) => store.listCastBatches(seriesId));
  ipcMain.handle(
    IPC.entitiesImportFolder,
    (_e, seriesId: string, folderPath: string, label?: string) =>
      store.importFolderToBatch(seriesId, folderPath, label),
  );
  ipcMain.handle(
    IPC.entitiesSetBatchStatus,
    (_e, seriesId: string, batchId: string, status: 'active' | 'archived') =>
      store.setCastBatchStatus(seriesId, batchId, status),
  );
  ipcMain.handle(
    IPC.entitiesToggleBatchItemStar,
    (_e, seriesId: string, batchId: string, itemId: string, starred: boolean) =>
      store.toggleBatchItemStar(seriesId, batchId, itemId, starred),
  );
  ipcMain.handle(
    IPC.entitiesImportAsset,
    (
      _e,
      opts: {
        seriesId: string;
        sourcePath: string;
        target: 'batch' | 'scenes' | 'broll' | 'voices' | 'cast' | 'episode_keyframe' | 'episode_clip' | 'episode_audio';
        batchId?: string;
        entityId?: string;
        episodeId?: string;
      },
    ) => store.importAssetFile(opts.seriesId, opts),
  );
  ipcMain.handle(
    IPC.entitiesPromoteAsset,
    async (
      _e,
      opts: {
        seriesId: string;
        relPath: string;
        target: 'scenes' | 'broll' | 'voices';
        label?: string;
      },
    ) => {
      const res = await store.promoteAssetToLibrary(opts);
      broadcast(IPC.evCanvasUpdated, { seriesId: opts.seriesId, kind: 'entities' });
      return res;
    },
  );
  ipcMain.handle(
    IPC.entitiesRecycleTakeToBroll,
    (_e, seriesId: string, episodeId: string, nodeId: string, takeId: string, label?: string, canvasId?: string) =>
      store.recycleTakeToBroll(seriesId, episodeId, nodeId, takeId, label, canvasId),
  );
  ipcMain.handle(IPC.entitiesFindUsages, (_e, seriesId: string, relPath: string) =>
    store.findAssetUsages(seriesId, relPath),
  );

  // ---- Curated model catalog ----
  ipcMain.handle(IPC.catalogListModels, (_e, query?: string) =>
    searchCuratedModels(typeof query === 'string' ? query : ''),
  );

  // ---- Providers ----
  ipcMain.handle(IPC.providersList, () => providers.listConfigs());
  ipcMain.handle(
    IPC.providersUpsert,
    async (
      _e,
      input: {
        providerId: string;
        kind: ProviderKind;
        label: string;
        enabled: boolean;
        config: ProviderConfigData;
        endpointAuth?: { endpointId: string; value: string };
        secretValue?: string | null;
        clearSecret?: boolean;
      },
    ) => {
      const existing = db.getProvider(input.providerId);
      if (existing && existing.kind !== input.kind) throw new Error('同一配置不能更换提供方类型');
      if (input.config.baseUrl) {
        const url = assertSafeEndpointUrl(input.config.baseUrl, input.config.allowLanHttp);
        if (url.search || url.hash) throw new Error('请使用不含查询参数或片段的 API 地址');
        if (existing?.secretRef && existing.config.baseUrl && new URL(existing.config.baseUrl).origin !== url.origin &&
            !input.clearSecret && !input.secretValue?.trim()) {
          throw new Error('API 域名或端口已变更，请重新输入密钥或勾选清除原密钥');
        }
      }
      for (const ep of input.config.endpoints ?? []) {
        if (ep.baseUrl) assertSafeEndpointUrl(ep.baseUrl, ep.allowLanHttp);
        else ep.enabled = false;
        // The renderer can specify a header name, never another account's credential reference.
        const previous = existing?.config.endpoints?.find(candidate => candidate.id === ep.id);
        ep.authHeaderSecretRef = previous?.authHeaderSecretRef ?? null;
        if (input.endpointAuth?.endpointId === ep.id) {
          const ref = `endpoint:${input.providerId}:${ep.id}`;
          const value = input.endpointAuth.value.trim();
          if (value) await secrets.set(ref, value);
          else await secrets.delete(ref);
          ep.authHeaderSecretRef = value ? ref : null;
        }
      }
      let secretRef = existing?.secretRef ?? null;
      if (input.clearSecret && secretRef) {
        await secrets.delete(secretRef);
        secretRef = null;
      } else if (typeof input.secretValue === 'string' && input.secretValue.trim() !== '') {
        secretRef = secretRef ?? `provider:${input.providerId}`;
        await secrets.set(secretRef, input.secretValue.trim());
      }
      const record = {
        providerId: input.providerId,
        kind: input.kind,
        label: input.label,
        enabled: input.enabled,
        config: input.config,
        secretRef,
        updatedAt: Date.now(),
      };
      db.upsertProvider(record);
      providers.invalidateModelCache(input.providerId);
      return {
        ...record,
        hasSecret: secretRef ? secrets.has(secretRef) : false,
      };
    },
  );
  ipcMain.handle(IPC.providersDelete, async (_e, providerId: string) => {
    const existing = db.getProvider(providerId);
    if (existing?.secretRef) await secrets.delete(existing.secretRef);
    providers.invalidateModelCache(providerId);
    return db.deleteProvider(providerId);
  });
  ipcMain.handle(IPC.providersProbe, (_e, providerId: string, endpointId?: string) =>
    providers.probe(providerId, endpointId),
  );
  ipcMain.handle(IPC.providersListModels, (_e, providerId: string, forceRefresh?: boolean) =>
    providers.listModels(providerId, forceRefresh),
  );
  ipcMain.handle(
    IPC.providersHotSwapEndpoint,
    (_e, providerId: string, endpointId: string, newBaseUrl: string) =>
      orders.hotSwapEndpointUrl(providerId, endpointId, newBaseUrl),
  );
  ipcMain.handle(IPC.providersExportColabNotebook, async (_e, destPath: string) => {
    const src = join(resourcesDir, 'templates', 'colab_minimax_h3_batch.ipynb');
    await copyFile(src, destPath);
    return { destPath };
  });

  // ---- Colab CLI & plugin runner ----
  const syncColabCliEndpoint = (name: string, gpu: ColabGpuTier, baseUrl: string | null, enabled: boolean, rate?: number | null) => {
    const all = db.listProviders();
    const target = all.find((p) => p.kind === 'comfyui') ?? null;
    const epId = `colab-cli:${name}`;
    if (!target) {
      if (!enabled || !baseUrl) return;
      db.upsertProvider({
        providerId: 'comfyui-h3-pool',
        kind: 'comfyui',
        label: 'Google Colab ComfyUI 工作池',
        enabled: true,
        config: {
          endpoints: [
            {
              id: epId,
              label: `Colab CLI · ${name} (${gpu})`,
              baseUrl,
              cuPerHour: rate ?? gpuCuPerHour(gpu),
              enabled: true,
            },
          ],
        },
        secretRef: null,
        updatedAt: Date.now(),
      });
      return;
    }
    if (enabled && baseUrl) db.clearEndpointUploads(target.providerId, baseUrl);
    const existingList = [...(target.config.endpoints ?? [])];
    const idx = existingList.findIndex((e) => e.id === epId);
    if (idx >= 0) {
      existingList[idx] = {
        ...existingList[idx],
        lastProbe: null,
        ...(baseUrl
          ? {
              label: `Colab CLI · ${name} (${gpu})`,
              baseUrl,
              cuPerHour: rate ?? gpuCuPerHour(gpu),
            }
          : {}),
        enabled,
      };
    } else if (enabled && baseUrl) {
      existingList.push({
        id: epId,
        label: `Colab CLI · ${name} (${gpu})`,
        baseUrl,
        cuPerHour: rate ?? gpuCuPerHour(gpu),
        enabled: true,
      });
    } else {
      return;
    }
    db.upsertProvider({
      ...target,
      config: { ...target.config, endpoints: existingList },
      updatedAt: Date.now(),
    });
  };

  const readPoolFallbackConfig = (): { maxConcurrent: number; idleTimeoutMs: number } => {
    const savedMax = db.getSetting<number>('colab.pool.maxConcurrent');
    const savedIdle = db.getSetting<number>('colab.pool.idleTimeoutMs');
    return {
      maxConcurrent:
        typeof savedMax === 'number' && Number.isFinite(savedMax) && savedMax >= 0
          ? Math.floor(savedMax)
          : 2,
      idleTimeoutMs:
        typeof savedIdle === 'number' && Number.isFinite(savedIdle) && savedIdle >= 0
          ? savedIdle
          : 15 * 60_000,
    };
  };

  const activeColabPool = deps.colabPool ??
    (deps.colabRunner ? new ColabSessionPool(deps.colabRunner, readPoolFallbackConfig()) : null);
  if (activeColabPool) {
    orders.useColabPool(activeColabPool);
    deps.setColabPool?.(activeColabPool);
    activeColabPool.on('swept', (names: string[]) => {
      for (const name of names) syncColabCliEndpoint(name, 'A100', null, false);
    });
  }
  deps.colabRunner?.on('sessionUpdated', (info) => {
    if ((info.status === 'stopped' || info.error) && !info.forwardedUrl) {
      syncColabCliEndpoint(info.name, 'A100', null, false);
    }
    broadcast(IPC.evColabSessionUpdated, info);
  });
  const ensureColab = (opts: { name: string; gpu: ColabGpuTier; highMem?: boolean }, taskId?: string) => {
    if (!activeColabPool) throw new Error('Colab 会话池未初始化');
    return activeColabPool.pickOrStartSession({
      preferredName: sanitizeSessionName(opts.name), gpu: opts.gpu, highMem: opts.highMem,
    }, taskId);
  };

  ipcMain.handle(IPC.colabDetect, () => {
    if (!deps.colabRunner) {
      return {
        installed: false,
        binaryPath: null,
        version: null,
        uvInstalled: false,
        sshInstalled: false,
        installHint: 'uv tool install google-colab-cli',
      };
    }
    return deps.colabRunner.detect();
  });
  ipcMain.handle(IPC.colabListSessions, () => (deps.colabRunner ? deps.colabRunner.listSessions() : []));
  ipcMain.handle(
    IPC.colabStartSession,
    async (_e, opts: { name: string; gpu: ColabGpuTier; highMem?: boolean }) => {
      const slot = await ensureColab(opts);
      return deps.colabRunner?.getStatus?.(slot.name) ?? slot;
    },
  );
  ipcMain.handle(IPC.colabStopSession, async (_e, name: string) => {
    if (!deps.colabRunner) throw new Error('ColabRunner 未初始化');
    if (activeColabPool?.isBusy(name)) throw new Error('会话仍有任务执行中，请先取消或等待完成');
    const res = await deps.colabRunner.stopSession(name);
    if (res.status !== 'stopped') throw new Error(res.error ?? '无法释放 Colab 会话');
    activeColabPool?.forget(name);
    syncColabCliEndpoint(name, 'A100', null, false);
    return res;
  });
  ipcMain.handle(
    IPC.colabStartComfyForward,
    async (
      _e,
      opts: { name: string; gpu: ColabGpuTier; highMem?: boolean; remotePort?: number; localPort?: number },
    ) => {
      if (!deps.colabRunner) throw new Error('ColabRunner 未初始化');
      const task = uuidv7();
      const slot = await ensureColab(opts, task);
      try {
        const detected = slot.gpu?.toUpperCase();
        const gpu = detected && ['CPU','T4','L4','A100','H100','TPU'].includes(detected)
          ? detected as ColabGpuTier : opts.gpu;
        const rate = await deps.colabRunner.singleSessionRate?.();
        const info = await deps.colabRunner.startPortForward({
          ...opts, gpu, name: slot.name, remotePort: opts.remotePort ?? 8188, ensureSession: false,
        });
        if (info.forwardedUrl) syncColabCliEndpoint(slot.name, gpu, info.forwardedUrl, true, rate);
        return info;
      } finally {
        activeColabPool?.markIdle(slot.name, task);
      }
    },
  );
  const attachWeb = async (name: string, prepare?: { report: (text: string) => void; signal: AbortSignal }) => {
    const runner = deps.colabRunner;
    if (!runner || !activeColabPool) throw new Error('Colab 会话池未初始化');
    const task = uuidv7();
    if (activeColabPool.isBusy(name)) throw Error('这台卡正在处理任务，未更改连接');
    const slot = await activeColabPool.attachWebSession(sanitizeSessionName(name), task);
    let forwarding = false;
    try {
      if (prepare) {
        const { report, signal } = prepare;
        const prior = await runner.getStatus(slot.name);
        if (prior.web && prior.forwardedUrl) {
          const status = await checkWebComfy(prior.forwardedUrl, () => !signal.aborted);
          if (prior.gpu === 'A100' && /\bA100\b/i.test(status.device) && status.reference === 'present' && status.control === 'present') {
            return { ...prior, webComfy: status };
          }
          if (status.pending || status.running) throw Error('这台网页卡正在执行任务，未更改连接');
          await runner.stopPortForward(slot.name);
          syncColabCliEndpoint(slot.name, 'A100', null, false);
        }
        signal.throwIfAborted();
        await runner.prepareWebA100(slot.name, resourcesDir, report, signal);
        signal.throwIfAborted();
        report('正在核对设备并建立本机转发');
      }
      const rate = await runner.singleSessionRate();
      forwarding = true;
      const info = await runner.startPortForward({ name: slot.name, remotePort: 8188 });
      if (prepare && (!/\bA100\b/i.test(info.webComfy?.device ?? '') || info.gpu !== 'A100' ||
        info.webComfy?.control !== 'present' || info.webComfy.reference !== 'present')) {
        throw Error('未确认 A100、H3 和 ControlNet 均已就绪，请检查运行时');
      }
      if (!info.web || !info.forwardedUrl) throw new Error('未能建立网页 GPU 连接');
      const gpu = info.gpu as ColabGpuTier;
      syncColabCliEndpoint(slot.name, gpu, info.forwardedUrl, true, rate);
      const endpointId = `colab-cli:${slot.name}`;
      const target = db
        .listProviders()
        .find((p) => p.kind === 'comfyui' && p.config.endpoints?.some((ep) => ep.id === endpointId));
      if (!target?.enabled) throw new Error('请在设置中启用 ComfyUI 工作池');
      const probe = await providers.probe(target.providerId, endpointId);
      if (!probe.ok) throw new Error('网页上的 ComfyUI 未就绪，请检查 8188 端口和任务队列');
      return info;
    } catch (error) {
      if (forwarding) {
        await runner.stopPortForward(slot.name);
        syncColabCliEndpoint(slot.name, 'A100', null, false);
      }
      throw error;
    } finally {
      activeColabPool.markIdle(slot.name, task);
    }
  };
  ipcMain.handle(IPC.colabAttachWeb, (_e, name: string) => attachWeb(name));
  ipcMain.handle(IPC.webA100Launch, () => deps.takeWebLaunch?.() ?? false);
  let pendingA100: AbortController | null = null;
  ipcMain.handle(IPC.webA100, async (event, action: unknown, name?: string) => {
    if (action === 'cancel') { pendingA100?.abort(); return null; }
    if (action === 'open') { await shell.openExternal(a100Notebook); return null; }
    if (action !== 'start' || (name !== undefined && typeof name !== 'string')) throw Error('启动参数无效');
    if (pendingA100) throw Error('已经在准备网页 A100');
    const runner = deps.colabRunner;
    if (!runner) throw Error('请先安装 Colab CLI');
    const job = pendingA100 = new AbortController();
    const cancel = () => job.abort();
    const report = (text: string) => { if (!event.sender.isDestroyed()) event.sender.send(IPC.webA100Progress, text); };
    event.sender.once('destroyed', cancel);
    try {
      let target = await runner.findWebA100(name);
      job.signal.throwIfAborted();
      if (!target) {
        await shell.openExternal(a100Notebook);
        report('请在打开的 Colab 网页确认 A100 并点连接。VideoFlow 会自动准备环境，无需重复运行单元。');
        const until = Date.now() + 10 * 60_000;
        while (!target && Date.now() < until) {
          await delay(5500, undefined, { signal: job.signal });
          target = await runner.findWebA100();
        }
      }
      if (!target) throw Error('仍未检测到网页 A100，请核对账号和 GPU 型号。未申请其他卡。');
      job.signal.throwIfAborted();
      report('已定位网页 A100，正在核对 ComfyUI 和模型');
      return await attachWeb(target.name, { signal: job.signal, report });
    } catch (err) {
      if (job.signal.aborted) throw Error('已停止本次准备，保留网页运行时', { cause: err });
      throw err;
    } finally {
      event.sender.off('destroyed', cancel);
      pendingA100 = null;
    }
  });
  ipcMain.handle(IPC.colabStopForward, async (_e, name: string) => {
    if (activeColabPool?.isBusy(name)) throw new Error('会话仍有任务执行中，请先取消或等待完成');
    if (!deps.colabRunner) throw new Error('ColabRunner 未初始化');
    const info = await deps.colabRunner.stopPortForward(name);
    syncColabCliEndpoint(name, 'A100', null, false);
    return info;
  });
  ipcMain.handle(
    IPC.colabRunPluginNode,
    async (_e, seriesId: string, episodeId: string, nodeId: string, canvasId?: string) => {
      if (!deps.colabRunner) throw new Error('ColabRunner 未初始化');
      const root = store.requireSeriesRoot(seriesId);
      const canvas = await store.getCanvas(seriesId, episodeId, canvasId);
      const node = canvas.nodes.find((n) => n.id === nodeId);
      if (!node || node.kind !== 'ColabPlugin' || !node.plugin) {
        throw new Error(`未找到有效的 Colab 插件节点：${nodeId}`);
      }
      const resolved = resolveNodeInputs(node, canvas, await store.generationContext(seriesId));
      const inputPaths = [
        ...resolved.refImages,
        ...resolved.refAudios,
        ...resolved.refVideos,
      ].map((rel) => resolveAssetAbsPath(root, rel));

      const stamp = uuidv7().slice(-6);
      const outRelDir = `episodes/${episodeId}/assets/clips/colab-${stamp}`;
      const outAbsDir = join(root, outRelDir);
      const startedAt = Date.now();
      if (node.plugin.mode !== 'script') throw new Error('共享算力节点请使用连接按钮');
      if (!node.plugin.scriptPath?.trim() && !node.plugin.inlineScript?.trim()) throw new Error('请先配置 Colab 脚本');
      if (node.plugin.scriptPath && !existsSync(node.plugin.scriptPath)) throw new Error('找不到 Colab 脚本文件');
      const name = sanitizeSessionName(node.plugin.sessionName);
      await store.setNodeRuntimeStatus(seriesId, episodeId, nodeId, 'running', null, null, canvasId);
      try {
        await ensureColab({ name, gpu: node.plugin.gpu, highMem: node.plugin.highMem }, stamp);
        const res = await deps.colabRunner.executeScript({
          name, sessionReady: true,
          gpu: node.plugin.gpu,
          highMem: node.plugin.highMem,
          scriptPath: node.plugin.scriptPath,
          inlineScript: node.plugin.inlineScript,
          prompt: resolved.effectivePrompt,
          inputPaths,
          remoteOutDir: node.plugin.remoteOutDir || '/content/vf_out',
          localOutDir: outAbsDir,
          keepRuntime: node.plugin.keepRuntime || !activeColabPool?.owns(name),
        });
        const prefix = root.endsWith('/') ? root : `${root}/`;
        const relOutputs = res.outputFiles.map((abs) => (abs.startsWith(prefix) ? abs.slice(prefix.length) : abs));
        const take: NodeTake = {
          takeId: uuidv7(),
          providerId: 'colab-cli',
          endpointId: node.plugin.sessionName,
          modelId: `colab-script:${node.plugin.gpu}`,
          mode: null,
          steps: null,
          seed: null,
          prompt: resolved.effectivePrompt,
          inputFingerprint: `colab-${stamp}`,
          outputAssets: relOutputs,
          outputDigest: stamp,
          durationMs: Date.now() - startedAt,
          costUsd: 0,
          computeUnits: Number((((Date.now() - startedAt) / 3_600_000) * gpuCuPerHour(node.plugin.gpu)).toFixed(3)),
          tags: [],
          origin: 'Online',
          createdAt: new Date().toISOString(),
        };
        await store.appendTake(seriesId, episodeId, nodeId, take, true, canvasId);
        await store.setNodeRuntimeStatus(seriesId, episodeId, nodeId, 'completed', take.takeId, null, canvasId);
        broadcast(IPC.evCanvasUpdated, { seriesId, episodeId, kind: 'canvas' });
        return { take, outputPaths: relOutputs, stdout: res.stdout, stderr: res.stderr };
      } catch (err) {
        await store.setNodeRuntimeStatus(
          seriesId,
          episodeId,
          nodeId,
          'failed',
          null,
          err instanceof Error ? err.message : String(err),
          canvasId,
        );
        broadcast(IPC.evCanvasUpdated, { seriesId, episodeId, kind: 'canvas' });
        throw err;
      } finally {
        activeColabPool?.markIdle(name, stamp);
      }
    },
  );

  // ---- Compute enhancements (Comfy interrupt + Colab session pool) ----
  ipcMain.handle(IPC.computeInterruptComfy, (_e, baseUrl: string) =>
    orders.interruptEndpoint(baseUrl),
  );
  ipcMain.handle(IPC.colabPoolSnapshot, (): ColabSessionPoolSnapshot => {
    if (activeColabPool) {
      return activeColabPool.getSnapshot();
    }
    const cfg = readPoolFallbackConfig();
    return { maxConcurrent: cfg.maxConcurrent, idleTimeoutMs: cfg.idleTimeoutMs, slots: [] };
  });
  ipcMain.handle(IPC.colabPoolSweep, async (): Promise<string[]> => {
    if (!activeColabPool) return [];
    return activeColabPool.sweepIdleSessions();
  });
  ipcMain.handle(
    IPC.colabPoolConfig,
    (_e, opts: { maxConcurrent?: number; idleTimeoutMs?: number }): ColabSessionPoolSnapshot => {
      const base = activeColabPool ? activeColabPool.getSnapshot() : { ...readPoolFallbackConfig(), slots: [] };
      const nextMax =
        typeof opts.maxConcurrent === 'number' && Number.isFinite(opts.maxConcurrent) && opts.maxConcurrent >= 0
          ? Math.floor(opts.maxConcurrent)
          : base.maxConcurrent;
      const nextIdle =
        typeof opts.idleTimeoutMs === 'number' && Number.isFinite(opts.idleTimeoutMs) && opts.idleTimeoutMs >= 0
          ? opts.idleTimeoutMs
          : base.idleTimeoutMs;
      db.setSetting('colab.pool.maxConcurrent', nextMax);
      db.setSetting('colab.pool.idleTimeoutMs', nextIdle);
      if (activeColabPool) {
        activeColabPool.configure(nextMax, nextIdle);
        return activeColabPool.getSnapshot();
      }
      return { maxConcurrent: nextMax, idleTimeoutMs: nextIdle, slots: base.slots };
    },
  );

  // ---- Orders & Batch ----
  ipcMain.handle(
    IPC.ordersList,
    (_e, filter?: { seriesId?: string; episodeId?: string; limit?: number }) =>
      db.listOrders(filter),
  );
  ipcMain.handle(
    IPC.ordersPreflight,
    async (_e, seriesId: string, episodeId: string, nodeId: string, canvasId?: string) => {
      const root = store.requireSeriesRoot(seriesId);
      const canvas = await store.getCanvas(seriesId, episodeId, canvasId);
      const node = canvas.nodes.find((n) => n.id === nodeId);
      if (!node) throw new Error(`未找到节点：${nodeId}`);
      const context = await store.generationContext(seriesId);
      return preflightShot(
        node,
        root,
        1,
        canvas,
        resolveNodeInputs(node, canvas, context),
        undefined,
        context,
      );
    },
  );
  ipcMain.handle(
    IPC.ordersRunWorkflow,
    (_e, seriesId: string, episodeId: string, opts: Parameters<OrderManager['runWorkflow']>[2]) =>
      orders.runWorkflow(seriesId, episodeId, opts),
  );
  ipcMain.handle(
    IPC.ordersUpgradeTo8Step,
    (_e, seriesId: string, episodeId: string, nodeId: string, takeId: string, canvasId?: string) =>
      orders.upgradeTakeTo8Step(seriesId, episodeId, nodeId, takeId, canvasId),
  );
  ipcMain.handle(IPC.ordersRetryPoll, (_e, orderId: string) => orders.resumePollingOrder(orderId));
  ipcMain.handle(IPC.ordersCancel, (_e, orderId: string, cancelRemote?: boolean) =>
    orders.cancelOrder(orderId, cancelRemote ?? true),
  );
  ipcMain.handle(IPC.ordersResumeProvider, (_e, providerId: string) =>
    orders.resumeProviderQueue(providerId),
  );
  ipcMain.handle(
    IPC.ordersExportBatch,
    (
      _e,
      seriesId: string,
      episodeId: string,
      opts: { canvasId?: string; nodeIds?: string[]; all?: boolean; shards?: number; autoUnassign?: boolean; createZip?: boolean },
    ) => exportBatchPackage(store, seriesId, episodeId, opts),
  );
  ipcMain.handle(
    IPC.ordersImportBatch,
    async (_e, seriesId: string, batchId: string, outputDir: string) => {
      const ff = await deps.getFfmpegStatus();
      if (!ff.ffprobePath) throw new Error('需要可用的 ffprobe 才能校验回流 MP4');
      const probeFn = (p: string): Promise<MediaProbeInfo> => probeMedia(ff.ffprobePath!, p);
      const result = await importBatchOutputs(store, db, probeFn, seriesId, batchId, outputDir);
      if (result.imported.length) {
        const ep = result.imported[0].assetPath.split('/')[1];
        broadcast(IPC.evCanvasUpdated, { seriesId, episodeId: ep, kind: 'canvas' });
      }
      return result;
    },
  );
  ipcMain.handle(IPC.ordersUsageSummary, (_e, seriesId?: string) => db.getUsageSummary(seriesId));

  // ---- Media / FFmpeg ----
  ipcMain.handle(IPC.mediaFfmpegStatus, () => deps.getFfmpegStatus());
  ipcMain.handle(
    IPC.mediaSetFfmpegPaths,
    (_e, opts: { manualFfmpeg?: string | null; manualFfprobe?: string | null }) => {
      if (opts.manualFfmpeg !== undefined) {
        if (opts.manualFfmpeg) db.setSetting('ffmpeg.manualPath', opts.manualFfmpeg);
        else db.deleteSetting('ffmpeg.manualPath');
      }
      if (opts.manualFfprobe !== undefined) {
        if (opts.manualFfprobe) db.setSetting('ffprobe.manualPath', opts.manualFfprobe);
        else db.deleteSetting('ffprobe.manualPath');
      }
      return deps.getFfmpegStatus();
    },
  );
  ipcMain.handle(IPC.mediaDownloadFfmpeg, async () => {
    const manifestPath = join(resourcesDir, 'ffmpeg-manifest.json');
    const manifest = await loadFfmpegManifest(manifestPath);
    const platKey = currentPlatformKey();
    const entry = manifest.platforms[platKey];
    if (!entry) {
      throw new Error(
        `当前清单中尚无 ${platKey} 的托管 FFmpeg 构建；请指定本机路径，或通过系统 PATH 使用。`,
      );
    }
    await downloadManagedFfmpeg(entry, managedFfmpegDir);
    const resolved = resolveFfmpeg({
      manualFfmpeg: db.getSetting<string>('ffmpeg.manualPath'),
      manualFfprobe: db.getSetting<string>('ffprobe.manualPath'),
      managedDir: managedFfmpegDir,
    });
    return probeCapabilities(resolved.ffmpegPath, resolved.ffprobePath, resolved.source, manifest.note, true);
  });
  ipcMain.handle(IPC.mediaProbe, async (_e, seriesId: string, relPath: string) => {
    const ff = await deps.getFfmpegStatus();
    if (!ff.ffprobePath) throw new Error('未检测到 ffprobe');
    return probeMedia(ff.ffprobePath, resolveAssetAbsPath(store.requireSeriesRoot(seriesId), relPath));
  });
  ipcMain.handle(IPC.mediaPreviewShotBridge, async (_e, opts: ShotBridgeRequest) =>
    prepareShotBridge(store, await deps.getFfmpegStatus(), opts, undefined, true),
  );
  ipcMain.handle(IPC.mediaPrepareShotBridge, async (_e, opts: ShotBridgeRequest, prompt: string) =>
    prepareShotBridge(store, await deps.getFfmpegStatus(), opts, prompt),
  );
  ipcMain.handle(
    IPC.mediaExtractFrame,
    async (
      _e,
      opts: { seriesId: string; episodeId: string; canvasId?: string; nodeId: string; takeId: string; timeSec: number; entityId?: string },
    ) => {
      const ff = await deps.getFfmpegStatus();
      if (!ff.ffmpegPath) throw new Error('未检测到 ffmpeg');
      const root = store.requireSeriesRoot(opts.seriesId);
      const canvas = await store.getCanvas(opts.seriesId, opts.episodeId, opts.canvasId);
      const node = canvas.nodes.find((n) => n.id === opts.nodeId);
      const take = node?.takes.find((t) => t.takeId === opts.takeId);
      if (!node || !take || take.outputAssets.length === 0) throw new Error('未找到视频 Take');
      const name = frameFileName(take.takeId, opts.timeSec);
      const rel = opts.entityId
        ? `library/cast/${opts.entityId}/${name}`
        : `episodes/${opts.episodeId}/assets/keyframes/${name}`;
      await extractFrame(ff.ffmpegPath, resolveAssetAbsPath(root, take.outputAssets[0]), opts.timeSec, resolveAssetAbsPath(root, rel));
      if (opts.entityId) {
        await store.mutateEntity(opts.seriesId, {
          type: 'bindImage',
          entityId: opts.entityId,
          assetPath: rel,
          role: 'Angle',
        });
      }
      return { assetPath: rel };
    },
  );
  ipcMain.handle(
    IPC.mediaExtractAudioClip,
    async (
      _e,
      opts: {
        seriesId: string;
        episodeId: string;
        canvasId?: string;
        nodeId: string;
        takeId: string;
        startSec: number;
        endSec: number;
        entityId?: string;
        refText?: string;
      },
    ) => {
      const ff = await deps.getFfmpegStatus();
      if (!ff.ffmpegPath) throw new Error('未检测到 ffmpeg');
      const root = store.requireSeriesRoot(opts.seriesId);
      const canvas = await store.getCanvas(opts.seriesId, opts.episodeId, opts.canvasId);
      const node = canvas.nodes.find((n) => n.id === opts.nodeId);
      const take = node?.takes.find((t) => t.takeId === opts.takeId);
      if (!node || !take || take.outputAssets.length === 0) throw new Error('未找到视频 Take');
      const rel = `library/voices/voice-${take.takeId.slice(-6)}.wav`;
      await extractAudioClip(ff.ffmpegPath, resolveAssetAbsPath(root, take.outputAssets[0]), opts.startSec, opts.endSec, resolveAssetAbsPath(root, rel));
      if (opts.entityId) {
        await store.mutateEntity(opts.seriesId, {
          type: 'addVoiceAnchor',
          entityId: opts.entityId,
          assetPath: rel,
          durationSec: Math.max(0.2, opts.endSec - opts.startSec),
          refText: opts.refText ?? null,
          source: 'Extracted',
        });
      }
      return { assetPath: rel };
    },
  );

  const exportMedia = async (
    sid: string, eid: string, kind: 'animatic' | 'qc_sheet' | 'master', opts?: ExportOptions,
  ) => exportEpisodeMedia(store, await deps.getFfmpegStatus(), sid, eid, kind, opts, subtitleRenderer,
    (percent, stage) => broadcast(IPC.evMediaProgress, { percent, stage }));
  ipcMain.handle(IPC.mediaRenderAnimatic, (_e, sid: string, eid: string, subtitleMode?: SubtitleMode, canvasId?: string) =>
    exportMedia(sid, eid, 'animatic', { subtitleMode, canvasId }));
  ipcMain.handle(IPC.mediaRenderQcSheet, (_e, sid: string, eid: string, canvasId?: string) =>
    exportMedia(sid, eid, 'qc_sheet', { canvasId }));
  ipcMain.handle(IPC.mediaRenderMaster, (_e, sid: string, eid: string, opts?: ExportOptions) =>
    exportMedia(sid, eid, 'master', opts));

  // ---- Director & Agent ----
  ipcMain.handle(IPC.agentListAdapters, () => agentClient.listAdapters());
  ipcMain.handle(IPC.agentDetect, (_event, raw: unknown) => {
    const parsed = detectSchema.parse(raw);
    return agentClient.detect(parsed.adapterId, parsed.config ?? {});
  });
  ipcMain.handle(IPC.agentResolveInteraction, (_event, raw: unknown) => {
    const parsed = resolveInteractionSchema.parse(raw);
    return director.resolveInteraction(parsed.requestId, parsed.response);
  });

  director.on('draft',({seriesId,episodeId})=>broadcast(IPC.evCanvasUpdated,{seriesId,episodeId,kind:'canvas'}));
  // A directory from the native picker is a proposal until the user saves this instance.
  const selectedWriter=new WeakMap<Electron.WebContents,{id:string;ticket:string;path:string;model:string}>();
  ipcMain.handle(IPC.chooseWriter,async(event,raw:string)=>{
    const id=modelKey.parse(raw);
    director.assertInstanceIdle(id);
    const result=await dialog.showOpenDialog({title:'为这个 Agent 选择离线引擎和模型',message:'将执行目录内的 engine/llama-completion，请仅选择可信目录。',properties:['openDirectory']});
    if(result.canceled||!result.filePaths[0])return null;
    const info=await inspectLocalDirector(result.filePaths[0]);
    const ticket=randomUUID();
    selectedWriter.set(event.sender,{id,ticket,path:result.filePaths[0],model:info.model});
    return {model:info.model,ticket};
  });
  ipcMain.handle(IPC.directorRoute,(_,id:string,choice)=>director.switchRoute(id,routingSchema.parse(choice)));
  ipcMain.handle(IPC.directorScripts,async(_,s:string,e:string,c:string)=>draftsIn(store,s,e,await store.getCanvas(s,e,c)));
  ipcMain.handle(IPC.directorCorrect,(_,thread:string,seq:number,canvas:string,body:string)=>
    director.correctDraft(modelKey.parse(thread),z.number().int().positive().parse(seq),modelKey.parse(canvas),
       z.string().trim().min(1).max(60000).parse(body)));
  ipcMain.handle(IPC.directorMessage,(_,id:string,prompt:string,result:string,nodeId?:string)=>director.logAction(id,prompt,result,nodeId));
  ipcMain.handle(IPC.directorListInstances, () => director.listInstances());
  ipcMain.handle(
    IPC.directorUpsertInstance,
    async (
      _e,
      input: {
        instanceId: string;
        adapterId: string;
        label: string;
        enabled: boolean;
        isDefault: boolean;
        config: Record<string, unknown>;
        writerTicket?:string;
        secretValue?: string | null;
        clearSecret?: boolean;
      },
    ) => {
      director.assertInstanceIdle(input.instanceId);
      const existing = db.getAgentInstance(input.instanceId);
      const config=z.object({
        binaryPath:z.string().max(1600).nullish(),profileDir:z.string().max(1600).nullish(),
        launchArgs:z.array(z.string().max(2400)).max(100).optional(),envKeys:z.array(modelKey).optional(),
        defaultModelId:modelKey.nullish(),defaultEffort:effortKey.nullish(),useOpenCodeGo:z.boolean().optional(),
        providerId:modelKey.optional(),models:z.array(modelKey).max(256).optional(),note:z.string().max(500).optional(),
      }).parse(input.config);
      if(existing&&input.adapterId!==existing.adapterId)throw Error('要改变适配器请添加新实例');
      if(!input.label.trim()||!input.instanceId.trim()||!input.adapterId.trim())throw Error('请填写名称与适配器');
      if(!input.enabled&&input.isDefault)throw Error('默认 Agent 必须启用');
      if(writerOnly(input.adapterId)&&input.secretValue)throw Error('请在模型供应商中设置凭据');
      if(config.useOpenCodeGo&&(input.adapterId!=='claude'||input.secretValue||(!input.clearSecret&&existing?.secretRef)))throw Error('仅可在使用原有 OpenCode 登录的 Claude Code 实例中开启 Go。');
      const picked=input.writerTicket?selectedWriter.get(_e.sender):null;
      if(input.writerTicket&&(!picked||picked.ticket!==input.writerTicket||picked.id!==input.instanceId||
           input.adapterId!==localWriter||config.defaultModelId!==picked.model))throw Error('请重新选择离线模型目录');
      if(input.adapterId===localWriter&&!picked&&!db.getSetting<string>('director.local.'+input.instanceId))throw Error('请先选择离线模型目录');
      if(input.adapterId===apiWriter&&input.enabled){
        const v=config.providerId?db.getProvider(config.providerId):undefined;
        if(!v?.enabled||v.config.arkCompat||!['gemini','openai_compat'].includes(v.kind)||!config.defaultModelId)
           throw Error('请先选择已启用的文本服务并指定模型');
      }
      let secretRef = existing?.secretRef ?? null;
      if (input.clearSecret && secretRef) {
        await secrets.delete(secretRef);
        secretRef = null;
      } else if (typeof input.secretValue === 'string' && input.secretValue.trim() !== '') {
        secretRef = secretRef ?? `agent:${input.instanceId}`;
        await secrets.set(secretRef, input.secretValue.trim());
      }
      const rec = {
        instanceId: input.instanceId,
        adapterId: input.adapterId,
        label: input.label,
        enabled: input.enabled,
        isDefault: input.isDefault,
        config,
        secretRef,
        updatedAt: Date.now(),
      };
      db.raw.transaction(()=>{
        const before=existing?.config;
        if(before&&(before.useOpenCodeGo!==config.useOpenCodeGo||input.clearSecret||input.secretValue?.trim()||before.profileDir!==config.profileDir||
                before.binaryPath!==config.binaryPath||JSON.stringify(before.launchArgs??[])!==JSON.stringify(config.launchArgs??[])||
                before.providerId!==config.providerId||picked)){
          db.deleteSetting('director.models.'+input.instanceId);
          // An existing native session can belong to another account or configuration.
          db.raw.prepare('UPDATE director_threads SET native_session_id=NULL,continuation_key=? WHERE instance_id=?')
            .run('handoff:'+input.instanceId,input.instanceId);
        }
        db.upsertAgentInstance(rec);
        if(picked)db.setSetting('director.local.'+input.instanceId,picked.path);
      })();
      if(picked)selectedWriter.delete(_e.sender);
      return { ...rec, hasSecret: secretRef ? secrets.has(secretRef) : false };
    },
  );
  ipcMain.handle(IPC.directorDeleteInstance, async (_e, instanceId: string) => {
    director.assertInstanceIdle(instanceId);
    const existing = db.getAgentInstance(instanceId);
    if(db.raw.prepare('SELECT thread_id FROM director_threads WHERE instance_id=? LIMIT 1').get(instanceId))throw new Error('现有对话仍绑定此 Agent，请先切换这些对话或停用实例');
    if (existing?.secretRef) await secrets.delete(existing.secretRef);
    db.deleteSetting('director.local.'+instanceId);
    db.deleteSetting('director.models.'+instanceId);
    return db.deleteAgentInstance(instanceId);
  });
  ipcMain.handle(IPC.directorTestConnection,(_,id)=>director.testConnection(modelKey.parse(id)));
  ipcMain.handle(IPC.directorDetectInstance, async (_e, instanceId: string) => {
    const inst = db.getAgentInstance(instanceId);
    if (!inst) throw new Error(`未找到 Agent 实例：${instanceId}`);
    return director.detect(inst);
  });
  ipcMain.handle(IPC.directorListModels, async (_e, instanceId: string, passive?: boolean) => {
    const inst = db.getAgentInstance(instanceId);
    if (!inst) throw new Error(`未找到 Agent 实例：${instanceId}`);
    return director.models(inst,passive??true);
  });
  ipcMain.handle(IPC.directorListThreads, (_e, seriesId: string, episodeId?: string | null) =>
    director.listThreads(seriesId, episodeId),
  );
  ipcMain.handle(
    IPC.directorCreateThread,
    (_e, opts: { seriesId: string; episodeId: string | null; title?: string; instanceId?: string; modelId?: string | null; effort?:string|null }) =>
      director.createThread(opts),
  );
  ipcMain.handle(IPC.directorDeleteThread, (_e, threadId: string) => db.deleteThread(threadId));
  ipcMain.handle(IPC.directorListEvents, (_e, threadId: string, afterSeq?: number, view?: 'panel') =>
    db.listDirectorEvents(threadId, afterSeq ?? 0, 500, view === 'panel' ? 'panel' : 'raw'),
  );
  ipcMain.handle(
    IPC.directorStartRun,
    (_e, opts: Parameters<DirectorRuntime['startRun']>[0]) => director.startRun(opts),
  );
  ipcMain.handle(IPC.directorRunState, (_e, threadId: string) => director.getRunState(threadId));
  ipcMain.handle(IPC.directorInterruptRun, (_e, threadId: string) =>
    director.interruptRun(threadId),
  );
  ipcMain.handle(
    IPC.directorResolveSpendApproval,
    (_e, approvalId: string, approved: boolean, reason?: string) =>
      director.resolveSpendApproval(approvalId, approved, reason),
  );
  ipcMain.handle(IPC.directorListSkills, () => director.listSkills());

  // ---- Remake workbench ----
  ipcMain.handle(IPC.remakeLoad, (_e, seriesId: string, episodeId: string) => {
    const { episodeDir } = resolveEpisodeDir(seriesId, episodeId);
    return store.withSeriesLock(seriesId, () => loadRemakeDocument(episodeDir, episodeId));
  });
  ipcMain.handle(IPC.remakeSave, (_e, seriesId: string, episodeId: string, doc: RemakeDocument) => {
    const { episodeDir } = resolveEpisodeDir(seriesId, episodeId);
    return store.withSeriesLock(seriesId, () => saveRemakeDocument(episodeDir, { ...doc, episodeId }));
  });
  ipcMain.handle(
    IPC.remakeDetectCuts,
    async (_e, seriesId: string, episodeId: string, videoRelPath: string, threshold?: number) => {
      const { root, episodeDir } = resolveEpisodeDir(seriesId, episodeId);
      const videoAbsPath = resolveAssetAbsPath(root, videoRelPath);
      const safeThreshold =
        typeof threshold === 'number' && Number.isFinite(threshold)
          ? Math.max(0.01, Math.min(1, threshold))
          : 0.35;
      const ff = await deps.getFfmpegStatus();
      if (!ff.ffmpegPath && !ff.ffprobePath) {
        throw new Error('未检测到 ffmpeg / ffprobe，请先在「设置」中配置 FFmpeg');
      }
      const cuts = ff.ffmpegPath
        ? await detectSceneCuts(ff.ffmpegPath, videoAbsPath, safeThreshold)
        : [];
      let totalDurationSec = 0;
      if (ff.ffprobePath) {
        const probed = await probeMedia(ff.ffprobePath, videoAbsPath);
        totalDurationSec = probed.durationSec;
      } else if (cuts.length > 0) {
        totalDurationSec = cuts[cuts.length - 1] + 1;
      }
      const shots = buildRemakeShots(cuts, totalDurationSec);
      if (ff.ffmpegPath) {
        const stamp = uuidv7().slice(-6);
        for (const shot of shots) {
          const midSec = shot.startSec + shot.durationSec / 2;
          const relPath = `episodes/${episodeId}/assets/keyframes/remake-${shot.id}-${stamp}.jpg`;
          try {
            await extractFrame(ff.ffmpegPath, videoAbsPath, midSec, join(root, relPath));
            shot.keyframeRelPath = relPath;
          } catch {
            // Leave keyframeRelPath null if frame extraction fails for a shot
          }
        }
      }
      return saveRemakeDocument(episodeDir, {
        schemaVersion: 1,
        episodeId,
        sourceVideoRelPath: videoRelPath,
        threshold: safeThreshold,
        shots,
        updatedAt: new Date().toISOString(),
      });
    },
  );
  ipcMain.handle(
    IPC.remakeCompile,
    async (_e, seriesId: string, episodeId: string, canvasId?: string) => {
      const { episodeDir } = resolveEpisodeDir(seriesId, episodeId);
      const doc = await loadRemakeDocument(episodeDir, episodeId);
      const episode = await store.getEpisode(seriesId, episodeId);
      const canvas = await store.getCanvas(seriesId, episodeId, canvasId);
      const compiled = compileRemakeToCanvasNodes(doc, episode.master.fps);
      if (compiled.nodes.length === 0) {
        return { episode, canvas, addedNodes: 0 };
      }
      const existingIds = new Set(canvas.nodes.map((n) => n.id));
      const hasCollision = compiled.nodes.some(
        (n) => typeof n.id === 'string' && existingIds.has(n.id),
      );
      const idMap = new Map<string, string>();
      if (hasCollision) {
        const suffix = uuidv7().replace(/-/g, '').slice(-8);
        for (const n of compiled.nodes) {
          if (typeof n.id === 'string') {
            idMap.set(n.id, `${n.id}-${suffix}`);
          }
        }
      }
      const ops: CanvasMutationOp[] = [];
      for (const rawNode of compiled.nodes) {
        const cloned = structuredClone(rawNode);
        if (hasCollision && typeof cloned.id === 'string' && idMap.has(cloned.id)) {
          cloned.id = idMap.get(cloned.id)!;
        }
        if (hasCollision && typeof cloned.groupId === 'string' && idMap.has(cloned.groupId)) {
          cloned.groupId = idMap.get(cloned.groupId)!;
        }
        ops.push({
          type: 'addNode',
          node: cloned as Partial<CanvasNode> & { kind: CanvasNode['kind']; title: string },
        });
      }
      for (const edge of compiled.edges) {
        ops.push({
          type: 'addEdge',
          edge: {
            fromNodeId: idMap.get(edge.fromNodeId) ?? edge.fromNodeId,
            fromChannel: edge.fromChannel,
            toNodeId: idMap.get(edge.toNodeId) ?? edge.toNodeId,
            toChannel: edge.toChannel,
          },
        });
      }
      const res = await store.mutateCanvas(seriesId, episodeId, canvas.revision, ops, canvasId);
      return { episode: res.episode, canvas: res.canvas, addedNodes: compiled.nodes.length };
    },
  );

  // ---- Interactive drama workbench ----
  ipcMain.handle(IPC.interactiveLoad, (_e, seriesId: string, episodeId: string) => {
    const { episodeDir } = resolveEpisodeDir(seriesId, episodeId);
    return store.withSeriesLock(seriesId, () => loadInteractiveStory(episodeDir, episodeId));
  });
  ipcMain.handle(
    IPC.interactiveSave,
    (_e, seriesId: string, episodeId: string, story: InteractiveStory) => {
      const { episodeDir } = resolveEpisodeDir(seriesId, episodeId);
      return store.withSeriesLock(seriesId, () => saveInteractiveStory(episodeDir, { ...story, episodeId }));
    },
  );
  ipcMain.handle(IPC.interactiveValidate, (_e, story: InteractiveStory) =>
    validateInteractiveStory(story),
  );
  ipcMain.handle(IPC.interactiveSimulate, (_e, story: InteractiveStory, choiceIds: string[]) =>
    simulatePlaythrough(story, choiceIds),
  );
  async function storyMedia(root: string, story: InteractiveStory, embed: boolean) {
    const urls: Record<string, string> = Object.create(null);
    const files: Record<string, Uint8Array> = Object.create(null);
    let encodedBytes = 0;
    for (const { videoRelPath: rel } of story.nodes) {
      if (!rel || urls[rel] || files[rel]) continue;
      const mime = guessMimeType(rel);
      if (!mime.startsWith('video/')) throw new Error('互动剧情只能绑定视频文件');
      const file = resolveAssetAbsPath(root, rel);
      if (!existsSync(file)) throw new Error(`互动剧引用的视频不存在：${rel}`);
      if (embed) {
        encodedBytes += Math.ceil((await stat(file)).size / 3) * 4;
        if (encodedBytes > bufferLimits.MAX_STRING_LENGTH - 1024 * 1024) {
          throw new Error('视频超出单个 HTML 文件的容量，请改用 ZIP 导出');
        }
        urls[rel] = `data:${mime};base64,${(await readFile(file)).toString('base64')}`;
      } else {
        files[rel] = await readFile(file);
      }
    }
    return { urls, files };
  }

  ipcMain.handle(
    IPC.interactiveExportHtml,
    async (_e, seriesId: string, episodeId: string, outPath: string) => {
      const { root, episodeDir } = resolveEpisodeDir(seriesId, episodeId);
      const story = await loadInteractiveStory(episodeDir, episodeId);
      const { urls } = await storyMedia(root, story, true);
      const html = exportInteractiveHtml(story, urls);
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, html, 'utf8');
      return { outPath, sizeBytes: Buffer.byteLength(html, 'utf8') };
    },
  );
  ipcMain.handle(
    IPC.interactiveExportZip,
    async (_e, seriesId: string, episodeId: string, outPath: string) => {
      const { root, episodeDir } = resolveEpisodeDir(seriesId, episodeId);
      const story = await loadInteractiveStory(episodeDir, episodeId);
      const { files } = await storyMedia(root, story, false);
      const zipBytes = exportInteractiveZip(story, files);
      await mkdir(dirname(outPath), { recursive: true });
      await writeFile(outPath, zipBytes);
      return { outPath, sizeBytes: zipBytes.byteLength };
    },
  );

  const reviewRequest = z.object({
    seriesId: z.string().min(1),
    episodeId: z.string().min(1),
    canvasId: z.string().min(1),
    nodeId: z.string().min(1),
    expectedRevision: z.string(),
  });
  const reviewTarget = z.enum(['keyframe', 'take']);
  const reviews = makeReviews(
    {
      store,
      getMedia: deps.getFfmpegStatus,
      workerPath: deps.reviewWorkerPath,
      notify: ({ seriesId, episodeId }) =>
        broadcast(IPC.evCanvasUpdated, { seriesId, episodeId, kind: 'canvas' }),
    },
    resourcesDir,
  );
  store.onStagedVideoSaved = (req) => {
    void reviews.scan(req, 'take', true).catch(() => {});
  };
  ipcMain.handle(IPC.continuityRepair, async (_event, req, options) => {
    const request = reviewRequest.parse(req);
    const result = await repairShot(
      store,
      await deps.getFfmpegStatus(),
      request,
      repairSchema.parse(options),
    );
    broadcast(IPC.evCanvasUpdated, {
      seriesId: request.seriesId,
      episodeId: request.episodeId,
      kind: 'canvas',
    });
    return result;
  });
  ipcMain.handle(IPC.continuityRehearsal, async (_event, raw) => {
    const { seriesId, episodeId, canvasId, nodeId, expectedRevision } = reviewRequest.parse(raw);
    const canvas = await store.getCanvas(seriesId, episodeId, canvasId);
    if (expectedRevision !== canvas.revision) throw new Error('画布已变更，请重新选择镜头');
    const shot = canvas.nodes.find((n) => n.id === nodeId && n.kind === 'Video');
    if (!shot?.shotMeta?.blocking || !shot.video) throw new Error('请先指定镜头的片场机位');
    const result = await dialog.showOpenDialog({
      title: '选择单人或双人排练视频',
      properties: ['openFile'],
      filters: [{ name: '排练视频', extensions: ['mp4', 'mov', 'm4v', 'webm'] }],
    });
    if (result.canceled || !result.filePaths[0]) return null;
    const assetPath = `episodes/${episodeId}/assets/clips/rehearsal-${uuidv7().slice(-12)}.mp4`;
    const dest = resolveAssetAbsPath(store.requireSeriesRoot(seriesId), assetPath);
    const { width, height, lengthFrames, fps } = shot.video;
    const info = await prepareRehearsal(
      await deps.getFfmpegStatus(),
      result.filePaths[0],
      dest,
      width / height,
      lengthFrames / fps,
    );
    return { assetPath, durationSec: info.durationSec };
  });
  ipcMain.handle(IPC.continuityList, (_e, s: string, e: string, c: string) => reviews.list(s, e, c));
  ipcMain.handle(IPC.continuityScan, (_e, req, kind) =>
    reviews.scan(reviewRequest.parse(req), reviewTarget.parse(kind)),
  );
  ipcMain.handle(IPC.continuityDecide, (_e, req, kind, decision, note) =>
    reviews.decide(
      reviewRequest.parse(req),
      reviewTarget.parse(kind),
      z.enum(['approved', 'rejected']).parse(decision),
      z.string().max(1000).parse(note),
    ),
  );
  ipcMain.handle(IPC.continuityCapture, (_e, req, prev) =>
    reviews.capture(reviewRequest.parse(req), z.boolean().parse(prev)),
  );

  // ---- Stage3D workbench ----
  registerSpaces(store,director,(seriesId,episodeId)=>broadcast(IPC.evCanvasUpdated,{seriesId,episodeId,kind:'canvas'}));
  registerFrames(store,db,providers,director,(seriesId,episodeId)=>broadcast(IPC.evCanvasUpdated,{seriesId,episodeId,kind:'canvas'}));
  registerControl(store,deps.getFfmpegStatus,resourcesDir,(seriesId,episodeId)=>broadcast(IPC.evCanvasUpdated,{seriesId,episodeId,kind:'canvas'}));
  registerDesk(store, deps.getFfmpegStatus, (seriesId, episodeId) =>
    broadcast(IPC.evCanvasUpdated, { seriesId, episodeId, kind: 'canvas' }),
  );
  ipcMain.handle(IPC.stage3dList, (_e, s: string, e: string) =>
    listStage3DScenes(resolveEpisodeDir(s, e).episodeDir),
  );
  ipcMain.handle(IPC.stage3dLoad, (_e, seriesId: string, episodeId: string, sceneId: string) => {
    const { episodeDir } = resolveEpisodeDir(seriesId, episodeId);
    return store.withSeriesLock(seriesId, () => loadStage3DScene(episodeDir, sceneId));
  });
  ipcMain.handle(
    IPC.stage3dSave,
    (_e, seriesId: string, episodeId: string, scene: Stage3DScene) => {
      const { episodeDir } = resolveEpisodeDir(seriesId, episodeId);
      return store.withSeriesLock(seriesId, () => saveStage3DScene(episodeDir, scene));
    },
  );
  ipcMain.handle(
    IPC.stage3dSnapshot,
    async (
      _e,
      opts: { seriesId: string; episodeId: string; canvasId?: string; sceneId: string; label: string; pngDataUrl: string; scene?: Stage3DScene; cameraId?: string;storeOnly?:boolean },
    ) => {
      const { seriesId, episodeId, canvasId, sceneId } = opts;
      const { root } = resolveEpisodeDir(seriesId, episodeId);
      const snapshot = await store.withSeriesLock(seriesId, () => saveStage3DSnapshot({ ...opts, seriesRoot: root }));
      if (opts.storeOnly) return snapshot;
      // The output of a published view is immutable. A new angle must never
      // redirect older image wires, even if both cameras share one room.
      const canvas = await store.getCanvas(seriesId, episodeId, canvasId);
      const placeholder = canvas.nodes.find(n => n.kind === 'Stage3D' && n.stage3d?.sceneId === sceneId &&
        !n.stage3d.snapshotPath && !n.outputPath);
      const patch = {
        outputPath: snapshot.assetRelPath,
        stage3d: {
          ...placeholder?.stage3d,
          sceneId,
          snapshotId: snapshot.id,
          snapshotPath: snapshot.assetRelPath,
          cameraId: snapshot.view?.camera.id,
          fov: snapshot.view?.camera.fov,
          view: snapshot.view,
        },
      };
      const op: CanvasMutationOp = placeholder
        ? { type: 'updateNode', nodeId: placeholder.id, patch: { ...patch, title: snapshot.label } }
        : {
            type: 'addNode',
            node: {
              kind: 'Stage3D',
              title: snapshot.label,
              position: nextStagePosition(canvas, sceneId),
              ...patch,
            },
          };
      await store.mutateCanvas(seriesId, episodeId, canvas.revision, [op], canvasId);
      broadcast(IPC.evCanvasUpdated, { seriesId, episodeId, kind: 'canvas' });
      return snapshot;
    },
  );
  ipcMain.handle(IPC.stage3dProbeSculta, () => probeSculta());
  return reviews;
}

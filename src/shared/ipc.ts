import type { PictureRepair, ReviewRequest, ShotAssessment, Decision, ReviewTarget } from './continuity';
import type { ShotBridgeRequest, ShotBridgePreview } from './shot-bridge';
import type {
  AdapterInfo,
  AgentDetection,
  AgentModelOption,
  ApprovalResolution,
  InteractionRequestEnvelope,
  LaunchConfigInput,
  QuestionResolution,
} from '@pigcode/agent-native';
import type {
  AgentInstanceRecord,
  BatchImportResult,
  CanvasDocument,
  CanvasMutationOp,
  CanvasSummary,
  CastBatch,
  CastBatchStatus,
  ColabCliDetection,
  ColabGpuTier,
  ColabSessionInfo,
  ComfyPreviewPayload,
  DirectorEventRecord,
  DirectorThreadRecord,
  EntitiesDocument,
  EntityMutationOp,
  EpisodeRecord,
  FfmpegStatus,
  MediaModelOption,
  MediaProbeInfo,
  NodeTake,
  PoolIdleWarning,
  PreflightResult,
  ProviderConfigData,
  ProviderConfigRecord,
  ProviderKind,
  QueuePausedEvent,
  RunWorkflowResult,
  SeriesDetail,
  SeriesIndexRow,
  SkillInfo,
  SpendApprovalRequest,
  StoryEntity,
  SubtitleMode,
  TimelineClipEdits,
  TrashedEpisodeRecord,
  UsageSummary,
  VideoOrderRecord,
  WorkflowTemplateRecord,
} from './studio-types';

export type {
  CanvasSummary,
  ComfyPreviewPayload,
  TimelineClipEdits,
  TrashedEpisodeRecord,
  WorkflowTemplateRecord,
};

// Renderer-safe DTOs structurally aligned with src/main/* engines (no node:* / electron imports).
export interface AssetUsageRecord {
  episodeId: string;
  episodeTitle: string;
  canvasId: string;
  nodeId: string;
  nodeTitle: string;
}

export interface CuratedModelEntry {
  id: string;
  name: string;
  providerKind: ProviderKind;
  modality: 'image' | 'video' | 'audio' | 'text';
  category: string;
  tags: string[];
  description?: string;
  supportsRefImage?: boolean;
  supportsAudio?: boolean;
  estimatedCu?: number;
  estimatedUsd?: number;
}

export type PoolSlotStatus = 'stopped' | 'starting' | 'running' | 'error' | 'unknown';

export interface PoolSlot {
  name: string;
  gpu: string | null;
  status: PoolSlotStatus;
  busy: boolean;
  taskId: string | null;
  startedAt: number | null;
  lastActiveAt: number;
  forwardedUrl: string | null;
}

export interface ColabSessionPoolSnapshot {
  maxConcurrent: number;
  idleTimeoutMs: number;
  slots: PoolSlot[];
}

export type RemakeShotStatus = 'pending' | 'approved' | 'skip';

export interface RemakeShot {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  keyframeRelPath?: string | null;
  notes: string;
  promptDraft: string;
  status: RemakeShotStatus;
}

export interface RemakeDocument {
  schemaVersion: 1;
  episodeId: string;
  sourceVideoRelPath: string | null;
  threshold: number;
  shots: RemakeShot[];
  updatedAt: string;
}

export interface InteractiveChoice {
  id: string;
  label: string;
  targetNodeId: string;
}

export interface InteractiveNode {
  id: string;
  title: string;
  prompt: string;
  videoRelPath?: string | null;
  isEnding: boolean;
  endingLabel?: string | null;
  choices: InteractiveChoice[];
}

export interface InteractiveStory {
  schemaVersion: 1;
  episodeId: string;
  title: string;
  startNodeId: string;
  nodes: InteractiveNode[];
  updatedAt: string;
}

export type InteractiveValidationCode =
  | 'MISSING_START'
  | 'BROKEN_TARGET'
  | 'UNREACHABLE'
  | 'DEAD_END'
  | 'NO_ENDING';

export interface InteractiveValidationIssue {
  severity: 'error' | 'warning';
  code: InteractiveValidationCode;
  nodeId?: string;
  message: string;
}

export interface InteractiveValidationResult {
  valid: boolean;
  issues: InteractiveValidationIssue[];
}

export interface InteractivePlaythroughResult {
  ok: boolean;
  path: string[];
  currentNodeId: string | null;
  ended: boolean;
  endingLabel?: string | null;
  error?: string;
}

import type {SpaceScope,SpacePhoto,SurveyRequest,FloorRequest,FloorDraft,FrozenFloor,RehearsalRequest,SpaceResult,DirectorImage,DirectorImageResult} from './space/types';
import type {Route,ScriptInput,ScriptDraft} from './director-choice';
import type {FrameScope,StillBoard,StillVersion,StillRequest} from './keyframes';
import type {ControlShot} from './control/plan';
import type {Candidate,CandidateRequest,PassData,TransferRequest,TransferResult,ReviewResult,LibraryResponse} from './control/types';
import type {Score} from './acting/types';
import type {DeskScope} from './stage-publish';
import type { StagePublish, StageResult, MoveRequest, MoveFiles } from './stage-publish';
import type { CameraPreset } from './staging';
export interface ModelRecipe {
  code: string;
  title: string;
  view: 'quad' | 'iso' | 'front' | 'back' | 'left' | 'right' | 'top';
  unit: 'm' | 'cm' | 'mm' | 'in' | 'ft';
  draw: boolean;
  allowPackage: boolean;
}
export interface LocalSetModel {
  label: string;
  path: string;
  preview?: string;
  blueprint?: string;
}
import type { Stage3DScene, Stage3DSnapshot } from './staging';
export type {
  Vec3,
  Stage3DActorKind,
  Stage3DLightKind,
  Stage3DActor,
  Stage3DLight,
  Stage3DSnapshot,
  Stage3DCamera,
  Stage3DScene,
} from './staging';

export interface ScultaProbeResult {
  available: boolean;
  command: string | null;
}

export const IPC = {
  appHealth: 'app:health',
  appSetTheme: 'app:setTheme',
  dbRoundtrip: 'db:roundtrip',
  mcpStatus: 'mcp:status',
  // dialogs / shell
  dialogOpenDirectory: 'dialog:openDirectory',
  dialogOpenFile: 'dialog:openFile',
  dialogSaveFile: 'dialog:saveFile',
  shellRevealInFolder: 'shell:revealInFolder',
  // settings
  settingsGet: 'settings:get',
  settingsSet: 'settings:set',
  // series & episode
  seriesList: 'series:list',
  seriesCreate: 'series:create',
  seriesLink: 'series:link',
  seriesRelocate: 'series:relocate',
  seriesDelete: 'series:delete',
  seriesGetDetail: 'series:getDetail',
  seriesReadBible: 'series:readBible',
  seriesWriteBible: 'series:writeBible',
  seriesExportZip: 'series:exportZip',
  seriesImportOpenTv: 'series:importOpenTv',
  seriesEnsureInbox: 'series:ensureInbox',
  episodeCreate: 'episode:create',
  episodeGet: 'episode:get',
  episodeMove: 'episode:move',
  episodeUpdateMaster: 'episode:updateMaster',
  episodeGetCanvas: 'episode:getCanvas',
  episodeMutateCanvas: 'episode:mutateCanvas',
  episodeTrash: 'episode:trash',
  episodeListTrashed: 'episode:listTrashed',
  episodeRestore: 'episode:restore',
  episodePurge: 'episode:purge',
  // multi-sub-canvas
  canvasList: 'canvas:list',
  canvasCreate: 'canvas:create',
  canvasRename: 'canvas:rename',
  canvasDelete: 'canvas:delete',
  // templates
  templatesList: 'templates:list',
  templatesSave: 'templates:save',
  templatesApply: 'templates:apply',
  // entities & casting
  entitiesList: 'entities:list',
  entitiesMutate: 'entities:mutate',
  entitiesListBatches: 'entities:listBatches',
  entitiesImportFolder: 'entities:importFolder',
  entitiesSetBatchStatus: 'entities:setBatchStatus',
  entitiesToggleBatchItemStar: 'entities:toggleBatchItemStar',
  characterEdit:'entities:characterEdit',
  portraitPreview: 'entities:portrait-preview',
  portraitChoose: 'entities:portrait-choose',
  entitiesImportAsset: 'entities:importAsset',
  entitiesPromoteAsset: 'entities:promoteAsset',
  entitiesRecycleTakeToBroll: 'entities:recycleTakeToBroll',
  entitiesFindUsages: 'entities:findUsages',
  // curated model catalog
  catalogListModels: 'catalog:listModels',
  // providers
  providersList: 'providers:list',
  providersUpsert: 'providers:upsert',
  providersDelete: 'providers:delete',
  providersProbe: 'providers:probe',
  providersListModels: 'providers:listModels',
  providersHotSwapEndpoint: 'providers:hotSwapEndpoint',
  providersExportColabNotebook: 'providers:exportColabNotebook',
  // colab-cli & plugin runner
  colabDetect: 'colab:detect',
  colabListSessions: 'colab:listSessions',
  colabStartSession: 'colab:startSession',
  colabStopSession: 'colab:stopSession',
  colabStartComfyForward: 'colab:startComfyForward',
  colabStopForward: 'colab:stopForward',
  colabAttachWeb: 'colab:attachWeb',
  webA100Launch: 'colab:webA100Launch',
  webA100: 'colab:webA100',
  webA100Progress: 'colab:webA100Progress',
  colabRunPluginNode: 'colab:runPluginNode',
  colabPoolSnapshot: 'colab:poolSnapshot',
  colabPoolSweep: 'colab:poolSweep',
  colabPoolConfig: 'colab:poolConfig',
  computeInterruptComfy: 'compute:interruptComfy',
  // orders & batch
  ordersList: 'orders:list',
  ordersPreflight: 'orders:preflight',
  ordersRunWorkflow: 'orders:runWorkflow',
  ordersUpgradeTo8Step: 'orders:upgradeTo8Step',
  ordersRetryPoll: 'orders:retryPoll',
  ordersCancel: 'orders:cancel',
  ordersResumeProvider: 'orders:resumeProvider',
  ordersExportBatch: 'orders:exportBatch',
  ordersImportBatch: 'orders:importBatch',
  ordersUsageSummary: 'orders:usageSummary',
  // media
  windowRecording: 'media:windowRecording',
  mediaFfmpegStatus: 'media:ffmpegStatus',
  mediaSetFfmpegPaths: 'media:setFfmpegPaths',
  mediaDownloadFfmpeg: 'media:downloadFfmpeg',
  mediaProbe: 'media:probe',
  mediaExtractFrame: 'media:extractFrame',
  mediaPreviewShotBridge: 'media:previewShotBridge',
  mediaPrepareShotBridge: 'media:prepareShotBridge',
  mediaExtractAudioClip: 'media:extractAudioClip',
  mediaRenderAnimatic: 'media:renderAnimatic',
  mediaRenderQcSheet: 'media:renderQcSheet',
  mediaRenderMaster: 'media:renderMaster',
  // director & agent
  agentListAdapters: 'agent:listAdapters',
  agentDetect: 'agent:detect',
  agentInteraction: 'agent:interaction',
  agentResolveInteraction: 'agent:resolveInteraction',
  chooseWriter:'director:chooseWriter',
  directorRoute:'director:route',
  directorScripts:'director:scripts',
  directAgentPlay:'director:agentPlay',
  directorStage:'director:prepareStage',
  directorMessage:'director:actionLog',
  directorCorrect:'director:correctDraft',
  directorListInstances: 'director:listInstances',
  directorUpsertInstance: 'director:upsertInstance',
  directorDeleteInstance: 'director:deleteInstance',
  directorTestConnection:'director:test-connection',
  directorDetectInstance: 'director:detectInstance',
  directorListModels: 'director:listModels',
  directorListThreads: 'director:listThreads',
  directorCreateThread: 'director:createThread',
  directorDeleteThread: 'director:deleteThread',
  directorListEvents: 'director:listEvents',
  directorRunState: 'director:runState',
  directorStartRun: 'director:startRun',
  directorInterruptRun: 'director:interruptRun',
  directorResolveSpendApproval: 'director:resolveSpendApproval',
  directorListSkills: 'director:listSkills',
  // remake workbench
  remakeLoad: 'remake:load',
  remakeSave: 'remake:save',
  remakeDetectCuts: 'remake:detectCuts',
  remakeCompile: 'remake:compile',
  // interactive drama workbench
  interactiveLoad: 'interactive:load',
  interactiveSave: 'interactive:save',
  interactiveValidate: 'interactive:validate',
  interactiveSimulate: 'interactive:simulate',
  interactiveExportHtml: 'interactive:exportHtml',
  interactiveExportZip: 'interactive:exportZip',
  // stage3d workbench
  continuityList: 'continuity:list',
  continuityRepair: 'continuity:repair',
  continuityRehearsal: 'continuity:rehearsal',
  continuityScan: 'continuity:scan',
  continuityDecide: 'continuity:decide',
  continuityCapture: 'continuity:capture',
  deskPublish: 'desk:publish',
  spaceLibrary:'space:library',spacePhotos:'space:photos',spaceSurvey:'space:survey',spaceFreeze:'space:freeze',
  exportFloorGlb:'space:floorGlb',
  spaceSet:'space:set',spaceRehearse:'space:rehearse',stopSpace:'space:stop',agentPicture:'agent:picture',
  spaceReuse:'stills:spaceReuse',
  spaceReport:'stills:spaceReport',
  frameAssessment:'stills:spaceReview',
  frameBoard:'stills:board',frameGenerate:'stills:generate',frameStop:'stills:stop',frameSelect:'stills:select',frameReceive:'stills:receive',
  controlBegin:'desk:control:begin',
  controlFrame:'desk:control:frame',
  controlEnd:'desk:control:end',
  controlCancel:'desk:control:cancel',
  controlLibrary:'desk:control:library',
  controlVersion:'desk:control:version',
  controlDraft:'desk:control:draft',
  controlInspect:'desk:control:inspect',
  controlUse:'desk:control:use',
  controlPromote:'desk:control:promote',
  playEngine:'desk:perform:engine',
  playDirect:'desk:perform:direct',
  playSave:'desk:perform:save',
  deskMoveStart: 'desk:move:start',
  deskMoveFrame: 'desk:move:frame',
  deskMoveFinish: 'desk:move:finish',
  deskMoveCancel: 'desk:move:cancel',
  deskImport: 'desk:model:import',
  deskReadModel: 'desk:model:read',
  deskReadPanorama:'desk:panorama:read',
  deskBuild: 'desk:model:build',
  deskSupport: 'desk:model:support',
  deskModels: 'desk:model:list',
  stage3dList: 'stage3d:list',
  stage3dLoad: 'stage3d:load',
  stage3dSave: 'stage3d:save',
  stage3dSnapshot: 'stage3d:snapshot',
  stage3dProbeSculta: 'stage3d:probeSculta',
  // push events (Main -> Renderer)
  evCanvasUpdated: 'ev:canvasUpdated',
  evColabSessionUpdated: 'ev:colabSessionUpdated',
  evOrdersUpdated: 'ev:ordersUpdated',
  evQueuePaused: 'ev:queuePaused',
  evPoolIdle: 'ev:poolIdle',
  evMediaProgress: 'ev:mediaProgress',
  evDirectorEvent: 'ev:directorEvent',
  evDirectorRunStatus: 'ev:directorRunStatus',
  evDirectorSpendApproval: 'ev:directorSpendApproval',
  evComfyPreview: 'ev:comfyPreview',
} as const;

export interface DbStatus {
  path: string;
  userVersion: number;
  journalMode: string;
  foreignKeys: boolean;
  tableCount: number;
  tables: string[];
  indexCount: number;
  indexes: string[];
}

export interface DbRoundtripResult {
  key: string;
  value: { checkedAt: string; nonce: string };
  matched: boolean;
}

export interface McpStatus {
  running: boolean;
  port: number | null;
  toolCount: number;
  toolsSchemaBytes: number;
  activeRunCount: number;
}

export interface AppHealth {
  version: string;
  platform: string;
  arch: string;
  electronVersion: string;
  nodeVersion: string;
  userDataDir: string;
  defaultSeriesRoot: string;
  secretsEncrypted: boolean;
  db: DbStatus;
  mcp: McpStatus;
  workerCrashCount: number;
}

export interface DetectAgentRequest {
  adapterId: string;
  config?: LaunchConfigInput;
}

export interface ResolveInteractionRequest {
  requestId: string;
  response: ApprovalResolution | QuestionResolution;
}

export interface VideoflowApi {
  getHealth(): Promise<AppHealth>;
  setTheme(mode: 'dark' | 'light' | 'system'): Promise<void>;
  runDbRoundtrip(): Promise<DbRoundtripResult>;
  getMcpStatus(): Promise<McpStatus>;
  // dialogs & shell
  openDirectory(title?: string): Promise<string | null>;
  openFile(opts?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  saveFile(opts?: { title?: string; defaultPath?: string; filters?: Array<{ name: string; extensions: string[] }> }): Promise<string | null>;
  getPathForFile(file: File): string;
  revealInFolder(absOrRel: { absPath?: string; seriesId?: string; relPath?: string }): Promise<boolean>;
  // settings
  getSetting<T = unknown>(key: string): Promise<T | null>;
  setSetting(key: string, value: unknown): Promise<void>;
  // series & episode
  listSeries(): Promise<SeriesIndexRow[]>;
  createSeries(opts: { name: string; parentDir?: string; aspectRatio?: '16:9' | '9:16' | '1:1' }): Promise<SeriesDetail>;
  linkSeries(rootPath: string, name?: string): Promise<SeriesDetail>;
  relocateSeries(seriesId: string, newRootPath: string): Promise<SeriesDetail>;
  deleteSeries(seriesId: string): Promise<boolean>;
  getSeriesDetail(seriesId: string): Promise<SeriesDetail>;
  readBible(seriesId: string): Promise<string>;
  writeBible(seriesId: string, content: string): Promise<void>;
  exportSeriesZip(seriesId: string, outZipPath: string): Promise<{ outZipPath: string; fileCount: number; sizeBytes: number }>;
  importOpenTv(seriesId: string, openTvDir: string, episodeTitle?: string): Promise<{ episode: EpisodeRecord; importedNodes: number; copiedAssets: number }>;
  ensureInboxSeries(): Promise<SeriesDetail>;
  createEpisode(seriesId: string, title: string): Promise<{ episode: EpisodeRecord; canvas: CanvasDocument }>;
  getEpisode(seriesId: string, episodeId: string): Promise<EpisodeRecord>;
  moveEpisode(opts: { fromSeriesId: string; episodeId: string; toSeriesId: string }): Promise<{ episode: EpisodeRecord; copiedLibraryFiles: number }>;
  updateEpisodeMaster(seriesId: string, episodeId: string, patch: Partial<EpisodeRecord['master']>): Promise<EpisodeRecord>;
  getCanvas(seriesId: string, episodeId: string, canvasId?: string): Promise<CanvasDocument>;
  mutateCanvas(seriesId: string, episodeId: string, expectedRevision: string, ops: CanvasMutationOp[], canvasId?: string): Promise<{ episode: EpisodeRecord; canvas: CanvasDocument; staleMarkedIds: string[] }>;
  // multi-sub-canvas
  listCanvases(seriesId: string, episodeId: string): Promise<CanvasSummary[]>;
  createCanvas(seriesId: string, episodeId: string, title: string): Promise<{ summary: CanvasSummary; canvas: CanvasDocument }>;
  renameCanvas(seriesId: string, episodeId: string, canvasId: string, title: string): Promise<CanvasSummary>;
  deleteCanvas(seriesId: string, episodeId: string, canvasId: string): Promise<boolean>;
  // recycle bin
  trashEpisode(seriesId: string, episodeId: string): Promise<TrashedEpisodeRecord>;
  listTrashedEpisodes(seriesId: string): Promise<TrashedEpisodeRecord[]>;
  restoreEpisode(seriesId: string, episodeId: string): Promise<EpisodeRecord>;
  purgeTrashedEpisode(seriesId: string, episodeId: string): Promise<boolean>;
  // templates
  listWorkflowTemplates(seriesId?: string | null): Promise<WorkflowTemplateRecord[]>;
  saveCanvasAsTemplate(seriesId: string, episodeId: string, opts: { name: string; description?: string; category?: string; canvasId?: string }): Promise<WorkflowTemplateRecord>;
  applyWorkflowTemplate(seriesId: string, episodeId: string, templateId: string, opts?: { canvasId?: string; offset?: { x: number; y: number } }): Promise<{ episode: EpisodeRecord; canvas: CanvasDocument }>;
  // entities & casting
  listEntities(seriesId: string): Promise<StoryEntity[]>;
  previewPortrait(seriesId:string, request: { id:string; image:string; updatedAt:string; crop:'shoulders'|'tight' }):Promise<{token:string; preview:string}>;
  choosePortrait(token:string, apply:boolean):Promise<{role:StoryEntity;portraitPath:string}|null>;
  editCharacters(seriesId:string,edits:import('./identity').CharacterEdit[]):Promise<EntitiesDocument>;
  mutateEntity(seriesId: string, op: EntityMutationOp): Promise<EntitiesDocument>;
  listCastBatches(seriesId: string): Promise<CastBatch[]>;
  importFolderToBatch(seriesId: string, folderPath: string, label?: string): Promise<{ batch: CastBatch; importedEntities: StoryEntity[] }>;
  setCastBatchStatus(seriesId: string, batchId: string, status: CastBatchStatus): Promise<CastBatch>;
  toggleBatchItemStar(seriesId: string, batchId: string, itemId: string, starred: boolean): Promise<CastBatch>;
  importAssetFile(opts: {
    seriesId: string;
    sourcePath: string;
    target: 'batch' | 'scenes' | 'broll' | 'voices' | 'cast' | 'episode_keyframe' | 'episode_clip' | 'episode_audio';
    batchId?: string;
    entityId?: string;
    episodeId?: string;
  }): Promise<{ assetPath: string; sha256: string; sizeBytes: number }>;
  promoteAssetToLibrary(opts: {
    seriesId: string;
    relPath: string;
    target: 'scenes' | 'broll' | 'voices';
    label?: string;
  }): Promise<{ assetPath: string; deduplicated: boolean }>;
  recycleTakeToBroll(seriesId: string, episodeId: string, nodeId: string, takeId: string, label?: string, canvasId?: string): Promise<{ brollAssetPath: string }>;
  findAssetUsages(seriesId: string, relPath: string): Promise<AssetUsageRecord[]>;
  // curated model catalog
  listCuratedModels(query?: string): Promise<CuratedModelEntry[]>;
  // providers
  listProviders(): Promise<ProviderConfigRecord[]>;
  upsertProvider(input: {
    providerId: string;
    kind: ProviderKind;
    label: string;
    enabled: boolean;
    config: ProviderConfigData;
    endpointAuth?: { endpointId: string; value: string };
    secretValue?: string | null;
    clearSecret?: boolean;
  }): Promise<ProviderConfigRecord>;
  deleteProvider(providerId: string): Promise<boolean>;
  probeProvider(providerId: string, endpointId?: string): Promise<{ ok: boolean; latencyMs: number; message?: string; comfy?: unknown }>;
  listProviderModels(providerId: string, forceRefresh?: boolean): Promise<MediaModelOption[]>;
  hotSwapEndpointUrl(providerId: string, endpointId: string, newBaseUrl: string): Promise<{ provider: ProviderConfigRecord; resumedOrderIds: string[] }>;
  exportColabNotebook(destPath: string): Promise<{ destPath: string }>;
  // colab-cli & plugin runner
  colabDetect(): Promise<ColabCliDetection>;
  colabListSessions(): Promise<ColabSessionInfo[]>;
  colabStartSession(opts: { name: string; gpu: ColabGpuTier; highMem?: boolean }): Promise<ColabSessionInfo>;
  colabStopSession(name: string): Promise<ColabSessionInfo>;
  colabStartComfyForward(opts: { name: string; gpu: ColabGpuTier; highMem?: boolean; remotePort?: number; localPort?: number }): Promise<ColabSessionInfo>;
  colabAttachWeb(name: string): Promise<ColabSessionInfo>;
  takeWebLaunch(): Promise<boolean>;
  onWebLaunch(listener: () => void): () => void;
  webA100(action: 'start' | 'cancel' | 'open', name?: string): Promise<ColabSessionInfo | null>;
  onWebA100Progress(listener: (text: string) => void): () => void;
  colabStopForward(name: string): Promise<ColabSessionInfo | null>;
  colabRunPluginNode(seriesId: string, episodeId: string, nodeId: string, canvasId?: string): Promise<{ take: NodeTake; outputPaths: string[]; stdout: string; stderr: string }>;
  interruptComfyEndpoint(baseUrl: string): Promise<{ ok: boolean; status: number }>;
  getColabPoolSnapshot(): Promise<ColabSessionPoolSnapshot>;
  sweepIdleColabSessions(): Promise<string[]>;
  setColabPoolConfig(opts: { maxConcurrent?: number; idleTimeoutMs?: number }): Promise<ColabSessionPoolSnapshot>;
  // orders & batch
  listOrders(filter?: { seriesId?: string; episodeId?: string; limit?: number }): Promise<VideoOrderRecord[]>;
  preflightShot(seriesId: string, episodeId: string, nodeId: string, canvasId?: string): Promise<PreflightResult>;
  runWorkflow(seriesId: string, episodeId: string, opts: {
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
  }): Promise<RunWorkflowResult>;
  upgradeTakeTo8Step(seriesId: string, episodeId: string, nodeId: string, takeId: string, canvasId?: string): Promise<RunWorkflowResult>;
  retryPollOrder(orderId: string): Promise<VideoOrderRecord | null>;
  cancelOrder(orderId: string, cancelRemote?: boolean): Promise<VideoOrderRecord | null>;
  resumeProviderQueue(providerId: string): Promise<void>;
  exportBatchPackage(seriesId: string, episodeId: string, opts: { canvasId?: string; nodeIds?: string[]; all?: boolean; shards?: number; autoUnassign?: boolean; createZip?: boolean }): Promise<{ batchId: string; batchDir: string; jobCount: number; shardFiles: string[]; zipPath: string | null; totalEstimatedCu: number; deduplicatedInputs: number }>;
  importBatchOutputs(seriesId: string, batchId: string, outputDir: string): Promise<BatchImportResult>;
  getUsageSummary(seriesId?: string): Promise<UsageSummary>;
  // media
  windowRecording(action: 'start' | 'stop' | 'status'): Promise<number | null>;
  getFfmpegStatus(): Promise<FfmpegStatus>;
  setFfmpegPaths(opts: { manualFfmpeg?: string | null; manualFfprobe?: string | null }): Promise<FfmpegStatus>;
  downloadManagedFfmpeg(): Promise<FfmpegStatus>;
  probeMedia(seriesId: string, relPath: string): Promise<MediaProbeInfo>;
  previewShotBridge(opts: ShotBridgeRequest): Promise<ShotBridgePreview>;
  prepareShotBridge(opts: ShotBridgeRequest, prompt: string): Promise<ShotBridgePreview>;
  extractFrame(opts: { seriesId: string; episodeId: string; canvasId?: string; nodeId: string; takeId: string; timeSec: number; entityId?: string }): Promise<{ assetPath: string }>;
  extractAudioClip(opts: { seriesId: string; episodeId: string; canvasId?: string; nodeId: string; takeId: string; startSec: number; endSec: number; entityId?: string; refText?: string }): Promise<{ assetPath: string }>;
  renderAnimatic(seriesId: string, episodeId: string, subtitleMode?: SubtitleMode, canvasId?: string): Promise<{ assetPath: string; subtitlePath: string; effectiveSubtitleMode: SubtitleMode; durationSec: number }>;
  renderQcSheet(seriesId: string, episodeId: string, canvasId?: string): Promise<{ assetPath: string }>;
  renderMaster(seriesId: string, episodeId: string, opts?: { canvasId?: string; subtitleMode?: SubtitleMode; bgmPath?: string | null; bgmVolume?: number; sfxPath?: string | null; sfxVolume?: number }): Promise<{ assetPath: string; subtitlePath: string; effectiveSubtitleMode: SubtitleMode; durationSec: number }>;
  // director & agent
  listAdapters(): Promise<AdapterInfo[]>;
  detectAgent(req: DetectAgentRequest): Promise<AgentDetection>;
  resolveInteraction(req: ResolveInteractionRequest): Promise<boolean>;
  chooseWriter(instanceId:string):Promise<{model:string;ticket:string}|null>;
  switchDirectorRoute(thread:string,route:Route):Promise<DirectorThreadRecord>;
  correctDraft(thread:string,seq:number,canvas:string,body:string):Promise<ScriptDraft>;
  scriptDrafts(s:string,e:string,c:string):Promise<ScriptDraft[]>;
  prepareStage(q:{seriesId:string;episodeId:string;canvasId:string;nodeId:string;seconds?:number;route?:Route}):Promise<{nodeId:string;sceneId:string}>;
  logDirectorAction(thread:string,prompt:string,result:string,nodeId?:string):Promise<void>;
  listAgentInstances(): Promise<AgentInstanceRecord[]>;
  upsertAgentInstance(input: {
    instanceId: string;
    adapterId: string;
    label: string;
    enabled: boolean;
    isDefault: boolean;
    config: AgentInstanceRecord['config'];
    writerTicket?:string;
    secretValue?: string | null;
    clearSecret?: boolean;
  }): Promise<AgentInstanceRecord>;
  deleteAgentInstance(instanceId: string): Promise<boolean>;
  testAgentConnection(instanceId:string):Promise<string>;
  detectAgentInstance(instanceId: string): Promise<AgentDetection>;
  listAgentModels(instanceId: string, passive?: boolean): Promise<AgentModelOption[]>;
  listDirectorThreads(seriesId: string, episodeId?: string | null): Promise<DirectorThreadRecord[]>;
  createDirectorThread(opts: { seriesId: string; episodeId: string | null; title?: string; instanceId?: string; modelId?: string | null; effort?:string|null }): Promise<DirectorThreadRecord>;
  deleteDirectorThread(threadId: string): Promise<boolean>;
  listDirectorEvents(threadId: string, afterSeq?: number, view?: 'panel'): Promise<DirectorEventRecord[]>;
  getDirectorRunState(threadId: string): Promise<{ running: boolean; interactions: InteractionRequestEnvelope[]; approvals: SpendApprovalRequest[] }>;
  startDirectorRun(opts: { writing?:ScriptInput;canvasId?: string; threadId: string; prompt: string; skillIds?: string[]; selectedNodeIds?: string[]; autoApproveSpend?: boolean; maxCuPerTurn?: number; maxUsdPerTurn?: number }): Promise<{ runId: string; status: 'completed' | 'failed' | 'interrupted';draftId?:string; error?: string }>;
  interruptDirectorRun(threadId: string): Promise<boolean>;
  resolveSpendApproval(approvalId: string, approved: boolean, reason?: string): Promise<boolean>;
  listSkills(): Promise<SkillInfo[]>;
  // remake workbench
  loadRemake(seriesId: string, episodeId: string): Promise<RemakeDocument>;
  saveRemake(seriesId: string, episodeId: string, doc: RemakeDocument): Promise<RemakeDocument>;
  detectRemakeCuts(seriesId: string, episodeId: string, videoRelPath: string, threshold?: number): Promise<RemakeDocument>;
  compileRemakeToCanvas(seriesId: string, episodeId: string, canvasId?: string): Promise<{ episode: EpisodeRecord; canvas: CanvasDocument; addedNodes: number }>;
  // interactive drama workbench
  loadInteractiveStory(seriesId: string, episodeId: string): Promise<InteractiveStory>;
  saveInteractiveStory(seriesId: string, episodeId: string, story: InteractiveStory): Promise<InteractiveStory>;
  validateInteractiveStory(story: InteractiveStory): Promise<InteractiveValidationResult>;
  simulateInteractiveStory(story: InteractiveStory, choiceIds: string[]): Promise<InteractivePlaythroughResult>;
  exportInteractiveHtml(seriesId: string, episodeId: string, outPath: string): Promise<{ outPath: string; sizeBytes: number }>;
  exportInteractiveZip(seriesId: string, episodeId: string, outPath: string): Promise<{ outPath: string; sizeBytes: number }>;
  // stage3d workbench
  listShotReviews(seriesId:string,episodeId:string,canvasId:string):Promise<ShotAssessment[]>;
  prepareRehearsal(req:ReviewRequest):Promise<{assetPath:string;durationSec:number}|null>;
  repairShot(req:ReviewRequest,options:PictureRepair):Promise<{episode:EpisodeRecord;canvas:CanvasDocument}>;
  scanShot(req:ReviewRequest,target:ReviewTarget):Promise<{episode:EpisodeRecord;canvas:CanvasDocument}>;
  decideShot(req:ReviewRequest,target:ReviewTarget,decision:Decision,note:string):Promise<{episode:EpisodeRecord;canvas:CanvasDocument}>;
  captureReviewFrame(req:ReviewRequest,fromPrevious:boolean):Promise<{assetPath:string;tail:{nodeId:string;signature:string;path:string}|null}>;
  publishDeskViews(opts:StagePublish):Promise<StageResult>;
  localDirector(choose?:boolean):Promise<string|null>;
  directAgentPlay(opts:{scene:Stage3DScene;script:string;seconds:number;route:Route}):Promise<Score>;
  directPlay(opts:{scene:Stage3DScene;script:string;seconds:number}):Promise<{score:Score;model:string;notes:string[];proposal:string}>;
  spaceLibrary(series:string):Promise<FrozenFloor[]>;
  spacePhotos(q:SpaceScope,nodes?:string[]):Promise<SpacePhoto[]>;
  spaceSurvey(q:SurveyRequest):Promise<FloorDraft>;
  spaceFreeze(q:FloorRequest):Promise<FrozenFloor>;
  exportFloorGlb(q:SpaceScope&{floorId:string;version:number},bytes:Uint8Array):Promise<string|null>;
  spaceSet(q:SpaceScope&{floorId:string;version:number}):Promise<SpaceResult>;
  spaceRehearse(q:RehearsalRequest):Promise<SpaceResult>;
  stopSpace():Promise<void>;
  agentPicture(q:DirectorImage):Promise<DirectorImageResult>;
  reuseSpaceFrames(q:FrameScope):Promise<import('./keyframes').StillVersion[]>;
  exportSpaceReport(q:FrameScope):Promise<string|null>;
  assessSpatialImage(scope:FrameScope&{key:string},version:string,route:Route):Promise<import('./keyframes').SpatialReview>;
  frameBoard(scope:FrameScope):Promise<StillBoard>;
  generateStill(options:StillRequest):Promise<StillVersion>;
  stopStill():Promise<void>;
  receiveStills(scope:FrameScope,key?:string):Promise<StillVersion[]>;
  selectStills(scope:FrameScope,items:{key:string;id:string;previous?:string}[]):Promise<number>;
  beginControl(options:TransferRequest):Promise<{id:string;shots:ControlShot[];width:number;height:number}>;
  writeControl(id:string,key:string,frame:PassData):Promise<void>;
  finishControl(id:string):Promise<TransferResult>;
  stopControl(id:string):Promise<void>;
  controlLibrary(seriesId:string,scene?:Pick<DeskScope,'episodeId'|'sceneId'>):Promise<LibraryResponse&{sceneSignature?:string}>;
  controlVersion(seriesId:string,id:string):Promise<ReviewResult>;
  draftControl(scope:DeskScope&{release:string}):Promise<{nodes:string[];added:number}>;
  inspectControl(q:CandidateRequest):Promise<Candidate|null>;
  useControl(q:CandidateRequest,candidate:string):Promise<string>;
  promoteControl(q:CandidateRequest):Promise<string>;
  savePlayGLB(scope:DeskScope,data:Uint8Array):Promise<string>;
  beginCameraMove(opts:MoveRequest):Promise<string>;
  writeCameraFrame(id:string,index:number,rgb:Uint8Array,depth:Uint8Array):Promise<void>;
  finishCameraMove(id:string):Promise<StageResult&MoveFiles>;
  cancelCameraMove(id:string):Promise<void>;
  importSetModel(seriesId:string,episodeId:string,file?:File):Promise<LocalSetModel|null>;
  readSetPanorama(seriesId:string,path:string):Promise<Uint8Array>;
  readSetModel(seriesId:string,path:string):Promise<Uint8Array>;
  listSetModels(seriesId:string,episodeId:string):Promise<LocalSetModel[]>;
  modelerSupport():Promise<{native:boolean;npx:boolean}>;
  buildSetModel(seriesId:string,episodeId:string,opts:ModelRecipe):Promise<LocalSetModel>;
  listStage3DScenes(seriesId:string,episodeId:string):Promise<Array<{id:string;title:string}>>;
  loadStage3DScene(seriesId: string, episodeId: string, sceneId: string): Promise<Stage3DScene>;
  saveStage3DScene(seriesId: string, episodeId: string, scene: Stage3DScene): Promise<Stage3DScene>;
  saveStage3DSnapshot(opts: { seriesId: string; episodeId: string; canvasId?: string; sceneId: string; label: string; pngDataUrl: string; scene?: Stage3DScene; cameraId?: string; framing?:CameraPreset; storeOnly?:boolean }): Promise<Stage3DSnapshot>;
  probeSculta(): Promise<ScultaProbeResult>;
  // push events
  onCanvasUpdated(listener: (ev: { seriesId: string; episodeId: string; kind: 'canvas' | 'entities' }) => void): () => void;
  onColabSessionUpdated(listener: (info: ColabSessionInfo) => void): () => void;
  onInteraction(listener: (payload: { threadId?: string; runId?: string; envelope: InteractionRequestEnvelope }) => void): () => void;
  onOrdersUpdated(listener: (order: VideoOrderRecord) => void): () => void;
  onQueuePaused(listener: (ev: QueuePausedEvent) => void): () => void;
  onPoolIdle(listener: (ev: PoolIdleWarning) => void): () => void;
  onMediaProgress(listener: (ev: { percent: number; stage: string }) => void): () => void;
  onDirectorEvent(listener: (ev: DirectorEventRecord) => void): () => void;
  onDirectorRunStatus(listener: (ev: { threadId: string; runId: string; status: string; error?: string }) => void): () => void;
  onDirectorSpendApproval(listener: (req: SpendApprovalRequest) => void): () => void;
  onComfyPreview(listener: (payload: ComfyPreviewPayload) => void): () => void;
}

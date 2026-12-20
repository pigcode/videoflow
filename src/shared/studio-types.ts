import { z } from 'zod';
import { motionSchema, type ContinuityReview, type MotionGuide } from './continuity';
import { planSchema, type BlockingPlan, viewSchema, type StageView } from './staging';

export type PortChannel = 'Text' | 'Image' | 'Video' | 'Audio';
export type KnownNodeKind =
  | 'Text'
  | 'Script'
  | 'Image'
  | 'Video'
  | 'Audio'
  | 'Editor'
  | 'ColabPlugin'
  | 'Frame'
  | 'Director'
  | 'Stage3D';
export type NodeKind = KnownNodeKind | (string & {});
export type ColabGpuTier = 'CPU' | 'T4' | 'L4' | 'A100' | 'H100' | 'TPU';

export interface ColabPluginParams {
  mode: 'shared_comfy' | 'script';
  sessionName: string;
  gpu: ColabGpuTier;
  highMem: boolean;
  remotePort: number;
  scriptPath?: string | null;
  inlineScript?: string | null;
  remoteOutDir?: string | null;
  keepRuntime: boolean;
}

export interface FrameNodeParams {
  width: number;
  height: number;
  color?: string | null;
}

export interface StylePresets {
  style?: string | null;
  color?: string | null;
  composition?: string | null;
  pacing?: string | null;
  camera?: string | null;
}

export interface DirectorNodeParams {
  systemHint?: string | null;
  lastPlan?: string | null;
}

export interface Stage3DNodeParams {
  performanceId?: string;
  role?: 'desk' | 'still' | 'move';
  thumb?: string;
  depthPath?: string;
  sync?: boolean;
  cameras?: number;
  cast?: number;
  setLabel?: string;
  sceneId: string;
  snapshotId?: string;
  cameraId?: string;
  view?: StageView;
  snapshotPath?: string | null;
  fov?: number;
}

export interface CanvasSummary {
  id: string;
  title: string;
  updatedAt: string;
}

export interface TrashedEpisodeRecord {
  episodeId: string;
  title: string;
  shotCount: number;
  trashedAt: string;
}

export interface WorkflowTemplateRecord {
  id: string;
  name: string;
  description: string;
  category: string;
  aspectRatio?: '16:9' | '9:16' | '1:1';
  builtIn: boolean;
  nodes: Array<Partial<CanvasNode> & { id: string; kind: NodeKind; title: string }>;
  edges: Array<{
    fromNodeId: string;
    fromChannel: PortChannel;
    toNodeId: string;
    toChannel: PortChannel;
    toPortId?: string;
  }>;
}

export interface DynamicInputPort {
  id: string;
  channel: PortChannel;
  label: string;
  slot?: string;
}

export interface ColabCliDetection {
  installed: boolean;
  binaryPath: string | null;
  version: string | null;
  uvInstalled: boolean;
  sshInstalled: boolean;
  installHint: string;
}

export interface WebComfyInfo{
 version:string;device:string;running:number;pending:number;
 reference:'present'|'missing'|'unknown';
 control:'present'|'missing'|'unknown';
 missing:string[];
}
export interface ColabSessionInfo {
 webComfy?:WebComfyInfo;
  web?: boolean;
  name: string;
  status: 'stopped' | 'starting' | 'running' | 'error' | 'unknown';
  gpu: string | null;
  raw: string;
  localPort: number | null;
  remotePort: number | null;
  forwardedUrl: string | null;
  startedAt: number | null;
  lastActiveAt: number | null;
  error?: string | null;
}
export function colabSessionLabel(status: ColabSessionInfo['status'], busy?: boolean): string {
  switch (status) {
    case 'starting': return '分配中';
    case 'running': return busy === undefined ? '运行中' : busy ? '忙碌' : '空闲';
    case 'stopped': return '已停止';
    case 'error': return '连接异常';
    case 'unknown': return '状态未知';
  }
}

export type VideoMode = 'Ref2va' | 'Fl2va' | 'I2v' | 'T2v' | 'Extend' | 'Lipsync';
export type TakeOrigin = 'Online' | 'BatchImport' | 'ManualImport' | 'LocalEdit';
export type TakeTag = '口型好' | '演技好' | '可作空镜' | '声线佳' | '串脸' | (string & {});
export type EntityKind = 'Character' | 'Scene' | 'Prop';
export type EntityImageRole = 'Primary' | 'Sheet' | 'Angle' | 'Candidate';
export type VoiceAnchorSource = 'Extracted' | 'Recorded' | 'Tts';
export type CastBatchStatus = 'active' | 'archived';
export type SubtitleMode = 'soft' | 'hard_libass' | 'hard_png_overlay';
export type NodeStatus = 'idle' | 'queued' | 'running' | 'completed' | 'failed';
export type SeriesIndexStatus = 'ok' | 'missing';

export type VideoOrderStatus =
  | 'Prepared'
  | 'Submitted'
  | 'Polling'
  | 'Succeeded'
  | 'Saved'
  | 'TimeoutUnknown'
  | 'ExpiredRuntime'
  | 'Failed'
  | 'Canceled';

export type ProviderKind =
  | 'comfyui'
  | 'minimax'
  | 'gemini'
  | 'atlascloud'
  | 'fal'
  | 'openai_compat'
  | 'wavespeed';

export interface EntityImage {
  id: string;
  assetPath: string;
  role: EntityImageRole;
  starred: boolean;
  batchId?: string | null;
  label?: string | null;
  createdAt: string;
}

export interface VoiceAnchor {
  id: string;
  assetPath: string;
  durationSec: number;
  refText?: string | null;
  source: VoiceAnchorSource;
  isDefault: boolean;
  label?: string | null;
  createdAt: string;
}

export interface StoryEntity {
  aliases?:string[];
  castMode?:import('./identity').IdentityMode;
  identity?:import('./identity').IdentityLock;
  identityVersion?:number;
  id: string;
  kind: EntityKind;
  name: string;
  slug: string;
  description: string;
  faceAnchor?: string | null;
  voiceTarget?: string | null;
  wardrobe?: string[];
  images: EntityImage[];
  voiceAnchors: VoiceAnchor[];
  tags: string[];
  updatedAt: string;
}

export interface EntitiesDocument {
  schemaVersion: 1;
  entities: StoryEntity[];
  batches: CastBatch[];
  updatedAt: string;
}

export interface CastBatchItem {
  id: string;
  assetPath: string;
  fileName: string;
  starred: boolean;
  boundEntityId?: string | null;
  boundRole?: EntityImageRole | null;
}

export interface CastBatch {
  id: string;
  label: string;
  status: CastBatchStatus;
  sourceNote?: string | null;
  items: CastBatchItem[];
  createdAt: string;
  updatedAt: string;
}

export interface ConsistencyLock {
  entityIds: string[];
  stylePrompt?: string | null;
  bibleIncluded: boolean;
}

export interface SubtitleCue {
  id: string;
  startSec: number;
  endSec: number;
  text: string;
  speaker?: string | null;
}

export interface TitleCard {
  text: string;
  subtitle?: string | null;
  startSec: number;
  endSec: number;
  position?: 'bottom-left' | 'bottom-center' | 'top-left';
}

export type TimelineTransitionPreset = 'none' | 'fade' | 'dissolve' | 'wipeleft';
export type TimelineColorFilterPreset = 'none' | 'warm' | 'cool' | 'bw' | 'cinematic';

export interface TimelineClipEdits {
  trimStartSec?: number;
  trimEndSec?: number;
  speed?: number;
  transition?: TimelineTransitionPreset;
  transitionDurationSec?: number;
  colorFilter?: TimelineColorFilterPreset;
}

export interface ShotMeta extends TimelineClipEdits {
  blocking?: BlockingPlan | null;
  bridge?: { fromNodeId: string; toNodeId: string };
  shotIndex: number;
  sceneLabel: string;
  dialogue: string;
  subtitles: SubtitleCue[];
  titleCard?: TitleCard | null;
  approvedTakeId?: string | null;
  audioDuckBgm: boolean;
}

/** Materialized inputs of a four-step or motion-guided H3 shot. Never store credentials or scripts here. */
export type TakeInputs = Pick<
  VideoNodeParams,
  'motion' | 'refImages' | 'refAudios' | 'width' | 'height' | 'fps' | 'lengthFrames' | 'nativeAudio'
> & { anchorIndex?: number };

export interface NodeTake {
  repair?: {
    startSec: number;
    endSec: number;
    sourceIn: number;
    sourcePath: string;
    zoom?: number;
    panX?: number;
    panY?: number;
  };
  inputs?: TakeInputs;
  takeId: string;
  providerId: string;
  endpointId?: string | null;
  modelId: string;
  mode?: VideoMode | null;
  steps?: number | null;
  seed?: number | null;
  prompt: string;
  inputFingerprint: string;
  outputAssets: string[];
  outputDigest: string;
  durationMs: number;
  costUsd: number;
  computeUnits: number;
  tags: TakeTag[];
  origin: TakeOrigin;
  createdAt: string;
}

export interface VideoNodeParams {
  /** A user-selected first-frame composition among ordinary Ref2va images, never an implicit cast portrait. */
  anchorImage?: string | null;
  motion?: MotionGuide | null;
  mode: VideoMode;
  refImages: string[];
  refAudios: string[];
  firstFrame?: string | null;
  lastFrame?: string | null;
  nativeAudio: boolean;
  steps: number;
  seed: number;
  fps: number;
  lengthFrames: number;
  width: number;
  height: number;
  durationSec?: number | null;
  trimStartSec?: number | null;
  offloadTarget?: 'google_flow' | null;
  providerId?: string | null;
  colabSession?: string | null;
  modelId?: string | null;
  customWorkflowJson?: string | null;
}

export type MediaNodeCompute = Pick<VideoNodeParams, 'providerId' | 'modelId' | 'colabSession' | 'customWorkflowJson'>;

export interface CanvasNode {
  characterCast?:import('./identity').CharacterUse[]|null;
  review?: ContinuityReview;
  compute?: MediaNodeCompute | null;
  id: string;
  kind: NodeKind;
  title: string;
  position: { x: number; y: number };
  prompt: string;
  textContent?: string;
  outputPath?: string | null;
  entityIds?: string[];
  consistencyLock?: ConsistencyLock | null;
  video?: VideoNodeParams | null;
  shotMeta?: ShotMeta | null;
  plugin?: ColabPluginParams | null;
  frame?: FrameNodeParams | null;
  groupId?: string | null;
  abBranchLabel?: string | null;
  stylePresets?: StylePresets | null;
  directorNode?: DirectorNodeParams | null;
  stage3d?: Stage3DNodeParams | null;
  takes: NodeTake[];
  selectedTakeId?: string | null;
  // Transient runtime fields (excluded from revision SHA-256)
  status: NodeStatus;
  lastJobId?: string | null;
  errorMessage?: string | null;
  stale: boolean;
  staleReason?: string | null;
  [extra: string]: unknown;
}

export interface CanvasEdge {
  id: string;
  fromNodeId: string;
  fromChannel: PortChannel;
  toNodeId: string;
  toChannel: PortChannel;
  toPortId?: string;
}

export interface CanvasDocument {
  schemaVersion: 1;
  id: string;
  seriesId: string;
  episodeId: string;
  revision: string;
  storyboardOrder?: string[];
  /** A continuous dialogue stem starts at time zero and replaces clip audio on this canvas only. */
  dialoguePath?: string;
  consistencyLock?: ConsistencyLock | null;
  nodes: CanvasNode[];
  edges: CanvasEdge[];
  updatedAt: string;
}

export interface EpisodeSummary {
  id: string;
  title: string;
  episodeNumber: number;
  relDir: string;
  shotCount: number;
  updatedAt: string;
}

export interface MasterExportSettings {
  width: number;
  height: number;
  fps: number;
  subtitleMode: SubtitleMode;
  loudnessLufs: number;
  bgmPath?: string | null;
  bgmVolume: number;
  sfxPath?: string | null;
  sfxVolume?: number;
}

export interface ExportArtifact {
  canvasId?: string;
  id: string;
  kind: 'animatic' | 'master' | 'qc_sheet';
  assetPath: string;
  subtitlePath?: string | null;
  effectiveSubtitleMode?: SubtitleMode | null;
  durationSec?: number | null;
  sizeBytes: number;
  createdAt: string;
}

export interface EpisodeRecord {
  schemaVersion: 1;
  id: string;
  seriesId: string;
  title: string;
  episodeNumber: number;
  storyboardOrder: string[];
  canvases?: CanvasSummary[];
  master: MasterExportSettings;
  exports: ExportArtifact[];
  stats: {
    totalCostUsd: number;
    totalComputeUnits: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface SeriesDefaults {
  width: number;
  height: number;
  fps: number;
  aspectRatio: '16:9' | '9:16' | '1:1';
  defaultSteps: number;
  defaultLengthFrames: number;
}

export interface SeriesRecord {
  schemaVersion: 1;
  id: string;
  name: string;
  slug: string;
  isInbox?: boolean;
  defaults: SeriesDefaults;
  consistencyLock?: ConsistencyLock | null;
  episodes: EpisodeSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface SeriesIndexRow {
  seriesId: string;
  name: string;
  rootPath: string;
  status: SeriesIndexStatus;
  isInbox?: boolean;
  lastOpenedAt: number;
  createdAt: number;
}

export interface SeriesDetail {
  index: SeriesIndexRow;
  series: SeriesRecord;
  entities: StoryEntity[];
  batches: CastBatch[];
  brollAssets: string[];
  sceneAssets: string[];
  voiceAssets: string[];
  bibleExcerpt: string;
}

export type CanvasMutationOp =
  | { type: 'addNode'; node: Partial<CanvasNode> & { kind: NodeKind; title: string }; afterNodeId?: string | null; atIndex?: number }
  | { type: 'updateNode'; nodeId: string; patch: Partial<CanvasNode> }
  | { type: 'deleteNode'; nodeId: string }
  | { type: 'addEdge'; edge: Omit<CanvasEdge, 'id'> & { id?: string }; atIndex?: number }
  | { type: 'deleteEdge'; edgeId: string }
  | { type: 'reorderStoryboard'; nodeIds: string[] }
  | { type: 'setDialogueTrack'; path: string | null }
  | { type: 'setConsistencyLock'; nodeId?: string | null; lock: ConsistencyLock | null }
  | { type: 'selectTake'; nodeId: string; takeId: string; approve?: boolean }
  | { type: 'updateTakeTags'; nodeId: string; takeId: string; tags: TakeTag[] }
  | { type: 'groupNodes'; nodeIds: string[]; title?: string; frameId?: string }
  | { type: 'ungroupNodes'; groupId: string }
  | { type: 'duplicateAsAbBranch'; nodeId: string; branchLabel?: string };

export type EntityMutationOp =
  | {
      type: 'upsert';
      entity: Partial<StoryEntity> & { kind: EntityKind; name: string };
    }
  | { type: 'delete'; entityId: string }
  | {
      type: 'bindImage';
      entityId: string;
      assetPath: string;
      role: EntityImageRole;
      batchId?: string | null;
      starred?: boolean;
      label?: string | null;
    }
  | {
      type: 'updateImage';
      entityId: string;
      imageId: string;
      role?: EntityImageRole;
      starred?: boolean;
      remove?: boolean;
    }
  | {
      type: 'addVoiceAnchor';
      entityId: string;
      assetPath: string;
      durationSec: number;
      refText?: string | null;
      source: VoiceAnchorSource;
      isDefault?: boolean;
      label?: string | null;
    }
  | {
      type: 'setDefaultVoice';
      entityId: string;
      voiceId: string;
    }
  | {
      type: 'removeVoice';
      entityId: string;
      voiceId: string;
    };

export function orderCanvasId(order: VideoOrderRecord): string {
  return typeof order.payload.canvasId === 'string' ? order.payload.canvasId : 'main';
}

export interface VideoOrderRecord {
  orderId: string;
  seriesId: string;
  episodeId: string;
  nodeId: string;
  providerId: string;
  endpointId: string | null;
  modelId: string;
  remoteTaskId: string | null;
  inputFingerprint: string;
  status: VideoOrderStatus;
  steps: number | null;
  seed: number | null;
  estimatedCu: number;
  estimatedUsd: number;
  actualUsd: number | null;
  errorMessage: string | null;
  payload: Record<string, unknown>;
  createdAt: number;
  updatedAt: number;
}

export interface UsageLedgerEntry {
  entryId: string;
  seriesId: string;
  episodeId: string | null;
  orderId: string | null;
  providerId: string;
  modelId: string;
  modality: 'image' | 'video' | 'audio' | 'text';
  durationMs: number;
  estimatedCu: number;
  costUsd: number;
  createdAt: number;
}

export interface UsageBucket {
  key: string;
  count: number;
  estimatedCu: number;
  costUsd: number;
  durationMs: number;
}

export interface UsageSummary {
  totalOrders: number;
  totalEstimatedCu: number;
  totalCostUsd: number;
  totalDurationMs: number;
  bySeries: UsageBucket[];
  byEpisode: UsageBucket[];
  byProvider: UsageBucket[];
  byModality: UsageBucket[];
}

export interface ComfyEndpointConfig {
  id: string;
  label: string;
  baseUrl: string;
  cuPerHour: number;
  enabled: boolean;
  allowLanHttp?: boolean;
  authHeaderName?: string | null;
  authHeaderSecretRef?: string | null;
  // Runtime probe cache (not persisted secrets)
  lastProbe?: ComfyProbeInfo | null;
}

export interface ComfyProbeInfo {
  ok: boolean;
  latencyMs: number;
  vramFreeBytes: number | null;
  vramTotalBytes: number | null;
  ramFreeBytes: number | null;
  runningCount: number;
  pendingCount: number;
  error?: string | null;
  probedAt: number;
}

export interface ProviderConfigData {
  baseUrl?: string;
  allowLanHttp?: boolean;
  arkCompat?: boolean;
  videoModel?: string;
  imageModel?: string;
  audioModel?: string;
  textModel?: string;
  defaultModel?: string;
  endpoints?: ComfyEndpointConfig[];
  weightOverrides?: {
    ref2vaUnet?: string;
    fl2vaUnet?: string;
    ref2vaLora4Step?: string;
    ref2vaLora8Step?: string;
    fl2vaLora8Step?: string;
    clipName?: string;
    videoVae?: string;
    audioVae?: string;
    controlPatch?: string;
  };
  frameStep?: number;
  concurrency?: number;
  pollTimeoutMs?: number;
  pollIntervalMs?: number;
  failFastThreshold?: number;
  [extra: string]: unknown;
}

export interface ProviderConfigRecord {
  providerId: string;
  kind: ProviderKind;
  label: string;
  enabled: boolean;
  config: ProviderConfigData;
  secretRef: string | null;
  hasSecret?: boolean;
  updatedAt: number;
}

export interface MediaModelOption {
  id: string;
  displayName: string;
  modality: 'image' | 'video' | 'audio' | 'text';
  providerId: string;
  providerKind: ProviderKind;
  stepsOptions?: number[];
  estimatedUsdPerCall?: number;
  estimatedCuPerCall?: number;
}

export interface AgentInstanceRecord {
  instanceId: string;
  adapterId: string;
  label: string;
  enabled: boolean;
  isDefault: boolean;
  config: {
    binaryPath?: string | null;
    launchArgs?: string[];
    envKeys?: string[];
    defaultModelId?: string | null;
    defaultEffort?: string | null;
    useOpenCodeGo?:boolean;
    models?: string[];
    providerId?: string;
    note?: string;
    profileDir?: string | null;
  };
  secretRef: string | null;
  hasSecret?: boolean;
  updatedAt: number;
}

export interface DirectorThreadRecord {
  effort?: string | null;
  threadId: string;
  seriesId: string;
  episodeId: string | null;
  title: string;
  instanceId: string;
  modelId: string | null;
  nativeSessionId: string | null;
  continuationKey: string | null;
  archived: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface DirectorRunRecord {
  runId: string;
  threadId: string;
  status: 'running' | 'completed' | 'failed' | 'interrupted';
  promptText: string;
  turnBinding: Record<string, unknown>;
  usage: Record<string, unknown> | null;
  errorMessage: string | null;
  startedAt: number;
  finishedAt: number | null;
}

export interface DirectorEventRecord {
  seq: number;
  threadId: string;
  runId: string;
  kind: string;
  payload: unknown;
  createdAt: number;
}

export interface BatchJobItem {
  anchorIndex?: number;
  controls?: string[];
  id: string;
  prompt: string;
  images: string[];
  audios: string[];
  steps: number;
  lora: string;
  width: number;
  height: number;
  length: number;
  seed: number;
}

export interface BatchManifestItem {
  inputs?: TakeInputs;
  prompt?: string;
  mode?: VideoMode;
  id: string;
  nodeId: string;
  shotIndex: number;
  inputFingerprint: string;
  steps: number;
  seed: number;
  estimatedCu: number;
  shard: number;
}

export interface BatchManifest {
  canvasId?: string;
  schemaVersion: 1;
  batchId: string;
  seriesId: string;
  episodeId: string;
  createdAt: string;
  autoUnassign: boolean;
  shards: number;
  shardFiles: string[];
  items: BatchManifestItem[];
}

export interface BatchImportResult {
  batchId: string;
  imported: Array<{ id: string; nodeId: string; takeId: string; assetPath: string }>;
  skipped: Array<{ id: string; nodeId: string; reason: string }>;
  invalid: Array<{ id: string; filePath: string; reason: string }>;
  missing: string[];
}

export type FfmpegSource = 'manual' | 'path' | 'managed' | 'missing';

export interface FfmpegStatus {
  source: FfmpegSource;
  ffmpegPath: string | null;
  ffprobePath: string | null;
  version: string | null;
  hasLibass: boolean;
  encoders: string[];
  preferredEncoder: string | null;
  managedAvailable: boolean;
  managedDownloadAvailable?: boolean;
  manifestNote?: string | null;
}

export interface MediaProbeInfo {
  durationSec: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string | null;
  audioCodec: string | null;
  hasAudio: boolean;
  sizeBytes: number;
}

export interface PreflightResult {
  characterReferences?:{entityId:string;name:string;version:number;picture?:number;voice?:number}[];
  ok: boolean;
  errors: string[];
  warnings: string[];
  suggestedDurationSec: number | null;
}

export interface RunWorkflowResult {
  orderIds: string[];
  reusedOrderIds: string[];
  duplicateTakes: Array<{ nodeId: string; takeId: string; suggestedSeed: number }>;
  unknownOrders: Array<{ nodeId: string; orderId: string }>;
  skippedOffloadNodeIds: string[];
  preflightErrors: Array<{ nodeId: string; errors: string[] }>;
  estimatedCu: number;
  estimatedUsd: number;
  estimatedDurationSec: number;
}

export interface SpendApprovalRequest {
  threadId?: string;
  approvalId: string;
  runId: string;
  seriesId: string;
  episodeId: string;
  shotCount: number;
  providerLabel: string;
  steps: number;
  estimatedDurationSec: number;
  estimatedCu: number;
  estimatedUsd: number;
}

export interface PoolIdleWarning {
  providerId: string;
  endpointId: string;
  endpointLabel: string;
  idleMinutes: number;
  estimatedWastedCu: number;
}

export interface QueuePausedEvent {
  providerId: string;
  category: string;
  consecutiveFailures: number;
  lastError: string;
}

export interface ComfyPreviewPayload {
  canvasId?: string;
  seriesId: string;
  episodeId: string;
  nodeId: string;
  promptId?: string;
  value?: number;
  max?: number;
  previewDataUrl?: string;
}

export interface SkillInfo {
  title?: string;
  local?: boolean;
  id: string;
  name: string;
  description: string;
  category?: string;
  content: string;
}

/** Keep old wires visible across mode changes so the user can remove them or switch back. */
export function getDynamicInputPorts(
  node: Pick<CanvasNode, 'kind' | 'video'>,
  connected: readonly PortChannel[] = [],
): DynamicInputPort[] {
  const ports = modeInputPorts(node);
  if (node.kind !== 'Video') return ports;
  if (node.video?.motion?.kind === 'depth' && node.video.mode === 'Ref2va')
    ports.push({ id: 'stage_depth', channel: 'Video', label: '运镜深度', slot: 'stage_depth' });
  const names = { Text: '文本', Image: '图像', Video: '视频', Audio: '音频' };
  for (const channel of connected) {
    if (ports.some(port => port.channel === channel)) continue;
    if (node.video?.mode === 'Lipsync' && channel === 'Image' && !node.video.modelId?.includes('sync-lipsync')) {
      ports.push({ id: 'ref_image', channel, label: '人物图像', slot: 'ref_image' });
    } else {
      ports.push({ id: 'retained-' + channel, channel, label: '已连接' + names[channel] + '，请切换模式或移除连线' });
    }
  }
  return ports;
}

function modeInputPorts(node: Pick<CanvasNode, 'kind' | 'video'>): DynamicInputPort[] {
  switch (node.kind) {
    case 'Video': {
      const mode: VideoMode = node.video?.mode ?? 'Ref2va';
      switch (mode) {
        case 'Ref2va':
          return [
            { id: 'text', channel: 'Text', label: '提示词', slot: 'text' },
            { id: 'ref_image', channel: 'Image', label: '参考图', slot: 'ref_image' },
            { id: 'audio', channel: 'Audio', label: '参考音频', slot: 'audio' },
          ];
        case 'Fl2va':
          return [
            { id: 'text', channel: 'Text', label: '提示词', slot: 'text' },
            { id: 'first_frame', channel: 'Image', label: '首帧', slot: 'first_frame' },
            { id: 'last_frame', channel: 'Image', label: '尾帧', slot: 'last_frame' },
            { id: 'audio', channel: 'Audio', label: '参考音频', slot: 'audio' },
          ];
        case 'I2v':
          return [
            { id: 'text', channel: 'Text', label: '提示词', slot: 'text' },
            { id: 'first_frame', channel: 'Image', label: '首帧', slot: 'first_frame' },
          ];
        case 'T2v':
          return [{ id: 'text', channel: 'Text', label: '提示词', slot: 'text' }];
        case 'Extend':
          return [
            { id: 'text', channel: 'Text', label: '提示词', slot: 'text' },
            { id: 'video-extend', channel: 'Video', label: '续写视频', slot: 'video-extend' },
          ];
        case 'Lipsync':
          if (node.video?.modelId?.includes('infinitetalk')) {
            return [
              { id: 'ref_image', channel: 'Image', label: '人物图像', slot: 'ref_image' },
              { id: 'lipsync', channel: 'Audio', label: '驱动音频', slot: 'lipsync' },
            ];
          }
          return [
            { id: 'video', channel: 'Video', label: '源视频', slot: 'video' },
            { id: 'lipsync', channel: 'Audio', label: '驱动音频', slot: 'lipsync' },
          ];
        default:
          return [
            { id: 'text', channel: 'Text', label: '提示词', slot: 'text' },
            { id: 'ref_image', channel: 'Image', label: '参考图', slot: 'ref_image' },
            { id: 'audio', channel: 'Audio', label: '参考音频', slot: 'audio' },
          ];
      }
    }
    case 'Image':
      return [
        { id: 'text', channel: 'Text', label: '提示词', slot: 'text' },
        { id: 'ref_image', channel: 'Image', label: '参考图', slot: 'ref_image' },
      ];
    case 'Audio':
      return [
        { id: 'text', channel: 'Text', label: '文案 / 提示词', slot: 'text' },
        { id: 'audio', channel: 'Audio', label: '参考音频', slot: 'audio' },
      ];
    case 'Text':
      return [{ id: 'text', channel: 'Text', label: '文本输入', slot: 'text' }];
    case 'Script':
      return [{ id: 'text', channel: 'Text', label: '文本输入', slot: 'text' }];
    case 'Director':
      return [{ id: 'text', channel: 'Text', label: '导演指令', slot: 'text' }];
    case 'Stage3D':
      return [
        { id: 'text', channel: 'Text', label: '场景描述', slot: 'text' },
        { id: 'ref_image', channel: 'Image', label: '参考图', slot: 'ref_image' },
      ];
    case 'ColabPlugin':
      return [
        { id: 'text', channel: 'Text', label: '文本', slot: 'text' },
        { id: 'image', channel: 'Image', label: '图像', slot: 'image' },
        { id: 'video', channel: 'Video', label: '视频', slot: 'video' },
        { id: 'audio', channel: 'Audio', label: '音频', slot: 'audio' },
      ];
    case 'Editor':
      return [
        { id: 'video', channel: 'Video', label: '视频轨', slot: 'video' },
        { id: 'audio', channel: 'Audio', label: '音频轨', slot: 'audio' },
        { id: 'image', channel: 'Image', label: '贴图 / 封面', slot: 'image' },
        { id: 'text', channel: 'Text', label: '字幕 / 标题', slot: 'text' },
      ];
    case 'Frame':
      return [];
    default:
      return [];
  }
}

/** Only old, unlabelled FL2VA edges use insertion order. Keep explicit slots on reload. */
export function inputPortForEdge(
  target: CanvasNode,
  edge: CanvasEdge,
  edges: CanvasEdge[],
): DynamicInputPort | undefined {
  const ports = getDynamicInputPorts(target).filter(p => p.channel === edge.toChannel);
  if (ports.length <= 1) return ports[0];
  const explicit = ports.find(p => p.id === edge.toPortId);
  if (explicit) return explicit;
  const incoming = edges.filter(e => e.toNodeId === target.id && e.toChannel === edge.toChannel);
  const unbound = ports.filter(p => !incoming.some(e => e.toPortId === p.id));
  const legacy = incoming.filter(e => !ports.some(p => p.id === e.toPortId));
  return unbound[legacy.findIndex(e => e.id === edge.id)] ?? ports[0];
}

export const StylePresetsSchema = z
  .object({
    style: z.string().nullable().optional(),
    color: z.string().nullable().optional(),
    composition: z.string().nullable().optional(),
    pacing: z.string().nullable().optional(),
    camera: z.string().nullable().optional(),
  })
  .passthrough();

export const DirectorNodeParamsSchema = z
  .object({
    systemHint: z.string().nullable().optional(),
    lastPlan: z.string().nullable().optional(),
  })
  .passthrough();

export const Stage3DNodeParamsSchema = z
  .object({
    sceneId: z.string().min(1),
    role: z.enum(['desk', 'still', 'move']).optional(),
    performanceId: z.string().min(1).max(256).optional(),
    thumb: z.string().optional(),
    depthPath: z.string().optional(),
    sync: z.boolean().optional(),
    snapshotPath: z.string().nullable().optional(),
    snapshotId: z.string().optional(),
    cameraId: z.string().optional(),
    view: viewSchema.optional(),
    fov: z.number().optional(),
  })
  .passthrough();

export const CanvasNodeSchema = z
  .object({
    id: z.string().min(1),
    kind: z.string().min(1),
    title: z.string(),
    position: z.object({ x: z.number(), y: z.number() }),
    prompt: z.string(),
    groupId: z.string().nullable().optional(),
    abBranchLabel: z.string().nullable().optional(),
    stylePresets: StylePresetsSchema.nullable().optional(),
    directorNode: DirectorNodeParamsSchema.nullable().optional(),
    stage3d: Stage3DNodeParamsSchema.nullable().optional(),
    shotMeta: z.object({ blocking: planSchema.nullish() }).passthrough().nullish(),
    video: z.object({ motion: motionSchema.nullish(), anchorImage: z.string().min(1).max(2048).nullish() }).passthrough().nullish(),
    takes: z.array(z.record(z.string(), z.unknown())).default([]),
    status: z.enum(['idle', 'queued', 'running', 'completed', 'failed']).default('idle'),
    stale: z.boolean().default(false),
  })
  .passthrough();

export const CanvasDocumentSchema = z
  .object({
    schemaVersion: z.literal(1),
    id: z.string().min(1),
    seriesId: z.string().min(1),
    episodeId: z.string().min(1),
    revision: z.string().min(1),
    storyboardOrder: z.array(z.string()).optional(),
    dialoguePath: z.string().min(1).max(512).optional(),
    nodes: z.array(CanvasNodeSchema),
    edges: z.array(
      z.object({
        id: z.string().min(1),
        fromNodeId: z.string().min(1),
        fromChannel: z.enum(['Text', 'Image', 'Video', 'Audio']),
        toNodeId: z.string().min(1),
        toChannel: z.enum(['Text', 'Image', 'Video', 'Audio']),
        toPortId: z.string().optional(),
      }),
    ),
    updatedAt: z.string(),
  })
  .passthrough();

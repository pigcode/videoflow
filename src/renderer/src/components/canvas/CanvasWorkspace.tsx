import type {SpaceLaunch} from '@shared/space/types';
import { editCanvas, waitForCanvasEdits } from '../../canvas-edits';
import { estimateNodeSize } from '@shared/canvas-layout';
import { timelineSpans } from '@shared/timeline';
import { attachImage } from '@shared/frames';
import { isStoryboardShot, storyboardOrder } from '@shared/storyboard';
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from 'react';
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  useReactFlow,
  useUpdateNodeInternals,
  type Connection,
  type Edge,
  type EdgeTypes,
  type Node,
  type OnConnectEnd,
  type OnConnectStart,
  type OnNodesChange,
  type OnSelectionChangeFunc,
} from '@xyflow/react';
import {
  AudioLines,
  Box,
  ChevronDown,
  Clapperboard,
  FileText,
  Film,
  FolderOpen,
  FolderPlus,
  GitFork,
  Group,
  Hand,
  Image as ImageIcon,
  ImagePlus,
  LayoutGrid,
  LayoutList,
  LayoutTemplate,
  Layers,
  Map as MapIcon,
  Maximize2,
  MousePointer2,
  Play,
  Plus,
  Save,
  Scissors,
  Search,
  Sparkles,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import {
  getDynamicInputPorts,
  inputPortForEdge,
  type CanvasDocument,
  type CanvasMutationOp,
  type CanvasNode,
  type ColabSessionInfo,
  type ComfyPreviewPayload,
  type EpisodeRecord,
  type NodeKind,
  type PortChannel,
  type ProviderConfigRecord,
  type SeriesDetail,
  type WorkflowTemplateRecord,
} from '@shared/studio-types';
import { localModel, modelNodeForFile, videoParamsFromFile } from '../../import-files';
import { AnimatedGlowEdge } from './AnimatedGlowEdge';
import { AssetDrawer, type AssetDrawerTab, type DroppedAssetPayload } from './AssetDrawer';
import { FloatingNodePromptBar } from './FloatingNodePromptBar';
import {
  CanvasHistoryStack,
  buildCanvasRestoreOps,
  parsePortChannel,
  resolveInputHandleId,
  withGroupMembers,
} from './history';
import { studioNodeTypes, type NodeQuickAction, type StudioNodeData } from './StudioNodes';

export type CanvasExternalPanel = 'none' | 'nodes' | 'templates' | 'assets' | 'add' | 'features';

const studioEdgeTypes: EdgeTypes = {
  glow: AnimatedGlowEdge,
};

function getClientCoords(ev: MouseEvent | TouchEvent): { x: number; y: number } {
  if ('touches' in ev && ev.touches[0]) {
    return { x: ev.touches[0].clientX, y: ev.touches[0].clientY };
  }
  if ('changedTouches' in ev && ev.changedTouches[0]) {
    return { x: ev.changedTouches[0].clientX, y: ev.changedTouches[0].clientY };
  }
  const me = ev as MouseEvent;
  return { x: me.clientX, y: me.clientY };
}

interface FloatingMenuState {
  screenX: number;
  screenY: number;
  flowPos: { x: number; y: number };
  connectFrom?: { nodeId: string; channel: PortChannel };
}

const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;
const VIDEO_EXT_RE = /\.(mp4|mov|webm|m4v)$/i;
const AUDIO_EXT_RE = /\.(wav|mp3|m4a|ogg|flac)$/i;

function isEditableElement(el: Element | null): boolean {
  if (!el) return false;
  const htmlEl = el as HTMLElement;
  const tag = htmlEl.tagName?.toLowerCase();
  return tag === 'input' || tag === 'textarea' || tag === 'select' || Boolean(htmlEl.isContentEditable);
}

function kindMiniIcon(kind: string) {
  switch (kind) {
    case 'Video':
      return Film;
    case 'Image':
      return ImageIcon;
    case 'Audio':
      return Volume2;
    case 'Director':
      return Clapperboard;
    case 'Stage3D':
      return Box;
    case 'ColabPlugin':
      return Zap;
    case 'Editor':
      return LayoutList;
    case 'Script':
      return Sparkles;
    case 'Frame':
      return Layers;
    default:
      return FileText;
  }
}

const NODE_CATALOG_GROUPS: Array<{
  title: string;
  items: Array<{ kind: NodeKind; label: string; desc: string; Icon: typeof Film }>;
}> = [
  {
    title: '文本与导演',
    items: [
      { kind: 'Text', label: '文本节点', desc: '提示词与设定', Icon: FileText },
      { kind: 'Script', label: '脚本节点', desc: '分集剧本卡片', Icon: Sparkles },
      { kind: 'Director', label: '导演节点', desc: '规划与指令约束', Icon: Clapperboard },
    ],
  },
  {
    title: '媒体生成',
    items: [
      { kind: 'Image', label: '图像节点', desc: '关键帧与参考图', Icon: ImageIcon },
      { kind: 'Video', label: '视频节点', desc: '分镜视频生成', Icon: Film },
      { kind: 'Audio', label: '音频节点', desc: '声线、配音与音乐', Icon: Volume2 },
    ],
  },
  {
    title: '场景与扩展',
    items: [
      { kind: 'Stage3D', label: '3D 场景', desc: '机位预演与快照', Icon: Box },
      { kind: 'ColabPlugin', label: 'Colab 插件', desc: '远程 GPU 与脚本', Icon: Zap },
    ],
  },
  {
    title: '合成与组织',
    items: [
      { kind: 'Editor', label: '合成输出', desc: '连接时间线渲染', Icon: LayoutList },
      { kind: 'Frame', label: '分组框', desc: '归类阶段节点', Icon: Layers },
    ],
  },
];

export function CanvasWorkspace({
  detail,
  episode,
  canvas,
  canvasId = 'main',
  providers,
  colabSessions,
  selectedNodeId,
  focusRequest,
  rightInsetPx = 48,
  storyboardOpen = false,
  bottomTimelineDocked = false,
  externalPanel,
  onExternalPanelChange,
  onOpenWorkbench,
  onStill,onStudioTask,
  onHistoryStateChange,
  historyActionRef,
  previewsByNode,
  onInterruptNode,
  hideLeftDock = false,
  onSelectNode,
  onInspectNode,
  onToggleStoryboard,
  onOpenTimeline,
  onOpenLibraryTab,
  onMoveEpisode,
  onToggleColab,
  onCanvasUpdated,
  onOrdersUpdated,
  onNotify,
}: {
  detail: SeriesDetail;
  episode: EpisodeRecord;
  canvas: CanvasDocument;
  canvasId?: string;
  providers: ProviderConfigRecord[];
  colabSessions: ColabSessionInfo[];
  selectedNodeId: string | null;
  focusRequest: { nodeId: string; nonce: number } | null;
  rightInsetPx?: number;
  storyboardOpen?: boolean;
  bottomTimelineDocked?: boolean;
  externalPanel?: CanvasExternalPanel;
  onExternalPanelChange?: (p: CanvasExternalPanel) => void;
  onStill?:(nodeId:string)=>void;
  onStudioTask?:(arg:SpaceLaunch)=>void;
  onOpenWorkbench?: (
    wb: 'stage3d' | 'remake' | 'interactive' | 'timeline',
    opts?: {sceneId?:string;cameraId?:string;command?:'model'|'actor'|'sync'|'perform'},
  ) => void;
  onHistoryStateChange?: (state: { canUndo: boolean; canRedo: boolean }) => void;
  historyActionRef?: MutableRefObject<{ undo: () => void; redo: () => void } | null>;
  previewsByNode?: Record<string, ComfyPreviewPayload>;
  onInterruptNode?: (nodeId: string) => void;
  hideLeftDock?: boolean;
  onSelectNode: (id: string | null) => void;
  onInspectNode: (id: string) => void;
  onToggleStoryboard?: () => void;
  onOpenTimeline?: () => void;
  onOpenLibraryTab?: () => void;
  onMoveEpisode?: () => void;
  onToggleColab?: (nodeId: string, action: 'start' | 'stop' | 'run_script') => void;
  onCanvasUpdated: (ep: EpisodeRecord, c: CanvasDocument) => void;
  onOrdersUpdated: () => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const seriesId = detail.series.id;
  const reactFlow = useReactFlow();
  const updateNodeInternals = useUpdateNodeInternals();
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const pendingConnectRef = useRef<{ nodeId: string; channel: PortChannel } | null>(null);
  const historyRef = useRef(new CanvasHistoryStack(50));
  const historyBusyRef = useRef(false);
  const canvasRef = useRef(canvas);

  useEffect(() => {
    canvasRef.current = canvas;
  }, [canvas]);

  const historyKey = `${seriesId}:${episode.id}:${canvasId}`;

  const fitPadding = useMemo(
    () =>
      ({
        top: '56px',
        left: hideLeftDock ? '48px' : '84px',
        bottom: bottomTimelineDocked ? '40px' : '110px',
        right: `${rightInsetPx}px`,
      }) as const,
    [rightInsetPx, bottomTimelineDocked, hideLeftDock],
  );

  const [tool, setTool] = useState<'select' | 'pan'>('select');
  const [internalPanel, setInternalPanel] = useState<CanvasExternalPanel>('none');
  const [assetInitialTab, setAssetInitialTab] = useState<AssetDrawerTab>('entities');
  const [assetTabNonce, setAssetTabNonce] = useState(0);
  const [cursorMenu, setCursorMenu] = useState<FloatingMenuState | null>(null);
  const [miniMapOpen, setMiniMapOpen] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [localPositions, setLocalPositions] = useState<Record<string, { x: number; y: number }>>({});
  // React Flow emits measurements as controlled changes. Retain them across
  // order progress, live previews and director refreshes, without persisting DOM sizes.
  const [sizes, setSizes] = useState(() => new Map<string, {width:number; height:number}>());
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [nodeQuery, setNodeQuery] = useState('');
  const [templates, setTemplates] = useState<WorkflowTemplateRecord[]>([]);
  const [templatesLoading, setTemplatesLoading] = useState(false);
  const [saveTplOpen, setSaveTplOpen] = useState(false);
  const [saveTplName, setSaveTplName] = useState('');
  const [saveTplCategory, setSaveTplCategory] = useState('通用');
  const [containerSize, setContainerSize] = useState<{ width: number; height: number } | null>(null);
  const [viewportTick, setViewportTick] = useState(0);

  const activePanel = externalPanel !== undefined ? externalPanel : internalPanel;
  const setActivePanel = useCallback(
    (next: CanvasExternalPanel) => {
      setInternalPanel(next);
      onExternalPanelChange?.(next);
    },
    [onExternalPanelChange],
  );

  const openAssetsWithTab = useCallback(
    (tab: AssetDrawerTab = 'entities') => {
      setAssetInitialTab(tab);
      setAssetTabNonce((n) => n + 1);
      setActivePanel('assets');
    },
    [setActivePanel],
  );

  const emitHistoryState = useCallback(() => {
    onHistoryStateChange?.({
      canUndo: historyRef.current.canUndo(historyKey),
      canRedo: historyRef.current.canRedo(historyKey),
    });
  }, [historyKey, onHistoryStateChange]);

  useEffect(() => {
    emitHistoryState();
  }, [emitHistoryState, canvas.revision]);

  const activeSelectedEdgeId = useMemo(
    () =>
      selectedEdgeId && canvas.edges.some((e) => e.id === selectedEdgeId)
        ? selectedEdgeId
        : null,
    [selectedEdgeId, canvas.edges],
  );

  useEffect(() => {
    setLocalPositions({});
  }, [canvas.revision, canvasId]);

  // Measure canvas container for prompt bar clamping
  useEffect(() => {
    const el = wrapperRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      setContainerSize({ width: rect.width, height: rect.height });
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const connectedInputs = useMemo(() => {
    const channels = new Map<string, PortChannel[]>();
    for (const { toNodeId, toChannel } of canvas.edges) {
      const inputs = channels.get(toNodeId) ?? [];
      if (!inputs.includes(toChannel)) inputs.push(toChannel);
      channels.set(toNodeId, inputs);
    }
    return channels;
  }, [canvas.edges]);
  // Remeasure after port changes, even if the card dimensions did not change.
  const videoModesKey = useMemo(() => JSON.stringify(canvas.nodes.filter(n => n.kind === 'Video')
    .map(n => [n.id, getDynamicInputPorts(n, connectedInputs.get(n.id)).map(p => p.id)])), [canvas.nodes, connectedInputs]);
  useEffect(() => {
    const ids = canvasRef.current.nodes.filter(n => n.kind === 'Video').map(n => n.id);
    if (!ids.length) return;
    const raf = window.requestAnimationFrame(() => updateNodeInternals(ids));
    return () => window.cancelAnimationFrame(raf);
  }, [videoModesKey, updateNodeInternals]);

  // Load workflow templates whenever templates panel opens
  useEffect(() => {
    if (activePanel !== 'templates') return;
    let active = true;
    const loader = window.videoflow?.listWorkflowTemplates;
    if (!loader) return;
    void Promise.resolve()
      .then(() => {
        if (active) setTemplatesLoading(true);
        return loader(seriesId);
      })
      .then((list) => {
        if (active) setTemplates(list);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setTemplatesLoading(false);
      });
    return () => {
      active = false;
    };
  }, [activePanel, seriesId]);

  const mutate = useCallback(
    async (ops: CanvasMutationOp[], opts?: { recordHistory?: boolean }) => {
      const current = canvasRef.current;
      const before = opts?.recordHistory === false ? null : structuredClone(current);
      const res = await editCanvas(current, ops);
      if (before) {
        historyRef.current.push(historyKey, before);
      }
      canvasRef.current = res.canvas;
      onCanvasUpdated(res.episode, res.canvas);
      emitHistoryState();
      return res;
    },
    [seriesId, episode.id, canvasId, historyKey, onCanvasUpdated, emitHistoryState],
  );

  const handleUndo = useCallback(async () => {
    if (historyBusyRef.current) return;
    await waitForCanvasEdits(canvasRef.current);
    const current = canvasRef.current;
    const target = historyRef.current.undo(historyKey, current);
    if (!target) return;
    historyBusyRef.current = true;
    try {
      const ops = buildCanvasRestoreOps(current, target);
      if (ops.length > 0) {
        await mutate(ops, { recordHistory: false });
      }
    } catch (err) {
      historyRef.current.redo(historyKey, target);
      onNotify(err instanceof Error ? err.message : '撤销失败');
    } finally {
      historyBusyRef.current = false;
      emitHistoryState();
    }
  }, [emitHistoryState, historyKey, mutate, onNotify]);

  const handleRedo = useCallback(async () => {
    if (historyBusyRef.current) return;
    await waitForCanvasEdits(canvasRef.current);
    const current = canvasRef.current;
    const target = historyRef.current.redo(historyKey, current);
    if (!target) return;
    historyBusyRef.current = true;
    try {
      const ops = buildCanvasRestoreOps(current, target);
      if (ops.length > 0) {
        await mutate(ops, { recordHistory: false });
      }
    } catch (err) {
      historyRef.current.undo(historyKey, target);
      onNotify(err instanceof Error ? err.message : '重做失败');
    } finally {
      historyBusyRef.current = false;
      emitHistoryState();
    }
  }, [emitHistoryState, historyKey, mutate, onNotify]);

  useEffect(() => {
    if (!historyActionRef) return;
    historyActionRef.current = {
      undo: () => void handleUndo(),
      redo: () => void handleRedo(),
    };
    return () => {
      historyActionRef.current = null;
    };
  }, [historyActionRef, handleUndo, handleRedo]);

  const handleUpdateNode = useCallback(
    async (nodeId: string, patch: Partial<CanvasNode>) => {
      await mutate([{ type: 'updateNode', nodeId, patch }]);
    },
    [mutate],
  );

  const handleRunShot = useCallback(
    async (nodeId: string, opts?: { count?: number; providerId?: string; modelId?: string; colabSession?: string }) => {
      try {
        await waitForCanvasEdits(canvasRef.current);
        const node=canvasRef.current.nodes.find(n=>n.id===nodeId);
        if(node?.kind==='Image'&&onStudioTask){
          const preset=await window.videoflow.getSetting<{providerId:string;modelId?:string}>('media.default.Image');
          const target=opts?.providerId||node.compute?.providerId||preset?.providerId;
          if(target?.startsWith('agent:')){
            const model=opts?.modelId||(target===node.compute?.providerId?node.compute.modelId:undefined)||(target===preset?.providerId?preset?.modelId:undefined);
            const sources=canvasRef.current.edges.filter(e=>e.toNodeId===nodeId&&e.fromChannel==='Image').map(e=>e.fromNodeId);
            if(!sources.length&&node.outputPath)sources.push(node.id);
            onStudioTask({mode:'image',targetId:node.id,prompt:node.prompt,route:{instanceId:target.slice(6),modelId:model==='@default'?undefined:model},sources});
            return;
          }
        }
        const res = await window.videoflow.runWorkflow(seriesId, episode.id, {
          nodeIds: [nodeId],
          canvasId,
          colabSession: opts?.colabSession,
          count: opts?.count,
          providerId: opts?.providerId,
          modelId: opts?.modelId,
        });
        await onOrdersUpdated();
        if (res.preflightErrors.length > 0) {
          onNotify(`预检未通过：${res.preflightErrors[0].errors.join('；')}`);
        } else if (res.unknownOrders.length) {
          onNotify('旧单状态未知，请先在任务队列续查，避免重复扣费');
        } else if (res.reusedOrderIds.length && !res.orderIds.length) {
          onNotify('已复用相同的任务，可在队列中查看进度');
        } else if (res.duplicateTakes.length > 0) {
          onNotify('配方与历史 Take 一致，可在「高级参数」中换 Seed 再抽');
        } else if (res.skippedOffloadNodeIds.length > 0) {
          onNotify('该镜头已标记为外部分流（Google Flow）');
        } else {
          onNotify(`已加入队列：${res.orderIds.length} 单，预估 ${res.estimatedCu} CU`);
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err));
      }
    },
    [seriesId, episode.id, canvasId, onOrdersUpdated, onNotify,onStudioTask],
  );

  const handleSelectTake = useCallback(
    async (nodeId: string, takeId: string) => {
      await mutate([{ type: 'selectTake', nodeId, takeId, approve: true }]);
    },
    [mutate],
  );

  const handleDuplicate = useCallback(
    async (nodeId: string) => {
      const src = canvas.nodes.find((n) => n.id === nodeId);
      if (!src) return;
      await mutate([
        {
          type: 'addNode',
          node: {
            kind: src.kind,
            title: `${src.title} 副本`,
            prompt: src.prompt,
            textContent: src.textContent,
            outputPath: src.outputPath,
            video: src.video ? { ...src.video } : null,
            plugin: src.plugin ? { ...src.plugin } : null,
            stylePresets: src.stylePresets ? { ...src.stylePresets } : null,
            directorNode: src.directorNode ? { ...src.directorNode } : null,
            stage3d: src.stage3d ? { ...src.stage3d } : null,
            position: { x: src.position.x + 48, y: src.position.y + 48 },
          },
          afterNodeId: src.kind === 'Video' ? src.id : null,
        },
      ]);
      onNotify('已复制节点');
    },
    [canvas.nodes, mutate, onNotify],
  );

  const handleDelete = useCallback(
    async (nodeId: string) => {
      await mutate([{ type: 'deleteNode', nodeId }]);
      setSelectedIds((prev) => prev.filter((id) => id !== nodeId));
      if (selectedNodeId === nodeId) onSelectNode(null);
    },
    [mutate, selectedNodeId, onSelectNode],
  );

  const nextDefaultTitle = useCallback(
    (kind: NodeKind): string => {
      const count = canvas.nodes.filter((n) => n.kind === kind).length + 1;
      switch (kind) {
        case 'Video':
          return `视频节点 ${count}`;
        case 'Image':
          return `图像节点 ${count}`;
        case 'Audio':
          return `音频节点 ${count}`;
        case 'Text':
          return `文本节点 ${count}`;
        case 'Script':
          return `脚本节点 ${count}`;
        case 'Director':
          return `导演节点 ${count}`;
        case 'Stage3D':
          return `3D 场景 ${count}`;
        case 'ColabPlugin':
          return `Colab 插件 ${count}`;
        case 'Editor':
          return '合成输出';
        case 'Frame':
          return `分组 ${count}`;
        default:
          return `${kind} ${count}`;
      }
    },
    [canvas.nodes],
  );

  const handleAddNode = useCallback(
    async (
      kind: NodeKind,
      title?: string,
      extra?: Partial<CanvasNode>,
      pos?: { x: number; y: number },
      connectFrom?: { nodeId: string; channel: PortChannel },
    ) => {
      let targetPos = pos;
      if (!targetPos) {
        const rect = wrapperRef.current?.getBoundingClientRect();
        if (rect) {
          const center = reactFlow.screenToFlowPosition({
            x: rect.left + rect.width * 0.42,
            y: rect.top + rect.height * 0.42,
          });
          targetPos = {
            x: Math.round(center.x + (Math.random() - 0.5) * 40),
            y: Math.round(center.y + (Math.random() - 0.5) * 40),
          };
        } else {
          targetPos = { x: 140 + canvas.nodes.length * 40, y: 120 + canvas.nodes.length * 30 };
        }
      }

      if (kind === 'Video' && extra?.outputPath && !extra.video) {
        extra = { ...extra, video: await videoParamsFromFile(seriesId, extra.outputPath) };
      }
      const newId = `node-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
      const resolvedTitle = title ?? nextDefaultTitle(kind);
      const ops: CanvasMutationOp[] = [
        {
          type: 'addNode',
          node: { id: newId, kind, title: resolvedTitle, position: targetPos, prompt: '', ...extra },
          afterNodeId: kind === 'Video' ? selectedNodeId : null,
        },
      ];
      if (connectFrom) {
        ops.push({
          type: 'addEdge',
          edge: {
            fromNodeId: connectFrom.nodeId,
            fromChannel: connectFrom.channel,
            toNodeId: newId,
            toChannel: connectFrom.channel,
          },
        });
      }
      await mutate(ops);
      setSelectedIds([newId]);
      onSelectNode(newId);
      setCursorMenu(null);
      if (activePanel === 'add') setActivePanel('none');
    },
    [
      reactFlow,
      seriesId,
      canvas.nodes.length,
      nextDefaultTitle,
      selectedNodeId,
      mutate,
      onSelectNode,
      activePanel,
      setActivePanel,
    ],
  );

  const handleQuickAction = useCallback(
    async (nodeId: string, action: NodeQuickAction) => {
      const src = canvasRef.current.nodes.find((n) => n.id === nodeId);
      if (!src) return;
      if (action === 'edit_self') {
        onInspectNode(nodeId);
        return;
      }
      if (action === 'text_to_video') {
        await handleAddNode(
          'Video',
          undefined,
          { video: undefined },
          { x: src.position.x + 360, y: src.position.y },
          { nodeId: src.id, channel: 'Text' },
        );
        return;
      }
      if (action === 'text_to_music') {
        await handleAddNode(
          'Audio',
          undefined,
          undefined,
          { x: src.position.x + 360, y: src.position.y + 40 },
          { nodeId: src.id, channel: 'Text' },
        );
        return;
      }
      if (action === 'image_to_prompt') {
        await handleAddNode('Image', undefined, undefined, {
          x: Math.max(24, src.position.x - 320),
          y: src.position.y,
        });
        onNotify('已创建图像节点，上传图片后可让右侧 Agent 反推提示词');
      }
    },
    [handleAddNode, onInspectNode, onNotify],
  );

  const handleApplyStarterFlow = useCallback(async () => {
    const suffix = Date.now().toString(36).slice(-4);
    const f1 = `frame-script-${suffix}`;
    const f2 = `frame-storyboard-${suffix}`;
    const f3 = `frame-video-${suffix}`;
    const nScript = `starter-script-${suffix}`;
    const nImg = `starter-img-${suffix}`;
    const nVid = `starter-vid-${suffix}`;
    const nEd = `starter-editor-${suffix}`;
    const ops: CanvasMutationOp[] = [
      { type: 'addNode', node: { id: f1, kind: 'Frame', title: '1. 剧本与设定', position: { x: 40, y: 40 }, frame: { width: 340, height: 390 } } },
      { type: 'addNode', node: { id: f2, kind: 'Frame', title: '2. 分镜关键帧', position: { x: 420, y: 40 }, frame: { width: 320, height: 390 } } },
      { type: 'addNode', node: { id: f3, kind: 'Frame', title: '3. 动态视频与合成', position: { x: 780, y: 40 }, frame: { width: 720, height: 390 } } },
      { type: 'addNode', node: { id: nScript, groupId: f1, kind: 'Script', title: '分集剧本', textContent: '角色在清晨办公室对话：确认版本上线状态。', position: { x: 74, y: 112 } } },
      { type: 'addNode', node: { id: nImg, groupId: f2, kind: 'Image', title: '镜 1 关键帧', prompt: '中景，清晨落地窗办公室', position: { x: 454, y: 120 } } },
      { type: 'addNode', node: { id: nVid, groupId: f3, kind: 'Video', title: '镜 1', prompt: '自然微表情，镜头缓慢推进', position: { x: 814, y: 112 } } },
      { type: 'addNode', node: { id: nEd, groupId: f3, kind: 'Editor', title: '成片合成', position: { x: 1214, y: 146 } } },
      { type: 'addEdge', edge: { fromNodeId: nScript, fromChannel: 'Text', toNodeId: nImg, toChannel: 'Text' } },
      { type: 'addEdge', edge: { fromNodeId: nImg, fromChannel: 'Image', toNodeId: nVid, toChannel: 'Image' } },
      { type: 'addEdge', edge: { fromNodeId: nVid, fromChannel: 'Video', toNodeId: nEd, toChannel: 'Video' } },
    ];
    await mutate(ops);
    setTimeout(() => void reactFlow.fitView({ padding: fitPadding, maxZoom: 1.0, duration: 280 }), 80);
    setActivePanel('none');
    onNotify('已创建短剧标准工作流');
  }, [mutate, reactFlow, fitPadding, setActivePanel, onNotify]);

  const handleApplyTemplate = useCallback(
    async (tpl: WorkflowTemplateRecord) => {
      try {
        const before = structuredClone(canvasRef.current);
        const offset =
          before.nodes.length > 0
            ? {
                x: Math.max(...before.nodes.map((n) => n.position.x)) + 380,
                y: 60,
              }
            : { x: 80, y: 80 };
        const res = await window.videoflow.applyWorkflowTemplate(seriesId, episode.id, tpl.id, {
          canvasId,
          offset,
        });
        historyRef.current.push(historyKey, before);
        canvasRef.current = res.canvas;
        onCanvasUpdated(res.episode, res.canvas);
        emitHistoryState();
        setActivePanel('none');
        setTimeout(() => void reactFlow.fitView({ padding: fitPadding, maxZoom: 1.0, duration: 280 }), 80);
        onNotify(`已套用模板「${tpl.name}」`);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : '套用模板失败');
      }
    },
    [seriesId, episode.id, canvasId, historyKey, onCanvasUpdated, emitHistoryState, setActivePanel, reactFlow, fitPadding, onNotify],
  );

  const handleSaveAsTemplate = useCallback(async () => {
    const name = saveTplName.trim();
    if (!name) return;
    try {
      const saved = await window.videoflow.saveCanvasAsTemplate(seriesId, episode.id, {
        name,
        category: saveTplCategory.trim() || '通用',
        canvasId,
      });
      setTemplates((prev) => [saved, ...prev.filter((t) => t.id !== saved.id)]);
      setSaveTplName('');
      setSaveTplOpen(false);
      onNotify(`已保存模板「${saved.name}」`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '保存模板失败');
    }
  }, [saveTplName, saveTplCategory, seriesId, episode.id, canvasId, onNotify]);

  const handleAutoLayout = useCallback(async () => {
    const orderIdx = new Map(storyboardOrder(episode, canvas).map((id, i) => [id, i]));
    const videoNodes = canvas.nodes
      .filter(isStoryboardShot)
      .sort((a, b) => (orderIdx.get(a.id) ?? 999) - (orderIdx.get(b.id) ?? 999));
    const auxNodes = canvas.nodes.filter(
      (n) => !isStoryboardShot(n) && n.kind !== 'Editor' && n.kind !== 'Frame',
    );
    const editorNodes = canvas.nodes.filter((n) => n.kind === 'Editor');

    const ops: CanvasMutationOp[] = [];
    let y=80;
    auxNodes.forEach(n=>{
      ops.push({type:'updateNode',nodeId:n.id,patch:{position:{x:60,y}}});
      y+=n.kind==='Stage3D'&&!n.stage3d?.snapshotId?380:260;
    });
    const cols = Math.max(1, Math.min(4, Math.ceil(Math.sqrt(videoNodes.length || 1))));
    const startX = auxNodes.some(n=>n.kind==='Stage3D')?510:auxNodes.length>0?410:80;
    videoNodes.forEach((n, i) => {
      const col = i % cols;
      const row = Math.floor(i / cols);
      ops.push({
        type: 'updateNode',
        nodeId: n.id,
        patch: { position: { x: startX + col * 360, y: 80 + row * 310 } },
      });
    });
    editorNodes.forEach((n, i) => {
      ops.push({
        type: 'updateNode',
        nodeId: n.id,
        patch: { position: { x: startX + cols * 360, y: 80 + i * 200 } },
      });
    });
    if (ops.length > 0) {
      await mutate(ops);
      setTimeout(() => void reactFlow.fitView({ padding: fitPadding, maxZoom: 1.05, duration: 280 }), 60);
    }
  }, [canvas, episode.storyboardOrder, mutate, reactFlow, fitPadding]);

  const handleInsertAsset = useCallback(
    (payload: DroppedAssetPayload, pos?: { x: number; y: number }) => {
      if (payload.kind === 'Image') {
        void handleAddNode(
          'Image',
          payload.title,
          { outputPath: payload.assetPath, entityIds: payload.entityId ? [payload.entityId] : undefined },
          pos,
        );
      } else if (payload.kind === 'Audio') {
        void handleAddNode(
          'Audio',
          payload.title,
          { outputPath: payload.assetPath, entityIds: payload.entityId ? [payload.entityId] : undefined },
          pos,
        );
      } else {
        void handleAddNode('Video', payload.title, { outputPath: payload.assetPath }, pos);
      }
    },
    [handleAddNode],
  );

  const handleAttachToShot = useCallback(
    async (payload: DroppedAssetPayload) => {
      const target = canvas.nodes.find((n) => n.id === selectedNodeId && n.kind === 'Video');
      if (!target || !target.video) {
        onNotify('请先在白板上选中一个视频镜头节点');
        return;
      }
      if (payload.kind === 'Image') {
        try {
          const video = attachImage(target, canvas.edges, payload.assetPath);
          await handleUpdateNode(target.id, { video });
          onNotify(`已挂载参考图「${payload.title}」到 ${target.title}`);
        } catch (error) {
          onNotify(error instanceof Error ? error.message : String(error));
        }
      } else if (payload.kind === 'Audio') {
        if (!target.video.refAudios.includes(payload.assetPath)) {
          await handleUpdateNode(target.id, {
            video: { ...target.video, refAudios: [...target.video.refAudios, payload.assetPath] },
          });
          onNotify(`已挂载声线「${payload.title}」到 ${target.title}`);
        }
      }
    },
    [canvas.nodes, canvas.edges, selectedNodeId, handleUpdateNode, onNotify],
  );

  const effectiveSelectedIds = useMemo(
    () => (selectedIds.length > 1 ? selectedIds : selectedNodeId ? [selectedNodeId] : []),
    [selectedIds, selectedNodeId],
  );

  const selectedGroupableIds = useMemo(
    () =>
      effectiveSelectedIds.filter((id) => {
        const n = canvas.nodes.find((item) => item.id === id);
        return Boolean(n && n.kind !== 'Frame');
      }),
    [effectiveSelectedIds, canvas.nodes],
  );

  const handleGroupSelected = useCallback(async () => {
    if (selectedGroupableIds.length === 0) return;
    try {
      await mutate([{ type: 'groupNodes', nodeIds: selectedGroupableIds, title: '分组' }]);
      onNotify(`已将 ${selectedGroupableIds.length} 个节点打组`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '分组失败');
    }
  }, [selectedGroupableIds, mutate, onNotify]);

  const handleUngroupSelected = useCallback(async () => {
    const nodes = canvasRef.current.nodes;
    let groupId: string | null = null;
    for (const id of effectiveSelectedIds) {
      const n = nodes.find((item) => item.id === id);
      if (!n) continue;
      if (n.kind === 'Frame') {
        groupId = n.id;
        break;
      }
      if (n.groupId) {
        groupId = n.groupId;
        break;
      }
    }
    if (!groupId) return;
    try {
      await mutate([{ type: 'ungroupNodes', groupId }]);
      onNotify('已取消分组');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '取消分组失败');
    }
  }, [effectiveSelectedIds, mutate, onNotify]);

  // Global canvas keyboard shortcuts: Delete, ⌘Z/⇧⌘Z, ⌘G/⇧⌘G
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (isEditableElement(document.activeElement)) return;
      const mod = e.metaKey || e.ctrlKey;
      const key = e.key.toLowerCase();

      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          void handleRedo();
        } else {
          void handleUndo();
        }
        return;
      }
      if (mod && !e.metaKey && key === 'y') {
        e.preventDefault();
        void handleRedo();
        return;
      }
      if (mod && key === 'g') {
        e.preventDefault();
        if (e.shiftKey) {
          void handleUngroupSelected();
        } else {
          void handleGroupSelected();
        }
        return;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (effectiveSelectedIds.length > 1) {
          e.preventDefault();
          void mutate(effectiveSelectedIds.map(nodeId => ({ type: 'deleteNode', nodeId })))
            .then(() => { setSelectedIds([]); onSelectNode(null); })
            .catch(err => onNotify(err instanceof Error ? err.message : '删除失败'));
          return;
        }
        if (selectedNodeId) {
          e.preventDefault();
          void handleDelete(selectedNodeId);
          return;
        }
        if (activeSelectedEdgeId) {
          e.preventDefault();
          void mutate([{ type: 'deleteEdge', edgeId: activeSelectedEdgeId }])
            .then(() => setSelectedEdgeId(null))
            .catch((err) => onNotify(err instanceof Error ? err.message : String(err)));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    selectedNodeId,
    effectiveSelectedIds,
    onSelectNode,
    activeSelectedEdgeId,
    handleDelete,
    mutate,
    onNotify,
    handleUndo,
    handleRedo,
    handleGroupSelected,
    handleUngroupSelected,
  ]);

  const focusNodeById = useCallback(
    (nodeId: string) => {
      const node = canvasRef.current.nodes.find((n) => n.id === nodeId);
      if (!node) return;
      setSelectedIds([node.id]);
      onSelectNode(node.id);
      setHighlightedId(node.id);
      const size = estimateNodeSize(node);
      void reactFlow.setCenter(node.position.x + size.width / 2, node.position.y + size.height / 2, {
        zoom: 1.0,
        duration: 320,
      });
      window.setTimeout(() => {
        setHighlightedId((curr) => (curr === node.id ? null : curr));
        setViewportTick((t) => t + 1);
      }, 360);
    },
    [onSelectNode, reactFlow],
  );

  useEffect(() => {
    if (!focusRequest) return;
    focusNodeById(focusRequest.nodeId);
  }, [focusRequest, focusNodeById]);

  const totalShotStats = useMemo(() => {
    const spans = timelineSpans(episode, canvas);
    return { count: spans.length, total: spans.at(-1)?.endSec ?? 0, lengths: new Map(spans.map(s => [s.node.id, s.durSec])) };
  }, [canvas, episode.storyboardOrder, episode.master.fps]);

  const rfNodes: Node[] = useMemo(
    () =>
      canvas.nodes.map((n, i) => {
        const pos = localPositions[n.id] ?? n.position ?? { x: 80 + (i % 4) * 356, y: 90 + Math.floor(i / 4) * 300 };
        const matchedSession = n.plugin
          ? colabSessions.find((s) => s.name === n.plugin?.sessionName) ?? null
          : null;
        const data: StudioNodeData = {
          seriesId,episodeId:episode.id,
          canvasNode: n,
          connectedInputs: connectedInputs.get(n.id),
          highlighted: highlightedId === n.id,
          shotCount: totalShotStats.count,
          totalDurationSec: totalShotStats.total,
          clipDurationSec: totalShotStats.lengths.get(n.id),
          colabSession: matchedSession,
          preview: previewsByNode?.[n.id] ?? null,
          onRun: (id) => {
            if (n.kind === 'ColabPlugin') {
              onToggleColab?.(id, 'run_script');
            } else {
              void handleRunShot(id);
            }
          },
          onInspect: onInspectNode,
          onDuplicate: (id) => void handleDuplicate(id),
          onDelete: (id) => void handleDelete(id),
          onSelectTake: (nid, tid) => void handleSelectTake(nid, tid),
          onToggleColab,
          onResizeFrame: (fid, width, height, position) => void handleUpdateNode(fid, { frame: { width, height }, position }),
          onRenameFrame: (fid, title) => void handleUpdateNode(fid, { title }),
          onOpenTimeline: () => {
            if (onOpenWorkbench) onOpenWorkbench('timeline');
            else onOpenTimeline?.();
          },
          stageSources:n.kind==='Stage3D'?canvas.edges.filter(edge=>edge.toNodeId===n.id).flatMap(edge=>{
            const src=canvas.nodes.find(o=>o.id===edge.fromNodeId);
            return src?[{id:edge.id,title:src.title,path:edge.fromChannel==='Image'?src.outputPath??undefined:undefined}]:[];
          }):undefined,
          onStill,onStudioTask,
          onOpenStage3D: (_nid,sceneId,command) => {
            if (onOpenWorkbench) onOpenWorkbench('stage3d',{sceneId,cameraId:n.stage3d?.snapshotId?n.stage3d.cameraId:undefined,command});
            else onNotify('请从工作台打开 3D 虚拟片场');
          },
          onInterrupt: onInterruptNode,
          onQuickAction: (nid, action) => void handleQuickAction(nid, action),
          onUpdateText: (nid, text) => void handleUpdateNode(nid, { textContent: text }),
        };
        const isFrame = n.kind === 'Frame';
        return {
          id: n.id,
          type: n.kind in studioNodeTypes ? n.kind : 'default',
          position: pos,
          measured: sizes.get(n.id),
          selected: effectiveSelectedIds.includes(n.id),
          zIndex: isFrame ? -10 : 2,
          ...(isFrame ? { width: n.frame?.width ?? 680, height: n.frame?.height ?? 380 } : {}),
          data,
        };
      }),
    [
      canvas.nodes,
      canvas.edges,
      episode.id,
      connectedInputs,
      sizes,
      localPositions,
      seriesId,
      highlightedId,
      totalShotStats,
      colabSessions,
      previewsByNode,
      effectiveSelectedIds,
      handleRunShot,
      onInspectNode,
      handleDuplicate,
      handleDelete,
      handleSelectTake,
      onToggleColab,
      handleUpdateNode,
      onOpenWorkbench,
      onStill,onStudioTask,
      onOpenTimeline,
      onNotify,
      onInterruptNode,
      handleQuickAction,
    ],
  );

  const rfEdges: Edge[] = useMemo(() => {
    const nodeMap = new Map(canvas.nodes.map((n) => [n.id, n]));

    return canvas.edges.map((e) => {
      const targetNode = nodeMap.get(e.toNodeId);
      const isTargetActive =
        targetNode?.status === 'running' || targetNode?.status === 'queued';

      let targetHandle: string | undefined = `in-${e.toChannel}`;
      if (targetNode) {
        const ports = getDynamicInputPorts(targetNode, connectedInputs.get(targetNode.id));
        const port = inputPortForEdge(targetNode, e, canvas.edges);
        if (port) {
          targetHandle = resolveInputHandleId(ports, ports.findIndex(p => p.id === port.id));
        }
      }

      return {
        id: e.id,
        type: 'glow',
        source: e.fromNodeId,
        target: e.toNodeId,
        sourceHandle: `out-${e.fromChannel}`,
        targetHandle,
        selected: e.id === activeSelectedEdgeId,
        zIndex: e.id === activeSelectedEdgeId ? 1 : 0,
        animated: isTargetActive,
        style: { stroke: 'var(--edge-base)', strokeWidth: 1.75 },
      };
    });
  }, [canvas.edges, canvas.nodes, activeSelectedEdgeId, connectedInputs]);

  const onNodesChange: OnNodesChange<Node> = useCallback(
    (changes) => {
      const measured = changes.getByType('dimensions');
      if (measured.length) {
        setSizes(previous => {
          let next = previous;
          for (const {id, dimensions} of measured) {
            if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) continue;
            const value = previous.get(id);
            if (dimensions.width === value?.width && dimensions.height === value?.height) continue;
            if (next === previous) next = new Map(previous);
            next.set(id, dimensions);
          }
          return next;
        });
      }
      const updates: Record<string, { x: number; y: number }> = {};
      for (const ch of changes.getByType('position')) {
        if (ch.position) {
          updates[ch.id] = ch.position;
        }
      }
      if (Object.keys(updates).length > 0) {
        const expanded = withGroupMembers(canvasRef.current.nodes, updates);
        setLocalPositions((prev) => ({ ...prev, ...expanded }));
      }
      const selectChanges = changes.getByType('select');
      if (selectChanges.length > 0) {
        setSelectedIds((prev) => {
          const next = new Set(prev.length > 0 ? prev : selectedNodeId ? [selectedNodeId] : []);
          for (const ch of selectChanges) {
            if (ch.selected) next.add(ch.id);
            else next.delete(ch.id);
          }
          return Array.from(next);
        });
      }
    },
    [selectedNodeId],
  );

  const onSelectionChange: OnSelectionChangeFunc<Node, Edge> = useCallback(
    ({ nodes }) => {
      const ids = nodes.map((n) => n.id);
      setSelectedIds(ids);
      if (ids.length >= 1) {
        setSelectedEdgeId(null);
      }
      if (ids.length === 1) {
        onSelectNode(ids[0]);
      } else if (ids.length === 0) {
        onSelectNode(null);
      }
    },
    [onSelectNode],
  );

  const persistDrag = useCallback((moved: Node[]) => {
    const positions = withGroupMembers(canvasRef.current.nodes, Object.fromEntries(
      moved.map(n => [n.id, { x: Math.round(n.position.x), y: Math.round(n.position.y) }]),
    ));
    const ops: CanvasMutationOp[] = [];
    for (const node of canvasRef.current.nodes) {
      const pos = positions[node.id];
      if (!pos || (pos.x === node.position.x && pos.y === node.position.y)) continue;
      ops.push({ type: 'updateNode', nodeId: node.id, patch: { position: pos } });
    }
    if (!ops.length) return;
    void mutate(ops).catch(err => {
      setLocalPositions({});
      onNotify(err instanceof Error ? err.message : '移动节点失败');
    });
  }, [mutate, onNotify]);

  const isValidConnection = useCallback((conn: Edge | Connection): boolean => {
    if (!conn.source || !conn.target || conn.source === conn.target) return false;
    if (conn.sourceHandle && conn.targetHandle) {
      const fromChannel = parsePortChannel(conn.sourceHandle, 'Image');
      const toChannel = parsePortChannel(conn.targetHandle, fromChannel);
      return fromChannel === toChannel;
    }
    return true;
  }, []);

  const onConnect = useCallback(
    (conn: Connection) => {
      setIsConnecting(false);
      if (!conn.source || !conn.target) return;
      const fromChannel = parsePortChannel(conn.sourceHandle, 'Image');
      const toChannel = parsePortChannel(conn.targetHandle, fromChannel);
      const target = canvasRef.current.nodes.find(n => n.id === conn.target);
      const ports = target ? getDynamicInputPorts(target) : [];
      const port = ports.find((_, i) => resolveInputHandleId(ports, i) === conn.targetHandle);
      void mutate([
        {
          type: 'addEdge',
          edge: {
            fromNodeId: conn.source,
            fromChannel,
            toNodeId: conn.target,
            toChannel,
            ...(port?.id === 'first_frame' || port?.id === 'last_frame' ? { toPortId: port.id } : {}),
          },
        },
      ]).catch((err) => onNotify(err instanceof Error ? err.message : String(err)));
    },
    [mutate, onNotify],
  );

  const onConnectStart: OnConnectStart = useCallback((_event, params) => {
    setIsConnecting(true);
    if (params.handleType === 'source' && params.nodeId) {
      pendingConnectRef.current = {
        nodeId: params.nodeId,
        channel: parsePortChannel(params.handleId, 'Image'),
      };
    } else {
      pendingConnectRef.current = null;
    }
  }, []);

  const onConnectEnd: OnConnectEnd = useCallback(
    (event, connectionState) => {
      setIsConnecting(false);
      const pending = pendingConnectRef.current;
      pendingConnectRef.current = null;
      if (!pending || connectionState.isValid) return;
      const target = event.target as HTMLElement | null;
      if (!target || !target.classList.contains('react-flow__pane')) return;
      const { x, y } = getClientCoords(event);
      const rect = wrapperRef.current?.getBoundingClientRect();
      const flowPos = reactFlow.screenToFlowPosition({ x, y });
      setCursorMenu({
        screenX: rect ? Math.min(rect.width - 196, Math.max(12, x - rect.left)) : x,
        screenY: rect ? Math.min(rect.height - 280, Math.max(12, y - rect.top)) : y,
        flowPos: { x: Math.round(flowPos.x), y: Math.round(flowPos.y) },
        connectFrom: pending,
      });
    },
    [reactFlow],
  );

  const onEdgesDelete = useCallback(
    (deleted: Edge[]) => {
      if (deleted.length === 0) return;
      void mutate(deleted.map((e) => ({ type: 'deleteEdge' as const, edgeId: e.id })));
    },
    [mutate],
  );

  const onDrop = useCallback(
    async (e: React.DragEvent) => {
      e.preventDefault();
      const raw = e.dataTransfer.getData('application/x-videoflow-asset');
      if (raw) {
        try {
          const payload = JSON.parse(raw) as DroppedAssetPayload;
          const pos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
          handleInsertAsset(payload, { x: Math.round(pos.x), y: Math.round(pos.y) });
        } catch {
          // ignore bad payload
        }
        return;
      }

      const files = [...e.dataTransfer.files];
      if (files.length === 0) return;
      const basePos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      let importedCount = 0;
      for (let i = 0; i < files.length; i += 1) {
        const f = files[i];
        const absPath = window.videoflow.getPathForFile(f);
        if (!absPath) continue;
        const pos = { x: Math.round(basePos.x + i * 48), y: Math.round(basePos.y + i * 48) };
        try {
          if (localModel.test(f.name)) {
            const node = await modelNodeForFile(seriesId, episode.id, f);
            await handleAddNode('Stage3D', node.title, { stage3d: node.stage3d }, pos);
            importedCount++;
          } else if (IMAGE_EXT_RE.test(absPath)) {
            const res = await window.videoflow.importAssetFile({
              seriesId,
              sourcePath: absPath,
              target: 'episode_keyframe',
              episodeId: episode.id,
            });
            await handleAddNode('Image', f.name, { outputPath: res.assetPath }, pos);
            importedCount += 1;
          } else if (VIDEO_EXT_RE.test(absPath)) {
            const res = await window.videoflow.importAssetFile({
              seriesId,
              sourcePath: absPath,
              target: 'episode_clip',
              episodeId: episode.id,
            });
            await handleAddNode('Video', f.name, { outputPath: res.assetPath }, pos);
            importedCount += 1;
          } else if (AUDIO_EXT_RE.test(absPath)) {
            const res = await window.videoflow.importAssetFile({
              seriesId,
              sourcePath: absPath,
              target: 'episode_audio',
              episodeId: episode.id,
            });
            await handleAddNode('Audio', f.name, { outputPath: res.assetPath }, pos);
            importedCount += 1;
          }
        } catch (err) {
          onNotify(err instanceof Error ? err.message : `导入 ${f.name} 失败`);
        }
      }
      if (importedCount > 0) {
        onNotify(`已导入 ${importedCount} 个本地素材到画板`);
      }
    },
    [reactFlow, handleInsertAsset, seriesId, episode.id, handleAddNode, onNotify],
  );

  const selectedVideoCount = effectiveSelectedIds.filter(
    (id) => canvas.nodes.find((n) => n.id === id)?.kind === 'Video',
  ).length;
  const singleSelectedNode =
    effectiveSelectedIds.length <= 1 && selectedNodeId
      ? canvas.nodes.find((n) => n.id === selectedNodeId) ?? null
      : null;
  const showFloatingBar = Boolean(
    singleSelectedNode &&
      ((singleSelectedNode.kind === 'Video' && singleSelectedNode.stage3d?.role!=='move') ||
        singleSelectedNode.kind === 'Image' ||
        singleSelectedNode.kind === 'Audio' ||
        singleSelectedNode.kind === 'ColabPlugin'),
  );

  const [promptHeight, setPromptHeight] = useState(254);
  const freeCanvasWidth = containerSize && containerSize.width - (rightInsetPx > 80 ? rightInsetPx : 0);
  const promptArea = containerSize && freeCanvasWidth ? { ...containerSize, width: freeCanvasWidth } : null;
  const selectedMediaId = showFloatingBar ? singleSelectedNode?.id : null;
  const isShort = (containerSize?.height ?? 800) < 360;
  const previousSize = useRef(containerSize);
  useEffect(() => {
    const resized = previousSize.current && previousSize.current !== containerSize;
    if (!containerSize || !freeCanvasWidth) return;
    previousSize.current = containerSize;
    const timer = window.setTimeout(() => {
      if (!selectedMediaId || isShort) {
        if (resized && canvasRef.current.nodes.length) {
          void reactFlow.fitView({ padding: fitPadding, maxZoom: 1.05, duration: 160 });
        }
        return;
      }
      const selected = reactFlow.getInternalNode(selectedMediaId);
      if (!selected || selected.dragging) return;
      const bounds = reactFlow.getNodesBounds([selectedMediaId]);
      const nodeWidth = bounds.width || 292;
      const nodeHeight = bounds.height || 240;
      const view = reactFlow.getViewport();
      const bottom = containerSize.height - promptHeight - (bottomTimelineDocked ? 55 : 95);
      const top = 24;
      const zoom = Math.min(view.zoom, Math.max(0.35, (bottom - top) / nodeHeight));
      const cx = selected.position.x + nodeWidth / 2;
      const preferredX = nodeWidth * zoom / 2 + 48;
      const center = Math.min(freeCanvasWidth - preferredX, Math.max(preferredX, view.x + cx * view.zoom));
      const y = Math.max(top, Math.min(bottom - nodeHeight * zoom, view.y + selected.position.y * view.zoom));
      const next = { x: center - cx * zoom, y: y - selected.position.y * zoom, zoom };
      if (Math.abs(view.x - next.x) > 1 || Math.abs(view.y - next.y) > 1 || zoom !== view.zoom) {
        void reactFlow.setViewport(next, { duration: 180 });
      }
    }, 75);
    return () => window.clearTimeout(timer);
  }, [selectedMediaId, containerSize, freeCanvasWidth, promptHeight, bottomTimelineDocked, isShort, reactFlow, fitPadding]);

  // Compute screen coordinates directly beneath the selected node relative to wrapperRef
  const anchorScreenPos = useMemo(() => {
    void viewportTick;
    void containerSize;
    if (!showFloatingBar || !singleSelectedNode) return null;
    const rect = wrapperRef.current?.getBoundingClientRect();
    if (!rect || rect.width === 0 || rect.height === 0) return null;
    const pos = localPositions[singleSelectedNode.id] ?? singleSelectedNode.position;
    const measured = reactFlow.getInternalNode(singleSelectedNode.id)?.measured;
    const fallback = estimateNodeSize(singleSelectedNode);
    const nodeWidth = measured?.width ?? fallback.width;
    const nodeHeight = measured?.height ?? fallback.height;
    const screenPt = reactFlow.flowToScreenPosition({
      x: pos.x + nodeWidth / 2,
      y: pos.y + nodeHeight,
    });
    return {
      x: screenPt.x - rect.left,
      y: screenPt.y - rect.top,
    };
  }, [showFloatingBar, singleSelectedNode, localPositions, reactFlow, viewportTick, containerSize]);

  const menuOptions = useMemo(() => {
    const ch = cursorMenu?.connectFrom?.channel;
    const all: Array<{ kind: NodeKind; label: string; Icon: typeof Film; match: PortChannel[] }> = [
      { kind: 'Video', label: '视频节点', Icon: Film, match: ['Text', 'Image', 'Audio', 'Video'] },
      { kind: 'Image', label: '图像节点', Icon: ImageIcon, match: ['Text', 'Image'] },
      { kind: 'Audio', label: '音频节点', Icon: Volume2, match: ['Text', 'Audio'] },
      { kind: 'Text', label: '文本节点', Icon: FileText, match: ['Text'] },
      { kind: 'Script', label: '脚本节点', Icon: Sparkles, match: ['Text'] },
      { kind: 'Director', label: '导演节点', Icon: Clapperboard, match: ['Text'] },
      { kind: 'Stage3D', label: '3D 场景', Icon: Box, match: ['Text', 'Image'] },
      { kind: 'ColabPlugin', label: 'Colab 插件', Icon: Zap, match: ['Text', 'Image', 'Video', 'Audio'] },
      { kind: 'Editor', label: '合成输出', Icon: LayoutList, match: ['Video', 'Audio', 'Image', 'Text'] },
      { kind: 'Frame', label: '分组框', Icon: Layers, match: [] },
    ];
    return ch ? all.filter((o) => o.match.includes(ch)) : all;
  }, [cursorMenu?.connectFrom?.channel]);

  const filteredNodes = useMemo(() => {
    const q = nodeQuery.trim().toLowerCase();
    if (!q) return canvas.nodes;
    return canvas.nodes.filter(
      (n) => n.title.toLowerCase().includes(q) || n.kind.toLowerCase().includes(q),
    );
  }, [canvas.nodes, nodeQuery]);

  const panelLeftClass = hideLeftDock ? 'left-3.5' : 'left-[68px]';
  const showMultiBar = (selectedVideoCount >= 2 && Boolean(onOpenTimeline)) || selectedGroupableIds.length >= 2;

  return (
    <div
      ref={wrapperRef}
      className={`relative h-full w-full overflow-hidden ${isConnecting ? 'vf-connecting' : ''}`}
      style={{ background: 'var(--bg-canvas)' }}
      onDragOver={(e) => {
        if (
          e.dataTransfer.types.includes('application/x-videoflow-asset') ||
          e.dataTransfer.types.includes('Files')
        ) {
          e.preventDefault();
        }
      }}
      onDrop={(e) => void onDrop(e)}
    >
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={studioNodeTypes}
        edgeTypes={studioEdgeTypes}
        onNodesChange={onNodesChange}
        onNodeDragStop={(_e, node, moved) => persistDrag(moved.length ? moved : [node])}
        onSelectionDragStop={(_e, moved) => persistDrag(moved)}
        onSelectionChange={onSelectionChange}
        isValidConnection={isValidConnection}
        connectionRadius={38}
        onConnect={onConnect}
        onConnectStart={onConnectStart}
        onConnectEnd={onConnectEnd}
        onEdgesDelete={onEdgesDelete}
        onEdgeClick={(_e, edge) => {
          setSelectedEdgeId(edge.id);
          setSelectedIds([]);
          onSelectNode(null);
          setCursorMenu(null);
          setZoomMenuOpen(false);
        }}
        onNodeClick={(e, node) => {
          setSelectedEdgeId(null);
          setCursorMenu(null);
          setZoomMenuOpen(false);
          if (!e.shiftKey && !e.metaKey && !e.ctrlKey) {
            setSelectedIds([node.id]);
          }
          onSelectNode(node.id);
        }}
        onPaneClick={(e) => {
          setSelectedEdgeId(null);
          setZoomMenuOpen(false);
          if (e.detail === 2) {
            const rect = wrapperRef.current?.getBoundingClientRect();
            const flowPos = reactFlow.screenToFlowPosition({ x: e.clientX, y: e.clientY });
            setCursorMenu({
              screenX: rect ? Math.min(rect.width - 196, Math.max(12, e.clientX - rect.left)) : e.clientX,
              screenY: rect ? Math.min(rect.height - 300, Math.max(12, e.clientY - rect.top)) : e.clientY,
              flowPos: { x: Math.round(flowPos.x), y: Math.round(flowPos.y) },
            });
          } else {
            setCursorMenu(null);
            setSelectedIds([]);
            onSelectNode(null);
          }
        }}
        onMove={(_e, vp) => {
          setZoomPct(Math.round(vp.zoom * 100));
          if (showFloatingBar) setViewportTick((t) => t + 1);
        }}
        onMoveEnd={(_e, vp) => {
          setZoomPct(Math.round(vp.zoom * 100));
          if (showFloatingBar) setViewportTick((t) => t + 1);
        }}
        panOnDrag={tool === 'pan' ? true : [1, 2]}
        selectionOnDrag={tool === 'select'}
        deleteKeyCode={null}
        fitView
        fitViewOptions={{ padding: fitPadding, maxZoom: 1.05 }}
        minZoom={0.2}
        maxZoom={2.2}
      >
        <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--dot-color)" />
        {miniMapOpen && (
          <MiniMap
            position="bottom-left"
            style={{
              left: hideLeftDock ? 14 : 68,
              bottom: bottomTimelineDocked ? 42 : 48,
              width: 168,
              height: 104,
            }}
            nodeColor="var(--line-strong)"
            maskColor="var(--bg-scrim)"
          />
        )}
      </ReactFlow>

      {/* Cursor-anchored Quick Add / Next-Step Menu */}
      {cursorMenu && (
        <div
          className="vf-float-strong absolute z-30 w-44 rounded-xl p-1.5 text-xs"
          style={{
            left: cursorMenu.screenX,
            top: cursorMenu.screenY,
            background: 'var(--bg-popover)',
          }}
        >
          <div className="px-2.5 py-1 text-[10px] font-medium" style={{ color: 'var(--ink-muted)' }}>
            {cursorMenu.connectFrom ? `下一步（接 ${cursorMenu.connectFrom.channel}）` : '添加节点'}
          </div>
          {menuOptions.map((opt) => (
            <button
              key={opt.kind}
              type="button"
              onClick={() =>
                void handleAddNode(opt.kind, undefined, undefined, cursorMenu.flowPos, cursorMenu.connectFrom)
              }
              className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-left text-[11px]"
            >
              <opt.Icon
                className="h-3.5 w-3.5"
                style={{ color: opt.kind === 'ColabPlugin' ? 'var(--accent-edge)' : undefined }}
              />
              <span>{opt.label}</span>
            </button>
          ))}
        </div>
      )}

      {/* Optional internal vertical left dock (hidden when EpisodeWorkspace renders 56px OpenTV rail) */}
      {!hideLeftDock && (
        <div
          className="vf-float-strong absolute left-3.5 top-4 z-20 flex flex-col items-center gap-1 rounded-2xl p-1.5"
          style={{ background: 'var(--bg-popover)' }}
        >
          <button
            type="button"
            onClick={() => setActivePanel(activePanel === 'nodes' ? 'none' : 'nodes')}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors"
            style={{
              background: activePanel === 'nodes' ? 'var(--bg-chip)' : 'transparent',
              color: activePanel === 'nodes' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            }}
            title="节点列表"
          >
            <Layers className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setActivePanel(activePanel === 'templates' ? 'none' : 'templates')}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors"
            style={{
              background: activePanel === 'templates' ? 'var(--bg-chip)' : 'transparent',
              color: activePanel === 'templates' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            }}
            title="模板广场"
          >
            <LayoutTemplate className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setActivePanel(activePanel === 'assets' ? 'none' : 'assets')}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors"
            style={{
              background: activePanel === 'assets' ? 'var(--bg-chip)' : 'transparent',
              color: activePanel === 'assets' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            }}
            title="系列共享资产"
          >
            <FolderOpen className="h-4 w-4" />
          </button>
          <button
            type="button"
            onClick={() => setActivePanel(activePanel === 'add' ? 'none' : 'add')}
            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors"
            style={{
              background: activePanel === 'add' ? 'var(--bg-chip)' : 'transparent',
              color: activePanel === 'add' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            }}
            title="添加节点（也可双击画布空白处）"
          >
            <Plus className="h-4 w-4" />
          </button>
          {onToggleStoryboard && (
            <button
              type="button"
              onClick={onToggleStoryboard}
              className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl transition-colors"
              style={{
                background: storyboardOpen ? 'var(--bg-chip)' : 'transparent',
                color: storyboardOpen ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              }}
              title="故事板视图"
            >
              <LayoutList className="h-4 w-4" />
            </button>
          )}
        </div>
      )}

      {/* Panel: Searchable Node List */}
      {activePanel === 'nodes' && (
        <aside
          className={`vf-float-strong absolute top-4 bottom-16 z-20 flex w-[280px] flex-col overflow-hidden rounded-2xl ${panelLeftClass}`}
          style={{ background: 'var(--bg-popover)' }}
        >
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ borderBottom: '1px solid var(--line-subtle)' }}
          >
            <span className="text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
              节点列表 ({canvas.nodes.length})
            </span>
            <button
              type="button"
              onClick={() => setActivePanel('none')}
              className="vf-btn-ghost h-6 w-6 p-0"
              title="关闭"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="p-3 pb-2">
            <div
              className="flex items-center gap-1.5 rounded-lg px-2.5 py-1.5"
              style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-default)' }}
            >
              <Search className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
              <input
                value={nodeQuery}
                onChange={(e) => setNodeQuery(e.target.value)}
                placeholder="搜索节点标题或类型…"
                className="w-full bg-transparent text-[11px] outline-none placeholder:text-[var(--ink-muted)]"
                style={{ color: 'var(--ink-primary)' }}
              />
            </div>
          </div>
          <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2 pb-3 text-xs">
            {filteredNodes.map((n) => {
              const Icon = kindMiniIcon(n.kind);
              const isSel = effectiveSelectedIds.includes(n.id);
              return (
                <button
                  key={n.id}
                  type="button"
                  onClick={() => focusNodeById(n.id)}
                  className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                  style={{
                    background: isSel ? 'var(--bg-chip)' : undefined,
                    color: isSel ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <Icon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                    <span className="truncate text-[11px]">{n.title}</span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1">
                    {n.abBranchLabel && (
                      <span
                        className="rounded px-1 py-0.5 font-mono text-[9px]"
                        style={{ background: 'var(--bg-elevated)', color: 'var(--ink-primary)' }}
                      >
                        {n.abBranchLabel}
                      </span>
                    )}
                    <span className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      {n.kind}
                    </span>
                  </span>
                </button>
              );
            })}
            {filteredNodes.length === 0 && (
              <div className="py-10 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {canvas.nodes.length === 0 ? '画布中暂无节点' : '没有匹配的节点'}
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Panel: Workflow Templates */}
      {activePanel === 'templates' && (
        <aside
          className={`vf-float-strong absolute top-4 bottom-16 z-20 flex w-[312px] flex-col overflow-hidden rounded-2xl ${panelLeftClass}`}
          style={{ background: 'var(--bg-popover)' }}
        >
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ borderBottom: '1px solid var(--line-subtle)' }}
          >
            <span className="text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
              工作流模板
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSaveTplOpen((v) => !v)}
                className="vf-btn-dark h-6 gap-1 px-2 text-[10px]"
                title="保存当前画布为模板"
              >
                <Save className="h-3 w-3" />
                <span>保存为模板</span>
              </button>
              <button
                type="button"
                onClick={() => setActivePanel('none')}
                className="vf-btn-ghost h-6 w-6 p-0"
                title="关闭"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {saveTplOpen && (
            <div
              className="space-y-2 p-3 text-xs"
              style={{
                background: 'var(--bg-surface)',
                borderBottom: '1px solid var(--line-subtle)',
              }}
            >
              <input
                value={saveTplName}
                onChange={(e) => setSaveTplName(e.target.value)}
                placeholder="模板名称（如：三镜短剧开场）"
                className="vf-input px-2.5 py-1.5 text-[11px]"
              />
              <div className="flex items-center gap-2">
                <input
                  value={saveTplCategory}
                  onChange={(e) => setSaveTplCategory(e.target.value)}
                  placeholder="分类"
                  className="vf-input flex-1 px-2.5 py-1 text-[11px]"
                />
                <button
                  type="button"
                  disabled={!saveTplName.trim()}
                  onClick={() => void handleSaveAsTemplate()}
                  className="inline-flex cursor-pointer items-center rounded-lg px-3 py-1 text-[11px] font-medium disabled:opacity-45"
                  style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
                >
                  保存
                </button>
              </div>
            </div>
          )}

          <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3 text-xs">
            {templatesLoading && (
              <div className="py-8 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                加载模板中…
              </div>
            )}
            {!templatesLoading &&
              templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="rounded-xl p-3"
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--line-subtle)',
                  }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="truncate text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {tpl.name}
                      </div>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        <span>{tpl.category}</span>
                        {tpl.aspectRatio && <span>· {tpl.aspectRatio}</span>}
                        <span className="vf-tabular">· {tpl.nodes.length} 节点</span>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleApplyTemplate(tpl)}
                      className="vf-btn-dark shrink-0 rounded-lg px-2.5 py-1 text-[10px]"
                    >
                      套用
                    </button>
                  </div>
                  {tpl.description && (
                    <p className="mt-2 line-clamp-2 text-[11px] leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                      {tpl.description}
                    </p>
                  )}
                </div>
              ))}
            {!templatesLoading && templates.length === 0 && (
              <div className="space-y-3 py-8 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                <p>暂无可用模板</p>
                <button
                  type="button"
                  onClick={() => void handleApplyStarterFlow()}
                  className="vf-btn-dark px-3 py-1.5 text-[11px]"
                >
                  套用短剧标准流
                </button>
              </div>
            )}
          </div>
        </aside>
      )}

      {/* Panel: Asset Drawer */}
      {activePanel === 'assets' && (
        <AssetDrawer
          key={`${assetInitialTab}-${assetTabNonce}`}
          detail={detail}
          selectedShotId={selectedNodeId}
          initialTab={assetInitialTab}
          leftClass={panelLeftClass}
          onClose={() => setActivePanel('none')}
          onOpenLibraryTab={onOpenLibraryTab}
          onMoveEpisode={onMoveEpisode}
          onInsertNode={(payload) => handleInsertAsset(payload)}
          onAttachToShot={(payload) => void handleAttachToShot(payload)}
        />
      )}

      {/* Panel: Categorized Add Node Grid (all 10 kinds) */}
      {activePanel === 'add' && (
        <aside
          className={`vf-float-strong absolute top-4 bottom-16 z-20 flex w-[300px] flex-col overflow-hidden rounded-2xl ${panelLeftClass}`}
          style={{ background: 'var(--bg-popover)' }}
        >
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ borderBottom: '1px solid var(--line-subtle)' }}
          >
            <span className="text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
              添加节点
            </span>
            <button
              type="button"
              onClick={() => setActivePanel('none')}
              className="vf-btn-ghost h-6 w-6 p-0"
              title="关闭"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3 text-xs">
            {NODE_CATALOG_GROUPS.map((group) => (
              <div key={group.title} className="space-y-1.5">
                <div className="px-1 text-[10px] font-medium" style={{ color: 'var(--ink-muted)' }}>
                  {group.title}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {group.items.map((item) => (
                    <button
                      key={item.kind}
                      type="button"
                      onClick={() => void handleAddNode(item.kind)}
                      className="flex cursor-pointer flex-col items-start gap-1 rounded-xl p-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--line-subtle)',
                      }}
                    >
                      <item.Icon
                        className="h-4 w-4"
                        style={{ color: item.kind === 'ColabPlugin' ? 'var(--accent-edge)' : 'var(--ink-primary)' }}
                      />
                      <span className="text-[11px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {item.label}
                      </span>
                      <span className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        {item.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </aside>
      )}

      {/* Panel: Features / Workbench Launcher */}
      {activePanel === 'features' && (
        <aside
          className={`vf-float-strong absolute top-4 z-20 flex w-[272px] flex-col overflow-hidden rounded-2xl ${panelLeftClass}`}
          style={{ background: 'var(--bg-popover)' }}
        >
          <div
            className="flex items-center justify-between px-4 py-3"
            style={{ borderBottom: '1px solid var(--line-subtle)' }}
          >
            <span className="text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
              全部功能
            </span>
            <button
              type="button"
              onClick={() => setActivePanel('none')}
              className="vf-btn-ghost h-6 w-6 p-0"
              title="关闭"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="space-y-1.5 p-2.5 text-xs">
            {(
              [
                {
                  label: '3D 虚拟片场',
                  desc: '机位预演、三点布光与快照',
                  Icon: Box,
                  onClick: () => onOpenWorkbench?.('stage3d'),
                },
                {
                  label: '拉片改片',
                  desc: '参考视频切镜检测与复核导入',
                  Icon: Scissors,
                  onClick: () => onOpenWorkbench?.('remake'),
                },
                {
                  label: '互动影游',
                  desc: '分支剧情编排与离线 HTML 导出',
                  Icon: GitFork,
                  onClick: () => onOpenWorkbench?.('interactive'),
                },
                {
                  label: '故事板视图',
                  desc: '网格卡片排序与台词浏览',
                  Icon: LayoutList,
                  onClick: () => onToggleStoryboard?.(),
                },
                {
                  label: '时间线',
                  desc: '多轨剪辑、转场与成片渲染',
                  Icon: Film,
                  onClick: () => {
                    if (onOpenWorkbench) onOpenWorkbench('timeline');
                    else onOpenTimeline?.();
                  },
                },
              ] as const
            ).map((feat) => (
              <button
                key={feat.label}
                type="button"
                onClick={() => {
                  setActivePanel('none');
                  feat.onClick();
                }}
                className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-3 py-2.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
              >
                <span
                  className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg"
                  style={{ background: 'var(--bg-chip)', color: 'var(--ink-primary)' }}
                >
                  <feat.Icon className="h-4 w-4" />
                </span>
                <span className="min-w-0">
                  <span className="block text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {feat.label}
                  </span>
                  <span className="block truncate text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    {feat.desc}
                  </span>
                </span>
              </button>
            ))}
          </div>
        </aside>
      )}

      {/* Multi-select action pills (Compose + Group) */}
      {showMultiBar && (
        <div
          className={`absolute left-1/2 z-20 flex -translate-x-1/2 items-center gap-2 ${
            bottomTimelineDocked ? 'bottom-3' : 'bottom-14'
          }`}
        >
          {selectedVideoCount >= 2 && onOpenTimeline && (
            <button
              type="button"
              onClick={onOpenTimeline}
              className="vf-float-strong inline-flex cursor-pointer items-center gap-1.5 rounded-full px-4 py-2 text-xs font-medium transition-opacity hover:opacity-90"
              style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
            >
              <Film className="h-3.5 w-3.5" />
              <span>合成所选 ({selectedVideoCount} 镜) → 时间线</span>
            </button>
          )}
          {selectedGroupableIds.length >= 2 && (
            <button
              type="button"
              onClick={() => void handleGroupSelected()}
              className="vf-btn-dark vf-float-strong rounded-full px-3.5 py-2 text-xs"
            >
              <Group className="h-3.5 w-3.5" />
              <span>打组 (⌘G)</span>
            </button>
          )}
        </div>
      )}

      {/* Below-node floating generator prompt bar (LibTV libtv-07) */}
      {showFloatingBar && singleSelectedNode && !isShort && (
        <FloatingNodePromptBar
          key={singleSelectedNode.id}
          node={singleSelectedNode}
          canvas={canvas}
          providers={providers}
          colabSessions={colabSessions}
          seriesId={seriesId}
          episodeId={episode.id}
          bottomOffsetClass={bottomTimelineDocked ? 'bottom-3' : 'bottom-14'}
          bottomTimelineDocked={bottomTimelineDocked}
          anchorScreenPos={anchorScreenPos}
          containerSize={promptArea}
          onHeightChange={setPromptHeight}
          onDuplicate={handleDuplicate}
          onDelete={handleDelete}
          onConnectReference={async (upstream, channel) => {
            await mutate([{ type: 'addEdge', edge: {
              fromNodeId: upstream.id, fromChannel: channel, toNodeId: singleSelectedNode.id, toChannel: channel,
            } }]);
          }}
          onOpenAssets={(tab) => openAssetsWithTab(tab)}
          onUpdateNode={handleUpdateNode}
          onRunNode={handleRunShot}
          onToggleColab={(nid, act) => onToggleColab?.(nid, act)}
          onOpenAdvanced={onInspectNode}
          onNotify={onNotify}
        />
      )}

      {/* Flat transparent bottom-left tool & zoom bar (LibTV libtv-06 / OpenTV opentv-01) */}
      <div className="absolute bottom-3 left-3.5 z-10 flex items-center gap-0.5 text-[11px]">
        <button
          type="button"
          onClick={() => setTool('select')}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors"
          style={{
            background: tool === 'select' ? 'var(--bg-btn-dark)' : 'transparent',
            color: tool === 'select' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
          }}
          title="选择工具"
        >
          <MousePointer2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setTool('pan')}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors"
          style={{
            background: tool === 'pan' ? 'var(--bg-btn-dark)' : 'transparent',
            color: tool === 'pan' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
          }}
          title="抓手平移"
        >
          <Hand className="h-3.5 w-3.5" />
        </button>

        <span className="mx-1 h-3.5 w-px" style={{ background: 'var(--line-default)' }} />

        <button
          type="button"
          onClick={() => void handleAutoLayout()}
          className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
          title="自动排版"
        >
          <LayoutGrid className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => void reactFlow.fitView({ padding: fitPadding, maxZoom: 1.05, duration: 280 })}
          className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
          title="适应视图"
        >
          <Maximize2 className="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          onClick={() => setMiniMapOpen((v) => !v)}
          className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors"
          style={{
            background: miniMapOpen ? 'var(--bg-btn-dark)' : 'transparent',
            color: miniMapOpen ? 'var(--ink-primary)' : 'var(--ink-secondary)',
          }}
          title="小地图"
        >
          <MapIcon className="h-3.5 w-3.5" />
        </button>

        <span className="mx-1 h-3.5 w-px" style={{ background: 'var(--line-default)' }} />

        <div className="relative">
          <button
            type="button"
            onClick={() => setZoomMenuOpen((v) => !v)}
            className="vf-btn-ghost vf-tabular h-7 gap-0.5 rounded-lg px-2 font-mono text-[11px]"
            title="缩放视图"
          >
            <span>{zoomPct}%</span>
            <ChevronDown className="h-3 w-3 opacity-70" />
          </button>
          {zoomMenuOpen && (
            <div
              className="absolute bottom-full left-0 z-30 mb-1.5 w-28 rounded-xl p-1 text-[11px]"
              style={{
                background: 'var(--bg-popover)',
                border: '1px solid var(--line-default)',
                boxShadow: 'var(--shadow-modal)',
              }}
            >
              {[50, 75, 100, 125, 150].map((pct) => (
                <button
                  key={pct}
                  type="button"
                  onClick={() => {
                    void reactFlow.zoomTo(pct / 100, { duration: 180 });
                    setZoomMenuOpen(false);
                  }}
                  className="vf-tabular flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1 text-left font-mono hover:bg-[var(--bg-hover)]"
                  style={{ color: zoomPct === pct ? 'var(--ink-primary)' : 'var(--ink-secondary)' }}
                >
                  <span>{pct}%</span>
                </button>
              ))}
              <div className="my-1 h-px" style={{ background: 'var(--line-subtle)' }} />
              <button
                type="button"
                onClick={() => {
                  void reactFlow.fitView({ padding: fitPadding, maxZoom: 1.05, duration: 240 });
                  setZoomMenuOpen(false);
                }}
                className="flex w-full cursor-pointer items-center rounded-lg px-2 py-1 text-left hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--ink-secondary)' }}
              >
                适应视图
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Empty canvas onboarding (OpenTV opentv-01-canvas.png) */}
      {canvas.nodes.length === 0 && (
        <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
          <div className="pointer-events-auto flex flex-col items-center px-6">
            <div
              className="mb-4 flex items-center gap-1.5 text-[12px]"
              style={{ color: 'var(--ink-secondary)' }}
            >
              <span>双击画布</span>
              <MousePointer2 className="h-3.5 w-3.5 opacity-80" />
              <span>创建节点</span>
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  {
                    label: '连接本地资产库',
                    Icon: FolderPlus,
                    onClick: () => openAssetsWithTab('entities'),
                  },
                  {
                    label: '生成图片',
                    Icon: ImagePlus,
                    onClick: () => void handleAddNode('Image', '图像节点 1'),
                  },
                  {
                    label: '生成视频',
                    Icon: Play,
                    onClick: () => void handleAddNode('Video', '视频节点 1'),
                  },
                  {
                    label: '生成音频',
                    Icon: AudioLines,
                    onClick: () => void handleAddNode('Audio', '音频节点 1'),
                  },
                ] as const
              ).map((card) => (
                <button
                  key={card.label}
                  type="button"
                  onClick={card.onClick}
                  className="vf-otv-card flex h-[108px] w-[140px] cursor-pointer flex-col items-center justify-center gap-2.5 text-[12px]"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <card.Icon className="h-5 w-5 opacity-85" strokeWidth={1.6} />
                  <span>{card.label}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => setActivePanel('templates')}
              className="mt-4 cursor-pointer text-[11px] transition-opacity hover:underline hover:opacity-100 opacity-80"
              style={{ color: 'var(--ink-muted)' }}
            >
              套用工作流模板
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

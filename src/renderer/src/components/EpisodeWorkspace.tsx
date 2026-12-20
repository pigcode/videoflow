import { timelineSpans } from '@shared/timeline';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import {
  Box,
  MapPinned,
  ImagePlus,
  ClipboardCheck,
  ChevronUp,
  FolderOpen,
  GitBranch,
  Hash,
  HelpCircle,
  Keyboard,
  LayoutGrid,
  LayoutTemplate,
  List,
  ListChecks,
  Minus,
  PanelRight,
  PanelRightClose,
  PictureInPicture2,
  Plus,
  PlusSquare,
  Redo2,
  Scissors,
  Settings,
  Undo2,
  X,
} from 'lucide-react';
import type {
  CanvasDocument,
  CanvasSummary,
  ColabSessionInfo,
  ComfyPreviewPayload,
  EpisodeRecord,
  ProviderConfigRecord,
  SeriesDetail,
  SubtitleMode,
} from '@shared/studio-types';
import { CanvasWorkspace } from './canvas/CanvasWorkspace';
import { NodeInspectorDrawer } from './canvas/NodeInspectorDrawer';
import { StoryboardView } from './canvas/StoryboardView';
import FrameDesk from './director/FrameDesk';
import {SpaceLab} from './space/SpaceLab';
import type {SpaceLaunch} from '@shared/space/types';
import { DirectorPanel } from './DirectorPanel';
import { ShotSheetDialog } from './ShotSheetDialog';
import { TimelineEditor } from './TimelineEditor';
import { VideoFlowMark } from './TopTabBar';
import { InteractiveWorkbench } from './workbenches/InteractiveWorkbench';
import { RemakeWorkbench } from './workbenches/RemakeWorkbench';
import { ContinuityWorkbench } from './workbenches/ContinuityWorkbench';
import { Stage3DWorkbench } from './workbenches/Stage3DWorkbench';

export type TimelineState = 'closed' | 'docked' | 'expanded';
export type RightPanelTab = 'director' | 'inspector';
export type ExternalCanvasPanel = 'none' | 'nodes' | 'templates' | 'assets' | 'add' | 'features';
export type ActiveWorkbench = 'continuity' | 'stage3d' | 'remake' | 'interactive' | null;

const SHORTCUTS: ReadonlyArray<{ keys: string; desc: string }> = [
  { keys: '⌘J', desc: '展开 / 收起 Agent' },
  { keys: '⌘W', desc: '关闭当前标签页' },
  { keys: '⌘Z', desc: '撤销画布操作' },
  { keys: '⇧⌘Z', desc: '重做画布操作' },
  { keys: '⌘G', desc: '将选中节点打组' },
  { keys: '⇧⌘G', desc: '取消节点分组' },
  { keys: '双击画布', desc: '快速创建节点' },
];

const SUBTITLE_OPTIONS: ReadonlyArray<{ id: SubtitleMode; label: string }> = [
  { id: 'soft', label: '软字幕' },
  { id: 'hard_png_overlay', label: 'PNG 硬压' },
  { id: 'hard_libass', label: 'ASS 硬压' },
];

function getInitialCanvases(episode: EpisodeRecord): CanvasSummary[] {
  if (Array.isArray(episode.canvases) && episode.canvases.length > 0) {
    return episode.canvases;
  }
  return [{ id: 'main', title: '画布 1', updatedAt: episode.updatedAt }];
}

export function EpisodeWorkspace({
  detail,
  episode,
  canvas,
  canvasId = 'main',
  providers,
  colabSessions,
  mediaProgress,
  previewsByNode,
  queueBadgeCount = 0,
  directorOpen,
  rightPanelTab,
  timelineState,
  initialWorkbench,
  onWorkbenchRequestConsumed,
  initialDirectorPrompt,
  onDirectorOpenChange,
  onRightPanelTabChange,
  onTimelineStateChange,
  onSelectCanvas,
  onToggleQueue,
  onOpenSettings,
  onInterruptNode,
  onInitialDirectorPromptConsumed,
  onOpenLibraryTab,
  onMoveEpisode,
  onCanvasUpdated,
  onEpisodeUpdated,
  onRefreshSeriesDetail,
  onRefreshEpisodeAndCanvas,
  onRefreshGlobals,
  onOrdersUpdated,
  onNotify,
}: {
  detail: SeriesDetail;
  episode: EpisodeRecord;
  canvas: CanvasDocument;
  canvasId?: string;
  providers: ProviderConfigRecord[];
  colabSessions: ColabSessionInfo[];
  mediaProgress: { percent: number; stage: string } | null;
  previewsByNode?: Record<string, ComfyPreviewPayload>;
  queueBadgeCount?: number;
  directorOpen: boolean;
  rightPanelTab: RightPanelTab;
  timelineState: TimelineState;
  initialWorkbench?: {
    kind: 'stage3d' | 'remake' | 'interactive';
    nonce: number;
    sceneId?: string;
  } | null;
  onWorkbenchRequestConsumed?: () => void;
  initialDirectorPrompt?: string | null;
  onDirectorOpenChange: (open: boolean) => void;
  onRightPanelTabChange: (tab: RightPanelTab) => void;
  onTimelineStateChange: (state: TimelineState) => void;
  onSelectCanvas?: (canvasId: string) => void;
  onToggleQueue?: () => void;
  onOpenSettings?: () => void;
  onInterruptNode?: (nodeId: string) => void;
  onInitialDirectorPromptConsumed?: () => void;
  onOpenLibraryTab?: () => void;
  onMoveEpisode?: () => void;
  onCanvasUpdated: (ep: EpisodeRecord, c: CanvasDocument) => void;
  onEpisodeUpdated: (ep: EpisodeRecord) => void;
  onRefreshSeriesDetail: () => Promise<void>;
  onRefreshEpisodeAndCanvas: () => Promise<void>;
  onRefreshGlobals: () => Promise<void>;
  onOrdersUpdated: () => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [lab,openLab]=useState<SpaceLaunch>();
  const [stillNode,showStill]=useState<string>();
  const block=stillNode?canvas.nodes.find(n=>n.id===stillNode)?.shotMeta?.blocking:undefined;
  const [sheetOpen, openSheet] = useState(false);
  const [storyboardOpen, setStoryboardOpen] = useState(false);
  const [externalPanel, setExternalPanel] = useState<ExternalCanvasPanel>('none');
  const [activeWorkbench, setActiveWorkbench] = useState<ActiveWorkbench>(
    initialWorkbench?.kind ?? null,
  );
  const [stage3dSceneId, setStage3dSceneId] = useState<string | undefined>(
    initialWorkbench?.sceneId,
  );
  const [snapshotForReview, setSnapshotForReview] = useState<string | undefined>();
  const [stageCamera, setStageCamera] = useState<string | undefined>();
  const [stageCommand, runDeskAction] = useState<'model' | 'actor' | 'sync' | 'perform' | 'references'>();
  const [renameId, setRenameId] = useState<string | null>(null);
  const [canvases, setCanvases] = useState<CanvasSummary[]>(() => getInitialCanvases(episode));
  const [historyState, setHistoryState] = useState<{ canUndo: boolean; canRedo: boolean }>({
    canUndo: false,
    canRedo: false,
  });
  const historyActionRef = useRef<{ undo: () => void; redo: () => void } | null>(null);
  const lastWorkbenchNonceRef = useRef<number | null>(initialWorkbench?.nonce ?? null);

  const [directorDocked, setDirectorDocked] = useState(false);
  const [rightWidth, setRightWidth] = useState(368);
  const [focusRequest, setFocusRequest] = useState<{ nodeId: string; nonce: number } | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [exportSettingsOpen, setExportSettingsOpen] = useState(false);
  const shortcutsRef = useRef<HTMLDivElement | null>(null);
  const exportSettingsRef = useRef<HTMLDivElement | null>(null);

  const activeCanvasId = canvasId || 'main';
  const activeCanvasIdRef = useRef(activeCanvasId);
  const onSelectCanvasRef = useRef(onSelectCanvas);
  useEffect(() => {
    activeCanvasIdRef.current = activeCanvasId;
    onSelectCanvasRef.current = onSelectCanvas;
  }, [activeCanvasId, onSelectCanvas]);
  const isDockedOpen = directorOpen && directorDocked && !activeWorkbench && timelineState !== 'expanded';

  // Apply and consume external workbench launch requests (e.g. from Home 短剧改编 / 互动影游)
  useEffect(() => {
    if (!initialWorkbench) return;
    if (initialWorkbench.nonce !== lastWorkbenchNonceRef.current) {
      lastWorkbenchNonceRef.current = initialWorkbench.nonce;
      setExternalPanel('none');
      if (initialWorkbench.kind === 'stage3d' && initialWorkbench.sceneId) {
        setStage3dSceneId(initialWorkbench.sceneId);
      }
      setActiveWorkbench(initialWorkbench.kind);
    }
    onWorkbenchRequestConsumed?.();
  }, [initialWorkbench, onWorkbenchRequestConsumed]);

  // Load sub-canvases once per episode switch
  useEffect(() => {
    let cancelled = false;
    void window.videoflow
      .listCanvases(detail.series.id, episode.id)
      .then((list) => {
        if (cancelled || list.length === 0) return;
        setCanvases(list);
        if (!list.some((c) => c.id === activeCanvasIdRef.current)) {
          onSelectCanvasRef.current?.(list[0].id);
        }
      })
      .catch(() => {
        // retain initial episode canvases fallback
      });
    return () => {
      cancelled = true;
    };
  }, [detail.series.id, episode.id]);

  // Close transient popovers on outside click / Escape
  useEffect(() => {
    if (!shortcutsOpen && !exportSettingsOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (shortcutsOpen && shortcutsRef.current && !shortcutsRef.current.contains(target)) {
        setShortcutsOpen(false);
      }
      if (
        exportSettingsOpen &&
        exportSettingsRef.current &&
        !exportSettingsRef.current.contains(target)
      ) {
        setExportSettingsOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShortcutsOpen(false);
        setExportSettingsOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [shortcutsOpen, exportSettingsOpen]);

  // Live MCP / backend mutation sync
  useEffect(() => {
    const off = window.videoflow.onCanvasUpdated((ev) => {
      if (ev.seriesId !== detail.series.id) return;
      if (ev.kind === 'entities') {
        void onRefreshSeriesDetail();
      } else if (ev.episodeId === episode.id) {
        void onRefreshEpisodeAndCanvas();
      }
    });
    return () => off();
  }, [detail.series.id, episode.id, onRefreshSeriesDetail, onRefreshEpisodeAndCanvas]);

  const selectedNode = selectedNodeId
    ? (canvas.nodes.find((n) => n.id === selectedNodeId) ?? null)
    : null;

  const stageInputs = useMemo(() => {
    const room = canvas.nodes.find(
      (n) =>
        n.kind === 'Stage3D' && n.stage3d && n.stage3d.sceneId === stage3dSceneId && !n.stage3d.snapshotId,
    );
    const texts: string[] = [],
      pictures: string[] = [];
    if (room) {
      for (const edge of canvas.edges.filter((e) => e.toNodeId === room.id)) {
        const source = canvas.nodes.find((n) => n.id === edge.fromNodeId);
        if (!source) continue;
        if (edge.fromChannel === 'Text')
          texts.push(source.directorNode?.lastPlan || source.textContent || source.prompt || '');
        if (edge.fromChannel === 'Image' && source.outputPath) pictures.push(source.outputPath);
      }
      if (room.prompt) texts.push(room.prompt);
    }
    return { incoming: texts.filter(Boolean).join(' ').slice(0, 4000), inboundPictures: pictures };
  }, [canvas, stage3dSceneId]);
  const shotSummary = useMemo(() => {
    const spans = timelineSpans(episode, canvas);
    return { count: spans.length, total: spans.at(-1)?.endSec ?? 0 };
  }, [canvas, episode.storyboardOrder, episode.master.fps]);

  const handleInspect = useCallback(
    (id: string) => {
      setSelectedNodeId(id);
      onRightPanelTabChange('inspector');
      onDirectorOpenChange(true);
    },
    [onRightPanelTabChange, onDirectorOpenChange],
  );

  const handleFocusNode = useCallback(
    (nodeId: string) => {
      setActiveWorkbench(null);
      setStoryboardOpen(false);
      if (timelineState === 'expanded') onTimelineStateChange('docked');
      setSelectedNodeId(nodeId);
      setFocusRequest({ nodeId, nonce: Date.now() });
    },
    [timelineState, onTimelineStateChange],
  );

  const openReview=useCallback((id:string)=>{
    setSelectedNodeId(id);setSnapshotForReview(undefined);
    void onRefreshEpisodeAndCanvas().then(()=>setActiveWorkbench('continuity')).catch(e=>onNotify(String(e)));
  },[onRefreshEpisodeAndCanvas,onNotify]);
  const handleTogglePanel = useCallback(
    (panel: Exclude<ExternalCanvasPanel, 'none'>) => {
      setActiveWorkbench(null);
      setStoryboardOpen(false);
      if (timelineState === 'expanded') {
        onTimelineStateChange('closed');
      }
      setExternalPanel((prev) => (prev === panel ? 'none' : panel));
    },
    [timelineState, onTimelineStateChange],
  );

  const handleToggleWorkbench = useCallback((wb: Exclude<ActiveWorkbench, null>) => {
    setExternalPanel('none');
    setSnapshotForReview(undefined);
    runDeskAction(undefined);
    setStageCamera(undefined);
    setActiveWorkbench((prev) => (prev === wb ? null : wb));
  }, []);

  const handleOpenWorkbenchFromCanvas = useCallback(
    (
      wb: 'stage3d' | 'remake' | 'interactive' | 'timeline',
      opts?: { sceneId?: string; cameraId?: string; command?: 'model' | 'actor' | 'sync' | 'perform' | 'references' },
    ) => {
      if (wb === 'timeline') {
        setActiveWorkbench(null);
        onTimelineStateChange('docked');
        return;
      }
      runDeskAction(opts?.command);
      if (wb === 'stage3d' && opts?.sceneId) {
        setStage3dSceneId(opts.sceneId);
        setStageCamera(opts.cameraId);
      }
      setExternalPanel('none');
      setActiveWorkbench(wb);
    },
    [onTimelineStateChange],
  );

  const handleSwitchCanvas = useCallback(
    (nextId: string) => {
      if (nextId === activeCanvasId) return;
      setSelectedNodeId(null);
      setExternalPanel('none');
      setActiveWorkbench(null);
      onSelectCanvas?.(nextId);
    },
    [activeCanvasId, onSelectCanvas],
  );

  const handleCreateCanvas = useCallback(async () => {
    try {
      const nextTitle = `画布 ${canvases.length + 1}`;
      const res = await window.videoflow.createCanvas(detail.series.id, episode.id, nextTitle);
      setCanvases((prev) => [...prev, res.summary]);
      setSelectedNodeId(null);
      setActiveWorkbench(null);
      onSelectCanvas?.(res.summary.id);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  }, [canvases.length, detail.series.id, episode, onSelectCanvas, onNotify]);

  const renameCanvas = async (target: CanvasSummary, value: string) => {
    setRenameId(null);
    const title = value.trim();
    if (!title || target.title === title) return;
    try {
      const saved = await window.videoflow.renameCanvas(detail.series.id, episode.id, target.id, title);
      setCanvases(prev => prev.map(item => item.id === target.id ? saved : item));
    } catch (error) {
      onNotify(error instanceof Error ? error.message : String(error));
    }
  };

  const handleDeleteCanvas = useCallback(
    async (targetId: string) => {
      const target = canvases.find(c => c.id === targetId);
      if (!target || target.id === 'main' || canvases.length <= 1) return;
      if (!window.confirm(`永久删除「${target.title}」及其中的所有节点和连线？此操作无法撤销。`)) return;
      try {
        await window.videoflow.deleteCanvas(detail.series.id, episode.id, targetId);
        const remaining = canvases.filter((c) => c.id !== targetId);
        setCanvases(remaining);
        if (targetId === activeCanvasId && remaining.length > 0) {
          setSelectedNodeId(null);
          onSelectCanvas?.(remaining[0].id);
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err));
      }
    },
    [canvases, detail.series.id, episode.id, activeCanvasId, onSelectCanvas, onNotify],
  );

  const handleUpdateSubtitleMode = useCallback(
    async (mode: SubtitleMode) => {
      try {
        const updated = await window.videoflow.updateEpisodeMaster(detail.series.id, episode.id, {
          subtitleMode: mode,
        });
        onEpisodeUpdated(updated);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err));
      }
    },
    [detail.series.id, episode.id, onEpisodeUpdated, onNotify],
  );

  const handleRenderQuick = useCallback(
    async (kind: 'animatic' | 'qc') => {
      setExportSettingsOpen(false);
      try {
        if (kind === 'animatic') {
          onNotify('正在渲染动态分镜 (Animatic)…');
          const res = await window.videoflow.renderAnimatic(
            detail.series.id,
            episode.id,
            episode.master.subtitleMode,
            activeCanvasId,
          );
          onNotify(`动态分镜已导出：${res.assetPath}`);
        } else {
          onNotify('正在生成质检表 (QC Sheet)…');
          const res = await window.videoflow.renderQcSheet(detail.series.id, episode.id, activeCanvasId);
          onNotify(`质检表已导出：${res.assetPath}`);
        }
        await onRefreshEpisodeAndCanvas();
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err));
      }
    },
    [activeCanvasId, detail.series.id, episode.id, episode.master.subtitleMode, onNotify, onRefreshEpisodeAndCanvas],
  );

  const handleToggleColab = useCallback(
    async (nodeId: string, action: 'start' | 'stop' | 'run_script') => {
      const node = canvas.nodes.find((n) => n.id === nodeId);
      if (!node || !node.plugin) return;
      try {
        if (action === 'start') {
          const info = await window.videoflow.colabStartComfyForward({
            name: node.plugin.sessionName,
            gpu: node.plugin.gpu,
            highMem: node.plugin.highMem,
            remotePort: node.plugin.remotePort || 8188,
          });
          onNotify(`Colab ${info.name} 已启动并转发 → ${info.forwardedUrl ?? ''}`);
          await onRefreshGlobals();
        } else if (action === 'stop') {
          await window.videoflow.colabStopSession(node.plugin.sessionName);
          onNotify(`已释放 Colab 会话：${node.plugin.sessionName}`);
          await onRefreshGlobals();
        } else {
          onNotify(`正在执行 Colab 脚本节点「${node.title}」…`);
          const res = await window.videoflow.colabRunPluginNode(
            detail.series.id,
            episode.id,
            node.id,
            activeCanvasId,
          );
          await onRefreshEpisodeAndCanvas();
          onNotify(`脚本执行完成，生成 ${res.outputPaths.length} 个输出`);
        }
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err));
      }
    },
    [
      canvas.nodes,
      activeCanvasId,
      detail.series.id,
      episode.id,
      onNotify,
      onRefreshGlobals,
      onRefreshEpisodeAndCanvas,
    ],
  );

  const startRightResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = rightWidth;
    const onMove = (ev: MouseEvent) => {
      setRightWidth(Math.max(320, Math.min(520, startW + (startX - ev.clientX))));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const dockOffsetPx = timelineState === 'docked' && !activeWorkbench ? 336 : undefined;

  return (
    <ReactFlowProvider>
      {sheetOpen && <ShotSheetDialog key={canvas.id} doc={canvas} cast={detail.entities} sessions={colabSessions}
        changed={onCanvasUpdated} close={()=>openSheet(false)} refresh={async()=>{await onOrdersUpdated();await onRefreshEpisodeAndCanvas();}} notify={onNotify} />}
      {lab&&<SpaceLab scope={{seriesId:detail.series.id,episodeId:episode.id,canvasId:canvas.id}}
        width={episode.master.width} height={episode.master.height} options={lab} nodes={canvas.nodes} characters={detail.entities.filter(e=>e.kind==='Character')}
        close={()=>openLab(undefined)} settings={()=>{openLab(undefined);sessionStorage.setItem('vf.settings.open','agents');onOpenSettings?.()}}
        picture={id=>{void onRefreshEpisodeAndCanvas().then(()=>handleFocusNode(id)).catch(e=>onNotify(String(e)))}}
        opened={(r,play)=>{openLab(undefined);void onRefreshEpisodeAndCanvas().then(()=>{
           setSelectedNodeId(r.nodeId);handleOpenWorkbenchFromCanvas('stage3d',{sceneId:r.sceneId,command:play?'perform':undefined});
        }).catch(e=>onNotify(String(e)))}}/>}
      {block?.control&&<FrameDesk key={block.control.release}
        scope={{seriesId:detail.series.id,episodeId:episode.id,canvasId:canvas.id,sceneId:block.view.sceneId,release:block.control.release}}
        initial={block.control.shot} close={()=>showStill(undefined)} onChanged={()=>void onRefreshEpisodeAndCanvas()} onReview={openReview}
        onRefs={()=>handleOpenWorkbenchFromCanvas('stage3d',{sceneId:block.view.sceneId,command:'references'})}
        onSettings={()=>{sessionStorage.setItem('vf.settings.open','providers');onOpenSettings?.()}}/>}
      <div className="relative flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-shell)]">
        {/* OpenTV Row 2 sub-toolbar (42px flush beneath 36px Row 1 = 78px total header) */}
        <div className="relative z-20 flex h-[42px] shrink-0 items-center justify-between gap-2 bg-[var(--bg-shell)] px-3">
          {/* Left: logo + episode title + sub-canvas pills + '+' + node-list toggle */}
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <div className="flex w-8 shrink-0 items-center justify-center">
              <VideoFlowMark size={22} />
            </div>
            <span
              className="max-w-[160px] shrink-0 truncate text-[12px] font-medium text-[var(--ink-primary)]"
              title={`${detail.series.name} · ${episode.title}`}
            >
              {episode.title}
            </span>
            <div className="mx-1 h-3.5 w-px shrink-0 bg-[var(--line-shell)]" />

            <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {canvases.map((c) => {
                const active = c.id === activeCanvasId;
                return (
                  <div
                    key={c.id}
                    role="tab"
                    aria-selected={active}
                    tabIndex={0}
                    onClick={() => handleSwitchCanvas(c.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        handleSwitchCanvas(c.id);
                      }
                    }}
                    onDoubleClick={() => setRenameId(c.id)}
                    title={`${c.title} · 双击重命名`}
                    className={`group flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-[11px] transition-colors ${
                      active
                        ? 'bg-[var(--bg-btn-dark)] text-[var(--ink-primary)]'
                        : 'bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <Hash className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
                    {renameId === c.id ? (
                      <input
                        autoFocus
                        aria-label="画布名称"
                        className="w-24 rounded bg-[var(--bg-shell)] px-1 py-0.5 text-[var(--ink-primary)]"
                        defaultValue={c.title}
                        onFocus={e => e.target.select()}
                        onClick={e => e.stopPropagation()}
                        onBlur={e => void renameCanvas(c, e.currentTarget.value)}
                        onKeyDown={e => {
                          e.stopPropagation();
                          if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur();
                          if (e.key === 'Escape') {
                            e.currentTarget.value = c.title;
                            e.currentTarget.blur();
                          }
                        }}
                      />
                    ) : <span className="max-w-[110px] truncate font-medium">{c.title}</span>}
                    {c.id !== 'main' && canvases.length > 1 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteCanvas(c.id);
                        }}
                        aria-label={`删除 ${c.title}`}
                        className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--ink-muted)] transition-opacity hover:text-[var(--ink-primary)] hover:opacity-100 ${
                          active ? 'opacity-65' : 'opacity-0 group-hover:opacity-65'
                        }`}
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => void handleCreateCanvas()}
              title="新建子画布"
              aria-label="新建子画布"
              className="vf-btn-ghost h-7 w-7 shrink-0 rounded-lg p-0"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>

            <button
              type="button"
              onClick={() => handleTogglePanel('nodes')}
              title="节点列表"
              aria-label="节点列表"
              aria-pressed={!activeWorkbench && externalPanel === 'nodes'}
              className={`vf-btn-ghost h-7 w-7 shrink-0 rounded-lg p-0 ${
                !activeWorkbench && externalPanel === 'nodes'
                  ? 'bg-[var(--bg-btn-dark)] text-[var(--ink-primary)]'
                  : ''
              }`}
            >
              <List className="h-3.5 w-3.5" />
            </button>
          </div>

          {/* Right: undo/redo, synced dot, task queue, export settings, export master */}
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={!historyState.canUndo}
              onClick={() => historyActionRef.current?.undo()}
              title="撤销 (⌘Z)"
              aria-label="撤销"
              className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
            >
              <Undo2 className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              disabled={!historyState.canRedo}
              onClick={() => historyActionRef.current?.redo()}
              title="重做 (⇧⌘Z)"
              aria-label="重做"
              className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
            >
              <Redo2 className="h-3.5 w-3.5" />
            </button>

            <div className="flex items-center gap-1.5 px-1.5 text-[11px] text-[var(--ink-secondary)]">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  mediaProgress ? 'bg-[var(--warn)]' : 'bg-[var(--ok)]'
                }`}
              />
              <span className="vf-tabular whitespace-nowrap">
                {mediaProgress ? `处理中 ${Math.round(mediaProgress.percent)}%` : '已同步'}
              </span>
            </div>

            <button type="button" className="vf-btn-dark h-8 rounded-full px-3 text-[11px]"
              onClick={() => openSheet(true)}><ClipboardCheck size={14} />整集拍摄</button>
            <button
              type="button"
              onClick={onToggleQueue}
              title="任务队列"
              className="vf-btn-ghost h-7 rounded-lg px-2 text-[11px]"
            >
              <ListChecks className="h-3.5 w-3.5" />
              <span className="whitespace-nowrap">任务队列</span>
              {queueBadgeCount > 0 && (
                <span className="vf-tabular font-mono text-[10px] text-[var(--accent-edge)]">
                  {queueBadgeCount}
                </span>
              )}
            </button>

            <div ref={exportSettingsRef} className="relative">
              <button
                type="button"
                onClick={() => setExportSettingsOpen((v) => !v)}
                aria-expanded={exportSettingsOpen}
                className="vf-btn-dark h-8 rounded-full px-3 text-[11px]"
              >
                导出设置
              </button>
              {exportSettingsOpen && (
                <div className="vf-float-strong absolute right-0 top-9 z-40 w-60 rounded-xl bg-[var(--bg-surface)] p-2 text-xs">
                  <div className="px-1.5 pb-1 text-[10px] font-medium text-[var(--ink-muted)]">
                    母版规格 · {episode.master.width}×{episode.master.height} ·{' '}
                    {episode.master.fps}fps
                  </div>
                  <div className="mb-2 grid grid-cols-3 gap-1 rounded-lg bg-[var(--bg-shell)] p-0.5 text-[10px]">
                    {SUBTITLE_OPTIONS.map((opt) => {
                      const active = episode.master.subtitleMode === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => void handleUpdateSubtitleMode(opt.id)}
                          className={`cursor-pointer rounded-md py-1 font-medium transition-colors ${
                            active
                              ? 'bg-[var(--bg-tab-active)] text-[var(--ink-primary)]'
                              : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                  <div className="space-y-0.5">
                    <button
                      type="button"
                      onClick={() => {
                        setExportSettingsOpen(false);
                        setActiveWorkbench(null);
                        onTimelineStateChange('expanded');
                      }}
                      className="vf-btn-ghost w-full justify-start px-2 py-1.5 text-[11px] text-[var(--ink-primary)]"
                    >
                      打开完整时间线与音频轨道
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRenderQuick('animatic')}
                      className="vf-btn-ghost w-full justify-start px-2 py-1.5 text-[11px]"
                    >
                      渲染动态分镜 (Animatic)
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRenderQuick('qc')}
                      className="vf-btn-ghost w-full justify-start px-2 py-1.5 text-[11px]"
                    >
                      生成质检联系表 (QC Sheet)
                    </button>
                    {(onMoveEpisode || onOpenLibraryTab) && (
                      <div className="my-1 h-px bg-[var(--line-subtle)]" />
                    )}
                    {onOpenLibraryTab && !detail.index.isInbox && (
                      <button
                        type="button"
                        onClick={() => {
                          setExportSettingsOpen(false);
                          onOpenLibraryTab();
                        }}
                        className="vf-btn-ghost w-full justify-start px-2 py-1.5 text-[11px]"
                      >
                        打开系列共享库
                      </button>
                    )}
                    {onMoveEpisode && (
                      <button
                        type="button"
                        onClick={() => {
                          setExportSettingsOpen(false);
                          onMoveEpisode();
                        }}
                        className="vf-btn-ghost w-full justify-start px-2 py-1.5 text-[11px]"
                      >
                        移入系列文件夹…
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={() => {
                setActiveWorkbench(null);
                onTimelineStateChange('expanded');
              }}
              className="inline-flex h-8 cursor-pointer items-center justify-center rounded-full bg-[var(--cta-primary-bg)] px-3.5 text-[11px] font-medium text-[var(--cta-primary-fg)] transition-opacity hover:opacity-90"
            >
              导出成片
            </button>
          </div>
        </div>

        {/* Body: 56px fixed left rail + rounded main viewport stage (+ optional docked right column) */}
        <div
          className={`relative flex min-h-0 flex-1 overflow-hidden bg-[var(--bg-shell)] pb-2 ${
            isDockedOpen ? 'pr-0' : 'pr-2'
          }`}
        >
          {/* Fixed 56px left icon+label rail */}
          <nav
            aria-label="画布工具栏"
            className="flex w-[56px] shrink-0 flex-col items-center justify-between py-2"
          >
            <div className="flex w-full flex-col items-center gap-1 overflow-y-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
              {(
                [
                  { id: 'nodes', label: '节点列表', Icon: List },
                  { id: 'templates', label: '模板广场', Icon: LayoutTemplate },
                  { id: 'assets', label: '资产库', Icon: FolderOpen },
                  { id: 'add', label: '添加节点', Icon: PlusSquare },
                  { id: 'features', label: '全部功能', Icon: LayoutGrid },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = !activeWorkbench && externalPanel === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handleTogglePanel(id)}
                    aria-pressed={active}
                    className={`flex w-[48px] cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 transition-colors ${
                      active
                        ? 'bg-[var(--bg-hover)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <Icon className="h-[18px] w-[18px]" strokeWidth={1.6} />
                    <span className="whitespace-nowrap text-[10px] leading-tight">{label}</span>
                  </button>
                );
              })}

              <div className="my-0.5 h-px w-6 shrink-0 bg-[var(--line-shell)]" />

              {(['space','image'] as const).map((kind,i)=><button key={kind} type="button" onClick={()=>{
                 const n=canvas.nodes.find(v=>v.id===selectedNodeId);
                 openLab({mode:kind,sources:n?.kind==='Image'&&n.outputPath?[n.id]:[],scriptId:n&&['Script','Text'].includes(n.kind)?n.id:undefined});
              }} className="flex w-[48px] cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 hover:bg-[var(--bg-hover)]" style={{color:'var(--ink-secondary)'}}>
                {i?<ImagePlus size={18}/>:<MapPinned size={18}/>}<span className="whitespace-nowrap text-[10px] leading-tight">{i?'Agent 生图':'空间还原'}</span>
              </button>)}
              {(
                [
                  { id: 'stage3d', label: '3D 场景', Icon: Box },
                  { id: 'continuity', label: '场记', Icon: ClipboardCheck },
                  { id: 'remake', label: '拉片', Icon: Scissors },
                  { id: 'interactive', label: '互动', Icon: GitBranch },
                ] as const
              ).map(({ id, label, Icon }) => {
                const active = activeWorkbench === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => handleToggleWorkbench(id)}
                    aria-pressed={active}
                    className={`flex w-[48px] cursor-pointer flex-col items-center justify-center gap-0.5 rounded-lg py-1.5 transition-colors ${
                      active
                        ? 'bg-[var(--bg-btn-dark)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    <Icon className="h-[18px] w-[18px]" strokeWidth={1.6} />
                    <span className="whitespace-nowrap text-[10px] leading-tight">{label}</span>
                  </button>
                );
              })}
            </div>

            <div className="flex flex-col items-center gap-1 pt-2">
              <button
                type="button"
                onClick={onOpenSettings}
                title="设置"
                aria-label="设置"
                className="vf-btn-ghost h-8 w-8 rounded-lg p-0"
              >
                <Settings className="h-4 w-4" strokeWidth={1.6} />
              </button>
              <button
                type="button"
                onClick={() => setShortcutsOpen((v) => !v)}
                title="快捷键"
                aria-label="快捷键"
                aria-expanded={shortcutsOpen}
                className={`vf-btn-ghost h-8 w-8 rounded-lg p-0 ${
                  shortcutsOpen ? 'bg-[var(--bg-hover)] text-[var(--ink-primary)]' : ''
                }`}
              >
                <Keyboard className="h-4 w-4" strokeWidth={1.6} />
              </button>
              <button
                type="button"
                onClick={() =>
                  onNotify('双击画布创建节点 · ⌘J 唤起 Agent · ⌘Z / ⇧⌘Z 撤销重做 · ⌘G 打组')
                }
                title="使用提示"
                aria-label="使用提示"
                className="vf-btn-ghost h-8 w-8 rounded-lg p-0"
              >
                <HelpCircle className="h-4 w-4" strokeWidth={1.6} />
              </button>
            </div>
          </nav>

          {/* Shortcut popover anchored right of the bottom-left rail */}
          {shortcutsOpen && (
            <div
              ref={shortcutsRef}
              className="vf-float-strong absolute bottom-3 left-[62px] z-40 w-56 rounded-xl bg-[var(--bg-surface)] p-3 text-xs"
            >
              <div className="mb-2 text-[11px] font-medium text-[var(--ink-primary)]">快捷键</div>
              <div className="space-y-1.5">
                {SHORTCUTS.map((s) => (
                  <div key={s.keys} className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[var(--ink-secondary)]">{s.desc}</span>
                    <kbd className="rounded bg-[var(--bg-btn-dark)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--ink-primary)]">
                      {s.keys}
                    </kbd>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Main viewport stage */}
          <div className="relative min-w-0 flex-1 overflow-hidden rounded-[12px] border border-[var(--line-canvas)] bg-[var(--bg-canvas)]">
            {activeWorkbench === 'stage3d' ? (
              <Stage3DWorkbench
                key={stage3dSceneId ?? 'default'}
                canvasId={activeCanvasId}
                seriesId={detail.series.id}
                episodeId={episode.id}
                sceneId={stage3dSceneId}
                frameWidth={episode.master.width} frameHeight={episode.master.height}
                initialCameraId={stageCamera}
                command={stageCommand}
                {...stageInputs}
                onPublished={id=>{runDeskAction(undefined);void onRefreshEpisodeAndCanvas().then(()=>handleFocusNode(id))}}
                onSpace={(floorId,version,script,seconds)=>openLab({mode:'space',floorId,version,script,seconds})}
                onReview={openReview}
                onArrange={snapshotId=>{
                  setSnapshotForReview(snapshotId);
                  void onRefreshEpisodeAndCanvas()
                    .then(() => setActiveWorkbench('continuity'))
                    .catch((e) => onNotify(String(e)));
                }}
                onSwitchScene={id=>{runDeskAction(undefined);setStageCamera(undefined);setStage3dSceneId(id)}}
                entities={detail.entities}
                onClose={() => setActiveWorkbench(null)}
                onNotify={onNotify}
              />
            ) : activeWorkbench === 'continuity' ? (
              <ContinuityWorkbench key={canvas.id} episode={episode} canvas={canvas}
                initialId={selectedNodeId} initialSnapshot={snapshotForReview}
                onClose={()=>setActiveWorkbench(null)} onSaved={onCanvasUpdated} onNotify={onNotify}
                onStage={(id,cam)=>{runDeskAction(undefined);if(id)setStage3dSceneId(id);setStageCamera(cam);setActiveWorkbench('stage3d')}}
                onFocus={handleFocusNode}/>
            ) : activeWorkbench === 'remake' ? (
              <RemakeWorkbench
                canvasId={activeCanvasId}
                seriesId={detail.series.id}
                episodeId={episode.id}
                onClose={() => setActiveWorkbench(null)}
                onCompiled={(addedNodes: number) => {
                  void onRefreshEpisodeAndCanvas();
                  setActiveWorkbench(null);
                  onNotify(`已将 ${addedNodes} 个镜头导入当前画布`);
                }}
                onNotify={onNotify}
              />
            ) : activeWorkbench === 'interactive' ? (
              <InteractiveWorkbench
                clips={canvas.nodes.flatMap(n => {
                  const rel = n.outputPath;
                  return rel && /\.(mp4|mov|m4v|webm)$/i.test(rel) ? [{ title: n.title, path: rel }] : [];
                })}
                seriesId={detail.series.id}
                episodeId={episode.id}
                onClose={() => setActiveWorkbench(null)}
                onNotify={onNotify}
              />
            ) : timelineState === 'expanded' ? (
              <div className="h-full w-full">
                <TimelineEditor
                  detail={detail}
                  episode={episode}
                  canvas={canvas}
                  selectedNodeId={selectedNodeId}
                  mediaProgress={mediaProgress}
                  layoutMode="expanded"
                  onToggleExpand={() => onTimelineStateChange('docked')}
                  onClose={() => onTimelineStateChange('closed')}
                  onSelectNode={setSelectedNodeId}
                  onInspectNode={(nodeId) => {
                    handleFocusNode(nodeId);
                    handleInspect(nodeId);
                  }}
                  onCanvasUpdated={onCanvasUpdated}
                  onEpisodeUpdated={onEpisodeUpdated}
                  onNotify={onNotify}
                />
              </div>
            ) : (
              <div className="flex h-full min-h-0 flex-col overflow-hidden">
                <div className="relative min-h-0 flex-1 overflow-hidden">
                  {storyboardOpen ? (
                    <StoryboardView
                      detail={detail}
                      episode={episode}
                      canvas={canvas}
                      canvasId={activeCanvasId}
                      selectedNodeId={selectedNodeId}
                      onSelectNode={setSelectedNodeId}
                      onInspectNode={handleInspect}
                      onCanvasUpdated={onCanvasUpdated}
                    />
                  ) : (
                    <CanvasWorkspace
                      detail={detail}
                      episode={episode}
                      canvas={canvas}
                      canvasId={activeCanvasId}
                      providers={providers}
                      colabSessions={colabSessions}
                      selectedNodeId={selectedNodeId}
                      focusRequest={focusRequest}
                      rightInsetPx={directorOpen && !directorDocked ? 445 : 48}
                      storyboardOpen={storyboardOpen}
                      bottomTimelineDocked={timelineState === 'docked'}
                      hideLeftDock
                      externalPanel={externalPanel}
                      onExternalPanelChange={setExternalPanel}
                      onOpenWorkbench={handleOpenWorkbenchFromCanvas}
                      onStill={showStill}
                      onStudioTask={openLab}
                      onHistoryStateChange={setHistoryState}
                      historyActionRef={historyActionRef}
                      previewsByNode={previewsByNode}
                      onInterruptNode={onInterruptNode}
                      onSelectNode={(id) => {
                        setSelectedNodeId(id);
                        if (!id && rightPanelTab === 'inspector') {
                          onRightPanelTabChange('director');
                        }
                      }}
                      onInspectNode={handleInspect}
                      onToggleStoryboard={() => setStoryboardOpen((v) => !v)}
                      onOpenTimeline={() => onTimelineStateChange('docked')}
                      onOpenLibraryTab={onOpenLibraryTab}
                      onMoveEpisode={onMoveEpisode}
                      onToggleColab={(nid, act) => void handleToggleColab(nid, act)}
                      onCanvasUpdated={onCanvasUpdated}
                      onOrdersUpdated={onOrdersUpdated}
                      onNotify={onNotify}
                    />
                  )}

                  {/* Collapsed bottom-center timeline pill */}
                  {timelineState === 'closed' && (
                    <button
                      type="button"
                      onClick={() => onTimelineStateChange('docked')}
                      className="vf-float-strong vf-tabular absolute bottom-3 left-1/2 z-20 flex -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[11px] font-medium text-[var(--ink-primary)] transition-opacity hover:opacity-90"
                    >
                      <span>
                        时间线 · {shotSummary.count} 镜 · {shotSummary.total.toFixed(1)}s
                      </span>
                      <ChevronUp className="h-3.5 w-3.5 text-[var(--ink-muted)]" />
                    </button>
                  )}
                </div>

                {/* Docked bottom timeline drawer */}
                {timelineState === 'docked' && (
                  <div className="h-[320px] shrink-0 overflow-hidden">
                    <TimelineEditor
                      detail={detail}
                      episode={episode}
                      canvas={canvas}
                      selectedNodeId={selectedNodeId}
                      mediaProgress={mediaProgress}
                      layoutMode="docked"
                      onToggleExpand={() => onTimelineStateChange('expanded')}
                      onClose={() => onTimelineStateChange('closed')}
                      onSelectNode={setSelectedNodeId}
                      onInspectNode={handleInspect}
                      onCanvasUpdated={onCanvasUpdated}
                      onEpisodeUpdated={onEpisodeUpdated}
                      onNotify={onNotify}
                    />
                  </div>
                )}
              </div>
            )}

            {/* OpenTV bottom-right Agent launcher pill when closed on canvas view */}
            {!directorOpen && !activeWorkbench && timelineState !== 'expanded' && (
              <button
                type="button"
                onClick={() => onDirectorOpenChange(true)}
                title="展开 Agent (⌘J)"
                className="absolute bottom-4 right-4 z-30 flex h-10 cursor-pointer items-center gap-2 rounded-full bg-[var(--cta-primary-bg)] px-4 text-[13px] font-medium text-[var(--cta-primary-fg)] shadow-lg transition-transform hover:scale-[1.02] active:scale-[0.98]"
                style={dockOffsetPx !== undefined ? { bottom: dockOffsetPx } : undefined}
              >
                <span
                  className="vf-agent-orb pointer-events-none h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <span className="whitespace-nowrap">展开 Agent</span>
              </button>
            )}

            {/* Floating bottom-right Agent / Inspector panel */}
            {directorOpen && !directorDocked && !activeWorkbench && timelineState !== 'expanded' && (
              <div
                className="pointer-events-none absolute inset-0 z-30 flex flex-col items-end justify-end gap-2 p-4 [&>*]:pointer-events-auto [&>aside]:min-h-0 [&>aside]:shrink"
                style={dockOffsetPx !== undefined ? { paddingBottom: dockOffsetPx } : undefined}
              >
                {selectedNode && (
                  <div className="vf-float-strong flex shrink-0 items-center gap-0.5 rounded-full p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => onRightPanelTabChange('director')}
                      className={`cursor-pointer rounded-full px-3 py-1 font-medium transition-colors ${
                        rightPanelTab === 'director'
                          ? 'bg-[var(--bg-btn-dark)] text-[var(--ink-primary)]'
                          : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      导演 AI
                    </button>
                    <button
                      type="button"
                      onClick={() => onRightPanelTabChange('inspector')}
                      className={`cursor-pointer rounded-full px-3 py-1 font-medium transition-colors ${
                        rightPanelTab === 'inspector'
                          ? 'bg-[var(--bg-btn-dark)] text-[var(--ink-primary)]'
                          : 'text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]'
                      }`}
                    >
                      节点属性
                    </button>
                  </div>
                )}

                {rightPanelTab === 'inspector' && selectedNode ? (
                  <div
                    className="flex h-[min(642px,calc(100%-36px))] min-h-0 w-[405px] max-w-full shrink flex-col overflow-hidden rounded-2xl border border-[var(--line-default)] bg-[var(--bg-surface)]"
                    style={{ boxShadow: 'var(--shadow-modal)' }}
                  >
                    <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--line-subtle)] px-3">
                      <span className="truncate text-xs font-medium text-[var(--ink-primary)]">
                        节点属性 · {selectedNode.title}
                      </span>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => setDirectorDocked(true)}
                          className="vf-btn-ghost h-7 w-7 p-0"
                          title="停靠右侧栏"
                        >
                          <PanelRight className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => onDirectorOpenChange(false)}
                          className="vf-btn-ghost h-7 w-7 p-0"
                          title="收起 (⌘J)"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="min-h-0 flex-1 overflow-hidden">
                      <NodeInspectorDrawer onStudioTask={openLab}
                        detail={detail}
                        episode={episode}
                        canvas={canvas}
                        canvasId={activeCanvasId}
                        node={selectedNode}
                        colabSessions={colabSessions}
                        embedded
                        onOpenContinuity={()=>{setSnapshotForReview(undefined);setActiveWorkbench('continuity')}}
                    onOpenStage3D={(sid) =>
                          handleOpenWorkbenchFromCanvas('stage3d', { sceneId: sid,cameraId:selectedNode.stage3d?.snapshotId?selectedNode.stage3d.cameraId:undefined })
                        }
                        onToggleColab={(nid, act) => void handleToggleColab(nid, act)}
                        onClose={() => onRightPanelTabChange('director')}
                        onRefreshSeriesDetail={onRefreshSeriesDetail}
                        onCanvasUpdated={onCanvasUpdated}
                        onOrdersUpdated={onOrdersUpdated}
                        onNotify={onNotify}
                      />
                    </div>
                  </div>
                ) : (
                  <DirectorPanel
                    onStage={(id,refs)=>handleOpenWorkbenchFromCanvas('stage3d',{sceneId:id,command:refs?'references':'perform'})}
                    onReview={openReview}
                    onSettings={onOpenSettings}
                    onStudioTask={openLab}
                    detail={detail}
                    episodeId={episode.id}
                    canvasId={activeCanvasId}
                    canvasNodes={canvas.nodes}
                    selectedNodeId={selectedNodeId}
                    embedded={false}
                    docked={false}
                    onToggleDock={() => setDirectorDocked(true)}
                    initialPrompt={initialDirectorPrompt}
                    onInitialPromptConsumed={onInitialDirectorPromptConsumed}
                    onFocusNode={handleFocusNode}
                    onCollapse={() => onDirectorOpenChange(false)}
                    onCanvasRefresh={onRefreshEpisodeAndCanvas}
                  />
                )}
              </div>
            )}
          </div>

          {/* Docked right sibling flex column */}
          {isDockedOpen && (
            <div
              className="relative -mb-2 ml-2 flex shrink-0 flex-col overflow-hidden border-l border-[var(--line-shell)] bg-[var(--bg-surface)]"
              style={{ width: rightWidth }}
            >
              <div
                onMouseDown={startRightResize}
                className="absolute bottom-4 left-0 top-4 z-10 w-1.5 cursor-col-resize bg-[var(--accent-edge)] opacity-0 transition-opacity hover:opacity-60"
                title="拖拽调整右侧栏宽度"
              />

              <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--line-subtle)] px-2.5">
                <div className="flex flex-1 gap-1 rounded-lg bg-[var(--bg-shell)] p-0.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => onRightPanelTabChange('director')}
                    className={`flex-1 cursor-pointer rounded-md py-1 font-medium transition-colors ${
                      rightPanelTab === 'director'
                        ? 'bg-[var(--bg-tab-active)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    导演 AI
                  </button>
                  <button
                    type="button"
                    onClick={() => onRightPanelTabChange('inspector')}
                    className={`flex-1 cursor-pointer rounded-md py-1 font-medium transition-colors ${
                      rightPanelTab === 'inspector'
                        ? 'bg-[var(--bg-tab-active)] text-[var(--ink-primary)]'
                        : 'text-[var(--ink-muted)] hover:text-[var(--ink-primary)]'
                    }`}
                  >
                    节点属性
                  </button>
                </div>
                <div className="flex shrink-0 items-center gap-0.5">
                  <button
                    type="button"
                    onClick={() => setDirectorDocked(false)}
                    className="vf-btn-ghost h-7 w-7 p-0"
                    title="切换为悬浮卡片"
                  >
                    <PictureInPicture2 className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDirectorOpenChange(false)}
                    className="vf-btn-ghost h-7 w-7 p-0"
                    title="收起 (⌘J)"
                  >
                    <PanelRightClose className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="min-h-0 flex-1 overflow-hidden">
                {rightPanelTab === 'director' ? (
                  <DirectorPanel
                    onStage={(id,refs)=>handleOpenWorkbenchFromCanvas('stage3d',{sceneId:id,command:refs?'references':'perform'})}
                    onReview={openReview}
                    onSettings={onOpenSettings}
                    onStudioTask={openLab}
                    detail={detail}
                    episodeId={episode.id}
                    canvasId={activeCanvasId}
                    canvasNodes={canvas.nodes}
                    selectedNodeId={selectedNodeId}
                    embedded
                    docked
                    onToggleDock={() => setDirectorDocked(false)}
                    initialPrompt={initialDirectorPrompt}
                    onInitialPromptConsumed={onInitialDirectorPromptConsumed}
                    onFocusNode={handleFocusNode}
                    onCollapse={() => onDirectorOpenChange(false)}
                    onCanvasRefresh={onRefreshEpisodeAndCanvas}
                  />
                ) : selectedNode ? (
                  <NodeInspectorDrawer onStudioTask={openLab}
                    detail={detail}
                    episode={episode}
                    canvas={canvas}
                    canvasId={activeCanvasId}
                    node={selectedNode}
                    colabSessions={colabSessions}
                    embedded
                    onOpenContinuity={()=>{setSnapshotForReview(undefined);setActiveWorkbench('continuity')}}
                    onOpenStage3D={(sid) =>
                      handleOpenWorkbenchFromCanvas('stage3d', { sceneId: sid,cameraId:selectedNode.stage3d?.snapshotId?selectedNode.stage3d.cameraId:undefined })
                    }
                    onToggleColab={(nid, act) => void handleToggleColab(nid, act)}
                    onClose={() => onRightPanelTabChange('director')}
                    onRefreshSeriesDetail={onRefreshSeriesDetail}
                    onCanvasUpdated={onCanvasUpdated}
                    onOrdersUpdated={onOrdersUpdated}
                    onNotify={onNotify}
                  />
                ) : (
                  <div className="flex h-full items-center justify-center px-6 text-center text-xs text-[var(--ink-muted)]">
                    在画布上点选一个节点，点击「高级参数」或双击节点查看完整属性。
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </ReactFlowProvider>
  );
}

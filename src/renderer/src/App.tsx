import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  BarChart3,
  Clapperboard,
  Cpu,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  LayoutGrid,
  Layers,
  Puzzle,
  Settings,
  Sparkles,
  SquarePen,
} from 'lucide-react';
import {firstMaster,type Route,type StartAspect} from '@shared/director-choice';
import { orderCanvasId } from '@shared/studio-types';
import type { AppHealth } from '@shared/ipc';
import type {
  CanvasDocument,
  ColabGpuTier,
  ColabSessionInfo,
  ComfyPreviewPayload,
  EpisodeRecord,
  FfmpegStatus,
  PoolIdleWarning,
  ProviderConfigRecord,
  QueuePausedEvent,
  SeriesDetail,
  SeriesIndexRow,
  VideoOrderRecord,
  VideoOrderStatus,
} from '@shared/studio-types';
import { CastingGalleryView, type AssetSubTab } from './components/CastingGalleryView';
import { ColabHubModal } from './components/ColabHubModal';
import {
  EpisodeWorkspace,
  type RightPanelTab,
  type TimelineState,
} from './components/EpisodeWorkspace';
import { QueuePopover } from './components/QueuePopover';
import {
  MoveEpisodeModal,
  NewEpisodeModal,
  NewSeriesModal,
  RelocateSeriesModal,
} from './components/SeriesModals';
import { StudioHome, type HomeSection } from './components/StudioHome';
import { TopTabBar, VideoFlowMark, type OpenTab } from './components/TopTabBar';
import { countOnlineCompute } from '@shared/compute-status';
import { createEpisodeFromFiles } from './import-files';
import { useTheme } from './theme';

const TABS_STORAGE_KEY = 'videoflow.ui.openTabs';
const RECENT_STORAGE_KEY = 'videoflow.ui.recentEpisodes';

const TERMINAL_ORDER_STATUSES = new Set<VideoOrderStatus>([
  'Succeeded',
  'Saved',
  'TimeoutUnknown',
  'ExpiredRuntime',
  'Failed',
  'Canceled',
]);

interface SidebarMeta {
  episodeCount: number;
  inboxCount: number;
  trashCount: number;
  folders: Array<{ seriesId: string; name: string; count: number; status: 'ok' | 'missing' }>;
}

const INITIAL_SIDEBAR_META: SidebarMeta = {
  episodeCount: 0,
  inboxCount: 0,
  trashCount: 0,
  folders: [],
};

function readStoredTabs(): OpenTab[] {
  try {
    const raw = window.localStorage.getItem(TABS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const result: OpenTab[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const t = item as Record<string, unknown>;
      if (t.kind === 'library' && typeof t.key === 'string' && typeof t.seriesId === 'string') {
        result.push({
          key: t.key,
          kind: 'library',
          seriesId: t.seriesId,
          seriesName: typeof t.seriesName === 'string' ? t.seriesName : '系列',
          initialSubTab:
            typeof t.initialSubTab === 'string' ? (t.initialSubTab as AssetSubTab) : undefined,
        });
      } else if (
        typeof t.key === 'string' &&
        typeof t.seriesId === 'string' &&
        typeof t.episodeId === 'string'
      ) {
        result.push({
          key: t.key,
          kind: 'episode',
          seriesId: t.seriesId,
          episodeId: t.episodeId,
          seriesName: typeof t.seriesName === 'string' ? t.seriesName : '系列',
          title: typeof t.title === 'string' ? t.title : t.episodeId,
          isInbox: Boolean(t.isInbox),
          canvasId: typeof t.canvasId === 'string' ? t.canvasId : undefined,
        });
      }
    }
    return result;
  } catch {
    return [];
  }
}

function readRecentEpisodes(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(RECENT_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, number>;
  } catch {
    return {};
  }
}

function deriveTitleFromPrompt(prompt: string): string {
  const firstLine = prompt
    .split(/\r?\n/)
    .map((s) => s.trim())
    .find((s) => s.length > 0);
  if (!firstLine) return '新创作';
  return firstLine.length > 18 ? `${firstLine.slice(0, 18)}…` : firstLine;
}

function LibraryTabView({
  detail,
  activeSubTab,
  onSubTabChange,
  onRefresh,
  onOpenFolderInHome,
  onExportZip,
}: {
  detail: SeriesDetail;
  activeSubTab: AssetSubTab;
  onSubTabChange: (sub: AssetSubTab) => void;
  onRefresh: () => Promise<void>;
  onOpenFolderInHome: () => void;
  onExportZip: () => void;
}) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-[var(--bg-canvas)]">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-[var(--line-subtle)] bg-[var(--bg-surface)] px-6 py-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <FolderOpen className="h-4 w-4 shrink-0 text-[var(--accent-edge)]" />
          <div className="min-w-0">
            <div className="truncate text-sm font-medium text-[var(--ink-primary)]">
              {detail.series.name} · 共享资源库
            </div>
            <div className="text-[11px] text-[var(--ink-muted)]">
              共 {detail.series.episodes.length} 集共用此文件夹的角色、声线、场景、空镜与视觉圣经
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2 text-xs">
          <button
            type="button"
            onClick={onOpenFolderInHome}
            className="vf-btn-ghost px-2.5 py-1.5 text-[11px]"
          >
            在主页查看文件夹 →
          </button>
          <button
            type="button"
            onClick={onExportZip}
            className="vf-btn-outline px-3 py-1.5 text-[11px]"
          >
            <Archive className="h-3.5 w-3.5" />
            <span>打包</span>
          </button>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <CastingGalleryView
          detail={detail}
          activeSubTab={activeSubTab}
          onSubTabChange={onSubTabChange}
          onRefresh={onRefresh}
          hideSubTabs={false}
        />
      </div>
    </div>
  );
}

export function App() {
  const { mode: themeMode, setMode: setThemeMode } = useTheme();
  const isMac = navigator.userAgent.toLowerCase().includes('mac');

  const [health, setHealth] = useState<AppHealth | null>(null);
  const [seriesList, setSeriesList] = useState<SeriesIndexRow[]>([]);
  const [activeSeriesId, setActiveSeriesId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SeriesDetail | null>(null);
  const [episode, setEpisode] = useState<EpisodeRecord | null>(null);
  const [canvas, setCanvas] = useState<CanvasDocument | null>(null);

  const [openTabs, setOpenTabs] = useState<OpenTab[]>(() => readStoredTabs());
  const [recentEpisodes, setRecentEpisodes] = useState<Record<string, number>>(() =>
    readRecentEpisodes(),
  );
  const [activeTabKey, setActiveTabKey] = useState<'home' | string>('home');
  const [homeSection, setHomeSection] = useState<HomeSection>('home');
  const [homeRefreshNonce, setHomeRefreshNonce] = useState(0);
  const [sidebarMeta, setSidebarMeta] = useState<SidebarMeta>(INITIAL_SIDEBAR_META);

  const [directorOpen, setDirectorOpen] = useState(false);
  const [rightPanelTab, setRightPanelTab] = useState<RightPanelTab>('director');
  const [timelineState, setTimelineState] = useState<TimelineState>('closed');
  const [queueOpen, setQueueOpen] = useState(false);

  const [pendingDirectorPrompt, setPendingDirectorPrompt] = useState<{
    key: string;
    prompt: string;
  } | null>(null);
  const [workbenchRequest, setWorkbenchRequest] = useState<{
    key: string;
    kind: 'stage3d' | 'remake' | 'interactive';
    nonce: number;
  } | null>(null);

  const [providers, setProviders] = useState<ProviderConfigRecord[]>([]);
  const [colabSessions, setColabSessions] = useState<ColabSessionInfo[]>([]);
  const [ffmpegStatus, setFfmpegStatus] = useState<FfmpegStatus | null>(null);
  const [orders, setOrders] = useState<VideoOrderRecord[]>([]);
  const [previewsByKey, setPreviewsByKey] = useState<Record<string, ComfyPreviewPayload>>({});
  const [pausedEvents, setPausedEvents] = useState<QueuePausedEvent[]>([]);
  const [idleWarnings, setIdleWarnings] = useState<PoolIdleWarning[]>([]);
  const [mediaProgress, setMediaProgress] = useState<{ percent: number; stage: string } | null>(
    null,
  );

  const [newSeriesOpen, setNewSeriesOpen] = useState(false);
  const [newEpModalTarget, setNewEpModalTarget] = useState<{ seriesId: string | null } | null>(
    null,
  );
  const [moveTarget, setMoveTarget] = useState<{
    seriesId: string;
    episodeId: string;
    title: string;
    isInbox: boolean;
  } | null>(null);
  const [colabOpen, setColabOpen] = useState(false);
  const [webLaunch, setWebLaunch] = useState(0);
  useEffect(() => {
    const take = async () => {
      if (await window.videoflow.takeWebLaunch?.()) {
        setWebLaunch(n => n + 1);
        setColabOpen(true);
      }
    };
    const stop = window.videoflow.onWebLaunch?.(take);
    void take();
    return stop;
  }, []);
  const [relocateTarget, setRelocateTarget] = useState<SeriesIndexRow | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const tabLoadSeqRef = useRef(0);
  const openTabsRef = useRef(openTabs);
  useEffect(() => {
    openTabsRef.current = openTabs;
  }, [openTabs]);

  const activeTab =
    activeTabKey === 'home' ? null : (openTabs.find((t) => t.key === activeTabKey) ?? null);
  const activeEpisodeTab = activeTab?.kind === 'episode' ? activeTab : null;
  const activeEpisodeId = activeEpisodeTab?.episodeId ?? null;
  const activeCanvasId = activeEpisodeTab?.canvasId ?? 'main';
  const activeView = useRef({ tabKey: activeTabKey, canvasId: activeCanvasId });
  activeView.current = { tabKey: activeTabKey, canvasId: activeCanvasId };
  const folders = useMemo(
    () =>
      seriesList
        .filter((r) => !r.isInbox && r.status === 'ok')
        .map((r) => ({ seriesId: r.seriesId, name: r.name })),
    [seriesList],
  );

  useEffect(() => {
    try {
      window.localStorage.setItem(TABS_STORAGE_KEY, JSON.stringify(openTabs));
    } catch {
      // ignore storage errors
    }
  }, [openTabs]);

  useEffect(() => {
    try {
      window.localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(recentEpisodes));
    } catch {
      // ignore storage errors
    }
  }, [recentEpisodes]);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast((curr) => (curr === msg ? null : curr)), 4000);
  }, []);

  const refreshGlobals = useCallback(async () => {
    const [h, list, provs, ff] = await Promise.all([
      window.videoflow.getHealth(),
      window.videoflow.listSeries(),
      window.videoflow.listProviders(),
      window.videoflow.getFfmpegStatus(),
    ]);
    setHealth(h);
    setSeriesList(list);
    setProviders(provs);
    setFfmpegStatus(ff);
    return list;
  }, []);

  // The CLI may request an interactive Google login. Only query it from the compute hub.
  const refreshColabSessions = useCallback(async () => {
    const sessions = await window.videoflow.colabListSessions();
    setColabSessions(sessions);
  }, []);
  // Opening the hub also serves local batch export. Listing sessions is an
  // explicit CLI operation, so an offline user never hits a Google sign-in.

  const loadSeries = useCallback(
    async (seriesId: string, navigateToFolder = false) => {
      try {
        const d = await window.videoflow.getSeriesDetail(seriesId);
        setActiveSeriesId(seriesId);
        setDetail(d);
        if (navigateToFolder) {
          setHomeSection(d.index.isInbox ? 'inbox' : 'folder');
        }
        return d;
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [showToast],
  );

  const refreshSeriesDetail = useCallback(async () => {
    if (!activeSeriesId) return;
    const d = await window.videoflow.getSeriesDetail(activeSeriesId);
    setDetail(d);
    setHomeRefreshNonce((n) => n + 1);
  }, [activeSeriesId]);

  const refreshEpisodeAndCanvas = useCallback(async () => {
    const seq = ++tabLoadSeqRef.current;
    if (!activeTab) {
      setEpisode(null);
      setCanvas(null);
      return;
    }
    if (activeTab.kind === 'library') {
      try {
        const d = await window.videoflow.getSeriesDetail(activeTab.seriesId);
        if (seq !== tabLoadSeqRef.current) return;
        setActiveSeriesId(d.series.id);
        setDetail(d);
        setEpisode(null);
        setCanvas(null);
      } catch {
        if (seq !== tabLoadSeqRef.current) return;
        setOpenTabs((prev) => prev.filter((t) => t.key !== activeTab.key));
        setActiveTabKey('home');
      }
      return;
    }
    try {
      const [d, ep, c] = await Promise.all([
        detail?.series.id === activeTab.seriesId
          ? Promise.resolve(detail)
          : window.videoflow.getSeriesDetail(activeTab.seriesId),
        window.videoflow.getEpisode(activeTab.seriesId, activeTab.episodeId),
        window.videoflow.getCanvas(activeTab.seriesId, activeTab.episodeId, activeTab.canvasId),
      ]);
      if (seq !== tabLoadSeqRef.current) return;
      if (d) {
        setActiveSeriesId(d.series.id);
        setDetail(d);
      }
      setEpisode(ep);
      setCanvas(c);
    } catch (err) {
      if (seq !== tabLoadSeqRef.current) return;
      // A remembered tab may point at a page deleted while this window was closed.
      const ep = await window.videoflow.getEpisode(activeTab.seriesId, activeTab.episodeId).catch(() => null);
      if (seq !== tabLoadSeqRef.current) return;
      const pages = ep?.canvases ?? [];
      const current = activeTab.canvasId ?? 'main';
      const fallback = pages.some(page => page.id === 'main') ? 'main' : pages[0]?.id ?? 'main';
      if (ep && current !== fallback && !pages.some(page => page.id === current)) {
        setOpenTabs(tabs => tabs.map(tab => tab.key === activeTab.key ? { ...tab, canvasId: fallback } : tab));
        showToast('上次打开的画布已不存在，已切换到可用画布');
        return;
      }
      showToast(err instanceof Error ? err.message : '单集打开失败');
      setOpenTabs((prev) => prev.filter((t) => t.key !== activeTab.key));
      setActiveTabKey('home');
      setEpisode(null);
      setCanvas(null);
    }
  }, [activeTab, detail, showToast]);

  // Restored tabs know their series before the folder detail finishes loading.
  // Ignore delayed responses when moving between tabs.
  const orderSeriesId = activeTab?.seriesId ?? (homeSection === 'folder' ? activeSeriesId : null);
  const orderScope = JSON.stringify([orderSeriesId, activeEpisodeId]);
  const orderScopeRef = useRef(orderScope);
  orderScopeRef.current = orderScope;
  const orderRequest = useRef(0);
  const refreshOrders = useCallback(async () => {
    if (orderScopeRef.current !== orderScope) return;
    const seq = ++orderRequest.current;
    const list = await window.videoflow.listOrders({
      seriesId: orderSeriesId ?? undefined,
      episodeId: activeEpisodeId ?? undefined,
      limit: 100,
    });
    if (orderScopeRef.current === orderScope && seq === orderRequest.current) setOrders(list);
  }, [orderScope, orderSeriesId, activeEpisodeId]);

  useEffect(() => {
    setOrders([]);
    void refreshOrders().catch(err => showToast(String(err)));
  }, [refreshOrders, showToast]);

  useEffect(() => {
    void refreshGlobals();
  }, [refreshGlobals]);

  const refreshEpisodeAndCanvasRef = useRef(refreshEpisodeAndCanvas);
  useEffect(() => {
    refreshEpisodeAndCanvasRef.current = refreshEpisodeAndCanvas;
  }, [refreshEpisodeAndCanvas]);

  const activeTabKeyDep = activeTab?.key;
  const activeTabIsEpisode = activeTab?.kind === 'episode';
  useEffect(() => {
    if (!activeTabKeyDep) return;
    void refreshEpisodeAndCanvasRef.current();
  }, [activeTabKeyDep, activeTabIsEpisode, activeCanvasId]);

  const handleCloseTab = useCallback(
    (key: string) => {
      const prev = openTabsRef.current;
      const idx = prev.findIndex((t) => t.key === key);
      if (idx < 0) return;
      const next = prev.filter((t) => t.key !== key);
      openTabsRef.current = next;
      setOpenTabs(next);
      if (activeTabKey === key) {
        if (next.length === 0) {
          setActiveTabKey('home');
        } else {
          const fallback = next[Math.min(idx, next.length - 1)];
          setActiveTabKey(fallback.key);
        }
      }
    },
    [activeTabKey],
  );

  // Global keyboard shortcuts: Cmd+J toggles Agent panel, Cmd+W closes active tab
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j' && activeEpisodeTab) {
        e.preventDefault();
        setDirectorOpen((v) => !v);
      } else if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'w' &&
        activeTabKey !== 'home'
      ) {
        e.preventDefault();
        handleCloseTab(activeTabKey);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeEpisodeTab, activeTabKey, handleCloseTab]);

  // Global push event subscriptions
  useEffect(() => {
    const offOrd = window.videoflow.onOrdersUpdated((ord) => {
      if (TERMINAL_ORDER_STATUSES.has(ord.status)) {
        const pk = `${ord.seriesId}:${ord.episodeId}:${orderCanvasId(ord)}:${ord.nodeId}`;
        setPreviewsByKey((prev) => {
          if (!(pk in prev)) return prev;
          const next = { ...prev };
          delete next[pk];
          return next;
        });
      }
      if ((orderSeriesId && ord.seriesId !== orderSeriesId) ||
          (activeEpisodeId && ord.episodeId !== activeEpisodeId)) return;
      setOrders((prev) => {
        const idx = prev.findIndex((o) => o.orderId === ord.orderId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = ord;
          return next;
        }
        return [ord, ...prev];
      });
      if (ord.seriesId === activeTab?.seriesId && ord.episodeId === activeEpisodeId && orderCanvasId(ord) === activeCanvasId) {
        void refreshEpisodeAndCanvas();
      }
    });
    const offPreview = window.videoflow.onComfyPreview((payload) => {
      const pk = `${payload.seriesId}:${payload.episodeId}:${payload.canvasId ?? 'main'}:${payload.nodeId}`;
      setPreviewsByKey((prev) => {
        const existing = prev[pk];
        return {
          ...prev,
          [pk]: {
            ...existing,
            ...payload,
            previewDataUrl: payload.previewDataUrl ?? existing?.previewDataUrl,
          },
        };
      });
    });
    const offPause = window.videoflow.onQueuePaused((ev) => {
      setPausedEvents((prev) => [...prev.filter((x) => x.providerId !== ev.providerId), ev]);
    });
    const offIdle = window.videoflow.onPoolIdle((ev) => {
      setIdleWarnings((prev) => [...prev.filter((x) => x.endpointId !== ev.endpointId), ev]);
    });
    const offProg = window.videoflow.onMediaProgress((ev) => {
      setMediaProgress(ev.percent >= 100 ? null : ev);
    });
    const offColab = window.videoflow.onColabSessionUpdated((info) => {
      setColabSessions((prev) => {
        const idx = prev.findIndex((s) => s.name === info.name);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = info;
          return next;
        }
        return [...prev, info];
      });
    });
    const offCanvas = window.videoflow.onCanvasUpdated((ev) => {
      if (ev.kind === 'entities') {
        setHomeRefreshNonce((n) => n + 1);
        if (activeTab?.kind === 'library' && activeTab.seriesId === ev.seriesId) {
          void refreshSeriesDetail();
        }
      }
    });
    return () => {
      offOrd();
      offPreview();
      offPause();
      offIdle();
      offProg();
      offColab();
      offCanvas();
    };
  }, [orderSeriesId, activeEpisodeId, activeCanvasId, activeTab, refreshEpisodeAndCanvas, refreshSeriesDetail]);

  const openEpisodeTab = useCallback(
    (seriesId: string, seriesName: string, episodeId: string, title: string, isInbox = false) => {
      const key = `${seriesId}:${episodeId}`;
      setRecentEpisodes((prev) => ({ ...prev, [key]: Date.now() }));
      setOpenTabs((prev) => {
        if (prev.some((t) => t.key === key)) return prev;
        return [...prev, { key, kind: 'episode', seriesId, episodeId, seriesName, title, isInbox }];
      });
      setActiveTabKey(key);
    },
    [],
  );

  const openLibraryTab = useCallback(
    (seriesId: string, seriesName: string, initialSubTab: AssetSubTab = 'entities') => {
      const key = `lib:${seriesId}`;
      setOpenTabs((prev) => {
        const existing = prev.find((t) => t.key === key);
        if (existing) {
          return prev.map((t) =>
            t.key === key && t.kind === 'library' ? { ...t, seriesName, initialSubTab } : t,
          );
        }
        return [...prev, { key, kind: 'library', seriesId, seriesName, initialSubTab }];
      });
      setActiveTabKey(key);
    },
    [],
  );

  const handleSelectCanvas = useCallback(
    (nextCanvasId: string) => {
      if (!activeEpisodeTab) return;
      const targetKey = activeEpisodeTab.key;
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.key === targetKey && t.kind === 'episode' ? { ...t, canvasId: nextCanvasId } : t,
        ),
      );
    },
    [activeEpisodeTab],
  );

  const handleInterruptNode = useCallback(
    (nodeId: string) => {
      if (!activeEpisodeTab) return;
      const { seriesId, episodeId } = activeEpisodeTab;
      const activeOrder = orders.find(
        (o) =>
          o.seriesId === seriesId &&
          o.episodeId === episodeId &&
          orderCanvasId(o) === activeCanvasId &&
          o.nodeId === nodeId &&
          !TERMINAL_ORDER_STATUSES.has(o.status),
      );
      void (async () => {
        try {
          if (!activeOrder) {
            showToast('未找到正在运行的订单');
            return;
          }
          const result = await window.videoflow.cancelOrder(activeOrder.orderId, true);
          const pk = `${seriesId}:${episodeId}:${activeCanvasId}:${nodeId}`;
          setPreviewsByKey((prev) => {
            if (!(pk in prev)) return prev;
            const next = { ...prev };
            delete next[pk];
            return next;
          });
          await refreshOrders();
          showToast(result?.errorMessage || '已取消当前订单');
        } catch (err) {
          showToast(err instanceof Error ? err.message : String(err));
        }
      })();
    },
    [activeEpisodeTab, activeCanvasId, orders, refreshOrders, showToast],
  );

  const handleCreateEpisode = async (title: string, targetSeriesId: string | null) => {
    let destSeriesId = targetSeriesId;
    let destSeriesName: string;
    let isInbox = false;
    if (!destSeriesId) {
      const inbox = await window.videoflow.ensureInboxSeries();
      destSeriesId = inbox.series.id;
      destSeriesName = '未归类';
      isInbox = true;
    } else {
      const row = seriesList.find((r) => r.seriesId === destSeriesId);
      destSeriesName = row?.name ?? (detail?.series.id === destSeriesId ? detail.series.name : '系列');
    }
    const res = await window.videoflow.createEpisode(destSeriesId, title);
    await refreshGlobals();
    setHomeRefreshNonce((n) => n + 1);
    if (activeSeriesId === destSeriesId) {
      const d = await window.videoflow.getSeriesDetail(destSeriesId);
      setDetail(d);
    }
    setEpisode(res.episode);
    setCanvas(res.canvas);
    openEpisodeTab(destSeriesId, destSeriesName, res.episode.id, res.episode.title, isInbox);
  };

  const importLocalFiles = async (files: File[], storyboard = false,route?:Route) => {
    if (!files.length) return;
    try {
      const { episode: ep, count } = await createEpisodeFromFiles(files);
      await refreshGlobals();
      setHomeRefreshNonce(n => n + 1);
      if (storyboard) {
        if(route)await window.videoflow.createDirectorThread({seriesId:ep.seriesId,episodeId:ep.id,title:'剧本分镜',...route});
        setPendingDirectorPrompt({
          key: `${ep.seriesId}:${ep.id}`,
          prompt: '/storyboard-breakdown 读取当前画布的剧本节点并生成分镜。',
        });
        setRightPanelTab('director');
      }
      setDirectorOpen(storyboard);
      setTimelineState('closed');
      openEpisodeTab(ep.seriesId, '未归类', ep.id, ep.title, true);
      showToast(`已导入 ${count} 个文件`);
    } catch (error) {
      showToast(error instanceof Error ? error.message : String(error));
    }
  };

  const handleStartFromPrompt = useCallback(
    async (prompt: string,route?:Route,script?:boolean,aspect?:StartAspect) => {
      try {
        const trimmed = prompt.trim();
        const inbox = await window.videoflow.ensureInboxSeries();
        const title = deriveTitleFromPrompt(trimmed);
        const res = await window.videoflow.createEpisode(inbox.series.id, title);
        const master=firstMaster(trimmed,aspect);
        if(master)res.episode=await window.videoflow.updateEpisodeMaster(inbox.series.id,res.episode.id,master);
        await refreshGlobals();
        setHomeRefreshNonce((n) => n + 1);
        setActiveSeriesId(inbox.series.id);
        setDetail(inbox);
        setEpisode(res.episode);
        setCanvas(res.canvas);
        const key = `${inbox.series.id}:${res.episode.id}`;
        if (trimmed) {
          if(route)await window.videoflow.createDirectorThread({seriesId:inbox.series.id,episodeId:res.episode.id,title:script?'剧本创作':'导演对话',...route});
          setPendingDirectorPrompt({ key, prompt: script?'/编剧 '+trimmed:trimmed });
        }
        setRightPanelTab('director');
        setDirectorOpen(true);
        openEpisodeTab(inbox.series.id, '未归类', res.episode.id, res.episode.title, true);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [refreshGlobals, openEpisodeTab, showToast],
  );

  const handleApplyTemplateToNewEpisode = useCallback(
    async (templateId: string) => {
      try {
        const templates = await window.videoflow.listWorkflowTemplates(activeSeriesId);
        const tpl = templates.find(t => t.id === templateId);
        if (!tpl) throw new Error('找不到模板，请重新选择');
        const destination = !tpl.builtIn && activeSeriesId
          ? await window.videoflow.getSeriesDetail(activeSeriesId)
          : await window.videoflow.ensureInboxSeries();
        const sid = destination.series.id;
        const epTitle = tpl.name || '模板项目';
        const created = await window.videoflow.createEpisode(sid, epTitle);
        if (tpl.aspectRatio) {
          const [width, height] = tpl.aspectRatio === '9:16' ? [1080, 1920]
            : tpl.aspectRatio === '1:1' ? [1080, 1080] : [1920, 1080];
          await window.videoflow.updateEpisodeMaster(sid, created.episode.id, { width, height });
        }
        const applied = await window.videoflow.applyWorkflowTemplate(sid, created.episode.id, templateId);
        await refreshGlobals();
        setHomeRefreshNonce(n => n + 1);
        setActiveSeriesId(sid);
        setDetail(await window.videoflow.getSeriesDetail(sid));
        setEpisode(applied.episode);
        setCanvas(applied.canvas);
        openEpisodeTab(sid, destination.series.name, applied.episode.id, applied.episode.title, Boolean(destination.index.isInbox));
        showToast(`已基于模板创建「${epTitle}」`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSeriesId, refreshGlobals, openEpisodeTab, showToast],
  );

  const handleOpenEpisodeWorkbench = useCallback(
    (
      seriesId: string,
      seriesName: string,
      episodeId: string,
      title: string,
      wb: 'remake' | 'interactive' | 'stage3d',
      isInbox = false,
    ) => {
      const key = `${seriesId}:${episodeId}`;
      setWorkbenchRequest({ key, kind: wb, nonce: Date.now() });
      openEpisodeTab(seriesId, seriesName, episodeId, title, isInbox);
    },
    [openEpisodeTab],
  );

  const handleTrashEpisode = useCallback(
    async (seriesId: string, episodeId: string, title: string) => {
      try {
        await window.videoflow.trashEpisode(seriesId, episodeId);
        handleCloseTab(`${seriesId}:${episodeId}`);
        await refreshGlobals();
        if (activeSeriesId === seriesId) {
          const d = await window.videoflow.getSeriesDetail(seriesId).catch(() => null);
          if (d) setDetail(d);
        }
        setHomeRefreshNonce((n) => n + 1);
        showToast(`已移入回收站：${title}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSeriesId, handleCloseTab, refreshGlobals, showToast],
  );

  const handleRestoreEpisode = useCallback(
    async (seriesId: string, episodeId: string) => {
      try {
        const ep = await window.videoflow.restoreEpisode(seriesId, episodeId);
        await refreshGlobals();
        if (activeSeriesId === seriesId) {
          const d = await window.videoflow.getSeriesDetail(seriesId).catch(() => null);
          if (d) setDetail(d);
        }
        setHomeRefreshNonce((n) => n + 1);
        showToast(`已恢复分集：${ep.title}`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activeSeriesId, refreshGlobals, showToast],
  );

  const handlePurgeEpisode = useCallback(
    async (seriesId: string, episodeId: string) => {
      try {
        if (!window.confirm('永久删除回收站中的这集作品及其媒体？此操作无法撤销。')) return;
        await window.videoflow.purgeTrashedEpisode(seriesId, episodeId);
        handleCloseTab(`${seriesId}:${episodeId}`);
        await refreshGlobals();
        setHomeRefreshNonce((n) => n + 1);
        showToast('已彻底删除分集');
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [handleCloseTab, refreshGlobals, showToast],
  );

  const handleMoveEpisode = useCallback(
    async (fromSeriesId: string, episodeId: string, toSeriesId: string | null) => {
      let destId = toSeriesId;
      let destName = '未归类';
      let destIsInbox = false;
      if (!destId) {
        const inbox = await window.videoflow.ensureInboxSeries();
        destId = inbox.series.id;
        destName = '未归类';
        destIsInbox = true;
      } else {
        const row = seriesList.find((r) => r.seriesId === destId);
        destName = row?.name ?? (detail?.series.id === destId ? detail.series.name : '系列');
      }
      if (fromSeriesId === destId) return;

      const res = await window.videoflow.moveEpisode({
        fromSeriesId,
        episodeId,
        toSeriesId: destId,
      });

      const oldKey = `${fromSeriesId}:${episodeId}`;
      const newKey = `${destId}:${episodeId}`;
      setOpenTabs((prev) =>
        prev.map((t) =>
          t.key === oldKey && t.kind === 'episode'
            ? {
                ...t,
                key: newKey,
                seriesId: destId,
                seriesName: destName,
                isInbox: destIsInbox,
              }
            : t,
        ),
      );
      if (activeTabKey === oldKey) {
        setActiveTabKey(newKey);
        setActiveSeriesId(destId);
      }
      setRecentEpisodes((prev) => {
        if (!(oldKey in prev)) return prev;
        const next = { ...prev };
        next[newKey] = next[oldKey];
        delete next[oldKey];
        return next;
      });

      await refreshGlobals();
      setHomeRefreshNonce((n) => n + 1);
      if (activeSeriesId === fromSeriesId || activeSeriesId === destId) {
        const nextDetail = await window.videoflow.getSeriesDetail(
          activeTabKey === oldKey ? destId : activeSeriesId,
        );
        setDetail(nextDetail);
      }
      if (activeTabKey === oldKey) {
        const [ep, c] = await Promise.all([
          window.videoflow.getEpisode(destId, episodeId),
          window.videoflow.getCanvas(destId, episodeId, activeEpisodeTab?.canvasId),
        ]);
        setEpisode(ep);
        setCanvas(c);
        const list = await window.videoflow.listOrders({ seriesId: destId, episodeId, limit: 100 });
        setOrders(list);
      }

      showToast(
        `已移入「${destName}」${
          res.copiedLibraryFiles > 0 ? `（同步拷贝 ${res.copiedLibraryFiles} 项共享引用）` : ''
        }`,
      );
    },
    [
      activeEpisodeTab?.canvasId,
      activeSeriesId,
      activeTabKey,
      detail,
      refreshGlobals,
      seriesList,
      showToast,
    ],
  );

  const handleLinkSeries = async () => {
    const dir = await window.videoflow.openDirectory('选择已有的 VideoFlow 系列目录');
    if (!dir) return;
    try {
      const d = await window.videoflow.linkSeries(dir);
      await refreshGlobals();
      setHomeRefreshNonce((n) => n + 1);
      setActiveSeriesId(d.series.id);
      setDetail(d);
      setHomeSection(d.index.isInbox ? 'inbox' : 'folder');
      showToast(`已关联文件夹「${d.series.name}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleExportZip = async () => {
    if (!detail) return;
    const dest = await window.videoflow.saveFile({
      title: '打包导出系列 ZIP',
      defaultPath: `${detail.series.slug}.zip`,
      filters: [{ name: 'ZIP', extensions: ['zip'] }],
    });
    if (!dest) return;
    const res = await window.videoflow.exportSeriesZip(detail.series.id, dest);
    showToast(`已打包 ${res.fileCount} 个文件 (${(res.sizeBytes / 1024 / 1024).toFixed(1)} MB)`);
  };

  const handleImportOpenTv = async () => {
    if (!activeSeriesId || !detail) return;
    const dir = await window.videoflow.openDirectory('选择 OpenTV 项目目录');
    if (!dir) return;
    try {
      const res = await window.videoflow.importOpenTv(activeSeriesId, dir);
      await refreshSeriesDetail();
      await refreshGlobals();
      showToast(`已导入 ${res.importedNodes} 个节点（复制 ${res.copiedAssets} 项资产）`);
      openEpisodeTab(
        activeSeriesId,
        detail.series.name,
        res.episode.id,
        res.episode.title,
        Boolean(detail.index.isInbox),
      );
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    }
  };

  const handleInsertColabPluginNode = useCallback(
    async (opts: {
      name: string;
      gpu: ColabGpuTier;
      highMem: boolean;
      mode: 'shared_comfy' | 'script';
    }) => {
      if (!activeEpisodeTab || !canvas) return;
      try {
        const res = await window.videoflow.mutateCanvas(
          activeEpisodeTab.seriesId,
          activeEpisodeTab.episodeId,
          canvas.revision,
          [
            {
              type: 'addNode',
              node: {
                kind: 'ColabPlugin',
                title: `Colab · ${opts.name}`,
                plugin: {
                  mode: opts.mode,
                  sessionName: opts.name,
                  gpu: opts.gpu,
                  highMem: opts.highMem,
                  remotePort: 8188,
                  remoteOutDir: '/content/vf_out',
                  keepRuntime: true,
                },
              },
            },
          ],
          activeEpisodeTab.canvasId,
        );
        setEpisode(res.episode);
        setCanvas(res.canvas);
        showToast(`已在画布插入 Colab 插件节点「${opts.name}」`);
      } catch (err) {
        showToast(err instanceof Error ? err.message : String(err));
      }
    },
    [activeEpisodeTab, canvas, showToast],
  );

  const refreshAllVoid = useCallback(async () => {
    await refreshGlobals();
    setHomeRefreshNonce((n) => n + 1);
  }, [refreshGlobals]);

  const handleConsumeDirectorPrompt = useCallback(() => {
    setPendingDirectorPrompt(null);
  }, []);

  const handleConsumeWorkbenchRequest = useCallback(() => {
    setWorkbenchRequest(null);
  }, []);

  const handleOpenSettingsFromWorkspace = useCallback(() => {
    setHomeSection('settings');
    setActiveTabKey('home');
  }, []);

  const colabOnlineCount = countOnlineCompute(colabSessions, providers);

  const activeOrderCount = orders.filter(
    (o) => o.status === 'Prepared' || o.status === 'Submitted' || o.status === 'Polling' || o.status === 'Succeeded',
  ).length;

  const activePreviewsByNode = useMemo(() => {
    if (!activeEpisodeTab) return undefined;
    const prefix = `${activeEpisodeTab.seriesId}:${activeEpisodeTab.episodeId}:${activeEpisodeTab.canvasId ?? 'main'}:`;
    let matched = false;
    const out: Record<string, ComfyPreviewPayload> = {};
    for (const [k, v] of Object.entries(previewsByKey)) {
      if (k.startsWith(prefix)) {
        out[v.nodeId] = v;
        matched = true;
      }
    }
    return matched ? out : undefined;
  }, [activeEpisodeTab, previewsByKey]);

  const isHomeActive = activeTabKey === 'home';
  const isEpisodeReady = Boolean(
    activeEpisodeTab &&
      detail &&
      episode &&
      canvas &&
      detail.series.id === activeEpisodeTab.seriesId &&
      episode.id === activeEpisodeTab.episodeId &&
      canvas.id === activeCanvasId &&
      canvas.episodeId === episode.id &&
      canvas.seriesId === detail.series.id,
  );
  const isLibraryReady = Boolean(
    activeTab?.kind === 'library' && detail && detail.series.id === activeTab.seriesId,
  );

  const sharedTabBarProps = {
    openTabs,
    activeTabKey,
    activeSeriesDetail: detail,
    colabOnlineCount,
    queueBadgeCount: activeOrderCount,
    queueHasError: pausedEvents.length > 0 || idleWarnings.length > 0 || orders.some(o => o.status === 'TimeoutUnknown'),
    themeMode,
    onSelectHome: () => setActiveTabKey('home'),
    onSelectTab: (key: string) => setActiveTabKey(key),
    onCloseTab: handleCloseTab,
    onOpenEpisodeFromPicker: openEpisodeTab,
    onOpenLibraryFromPicker: openLibraryTab,
    onCreateEpisodeShortcut: (sid: string | null) => setNewEpModalTarget({ seriesId: sid }),
    onCreateStandaloneEpisode: () => setNewEpModalTarget({ seriesId: null }),
    onCreateFolderShortcut: () => setNewSeriesOpen(true),
    onOpenColabHub: () => setColabOpen(true),
    onToggleQueue: () => setQueueOpen((v) => !v),
    onThemeChange: setThemeMode,
  };

  const renderSidebarNavItem = (
    section: HomeSection,
    label: string,
    Icon: typeof SquarePen,
    badge?: number,
    isActiveOverride?: boolean,
  ) => {
    const active = isActiveOverride ?? homeSection === section;
    return (
      <button
        key={section}
        type="button"
        onClick={() => setHomeSection(section)}
        className={`flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-[13px] transition-colors ${
          active
            ? 'bg-[var(--bg-btn-dark)] font-medium text-[var(--ink-primary)]'
            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
        }`}
      >
        <span className="flex min-w-0 items-center gap-2.5">
          <Icon className="h-4 w-4 shrink-0" strokeWidth={1.7} />
          <span className="truncate">{label}</span>
        </span>
        {typeof badge === 'number' && badge > 0 && (
          <span className="vf-tabular shrink-0 text-[11px] text-[var(--ink-muted)]">{badge}</span>
        )}
      </button>
    );
  };

  return (
    <div className="relative flex h-full w-full overflow-hidden bg-[var(--bg-shell)]">
      {isHomeActive ? (
        <>
          {/* OpenTV full-height 212px Home sidebar from y=0 */}
          <aside className="flex w-[212px] shrink-0 flex-col justify-between border-r border-[var(--line-shell)] bg-[var(--bg-shell)]">
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <div
                className={`titlebar-drag flex h-[46px] shrink-0 items-center gap-2 pr-3 ${
                  isMac ? 'pl-20' : 'pl-3.5'
                }`}
              >
                <VideoFlowMark size={20} />
                <span className="truncate text-[13px] font-semibold tracking-tight text-[var(--ink-primary)]">
                  VideoFlow
                </span>
              </div>

              <nav aria-label="主导航" className="min-h-0 flex-1 overflow-y-auto px-2.5 pt-1">
                <div className="space-y-0.5 text-[13px]">
                  {renderSidebarNavItem('home', '创作', SquarePen)}
                  {renderSidebarNavItem('remake', '短剧改编', Clapperboard)}
                  {renderSidebarNavItem('interactive', '互动影游', GitBranch)}
                  {renderSidebarNavItem(
                    'projects',
                    '项目',
                    LayoutGrid,
                    sidebarMeta.episodeCount,
                    homeSection === 'projects' ||
                      homeSection === 'inbox' ||
                      homeSection === 'folder',
                  )}
                  {renderSidebarNavItem('assets', '资产', ImageIcon)}
                  {renderSidebarNavItem('plugins', '插件扩展', Puzzle)}
                </div>

                <div className="mb-1 mt-4 px-2.5 text-[11px] text-[var(--ink-muted)]">资源</div>
                <div className="space-y-0.5 text-[13px]">
                  {renderSidebarNavItem('templates', '模板库', Sparkles)}
                  {renderSidebarNavItem('skills', '技能广场', Layers)}
                </div>
              </nav>
            </div>

            <div className="shrink-0 space-y-0.5 border-t border-[var(--line-shell)] px-2.5 pb-3 pt-2 text-[13px]">
              <button
                type="button"
                onClick={() => setColabOpen(true)}
                className="flex h-9 w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 text-[13px] text-[var(--ink-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]"
              >
                <span className="flex min-w-0 items-center gap-2.5">
                  <Cpu className="h-4 w-4 shrink-0" strokeWidth={1.7} />
                  <span className="truncate">Colab 算力</span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      colabOnlineCount > 0 ? 'bg-[var(--ok)]' : 'bg-[var(--ink-muted)]'
                    }`}
                  />
                  {colabOnlineCount > 0 && (
                    <span className="vf-tabular font-mono text-[11px] text-[var(--ok)]">
                      {colabOnlineCount}
                    </span>
                  )}
                </span>
              </button>
              {renderSidebarNavItem('usage', '用量账本', BarChart3)}
              {renderSidebarNavItem('settings', '设置', Settings)}
            </div>
          </aside>

          {/* Right side: embedded TopTabBar + StudioHome */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-shell)]">
            <TopTabBar {...sharedTabBarProps} embeddedInHome />
            <div className="min-h-0 flex-1 overflow-hidden">
              <StudioHome
                hideSidebar
                onSidebarMeta={setSidebarMeta}
                health={health}
                seriesList={seriesList}
                activeSeriesId={activeSeriesId}
                detail={detail}
                providers={providers}
                ffmpegStatus={ffmpegStatus}
                themeMode={themeMode}
                section={homeSection}
                refreshNonce={homeRefreshNonce}
                recentEpisodes={recentEpisodes}
                onSectionChange={setHomeSection}
                onThemeChange={setThemeMode}
                onSelectFolder={(sid) => void loadSeries(sid, true)}
                onOpenEpisode={(sid, sname, epId, title, isInbox) =>
                  openEpisodeTab(sid, sname, epId, title, isInbox)
                }
                onOpenLibraryTab={openLibraryTab}
                onOpenNewEpisode={(sid) => setNewEpModalTarget({ seriesId: sid })}
                onOpenMoveEpisode={(payload) => setMoveTarget(payload)}
                onMoveEpisode={(fromSid, epId, toSid) =>
                  void handleMoveEpisode(fromSid, epId, toSid).catch(error => showToast(String(error)))
                }
                onStartFromPrompt={(p,route,script,aspect) => void handleStartFromPrompt(p,route,script,aspect)}
                onOpenEpisodeWorkbench={handleOpenEpisodeWorkbench}
                onApplyTemplateToNewEpisode={(tplId: string) =>
                  void handleApplyTemplateToNewEpisode(tplId)
                }
                onTrashEpisode={(sid: string, epId: string, title: string) =>
                  void handleTrashEpisode(sid, epId, title)
                }
                onRestoreEpisode={(sid: string, epId: string) =>
                  void handleRestoreEpisode(sid, epId)
                }
                onPurgeEpisode={(sid: string, epId: string) => void handlePurgeEpisode(sid, epId)}
                onOpenNewSeries={() => setNewSeriesOpen(true)}
                onLinkSeries={() => void handleLinkSeries()}
                onImportFiles={(files, storyboard,route) => void importLocalFiles(files, storyboard,route)}
                onRelocateSeries={setRelocateTarget}
                onExportZip={() => void handleExportZip().catch(err => showToast(String(err)))}
                onImportOpenTv={() => void handleImportOpenTv()}
                colabSessions={colabSessions}
                onOpenColabHub={() => setColabOpen(true)}
                onRefreshSeriesDetail={refreshSeriesDetail}
                onRefreshAll={refreshAllVoid}
              />
            </div>
          </div>
        </>
      ) : (
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-[var(--bg-shell)]">
          <TopTabBar {...sharedTabBarProps} embeddedInHome={false} />
          <div className="min-h-0 flex-1 overflow-hidden">
            {isEpisodeReady && activeEpisodeTab && detail && episode && canvas ? (
              <EpisodeWorkspace
                key={activeEpisodeTab.key}
                detail={detail}
                episode={episode}
                canvas={canvas}
                canvasId={activeCanvasId}
                providers={providers}
                colabSessions={colabSessions}
                mediaProgress={mediaProgress}
                previewsByNode={activePreviewsByNode}
                queueBadgeCount={activeOrderCount}
                directorOpen={directorOpen}
                rightPanelTab={rightPanelTab}
                timelineState={timelineState}
                initialWorkbench={
                  workbenchRequest?.key === activeEpisodeTab.key ? workbenchRequest : null
                }
                onWorkbenchRequestConsumed={handleConsumeWorkbenchRequest}
                initialDirectorPrompt={
                  pendingDirectorPrompt?.key === activeEpisodeTab.key
                    ? pendingDirectorPrompt.prompt
                    : null
                }
                onDirectorOpenChange={setDirectorOpen}
                onRightPanelTabChange={setRightPanelTab}
                onTimelineStateChange={setTimelineState}
                onSelectCanvas={handleSelectCanvas}
                onToggleQueue={() => setQueueOpen((v) => !v)}
                onOpenSettings={handleOpenSettingsFromWorkspace}
                onInterruptNode={handleInterruptNode}
                onInitialDirectorPromptConsumed={handleConsumeDirectorPrompt}
                onOpenLibraryTab={() => {
                  if (!detail.index.isInbox) {
                    openLibraryTab(detail.series.id, detail.series.name, 'entities');
                  }
                }}
                onMoveEpisode={() =>
                  setMoveTarget({
                    seriesId: detail.series.id,
                    episodeId: episode.id,
                    title: episode.title,
                    isInbox: Boolean(detail.index.isInbox),
                  })
                }
                onCanvasUpdated={(ep, c) => {
                  if (activeView.current.tabKey !== activeEpisodeTab.key || activeView.current.canvasId !== c.id) return;
                  ++tabLoadSeqRef.current;
                  setEpisode(ep);
                  setCanvas(c);
                }}
                onEpisodeUpdated={ep => {
                  if (activeView.current.tabKey === activeEpisodeTab.key) setEpisode(ep);
                }}
                onRefreshSeriesDetail={refreshSeriesDetail}
                onRefreshEpisodeAndCanvas={refreshEpisodeAndCanvas}
                onRefreshGlobals={refreshAllVoid}
                onOrdersUpdated={refreshOrders}
                onNotify={showToast}
              />
            ) : isLibraryReady && activeTab?.kind === 'library' && detail ? (
              <LibraryTabView
                detail={detail}
                activeSubTab={activeTab.initialSubTab ?? 'entities'}
                onSubTabChange={(sub) => {
                  setOpenTabs((prev) =>
                    prev.map((t) =>
                      t.key === activeTab.key && t.kind === 'library'
                        ? { ...t, initialSubTab: sub }
                        : t,
                    ),
                  );
                }}
                onRefresh={refreshSeriesDetail}
                onOpenFolderInHome={() => {
                  setActiveTabKey('home');
                  setHomeSection('folder');
                }}
                onExportZip={() => void handleExportZip().catch(err => showToast(String(err)))}
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-[var(--bg-shell)] text-xs text-[var(--ink-muted)]">
                正在加载…
              </div>
            )}
          </div>
        </div>
      )}

      {queueOpen && (
        <QueuePopover
          orders={orders}
          pausedEvents={pausedEvents}
          onResumed={(id) => setPausedEvents(events => events.filter(event => event.providerId !== id))}
          idleWarnings={idleWarnings}
          onClose={() => setQueueOpen(false)}
          onRefreshOrders={refreshOrders}
        />
      )}

      {newSeriesOpen && (
        <NewSeriesModal
          defaultRoot={health?.defaultSeriesRoot ?? ''}
          onClose={() => setNewSeriesOpen(false)}
          onCreated={(sid) => {
            void refreshGlobals().then(() => {
              setHomeRefreshNonce((n) => n + 1);
              return loadSeries(sid, true);
            });
          }}
        />
      )}

      {newEpModalTarget && (
        <NewEpisodeModal
          folders={folders}
          initialSeriesId={newEpModalTarget.seriesId}
          defaultTitle="新分集"
          onClose={() => setNewEpModalTarget(null)}
          onCreate={handleCreateEpisode}
        />
      )}

      {moveTarget && (
        <MoveEpisodeModal
          episodeTitle={moveTarget.title}
          fromSeriesId={moveTarget.seriesId}
          fromIsInbox={moveTarget.isInbox}
          folders={folders}
          onClose={() => setMoveTarget(null)}
          onMove={(toSid) => handleMoveEpisode(moveTarget.seriesId, moveTarget.episodeId, toSid)}
          onCreateFolderAndMove={() => setNewSeriesOpen(true)}
        />
      )}

      {colabOpen && (
        <ColabHubModal
          launchA100={webLaunch}
          providers={providers}
          colabSessions={colabSessions}
          activeSeriesId={activeSeriesId}
          activeEpisodeId={activeEpisodeId}
          activeCanvasId={activeCanvasId}
          onInsertPluginNode={
            activeEpisodeTab ? (opts) => void handleInsertColabPluginNode(opts) : undefined
          }
          onClose={() => { setColabOpen(false); setWebLaunch(0); }}
          onRefreshAll={async () => { await Promise.all([refreshAllVoid(), refreshColabSessions()]); }}
          onNotify={showToast}
        />
      )}

      {relocateTarget && (
        <RelocateSeriesModal
          row={relocateTarget}
          onClose={() => setRelocateTarget(null)}
          onRelocated={(sid) => {
            void refreshGlobals().then(() => {
              setHomeRefreshNonce((n) => n + 1);
              return loadSeries(sid, true);
            });
          }}
        />
      )}

      {toast && (
        <div className="vf-float-strong fixed bottom-5 left-1/2 z-50 -translate-x-1/2 rounded-full px-4 py-2 text-xs text-[var(--ink-primary)]">
          {toast}
        </div>
      )}
    </div>
  );
}

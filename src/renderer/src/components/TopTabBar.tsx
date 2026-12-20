import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Clapperboard,
  FolderPlus,
  Home,
  Layers,
  ListChecks,
  Plus,
  X,
} from 'lucide-react';
import type { SeriesDetail } from '@shared/studio-types';
import type { ThemeMode } from '../theme';
import type { AssetSubTab } from './CastingGalleryView';
import { WindowRecorder } from './WindowRecorder';
import { ThemeToggle } from './ThemeToggle';

export type OpenTab =
  | {
      key: string; // `${seriesId}:${episodeId}`
      kind: 'episode';
      seriesId: string;
      episodeId: string;
      seriesName: string;
      title: string;
      isInbox?: boolean;
      canvasId?: string;
    }
  | {
      key: string; // `lib:${seriesId}`
      kind: 'library';
      seriesId: string;
      seriesName: string;
      initialSubTab?: AssetSubTab;
    };

/** Compact clean-room geometric VideoFlow emblem using theme currentColor. */
export function VideoFlowMark({ size = 20 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      className="shrink-0 text-[var(--ink-primary)]"
    >
      <rect
        x="2"
        y="3"
        width="20"
        height="18"
        rx="5"
        stroke="currentColor"
        strokeWidth="1.9"
      />
      <path
        d="M10 8.6L16.2 12L10 15.4V8.6Z"
        fill="currentColor"
      />
    </svg>
  );
}

export function TopTabBar({
  openTabs,
  activeTabKey,
  activeSeriesDetail,
  colabOnlineCount,
  queueBadgeCount,
  queueHasError,
  themeMode,
  embeddedInHome = false,
  onSelectHome,
  onSelectTab,
  onCloseTab,
  onOpenEpisodeFromPicker,
  onOpenLibraryFromPicker,
  onCreateEpisodeShortcut,
  onCreateStandaloneEpisode,
  onCreateFolderShortcut,
  onOpenColabHub,
  onToggleQueue,
  onThemeChange,
}: {
  openTabs: OpenTab[];
  activeTabKey: 'home' | string;
  activeSeriesDetail: SeriesDetail | null;
  colabOnlineCount: number;
  queueBadgeCount: number;
  queueHasError: boolean;
  themeMode: ThemeMode;
  embeddedInHome?: boolean;
  onSelectHome: () => void;
  onSelectTab: (key: string) => void;
  onCloseTab: (key: string) => void;
  onOpenEpisodeFromPicker: (
    seriesId: string,
    seriesName: string,
    episodeId: string,
    title: string,
    isInbox?: boolean,
  ) => void;
  onOpenLibraryFromPicker: (seriesId: string, seriesName: string, subTab?: AssetSubTab) => void;
  onCreateEpisodeShortcut: (seriesId: string | null) => void;
  onCreateStandaloneEpisode: () => void;
  onCreateFolderShortcut: () => void;
  onOpenColabHub: () => void;
  onToggleQueue: () => void;
  onThemeChange: (mode: ThemeMode) => void;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const switcherRef = useRef<HTMLDivElement | null>(null);

  const isMac = navigator.userAgent.toLowerCase().includes('mac');
  const multiSeries =
    new Set(openTabs.filter((t) => t.kind === 'episode').map((t) => t.seriesId)).size > 1;
  const activeFolder =
    activeSeriesDetail && !activeSeriesDetail.index.isInbox ? activeSeriesDetail : null;
  const isLibraryActive =
    !embeddedInHome && openTabs.some((t) => t.key === activeTabKey && t.kind === 'library');

  useEffect(() => {
    if (!pickerOpen && !switcherOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (pickerOpen && pickerRef.current && !pickerRef.current.contains(target)) {
        setPickerOpen(false);
      }
      if (switcherOpen && switcherRef.current && !switcherRef.current.contains(target)) {
        setSwitcherOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPickerOpen(false);
        setSwitcherOpen(false);
      }
    };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [pickerOpen, switcherOpen]);

  const getTabLabel = (tab: OpenTab) => {
    if (tab.kind === 'library') {
      return `${tab.seriesName} · 共享库`;
    }
    return multiSeries ? `${tab.seriesName} / ${tab.title}` : tab.title;
  };

  return (
    <header
      className={`titlebar-drag relative z-30 flex h-[36px] shrink-0 items-center justify-between gap-2 bg-[var(--bg-shell)] pr-3 ${
        embeddedInHome ? 'pl-3' : isMac ? 'pl-20' : 'pl-3'
      } ${isLibraryActive ? 'border-b border-[var(--line-shell)]' : ''}`}
    >
      {/* Left: optional Home icon + scrollable tab strip + '+' picker + '∨' switcher */}
      <div className="titlebar-no-drag flex min-w-0 flex-1 items-center gap-1">
        {!embeddedInHome && (
          <button
            type="button"
            onClick={onSelectHome}
            title="主页"
            aria-label="主页"
            className="vf-btn-ghost h-7 w-7 shrink-0 rounded-lg p-0 text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
          >
            <Home className="h-[15px] w-[15px]" strokeWidth={1.75} />
          </button>
        )}

        <div className="flex min-w-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          {openTabs.map((tab) => {
            const active = activeTabKey === tab.key;
            const isLib = tab.kind === 'library';
            const label = getTabLabel(tab);
            const tooltip = isLib
              ? `${tab.seriesName} · 共享资源库`
              : `${tab.seriesName} · ${tab.title}`;
            return (
              <div
                key={tab.key}
                role="tab"
                aria-selected={active}
                tabIndex={0}
                onClick={() => onSelectTab(tab.key)}
                onMouseDown={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    onCloseTab(tab.key);
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    onSelectTab(tab.key);
                  }
                }}
                title={tooltip}
                className={`group relative flex h-7 max-w-[188px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[11px] transition-colors ${
                  active
                    ? 'bg-[var(--bg-btn-dark)] text-[var(--ink-primary)]'
                    : 'bg-transparent text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                }`}
              >
                {isLib ? (
                  <Layers
                    className={`h-3 w-3 shrink-0 ${
                      active ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-muted)]'
                    }`}
                  />
                ) : (
                  <Clapperboard
                    className={`h-3 w-3 shrink-0 ${
                      active ? 'text-[var(--ink-primary)]' : 'text-[var(--ink-muted)]'
                    }`}
                  />
                )}
                <span className="min-w-0 truncate font-medium">{label}</span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.key);
                  }}
                  aria-label={`关闭 ${label}`}
                  className={`flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--ink-muted)] transition-opacity hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)] hover:opacity-100 ${
                    active ? 'opacity-70' : 'opacity-0 group-hover:opacity-70'
                  }`}
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        {/* '+' Quick open / new episode button (kept outside overflow-x-auto so popover never clips) */}
        <div ref={pickerRef} className="relative shrink-0">
          <button
            type="button"
            onClick={() => {
              setSwitcherOpen(false);
              setPickerOpen((v) => !v);
            }}
            title="新建或切换标签页"
            aria-label="新建或切换标签页"
            aria-expanded={pickerOpen}
            className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          {pickerOpen && (
            <div className="vf-float-strong absolute left-0 top-8 z-50 w-64 rounded-xl bg-[var(--bg-surface)] p-1.5 text-xs">
              {activeFolder ? (
                <>
                  <div className="truncate px-2.5 py-1 text-[10px] font-medium text-[var(--ink-muted)]">
                    {activeFolder.series.name}
                  </div>
                  <div className="max-h-52 overflow-y-auto">
                    {activeFolder.series.episodes.map((ep) => {
                      const k = `${activeFolder.series.id}:${ep.id}`;
                      const opened = activeTabKey === k;
                      return (
                        <button
                          key={ep.id}
                          type="button"
                          onClick={() => {
                            onOpenEpisodeFromPicker(
                              activeFolder.series.id,
                              activeFolder.series.name,
                              ep.id,
                              ep.title,
                              false,
                            );
                            setPickerOpen(false);
                          }}
                          className={`vf-btn-ghost w-full justify-between px-2.5 py-1.5 text-left text-[11px] ${
                            opened ? 'text-[var(--accent-edge)]' : 'text-[var(--ink-primary)]'
                          }`}
                        >
                          <span className="truncate">{ep.title}</span>
                          <span className="vf-tabular shrink-0 font-mono text-[10px] text-[var(--ink-muted)]">
                            {ep.shotCount} 镜
                          </span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="my-1 h-px bg-[var(--line-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      onCreateEpisodeShortcut(activeFolder.series.id);
                    }}
                    className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px] text-[var(--ink-primary)]"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">在「{activeFolder.series.name}」新建单集</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      onOpenLibraryFromPicker(
                        activeFolder.series.id,
                        activeFolder.series.name,
                        'entities',
                      );
                    }}
                    className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px]"
                  >
                    <Layers className="h-3.5 w-3.5 shrink-0" />
                    <span className="truncate">打开「{activeFolder.series.name}」共享库</span>
                  </button>
                  <div className="my-1 h-px bg-[var(--line-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      onCreateStandaloneEpisode();
                    }}
                    className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px] text-[var(--ink-secondary)]"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span>新建独立剧集（未归类）</span>
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      onCreateStandaloneEpisode();
                    }}
                    className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px] text-[var(--ink-primary)]"
                  >
                    <Plus className="h-3.5 w-3.5 shrink-0" />
                    <span>新建独立剧集（未归类）</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      onCreateFolderShortcut();
                    }}
                    className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px]"
                  >
                    <FolderPlus className="h-3.5 w-3.5 shrink-0" />
                    <span>新建系列文件夹</span>
                  </button>
                  <div className="my-1 h-px bg-[var(--line-subtle)]" />
                  <button
                    type="button"
                    onClick={() => {
                      setPickerOpen(false);
                      onSelectHome();
                    }}
                    className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px] text-[var(--ink-muted)]"
                  >
                    前往主页管理文件夹
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        {/* '∨' Tab switcher dropdown when at least one tab is open */}
        {openTabs.length > 0 && (
          <div ref={switcherRef} className="relative shrink-0">
            <button
              type="button"
              onClick={() => {
                setPickerOpen(false);
                setSwitcherOpen((v) => !v);
              }}
              title="所有已打开标签页"
              aria-label="所有已打开标签页"
              aria-expanded={switcherOpen}
              className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
            >
              <ChevronDown className="h-3.5 w-3.5" />
            </button>
            {switcherOpen && (
              <div className="vf-float-strong absolute left-0 top-8 z-50 w-64 rounded-xl bg-[var(--bg-surface)] p-1.5 text-xs">
                <div className="px-2.5 py-1 text-[10px] font-medium text-[var(--ink-muted)]">
                  已打开标签页 ({openTabs.length})
                </div>
                <div className="max-h-60 overflow-y-auto">
                  {openTabs.map((tab) => {
                    const active = activeTabKey === tab.key;
                    const label = getTabLabel(tab);
                    return (
                      <div
                        key={tab.key}
                        className={`group flex items-center justify-between gap-1 rounded-lg px-2 py-1.5 text-[11px] transition-colors ${
                          active
                            ? 'bg-[var(--bg-btn-dark)] text-[var(--ink-primary)]'
                            : 'text-[var(--ink-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--ink-primary)]'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            onSelectTab(tab.key);
                            setSwitcherOpen(false);
                          }}
                          className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                        >
                          {tab.kind === 'library' ? (
                            <Layers className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
                          ) : (
                            <Clapperboard className="h-3 w-3 shrink-0 text-[var(--ink-muted)]" />
                          )}
                          <span className="truncate font-medium">{label}</span>
                        </button>
                        <div className="flex shrink-0 items-center gap-0.5">
                          {active && <Check className="h-3 w-3 text-[var(--ink-primary)]" />}
                          <button
                            type="button"
                            onClick={() => {
                              onCloseTab(tab.key);
                              if (openTabs.length <= 1) setSwitcherOpen(false);
                            }}
                            aria-label={`关闭 ${label}`}
                            className="flex h-4 w-4 cursor-pointer items-center justify-center rounded text-[var(--ink-muted)] opacity-0 transition-opacity hover:text-[var(--ink-primary)] group-hover:opacity-100"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Right: compact Colab dot pill, Queue icon, ThemeToggle */}
      <div className="titlebar-no-drag flex shrink-0 items-center gap-1 text-xs">
        <WindowRecorder />
        <button
          type="button"
          onClick={onOpenColabHub}
          title="Google Colab 算力中心"
          className="vf-btn-ghost h-7 rounded-lg px-2 text-[11px]"
        >
          <span
            className={`h-1.5 w-1.5 rounded-full ${
              colabOnlineCount > 0 ? 'bg-[var(--ok)]' : 'bg-[var(--ink-muted)]'
            }`}
          />
          <span>Colab</span>
          {colabOnlineCount > 0 && (
            <span className="vf-tabular font-mono text-[10px] text-[var(--ok)]">
              {colabOnlineCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onToggleQueue}
          title="任务队列"
          aria-label="任务队列"
          className="vf-btn-ghost h-7 rounded-lg px-2 text-[11px]"
        >
          <ListChecks className="h-3.5 w-3.5" />
          {(queueBadgeCount > 0 || queueHasError) && (
            <span
              className={`vf-tabular font-mono text-[10px] ${
                queueHasError ? 'text-[var(--err)]' : 'text-[var(--accent-edge)]'
              }`}
            >
              {queueBadgeCount || '!'}
            </span>
          )}
        </button>

        <ThemeToggle mode={themeMode} onChange={onThemeChange} compact />
      </div>
    </header>
  );
}

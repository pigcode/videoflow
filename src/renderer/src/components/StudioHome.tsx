import { endpointOnline } from '@shared/compute-status';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  ArrowRight,
  ArrowUp,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  Bot,
  Box,
  Clapperboard,
  Cpu,
  FileText,
  Film,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  GitBranch,
  Home,
  Image as ImageIcon,
  Inbox,
  Layers,
  LayoutGrid,
  LayoutTemplate,
  Link2,
  MapPinOff,
  MoreHorizontal,
  Music,
  Play,
  Plus,
  Plug,
  RotateCcw,
  Scissors,
  Search,
  Server,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Star,
  Terminal,
  Trash2,
  Users,
  Video,
  Workflow,
  Wrench,
  Zap,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import type { AppHealth, AssetUsageRecord, TrashedEpisodeRecord, WorkflowTemplateRecord } from '@shared/ipc';
import type {
  ColabCliDetection,
  ColabSessionInfo,
  EpisodeSummary,
  FfmpegStatus,
  ProviderConfigRecord,
  SeriesDetail,
  SeriesIndexRow,
  SkillInfo,
  StoryEntity,
} from '@shared/studio-types';
import type { ThemeMode } from '../theme';
import { CastingGalleryView, type AssetSubTab } from './CastingGalleryView';
import {AgentPicker} from './director/AgentPicker';
import {defaultRoute,type Route,type StartAspect} from '@shared/director-choice';
import type {AgentInstanceRecord} from '@shared/studio-types';
import { SettingsView } from './SettingsView';
import { UsageView } from './UsageView';

export type HomeSection =
  | 'home'        // 创作 (LibTV 首页)
  | 'remake'      // 短剧改编
  | 'interactive' // 互动影游
  | 'projects'    // 项目 (全部项目 + 文件夹 + 回收站)
  | 'inbox'       // 未归类
  | 'folder'      // 单个系列文件夹内 (方案 A+)
  | 'assets'      // 资产 (LibTV 资产页)
  | 'plugins'     // 插件扩展 (LibTV 插件扩展)
  | 'templates'   // 模板库
  | 'skills'      // 技能广场
  | 'usage'       // 用量账本
  | 'settings';   // 设置

export interface SidebarMeta {
  episodeCount: number;
  inboxCount: number;
  trashCount: number;
  folders: Array<{ seriesId: string; name: string; count: number; status: 'ok' | 'missing' }>;
}

const EPISODE_DRAG_MIME = 'application/x-videoflow-episode';
const FAVORITE_SKILLS_KEY = 'videoflow.ui.favoriteSkills';

const SKILL_CATEGORIES = [
  '推荐',
  '短剧漫剧',
  '专业影视',
  '商业广告',
  '动漫游戏',
  '音乐MV',
  '通用技能',
] as const;

const PROMPT_STARTERS = [
  {
    label: '读本地剧本生成分镜',
    Icon: FileText,
    prompt: '请帮我读取本地剧本，拆解为结构化分镜节点并规划画布工作流。',
  },
  {
    label: '角色选角与三视图',
    Icon: Users,
    prompt: '请为主要角色规划选角提示词与正面、侧面、背面三视图参考生成节点。',
  },
  {
    label: '短剧前3秒钩子改写',
    Icon: Zap,
    prompt: '请改写当前短剧开篇前 3 秒钩子镜头，强化悬念反转与强视觉冲击。',
  },
  {
    label: '批量剪辑与渲染',
    Icon: Scissors,
    prompt: '请检查当前剧集所有已完成镜头，梳理时间线剪辑顺序并准备批量渲染成片。',
  },
] as const;

type AssetPageTab = 'all' | 'entities' | 'batches' | 'scenes' | 'broll' | 'bible';
type AssetMediaFilter = 'all' | 'image' | 'video' | 'audio';
type SkillScopeTab = 'all' | 'favorites' | 'mine';

interface FlattenedEpisode {
  key: string;
  seriesId: string;
  seriesName: string;
  isInbox: boolean;
  episode: EpisodeSummary;
}

interface FlattenedTrash {
  key: string;
  seriesId: string;
  seriesName: string;
  isInbox: boolean;
  record: TrashedEpisodeRecord;
}

interface AggregatedAsset {
  key: string;
  seriesId: string;
  seriesName: string;
  relPath: string;
  name: string;
  source: 'scene' | 'broll' | 'voice' | 'entity';
  mediaType: 'image' | 'video' | 'audio';
  entityLabel?: string;
}

interface DragEpisodePayload {
  seriesId: string;
  episodeId: string;
  title: string;
}

function formatDate(input: string | number, sep: '/' | '-'): string {
  const ts = typeof input === 'number' ? input : Date.parse(input);
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${sep}${m}${sep}${day}`;
}

function readFavoriteSkillIds(): string[] {
  try {
    const raw = window.localStorage.getItem(FAVORITE_SKILLS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    return [];
  }
}

function writeFavoriteSkillIds(ids: string[]): void {
  try {
    window.localStorage.setItem(FAVORITE_SKILLS_KEY, JSON.stringify(ids));
  } catch {
    // ignore storage errors
  }
}

function getEntityAvatarUrl(seriesId: string, entity: StoryEntity): string | null {
  const primary = entity.images.find((i) => i.role === 'Primary') ?? entity.images[0];
  return primary ? createMediaUrl(seriesId, primary.assetPath) : null;
}

function HeroFolderGlyph() {
  return (
    <svg width="64" height="52" viewBox="0 0 44 36" fill="none" aria-hidden="true">
      <path
        d="M2 7C2 4.23858 4.23858 2 7 2H15.3C16.75 2 18.12 2.63 19.07 3.72L21.05 6H37C39.7614 6 42 8.23858 42 11V14H2V7Z"
        fill="var(--ink-muted)"
        fillOpacity="0.65"
      />
      <defs>
        <linearGradient id="vf-folder-face" x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="var(--ink-secondary)" />
          <stop offset="1" stopColor="var(--ink-muted)" />
        </linearGradient>
      </defs>
      <path d="M1 15Q.5 11 5 11H39Q44 11 43 16L41 29Q40.4 34 36 34H8Q3.6 34 3 29Z"
        fill="url(#vf-folder-face)" stroke="var(--ink-secondary)" strokeWidth=".6" />
    </svg>
  );
}

function AvatarStack({
  seriesId,
  entities,
  max = 3,
  size = 'md',
}: {
  seriesId: string;
  entities: StoryEntity[];
  max?: number;
  size?: 'sm' | 'md';
}) {
  if (entities.length === 0) return null;
  const shown = entities.slice(0, max);
  const extra = entities.length - shown.length;
  const dim = size === 'sm' ? 'h-5 w-5 text-[9px]' : 'h-6 w-6 text-[10px]';
  const ringStyle = { ['--tw-ring-color' as string]: 'var(--bg-surface)' };
  return (
    <div className="flex items-center -space-x-1.5">
      {shown.map((e) => {
        const url = getEntityAvatarUrl(seriesId, e);
        return url ? (
          <img
            key={e.id}
            src={url}
            alt={e.name}
            title={e.name}
            className={`${dim} rounded-full object-cover ring-2`}
            style={ringStyle}
          />
        ) : (
          <div
            key={e.id}
            title={e.name}
            className={`${dim} flex items-center justify-center rounded-full font-medium ring-2`}
            style={{
              background: 'var(--bg-elevated)',
              color: 'var(--ink-secondary)',
              ...ringStyle,
            }}
          >
            {e.name.slice(0, 1)}
          </div>
        );
      })}
      {extra > 0 && (
        <div
          className={`${dim} vf-tabular flex items-center justify-center rounded-full font-mono ring-2`}
          style={{
            background: 'var(--bg-elevated)',
            color: 'var(--ink-muted)',
            ...ringStyle,
          }}
        >
          +{extra}
        </div>
      )}
    </div>
  );
}

function StartCreateCard({
  onClick,
  label = '开始创作',
  caption = '创建新的视频项目',
}: {
  onClick: () => void;
  label?: string;
  caption?: string;
}) {
  return (
    <div className="group flex flex-col">
      <button
        type="button"
        onClick={onClick}
        className="flex aspect-[16/9] w-full cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl transition-all group-hover:brightness-[1.06]"
        style={{
          background: 'var(--bg-card-start)',
          border: '1px solid var(--line-default)',
        }}
      >
        <Plus className="h-5 w-5" style={{ color: 'var(--ink-secondary)' }} strokeWidth={1.8} />
        <span className="text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }}>
          {label}
        </span>
      </button>
      <div className="mt-2.5 truncate text-[12px]" style={{ color: 'var(--ink-muted)' }}>
        {caption}
      </div>
    </div>
  );
}

function EpisodeCard({
  item,
  coverUrl,
  variant = 'projects',
  showSeriesHint = false,
  onOpen,
  onMove,
  onTrash,
  onOpenFolder,
}: {
  item: FlattenedEpisode;
  coverUrl: string | null;
  variant?: 'home' | 'projects';
  showSeriesHint?: boolean;
  onOpen: () => void;
  onMove: () => void;
  onTrash: () => void;
  onOpenFolder?: () => void;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  const handleDragStart = (e: React.DragEvent) => {
    const payload: DragEpisodePayload = {
      seriesId: item.seriesId,
      episodeId: item.episode.id,
      title: item.episode.title,
    };
    e.dataTransfer.setData(EPISODE_DRAG_MIME, JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'move';
  };

  const aspectClass = variant === 'home' ? 'aspect-[16/9.1]' : 'aspect-[16/9]';
  const dateText = formatDate(item.episode.updatedAt, variant === 'home' ? '/' : '-');

  return (
    <div
      draggable
      onDragStart={handleDragStart}
      onClick={onOpen}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen(true);
      }}
      className="group relative flex cursor-pointer flex-col overflow-visible"
    >
      <div
        className={`relative ${aspectClass} w-full overflow-hidden rounded-xl transition-colors`}
        style={{
          background: 'var(--bg-hover)',
          border: '1px solid var(--line-default)',
        }}
      >
        {coverUrl && /\.(mp4|mov|webm|m4v)$/i.test(coverUrl) ? (
          <video src={coverUrl} muted preload="metadata" playsInline className="pointer-events-none h-full w-full object-cover" />
        ) : coverUrl ? (
          <img
            src={coverUrl}
            alt={item.episode.title}
            draggable={false}
            className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            {variant === 'home' ? (
              <Workflow className="h-6 w-6" style={{ color: 'var(--ink-muted)', opacity: 0.6 }} strokeWidth={1.6} />
            ) : (
              <ImageIcon className="h-7 w-7" style={{ color: 'var(--ink-muted)', opacity: 0.45 }} strokeWidth={1.5} />
            )}
          </div>
        )}

        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            setMenuOpen((v) => !v);
          }}
          title="更多操作"
          aria-label="更多操作"
          className={`absolute right-2 top-2 flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg backdrop-blur-xs transition-opacity ${
            menuOpen ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
          }`}
          style={{
            background: 'var(--bg-glass-strong)',
            color: 'var(--ink-primary)',
            border: '1px solid var(--line-default)',
          }}
        >
          <MoreHorizontal className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Borderless caption strictly outside below the thumbnail */}
      <div className="mt-2.5 truncate px-2 text-[14px] font-medium" style={{ color: 'var(--ink-primary)' }} title={item.episode.title}>
        {item.episode.title}
      </div>
      <div className="vf-tabular mt-1 truncate px-2 text-xs" style={{ color: 'var(--ink-muted)' }}>
        {dateText}
        {showSeriesHint && !item.isInbox ? ` · ${item.seriesName}` : ''}
      </div>

      {menuOpen && (
        <div
          ref={menuRef}
          onClick={(e) => e.stopPropagation()}
          className="vf-float-strong absolute right-2 top-10 z-40 w-44 rounded-xl p-1 text-xs"
          style={{ background: 'var(--bg-popover)', border: '1px solid var(--line-default)' }}
        >
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              onOpen();
            }}
            className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px]"
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
            <span>打开</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              onMove();
            }}
            className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px]"
          >
            <FolderInput className="h-3.5 w-3.5" />
            <span>移入系列文件夹…</span>
          </button>
          {!item.isInbox && onOpenFolder && (
            <button
              type="button"
              onClick={() => {
                setMenuOpen(false);
                onOpenFolder();
              }}
              className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px]"
            >
              <Folder className="h-3.5 w-3.5" />
              <span>查看所属文件夹</span>
            </button>
          )}
          <div className="my-1" style={{ borderTop: '1px solid var(--line-subtle)' }} />
          <button
            type="button"
            onClick={() => {
              setMenuOpen(false);
              onTrash();
            }}
            className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px]"
            style={{ color: 'var(--err)' }}
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>移入回收站</span>
          </button>
        </div>
      )}
    </div>
  );
}

function SearchBox({
  value,
  onChange,
  placeholder = '搜索项目',
  variant = 'outline',
}: {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
  variant?: 'outline' | 'filled';
}) {
  return (
    <div className="relative w-[200px] shrink-0">
      <Search
        className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
        style={{ color: 'var(--ink-muted)' }}
      />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="h-8 w-full rounded-lg pl-8 pr-3 text-xs outline-none transition-colors placeholder:text-[var(--ink-muted)]"
        style={{
          background: variant === 'filled' ? 'var(--bg-hover)' : 'transparent',
          border: `1px solid ${variant === 'filled' ? 'var(--line-subtle)' : 'var(--line-default)'}`,
          color: 'var(--ink-primary)',
        }}
      />
    </div>
  );
}

function readDraggedEpisode(e: React.DragEvent): DragEpisodePayload | null {
  const raw = e.dataTransfer.getData(EPISODE_DRAG_MIME);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<DragEpisodePayload>;
    if (typeof parsed.seriesId === 'string' && typeof parsed.episodeId === 'string') {
      return {
        seriesId: parsed.seriesId,
        episodeId: parsed.episodeId,
        title: typeof parsed.title === 'string' ? parsed.title : parsed.episodeId,
      };
    }
  } catch {
    return null;
  }
  return null;
}

export function StudioHome({
  health,
  seriesList,
  activeSeriesId,
  detail,
  providers,
  ffmpegStatus,
  themeMode,
  section,
  refreshNonce,
  recentEpisodes,
  onSectionChange,
  onThemeChange,
  onSelectFolder,
  onOpenEpisode,
  onOpenLibraryTab,
  onOpenNewEpisode,
  onOpenMoveEpisode,
  onMoveEpisode,
  onOpenNewSeries,
  onLinkSeries,
  onImportFiles,
  onRelocateSeries,
  onExportZip,
  onImportOpenTv,
  onOpenColabHub,
  colabSessions,
  onRefreshSeriesDetail,
  onRefreshAll,
  hideSidebar = false,
  onSidebarMeta,
  onStartFromPrompt,
  onOpenEpisodeWorkbench,
  onApplyTemplateToNewEpisode,
  onTrashEpisode,
  onRestoreEpisode,
  onPurgeEpisode,
}: {
  health: AppHealth | null;
  seriesList: SeriesIndexRow[];
  activeSeriesId: string | null;
  detail: SeriesDetail | null;
  providers: ProviderConfigRecord[];
  ffmpegStatus: FfmpegStatus | null;
  themeMode: ThemeMode;
  section: HomeSection;
  refreshNonce: number;
  recentEpisodes: Record<string, number>;
  onSectionChange: (s: HomeSection) => void;
  onThemeChange: (m: ThemeMode) => void;
  onSelectFolder: (seriesId: string) => void;
  onOpenEpisode: (
    seriesId: string,
    seriesName: string,
    episodeId: string,
    title: string,
    isInbox?: boolean,
  ) => void;
  onOpenLibraryTab: (seriesId: string, seriesName: string, subTab?: AssetSubTab) => void;
  onOpenNewEpisode: (seriesId: string | null) => void;
  onOpenMoveEpisode: (payload: {
    seriesId: string;
    episodeId: string;
    title: string;
    isInbox: boolean;
  }) => void;
  onMoveEpisode: (fromSeriesId: string, episodeId: string, toSeriesId: string | null) => void;
  onOpenNewSeries: () => void;
  onLinkSeries: () => void;
  onImportFiles: (files: File[], storyboard?: boolean,route?:Route) => void;
  onRelocateSeries: (row: SeriesIndexRow) => void;
  onExportZip: () => void;
  onImportOpenTv: () => void;
  onOpenColabHub: () => void;
  colabSessions: ColabSessionInfo[];
  onRefreshSeriesDetail: () => Promise<void>;
  onRefreshAll: () => Promise<void>;
  hideSidebar?: boolean;
  onSidebarMeta?: (meta: SidebarMeta) => void;
  onStartFromPrompt?: (prompt: string,route?:Route,script?:boolean,aspect?:StartAspect) => void;
  onOpenEpisodeWorkbench?: (
    seriesId: string,
    seriesName: string,
    episodeId: string,
    title: string,
    wb: 'remake' | 'interactive' | 'stage3d',
    isInbox?: boolean,
  ) => void;
  onApplyTemplateToNewEpisode?: (templateId: string) => void;
  onTrashEpisode?: (seriesId: string, episodeId: string, title: string) => void;
  onRestoreEpisode?: (seriesId: string, episodeId: string) => void;
  onPurgeEpisode?: (seriesId: string, episodeId: string) => void;
}) {
  const [detailsMap, setDetailsMap] = useState<Record<string, SeriesDetail>>({});
  const [epCovers, setEpCovers] = useState<Record<string, string | null>>({});
  const [trashBySeries, setTrashBySeries] = useState<Record<string, TrashedEpisodeRecord[]>>({});
  const [localRefresh, setLocalRefresh] = useState(0);

  const localInput = useRef<HTMLInputElement | null>(null);
  const scriptInput = useRef<HTMLInputElement | null>(null);
  const [promptText, setPromptText] = useState('');
  const [directors,setDirectors]=useState<AgentInstanceRecord[]>([]);
  const [directorChoice,setDirectorChoice]=useState<Route>();
  const [aspect,frame]=useState<StartAspect>('auto');
  const [writeFirst,setWriteFirst]=useState(false);
  const availableDirectors=directors.filter(a=>a.enabled);
  const homeRoute=directorChoice&&availableDirectors.some(a=>a.instanceId===directorChoice.instanceId)
    ?directorChoice:defaultRoute(availableDirectors.find(a=>a.isDefault)??availableDirectors[0]);
  useEffect(()=>{
    if(section!=='home')return;
    let live=true;
    void window.videoflow.listAgentInstances().then(list=>{if(live)setDirectors(list)}).catch(()=>{});
    return ()=>{live=false};
  },[section]);
  const [homeSearch, setHomeSearch] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [trashView, setTrashView] = useState(false);
  const [folderTab, setFolderTab] = useState<'episodes' | 'library'>('episodes');
  const [librarySubTab, setLibrarySubTab] = useState<AssetSubTab>('entities');
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const [assetTab, setAssetTab] = useState<AssetPageTab>('all');
  const [assetMediaFilter, setAssetMediaFilter] = useState<AssetMediaFilter>('all');
  const [assetSeriesFilter, setAssetSeriesFilter] = useState<string>('all');
  const [assetUsages, setAssetUsages] = useState<Record<string, AssetUsageRecord[]>>({});

  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [skillScope, setSkillScope] = useState<SkillScopeTab>('all');
  const [skillCategory, setSkillCategory] = useState<string>('推荐');
  const [skillSearch, setSkillSearch] = useState('');
  const [favoriteSkillIds, setFavoriteSkillIds] = useState<string[]>(() => readFavoriteSkillIds());

  const [templates, setTemplates] = useState<WorkflowTemplateRecord[]>([]);
  const [templateCategory, setTemplateCategory] = useState<string>('全部');
  const [templateSearch, setTemplateSearch] = useState('');

  const [colabDetect, setColabDetect] = useState<ColabCliDetection | null>(null);
  const [colabMcpEnabled, setColabMcpEnabled] = useState(false);
  const [adapterCount, setAdapterCount] = useState(7);

  const lastMetaSigRef = useRef<string>('');

  // Load details, thumbnails, and trashed episodes for known series (keeps inbox lazy)
  useEffect(() => {
    let cancelled = false;
    const okRows = seriesList.filter((r) => r.status === 'ok');
    for (const row of okRows) {
      void window.videoflow
        .getSeriesDetail(row.seriesId)
        .then((d) => {
          if (cancelled) return;
          setDetailsMap((prev) => ({ ...prev, [row.seriesId]: d }));
          for (const ep of d.series.episodes) {
            const coverKey = `${d.series.id}:${ep.id}`;
            void window.videoflow
              .getCanvas(d.series.id, ep.id)
              .then((c) => {
                if (cancelled) return;
                let url: string | null = null;
                for (const n of c.nodes) {
                  if (n.video?.firstFrame) {
                    url = createMediaUrl(d.series.id, n.video.firstFrame);
                    break;
                  }
                  if (n.video?.refImages?.[0]) {
                    url = createMediaUrl(d.series.id, n.video.refImages[0]);
                    break;
                  }
                  if (n.stage3d?.snapshotPath) {
                    url = createMediaUrl(d.series.id, n.stage3d.snapshotPath);
                    break;
                  }
                  if (n.outputPath && /\.(png|jpe?g|webp)$/i.test(n.outputPath)) {
                    url = createMediaUrl(d.series.id, n.outputPath);
                    break;
                  }
                  const imgTake = n.takes.find((t) =>
                    t.outputAssets.some((a) => /\.(png|jpe?g|webp)$/i.test(a)),
                  );
                  if (imgTake) {
                    const a = imgTake.outputAssets.find((x) => /\.(png|jpe?g|webp)$/i.test(x));
                    if (a) {
                      url = createMediaUrl(d.series.id, a);
                      break;
                    }
                  }
                }
                const clip = c.nodes.find(n => n.outputPath && /\.(mp4|mov|webm|m4v)$/i.test(n.outputPath));
                if (!url && clip?.outputPath) url = createMediaUrl(d.series.id, clip.outputPath);
                setEpCovers((prev) => ({ ...prev, [coverKey]: url }));
              })
              .catch(() => {});
          }
        })
        .catch(() => {});

      void window.videoflow
        .listTrashedEpisodes(row.seriesId)
        .then((list) => {
          if (!cancelled) {
            setTrashBySeries((prev) => ({ ...prev, [row.seriesId]: list }));
          }
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [seriesList, refreshNonce, localRefresh]);

  // Load skills when viewing plugins or skills page
  useEffect(() => {
    if (section !== 'skills' && section !== 'plugins') return;
    let cancelled = false;
    void window.videoflow
      .listSkills()
      .then((list) => {
        if (!cancelled) setSkills(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [section, refreshNonce]);

  // Load local plugin availability when viewing plugins page
  useEffect(() => {
    if (section !== 'plugins') return;
    let cancelled = false;
    void window.videoflow
      .colabDetect()
      .then((d) => {
        if (!cancelled) setColabDetect(d);
      })
      .catch(() => {});
    void window.videoflow
      .getSetting<boolean>('colab.mcpEnabled')
      .then((v) => {
        if (!cancelled) setColabMcpEnabled(v === true);
      })
      .catch(() => {});
    void window.videoflow
      .listAdapters()
      .then((list) => {
        if (!cancelled && list.length > 0) setAdapterCount(list.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [section, refreshNonce]);

  // Load workflow templates when viewing templates page
  useEffect(() => {
    if (section !== 'templates') return;
    let cancelled = false;
    void window.videoflow
      .listWorkflowTemplates(activeSeriesId)
      .then((list) => {
        if (!cancelled) setTemplates(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [section, activeSeriesId, refreshNonce]);

  const folders = useMemo(
    () => seriesList.filter((r) => !r.isInbox).sort((a, b) => a.createdAt - b.createdAt),
    [seriesList],
  );
  const inboxRow = useMemo(() => seriesList.find((r) => r.isInbox) ?? null, [seriesList]);

  const allEpisodes = useMemo<FlattenedEpisode[]>(() => {
    const out: FlattenedEpisode[] = [];
    for (const row of seriesList) {
      if (row.status !== 'ok') continue;
      const d = detailsMap[row.seriesId];
      if (!d) continue;
      const isInbox = Boolean(row.isInbox || d.index.isInbox);
      for (const ep of d.series.episodes) {
        out.push({
          key: `${row.seriesId}:${ep.id}`,
          seriesId: row.seriesId,
          seriesName: isInbox ? '未归类' : d.series.name,
          isInbox,
          episode: ep,
        });
      }
    }
    return out;
  }, [seriesList, detailsMap]);

  const recentList = useMemo(
    () =>
      [...allEpisodes].sort((a, b) => {
        const ta = recentEpisodes[a.key] ?? Date.parse(a.episode.updatedAt);
        const tb = recentEpisodes[b.key] ?? Date.parse(b.episode.updatedAt);
        return tb - ta;
      }),
    [allEpisodes, recentEpisodes],
  );

  const inboxEpisodes = useMemo(
    () =>
      allEpisodes
        .filter((e) => e.isInbox)
        .sort((a, b) => Date.parse(b.episode.updatedAt) - Date.parse(a.episode.updatedAt)),
    [allEpisodes],
  );

  const trashedList = useMemo<FlattenedTrash[]>(() => {
    const out: FlattenedTrash[] = [];
    for (const row of seriesList) {
      if (row.status !== 'ok') continue;
      const list = trashBySeries[row.seriesId];
      if (!list || list.length === 0) continue;
      const d = detailsMap[row.seriesId];
      const isInbox = Boolean(row.isInbox || d?.index.isInbox);
      const seriesName = isInbox ? '未归类' : d?.series.name ?? row.name;
      for (const record of list) {
        out.push({
          key: `${row.seriesId}:${record.episodeId}`,
          seriesId: row.seriesId,
          seriesName,
          isInbox,
          record,
        });
      }
    }
    return out.sort((a, b) => Date.parse(b.record.trashedAt) - Date.parse(a.record.trashedAt));
  }, [seriesList, trashBySeries, detailsMap]);

  // Emit sidebar metadata to App.tsx (shell-ui) without redundant updates
  const sidebarMeta = useMemo<SidebarMeta>(
    () => ({
      episodeCount: allEpisodes.length,
      inboxCount: inboxEpisodes.length,
      trashCount: trashedList.length,
      folders: folders.map((row) => ({
        seriesId: row.seriesId,
        name: row.name,
        count: detailsMap[row.seriesId]?.series.episodes.length ?? 0,
        status: row.status,
      })),
    }),
    [allEpisodes.length, inboxEpisodes.length, trashedList.length, folders, detailsMap],
  );

  useEffect(() => {
    if (!onSidebarMeta) return;
    const sig = JSON.stringify(sidebarMeta);
    if (sig === lastMetaSigRef.current) return;
    lastMetaSigRef.current = sig;
    onSidebarMeta(sidebarMeta);
  }, [sidebarMeta, onSidebarMeta]);

  const activeFolderDetail =
    section === 'folder' && activeSeriesId
      ? detailsMap[activeSeriesId] ?? (detail?.series.id === activeSeriesId ? detail : null)
      : null;

  const folderEpisodes = useMemo<FlattenedEpisode[]>(() => {
    if (!activeFolderDetail) return [];
    const q = projectSearch.trim().toLowerCase();
    return activeFolderDetail.series.episodes
      .filter((ep) => !q || ep.title.toLowerCase().includes(q))
      .map((ep) => ({
        key: `${activeFolderDetail.series.id}:${ep.id}`,
        seriesId: activeFolderDetail.series.id,
        seriesName: activeFolderDetail.series.name,
        isInbox: false,
        episode: ep,
      }));
  }, [activeFolderDetail, projectSearch]);

  const filteredHomeEpisodes = useMemo(() => {
    const q = homeSearch.trim().toLowerCase();
    if (!q) return recentList;
    return recentList.filter(
      (item) =>
        item.episode.title.toLowerCase().includes(q) ||
        item.seriesName.toLowerCase().includes(q),
    );
  }, [recentList, homeSearch]);

  const filteredFolders = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return folders;
    return folders.filter((f) => f.name.toLowerCase().includes(q));
  }, [folders, projectSearch]);

  const filteredRootEpisodes = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return inboxEpisodes;
    return allEpisodes
      .filter(
        (item) =>
          item.episode.title.toLowerCase().includes(q) ||
          item.seriesName.toLowerCase().includes(q),
      )
      .sort((a, b) => Date.parse(b.episode.updatedAt) - Date.parse(a.episode.updatedAt));
  }, [allEpisodes, inboxEpisodes, projectSearch]);

  const filteredInboxEpisodes = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return inboxEpisodes;
    return inboxEpisodes.filter((item) => item.episode.title.toLowerCase().includes(q));
  }, [inboxEpisodes, projectSearch]);

  const filteredTrash = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return trashedList;
    return trashedList.filter(
      (t) =>
        t.record.title.toLowerCase().includes(q) ||
        t.seriesName.toLowerCase().includes(q),
    );
  }, [trashedList, projectSearch]);

  // Aggregated shared assets for `assets` page
  const aggregatedAssets = useMemo<AggregatedAsset[]>(() => {
    const out: AggregatedAsset[] = [];
    const seen = new Set<string>();
    const targetFolders =
      assetSeriesFilter === 'all'
        ? folders
        : folders.filter((f) => f.seriesId === assetSeriesFilter);

    for (const row of targetFolders) {
      if (row.status !== 'ok') continue;
      const d = detailsMap[row.seriesId];
      if (!d) continue;

      const push = (
        relPath: string,
        source: AggregatedAsset['source'],
        mediaType: AggregatedAsset['mediaType'],
        entityLabel?: string,
      ) => {
        const key = `${row.seriesId}:${relPath}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push({
          key,
          seriesId: row.seriesId,
          seriesName: d.series.name,
          relPath,
          name: relPath.split('/').pop() ?? relPath,
          source,
          mediaType,
          entityLabel,
        });
      };

      for (const rel of d.sceneAssets) push(rel, 'scene', 'image');
      for (const rel of d.brollAssets) push(rel, 'broll', 'video');
      for (const rel of d.voiceAssets) push(rel, 'voice', 'audio');
      for (const ent of d.entities) {
        for (const img of ent.images) push(img.assetPath, 'entity', 'image', ent.name);
        for (const voice of ent.voiceAnchors) push(voice.assetPath, 'voice', 'audio', ent.name);
      }
    }
    return out;
  }, [folders, detailsMap, assetSeriesFilter]);

  const tabScopedAssets = useMemo(() => {
    if (assetTab === 'scenes') return aggregatedAssets.filter((a) => a.source === 'scene');
    if (assetTab === 'broll') return aggregatedAssets.filter((a) => a.source === 'broll');
    return aggregatedAssets;
  }, [aggregatedAssets, assetTab]);

  const assetCounts = useMemo(
    () => ({
      all: tabScopedAssets.length,
      image: tabScopedAssets.filter((a) => a.mediaType === 'image').length,
      video: tabScopedAssets.filter((a) => a.mediaType === 'video').length,
      audio: tabScopedAssets.filter((a) => a.mediaType === 'audio').length,
    }),
    [tabScopedAssets],
  );

  const visibleAssets = useMemo(() => {
    if (assetMediaFilter === 'all') return tabScopedAssets;
    return tabScopedAssets.filter((a) => a.mediaType === assetMediaFilter);
  }, [tabScopedAssets, assetMediaFilter]);

  const assetUsageSignature = useMemo(
    () => (section === 'assets' ? aggregatedAssets.map((a) => a.key).join('|') : ''),
    [section, aggregatedAssets],
  );

  useEffect(() => {
    if (section !== 'assets' || aggregatedAssets.length === 0) return;
    let cancelled = false;
    void Promise.all(
      aggregatedAssets.map(async (item) => {
        try {
          const list = await window.videoflow.findAssetUsages(item.seriesId, item.relPath);
          return [item.key, list] as const;
        } catch {
          return [item.key, [] as AssetUsageRecord[]] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setAssetUsages((prev) => {
        const next = { ...prev };
        for (const [k, list] of entries) next[k] = list;
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [section, assetUsageSignature, aggregatedAssets]);

  const embeddedCastingDetail = useMemo(() => {
    if (assetSeriesFilter !== 'all') {
      return detailsMap[assetSeriesFilter] ?? null;
    }
    if (activeSeriesId && detailsMap[activeSeriesId] && !detailsMap[activeSeriesId].index.isInbox) {
      return detailsMap[activeSeriesId];
    }
    for (const row of folders) {
      if (detailsMap[row.seriesId]) return detailsMap[row.seriesId];
    }
    return null;
  }, [assetSeriesFilter, activeSeriesId, detailsMap, folders]);

  const favoriteSet = useMemo(() => new Set(favoriteSkillIds), [favoriteSkillIds]);

  const filteredSkills = useMemo(() => {
    const q = skillSearch.trim().toLowerCase();
    return skills.filter((s) => {
      if (skillScope === 'mine' && !s.local) return false;
      if (skillScope === 'favorites' && !favoriteSet.has(s.id)) return false;
      if (skillCategory !== '推荐' && (s.category ?? '通用技能') !== skillCategory) return false;
      if (
        q &&
        !s.name.toLowerCase().includes(q) &&
        !s.title?.toLowerCase().includes(q) &&
        !s.description.toLowerCase().includes(q) &&
        !s.id.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [skills, skillScope, skillCategory, skillSearch, favoriteSet]);

  const templateCategories = useMemo(() => {
    const cats = new Set<string>(['全部']);
    for (const t of templates) {
      if (t.category) cats.add(t.category);
    }
    return Array.from(cats);
  }, [templates]);

  const filteredTemplates = useMemo(() => {
    const q = templateSearch.trim().toLowerCase();
    return templates.filter((t) => {
      if (templateCategory !== '全部' && t.category !== templateCategory) return false;
      if (
        q &&
        !t.name.toLowerCase().includes(q) &&
        !t.description.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [templates, templateCategory, templateSearch]);

  const toggleFavoriteSkill = (skillId: string) => {
    setFavoriteSkillIds((prev) => {
      const next = prev.includes(skillId)
        ? prev.filter((id) => id !== skillId)
        : [...prev, skillId];
      writeFavoriteSkillIds(next);
      return next;
    });
  };

  const handleTrash = (seriesId: string, episodeId: string, title: string) => {
    if (onTrashEpisode) {
      onTrashEpisode(seriesId, episodeId, title);
      return;
    }
    void window.videoflow
      .trashEpisode(seriesId, episodeId)
      .then(async () => {
        setLocalRefresh((n) => n + 1);
        await onRefreshAll();
      })
      .catch(() => {});
  };

  const handleRestore = (seriesId: string, episodeId: string) => {
    if (onRestoreEpisode) {
      onRestoreEpisode(seriesId, episodeId);
      return;
    }
    void window.videoflow
      .restoreEpisode(seriesId, episodeId)
      .then(async () => {
        setLocalRefresh((n) => n + 1);
        await onRefreshAll();
      })
      .catch(() => {});
  };

  const handlePurge = (seriesId: string, episodeId: string) => {
    if (onPurgeEpisode) {
      onPurgeEpisode(seriesId, episodeId);
      return;
    }
    void window.videoflow
      .purgeTrashedEpisode(seriesId, episodeId)
      .then(async () => {
        setLocalRefresh((n) => n + 1);
        await onRefreshAll();
      })
      .catch(() => {});
  };

  const submitPrompt = (raw?: string) => {
    const text = (raw ?? promptText).trim();
    if (!text) return;
    if (onStartFromPrompt) {
      onStartFromPrompt(text,homeRoute.instanceId?homeRoute:undefined,raw===undefined&&writeFirst,aspect);
      if (raw === undefined) setPromptText('');
    } else {
      setPromptText(text);
      onOpenNewEpisode(null);
    }
  };

  const openFolderView = (sid: string) => {
    setFolderTab('episodes');
    setTrashView(false);
    setProjectSearch('');
    onSelectFolder(sid);
  };

  const jumpToLibrarySub = (sub: AssetSubTab) => {
    setLibrarySubTab(sub);
    setFolderTab('library');
  };

  const openWorkbench = (item: FlattenedEpisode, wb: 'remake' | 'interactive') => {
    if (onOpenEpisodeWorkbench) {
      onOpenEpisodeWorkbench(
        item.seriesId,
        item.seriesName,
        item.episode.id,
        item.episode.title,
        wb,
        item.isInbox,
      );
    } else {
      onOpenEpisode(item.seriesId, item.seriesName, item.episode.id, item.episode.title, item.isInbox);
    }
  };

  const dropProps = (targetId: string | null) => {
    const domId = targetId ?? '__inbox__';
    return {
      onDragOver: (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes(EPISODE_DRAG_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        if (dragOverId !== domId) setDragOverId(domId);
      },
      onDragLeave: () => {
        if (dragOverId === domId) setDragOverId(null);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        setDragOverId(null);
        const payload = readDraggedEpisode(e);
        if (!payload) return;
        if (targetId && payload.seriesId === targetId) return;
        if (!targetId && inboxRow && payload.seriesId === inboxRow.seriesId) return;
        onMoveEpisode(payload.seriesId, payload.episodeId, targetId);
      },
    };
  };

  const renderEpisodeCard = (
    item: FlattenedEpisode,
    opts: { variant: 'home' | 'projects'; showSeriesHint?: boolean },
  ) => (
    <EpisodeCard
      key={item.key}
      item={item}
      coverUrl={epCovers[item.key] ?? null}
      variant={opts.variant}
      showSeriesHint={opts.showSeriesHint}
      onOpen={() =>
        onOpenEpisode(item.seriesId, item.seriesName, item.episode.id, item.episode.title, item.isInbox)
      }
      onMove={() =>
        onOpenMoveEpisode({
          seriesId: item.seriesId,
          episodeId: item.episode.id,
          title: item.episode.title,
          isInbox: item.isInbox,
        })
      }
      onTrash={() => handleTrash(item.seriesId, item.episode.id, item.episode.title)}
      onOpenFolder={!item.isInbox ? () => openFolderView(item.seriesId) : undefined}
    />
  );

  // Plugin cards derived from live status
  const runningColabCount = colabSessions.filter((s) => s.status === 'running').length;
  const comfyEndpoints = providers
    .filter((p) => p.kind === 'comfyui' && p.enabled)
    .flatMap((p) => p.config.endpoints ?? []);
  const comfyOnlineCount = comfyEndpoints.filter(e => endpointOnline(e, colabSessions)).length;
  const waveSpeedProvider = providers.find((p) => p.kind === 'wavespeed');
  const ffmpegReady = Boolean(ffmpegStatus && ffmpegStatus.source !== 'missing');

  const pluginCards = [
    {
      id: 'colab-cli',
      name: 'Google Colab CLI',
      desc:
        runningColabCount > 0
          ? `${runningColabCount} 个 GPU 会话运行中 · SSH 端口转发与脚本插件`
          : colabDetect?.installed
            ? `CLI 已就绪${colabDetect.version ? ` (${colabDetect.version})` : ''} · 一键启动云端 GPU`
            : '通过 google-colab-cli 直连远程 GPU 与端口转发',
      statusLabel: runningColabCount > 0 ? `${runningColabCount} 在线` : colabDetect?.installed ? '已就绪' : '未安装',
      connected: runningColabCount > 0 || Boolean(colabDetect?.installed),
      Icon: Terminal,
      onConfigure: onOpenColabHub,
    },
    {
      id: 'comfyui',
      name: 'ComfyUI',
      desc:
        comfyEndpoints.length > 0
          ? `${comfyOnlineCount}/${comfyEndpoints.length} 端点在线 · 隧道热更新与 WS 实时预览`
          : '接入远程或本地 ComfyUI 工作流与 WS 进度监控',
      statusLabel: comfyOnlineCount > 0 ? `${comfyOnlineCount} 在线` : comfyEndpoints.length > 0 ? '已添加' : '未配置',
      connected: comfyOnlineCount > 0 || comfyEndpoints.length > 0,
      Icon: Server,
      onConfigure: onOpenColabHub,
    },
    {
      id: 'colab-mcp',
      name: 'colab-mcp',
      desc: colabMcpEnabled ? '已挂载导演 AI 外部 MCP 旁路通道' : '可选 MCP 旁路，按需为导演 AI 暴露实验算力',
      statusLabel: colabMcpEnabled ? '已启用' : '默认关闭',
      connected: colabMcpEnabled,
      Icon: Plug,
      onConfigure: onOpenColabHub,
    },
    {
      id: 'wavespeed',
      name: 'WaveSpeed',
      desc: waveSpeedProvider?.hasSecret
        ? '高速多模态 BYOK API 已保存密钥'
        : '高速多模态 BYOK 视频、图像与音频推理服务',
      statusLabel: waveSpeedProvider?.hasSecret ? '已配置' : '未配置',
      connected: Boolean(waveSpeedProvider?.hasSecret),
      Icon: Zap,
      onConfigure: () => onSectionChange('settings'),
    },
    {
      id: 'ffmpeg',
      name: 'FFmpeg',
      desc: ffmpegReady
        ? `来源：${ffmpegStatus?.source ?? ''} · 编码器 ${ffmpegStatus?.preferredEncoder ?? '默认'}`
        : '本地媒体剪切、转场、抽帧与成片渲染管线',
      statusLabel: ffmpegReady ? '可用' : '缺失',
      connected: ffmpegReady,
      Icon: Wrench,
      onConfigure: () => onSectionChange('settings'),
    },
    {
      id: 'pigcode-agents',
      name: 'Pigcode Agents',
      desc: `${adapterCount} 类本地导演 CLI 适配器 · 统一事件流与 MCP 工具`,
      statusLabel: `${adapterCount} 适配器`,
      connected: true,
      Icon: Bot,
      onConfigure: () => onSectionChange('settings'),
    },
  ];

  const renderSkillCard = (skill: SkillInfo) => {
    const isFav = favoriteSet.has(skill.id);
    return (
      <div
        key={skill.id}
        className="flex flex-col justify-between gap-3 rounded-2xl p-4 transition-colors hover:border-[var(--line-strong)]"
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--line-default)',
        }}
      >
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="vf-pill text-[10px]">{skill.category ?? '通用技能'}</span>
            <button
              type="button"
              onClick={() => toggleFavoriteSkill(skill.id)}
              className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg transition-colors hover:bg-[var(--bg-hover)]"
              style={{ color: isFav ? 'var(--warn)' : 'var(--ink-muted)' }}
              aria-label={isFav ? '取消收藏' : '收藏技能'}
              title={isFav ? '取消收藏' : '收藏技能'}
            >
              <Star className="h-3.5 w-3.5" fill={isFav ? 'currentColor' : 'none'} />
            </button>
          </div>
          <div className="truncate text-[14px] font-medium" style={{ color: 'var(--ink-primary)' }}>
            {skill.title ?? skill.name}
          </div>
          <p className="line-clamp-3 text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
            {skill.description}
          </p>
        </div>

        <div className="flex items-center justify-between gap-2 pt-1">
          <span
            className="truncate font-mono text-[10px]"
            style={{ color: 'var(--ink-muted)' }}
            title={`在导演 AI 中输入 /${skill.name} 调用`}
          >
            /{skill.name}
          </span>
          {onStartFromPrompt && (
            <button
              type="button"
              onClick={() => submitPrompt(`/${skill.id} 请用「${skill.title ?? skill.name}」协助我开始创作。`)}
              className="vf-btn-ghost shrink-0 px-2 py-1 text-[11px]"
            >
              <span>使用</span>
              <ArrowUpRight className="h-3 w-3" />
            </button>
          )}
        </div>
      </div>
    );
  };

  const renderSkillBrowser = (limit?: number) => (
    <>
    {/* Text tabs: 技能 / 收藏 / 我的 */}
    <div className="flex items-center gap-5 text-[14px]">
      {(
        [
          ['all', '技能'],
          ['favorites', `收藏${favoriteSkillIds.length > 0 ? ` (${favoriteSkillIds.length})` : ''}`],
          ['mine', '我的'],
        ] as const
      ).map(([key, label]) => {
        const active = skillScope === key;
        return (
          <button
            key={key}
            type="button"
            onClick={() => setSkillScope(key)}
            className={`cursor-pointer transition-colors ${active ? 'font-semibold' : 'font-normal hover:text-[var(--ink-secondary)]'}`}
            style={{ color: active ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
          >
            {label}
          </button>
        );
      })}
    </div>

    {/* Category pills + pill search input */}
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {SKILL_CATEGORIES.map((cat) => {
          const active = skillCategory === cat;
          return (
            <button
              key={cat}
              type="button"
              onClick={() => setSkillCategory(cat)}
              className="cursor-pointer rounded-lg px-3 py-1.5 transition-colors"
              style={{
                background: active ? 'var(--bg-btn-dark)' : 'transparent',
                border: `1px solid ${active ? 'var(--line-default)' : 'var(--line-subtle)'}`,
                color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              }}
            >
              {cat}
            </button>
          );
        })}
      </div>

      <div className="relative w-[220px] shrink-0">
        <input
          value={skillSearch}
          onChange={(e) => setSkillSearch(e.target.value)}
          placeholder="搜索技能"
          className="h-9 w-full rounded-full pl-4 pr-9 text-xs outline-none placeholder:text-[var(--ink-muted)]"
          style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--line-default)',
            color: 'var(--ink-primary)',
          }}
        />
        <Search
          className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
          style={{ color: 'var(--ink-muted)' }}
        />
      </div>
    </div>

    {filteredSkills.length === 0 ? (
      <div
        className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-6 py-10 text-center"
        style={{ borderColor: 'var(--line-default)' }}
      >
        <Sparkles className="h-5 w-5" style={{ color: 'var(--ink-muted)', opacity: 0.7 }} />
        <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
          {skillScope === 'mine'
            ? `可在应用数据目录 ${health?.userDataDir ?? ''}/skills/技能名/SKILL.md 中添加本地技能`
            : skillScope === 'favorites'
              ? '还没有收藏的技能，点击卡片右上角星标即可收藏'
              : '没有匹配的技能'}
        </p>
      </div>
    ) : (
      <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2 xl:grid-cols-3">
        {filteredSkills.slice(0, limit).map(renderSkillCard)}
      </div>
    )}
    </>
  );

  const renderFallbackSidebar = () => (
    <aside
      className="flex w-[212px] shrink-0 flex-col justify-between p-2.5"
      style={{
        background: 'var(--bg-shell)',
        borderRight: '1px solid var(--line-shell)',
      }}
    >
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
        <nav className="space-y-0.5 text-[13px]">
          {(
            [
              ['home', '创作', Home, 0],
              ['remake', '短剧改编', Film, 0],
              ['interactive', '互动影游', GitBranch, 0],
              ['projects', '项目', LayoutGrid, allEpisodes.length],
              ['assets', '资产', Layers, 0],
              ['plugins', '插件扩展', Cpu, 0],
            ] as const
          ).map(([id, label, Icon, badge]) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setTrashView(false);
                  onSectionChange(id);
                }}
                className="flex h-9 w-full cursor-pointer items-center justify-between rounded-lg px-2.5 transition-colors"
                style={{
                  background: active ? 'var(--bg-btn-dark)' : 'transparent',
                  color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                }}
              >
                <span className="flex items-center gap-2.5">
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </span>
                {badge > 0 && (
                  <span className="vf-tabular font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => onSectionChange('inbox')}
            {...dropProps(null)}
            className="flex h-9 w-full cursor-pointer items-center justify-between rounded-lg border border-transparent px-2.5 transition-colors"
            style={{
              background:
                dragOverId === '__inbox__'
                  ? 'var(--accent-edge-soft)'
                  : section === 'inbox'
                    ? 'var(--bg-btn-dark)'
                    : 'transparent',
              borderColor: dragOverId === '__inbox__' ? 'var(--accent-edge)' : 'transparent',
              color: section === 'inbox' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
            }}
          >
            <span className="flex items-center gap-2.5">
              <Inbox className="h-4 w-4" />
              <span>未归类</span>
            </span>
            {inboxEpisodes.length > 0 && (
              <span className="vf-tabular font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                {inboxEpisodes.length}
              </span>
            )}
          </button>
        </nav>

        <div>
          <div className="mb-1 px-2.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            资源
          </div>
          <div className="space-y-0.5 text-[13px]">
            {(
              [
                ['templates', '模板库', LayoutTemplate],
                ['skills', '技能广场', Sparkles],
              ] as const
            ).map(([id, label, Icon]) => {
              const active = section === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSectionChange(id)}
                  className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 transition-colors"
                  style={{
                    background: active ? 'var(--bg-btn-dark)' : 'transparent',
                    color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                  }}
                >
                  <Icon className="h-4 w-4" />
                  <span>{label}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="mb-1 flex items-center justify-between px-2.5">
            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              系列文件夹
            </span>
            <button
              type="button"
              onClick={onOpenNewSeries}
              title="新建文件夹"
              className="vf-btn-ghost h-5 w-5 rounded p-0"
            >
              <Plus className="h-3 w-3" />
            </button>
          </div>
          <div className="space-y-0.5 text-xs">
            {folders.map((row) => {
              const d = detailsMap[row.seriesId];
              const active = section === 'folder' && activeSeriesId === row.seriesId;
              const missing = row.status !== 'ok';
              const isDrop = dragOverId === row.seriesId;
              return (
                <button
                  key={row.seriesId}
                  type="button"
                  onClick={() => (missing ? onRelocateSeries(row) : openFolderView(row.seriesId))}
                  {...(!missing ? dropProps(row.seriesId) : {})}
                  className="flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-transparent px-2.5 text-left transition-colors"
                  style={{
                    background: isDrop
                      ? 'var(--accent-edge-soft)'
                      : active
                        ? 'var(--bg-btn-dark)'
                        : 'transparent',
                    borderColor: isDrop ? 'var(--accent-edge)' : 'transparent',
                    color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                  }}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    {missing ? (
                      <MapPinOff className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--warn)' }} />
                    ) : (
                      <Folder className="h-3.5 w-3.5 shrink-0" />
                    )}
                    <span className="truncate">{row.name}</span>
                  </span>
                  {d && !missing && (
                    <span className="vf-tabular shrink-0 font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      {d.series.episodes.length}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="space-y-0.5 pt-2 text-[13px]" style={{ borderTop: '1px solid var(--line-shell)' }}>
        <button
          type="button"
          onClick={() => onSectionChange('usage')}
          className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 transition-colors"
          style={{
            background: section === 'usage' ? 'var(--bg-btn-dark)' : 'transparent',
            color: section === 'usage' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
          }}
        >
          <BarChart3 className="h-4 w-4" />
          <span>用量账本</span>
        </button>
        <button
          type="button"
          onClick={() => onSectionChange('settings')}
          className="flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 transition-colors"
          style={{
            background: section === 'settings' ? 'var(--bg-btn-dark)' : 'transparent',
            color: section === 'settings' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
          }}
        >
          <Settings className="h-4 w-4" />
          <span>设置</span>
        </button>
      </div>
    </aside>
  );

  return (
    <div className="flex h-full min-h-0 flex-1 overflow-hidden" style={{ background: 'var(--bg-shell)' }}>
      {!hideSidebar && renderFallbackSidebar()}

      <main className="min-w-0 flex-1 overflow-y-auto" style={{ background: 'var(--bg-shell)' }}>
        {/* 1. HOME (创作) — LibTV libtv-03-home.png, zero promo banner */}
        {section === 'home' && (
          <div className="space-y-4 px-6 py-6">
            <input hidden multiple type="file" ref={localInput} aria-label="导入本地素材"
              accept=".mp4,.m4v,.webm,.mov,.jpg,.jpeg,.png,.webp,.gif,.mp3,.wav,.m4a,.ogg,.flac,.txt,.md,.srt,.glb,.gltf,.obj"
              onChange={e => { onImportFiles(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
            <input hidden type="file" ref={scriptInput} aria-label="导入剧本"
              accept=".txt,.md,.srt"
              onChange={e => { onImportFiles(Array.from(e.target.files ?? []), true,homeRoute.instanceId?homeRoute:undefined); e.target.value = ''; }} />
            <div className="grid grid-cols-1 gap-3 lg:grid-cols-4">
              <button
                type="button"
                onClick={() => onOpenNewEpisode(null)}
                className="vf-hero-dots flex h-[160px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl transition-all hover:brightness-[1.04] lg:col-span-3"
              >
                <span
                  className="vf-create-tile flex h-[50px] w-[86px] items-center justify-center rounded-[15px] shadow-sm"
                  style={{
                    background: 'var(--cta-primary-bg)',
                    color: 'var(--cta-primary-fg)',
                  }}
                >
                  <Plus className="h-7 w-7" strokeWidth={2.2} />
                </span>
                <span className="text-[16px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  新建画布创作
                </span>
              </button>

              <button
                type="button"
                onClick={() => localInput.current?.click()}
                className="vf-hero-dots flex h-[160px] cursor-pointer flex-col items-center justify-center gap-3 rounded-2xl transition-all hover:brightness-[1.04] lg:col-span-1"
              >
                <HeroFolderGlyph />
                <span className="text-[16px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  导入本地文件创作
                </span>
              </button>
            </div>

            {/* AI Director Prompt Banner */}
            <div
              className="flex min-h-[148px] flex-col items-center justify-center gap-4 rounded-[20px] px-6 py-4"
              style={{ background: 'var(--bg-canvas)' }}
            >
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  submitPrompt();
                }}
                className="flex h-12 w-full max-w-[720px] items-center gap-2.5 rounded-full pl-4 pr-2"
                style={{ background: 'var(--bg-card-start)' }}
              >
                <button type="button" title="从本地素材创建" className="vf-btn-ghost h-7 w-7 shrink-0 rounded-full"
                  onClick={() => localInput.current?.click()}><Plus className="h-4 w-4" /></button>
                <input
                  value={promptText}
                  onChange={(e) => setPromptText(e.target.value)}
                  placeholder={writeFirst?'写下故事、角色和冲突，AI 会另存一版可排演的剧本':'说出你的创意，或者从下方按钮开始创作'}
                  className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-[var(--ink-muted)]"
                  style={{ color: 'var(--ink-primary)' }}
                />
                <button
                  type="submit"
                  aria-label="发送创意"
                  className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors"
                  style={
                    promptText.trim()
                      ? { background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }
                      : { background: 'var(--bg-btn-dark)', color: 'var(--ink-muted)' }
                  }
                >
                  <ArrowUp className="h-4 w-4" strokeWidth={2} />
                </button>
              </form>
              <div className="wf-compose-row wf-home-director">
                <div className="wf-mode" aria-label="起步方式">
                  <button type="button" aria-pressed={!writeFirst} onClick={()=>setWriteFirst(false)}>智能</button>
                  <button type="button" aria-pressed={writeFirst} onClick={()=>setWriteFirst(true)}>先写剧本</button>
                </div>
                <select className="vf-select" aria-label="新项目画幅" title="自动画幅会根据创意中的横竖屏说明选择，短剧优先竖屏" value={aspect} onChange={e=>frame(e.target.value as StartAspect)}>
                  <option value="auto">自动画幅</option><option value="9:16">竖屏 9∶16</option>
                  <option value="16:9">横屏 16∶9</option><option value="1:1">方形 1∶1</option>
                </select>
                <AgentPicker agents={directors} current={homeRoute} onApply={async next=>setDirectorChoice(next)}
                  settings={()=>{sessionStorage.setItem('vf.settings.open','agents');onSectionChange('settings')}}/>
              </div>
              <div className="flex flex-wrap items-center justify-center gap-2">
                {PROMPT_STARTERS.map(({ label, Icon, prompt }) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => label === '读本地剧本生成分镜' ? scriptInput.current?.click() : submitPrompt(prompt)}
                    className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full px-4 text-xs transition-colors hover:bg-[var(--bg-btn-dark)] hover:text-[var(--ink-primary)]"
                    style={{
                      background: 'var(--bg-card-start)',
                      color: 'var(--ink-secondary)',
                    }}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" />
                    <span>{label}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* Recent Projects */}
            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[15px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  最近项目
                </h2>
                <SearchBox value={homeSearch} onChange={setHomeSearch} placeholder="搜索项目" variant="outline" />
              </div>

              {filteredHomeEpisodes.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-20 text-center">
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {homeSearch.trim() ? '没有匹配的项目' : '暂无项目，点击上方开始创作'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  {filteredHomeEpisodes.map((item) =>
                    renderEpisodeCard(item, { variant: 'home', showSeriesHint: false }),
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {/* 2. PROJECTS (全部项目 + 文件夹 + 回收站) — LibTV libtv-02-projects-root.png */}
        {section === 'projects' && (
          <div className="space-y-5 px-6 py-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              {trashView ? (
                <div className="flex items-center gap-2 text-[15px]">
                  <button
                    type="button"
                    onClick={() => setTrashView(false)}
                    className="cursor-pointer transition-opacity hover:opacity-80"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    全部项目
                  </button>
                  <span style={{ color: 'var(--ink-muted)' }}>/</span>
                  <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                    回收站
                  </span>
                </div>
              ) : (
                <h1 className="text-[15px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  全部项目
                </h1>
              )}

              <div className="flex flex-wrap items-center gap-2">
                <SearchBox value={projectSearch} onChange={setProjectSearch} placeholder="搜索项目" variant="filled" />
                <button
                  type="button"
                  onClick={() => setTrashView((v) => !v)}
                  className="vf-btn-dark h-8 px-3 text-xs"
                  style={trashView ? { borderColor: 'var(--line-strong)' } : undefined}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>回收站</span>
                  {trashedList.length > 0 && (
                    <span
                      className="vf-tabular rounded-full px-1.5 py-0 font-mono text-[10px]"
                      style={{ background: 'var(--bg-elevated)', color: 'var(--ink-secondary)' }}
                    >
                      {trashedList.length}
                    </span>
                  )}
                </button>
                <button type="button" onClick={onLinkSeries} className="vf-btn-dark h-8 px-3 text-xs">
                  <FolderOpen className="h-3.5 w-3.5" />关联本地文件夹
                </button>
                <button type="button" onClick={onOpenNewSeries} className="vf-btn-dark h-8 px-3 text-xs">
                  <FolderPlus className="h-3.5 w-3.5" />
                  <span>新建文件夹</span>
                </button>
              </div>
            </div>

            {!trashView ? (
              <>
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  <StartCreateCard onClick={() => onOpenNewEpisode(null)} />

                  {/* Series folder silhouette cards */}
                  {filteredFolders.map((row) => {
                    const d = detailsMap[row.seriesId];
                    const missing = row.status !== 'ok';
                    const isDrop = dragOverId === row.seriesId;
                    return (
                      <div
                        key={row.seriesId}
                        onClick={() => (missing ? onRelocateSeries(row) : openFolderView(row.seriesId))}
                        {...(!missing ? dropProps(row.seriesId) : {})}
                        className="group flex cursor-pointer flex-col"
                      >
                        <div
                          className="vf-folder-silhouette aspect-[16/9] w-full"
                          style={
                            isDrop
                              ? {
                                  borderColor: 'var(--accent-edge)',
                                  boxShadow: '0 0 0 2px var(--accent-edge-soft)',
                                }
                              : undefined
                          }
                        >
                          {d && !missing && !d.series.episodes.length && !d.entities.length && !row.isInbox && (
                            <button type="button" className="vf-btn-ghost absolute right-2 top-3 rounded-md px-2 py-1 text-[11px] opacity-0 group-hover:opacity-100 focus:opacity-100"
                              aria-label={'取消关联空文件夹 ' + row.name}
                              onClick={async event => {
                                event.stopPropagation();
                                if (!window.confirm('取消关联「' + row.name + '」？磁盘文件保留，可随时重新关联。')) return;
                                const snapshot = await window.videoflow.getSeriesDetail(row.seriesId);
                                if (snapshot.series.episodes.length || snapshot.entities.length) {
                                  window.alert('文件夹内容已有变化，请刷新后重试');
                                  return;
                                }
                                await window.videoflow.deleteSeries(row.seriesId);
                                await onRefreshAll();
                              }}>
                              取消关联
                            </button>
                          )}
                          <div className="absolute inset-x-3 bottom-2.5 flex items-end justify-between gap-2">
                            <span
                              className="vf-tabular truncate text-[11px]"
                              style={{ color: missing ? 'var(--warn)' : 'var(--ink-secondary)' }}
                            >
                              {missing
                                ? '路径失效'
                                : d
                                  ? `${d.series.episodes.length} 集 · ${d.entities.filter(e => e.kind === 'Character').length} 角色`
                                  : '读取中…'}
                            </span>
                            {d && !missing && (
                              <AvatarStack seriesId={row.seriesId} entities={d.entities.filter(e => e.kind === 'Character')} max={3} size="sm" />
                            )}
                          </div>
                        </div>
                        <div
                          className="mt-2.5 truncate px-2 text-[14px] font-medium"
                          style={{ color: 'var(--ink-primary)' }}
                          title={row.name}
                        >
                          {row.name}
                        </div>
                        <div className="vf-tabular mt-1 px-2 text-xs" style={{ color: 'var(--ink-muted)' }}>
                          {formatDate(d?.series.updatedAt ?? row.lastOpenedAt, '-')}
                        </div>
                      </div>
                    );
                  })}

                  {/* Standalone / filtered episode cards */}
                  {filteredRootEpisodes.map((item) =>
                    renderEpisodeCard(item, {
                      variant: 'projects',
                      showSeriesHint: Boolean(projectSearch.trim()),
                    }),
                  )}
                </div>

                <div className="pb-4 pt-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                  没有更多了
                </div>
              </>
            ) : filteredTrash.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-28 text-center">
                <Trash2 className="h-6 w-6" style={{ color: 'var(--ink-muted)', opacity: 0.6 }} />
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {projectSearch.trim() ? '回收站中没有匹配的项目' : '回收站为空'}
                </p>
              </div>
            ) : (
              <div
                className="overflow-hidden rounded-2xl"
                style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
              >
                {filteredTrash.map((entry, idx) => (
                  <div
                    key={entry.key}
                    className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
                    style={{ borderTop: idx === 0 ? 'none' : '1px solid var(--line-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="truncate text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {entry.record.title}
                      </div>
                      <div className="vf-tabular mt-0.5 flex flex-wrap items-center gap-2 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        <span>{entry.seriesName}</span>
                        <span>·</span>
                        <span>{entry.record.shotCount} 镜</span>
                        <span>·</span>
                        <span>删除于 {formatDate(entry.record.trashedAt, '-')}</span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleRestore(entry.seriesId, entry.record.episodeId)}
                        className="vf-btn-dark h-8 px-3 text-[11px]"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>恢复</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handlePurge(entry.seriesId, entry.record.episodeId)}
                        className="vf-btn-outline h-8 px-3 text-[11px]"
                        style={{ color: 'var(--err)' }}
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>彻底删除</span>
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 3. INBOX (未归类) */}
        {section === 'inbox' && (
          <div className="space-y-5 px-6 py-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <h1 className="text-[15px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  未归类
                </h1>
                <span className="vf-tabular text-xs" style={{ color: 'var(--ink-muted)' }}>
                  ({inboxEpisodes.length})
                </span>
              </div>
              <div className="flex items-center gap-2">
                <SearchBox value={projectSearch} onChange={setProjectSearch} placeholder="搜索项目" variant="filled" />
                <button type="button" onClick={() => onOpenNewEpisode(null)} className="vf-btn-dark h-8 px-3 text-xs">
                  <Plus className="h-3.5 w-3.5" />
                  <span>新建项目</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
              <StartCreateCard onClick={() => onOpenNewEpisode(null)} />
              {filteredInboxEpisodes.map((item) =>
                renderEpisodeCard(item, { variant: 'projects', showSeriesHint: false }),
              )}
            </div>

            <div className="pb-4 pt-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
              {filteredInboxEpisodes.length === 0 ? '暂无未归类项目' : '没有更多了'}
            </div>
          </div>
        )}

        {/* 4. FOLDER (单个系列文件夹内 — 方案 A+) — LibTV libtv-01-current.png */}
        {section === 'folder' &&
          (activeFolderDetail ? (
            <div className="space-y-5 px-6 py-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2 text-[15px]">
                  <button
                    type="button"
                    onClick={() => {
                      setTrashView(false);
                      onSectionChange('projects');
                    }}
                    className="shrink-0 cursor-pointer transition-opacity hover:opacity-80"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    全部项目
                  </button>
                  <span style={{ color: 'var(--ink-muted)' }}>/</span>
                  <h1 className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {activeFolderDetail.series.name}
                  </h1>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <SearchBox value={projectSearch} onChange={setProjectSearch} placeholder="搜索项目" variant="filled" />
                  <button type="button" onClick={onImportOpenTv} className="vf-btn-dark h-8 px-3 text-xs">
                    导入 OpenTV
                  </button>
                  <button type="button" onClick={onExportZip} className="vf-btn-dark h-8 px-3 text-xs">
                    <Archive className="h-3.5 w-3.5" />
                    <span>打包</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onOpenNewEpisode(activeFolderDetail.series.id)}
                    className="vf-btn-dark h-8 px-3 text-xs"
                  >
                    <span>新建项目</span>
                  </button>
                </div>
              </div>

              {/* Scheme A+ Segmented Row */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div
                  className="inline-flex gap-1 rounded-xl p-1 text-xs"
                  style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-subtle)' }}
                >
                  <button
                    type="button"
                    onClick={() => setFolderTab('episodes')}
                    className="cursor-pointer rounded-lg px-3.5 py-1 font-medium transition-colors"
                    style={{
                      background: folderTab === 'episodes' ? 'var(--bg-btn-dark)' : 'transparent',
                      color: folderTab === 'episodes' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                    }}
                  >
                    剧集 ({activeFolderDetail.series.episodes.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setFolderTab('library')}
                    className="flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1 font-medium transition-colors"
                    style={{
                      background: folderTab === 'library' ? 'var(--bg-btn-dark)' : 'transparent',
                      color: folderTab === 'library' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                    }}
                  >
                    <Layers className="h-3.5 w-3.5" />
                    <span>共享库</span>
                  </button>
                </div>

                <button
                  type="button"
                  onClick={() =>
                    onOpenLibraryTab(
                      activeFolderDetail.series.id,
                      activeFolderDetail.series.name,
                      librarySubTab,
                    )
                  }
                  className="vf-btn-ghost px-2.5 py-1.5 text-xs"
                >
                  <span>在标签页打开共享库</span>
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {folderTab === 'episodes' ? (
                <div className="space-y-5">
                  {/* Compact Pinned Shared Assets Strip */}
                  <div
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl px-4 py-2.5"
                    style={{
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--line-subtle)',
                    }}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-3">
                      <span
                        className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <Layers className="h-3.5 w-3.5" style={{ color: 'var(--accent-edge)' }} />
                        <span>共享库</span>
                      </span>

                      <button
                        type="button"
                        onClick={() => jumpToLibrarySub('entities')}
                        className="cursor-pointer transition-opacity hover:opacity-85"
                        title="管理角色与声线"
                      >
                        <AvatarStack
                          seriesId={activeFolderDetail.series.id}
                          entities={activeFolderDetail.entities}
                          max={4}
                        />
                      </button>

                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <button
                          type="button"
                          onClick={() => jumpToLibrarySub('entities')}
                          className="vf-pill cursor-pointer gap-1 transition-opacity hover:opacity-85"
                        >
                          <Users className="h-3 w-3" style={{ color: 'var(--ink-muted)' }} />
                          <span>{activeFolderDetail.entities.filter(e => e.kind === 'Character').length} 角色</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => jumpToLibrarySub('scenes')}
                          className="vf-pill cursor-pointer gap-1 transition-opacity hover:opacity-85"
                        >
                          <ImageIcon className="h-3 w-3" style={{ color: 'var(--ink-muted)' }} />
                          <span>{activeFolderDetail.sceneAssets.length} 场景</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => jumpToLibrarySub('broll')}
                          className="vf-pill cursor-pointer gap-1 transition-opacity hover:opacity-85"
                        >
                          <Clapperboard className="h-3 w-3" style={{ color: 'var(--ink-muted)' }} />
                          <span>{activeFolderDetail.brollAssets.length} 空镜</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => jumpToLibrarySub('bible')}
                          className="vf-pill cursor-pointer gap-1 transition-opacity hover:opacity-85"
                        >
                          <BookOpen className="h-3 w-3" style={{ color: 'var(--ink-muted)' }} />
                          <span>{activeFolderDetail.bibleExcerpt.trim() ? '圣经已写' : '圣经待写'}</span>
                        </button>
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setFolderTab('library')}
                        className="vf-btn-dark px-2.5 py-1 text-[11px]"
                      >
                        管理
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onOpenLibraryTab(
                            activeFolderDetail.series.id,
                            activeFolderDetail.series.name,
                            librarySubTab,
                          )
                        }
                        title="在新标签页打开共享库"
                        className="vf-btn-ghost h-7 w-7 p-0"
                      >
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* 5-col grid starting with + 开始创作 */}
                  <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                    <StartCreateCard onClick={() => onOpenNewEpisode(activeFolderDetail.series.id)} />
                    {folderEpisodes.map((item) =>
                      renderEpisodeCard(item, { variant: 'projects', showSeriesHint: false }),
                    )}
                  </div>

                  <div className="pb-4 pt-12 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {folderEpisodes.length === 0 ? '暂无项目' : '没有更多了'}
                  </div>
                </div>
              ) : (
                <div className="-mx-6 -mb-6">
                  <CastingGalleryView
                    detail={activeFolderDetail}
                    activeSubTab={librarySubTab}
                    onSubTabChange={setLibrarySubTab}
                    onRefresh={onRefreshSeriesDetail}
                    hideSubTabs={false}
                  />
                </div>
              )}
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center gap-3 px-6 py-28 text-center">
              <Folder className="h-6 w-6" style={{ color: 'var(--ink-muted)' }} />
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                未找到所选系列文件夹
              </p>
              <button type="button" onClick={() => onSectionChange('projects')} className="vf-btn-dark h-8 px-3 text-xs">
                返回全部项目
              </button>
            </div>
          ))}

        {/* 5. ASSETS (资产) — LibTV libtv-04-assets.png */}
        {section === 'assets' && (
          <div className="space-y-6 px-8 py-7 xl:px-16">
            {/* Horizontal text tabs (no pills) */}
            <div className="flex flex-wrap items-center gap-6 text-[15px]">
              {(
                [
                  ['all', '全部共享'],
                  ['entities', '角色与声线'],
                  ['batches', '选角画廊'],
                  ['scenes', '场景底图'],
                  ['broll', '空镜素材'],
                  ['bible', '视觉圣经'],
                ] as const
              ).map(([key, label]) => {
                const active = assetTab === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setAssetTab(key)}
                    className={`cursor-pointer transition-colors ${active ? 'font-semibold' : 'font-normal hover:text-[var(--ink-secondary)]'}`}
                    style={{ color: active ? 'var(--ink-primary)' : 'var(--ink-muted)' }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* Second row: pill filters + series folder select */}
            <div className="flex flex-wrap items-center justify-between gap-3">
              {assetTab === 'all' || assetTab === 'scenes' || assetTab === 'broll' ? (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  {(
                    [
                      ['all', '全部', assetCounts.all],
                      ['image', '图片', assetCounts.image],
                      ['video', '视频', assetCounts.video],
                      ['audio', '音频', assetCounts.audio],
                    ] as const
                  ).map(([key, label, count]) => {
                    const active = assetMediaFilter === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => setAssetMediaFilter(key)}
                        className="vf-tabular h-8 cursor-pointer rounded-full px-3.5 py-1 transition-colors"
                        style={{
                          background: active ? 'var(--bg-btn-dark)' : 'transparent',
                          color: active ? 'var(--ink-primary)' : 'var(--ink-muted)',
                        }}
                      >
                        {label} <span className="ml-0.5 opacity-80">{count}</span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  {embeddedCastingDetail
                    ? `当前系列：${embeddedCastingDetail.series.name}`
                    : '请先创建系列文件夹'}
                </div>
              )}

              <div className="flex items-center gap-2">
                <SlidersHorizontal className="h-3.5 w-3.5" style={{ color: 'var(--ink-muted)' }} />
                <select
                  value={assetSeriesFilter}
                  onChange={(e) => setAssetSeriesFilter(e.target.value)}
                  className="h-8 rounded-lg px-2.5 text-xs outline-none"
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--line-default)',
                    color: 'var(--ink-secondary)',
                  }}
                >
                  <option value="all">全部系列</option>
                  {folders
                    .filter((f) => f.status === 'ok')
                    .map((f) => (
                      <option key={f.seriesId} value={f.seriesId}>
                        {f.name}
                      </option>
                    ))}
                </select>
              </div>
            </div>

            {assetTab === 'entities' || assetTab === 'batches' || assetTab === 'bible' ? (
              embeddedCastingDetail ? (
                <div className="-mx-6 -mb-6">
                  <CastingGalleryView
                    detail={embeddedCastingDetail}
                    activeSubTab={assetTab}
                    onRefresh={onRefreshAll}
                    hideSubTabs
                  />
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center gap-3 py-28 text-center">
                  <FolderOpen className="h-6 w-6" style={{ color: 'var(--ink-muted)', opacity: 0.7 }} />
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    还没有可用的系列文件夹，创建后即可管理共享角色、选角画廊与视觉圣经
                  </p>
                  <button type="button" onClick={onOpenNewSeries} className="vf-btn-dark h-8 px-3 text-xs">
                    新建文件夹
                  </button>
                </div>
              )
            ) : visibleAssets.length === 0 ? (
              <div className="flex min-h-[calc(100vh-230px)] flex-col items-center justify-center gap-2.5 text-center">
                <Layers className="h-6 w-6" style={{ color: 'var(--ink-muted)', opacity: 0.7 }} />
                <p className="text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
                  暂无共享资产
                </p>
                <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  在系列文件夹的共享库中导入场景底图、空镜视频或角色参考图后会在此汇总
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                {visibleAssets.map((item) => {
                  const usages = assetUsages[item.key];
                  const usageCount = usages?.length ?? 0;
                  const usageTitle =
                    usages && usages.length > 0
                      ? usages.map((u) => `${u.episodeTitle} · ${u.nodeTitle}`).join('\n')
                      : '当前未被画布节点引用';
                  return (
                    <div key={item.key} className="flex flex-col">
                      <div
                        className="relative aspect-[16/9] w-full overflow-hidden rounded-xl"
                        style={{
                          background: 'var(--bg-hover)',
                          border: '1px solid var(--line-default)',
                        }}
                      >
                        {item.mediaType === 'image' ? (
                          <img
                            src={createMediaUrl(item.seriesId, item.relPath)}
                            alt={item.name}
                            className="h-full w-full object-cover"
                          />
                        ) : item.mediaType === 'video' ? (
                          <video
                            src={createMediaUrl(item.seriesId, item.relPath)}
                            muted
                            preload="metadata"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 px-3">
                            <Music className="h-6 w-6" style={{ color: 'var(--port-audio)' }} />
                            <audio
                              controls
                              src={createMediaUrl(item.seriesId, item.relPath)}
                              className="h-7 w-full"
                            />
                          </div>
                        )}
                        <span
                          className="absolute left-2 top-2 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[10px]"
                          style={{
                            background: 'var(--bg-glass-strong)',
                            color: 'var(--ink-secondary)',
                            border: '1px solid var(--line-subtle)',
                          }}
                        >
                          {item.mediaType === 'image' ? (
                            <ImageIcon className="h-2.5 w-2.5" />
                          ) : item.mediaType === 'video' ? (
                            <Video className="h-2.5 w-2.5" />
                          ) : (
                            <Music className="h-2.5 w-2.5" />
                          )}
                          <span>{item.entityLabel ?? (item.source === 'scene' ? '场景' : item.source === 'broll' ? '空镜' : '音频')}</span>
                        </span>
                      </div>

                      <div className="mt-2 truncate text-[12px] font-medium" style={{ color: 'var(--ink-primary)' }} title={item.name}>
                        {item.name}
                      </div>
                      <div className="mt-1 flex items-center justify-between gap-2 text-[10px]">
                        <button
                          type="button"
                          onClick={() => openFolderView(item.seriesId)}
                          className="truncate cursor-pointer transition-colors hover:text-[var(--ink-primary)]"
                          style={{ color: 'var(--ink-muted)' }}
                        >
                          {item.seriesName}
                        </button>
                        <span
                          title={usageTitle}
                          className="vf-tabular inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0.5"
                          style={{
                            background: usageCount > 0 ? 'var(--accent-edge-soft)' : 'var(--bg-chip)',
                            color: usageCount > 0 ? 'var(--accent-edge)' : 'var(--ink-muted)',
                          }}
                        >
                          <Link2 className="h-2.5 w-2.5" />
                          <span>引用 {usageCount} 处</span>
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {/* 6. PLUGINS (插件扩展) — LibTV libtv-05-plugins.png */}
        {section === 'plugins' && (
          <div className="space-y-7 px-6 py-6">
            {/* Top Banner: 外部模型配置 */}
            <div className="vf-hero-dots vf-plugin-banner flex min-h-[92px] flex-wrap items-center justify-between gap-4 rounded-2xl px-6 py-5">
              <div className="flex items-center gap-3.5">
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--line-default)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <Box className="h-5 w-5" />
                </div>
                <div>
                  <h1 className="text-[15px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    外部模型配置
                  </h1>
                  <p className="mt-0.5 text-xs" style={{ color: 'var(--ink-secondary)' }}>
                    支持接入第三方模型 API、Google Colab GPU 与本地部署模型
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onSectionChange('settings')}
                className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-4 text-xs font-medium transition-opacity hover:opacity-90"
                style={{
                  background: 'var(--cta-primary-bg)',
                  color: 'var(--cta-primary-fg)',
                }}
              >
                <span>前往设置</span>
                <ArrowUpRight className="h-3.5 w-3.5" />
              </button>
            </div>

            {/* Agent 与算力应用 */}
            <section className="space-y-3.5">
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  Agent 与算力应用
                </h2>
                <button
                  type="button"
                  onClick={() => onSectionChange('settings')}
                  className="vf-btn-ghost px-2.5 py-1 text-xs"
                >
                  <SlidersHorizontal className="h-3.5 w-3.5" />
                  <span>管理</span>
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {pluginCards.map(({ id, name, desc, statusLabel, connected, Icon, onConfigure }, index) => (
                  <div
                    key={id}
                    className="flex min-h-[76px] items-center justify-between gap-3 rounded-2xl border px-4 py-3 transition-colors hover:border-[var(--line-strong)]"
                    style={{
                      background: 'var(--bg-surface)',
                      borderColor: 'var(--line-default)',
                    }}
                  >
                    <div className="flex min-w-0 items-center gap-3">
                      <div
                        className="vf-extension-icon flex h-11 w-11 shrink-0 items-center justify-center rounded-xl"
                        data-tone={index}
                      >
                        <Icon className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                            {name}
                          </span>
                          <span
                            className="inline-flex shrink-0 items-center gap-1 rounded-full px-1.5 py-0 text-[10px]"
                            style={{
                              background: connected ? 'var(--ok-soft)' : 'var(--bg-chip)',
                              color: connected ? 'var(--ok)' : 'var(--ink-muted)',
                            }}
                          >
                            <span
                              className="h-1.5 w-1.5 rounded-full"
                              style={{ background: connected ? 'var(--ok)' : 'var(--ink-muted)' }}
                            />
                            <span>{statusLabel}</span>
                          </span>
                        </div>
                        <p className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--ink-muted)' }} title={desc}>
                          {desc}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={onConfigure}
                      className="h-8 shrink-0 cursor-pointer rounded-lg px-3.5 text-xs font-medium transition-opacity hover:opacity-90"
                      style={
                        connected
                          ? {
                              background: 'var(--bg-btn-dark)',
                              color: 'var(--ink-primary)',
                              border: '1px solid var(--line-default)',
                            }
                          : {
                              background: 'var(--cta-primary-bg)',
                              color: 'var(--cta-primary-fg)',
                            }
                      }
                    >
                      配置
                    </button>
                  </div>
                ))}
              </div>
            </section>

            {/* Compact Skills Preview */}
            <section className="space-y-3.5">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-[15px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  技能广场
                </h2>
                <button
                  type="button"
                  onClick={() => onSectionChange('skills')}
                  className="vf-btn-ghost px-2.5 py-1 text-xs"
                >
                  <span>查看全部 {skills.length} 个技能</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>

              {renderSkillBrowser(6)}
            </section>
          </div>
        )}

        {/* 7. SKILLS (技能广场) — LibTV libtv-05-plugins.png lower half */}
        {section === 'skills' && (
          <div className="space-y-5 px-6 py-6">
            <h1 className="text-[18px] font-medium" style={{ color: 'var(--ink-primary)' }}>
              技能广场
            </h1>

            {renderSkillBrowser()}
          </div>
        )}

        {/* 8. TEMPLATES (模板库) */}
        {section === 'templates' && (
          <div className="space-y-5 px-6 py-6">
            <div>
              <h1 className="text-[18px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                模板库
              </h1>
              <p className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
                一键套用内置或当前系列的自定义工作流模板，快速创建新剧集画布。
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {templateCategories.map((cat) => {
                  const active = templateCategory === cat;
                  return (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setTemplateCategory(cat)}
                      className="cursor-pointer rounded-full px-3.5 py-1 transition-colors"
                      style={{
                        background: active ? 'var(--bg-btn-dark)' : 'transparent',
                        border: `1px solid ${active ? 'var(--line-default)' : 'var(--line-subtle)'}`,
                        color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                      }}
                    >
                      {cat}
                    </button>
                  );
                })}
              </div>

              <SearchBox value={templateSearch} onChange={setTemplateSearch} placeholder="搜索模板" variant="filled" />
            </div>

            {filteredTemplates.length === 0 ? (
              <div
                className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed px-6 py-20 text-center"
                style={{ borderColor: 'var(--line-default)' }}
              >
                <LayoutTemplate className="h-5 w-5" style={{ color: 'var(--ink-muted)', opacity: 0.7 }} />
                <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                  暂无匹配的工作流模板
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {filteredTemplates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="flex flex-col justify-between gap-4 rounded-2xl p-5 transition-colors hover:border-[var(--line-strong)]"
                    style={{
                      background: 'var(--bg-surface)',
                      border: '1px solid var(--line-default)',
                    }}
                  >
                    <div className="space-y-3">
                      {/* Compact visual DAG preview */}
                      <div
                        className="flex min-h-[84px] flex-wrap content-center items-center gap-1.5 rounded-xl p-3"
                        style={{
                          background: 'var(--bg-canvas)',
                          border: '1px solid var(--line-subtle)',
                        }}
                      >
                        {tpl.nodes.slice(0, 6).map((n) => (
                          <span
                            key={n.id}
                            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[10px]"
                            style={{
                              background: 'var(--bg-elevated)',
                              border: '1px solid var(--line-default)',
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            <Workflow className="h-2.5 w-2.5" style={{ color: 'var(--accent-edge)' }} />
                            <span className="max-w-[96px] truncate">{n.title}</span>
                          </span>
                        ))}
                        {tpl.nodes.length > 6 && (
                          <span className="vf-tabular text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                            +{tpl.nodes.length - 6}
                          </span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {tpl.aspectRatio && (
                          <span className="vf-pill vf-tabular font-mono text-[10px]">{tpl.aspectRatio}</span>
                        )}
                        <span className="vf-pill vf-tabular text-[10px]">{tpl.nodes.length} 节点</span>
                        <span
                          className="rounded-full px-2 py-0.5 text-[10px]"
                          style={
                            tpl.builtIn
                              ? { background: 'var(--accent-edge-soft)', color: 'var(--accent-edge)' }
                              : { background: 'var(--bg-chip)', color: 'var(--ink-secondary)' }
                          }
                        >
                          {tpl.builtIn ? '内置' : '自定义'}
                        </span>
                      </div>

                      <div>
                        <h3 className="text-[14px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {tpl.name}
                        </h3>
                        <p className="mt-1 line-clamp-3 text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                          {tpl.description}
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => onApplyTemplateToNewEpisode?.(tpl.id)}
                      className="vf-btn-primary h-9 w-full text-xs"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>使用模板创建</span>
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* 9. REMAKE & INTERACTIVE entry pages */}
        {(section === 'remake' || section === 'interactive') && (
          <div className="space-y-6 px-6 py-6">
            <div className="vf-hero-dots flex flex-wrap items-center justify-between gap-4 rounded-2xl px-6 py-6">
              <div className="flex items-start gap-3.5">
                <div
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                  style={{
                    background: 'var(--bg-surface)',
                    border: '1px solid var(--line-default)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  {section === 'remake' ? <Film className="h-5 w-5" /> : <GitBranch className="h-5 w-5" />}
                </div>
                <div>
                  <h1 className="text-[18px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {section === 'remake' ? '短剧改编' : '互动影游'}
                  </h1>
                  <p className="mt-1 text-xs leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                    {section === 'remake'
                      ? '导入参考视频自动切分镜头、抽取关键帧并改写分镜提示词，一键编译至无限画布。'
                      : '编排多分支剧情节点、选项跳转与结局，实时校验可达性并支持导出独立 HTML / ZIP。'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => onOpenNewEpisode(null)}
                className="vf-btn-primary h-9 shrink-0 px-4 text-xs"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建剧集并开始</span>
              </button>
            </div>

            <section className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-[15px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                  选择最近剧集
                </h2>
                <SearchBox value={homeSearch} onChange={setHomeSearch} placeholder="搜索项目" variant="filled" />
              </div>

              {filteredHomeEpisodes.length === 0 ? (
                <div
                  className="flex flex-col items-center justify-center gap-3 rounded-2xl border border-dashed px-6 py-20 text-center"
                  style={{ borderColor: 'var(--line-default)' }}
                >
                  <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                    {homeSearch.trim() ? '没有匹配的剧集' : '还没有可用剧集，点击右上角新建剧集即可进入工作台'}
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                  {filteredHomeEpisodes.map((item) => (
                    <div
                      key={item.key}
                      className="flex flex-col overflow-hidden rounded-2xl transition-colors hover:border-[var(--line-strong)]"
                      style={{
                        background: 'var(--bg-surface)',
                        border: '1px solid var(--line-default)',
                      }}
                    >
                      <div
                        className="relative aspect-[16/9] w-full overflow-hidden"
                        style={{ background: 'var(--bg-hover)' }}
                      >
                        {epCovers[item.key] ? (
                          <img
                            src={epCovers[item.key]!}
                            alt={item.episode.title}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="flex h-full w-full items-center justify-center">
                            {section === 'remake' ? (
                              <Film className="h-6 w-6" style={{ color: 'var(--ink-muted)', opacity: 0.5 }} />
                            ) : (
                              <GitBranch className="h-6 w-6" style={{ color: 'var(--ink-muted)', opacity: 0.5 }} />
                            )}
                          </div>
                        )}
                      </div>
                      <div className="flex flex-1 flex-col justify-between gap-3 p-3.5">
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
                            {item.episode.title}
                          </div>
                          <div className="vf-tabular mt-0.5 truncate text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            {item.seriesName} · {formatDate(item.episode.updatedAt, '/')}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => openWorkbench(item, section)}
                          className="vf-btn-dark h-8 w-full text-xs"
                        >
                          <Play className="h-3 w-3" />
                          <span>{section === 'remake' ? '进入拉片改片' : '进入互动影游'}</span>
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* 10. USAGE & SETTINGS */}
        {section === 'usage' && <UsageView activeSeriesId={activeSeriesId} />}

        {section === 'settings' && (
          <SettingsView
            health={health}
            providers={providers}
            ffmpegStatus={ffmpegStatus}
            themeMode={themeMode}
            onThemeChange={onThemeChange}
            onOpenColabHub={onOpenColabHub}
            onRefreshAll={onRefreshAll}
          />
        )}
      </main>
    </div>
  );
}

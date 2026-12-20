import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUp,
  AtSign,
  Box,
  Check,
  ChevronDown,
  ChevronRight,
  Clapperboard,
  Crosshair,
  FileText,
  Film,
  Grid3x3,
  Image as ImageIcon,
  Link2,
  Minus,
  PanelRight,
  Play,
  Plus,
  Send,
  Slash,
  SlidersHorizontal,
  Square,
  Users,
  Volume2,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {studioIntent,type SpaceLaunch} from '@shared/space/types';
import { AgentPicker } from './director/AgentPicker';
import {
  activeIntent,
  targetShot,
  writerOnly,
  defaultRoute,
  threadRoute,
  type DirectMode,
  type Route,
} from '@shared/director-choice';
import type { FrameScope } from '@shared/keyframes';
import { DirectorMessage } from './DirectorMessage';
import { DirectorInteraction } from './DirectorInteraction';
import type { InteractionRequestEnvelope } from '@pigcode/agent-native';
import type {
  AgentInstanceRecord,
  CanvasNode,
  DirectorEventRecord,
  DirectorThreadRecord,
  SeriesDetail,
  SkillInfo,
  SpendApprovalRequest,
} from '@shared/studio-types';

import FrameDesk from './director/FrameDesk';
import { RevisionEditor } from './director/RevisionEditor';
const SUGGESTION_ROWS: Array<{
  label: string;
  prompt: string;
  Icon: typeof Clapperboard;
}> = [
  {
    label: '拆解剧本生成分镜',
    prompt: '请根据当前剧本与视觉圣经，拆解本集为 4–6 个有起承转合的连贯镜头并写入画布。',
    Icon: Clapperboard,
  },
  {
    label: '生成角色三视图',
    prompt: '请检查系列角色库，为缺少主图或三视图的角色规划定妆与一致性提示词方案。',
    Icon: Users,
  },
  {
    label: '检查画布连线与引用',
    prompt: '请调用 studio_get_context 检查当前画布连线、镜头时长建议、参考图与声线锚点完整性。',
    Icon: Link2,
  },
  {
    label: '规划九宫格分镜',
    prompt: '请为当前场景规划一组九宫格多机位分镜（远景/中景/近景/反打），保持人物与光线一致。',
    Icon: Grid3x3,
  },
];

const SLASH_COMMANDS = [
  {
    cmd: '/拆剧本',
    desc: '按起承转合拆解分集镜头',
    prompt: '请根据当前剧本与视觉圣经，拆解本集为 4–6 个连贯镜头并写入画板。',
    skillMatch: 'studio-short-drama',
  },
  {
    cmd: '/角色三视图',
    desc: '规划角色一致设定与定妆提示词',
    prompt: '请检查系列角色库，为缺少三视图/主图的角色生成定妆提示词方案。',
    skillMatch: 'studio-flow-casting',
  },
  {
    cmd: '/九宫格分镜',
    desc: '批量规划同场多机位分镜表',
    prompt: '请为当前场景规划一组多机位分镜（远景/中景/近景/反打），保持人物与光线一致。',
    skillMatch: 'studio-sitcom-director',
  },
  {
    cmd: '/检查引用完整性',
    desc: '校验台词时长、<Picture N>/<Audio N>',
    prompt: '请调用 studio_get_context 检查当前所有镜头的时长建议、参考图与声线锚点是否完整。',
    skillMatch: '',
  },
];

function NodeKindMiniIcon({ kind }: { kind: string }) {
  switch (kind) {
    case 'Video':
      return <Play className="h-3 w-3 shrink-0" fill="currentColor" />;
    case 'Image':
      return <ImageIcon className="h-3 w-3 shrink-0" />;
    case 'Audio':
      return <Volume2 className="h-3 w-3 shrink-0" />;
    case 'Director':
      return <Clapperboard className="h-3 w-3 shrink-0" />;
    case 'Stage3D':
      return <Box className="h-3 w-3 shrink-0" />;
    case 'ColabPlugin':
      return <Zap className="h-3 w-3 shrink-0" />;
    case 'Editor':
      return <Film className="h-3 w-3 shrink-0" />;
    default:
      return <FileText className="h-3 w-3 shrink-0" />;
  }
}

function AssistantMessageBubble({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const trimmed = text.trim();
  const braceIdx = trimmed.indexOf('{');
  const isLongJson = trimmed.length > 220 && braceIdx >= 0 && braceIdx < 48 && trimmed.endsWith('}');

  if (!isLongJson) {
    return (
      <div
        className="whitespace-pre-wrap break-words leading-relaxed [overflow-wrap:anywhere]"
        style={{ color: 'var(--ink-primary)' }}
      >
        <DirectorMessage text={text} />
      </div>
    );
  }

  const label = trimmed.slice(0, braceIdx).replace(/[:：\s]+$/, '') || '返回数据';
  let pretty = trimmed.slice(braceIdx);
  try {
    pretty = JSON.stringify(JSON.parse(pretty), null, 2);
  } catch {
    // keep raw payload
  }

  return (
    <div
      className="overflow-hidden rounded-xl text-[11px]"
      style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left"
        style={{ color: 'var(--ink-secondary)' }}
      >
        <span className="truncate font-mono">{label}（结构化结果）</span>
        <span className="flex shrink-0 items-center gap-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
          <span>{expanded ? '收起' : '展开'}</span>
          {expanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
      </button>
      {expanded && (
        <pre
          className="max-h-56 overflow-auto whitespace-pre-wrap break-all p-2.5 font-mono text-[10px] leading-relaxed"
          style={{
            borderTop: '1px solid var(--line-subtle)',
            color: 'var(--ink-muted)',
          }}
        >
          {pretty}
        </pre>
      )}
    </div>
  );
}

function ToolEventCard({
  ev,
  nodes,
  onFocusNode,
}: {
  ev: DirectorEventRecord;
  nodes: CanvasNode[];
  onFocusNode: (nodeId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const p = (ev.payload ?? {}) as Record<string, unknown>;
  const toolName = String(p.toolName ?? '工具调用');
  const rawJson = JSON.stringify(p, null, 2);
  const matchedNode = nodes.find((n) => rawJson.includes(n.id));

  return (
    <div
      className="overflow-hidden rounded-xl text-[11px]"
      style={{ background: 'var(--bg-elevated)', border: '1px solid var(--line-subtle)' }}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-1.5 text-left"
        style={{ color: 'var(--ink-secondary)' }}
      >
        <span className="flex min-w-0 items-center gap-1.5 font-mono">
          <Wrench className="h-3 w-3 shrink-0" style={{ color: 'var(--accent-edge)' }} />
          <span className="truncate">{toolName}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {matchedNode && (
            <span
              role="button"
              tabIndex={0}
              onClick={(e) => {
                e.stopPropagation();
                onFocusNode(matchedNode.id);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onFocusNode(matchedNode.id);
                }
              }}
              className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px]"
              style={{ background: 'var(--accent-edge-soft)', color: 'var(--accent-edge)' }}
            >
              <Crosshair className="h-2.5 w-2.5" />
              定位
            </span>
          )}
          {open ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </span>
      </button>
      {open && (
        <pre
          className="max-h-40 overflow-auto p-2.5 font-mono text-[10px] leading-relaxed"
          style={{
            background: 'var(--bg-canvas)',
            borderTop: '1px solid var(--line-subtle)',
            color: 'var(--ink-muted)',
          }}
        >
          {rawJson}
        </pre>
      )}
    </div>
  );
}

export function DirectorPanel({
  detail,
  episodeId,
  canvasNodes,
  canvasId,
  selectedNodeId,
  embedded = false,
  docked = false,
  initialPrompt = null,
  onInitialPromptConsumed,
  onToggleDock,
  onFocusNode,
  onCollapse,
  onCanvasRefresh,
  onStage,
  onReview,
  onSettings,
  onStudioTask,
}: {
  onStage?: (id: string, references?: boolean) => void;
  onReview?: (id: string) => void;
  onSettings?: () => void;
  onStudioTask?:(options:SpaceLaunch)=>void;
  detail: SeriesDetail;
  episodeId: string;
  canvasNodes: CanvasNode[];
  canvasId?: string;
  selectedNodeId: string | null;
  embedded?: boolean;
  docked?: boolean;
  initialPrompt?: string | null;
  onInitialPromptConsumed?: () => void;
  onToggleDock?: () => void;
  onFocusNode: (nodeId: string) => void;
  onCollapse?: () => void;
  onCanvasRefresh: () => Promise<void>;
}) {
  const seriesId = detail.series.id;
  const [instances, setInstances] = useState<AgentInstanceRecord[]>([]);
  const [threads, setThreads] = useState<DirectorThreadRecord[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [events, setEvents] = useState<DirectorEventRecord[]>([]);
  const [skills, setSkills] = useState<SkillInfo[]>([]);
  const [selectedSkills, setSelectedSkills] = useState<string[]>([]);
  const [autoApproveSpend, setAutoApproveSpend] = useState(false);
  const [maxCuPerTurn, setMaxCuPerTurn] = useState(5);
  const [maxUsdPerTurn, setMaxUsdPerTurn] = useState(1);
  const [threadMenuOpen, setThreadMenuOpen] = useState(false);
  const [nextInstanceId, setNextInstanceId] = useState('');
  const [choice, setChoice] = useState<Route>();
  const [creation, mode] = useState<DirectMode>('chat');
  const [source, chooseSource] = useState('');
  const [lock, setLock] = useState<'free' | 'actions' | 'dialogue'>('free');
  const [facts, setFacts] = useState('');
  const [useBible, withBible] = useState(false);
  const [stills, setStills] = useState<{ scope: FrameScope; key?: string; note?: string }>();
  const [phase, progress] = useState('');
  const cancel = useRef(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [mentionOpen, setMentionOpen] = useState(false);
  const [slashOpen, setSlashOpen] = useState(false);
  const [dismissedNodeKey, setDismissedNodeKey] = useState<string | null>(null);
  const [prompt, setPrompt] = useState('');
  const [startError, setStartError] = useState('');
  const [serverBusy, setRunning] = useState(false);
  const [routing, connect] = useState(false);
  const [ready, prepare] = useState(false);
  const [loaded, loadedThreads] = useState(false);
  const running = serverBusy || !!phase || routing;
  const [pendingInteractions, setPendingInteractions] = useState<InteractionRequestEnvelope[]>([]);
  const [pendingSpend, setPendingSpend] = useState<SpendApprovalRequest[]>([]);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const consumedPromptRef = useRef<string | null>(null);

  const selectedNode = canvasNodes.find((n) => n.id === selectedNodeId) ?? null;
  const attachSelectedNode = Boolean(selectedNode && dismissedNodeKey !== selectedNode.id);
  const activeThread = threads.find((t) => t.threadId === activeThreadId) ?? null;
  const availableAgents = instances.filter((instance) => instance.enabled);
  const nextAgent =
    availableAgents.find((instance) => instance.instanceId === nextInstanceId) ??
    availableAgents.find((instance) => instance.isDefault) ??
    availableAgents[0];
  const currentAgent = activeThread
    ? instances.find((instance) => instance.instanceId === activeThread.instanceId)
    : nextAgent;

  const pickedRoute = activeThread ? threadRoute(activeThread) : (choice ?? defaultRoute(nextAgent));
  const scripts = canvasNodes.filter((n) => n.kind === 'Script' || n.kind === 'Text');
  const currentScript =
    source === 'new'
      ? undefined
      : (scripts.find((n) => n.id === source) ??
        scripts.find((n) => n.id === selectedNodeId) ??
        scripts.filter((n) => n.kind === 'Script').at(-1) ??
        scripts.at(-1));
  const applyRoute = async (next: Route) => {
    const updated = activeThread
      ? await window.videoflow.switchDirectorRoute(activeThread.threadId, next)
      : null;
    if (updated) setThreads((rows) => rows.map((n) => (n.threadId === updated.threadId ? updated : n)));
    setChoice(next);
    setNextInstanceId(next.instanceId);
    setStartError('');
  };
  useEffect(
    () => () => {
      cancel.current = true;
    },
    [],
  );
  const groupedSkills = useMemo(() => {
    const map = new Map<string, SkillInfo[]>();
    for (const sk of skills) {
      const cat = sk.category?.trim() || '通用技能';
      const list = map.get(cat) ?? [];
      list.push(sk);
      map.set(cat, list);
    }
    return Array.from(map.entries());
  }, [skills]);

  useEffect(() => {
    let active = true;
    void Promise.all([window.videoflow.listAgentInstances(), window.videoflow.listSkills()])
      .then(([insts, sk]) => {
        if (!active) return;
        setInstances(insts);
        setSkills(sk);
        prepare(true);
      })
      .catch((e) => {
        if (active) setStartError(String(e));
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    loadedThreads(false);
    void window.videoflow
      .listDirectorThreads(seriesId, episodeId)
      .then((list) => {
        if (!active) return;
        setThreads(list);
        setActiveThreadId(list[0]?.threadId ?? null);
        loadedThreads(true);
      })
      .catch((e) => {
        if (active) setStartError(String(e));
      });
    return () => {
      active = false;
    };
  }, [seriesId, episodeId]);

  useEffect(() => {
    let active = true;
    if (!activeThreadId) {
      void Promise.resolve().then(() => {
        if (active) setEvents([]);
      });
      return () => {
        active = false;
      };
    }
    setPendingInteractions([]);
    setPendingSpend([]);
    setEvents([]);
    void Promise.all([
      window.videoflow.listDirectorEvents(activeThreadId, 0, 'panel'),
      window.videoflow.getDirectorRunState(activeThreadId),
    ])
      .then(([list, state]) => {
        if (!active) return;
        setEvents((current) => [...list, ...current.filter((e) => e.seq > (list.at(-1)?.seq ?? 0))]);
        setRunning(state.running);
        setPendingInteractions(state.interactions);
        setPendingSpend(state.approvals);
      })
      .catch((error) => {
        if (active) setStartError(String(error));
      });
    return () => {
      active = false;
    };
  }, [activeThreadId]);

  useEffect(() => {
    const offEv = window.videoflow.onDirectorEvent((ev) => {
      if (
        ev.threadId === activeThreadId &&
        ['user-message', 'assistant-message', 'tool-started', 'notice'].includes(ev.kind)
      ) {
        setEvents((prev) => (prev.some((e) => e.seq === ev.seq) ? prev : [...prev, ev]));
      }
    });
    const offStatus = window.videoflow.onDirectorRunStatus((st) => {
      if (st.threadId === activeThreadId) {
        setRunning(st.status === 'running');
        if (st.status !== 'running') {
          setPendingSpend([]);
          setPendingInteractions([]);
          void onCanvasRefresh();
        }
      }
    });
    const offInter = window.videoflow.onInteraction(({ threadId, envelope }) => {
      if (threadId !== activeThreadId) return;
      setPendingInteractions((prev) =>
        prev.some((v) => v.requestId === envelope.requestId) ? prev : [...prev, envelope],
      );
    });
    const offSpend = window.videoflow.onDirectorSpendApproval((req) => {
      if (req.threadId !== activeThreadId || req.seriesId !== seriesId || req.episodeId !== episodeId) return;
      setPendingSpend((prev) => (prev.some((v) => v.approvalId === req.approvalId) ? prev : [...prev, req]));
    });
    return () => {
      offEv();
      offStatus();
      offInter();
      offSpend();
    };
  }, [activeThreadId, onCanvasRefresh, seriesId, episodeId]);

  useEffect(() => {
    if (!events.length && !pendingInteractions.length && !pendingSpend.length) return;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [events.length, pendingInteractions.length, pendingSpend.length]);

  const ensureThread = useCallback(async (): Promise<string> => {
    if (activeThreadId) return activeThreadId;
    const created = await window.videoflow.createDirectorThread({
      seriesId,
      episodeId,
      title: '新对话',
      ...(choice ?? defaultRoute(nextAgent)),
    });
    setThreads((prev) => [created, ...prev]);
    setActiveThreadId(created.threadId);
    return created.threadId;
  }, [activeThreadId, episodeId, nextAgent, seriesId, choice]);

  const handleCreateThread = async () => {
    setThreadMenuOpen(false);
    const created = await window.videoflow.createDirectorThread({
      seriesId,
      episodeId,
      title: `对话 ${threads.length + 1}`,
      ...(choice ?? defaultRoute(nextAgent)),
    });
    setThreads((prev) => [created, ...prev]);
    setActiveThreadId(created.threadId);
    setEvents([]);
  };

  const launchStudio=async(kind:SpaceLaunch['mode'],text:string,scriptId?:string)=>{
    if(!onStudioTask||running)return;
    try{
      const thread=await ensureThread();
      const sources=attachSelectedNode&&selectedNode?.kind==='Image'&&selectedNode.outputPath?[selectedNode.id]:[];
      const script=scriptId??(selectedNode?.kind==='Script'?selectedNode.id:undefined);
      onStudioTask({mode:kind,route:pickedRoute,prompt:text,scriptId:script,sources,thread});
      setPrompt('');setSlashOpen(false);
    }catch(e){setStartError(String(e))}
  };
  async function action(kind: 'rehearse' | 'stills', text: string, id?: string) {
    if (running) return;
    setStartError('');
    setRunning(true);
    cancel.current = false;
    progress('正在读取当前画布');
    try {
      const tid = await ensureThread();
      const { openSequence } = await import('./director/sequence');
      const shot = targetShot(text);
      const pinned =
        attachSelectedNode &&
        selectedNode &&
        ['Stage3D', 'Script', 'Text', 'Video'].includes(selectedNode.kind)
          ? selectedNode
          : undefined;
      const requestedVideo =
        kind === 'stills' && shot && (!pinned || pinned.kind === 'Video')
          ? canvasNodes.find(
              (n) =>
                n.shotMeta?.blocking?.control?.shot === shot &&
                (!pinned?.shotMeta?.blocking?.control ||
                  pinned.shotMeta.blocking.control.release === n.shotMeta?.blocking?.control?.release),
            )
          : undefined;
      const useDraft =
        kind === 'rehearse' || (kind === 'stills' && /(?:这版|此版|这稿|新稿|剧本|改稿)/.test(text));
      const target = id ?? requestedVideo?.id ?? (useDraft && currentScript ? currentScript.id : pinned?.id);
      const secs = text.match(/(\d+(?:\.\d+)?)\s*秒/);
      const res = await openSequence(
        { seriesId, episodeId, canvasId: canvasId ?? 'main' },
        detail,
        target,
        kind,
        progress,
        () => cancel.current,
        secs ? Number(secs[1]) : undefined,
        pickedRoute,
        onStudioTask ? (launch) => onStudioTask({ ...launch, thread:tid }) : undefined,
      );
      if(!res)return;
      await onCanvasRefresh();
      if (cancel.current) return;
      await window.videoflow.logDirectorAction(
        tid,
        text,
        kind === 'rehearse'
          ? '已准备可编辑的三维表演。'
          : '已定位白模和拍摄机位。可检查参考、选择模型并生成真人定帧。',
        res.nodeId,
      );
      setPrompt('');
      mode('chat');
      if (kind === 'rehearse') onStage?.(res.sceneId);
      else if (res.scope)
        setStills({
          scope: res.scope,
          key: shot ?? res.key,
          note: text
            .match(/(?:修订要求|修订|要求|修改|补充|注意)\s*[：:]\s*([^]+)$/)?.[1]
            ?.trim()
            .slice(0, 2400),
        });
    } catch (e) {
      setStartError(String(e).replace(/^.*?Error: /, ''));
    } finally {
      setRunning(false);
      progress('');
    }
  }
  const handleSend = useCallback(
    async (overrideText?: string) => {
      const text = (overrideText ?? prompt).trim();
      if (!text || running) return;
      const kind = activeIntent(text, overrideText ? 'chat' : creation);
      const task=studioIntent(text);
      if(onStudioTask&&task&&creation!=='rehearse'&&creation!=='stills'&&kind!=='script'&&kind!=='stills')return launchStudio(task,text);
      if (kind === 'rehearse' || kind === 'stills') {
        return action(kind, text, creation === 'rehearse' ? currentScript?.id : undefined);
      }
      setPrompt('');
      setMentionOpen(false);
      setSlashOpen(false);
      setModeMenuOpen(false);
      setRunning(true);
      setStartError('');
      try {
        const tid = await ensureThread();
        const response = await window.videoflow.startDirectorRun({
          ...(kind === 'script'
            ? {
                writing: {
                  nodeId: currentScript?.id,
                  useBible,
                  instruction: text.replace(/^\/(?:剧本|编剧|润色)\s*/, '') || text,
                  lock: currentScript ? lock : 'free',
                  facts: facts
                    .split(/[,，、\n]/)
                    .map((v) => v.trim())
                    .filter(Boolean),
                },
              }
            : {}),
          threadId: tid,
          canvasId,
          prompt: text,
          skillIds: selectedSkills,
          selectedNodeIds: attachSelectedNode && selectedNodeId ? [selectedNodeId] : [],
          autoApproveSpend,
          maxCuPerTurn,
          maxUsdPerTurn,
        });
        if (kind === 'script') withBible(false);
        if (response.draftId) {
          chooseSource(response.draftId);
          mode('script');
          await onCanvasRefresh();
        }
        if (response.status === 'failed' && kind === 'script') {
          setPrompt(text);
          setStartError(response.error ?? '剧本未完成');
        }
      } catch (error) {
        setStartError(error instanceof Error ? error.message : String(error));
        setPrompt(text);
      } finally {
        setRunning(false);
      }
    },
    [
      attachSelectedNode,
      creation,onStudioTask,launchStudio,
      currentScript,
      lock,
      facts,
      useBible,
      onCanvasRefresh,
      action,
      canvasId,
      autoApproveSpend,
      ensureThread,
      maxCuPerTurn,
      maxUsdPerTurn,
      prompt,
      running,
      selectedNodeId,
      selectedSkills,
    ],
  );

  // Consume initialPrompt forwarded from Home "start from prompt"
  useEffect(() => {
    const trimmed = initialPrompt?.trim();
    if (!trimmed) {
      consumedPromptRef.current = null;
      return;
    }
    if (!loaded || !ready || running || consumedPromptRef.current === trimmed) return;
    consumedPromptRef.current = trimmed;
    onInitialPromptConsumed?.();
    void handleSend(trimmed);
  }, [handleSend, initialPrompt, onInitialPromptConsumed, ready, loaded, running]);

  const insertMention = (token: string) => {
    setPrompt((prev) => `${prev}${prev && !prev.endsWith(' ') ? ' ' : ''}${token} `);
    setMentionOpen(false);
    inputRef.current?.focus();
  };

  const applySlashCommand = (cmdPrompt: string, skillId?: string) => {
    setPrompt(cmdPrompt);
    setSlashOpen(false);
    if (skillId && skills.some((s) => s.id === skillId)) {
      setSelectedSkills((prev) => (prev.includes(skillId) ? prev : [...prev, skillId]));
    }
    inputRef.current?.focus();
  };

  const isFloating = !embedded && !docked;
  const activeSkillRecords = skills.filter((s) => selectedSkills.includes(s.id));

  return (
    <aside
      className={
        isFloating
          ? 'relative flex w-[405px] max-w-full h-[min(642px,calc(100%-32px))] shrink-0 flex-col overflow-hidden rounded-[26px]'
          : 'relative flex h-full min-h-0 w-full flex-col overflow-hidden'
      }
      style={{
        background: 'var(--bg-surface)',
        ...(isFloating
          ? {
              border: '1px solid var(--line-default)',
              boxShadow: 'var(--shadow-modal)',
            }
          : {}),
      }}
    >
      {stills && (
        <FrameDesk
          scope={stills.scope}
          initial={stills.key}
          initialNote={stills.note}
          onRefs={() => onStage?.(stills.scope.sceneId, true)}
          onSettings={() => {
            sessionStorage.setItem('vf.settings.open', 'providers');
            onSettings?.();
          }}
          close={() => setStills(undefined)}
          onChanged={() => void onCanvasRefresh()}
          onReview={onReview}
        />
      )}
      {/* Header (LibTV libtv-08 style) */}
      <div
        className="relative flex h-12 shrink-0 items-center justify-between gap-2 px-4"
        style={{ borderBottom: '1px solid var(--line-subtle)' }}
      >
        <div className="relative min-w-0">
          <button
            type="button"
            onClick={() => {
              setSettingsOpen(false);
              setThreadMenuOpen((v) => !v);
            }}
            className="flex max-w-full cursor-pointer items-center gap-1.5 rounded-lg py-1 pr-1 text-left transition-opacity hover:opacity-85"
          >
            <span className="truncate text-[13px] font-medium" style={{ color: 'var(--ink-primary)' }}>
              {activeThread?.title || '新对话'}
            </span>
            <span
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-normal"
              style={{ background: 'var(--bg-chip)', color: 'var(--ink-secondary)' }}
            >
              {currentAgent?.label ?? '选择 Agent'}
            </span>
            <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
          </button>

          {threadMenuOpen && (
            <div
              className="absolute left-0 top-full z-30 mt-1 w-56 rounded-xl p-1.5 text-xs"
              style={{
                background: 'var(--bg-popover)',
                border: '1px solid var(--line-default)',
                boxShadow: 'var(--shadow-modal)',
              }}
            >
              <label className="flex items-center gap-2 px-2 py-1.5 text-[11px]">
                <span className="shrink-0">新对话导演</span>
                <select
                  aria-label="新对话使用的导演"
                  className="vf-select min-w-0 flex-1 px-1.5 py-1"
                  value={nextAgent?.instanceId ?? ''}
                  onChange={(event) => {
                    setNextInstanceId(event.target.value);
                    setChoice(undefined);
                  }}
                >
                  {availableAgents.map((agent) => (
                    <option key={agent.instanceId} value={agent.instanceId}>
                      {agent.label}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => void handleCreateThread().catch((error) => setStartError(String(error)))}
                className="vf-btn-ghost w-full justify-start px-2.5 py-1.5 text-[11px]"
                style={{ color: 'var(--ink-primary)' }}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>新建对话</span>
              </button>
              {threads.length > 0 && (
                <div className="my-1 h-px" style={{ background: 'var(--line-subtle)' }} />
              )}
              <div className="max-h-52 overflow-y-auto">
                {threads.map((t) => {
                  const active = t.threadId === activeThreadId;
                  return (
                    <button
                      key={t.threadId}
                      type="button"
                      onClick={() => {
                        setActiveThreadId(t.threadId);
                        setThreadMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: active ? 'var(--bg-chip)' : undefined,
                        color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                      }}
                    >
                      <span className="truncate">{t.title}</span>
                      {active && <Check className="h-3 w-3 shrink-0" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-0.5">
          <button
            type="button"
            onClick={() => void handleCreateThread()}
            className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
            title="新对话"
          >
            <Plus className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => {
              setThreadMenuOpen(false);
              setSettingsOpen((v) => !v);
            }}
            className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
            title="预算与技能设置"
          >
            <SlidersHorizontal
              className="h-3.5 w-3.5"
              style={{ color: settingsOpen ? 'var(--accent-edge)' : undefined }}
            />
          </button>
          {!embedded && onToggleDock && (
            <button
              type="button"
              onClick={onToggleDock}
              className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
              title={docked ? '切换为悬浮卡片' : '停靠右侧栏'}
            >
              <PanelRight
                className="h-3.5 w-3.5"
                style={{ color: docked ? 'var(--accent-edge)' : undefined }}
              />
            </button>
          )}
          {!embedded && onCollapse && (
            <button
              type="button"
              onClick={onCollapse}
              className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
              title="收起 (⌘J)"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {settingsOpen && (
          <div
            className="absolute right-3 top-12 z-30 w-64 space-y-3 rounded-xl p-3 text-[11px]"
            style={{
              background: 'var(--bg-popover)',
              border: '1px solid var(--line-default)',
              boxShadow: 'var(--shadow-modal)',
            }}
          >
            <div>
              <div className="mb-1.5 font-medium" style={{ color: 'var(--ink-secondary)' }}>
                算力审批策略
              </div>
              <div
                className="grid grid-cols-2 gap-1 rounded-lg p-0.5"
                style={{ background: 'var(--bg-canvas)' }}
              >
                <button
                  type="button"
                  onClick={() => setAutoApproveSpend(false)}
                  className="cursor-pointer rounded-md py-1"
                  style={{
                    background: !autoApproveSpend ? 'var(--bg-chip)' : 'transparent',
                    color: !autoApproveSpend ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  逐步确认
                </button>
                <button
                  type="button"
                  onClick={() => setAutoApproveSpend(true)}
                  className="cursor-pointer rounded-md py-1"
                  style={{
                    background: autoApproveSpend ? 'var(--warn-soft)' : 'transparent',
                    color: autoApproveSpend ? 'var(--warn)' : 'var(--ink-muted)',
                  }}
                >
                  自动放行
                </button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-muted)' }}>
                  单轮上限 CU
                </label>
                <input
                  type="number"
                  min={0}
                  value={maxCuPerTurn}
                  onChange={(e) => setMaxCuPerTurn(Number(e.target.value) || 0)}
                  className="vf-input vf-tabular px-2 py-1 font-mono"
                />
              </div>
              <div>
                <label className="mb-1 block" style={{ color: 'var(--ink-muted)' }}>
                  单轮上限 USD
                </label>
                <input
                  type="number"
                  min={0}
                  step={0.5}
                  value={maxUsdPerTurn}
                  onChange={(e) => setMaxUsdPerTurn(Number(e.target.value) || 0)}
                  className="vf-input vf-tabular px-2 py-1 font-mono"
                />
              </div>
            </div>
            {skills.length > 0 && (
              <div>
                <div
                  className="mb-1.5 flex items-center justify-between font-medium"
                  style={{ color: 'var(--ink-secondary)' }}
                >
                  <span>
                    启用技能 ({selectedSkills.length}/{skills.length})
                  </span>
                  {selectedSkills.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedSkills([])}
                      className="cursor-pointer text-[10px] hover:underline"
                      style={{ color: 'var(--ink-muted)' }}
                    >
                      清空
                    </button>
                  )}
                </div>
                <div className="max-h-32 space-y-1 overflow-y-auto">
                  {skills.map((sk) => {
                    const checked = selectedSkills.includes(sk.id);
                    return (
                      <label
                        key={sk.id}
                        className="flex cursor-pointer items-center gap-1.5"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setSelectedSkills((prev) =>
                              checked ? prev.filter((x) => x !== sk.id) : [...prev, sk.id],
                            )
                          }
                        />
                        <span className="truncate">{sk.title ?? sk.name}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Slim folder shared context line */}
      <div
        className="flex shrink-0 items-center justify-between px-4 py-1.5 text-[10px]"
        style={{
          background: 'var(--bg-canvas)',
          borderBottom: '1px solid var(--line-subtle)',
          color: 'var(--ink-muted)',
        }}
      >
        <span className="truncate">
          {detail.index.isInbox
            ? '独立剧集（未归类）· 仅本集上下文'
            : `共享上下文：${detail.series.name} · ${detail.entities.filter((entity) => entity.kind === 'Character').length} 角色${detail.bibleExcerpt.trim() ? ' · 已加载视觉圣经' : ''}`}
        </span>
      </div>

      {/* Conversation timeline */}
      {startError && (
        <div role="alert" className="px-4 py-2 text-xs text-[var(--err)]">
          {startError}
        </div>
      )}
      <div
        ref={scrollRef}
        className="flex min-h-0 flex-1 flex-col space-y-3 overflow-y-auto px-4 py-4 text-xs"
      >
        {events.length === 0 && (
          <div className="my-auto flex flex-col items-center justify-center py-2">
            <div className="vf-agent-orb pointer-events-none h-11 w-11 rounded-2xl">
              <Send className="h-5 w-5 text-white" />
            </div>
            <h3 className="mt-4 text-center text-[14px] font-medium" style={{ color: 'var(--ink-primary)' }}>
              {currentAgent && writerOnly(currentAgent.adapterId)
                ? '从剧本开始，安排表演与分镜'
                : '让创作 Agent 协助你搭建画布与分镜'}
            </h3>
            <div className="mt-5 w-full space-y-1">
              <div className="wf-actions wf-tools">
                <button
                  disabled={running}
                  onClick={() => {
                    mode('script');
                    inputRef.current?.focus();
                  }}
                >
                  {currentScript ? '打磨剧本' : '从零写剧本'}
                </button>
                {currentScript && (
                  <button
                    disabled={running}
                    onClick={() => void action('rehearse', '排演这版剧本', currentScript.id)}
                  >
                    排演剧本
                  </button>
                )}
                {canvasNodes.some((n) => n.shotMeta?.blocking?.control) && (
                  <button
                    disabled={running}
                    onClick={() => {
                      const linked = canvasNodes.filter((n) => n.shotMeta?.blocking?.control);
                      void action(
                        'stills',
                        '打开真人定帧',
                        linked.find((n) => n.id === selectedNodeId)?.id ?? linked[0]?.id,
                      );
                    }}
                  >
                    查看真人定帧
                  </button>
                )}
              </div>
              {(!currentAgent || !writerOnly(currentAgent.adapterId)) &&
                SUGGESTION_ROWS.map((row) => (
                  <button
                    key={row.label}
                    type="button"
                    onClick={() => void handleSend(row.prompt)}
                    className="group/row flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-[12px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ color: 'var(--ink-secondary)' }}
                  >
                    <span className="flex min-w-0 items-center gap-2.5">
                      <row.Icon className="h-3.5 w-3.5 shrink-0 opacity-80" />
                      <span className="truncate group-hover/row:text-[var(--ink-primary)]">{row.label}</span>
                    </span>
                    <ArrowRight
                      className="h-3.5 w-3.5 shrink-0 opacity-50 transition-transform group-hover/row:translate-x-0.5 group-hover/row:opacity-100"
                      style={{ color: 'var(--ink-muted)' }}
                    />
                  </button>
                ))}
            </div>
          </div>
        )}

        {events.map((ev) => {
          const p = (ev.payload ?? {}) as Record<string, unknown>;
          if (ev.kind === 'user-message') {
            return (
              <div key={ev.seq} className="flex justify-end">
                <div
                  className="max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-md px-3 py-2 leading-relaxed"
                  style={{ background: 'var(--bg-elevated)', color: 'var(--ink-primary)' }}
                >
                  {String(p.text ?? '')}
                </div>
              </div>
            );
          }
          if (ev.kind === 'assistant-message') {
            const docId = typeof p.draftId === 'string' ? p.draftId : undefined;
            return (
              <div key={ev.seq}>
                <AssistantMessageBubble text={String(p.text ?? '')} />
                {docId && (
                  <div className="wf-actions">
                    <span>
                      {String(p.agent ?? '导演')} · {String(p.model || '默认模型')}
                    </span>
                    <button onClick={() => onFocusNode(docId)}>定位剧本</button>
                    <button
                      onClick={() => {
                        chooseSource(docId);
                        mode('script');
                        inputRef.current?.focus();
                      }}
                    >
                      继续打磨
                    </button>
                    <button disabled={running} onClick={() => void action('rehearse', '排演这版剧本', docId)}>
                      排演这版
                    </button>
                    <button
                      disabled={running}
                      onClick={() => void action('stills', '按此版准备真人定帧', docId)}
                    >
                      准备真人定帧
                    </button>
                  </div>
                )}
                {!!p.writing && (
                  <RevisionEditor
                    seq={ev.seq}
                    thread={ev.threadId}
                    canvas={canvasId || 'main'}
                    original={String(p.text ?? '')}
                    disabled={running}
                    saving={connect}
                    done={async (version) => {
                      chooseSource(version.id);
                      setPrompt('');
                      setStartError('');
                      mode('script');
                      await onCanvasRefresh();
                    }}
                  />
                )}
                {typeof p.nodeId === 'string' && (
                  <div className="wf-actions">
                    <button onClick={() => onFocusNode(String(p.nodeId))}>定位画布</button>
                  </div>
                )}
              </div>
            );
          }
          if (ev.kind === 'tool-started') {
            return <ToolEventCard key={ev.seq} ev={ev} nodes={canvasNodes} onFocusNode={onFocusNode} />;
          }
          if (ev.kind === 'notice') {
            if(p.imageRequest&&p.canvasId===(canvasId||'main')&&onStudioTask){
               const offer=p.imageRequest as {nodeId:string;agent:string;sources:string[];route:Route};
               const node=canvasNodes.find(n=>n.id===offer.nodeId&&n.kind==='Image');
               return <div className="wf-actions" key={ev.seq}>
                  <span>{String(p.message||'')}</span>
                  <button disabled={!node||running} onClick={()=>onStudioTask({mode:'image',targetId:offer.nodeId,route:offer.route,sources:offer.sources,
                      prompt:node?.prompt,thread:ev.threadId})}>核对并用 {offer.agent} 生图</button></div>
            }
            return (
              <div
                key={ev.seq}
                className="rounded-lg px-2.5 py-1.5 text-[11px]"
                style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}
              >
                {String(p.message ?? '')}
              </div>
            );
          }
          return null;
        })}

        {pendingInteractions.map((env) => (
          <DirectorInteraction
            key={env.requestId}
            request={env}
            onDone={() => setPendingInteractions((prev) => prev.filter((x) => x.requestId !== env.requestId))}
          />
        ))}

        {pendingSpend.map((req) => (
          <div
            key={req.approvalId}
            className="rounded-xl p-3"
            style={{ background: 'var(--warn-soft)', border: '1px solid var(--warn)' }}
          >
            <div className="mb-1 font-medium" style={{ color: 'var(--warn)' }}>
              算力消耗确认
            </div>
            <p className="vf-tabular mb-2.5 text-[11px]" style={{ color: 'var(--ink-primary)' }}>
              {req.providerLabel} · {req.shotCount} 单 · {req.steps} 步
              <br />
              预计累计 {req.estimatedDurationSec} 秒 · {req.estimatedCu} CU
              {req.estimatedUsd > 0 && ` · $${req.estimatedUsd}`}
              {req.estimatedCu > 0 && (
                <span className="mt-1 block">不含环境准备和空闲时间，实际用量以 Colab 为准。</span>
              )}
            </p>
            <div className="flex justify-end gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setPendingSpend((prev) => prev.filter((x) => x.approvalId !== req.approvalId));
                  void window.videoflow.resolveSpendApproval(req.approvalId, false, '用户取消');
                }}
                className="vf-btn-outline px-2.5 py-1 text-[11px]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  setPendingSpend((prev) => prev.filter((x) => x.approvalId !== req.approvalId));
                  void window.videoflow.resolveSpendApproval(req.approvalId, true);
                }}
                className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[11px] font-medium"
                style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
              >
                确认执行
              </button>
            </div>
          </div>
        ))}
      </div>

      {/* Bottom Composer */}
      <div className="relative shrink-0 p-3 pt-1">
        {mentionOpen && (
          <div
            className="absolute bottom-full left-3 right-3 z-30 mb-1.5 max-h-52 overflow-y-auto rounded-xl p-1.5 text-xs"
            style={{
              background: 'var(--bg-popover)',
              border: '1px solid var(--line-default)',
              boxShadow: 'var(--shadow-modal)',
            }}
          >
            <div className="px-2.5 py-1 text-[10px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              引用实体或画布节点
            </div>
            {detail.entities.map((e) => (
              <button
                key={e.id}
                type="button"
                onClick={() => insertMention(`@${e.name}`)}
                className="vf-btn-ghost w-full justify-between px-2.5 py-1.5 text-left"
              >
                <span className="truncate text-[11px]">{e.name}</span>
                <span className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  实体
                </span>
              </button>
            ))}
            {canvasNodes.map((n) => (
              <button
                key={n.id}
                type="button"
                onClick={() => insertMention(`@${n.title}`)}
                className="vf-btn-ghost w-full justify-between px-2.5 py-1.5 text-left"
              >
                <span className="flex min-w-0 items-center gap-1.5 text-[11px]">
                  <NodeKindMiniIcon kind={n.kind} />
                  <span className="truncate">{n.title}</span>
                </span>
                <span className="shrink-0 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  节点
                </span>
              </button>
            ))}
            {detail.entities.length === 0 && canvasNodes.length === 0 && (
              <div className="px-2.5 py-3 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                暂无可引用对象
              </div>
            )}
          </div>
        )}

        {slashOpen && (
          <div
            className="absolute bottom-full left-3 right-3 z-30 mb-1.5 max-h-72 overflow-y-auto rounded-xl p-1.5 text-xs"
            style={{
              background: 'var(--bg-popover)',
              border: '1px solid var(--line-default)',
              boxShadow: 'var(--shadow-modal)',
            }}
          >
            <div className="px-2.5 py-1 text-[10px] font-medium" style={{ color: 'var(--ink-muted)' }}>
              快捷指令
            </div>
            {SLASH_COMMANDS.map((item) => (
              <button
                key={item.cmd}
                type="button"
                onClick={() => applySlashCommand(item.prompt, item.skillMatch)}
                className="vf-btn-ghost w-full justify-between px-2.5 py-1.5 text-left"
              >
                <span className="font-mono text-[11px]" style={{ color: 'var(--accent-edge)' }}>
                  {item.cmd}
                </span>
                <span className="truncate pl-2 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  {item.desc}
                </span>
              </button>
            ))}

            {groupedSkills.map(([category, items]) => (
              <div key={category} className="mt-1.5">
                <div
                  className="flex items-center justify-between px-2.5 py-1 text-[10px] font-medium"
                  style={{ color: 'var(--ink-muted)', borderTop: '1px solid var(--line-subtle)' }}
                >
                  <span>{category}</span>
                  <span className="vf-tabular">{items.length}</span>
                </div>
                {items.map((sk) => {
                  const enabled = selectedSkills.includes(sk.id);
                  return (
                    <button
                      key={sk.id}
                      type="button"
                      onClick={() => applySlashCommand(`使用技能「${sk.title ?? sk.name}」：`, sk.id)}
                      className="vf-btn-ghost w-full justify-between gap-2 px-2.5 py-1.5 text-left"
                      style={{
                        background: enabled ? 'var(--bg-chip)' : undefined,
                      }}
                    >
                      <span className="truncate text-[11px]" style={{ color: 'var(--ink-primary)' }}>
                        {sk.title ?? sk.name}
                      </span>
                      <span
                        className="shrink-0 rounded px-1.5 py-0.5 text-[9px]"
                        style={{
                          background: enabled ? 'var(--accent-edge-soft)' : 'var(--bg-chip)',
                          color: enabled ? 'var(--accent-edge)' : 'var(--ink-muted)',
                        }}
                      >
                        {enabled ? '已启用' : category}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}

        <div
          className="rounded-xl p-2.5"
          style={{
            background: 'var(--bg-popover)',
            border: '1px solid var(--line-default)',
          }}
        >
          <div className="wf-compose-row">
            <AgentPicker
              agents={instances}
              current={pickedRoute}
              inThread={!!activeThread}
              onApply={applyRoute}
              disabled={running}
              settings={() => {
                sessionStorage.setItem('vf.settings.open', 'agents');
                onSettings?.();
              }}
            />
            <div className="wf-mode">
              {(
                [
                  ['chat', '智能'],
                  ['script', '编剧'],
                  ['rehearse', '排演'],
                  ['stills', '定帧'],
                ] as const
              ).map(([value, label]) => (
                <button
                  type="button"
                  key={value}
                  disabled={running}
                  aria-pressed={creation === value}
                  onClick={() => mode(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
          {onStudioTask&&<div className="wf-actions wf-studio-launch">
            <button type="button" disabled={running} onClick={()=>void launchStudio('space',prompt,currentScript?.id)}><Box size={13}/>空间与工位</button>
            <button type="button" disabled={running} onClick={()=>void launchStudio('image',prompt)}><ImageIcon size={13}/>Agent 生图</button>
            {selectedNode?.kind==='Image'&&attachSelectedNode&&selectedNode.outputPath&&<span>将附上所选图片</span>}
          </div>}
          {creation === 'script' && (
            <>
              <div className="wf-compose-row">
                <select
                  aria-label="编剧源稿"
                  value={currentScript?.id ?? 'new'}
                  onChange={(e) => chooseSource(e.target.value)}
                >
                  <option value="new">从零创作</option>
                  {scripts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.title}
                    </option>
                  ))}
                </select>
                {currentScript && (
                  <select
                    aria-label="打磨范围"
                    value={lock}
                    onChange={(e) => setLock(e.target.value as typeof lock)}
                  >
                    <option value="free">自由改写</option>
                    <option value="actions">锁动作 · 改对白</option>
                    <option value="dialogue">锁对白 · 改动作</option>
                  </select>
                )}
              </div>
              {!detail.series.isInbox && detail.bibleExcerpt.trim() && (
                <label className="wf-source-note">
                  <input type="checkbox" checked={useBible} onChange={(e) => withBible(e.target.checked)} />
                  本次编剧附上视觉圣经摘录
                </label>
              )}
              {currentScript && (
                <input
                  aria-label="锁定关键词"
                  className="vf-input w-full mb-2 px-2 py-1 text-[11px]"
                  value={facts}
                  placeholder="需保留的原词，用逗号分隔（可选）"
                  onChange={(e) => setFacts(e.target.value)}
                />
              )}
            </>
          )}
          {creation === 'rehearse' && (
            <div className="wf-compose-row">
              <select
                aria-label="排演剧本"
                value={currentScript?.id ?? ''}
                onChange={(e) => chooseSource(e.target.value)}
              >
                {scripts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title}
                  </option>
                ))}
              </select>
            </div>
          )}
          {phase && <p className="text-[11px] mb-1">{phase}</p>}
          {/* Context chips row: selected node + active skills */}
          {(attachSelectedNode || activeSkillRecords.length > 0) && (
            <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
              {attachSelectedNode && selectedNode && (
                <span
                  className="inline-flex max-w-[190px] items-center gap-1.5 rounded-lg px-2 py-0.5 text-[11px]"
                  style={{
                    background: 'var(--bg-chip)',
                    border: '1px solid var(--line-default)',
                    color: 'var(--ink-primary)',
                  }}
                >
                  <NodeKindMiniIcon kind={selectedNode.kind} />
                  <span className="truncate">{selectedNode.title}</span>
                  <button
                    type="button"
                    onClick={() => setDismissedNodeKey(selectedNode.id)}
                    className="cursor-pointer opacity-60 hover:opacity-100"
                    title="本次不附加该节点"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </span>
              )}
              {activeSkillRecords.map((sk) => (
                <span
                  key={sk.id}
                  className="inline-flex max-w-[140px] items-center gap-1 rounded-lg px-2 py-0.5 text-[10px]"
                  style={{
                    background: 'var(--accent-edge-soft)',
                    color: 'var(--accent-edge)',
                  }}
                >
                  <span className="truncate">{sk.title ?? sk.name}</span>
                  <button
                    type="button"
                    onClick={() => setSelectedSkills((prev) => prev.filter((id) => id !== sk.id))}
                    className="cursor-pointer opacity-75 hover:opacity-100"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              ))}
            </div>
          )}

          <textarea
            ref={inputRef}
            rows={2}
            value={prompt}
            onChange={(e) => {
              const val = e.target.value;
              setPrompt(val);
              if (val.endsWith('@')) {
                setMentionOpen(true);
                setSlashOpen(false);
              } else if (val === '/' || val.endsWith(' /')) {
                setSlashOpen(true);
                setMentionOpen(false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setMentionOpen(false);
                setSlashOpen(false);
                setModeMenuOpen(false);
              } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleSend();
              }
            }}
            placeholder={
              creation === 'script'
                ? '写下故事或打磨要求，发送后另存一版'
                : creation === 'rehearse'
                  ? '排演这版剧本，例如 16 秒'
                  : creation === 'stills'
                    ? '准备全部真人定帧，或指定 S05'
                    : '描述你要怎么调整这集（/ 技能 · @ 引用 · ⌘Enter 发送）'
            }
            className="w-full resize-none bg-transparent text-[12px] leading-relaxed outline-none placeholder:text-[var(--ink-muted)]"
            style={{ color: 'var(--ink-primary)' }}
          />

          <div className="mt-2 flex items-center justify-between gap-2">
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => {
                  setMentionOpen((v) => !v);
                  setSlashOpen(false);
                  setModeMenuOpen(false);
                }}
                className="vf-btn-ghost h-7 w-7 rounded-lg p-0"
                title="添加引用"
              >
                <Plus className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setSlashOpen((v) => !v);
                  setMentionOpen(false);
                  setModeMenuOpen(false);
                }}
                className="vf-btn-ghost h-7 rounded-lg px-2 text-[11px]"
                title="技能与快捷指令 (/)"
              >
                <Slash className="h-3 w-3" />
                <span>技能</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setMentionOpen((v) => !v);
                  setSlashOpen(false);
                  setModeMenuOpen(false);
                }}
                className="vf-btn-ghost h-7 rounded-lg px-2 text-[11px]"
                title="引用实体或节点 (@)"
              >
                <AtSign className="h-3 w-3" />
                <span>引用</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setModeMenuOpen((v) => !v)}
                  className="vf-btn-ghost h-7 rounded-lg px-2 text-[11px]"
                  title="切换执行审批策略"
                >
                  <span>{autoApproveSpend ? '自动放行' : '逐步确认'}</span>
                  <ChevronDown className="h-3 w-3" />
                </button>
                {modeMenuOpen && (
                  <div
                    className="absolute bottom-full right-0 z-30 mb-1.5 w-32 rounded-xl p-1 text-[11px]"
                    style={{
                      background: 'var(--bg-popover)',
                      border: '1px solid var(--line-default)',
                      boxShadow: 'var(--shadow-modal)',
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => {
                        setAutoApproveSpend(false);
                        setModeMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                      style={{ color: !autoApproveSpend ? 'var(--ink-primary)' : 'var(--ink-secondary)' }}
                    >
                      <span>逐步确认</span>
                      {!autoApproveSpend && <Check className="h-3 w-3" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setAutoApproveSpend(true);
                        setModeMenuOpen(false);
                      }}
                      className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left hover:bg-[var(--bg-hover)]"
                      style={{ color: autoApproveSpend ? 'var(--warn)' : 'var(--ink-secondary)' }}
                    >
                      <span>自动放行</span>
                      {autoApproveSpend && <Check className="h-3 w-3" />}
                    </button>
                  </div>
                )}
              </div>

              {running ? (
                <button
                  type="button"
                  onClick={() =>
                    phase
                      ? (cancel.current = true, void window.videoflow.stopSpace())
                      : activeThreadId && void window.videoflow.interruptDirectorRun(activeThreadId)
                  }
                  className="vf-btn-dark h-7 rounded-lg px-2.5 text-[11px]"
                >
                  <Square className="h-3 w-3" fill="currentColor" />
                  <span>停止</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!prompt.trim() || !loaded || !ready}
                  onClick={() => void handleSend()}
                  className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-lg p-0 transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
                  style={{
                    background: prompt.trim() ? 'var(--cta-primary-bg)' : 'var(--bg-chip)',
                    color: prompt.trim() ? 'var(--cta-primary-fg)' : 'var(--ink-muted)',
                  }}
                  title="发送 (⌘Enter)"
                >
                  <ArrowUp className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}

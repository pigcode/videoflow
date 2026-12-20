import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  Camera,
  ChevronDown,
  Copy,
  Trash2,
  Cpu,
  Film,
  Gauge,
  Grid2x2,
  Image as ImageIcon,
  Layers,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Palette,
  Play,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Square,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import { attachImage, frameSlots, frameWorkflow, withVideoMode, type FrameSlot } from '@shared/frames';
import { getDynamicInputPorts } from '@shared/studio-types';
import type { CuratedModelEntry } from '@shared/ipc';
import type {
  CanvasDocument,
  CanvasNode,
  ColabGpuTier,
  ColabSessionInfo,
  ProviderConfigRecord,
  StylePresets,
  PortChannel,
  VideoMode,
} from '@shared/studio-types';
import { clampFloatingBarPosition } from './history';
import type { AssetDrawerTab } from './AssetDrawer';

const VIDEO_MODES: Array<{ value: VideoMode; label: string }> = [
  { value: 'Ref2va', label: '多参考' },
  { value: 'Fl2va', label: '首尾帧' },
  { value: 'I2v', label: '图生视频' },
  { value: 'T2v', label: '文生视频' },
  { value: 'Extend', label: '续写视频' },
  { value: 'Lipsync', label: '口型同步' },
];

const GPU_TIERS: ColabGpuTier[] = ['A100', 'L4', 'T4', 'H100', 'CPU'];

type StylePresetKey = keyof StylePresets;

const STYLE_PRESET_GROUPS: Array<{
  key: StylePresetKey;
  label: string;
  Icon: typeof Palette;
  options: string[];
}> = [
  {
    key: 'style',
    label: '风格',
    Icon: Film,
    options: ['电影写实', '胶片复古', '赛博朋克', '日系动漫', '新中式水墨', '暗黑悬疑'],
  },
  {
    key: 'color',
    label: '配色',
    Icon: Palette,
    options: ['冷暖青橙', '暖金黄昏', '低饱和莫兰迪', '高对比黑白', '霓虹冷蓝', '自然日光'],
  },
  {
    key: 'composition',
    label: '构图',
    Icon: Grid2x2,
    options: ['三分法', '中心对称', '低角度仰拍', '特写浅景深', '广角纵深', '过肩镜头'],
  },
  {
    key: 'pacing',
    label: '节奏',
    Icon: Gauge,
    options: ['缓慢推进', '平稳叙事', '动感快切', '呼吸感手持', '凝固慢动作'],
  },
  {
    key: 'camera',
    label: '相机',
    Icon: Camera,
    options: ['35mm 电影镜头', '50mm 定焦', '85mm 人像', '24mm 广角', '变形宽银幕'],
  },
];

const PROMPT_TEMPLATES: Array<{ label: string; text: string }> = [
  { label: '电影推进', text: '中景，镜头缓慢向前推进，自然柔和侧逆光，浅景深电影质感' },
  { label: '人物对话', text: '过肩中近景，人物微表情自然克制，背景柔焦，保持角色面部一致' },
  { label: '氛围空镜', text: '广角固定机位，清晨薄雾与微风拂动细节，安静叙事节奏' },
  { label: '动作跟随', text: '手持跟拍，主体沿画面纵深移动，轻微动态模糊增强速度感' },
];

function formatAspectRatio(width?: number, height?: number): string {
  if (!width || !height) return '16:9';
  const r = width / height;
  if (Math.abs(r - 16 / 9) < 0.08) return '16:9';
  if (Math.abs(r - 9 / 16) < 0.08) return '9:16';
  if (Math.abs(r - 1) < 0.08) return '1:1';
  if (Math.abs(r - 4 / 3) < 0.08) return '4:3';
  if (Math.abs(r - 21 / 9) < 0.12) return '21:9';
  return `${width}:${height}`;
}

function formatResolution(width?: number, height?: number): string {
  if (!width || !height) return '720P';
  const shortEdge = Math.min(width, height);
  if (shortEdge >= 1080) return '1080P';
  if (shortEdge >= 720) return '720P';
  if (shortEdge >= 480) return '480P';
  return `${shortEdge}P`;
}

function getUpstreamImagePreview(up: CanvasNode): string | null {
  const candidates = [
    up.stage3d?.snapshotPath,
    up.outputPath,
    up.video?.firstFrame,
    up.video?.refImages?.[0],
    up.takes[up.takes.length - 1]?.outputAssets?.[0],
  ];
  for (const rel of candidates) {
    if (rel && /\.(png|jpe?g|webp|gif)$/i.test(rel)) {
      return rel;
    }
  }
  return null;
}

export function FloatingNodePromptBar({
  node,
  canvas,
  providers,
  colabSessions,
  seriesId,
  episodeId,
  bottomOffsetClass = 'bottom-14',
  bottomTimelineDocked = false,
  anchorScreenPos = null,
  containerSize = null,
  onOpenAssets,
  onHeightChange,
  onDuplicate,
  onDelete,
  onConnectReference,
  onUpdateNode,
  onRunNode,
  onToggleColab,
  onOpenAdvanced,
  onNotify,
}: {
  node: CanvasNode;
  canvas: CanvasDocument;
  providers: ProviderConfigRecord[];
  colabSessions: ColabSessionInfo[];
  seriesId?: string;
  episodeId?: string;
  bottomOffsetClass?: string;
  bottomTimelineDocked?: boolean;
  anchorScreenPos?: { x: number; y: number } | null;
  containerSize?: { width: number; height: number } | null;
  onOpenAssets?: (tab?: AssetDrawerTab) => void;
  onHeightChange?: (height: number) => void;
  onDuplicate?: (nodeId: string) => Promise<void>;
  onDelete?: (nodeId: string) => Promise<void>;
  onConnectReference?: (upstream: CanvasNode, channel: PortChannel) => Promise<void>;
  onUpdateNode: (nodeId: string, patch: Partial<CanvasNode>) => Promise<void>;
  onRunNode: (
    nodeId: string,
    opts?: { count?: number; providerId?: string; modelId?: string; colabSession?: string },
  ) => Promise<void>;
  onToggleColab: (nodeId: string, action: 'start' | 'stop' | 'run_script') => void;
  onOpenAdvanced: (nodeId: string) => void;
  onNotify: (msg: string) => void;
}) {
  const resolvedSeriesId = seriesId ?? canvas.seriesId;
  const resolvedEpisodeId = episodeId ?? canvas.episodeId;

  const [draftState, setDraftState] = useState<{ nodeId: string; text: string; dirty: boolean }>({
    nodeId: node.id,
    text: node.prompt ?? '',
    dirty: false,
  });
  const [drawCount, setDrawCount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [openPresetKey, setOpenPresetKey] = useState<StylePresetKey | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const [specOpen, setSpecOpen] = useState(false);
  const [curatedModels, setCuratedModels] = useState<CuratedModelEntry[]>([]);
  const [measuredHeight, setMeasuredHeight] = useState<number>(252);

  const barRef = useRef<HTMLDivElement | null>(null);
  const timerRef = useRef<number | null>(null);
  const pendingRef = useRef<{ nodeId: string; text: string; saved: string } | null>(null);
  const onUpdateRef = useRef(onUpdateNode);
  const currentSavedRef = useRef(node.prompt ?? '');

  useEffect(() => {
    onUpdateRef.current = onUpdateNode;
  }, [onUpdateNode]);

  useEffect(() => {
    currentSavedRef.current = node.prompt ?? '';
  }, [node.prompt]);

  const draftPrompt =
    draftState.nodeId === node.id && draftState.dirty ? draftState.text : (node.prompt ?? '');

  const flushPending = useCallback(async () => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    if (!pending) return;
    pendingRef.current = null;
    if (pending.text === pending.saved) return;
    await onUpdateRef.current(pending.nodeId, { prompt: pending.text });
    setDraftState((prev) =>
      prev.nodeId === pending.nodeId && prev.text === pending.text
        ? { ...prev, dirty: false }
        : prev,
    );
  }, []);

  // Flush pending prompt when switching away from a node or unmounting
  useEffect(() => {
    const idForEffect = node.id;
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      const pending = pendingRef.current;
      if (pending && pending.nodeId === idForEffect) {
        pendingRef.current = null;
        if (pending.text !== pending.saved) {
          void onUpdateRef.current(pending.nodeId, { prompt: pending.text });
        }
      }
    };
  }, [node.id]);

  // Load curated model catalog once
  useEffect(() => {
    let active = true;
    const loader = window.videoflow?.listCuratedModels;
    if (loader) {
      void loader()
        .then((items) => {
          if (active && Array.isArray(items)) setCuratedModels(items);
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);

  // Track rendered height for accurate below-node clamping
  useEffect(() => {
    const el = barRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const h = entries[0]?.target.getBoundingClientRect().height;
      if (h && h > 0) {
        setMeasuredHeight(Math.ceil(h));
        onHeightChange?.(Math.ceil(h));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [onHeightChange]);

  const handlePromptChange = (val: string) => {
    const nodeIdAtEdit = node.id;
    const savedAtEdit = currentSavedRef.current;
    setDraftState({ nodeId: nodeIdAtEdit, text: val, dirty: true });
    pendingRef.current = { nodeId: nodeIdAtEdit, text: val, saved: savedAtEdit };

    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void flushPending();
    }, 450);
  };

  const isVideo = node.kind === 'Video' && Boolean(node.video);
  const isImage = node.kind === 'Image';
  const isAudio = node.kind === 'Audio';
  const isPlugin = node.kind === 'ColabPlugin';
  const plugin = node.plugin;
  const matchedSession = plugin
    ? colabSessions.find((s) => s.name === plugin.sessionName) ?? null
    : null;
  const fps = node.video?.fps || 24;
  const secVal = Math.max(1, Math.round((node.video?.lengthFrames ?? 96) / fps));

  const modality: CuratedModelEntry['modality'] = isImage
    ? 'image'
    : isAudio
      ? 'audio'
      : 'video';

  const filteredCurated = useMemo(
    () => curatedModels.filter((m) => m.modality === modality),
    [curatedModels, modality],
  );

  const runningColabEndpoints = useMemo(
    () => colabSessions.filter((s) => s.status === 'running' && Boolean(s.forwardedUrl)),
    [colabSessions],
  );

  const compute = node.video ?? node.compute;
  const fixedFrameSteps = frameWorkflow(node.video);
  const selectedComputeValue = useMemo(() => {
    if (node.video?.offloadTarget === 'google_flow') return '__google_flow__';
    if (compute?.colabSession) return `colab:${compute.colabSession}`;
    if (compute?.modelId) {
      const hit = filteredCurated.find(m => m.id === compute.modelId);
      if (hit) return `curated:${hit.providerKind}:${hit.id}`;
    }
    return compute?.providerId ?? '';
  }, [node.video, compute, filteredCurated]);

  const handleComputeChange = (value: string) => {
    let providerId: string | null = value || null;
    let modelId: string | null = null;
    let colabSession: string | null = null;
    const flow = value === '__google_flow__';
    if (flow) providerId = null;
    if (value.startsWith('curated:')) {
      const [, kind, ...rest] = value.split(':');
      modelId = rest.join(':');
      const matched = providers.find(p => p.enabled && p.kind === kind);
      if (!matched) return onNotify('请先在设置中启用该模型的提供方');
      providerId = matched.providerId;
    }
    if (value.startsWith('colab:')) {
      colabSession = value.slice(6);
      const matched = providers.find(p => p.enabled && p.kind === 'comfyui' &&
        p.config.endpoints?.some(ep => ep.enabled && ep.id === `colab-cli:${colabSession}`));
      if (!matched) return onNotify('请先连接对应的 Colab 端口');
      providerId = matched.providerId;
    }
    const selection = { providerId, modelId, colabSession };
    const patch: Partial<CanvasNode> = node.video ? {
      video: {
        ...node.video, ...selection, offloadTarget: flow ? 'google_flow' : null,
        ...(modelId === 'minimax_h3_fl2va' ? { mode: 'Fl2va' as const, steps: 8 } :
          modelId === 'minimax_h3_ref2va' ? { mode: 'Ref2va' as const } :
          modelId?.includes('lipsync') || modelId?.includes('infinitetalk') ? { mode: 'Lipsync' as const } : {}),
      },
    } : { compute: { ...node.compute, ...selection } };
    void onUpdateNode(node.id, patch).catch(error => onNotify(String(error)));
  };

  const slotTiles = useMemo(() => {
    const nodeMap = new Map(canvas.nodes.map((n) => [n.id, n]));
    const items: Array<{
      key: string;
      title: string;
      channel: string;
      imageRel: string | null;
      removableRef?: string;
      frame?: FrameSlot;
    }> = [];
    const frames = frameSlots(node, canvas.edges);
    for (const frame of frames) {
      const up = frame.edge && nodeMap.get(frame.edge.fromNodeId);
      if (!up && !frame.path) continue;
      items.push({
        key: frame.port, frame,
        title: frame.label + ' · ' + (up?.title ?? frame.path?.split('/').pop()),
        channel: 'Image', imageRel: up ? getUpstreamImagePreview(up) : frame.path ?? null,
        removableRef: frame.path,
      });
    }
    for (const edge of canvas.edges) {
      if (edge.toNodeId !== node.id || frames.some(slot => slot.edge?.id === edge.id)) continue;
      const up = nodeMap.get(edge.fromNodeId);
      if (!up) continue;
      items.push({
        key: `edge-${edge.id}`,
        title: `${up.title} (${edge.fromChannel})`,
        channel: edge.fromChannel,
        imageRel: getUpstreamImagePreview(up),
      });
    }

    if (isVideo && node.video) {
      for (const rel of node.video.refImages) {
        if (frames.some(frame => frame.path === rel)) continue;
        items.push({
          key: `ref-${rel}`,
          title: rel.split('/').pop() ?? rel,
          channel: 'Image',
          imageRel: rel,
          removableRef: rel,
        });
      }
    }
    return items;
  }, [canvas.edges, canvas.nodes, isVideo, node]);

  const handleUploadAsset = async () => {
    try {
      const filters = isAudio
        ? [{ name: '音频文件', extensions: ['wav', 'mp3', 'm4a', 'ogg', 'flac'] }]
        : [{ name: '图片或音频', extensions: ['png', 'jpg', 'jpeg', 'webp', 'wav', 'mp3', 'm4a'] }];
      const absPath = await window.videoflow.openFile({ title: '选择参考素材', filters });
      if (!absPath) return;
      const isAudioFile = /\.(wav|mp3|m4a|ogg|flac)$/i.test(absPath);
      const slots = frameSlots(node, canvas.edges);
      if (!isAudioFile && slots.length && slots.every(slot => slot.edge || slot.path)) {
        return onNotify('帧已挂满，请先移除对应素材或在属性中更换');
      }
      const res = await window.videoflow.importAssetFile({
        seriesId: resolvedSeriesId,
        sourcePath: absPath,
        target: isAudioFile ? 'episode_audio' : 'episode_keyframe',
        episodeId: resolvedEpisodeId,
      });
      if (isVideo && node.video) {
        if (isAudioFile) {
          if (!node.video.refAudios.includes(res.assetPath)) {
            await onUpdateNode(node.id, {
              video: { ...node.video, refAudios: [...node.video.refAudios, res.assetPath] },
            });
          }
        } else {
          await onUpdateNode(node.id, { video: attachImage(node, canvas.edges, res.assetPath) });
        }
      } else {
        await onUpdateNode(node.id, { outputPath: res.assetPath });
      }
      onNotify(`已上传并挂载 ${absPath.split(/[\\/]/).pop() ?? '素材'}`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const handleGenerate = async () => {
    setBusy(true);
    try {
      await flushPending();
      // The persisted selection is the source of truth, including changes flushed on blur.
      await onRunNode(node.id, { count: isVideo ? drawCount : 1 });
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSetPreset = (key: StylePresetKey, value: string | null) => {
    setOpenPresetKey(null);
    void onUpdateNode(node.id, {
      stylePresets: {
        ...(node.stylePresets ?? {}),
        [key]: value,
      },
    });
  };

  const baseMaxWidth = expanded ? 760 : 668;
  const anchoredPos = useMemo(() => {
    if (!anchorScreenPos) return null;
    const cw = containerSize?.width ?? 1080;
    const ch = containerSize?.height ?? 720;
    const barWidth = Math.min(baseMaxWidth, Math.max(320, cw - 32));
    const usableHeight = Math.max(240, ch - (bottomTimelineDocked ? 10 : 44));
    return clampFloatingBarPosition(
      anchorScreenPos,
      barWidth,
      measuredHeight,
      { width: cw, height: usableHeight },
      16,
      14,
    );
  }, [anchorScreenPos, baseMaxWidth, bottomTimelineDocked, containerSize, measuredHeight]);

  const barWidth = Math.min(baseMaxWidth, (containerSize?.width ?? 1080) - 32);
  const compact = barWidth < 640;
  const [extraMenu, setExtraMenu] = useState<'reference' | 'more' | null>(null);

  const closeMenus = () => {
    setExtraMenu(null);
    setOpenPresetKey(null);
    setTemplatesOpen(false);
    setSpecOpen(false);
  };

  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) closeMenus();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenus();
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  const inputChannels = new Set(getDynamicInputPorts(node).map(p => p.channel));
  const references = canvas.nodes.flatMap(up => {
    const channels: Record<string, PortChannel> = {
      Script: 'Text', Text: 'Text', Director: 'Text', Image: 'Image',
      Stage3D: 'Image', Video: 'Video', Audio: 'Audio',
    };
    const channel = channels[up.kind];
    if (up.id === node.id || !inputChannels.has(channel) ||
        canvas.edges.some(e => e.fromNodeId === up.id && e.toNodeId === node.id)) return [];
    return [{ up, channel }];
  });
  const ratioLabel = formatAspectRatio(node.video?.width, node.video?.height);
  const resLabel = formatResolution(node.video?.width, node.video?.height);
  const enabledProviders = providers.filter((p) => p.enabled);

  return (
    <div
      ref={barRef}
      className={`nodrag nopan absolute z-20 rounded-[22px] text-xs ${
        anchoredPos ? '' : `left-1/2 -translate-x-1/2 ${bottomOffsetClass}`
      }`}
      style={{
        background: 'var(--bg-popover)',
        border: '1px solid var(--line-default)',
        boxShadow: 'var(--shadow-float)',
        width: barWidth,
        ...(anchoredPos ? { left: anchoredPos.left, top: anchoredPos.top } : {}),
      }}
      onClick={(e) => e.stopPropagation()}
    >
      {/* Colab shared_comfy compact quick bar */}
      {isPlugin && plugin?.mode === 'shared_comfy' ? (
        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-3">
          <div className="flex min-w-0 items-center gap-2 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
            <Cpu className="h-4 w-4 shrink-0" style={{ color: 'var(--accent-edge)' }} />
            <span className="truncate">
              会话 <code className="font-mono">{plugin.sessionName}</code> · {plugin.gpu}
              {matchedSession?.forwardedUrl ? ` · ${matchedSession.forwardedUrl}` : ' · 未启动端口转发'}
            </span>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={plugin.gpu}
              onChange={(e) =>
                void onUpdateNode(node.id, {
                  plugin: { ...plugin, gpu: e.target.value as ColabGpuTier },
                })
              }
              className="vf-select w-20 px-2 py-1 text-[11px]"
            >
              {GPU_TIERS.map((g) => (
                <option key={g} value={g}>
                  {g}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => onToggleColab(node.id, matchedSession?.status === 'running' ? 'stop' : 'start')}
              className={
                matchedSession?.status === 'running'
                  ? 'vf-btn-dark rounded-lg px-3 py-1.5 text-[11px]'
                  : 'inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-[11px] font-medium'
              }
              style={
                matchedSession?.status === 'running'
                  ? undefined
                  : { background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }
              }
            >
              {matchedSession?.status === 'running' ? (
                <>
                  <Square className="h-3 w-3" fill="currentColor" /> 释放 GPU
                </>
              ) : (
                <>
                  <Play className="h-3 w-3" /> 开机并转发 ComfyUI
                </>
              )}
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Row 1: Cinematic preset strip (Video / Image) */}
          {(isVideo || isImage) && (
            <div
              className="grid grid-cols-5 gap-2 px-2 py-2"
              style={{ borderBottom: '1px solid var(--line-subtle)' }}
            >
              {STYLE_PRESET_GROUPS.map((group) => {
                const currentVal = node.stylePresets?.[group.key] ?? null;
                const isOpen = openPresetKey === group.key;
                return (
                  <div key={group.key} className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setExtraMenu(null);
                        setTemplatesOpen(false);
                        setSpecOpen(false);
                        setOpenPresetKey(isOpen ? null : group.key);
                      }}
                      className="flex h-12 w-full cursor-pointer items-center gap-2 rounded-[15px] px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: 'var(--bg-chip)',
                        border: `1px solid ${currentVal || isOpen ? 'var(--line-strong)' : 'var(--line-subtle)'}`,
                        color: 'var(--ink-primary)',
                      }}
                      title={currentVal ? `${group.label}：${currentVal}` : `选择${group.label}`}
                    >
                      <span className={`vf-preset vf-preset-${group.key} flex h-7 w-9 shrink-0 items-center justify-center rounded-lg`} aria-hidden>
                        <group.Icon className="h-4 w-4" />
                      </span>
                      <span className="truncate text-[12px] font-normal">
                        {currentVal || group.label}
                      </span>
                    </button>

                    {isOpen && (
                      <div
                        className="absolute bottom-full left-0 z-30 mb-1.5 w-40 rounded-xl p-1 text-[11px]"
                        style={{
                          background: 'var(--bg-popover)',
                          border: '1px solid var(--line-default)',
                          boxShadow: 'var(--shadow-modal)',
                        }}
                      >
                        <div className="flex items-center justify-between px-2 py-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                          <span>{group.label}</span>
                          {currentVal && (
                            <button
                              type="button"
                              onClick={() => handleSetPreset(group.key, null)}
                              className="cursor-pointer hover:underline"
                              style={{ color: 'var(--ink-secondary)' }}
                            >
                              清除
                            </button>
                          )}
                        </div>
                        {group.options.map((opt) => {
                          const active = currentVal === opt;
                          return (
                            <button
                              key={opt}
                              type="button"
                              onClick={() => handleSetPreset(group.key, opt)}
                              className="flex w-full cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                              style={{
                                background: active ? 'var(--bg-chip)' : undefined,
                                color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                              }}
                            >
                              <span className="truncate">{opt}</span>
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {/* Row 2: Quick attach bar */}
          <div className="flex flex-wrap items-center justify-between gap-1.5 px-3 pt-2.5 pb-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {!isPlugin && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      closeMenus();
                      void handleUploadAsset();
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ background: 'var(--bg-chip)', color: 'var(--ink-secondary)' }}
                  >
                    <Plus className="h-3 w-3" />
                    <span>上传</span>
                  </button>
                  <div className="relative">
                    <button type="button" aria-expanded={extraMenu === 'reference'}
                      onClick={() => {
                        closeMenus();
                        if (extraMenu !== 'reference') setExtraMenu('reference');
                      }}
                      className="vf-btn-dark h-6 gap-1 rounded-lg px-2 text-[11px]">
                      <Layers className="h-3 w-3" />画布参考
                    </button>
                    {extraMenu === 'reference' && (
                      <div className="vf-float-strong absolute bottom-full left-0 z-30 mb-1.5 max-h-52 w-56 overflow-y-auto rounded-xl p-1.5 text-[11px]">
                        {references.length ? references.map(({ up, channel }) => (
                          <button key={up.id} type="button" className="vf-btn-ghost flex w-full justify-start gap-2 px-2 py-2"
                            onClick={async () => {
                              closeMenus();
                              try {
                                if (draftPrompt.endsWith('@')) handlePromptChange(draftPrompt.slice(0, -1));
                                await flushPending();
                                await onConnectReference?.(up, channel);
                              } catch (error) { onNotify(error instanceof Error ? error.message : '无法连接此节点'); }
                            }}>
                            <span className="truncate">{up.title}</span>
                            <span className="ml-auto text-[var(--ink-muted)]">{channel}</span>
                          </button>
                        )) : <p className="p-2 text-[var(--ink-muted)]">当前模式下没有可连接的节点</p>}
                        <button type="button" className="vf-btn-ghost w-full justify-start px-2 py-2"
                          onClick={() => { closeMenus(); onOpenAssets?.('scenes'); }}>打开场景素材库</button>
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      closeMenus();
                      onOpenAssets?.('entities');
                    }}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                    style={{ background: 'var(--bg-chip)', color: 'var(--ink-secondary)' }}
                  >
                    <Users className="h-3 w-3" />
                    <span>角色库</span>
                  </button>
                </>
              )}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setOpenPresetKey(null);
                    setSpecOpen(false);
                    setTemplatesOpen((v) => !v);
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-lg px-2 py-1 text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                  style={{ background: 'var(--bg-chip)', color: 'var(--ink-secondary)' }}
                >
                  <Sparkles className="h-3 w-3" />
                  <span>预设提示词</span>
                </button>
                {templatesOpen && (
                  <div
                    className="absolute bottom-full left-0 z-30 mb-1.5 w-64 rounded-xl p-1 text-[11px]"
                    style={{
                      background: 'var(--bg-popover)',
                      border: '1px solid var(--line-default)',
                      boxShadow: 'var(--shadow-modal)',
                    }}
                  >
                    {PROMPT_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.label}
                        type="button"
                        onClick={() => {
                          const next = draftPrompt.trim()
                            ? `${draftPrompt.trim()}，${tpl.text}`
                            : tpl.text;
                          handlePromptChange(next);
                          setTemplatesOpen(false);
                        }}
                        className="flex w-full cursor-pointer flex-col items-start rounded-lg px-2.5 py-1.5 text-left transition-colors hover:bg-[var(--bg-hover)]"
                      >
                        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          {tpl.label}
                        </span>
                        <span className="line-clamp-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                          {tpl.text}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div className="relative">
                <button type="button" className="vf-btn-dark h-6 gap-1 rounded-lg px-2 text-[11px]"
                  aria-expanded={extraMenu === 'more'}
                  onClick={() => { closeMenus(); if (extraMenu !== 'more') setExtraMenu('more'); }}>
                  <MoreHorizontal className="h-3 w-3" /> 更多
                </button>
                {extraMenu === 'more' && (
                  <div className="vf-float-strong absolute bottom-full right-0 z-30 mb-1.5 w-36 rounded-xl p-1 text-[11px]">
                    <button type="button" className="vf-btn-ghost w-full justify-start px-2 py-2"
                      onClick={() => { closeMenus(); onOpenAdvanced(node.id); }}>
                      <SlidersHorizontal className="h-3.5 w-3.5" /> 节点属性
                    </button>
                    {onDuplicate && <button type="button" className="vf-btn-ghost w-full justify-start px-2 py-2"
                      onClick={() => { closeMenus(); void onDuplicate(node.id); }}>
                      <Copy className="h-3.5 w-3.5" /> 复制节点
                    </button>}
                    {onDelete && <button type="button" className="vf-btn-ghost w-full justify-start px-2 py-2 text-[var(--err)]"
                      onClick={() => { closeMenus(); void onDelete(node.id); }}>
                      <Trash2 className="h-3.5 w-3.5" /> 删除节点
                    </button>}
                  </div>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              className="vf-btn-ghost h-6 w-6 rounded-md p-0"
              title={expanded ? '收起输入框' : '展开输入框'}
            >
              {expanded ? <Minimize2 className="h-3.5 w-3.5" /> : <Maximize2 className="h-3.5 w-3.5" />}
            </button>
          </div>

          {/* Row 3: Numbered upstream slot thumbnails (40x40) */}
          {slotTiles.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-3 pb-1">
              {slotTiles.map((slot, idx) => (
                <div
                  key={slot.key}
                  title={slot.title}
                  data-frame-role={slot.frame?.port}
                  className="group/slot relative flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-lg"
                  style={{
                    background: 'var(--bg-chip)',
                    border: '1px solid var(--line-default)',
                  }}
                >
                  {slot.imageRel ? (
                    <img
                      src={createMediaUrl(resolvedSeriesId, slot.imageRel)}
                      alt={slot.title}
                      className="h-full w-full object-cover"
                      draggable={false}
                    />
                  ) : slot.channel === 'Video' ? (
                    <Film className="h-4 w-4" style={{ color: 'var(--ink-secondary)' }} />
                  ) : slot.channel === 'Audio' ? (
                    <Volume2 className="h-4 w-4" style={{ color: 'var(--ink-secondary)' }} />
                  ) : slot.channel === 'Image' ? (
                    <ImageIcon className="h-4 w-4" style={{ color: 'var(--ink-secondary)' }} />
                  ) : (
                    <AlignLeft className="h-4 w-4" style={{ color: 'var(--ink-secondary)' }} />
                  )}
                  <span
                    className="vf-tabular pointer-events-none absolute left-0.5 top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded px-0.5 font-mono text-[9px] font-medium leading-none"
                    style={{
                      background: 'var(--bg-shell)',
                      color: 'var(--ink-primary)',
                    }}
                  >
                    {slot.frame?.label ?? idx + 1}
                  </span>
                  {slot.removableRef && isVideo && node.video && (
                    <button
                      type="button"
                      onClick={() =>
                        void onUpdateNode(node.id, {
                          video: {
                            ...node.video!,
                            ...(slot.frame && !slot.frame.legacy ? { [slot.frame.field]: null } :
                              { refImages: node.video!.refImages.filter((x) => x !== slot.removableRef) }),
                          },
                        })
                      }
                      className="absolute right-0.5 top-0.5 hidden h-3.5 w-3.5 cursor-pointer items-center justify-center rounded group-hover/slot:flex"
                      style={{ background: 'var(--bg-scrim)', color: 'var(--cta-primary-bg)' }}
                      title="移除参考图"
                    >
                      <X className="h-2.5 w-2.5 text-white" />
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Row 4: Textarea */}
          <div className="px-3 py-1">
            <textarea
              rows={expanded ? 5 : compact ? 2 : 3}
              value={draftPrompt}
              onChange={e => {
                handlePromptChange(e.target.value);
                if (!isPlugin) setExtraMenu(e.target.value.endsWith('@') ? 'reference' : null);
              }}
              onFocus={closeMenus}
              onBlur={() => void flushPending()}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                  e.preventDefault();
                  if (isPlugin) {
                    void flushPending().then(() => onToggleColab(node.id, 'run_script'));
                  } else {
                    void handleGenerate();
                  }
                }
              }}
              placeholder={
                isPlugin
                  ? '描述传给 Colab 脚本的 prompt 参数（⌘Enter 运行）'
                  : '描述你想要生成的画面，@ 引用素材'
              }
              className="w-full resize-none bg-transparent py-1 text-[13px] leading-relaxed outline-none placeholder:text-[var(--ink-muted)]"
              style={{ color: 'var(--ink-primary)' }}
            />
          </div>

          {/* Row 5: Bottom controls */}
          <div
            className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5"
            style={{ borderTop: '1px solid var(--line-subtle)' }}
          >
            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
              {!isPlugin && (
                <select
                  title="选择模型或算力"
                  value={selectedComputeValue}
                  onChange={(e) => handleComputeChange(e.target.value)}
                  className={`vf-select w-auto ${compact ? 'max-w-[96px]' : 'max-w-[142px]'} rounded-lg px-2 py-1 text-[11px]`}
                  style={{ background: 'var(--bg-chip)', borderColor: 'var(--line-subtle)' }}
                  aria-label="选择模型或算力"
                >
                  <option value="">自动算力</option>
                  {compute?.colabSession && !runningColabEndpoints.some(s => s.name === compute.colabSession) &&
                    <option value={`colab:${compute.colabSession}`} disabled>Colab · {compute.colabSession}（离线）</option>}
                  {filteredCurated.length > 0 && (
                    <optgroup label="推荐模型">
                      {filteredCurated.map((m) => (
                        <option key={`${m.providerKind}:${m.id}`} value={`curated:${m.providerKind}:${m.id}`}
                          disabled={!enabledProviders.some(p => p.kind === m.providerKind)}>
                          {m.name}{enabledProviders.some(p => p.kind === m.providerKind) ? '' : ' · 未配置'}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {enabledProviders.length > 0 && (
                    <optgroup label="已配置算力">
                      {enabledProviders.map((p) => {
                        const eps = (p.config.endpoints ?? []).filter((e) => e.enabled);
                        const label =
                          p.kind === 'comfyui' && eps.length > 0
                            ? `${p.label} (${eps.length})`
                            : p.label;
                        return (
                          <option key={p.providerId} value={p.providerId}>
                            {label}
                          </option>
                        );
                      })}
                    </optgroup>
                  )}
                  {runningColabEndpoints.length > 0 && (
                    <optgroup label="在线 Colab 会话">
                      {runningColabEndpoints.map((s) => (
                        <option key={s.name} value={`colab:${s.name}`}>
                          {s.web ? s.raw : `Colab · ${s.name} (${s.gpu ?? 'GPU'})`}
                        </option>
                      ))}
                    </optgroup>
                  )}
                  {isVideo && <option value="__google_flow__">Google Flow 分流</option>}
                </select>
              )}

              {isVideo && node.video && (
                <>
                  <select
                    value={node.video.mode}
                    onChange={(e) =>
                      void onUpdateNode(node.id, {
                        video: withVideoMode(node.video!, e.target.value as VideoMode),
                      })
                    }
                    className="vf-select w-auto rounded-lg px-2 py-1 text-[11px]"
                    style={{ background: 'var(--bg-chip)', borderColor: 'var(--line-subtle)' }}
                    aria-label="视频生成模式"
                  >
                    {VIDEO_MODES.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>

                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => {
                        setOpenPresetKey(null);
                        setTemplatesOpen(false);
                        setSpecOpen((v) => !v);
                      }}
                      className="vf-tabular inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11px] transition-colors hover:bg-[var(--bg-hover)]"
                      style={{
                        background: 'var(--bg-chip)',
                        border: `1px solid ${specOpen ? 'var(--line-strong)' : 'var(--line-subtle)'}`,
                        color: 'var(--ink-secondary)',
                      }}
                    >
                      <span>{ratioLabel}</span>
                      <span style={{ color: 'var(--line-strong)' }}>|</span>
                      <span>{resLabel}</span>
                      <span style={{ color: 'var(--line-strong)' }}>|</span>
                      <span>{secVal}s</span>
                      <span style={{ color: 'var(--line-strong)' }}>|</span>
                      {!compact && <><span>{fixedFrameSteps ? 8 : node.video.steps}步</span><span style={{color:'var(--line-strong)'}}>|</span></>}
                      <span>{drawCount}个</span>
                      <span style={{ color: 'var(--line-strong)' }}>|</span>
                      {node.video.nativeAudio ? (
                        <Volume2 className="h-3 w-3" style={{ color: 'var(--ink-primary)' }} />
                      ) : (
                        <VolumeX className="h-3 w-3" style={{ color: 'var(--ink-muted)' }} />
                      )}
                      <ChevronDown className="h-3 w-3" />
                    </button>

                    {specOpen && (
                      <div
                        className="absolute bottom-full right-0 z-30 mb-1.5 max-h-[min(365px,52vh)] w-64 space-y-2.5 overflow-y-auto rounded-xl p-3 text-[11px]"
                        style={{
                          background: 'var(--bg-popover)',
                          border: '1px solid var(--line-default)',
                          boxShadow: 'var(--shadow-modal)',
                        }}
                      >
                        <div>
                          <div className="mb-2 grid grid-cols-2 gap-2">
                            {(['画幅', '分辨率'] as const).map(key => (
                              <label key={key} className="space-y-1 text-[10px] text-[var(--ink-muted)]">
                                {key}
                                <select aria-label={key} className="vf-select px-1.5 py-1 text-[11px]"
                                  value={key === '画幅' ? ratioLabel : resLabel}
                                  onChange={e => {
                                    const [w, h] = (key === '画幅' ? e.target.value : ratioLabel).split(':').map(Number);
                                    const short = key === '分辨率' ? parseInt(e.target.value) : Math.min(node.video!.width, node.video!.height);
                                    const scale = short / Math.min(w, h);
                                    void onUpdateNode(node.id, { video: { ...node.video!,
                                      width: Math.round(w * scale / 2) * 2, height: Math.round(h * scale / 2) * 2 } });
                                  }}>
                                  {[...new Set(key === '画幅' ? ['16:9', '9:16', '1:1', '4:3', ratioLabel] :
                                    ['480P', '720P', '1080P', resLabel])].map(option =>
                                      <option key={option} value={option}>{option}</option>)}
                                </select>
                              </label>
                            ))}
                          </div>
                          <div className="mb-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                            时长
                          </div>
                          <div className="grid grid-cols-4 gap-1">
                            {[3, 4, 5, 8].map((s) => (
                              <button
                                key={s}
                                type="button"
                                onClick={() =>
                                  void onUpdateNode(node.id, {
                                    video: { ...node.video!, lengthFrames: s * fps },
                                  })
                                }
                                className="cursor-pointer rounded-md py-1 font-mono"
                                style={{
                                  background: secVal === s ? 'var(--cta-primary-bg)' : 'var(--bg-chip)',
                                  color: secVal === s ? 'var(--cta-primary-fg)' : 'var(--ink-secondary)',
                                }}
                              >
                                {s}s
                              </button>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div>
                            <div className="mb-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                              步数
                            </div>
                            <div className="grid grid-cols-2 gap-1">
                              {(fixedFrameSteps ? [8] : [4, 8]).map((st) => (
                                <button
                                  key={st}
                                  type="button"
                                  onClick={() =>
                                    void onUpdateNode(node.id, {
                                      video: { ...node.video!, steps: st },
                                    })
                                  }
                                  className="cursor-pointer rounded-md py-1 font-mono"
                                  style={{
                                    background: (fixedFrameSteps || node.video!.steps === st) ? 'var(--cta-primary-bg)' : 'var(--bg-chip)',
                                    color: (fixedFrameSteps || node.video!.steps === st) ? 'var(--cta-primary-fg)' : 'var(--ink-secondary)',
                                  }}
                                >
                                  {st}步
                                </button>
                              ))}
                            </div>
                          </div>

                          <div>
                            <div className="mb-1 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                              数量
                            </div>
                            <div className="grid grid-cols-3 gap-1">
                              {[1, 2, 4].map((c) => (
                                <button
                                  key={c}
                                  type="button"
                                  onClick={() => setDrawCount(c)}
                                  className="cursor-pointer rounded-md py-1 font-mono"
                                  style={{
                                    background: drawCount === c ? 'var(--cta-primary-bg)' : 'var(--bg-chip)',
                                    color: drawCount === c ? 'var(--cta-primary-fg)' : 'var(--ink-secondary)',
                                  }}
                                >
                                  ×{c}
                                </button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div
                          className="flex items-center justify-between pt-2"
                          style={{ borderTop: '1px solid var(--line-subtle)' }}
                        >
                          <span style={{ color: 'var(--ink-secondary)' }}>保留原生音轨</span>
                          <button
                            type="button"
                            onClick={() =>
                              void onUpdateNode(node.id, {
                                video: { ...node.video!, nativeAudio: !node.video!.nativeAudio },
                              })
                            }
                            className="cursor-pointer rounded-md px-2 py-0.5 text-[10px]"
                            style={{
                              background: node.video.nativeAudio ? 'var(--ok-soft)' : 'var(--bg-chip)',
                              color: node.video.nativeAudio ? 'var(--ok)' : 'var(--ink-muted)',
                            }}
                          >
                            {node.video.nativeAudio ? '开启' : '关闭'}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </>
              )}

              {isPlugin && plugin && (
                <>
                  <select
                    value={plugin.gpu}
                    onChange={(e) =>
                      void onUpdateNode(node.id, {
                        plugin: { ...plugin, gpu: e.target.value as ColabGpuTier },
                      })
                    }
                    className="vf-select w-auto px-2 py-1 text-[11px]"
                  >
                    {GPU_TIERS.map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() =>
                      void onUpdateNode(node.id, {
                        plugin: { ...plugin, keepRuntime: !plugin.keepRuntime },
                      })
                    }
                    className="vf-btn-dark px-2 py-1 text-[10px]"
                  >
                    {plugin.keepRuntime ? '跑完保活' : '跑完释放'}
                  </button>
                </>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  closeMenus();
                  onOpenAdvanced(node.id);
                }}
                className="vf-btn-ghost h-8 w-8 rounded-lg p-0"
                title="高级参数"
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
              </button>

              {isPlugin ? (
                <button
                  type="button"
                  onClick={() => void flushPending().then(() => onToggleColab(node.id, 'run_script'))}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-3.5 text-[11px] font-medium transition-opacity hover:opacity-90"
                  style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
                >
                  <Play className="h-3 w-3" />
                  <span>运行脚本</span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  aria-label="生成"
                  onClick={() => void handleGenerate()}
                  className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg px-4 text-[11px] font-medium transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-45"
                  style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
                >
                  <Sparkles className="h-3 w-3" />
                  {!compact && <span>{busy ? '提交中…' : '生成'}</span>}
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

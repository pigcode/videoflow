import { memo, useEffect, useState, type ReactNode } from 'react';
import {
  Handle,
  NodeResizer,
  NodeToolbar,
  Position,
  type NodeProps,
} from '@xyflow/react';
import {
  AlignLeft,
  Camera,
  Code2,
  UserRoundPlus,
  RefreshCw,
  Box,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Copy,
  FileText,
  Film,
  Image as ImageIcon,
  Layers,
  Music,
  Play,
  Plus,
  ScanSearch,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
  Zap,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import {
  getDynamicInputPorts,
  type CanvasNode,
  type ColabSessionInfo,
  type ComfyPreviewPayload,
  type PortChannel,
} from '@shared/studio-types';
import { getPortPercentTop, resolveInputHandleId } from './history';

export type NodeQuickAction = 'edit_self' | 'text_to_video' | 'image_to_prompt' | 'text_to_music';

export interface StudioNodeData extends Record<string, unknown> {
  seriesId: string;
  canvasNode: CanvasNode;
  connectedInputs?: PortChannel[];
  highlighted?: boolean;
  shotCount?: number;
  totalDurationSec?: number;
  clipDurationSec?: number;
  colabSession?: ColabSessionInfo | null;
  preview?: ComfyPreviewPayload | null;
  onRun?: (nodeId: string) => void;
  onInspect?: (nodeId: string) => void;
  onDuplicate?: (nodeId: string) => void;
  onDelete?: (nodeId: string) => void;
  onSelectTake?: (nodeId: string, takeId: string) => void;
  onToggleColab?: (nodeId: string, action: 'start' | 'stop' | 'run_script') => void;
  onResizeFrame?: (nodeId: string, width: number, height: number, position: CanvasNode['position']) => void;
  onRenameFrame?: (nodeId: string, title: string) => void;
  onOpenTimeline?: () => void;
  onStill?:(nodeId:string)=>void;
  onStudioTask?:(arg:import('@shared/space/types').SpaceLaunch)=>void;
  onOpenStage3D?: (nodeId: string, sceneId: string, action?: 'sync' | 'actor' | 'model' | 'perform') => void;
  episodeId?: string;
  stageSources?: Array<{ id: string; title: string; path?: string }>;
  onInterrupt?: (nodeId: string) => void;
  onQuickAction?: (nodeId: string, action: NodeQuickAction) => void;
  onUpdateText?: (nodeId: string, text: string) => void;
}

const OUTPUT_PORTS_BY_KIND: Record<string, Array<{ channel: PortChannel; label: string }>> = {
  Text: [{ channel: 'Text', label: '文本输出' }],
  Script: [{ channel: 'Text', label: '剧本输出' }],
  Director: [{ channel: 'Text', label: '分镜方案输出' }],
  Image: [{ channel: 'Image', label: '图像输出' }],
  Stage3D: [{ channel: 'Image', label: '快照输出' }],
  Video: [{ channel: 'Video', label: '视频输出' }],
  Audio: [{ channel: 'Audio', label: '音频输出' }],
  Editor: [{ channel: 'Video', label: '合成视频输出' }],
  ColabPlugin: [
    { channel: 'Text', label: '文本输出' },
    { channel: 'Image', label: '图像输出' },
    { channel: 'Video', label: '视频输出' },
    { channel: 'Audio', label: '音频输出' },
  ],
  Frame: [],
};

const PORT_DOT_COLOR: Record<PortChannel, string> = {
  Text: 'var(--port-text)',
  Image: 'var(--port-image)',
  Video: 'var(--port-video)',
  Audio: 'var(--port-audio)',
};

const FALLBACK_TITLE_BY_KIND: Record<string, string> = {
  Text: '文本节点',
  Script: '脚本节点',
  Director: '导演节点',
  Image: '图像节点',
  Video: '视频节点',
  Audio: '音频节点',
  Editor: '合成输出',
  Stage3D: '3D 场景',
  ColabPlugin: 'Colab 插件',
  Frame: '分组',
};

function StatusDot({ node }: { node: CanvasNode }) {
  if (node.status === 'running' || node.status === 'queued') {
    return (
      <span
        className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full"
        style={{ background: 'var(--accent-edge)' }}
        title="执行中"
      />
    );
  }
  if (node.status === 'failed') {
    return (
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: 'var(--err)' }}
        title={node.errorMessage ?? '失败'}
      />
    );
  }
  if (node.stale) {
    return (
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: 'var(--warn)' }}
        title={node.staleReason ?? '上游已变更'}
      />
    );
  }
  if (node.takes.length > 0 || node.status === 'completed') {
    return (
      <span
        className="h-1.5 w-1.5 shrink-0 rounded-full"
        style={{ background: 'var(--ok)' }}
        title="就绪"
      />
    );
  }
  return null;
}

function getShotAssets(node: CanvasNode) {
  const takeIdx = node.selectedTakeId
    ? node.takes.findIndex((t) => t.takeId === node.selectedTakeId)
    : node.takes.length - 1;
  const resolvedIdx = takeIdx >= 0 ? takeIdx : node.takes.length - 1;
  const take = resolvedIdx >= 0 ? node.takes[resolvedIdx] : undefined;
  const firstAsset = take?.outputAssets[0] ?? node.outputPath ?? null;
  const isVideoAsset = firstAsset ? /\.(mp4|mov|webm|m4v)$/i.test(firstAsset) : false;
  const poster =
    node.shotMeta?.blocking?.keyframePath ??
    (node.shotMeta?.blocking?.control && !isVideoAsset ? node.shotMeta.blocking.snapshotPath : undefined) ??
    node.video?.firstFrame ??
    node.video?.refImages?.[0] ??
    (firstAsset && !isVideoAsset
      ? firstAsset
      : isVideoAsset
        ? null
        : (node.shotMeta?.blocking?.snapshotPath ?? null));
  const videoRel = isVideoAsset ? firstAsset : null;
  return { take, takeIndex: resolvedIdx, poster, videoRel };
}

function SharedToolbar({
  selected,
  runLabel,
  nodeId,
  data,
}: {
  selected: boolean;
  runLabel?: string;
  nodeId: string;
  data: StudioNodeData;
}) {
  return (
    <NodeToolbar isVisible={selected && (!runLabel || data.canvasNode.kind === 'ColabPlugin')} position={Position.Top} offset={10}>
      <div className="vf-float-strong nodrag nopan flex items-center gap-0.5 rounded-full px-1.5 py-1 text-[11px]">
        {runLabel && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              data.onRun?.(nodeId);
            }}
            className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium transition-opacity hover:opacity-90"
            style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
          >
            <Play className="h-3 w-3" />
            <span>{runLabel}</span>
          </button>
        )}
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            data.onInspect?.(nodeId);
          }}
          className="vf-btn-ghost rounded-full px-2.5 py-1 text-[11px]"
        >
          <SlidersHorizontal className="h-3 w-3" />
          <span>属性</span>
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            data.onDuplicate?.(nodeId);
          }}
          className="vf-btn-ghost rounded-full p-1"
          title="复制节点"
        >
          <Copy className="h-3 w-3" />
        </button>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            data.onDelete?.(nodeId);
          }}
          className="vf-btn-ghost rounded-full p-1"
          title="删除节点"
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
    </NodeToolbar>
  );
}

function FloatingPortHandles({ node, selected, connected }: {
  node: CanvasNode; selected: boolean; connected?: PortChannel[];
}) {
  const inputPorts = getDynamicInputPorts(node, connected);
  const outputPorts = OUTPUT_PORTS_BY_KIND[node.kind] ?? OUTPUT_PORTS_BY_KIND.Text;
  const bridgePointerClass = selected
    ? 'pointer-events-auto'
    : 'pointer-events-none group-hover:pointer-events-auto';
  const plusVisibilityClass = selected
    ? 'opacity-100'
    : 'opacity-0 group-hover:opacity-100';

  return (
    <>
      {inputPorts.map((port, idx) => {
        const handleId = resolveInputHandleId(inputPorts, idx);
        const top = getPortPercentTop(idx, inputPorts.length);
        return (
          <Handle
            key={handleId}
            id={handleId}
            type="target"
            position={Position.Left}
            title={`${port.label} (${port.channel})`}
            aria-label={port.label}
            isConnectable={!port.id.startsWith('retained-')}
            className="vf-port-anchor group/port"
            style={{
              top,
              left: -1,
              width: 2,
              height: 2,
              minWidth: 0,
              minHeight: 0,
              padding: 0,
              border: 'none',
              borderRadius: 0,
              background: 'transparent',
              overflow: 'visible',
              transform: 'translate(0, -50%)',
              zIndex: 4,
            }}
          >
            <span
              className={`vf-port-bridge nodrag nopan absolute top-1/2 flex h-[34px] w-[38px] -translate-y-1/2 items-center ${bridgePointerClass}`}
              style={{ right: 0, justifyContent: 'flex-start', paddingLeft: 3 }}
            >
              <span className={`vf-port-plus transition-opacity duration-150 ${plusVisibilityClass}`}>
                <Plus className="pointer-events-none h-3.5 w-3.5" strokeWidth={1.75} />
              </span>
            </span>
            {inputPorts.length > 1 && (
              <span
                className="pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] opacity-0 transition-opacity group-hover/port:opacity-100"
                style={{
                  right: 40,
                  background: 'var(--bg-popover)',
                  border: '1px solid var(--line-default)',
                  color: 'var(--ink-secondary)',
                  boxShadow: 'var(--shadow-float)',
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: PORT_DOT_COLOR[port.channel] }}
                />
                <span>{port.label}</span>
              </span>
            )}
          </Handle>
        );
      })}

      {outputPorts.map((port, idx) => {
        const handleId = `out-${port.channel}`;
        const top = getPortPercentTop(idx, outputPorts.length);
        return (
          <Handle
            key={handleId}
            id={handleId}
            type="source"
            position={Position.Right}
            title={port.label}
            aria-label={port.label}
            className="vf-port-anchor group/port"
            style={{
              top,
              right: -1,
              width: 2,
              height: 2,
              minWidth: 0,
              minHeight: 0,
              padding: 0,
              border: 'none',
              borderRadius: 0,
              background: 'transparent',
              overflow: 'visible',
              transform: 'translate(0, -50%)',
              zIndex: 4,
            }}
          >
            <span
              className={`vf-port-bridge nodrag nopan absolute top-1/2 flex h-[34px] w-[38px] -translate-y-1/2 items-center ${bridgePointerClass}`}
              style={{ left: 0, justifyContent: 'flex-end', paddingRight: 3 }}
            >
              <span className={`vf-port-plus transition-opacity duration-150 ${plusVisibilityClass}`}>
                <Plus className="pointer-events-none h-3.5 w-3.5" strokeWidth={1.75} />
              </span>
            </span>
            {outputPorts.length > 1 && (
              <span
                className="pointer-events-none absolute top-1/2 flex -translate-y-1/2 items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[10px] opacity-0 transition-opacity group-hover/port:opacity-100"
                style={{
                  left: 40,
                  background: 'var(--bg-popover)',
                  border: '1px solid var(--line-default)',
                  color: 'var(--ink-secondary)',
                  boxShadow: 'var(--shadow-float)',
                }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: PORT_DOT_COLOR[port.channel] }}
                />
                <span>{port.label}</span>
              </span>
            )}
          </Handle>
        );
      })}
    </>
  );
}

function LivePreviewOverlay({
  node,
  preview,
  onInterrupt,
}: {
  node: CanvasNode;
  preview?: ComfyPreviewPayload | null;
  onInterrupt?: (nodeId: string) => void;
}) {
  const isRunning = node.status === 'running' || node.status === 'queued';
  const hasImage = Boolean(preview?.previewDataUrl);
  const hasProgress =
    typeof preview?.value === 'number' && typeof preview?.max === 'number' && preview.max > 0;
  if (!hasImage && !(isRunning && hasProgress)) return null;

  const pct = hasProgress
    ? Math.max(0, Math.min(100, Math.round((preview!.value! / preview!.max!) * 100)))
    : 0;

  return (
    <div
      className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-end overflow-hidden"
      style={{ background: hasImage ? 'var(--bg-node)' : 'var(--bg-scrim)' }}
    >
      {hasImage && (
        <img
          src={preview!.previewDataUrl}
          alt={`${node.title} 实时预览`}
          className="h-full w-full object-cover"
          draggable={false}
        />
      )}
      <div
        className="pointer-events-auto absolute inset-x-0 bottom-0 space-y-1.5 px-3 pb-2.5 pt-4"
        style={{
          background: 'linear-gradient(to top, var(--bg-scrim), transparent)',
        }}
      >
        {hasProgress && (
          <div className="flex items-center gap-2">
            <div
              className="h-1 flex-1 overflow-hidden rounded-full"
              style={{ background: 'var(--line-strong)' }}
            >
              <div
                className="h-full rounded-full transition-all duration-150"
                style={{ width: `${pct}%`, background: 'var(--accent-edge)' }}
              />
            </div>
            <span className="vf-tabular shrink-0 font-mono text-[10px] text-white">
              {preview!.value}/{preview!.max}
            </span>
          </div>
        )}
        <div className="flex items-center justify-between gap-2 text-[10px]">
          <span className="text-white/85">{hasImage ? '实时预览中' : '生成中…'}</span>
          {onInterrupt && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onInterrupt(node.id);
              }}
              className="nodrag nopan inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-0.5 text-[10px] font-medium text-white transition-opacity hover:opacity-90"
              style={{
                background: 'var(--err)',
              }}
            >
              <Square className="h-2.5 w-2.5" fill="currentColor" />
              <span>早停</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function NodeShell({
  node,
  data,
  selected,
  widthClass,
  icon,
  headerRight,
  runLabel,
  borderOverride,
  onDoubleClick,
  children,
}: {
  node: CanvasNode;
  data: StudioNodeData;
  selected: boolean;
  widthClass: string;
  icon: ReactNode;
  headerRight?: ReactNode;
  runLabel?: string;
  borderOverride?: string;
  onDoubleClick?: () => void;
  children: ReactNode;
}) {
  const borderColor = selected
    ? 'var(--line-selected)'
    : borderOverride ?? (node.stale ? 'var(--warn)' : 'var(--line-default)');

  return (
    <div
      className={`group relative ${widthClass}`}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (onDoubleClick) {
          onDoubleClick();
        } else {
          data.onInspect?.(node.id);
        }
      }}
    >
      <SharedToolbar selected={selected} runLabel={runLabel} nodeId={node.id} data={data} />

      {/* Title sits ABOVE the card, outside the card border (LibTV libtv-06/07) */}
      <div
        className="mb-2 flex items-center justify-between gap-2 px-0.5 text-[12px] leading-none"
        style={{ color: selected ? 'var(--ink-primary)' : 'var(--ink-secondary)' }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="shrink-0 opacity-80">{icon}</span>
          <span className="truncate font-normal">
            {node.title || FALLBACK_TITLE_BY_KIND[node.kind] || node.kind}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {node.abBranchLabel && (
            <span
              className="rounded px-1.5 py-0.5 font-mono text-[10px] font-medium leading-none"
              style={{
                background: 'var(--bg-chip)',
                border: '1px solid var(--line-default)',
                color: 'var(--ink-primary)',
              }}
              title={`A/B 对比分支 ${node.abBranchLabel}`}
            >
              {node.abBranchLabel}
            </span>
          )}
          {headerRight}
          <StatusDot node={node} />
        </div>
      </div>

      {/* Card surface with floating 28x28 + handles outside left/right borders */}
      <div
        className={`relative rounded-2xl transition-colors ${data.highlighted ? 'vf-node-highlight' : ''}`}
        style={{
          background: selected ? 'var(--bg-node-selected)' : 'var(--bg-node)',
          border: `1px solid ${borderColor}`,
          boxShadow: selected ? 'var(--shadow-float)' : undefined,
        }}
      >
        <FloatingPortHandles node={node} selected={selected} connected={data.connectedInputs} />
        <div className="relative overflow-hidden rounded-[15px]">{children}</div>
      </div>
    </div>
  );
}

const VideoNodeCard = memo(function VideoNodeCard({ id, data, selected }: NodeProps) {
  const nodeData = data as StudioNodeData;
  const node = nodeData.canvasNode;
  const [inlinePlay, setInlinePlay] = useState(false);
  const { takeIndex, poster, videoRel } = getShotAssets(node);
  const durSec = (nodeData.clipDurationSec ?? (node.video?.lengthFrames ?? 120) / (node.video?.fps ?? 24)).toFixed(1);
  const takeCount = node.takes.length;
  const square = !node.groupId && !poster && !videoRel && node.video?.mode === 'T2v';

  const stepTake = (delta: number) => {
    if (takeCount < 2) return;
    const nextIdx = (takeIndex + delta + takeCount) % takeCount;
    const target = node.takes[nextIdx];
    if (target) nodeData.onSelectTake?.(id, target.takeId);
  };

  return (
    <NodeShell
      node={node}
      data={nodeData}
      selected={Boolean(selected)}
      widthClass={square ? 'w-[350px]' : 'w-[292px]'}
      icon={<Play className="h-3 w-3" fill="currentColor" />}
      runLabel={node.stage3d?.role==='move'?undefined:'生成'}
      headerRight={
        <>
          {node.shotMeta?.blocking?.control&&<button className="nodrag nopan vf-pill cursor-pointer text-[10px] hover:brightness-125" title={'打开真人定帧 '+node.shotMeta.blocking.control.shot}
            onClick={e=>{e.stopPropagation();nodeData.onStill?.(node.id)}}>
            {node.video?.motion?.kind==='pose'?'姿态':'深度'} · {node.shotMeta.blocking.keyframePath?'定帧':'白模'} ↗
          </button>}
          {node.stage3d?.role==='move'&&<button className="nodrag vf-pill text-[10px]" title="返回来源片场" onClick={e=>{
            e.stopPropagation();nodeData.onOpenStage3D?.(node.id,node.stage3d!.sceneId,node.stage3d?.performanceId?'perform':undefined);
          }}>白模参考</button>}
          {takeCount > 1 && (
            <div
              className="nodrag nopan flex items-center gap-0.5 rounded-full px-1 py-0.5 font-mono text-[9px]"
              style={{ background: 'var(--bg-chip)', color: 'var(--ink-secondary)' }}
            >
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  stepTake(-1);
                }}
                className="cursor-pointer opacity-70 hover:opacity-100"
                title="上一个 Take"
              >
                <ChevronLeft className="h-2.5 w-2.5" />
              </button>
              <span className="vf-tabular">
                {takeIndex + 1}/{takeCount}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  stepTake(1);
                }}
                className="cursor-pointer opacity-70 hover:opacity-100"
                title="下一个 Take"
              >
                <ChevronRight className="h-2.5 w-2.5" />
              </button>
            </div>
          )}
          {node.video?.offloadTarget === 'google_flow' && (
            <span
              className="rounded px-1.5 py-0.5 text-[9px] font-medium"
              style={{ background: 'var(--bg-chip)', color: 'var(--accent-edge)' }}
            >
              Flow
            </span>
          )}
        </>
      }
    >
      <div
        className={`relative w-full overflow-hidden ${poster || videoRel ? 'aspect-video' : square ? 'aspect-square' : 'aspect-[4/3]'}`}
        style={{ background: selected ? 'var(--bg-node-selected)' : 'var(--bg-node)' }}
      >
        {inlinePlay && videoRel ? (
          <>
            <video
              src={createMediaUrl(nodeData.seriesId, videoRel)}
              controls
              autoPlay
              onEnded={() => setInlinePlay(false)}
              className="nodrag nopan h-full w-full bg-[var(--bg-shell)] object-contain"
            />
            <button
              type="button"
              aria-label="关闭预览"
              title="关闭预览"
              onClick={(e) => {
                e.stopPropagation();
                setInlinePlay(false);
              }}
              className="nodrag nopan absolute right-2 top-2 z-10 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-white transition-opacity hover:opacity-90"
              style={{ background: 'var(--bg-scrim)' }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </>
        ) : videoRel && !poster ? (
          <video
            muted playsInline preload="auto"
            src={createMediaUrl(nodeData.seriesId, videoRel)}
            aria-label={node.title}
            className="pointer-events-none h-full w-full object-contain"
            onLoadedMetadata={e => { e.currentTarget.currentTime = node.shotMeta?.trimStartSec ?? node.video?.trimStartSec ?? 0; }}
          />
        ) : poster ? (
          <img
            src={createMediaUrl(nodeData.seriesId, poster)}
            alt={node.title}
            className="h-full w-full object-contain"
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center">
            <Play
              className={square ? 'h-16 w-16' : 'h-11 w-11'}
              fill="currentColor"
              strokeWidth={1}
              style={{ color: 'var(--ink-muted)', opacity: 0.4 }}
            />
          </div>
        )}

        {videoRel && !inlinePlay && (
          <div
            className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100"
            style={{ background: 'var(--bg-scrim)' }}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setInlinePlay(true);
              }}
              className="nodrag nopan pointer-events-auto flex h-10 w-10 cursor-pointer items-center justify-center rounded-full transition-transform hover:scale-105"
              style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
              aria-label="播放片段"
            >
              <Play className="ml-0.5 h-4 w-4" fill="currentColor" />
            </button>
          </div>
        )}

        {(poster || videoRel) && !inlinePlay && (
          <span
            className="vf-tabular pointer-events-none absolute bottom-2 right-2 rounded-md px-1.5 py-0.5 font-mono text-[10px] text-white"
            style={{ background: 'var(--bg-scrim)' }}
          >
            {node.video?.steps ?? 4}步 · {durSec}s
          </span>
        )}

        {poster && (node.shotMeta?.dialogue || node.prompt) && !inlinePlay && (
          <div
            className="pointer-events-none absolute inset-x-0 bottom-0 truncate px-2.5 pb-1.5 pt-5 text-[10px] text-white opacity-0 transition-opacity group-hover:opacity-100"
            style={{ background: 'linear-gradient(to top, var(--bg-scrim), transparent)' }}
          >
            {node.shotMeta?.dialogue || node.prompt}
          </div>
        )}

        <LivePreviewOverlay
          node={node}
          preview={nodeData.preview}
          onInterrupt={nodeData.onInterrupt}
        />
      </div>
    </NodeShell>
  );
});

const ImageNodeCard = memo(function ImageNodeCard({ data, selected }: NodeProps) {
  const nodeData = data as StudioNodeData;
  const node = nodeData.canvasNode;
  const [portrait,portraitOf]=useState('');
  const imgRel =
    node.outputPath ??
    node.video?.refImages?.[0] ??
    node.takes[node.takes.length - 1]?.outputAssets?.[0] ??
    null;

  return (
    <NodeShell
      node={node}
      data={nodeData}
      selected={Boolean(selected)}
      widthClass="w-[252px]"
      icon={<ImageIcon className="h-3.5 w-3.5" />}
      headerRight={node.stage3d?.role==='still'?<button className="nodrag vf-btn-dark px-2 py-0.5 text-[10px]" onClick={()=>nodeData.onOpenStage3D?.(node.id,node.stage3d!.sceneId)}>返回机位</button>:nodeData.onStudioTask&&<button className="nodrag vf-btn-dark px-2 py-0.5 text-[10px]" title="调用已登录的 Agent 生图" onClick={e=>{
       e.stopPropagation();nodeData.onStudioTask?.({mode:'image',targetId:node.id,prompt:node.prompt,sources:node.outputPath?[node.id]:[]});
      }}>Agent 生图</button>}
      runLabel="生成"
    >
      <div
        className={`relative w-full overflow-hidden ${imgRel ? (portrait===imgRel?'aspect-[4/5]':'aspect-video') : 'aspect-[4/3]'}`}
        style={{ background: selected ? 'var(--bg-node-selected)' : 'var(--bg-node)' }}
      >
        {imgRel ? (
          <img
            src={createMediaUrl(nodeData.seriesId, imgRel)}
            alt={node.title}
            className="h-full w-full object-contain"
            onLoad={e=>{
              const img=e.currentTarget;
              portraitOf(!node.groupId&&imgRel.includes('/assets/keyframes/')&&img.naturalHeight>img.naturalWidth?imgRel:'');
            }}
            draggable={false}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-1.5">
            <ImageIcon
              className="h-9 w-9"
              strokeWidth={1.25}
              style={{ color: 'var(--ink-muted)', opacity: 0.42 }}
            />
          </div>
        )}
        <LivePreviewOverlay
          node={node}
          preview={nodeData.preview}
          onInterrupt={nodeData.onInterrupt}
        />
      </div>
    </NodeShell>
  );
});

const AudioNodeCard = memo(function AudioNodeCard({ data, selected }: NodeProps) {
  const nodeData = data as StudioNodeData;
  const node = nodeData.canvasNode;
  const audioRel = node.outputPath ?? node.video?.refAudios?.[0] ?? null;

  return (
    <NodeShell
      node={node}
      data={nodeData}
      selected={Boolean(selected)}
      widthClass="w-[252px]"
      icon={<Volume2 className="h-3.5 w-3.5" />}
      runLabel="生成"
    >
      <div className="relative p-3.5">
        {audioRel ? (
          <audio
            controls
            src={createMediaUrl(nodeData.seriesId, audioRel)}
            className="nodrag nopan h-8 w-full"
          />
        ) : (
          <div className="flex h-20 flex-col items-center justify-center gap-1.5">
            <Volume2
              className="h-7 w-7"
              strokeWidth={1.25}
              style={{ color: 'var(--ink-muted)', opacity: 0.42 }}
            />
            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              声线 / 配音 / 音乐
            </span>
          </div>
        )}
        <LivePreviewOverlay
          node={node}
          preview={nodeData.preview}
          onInterrupt={nodeData.onInterrupt}
        />
      </div>
    </NodeShell>
  );
});

const TEXT_QUICK_STARTS: Array<{
  action: NodeQuickAction;
  label: string;
  Icon: typeof FileText;
}> = [
  { action: 'edit_self', label: '自己编写内容', Icon: FileText },
  { action: 'text_to_video', label: '文生视频', Icon: Play },
  { action: 'image_to_prompt', label: '图片反推提示词', Icon: ScanSearch },
  { action: 'text_to_music', label: '文字生音乐', Icon: Music },
];

const TextOrScriptNodeCard = memo(function TextOrScriptNodeCard({ id, data, selected }: NodeProps) {
  const nodeData = data as StudioNodeData;
  const node = nodeData.canvasNode;
  const isScript = node.kind === 'Script';
  const storedText = node.textContent || node.prompt || '';
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');

  const beginInlineEdit = () => {
    setDraft(storedText);
    setEditing(true);
  };

  const commitInlineEdit = () => {
    setEditing(false);
    if (draft !== storedText) {
      nodeData.onUpdateText?.(id, draft);
    }
  };

  return (
    <NodeShell
      node={node}
      data={nodeData}
      selected={Boolean(selected)}
      widthClass={!isScript && !node.groupId ? 'w-[350px]' : 'w-[272px]'}
      icon={isScript ? <Sparkles className="h-3.5 w-3.5" /> : <FileText className="h-3.5 w-3.5" />}
      onDoubleClick={beginInlineEdit}
    >
      {editing ? (
        <div className="p-3.5">
          <textarea
            autoFocus
            rows={8}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitInlineEdit}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                setEditing(false);
              } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                commitInlineEdit();
              }
            }}
            placeholder={isScript ? '编写分集剧本、场景与台词…' : '输入提示词或说明文本…'}
            className="nodrag nopan w-full resize-none bg-transparent text-[12px] leading-relaxed outline-none"
            style={{ color: 'var(--ink-primary)' }}
          />
        </div>
      ) : storedText ? (
        <div className="min-h-[160px] p-4">
          <p
            className="line-clamp-[10] whitespace-pre-wrap break-words text-[12px] leading-relaxed"
            style={{ color: 'var(--ink-primary)' }}
          >
            {storedText}
          </p>
        </div>
      ) : (
        <div className={`flex flex-col justify-between px-5 py-6 ${!isScript && !node.groupId ? 'min-h-[348px]' : 'min-h-[286px]'}`}>
          <div className="flex flex-1 items-center justify-center py-4">
            {isScript ? (
              <Sparkles
                className="h-10 w-10"
                strokeWidth={1.3}
                style={{ color: 'var(--ink-muted)', opacity: 0.42 }}
              />
            ) : (
              <AlignLeft
                className="h-16 w-16"
                strokeWidth={1.5}
                style={{ color: 'var(--ink-muted)', opacity: 0.42 }}
              />
            )}
          </div>
          <div className="space-y-1">
            <div className="px-2 pb-1 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              尝试：
            </div>
            {TEXT_QUICK_STARTS.map((item) => (
              <button
                key={item.action}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  if (item.action === 'edit_self') {
                    beginInlineEdit();
                  } else {
                    nodeData.onQuickAction?.(id, item.action);
                  }
                }}
                className="nodrag nopan flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left text-[13px] transition-colors hover:bg-[var(--bg-hover)]"
                style={{ color: 'var(--ink-primary)' }}
              >
                <item.Icon className="h-3.5 w-3.5 shrink-0 opacity-85" />
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </NodeShell>
  );
});

const DirectorNodeCard = memo(function DirectorNodeCard({ data, selected }: NodeProps) {
  const nodeData = data as StudioNodeData;
  const node = nodeData.canvasNode;
  const hint = node.directorNode?.systemHint?.trim();
  const plan = node.directorNode?.lastPlan?.trim();

  return (
    <NodeShell
      node={node}
      data={nodeData}
      selected={Boolean(selected)}
      widthClass="w-[272px]"
      icon={<Clapperboard className="h-3.5 w-3.5" />}
    >
      <div className="space-y-2.5 p-3.5 text-[12px]">
        {hint ? (
          <p className="line-clamp-4 whitespace-pre-wrap leading-relaxed" style={{ color: 'var(--ink-primary)' }}>
            {hint}
          </p>
        ) : (
          <div className="flex flex-col items-center justify-center gap-1.5 py-5 text-center">
            <Clapperboard
              className="h-7 w-7"
              strokeWidth={1.25}
              style={{ color: 'var(--ink-muted)', opacity: 0.45 }}
            />
            <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
              双击设置导演指令与分镜约束
            </span>
          </div>
        )}
        {plan && (
          <div
            className="line-clamp-3 rounded-lg px-2.5 py-1.5 text-[10px] leading-relaxed"
            style={{
              background: 'var(--bg-elevated)',
              border: '1px solid var(--line-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            {plan}
          </div>
        )}
      </div>
    </NodeShell>
  );
});

const Stage3DNodeCard = memo(function Stage3DNodeCard({ id, data, selected }: NodeProps) {
  const context = data as StudioNodeData;
  const node = context.canvasNode,
    stage = node.stage3d;
  const scene = stage?.sceneId || 'default';
  const open = (cmd?: 'sync' | 'actor' | 'model' | 'perform') => context.onOpenStage3D?.(id, scene, cmd);
  const image = stage?.snapshotPath ?? node.outputPath ?? stage?.thumb;
  const frozen = !!stage?.snapshotId;
  const [stats, refresh] = useState<{ cast: number; cameras: number; label?: string }>();
  useEffect(() => {
    if (frozen || !context.episodeId) return;
    let mounted = true;
    void window.videoflow
      .loadStage3DScene(context.seriesId, context.episodeId, scene)
      .then((latest) => {
        if (!mounted || !latest.cameras?.length) return;
        refresh({
          cast: latest.actors.filter((n) => n.kind === 'character' && !n.hidden).length,
          cameras: latest.cameras.length,
          label: latest.performance ? '表演预演 · ' + latest.performance.seconds + ' 秒' : latest.title,
        });
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [scene, frozen, context.seriesId, context.episodeId]);
  return (
    <NodeShell
      node={node}
      data={context}
      selected={Boolean(selected)}
      widthClass={frozen ? 'w-[292px]' : 'w-[380px]'}
      icon={<Box size={14} />}
      onDoubleClick={() => open()}
    >
      {!!context.stageSources?.length && (
        <div className="flex gap-1.5 overflow-hidden px-3 pt-2">
          {context.stageSources.map((src) => (
            <span
              key={src.id}
              className="flex max-w-32 items-center gap-1 truncate rounded bg-[var(--bg-chip)] px-2 py-1 text-[10px]"
            >
              {src.path ? (
                <img
                  alt=""
                  src={createMediaUrl(context.seriesId, src.path)}
                  className="h-4 w-4 object-cover"
                />
              ) : (
                <FileText size={12} />
              )}
              <span className="truncate">{src.title}</span>
            </span>
          ))}
        </div>
      )}
      <div
        className="relative aspect-video w-full overflow-hidden bg-[var(--bg-canvas)]"
        title="双击打开 3D 导演台"
      >
        {image ? (
          <img
            src={createMediaUrl(context.seriesId, image)}
            alt={node.title}
            draggable={false}
            className="h-full w-full object-contain"
          />
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 bg-[radial-gradient(ellipse_at_center,var(--brand-soft),transparent)]">
            <svg
              aria-hidden="true"
              viewBox="0 0 260 134"
              className="h-32 text-[var(--accent-edge)]"
              fill="none"
              stroke="currentColor"
            >
              <path d="M15 80 128 25 245 80 130 132Z" strokeOpacity=".45" />
              {Array.from({ length: 8 }, (_, i) => (
                <path
                  key={i}
                  strokeOpacity=".18"
                  d={`M${15 + 14 * i} ${80 - 6.85 * i} l115 52 M${15 + 14 * i} ${80 + 6.5 * i} l113 -55`}
                />
              ))}
              <path d="M73 53V19L128 43V78Z M128 43L192 13V46L128 78Z" fill="currentColor" fillOpacity=".1" />
              {[
                [-26, 5],
                [28, -4],
              ].map(([x, y]) => (
                <g key={x} transform={`translate(${x} ${y})`}>
                  <ellipse cx="130" cy="91" rx="17" ry="7" />
                  <circle cx="130" cy="46" r="7" fill="currentColor" />
                  <path d="M130 61v13m-4 3-1 10m9-10 1 10" strokeWidth="7" strokeLinecap="round" />
                </g>
              ))}
              <path
                d="M45 87l20-9 14 7v12l-19 9-15-7Z M79 87l10-5v13l-10-4Z"
                fill="currentColor"
                fillOpacity=".58"
              />
            </svg>
            <span className="text-xs text-[var(--ink-secondary)]">交互式 3D 虚拟片场</span>
          </div>
        )}
        <span className="absolute left-2 top-2 rounded-md bg-[var(--bg-glass-strong)] px-2 py-1 text-[10px] font-medium text-[var(--ink-primary)]">
          3D · {stage?.view?.camera.name ?? stats?.label ?? stage?.setLabel ?? '虚拟片场'}
        </span>
      </div>
      <div className="nodrag nopan space-y-2 p-2.5 text-[11px] text-[var(--ink-secondary)]">
        {!frozen && (
          <div className="flex items-center gap-3 px-1">
            <span>{stats?.cast ?? stage?.cast ?? 2} 名角色</span>
            <span>{stats?.cameras ?? stage?.cameras ?? 4} 个机位</span>
            <button
              type="button"
              className="vf-btn-ghost ml-auto gap-1 px-2 py-1"
              onClick={() => open('actor')}
            >
              <UserRoundPlus size={12} />
              角色
            </button>
          </div>
        )}
        <button className="vf-btn-primary w-full gap-2 rounded-full px-3 py-2" onClick={() => open()}>
          <Camera size={14} />
          打开 3D 导演台
        </button>
        {!frozen && (
          <div className="flex gap-2">
            <button className="vf-btn-dark flex-1 gap-1.5 px-2 py-2" aria-label="打开表演预演" onClick={() => open('perform')}>
              <Play size={12} />
              表演预演
            </button>
            <button className="vf-btn-dark flex-1 gap-1.5 px-2 py-2" onClick={() => open('sync')}>
              <RefreshCw size={12} />
              同步全部机位
            </button>
            <button className="vf-btn-dark flex-1 gap-1.5 px-2 py-2" onClick={() => open('model')}>
              <Code2 size={12} />
              建模代码
            </button>
          </div>
        )}
      </div>
    </NodeShell>
  );
});

const ColabPluginNodeCard = memo(function ColabPluginNodeCard({ id, data, selected }: NodeProps) {
  const nodeData = data as StudioNodeData;
  const node = nodeData.canvasNode;
  const plugin = node.plugin ?? {
    mode: 'shared_comfy' as const,
    sessionName: 'vf-a100',
    gpu: 'A100' as const,
    highMem: false,
    remotePort: 8188,
    keepRuntime: true,
  };
  const session = nodeData.colabSession;
  const status = session?.status ?? 'stopped';
  const statusColor =
    status === 'running'
      ? 'var(--ok)'
      : status === 'starting'
        ? 'var(--accent-edge)'
        : status === 'error'
          ? 'var(--err)'
          : 'var(--ink-muted)';
  const statusLabel =
    status === 'running'
      ? '运行中'
      : status === 'starting'
        ? '启动中'
        : status === 'error'
          ? '异常'
          : '未启动';

  const latestAsset =
    node.takes[node.takes.length - 1]?.outputAssets?.[0] ?? node.outputPath ?? null;
  const isImageOut = latestAsset ? /\.(png|jpe?g|webp)$/i.test(latestAsset) : false;

  return (
    <NodeShell
      node={node}
      data={nodeData}
      selected={Boolean(selected)}
      widthClass="w-[288px]"
      icon={<Zap className="h-3.5 w-3.5" />}
      runLabel={plugin.mode === 'script' ? '运行' : undefined}
      borderOverride={status === 'running' ? 'var(--ok)' : undefined}
      headerRight={
        <span className="vf-pill vf-tabular shrink-0 font-mono text-[9px]">{plugin.gpu}</span>
      }
    >
      <div className="relative space-y-2.5 p-3.5 text-[11px]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: statusColor }} />
            <span className="truncate" style={{ color: 'var(--ink-secondary)' }}>
              {statusLabel} · {plugin.mode === 'shared_comfy' ? '共享 ComfyUI' : '自定义脚本'}
            </span>
          </div>
          {plugin.mode === 'shared_comfy' ? (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                nodeData.onToggleColab?.(id, status === 'running' ? 'stop' : 'start');
              }}
              className="nodrag nopan vf-btn-dark shrink-0 rounded-lg px-2.5 py-1 text-[10px]"
            >
              {status === 'running' ? (
                <>
                  <Square className="h-2.5 w-2.5" fill="currentColor" /> 释放
                </>
              ) : (
                <>
                  <Play className="h-2.5 w-2.5" /> 开机
                </>
              )}
            </button>
          ) : (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                nodeData.onToggleColab?.(id, 'run_script');
              }}
              className="nodrag nopan inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-lg px-2.5 py-1 text-[10px] font-medium"
              style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
            >
              <Play className="h-2.5 w-2.5" /> 运行
            </button>
          )}
        </div>

        <div className="vf-tabular truncate font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
          会话：{plugin.sessionName}
          {session?.forwardedUrl ? ` · ${session.forwardedUrl}` : ''}
        </div>

        {isImageOut && latestAsset && (
          <div className="overflow-hidden rounded-lg" style={{ background: 'var(--bg-elevated)' }}>
            <img
              src={createMediaUrl(nodeData.seriesId, latestAsset)}
              alt={node.title}
              className="aspect-video w-full object-cover"
              draggable={false}
            />
          </div>
        )}

        <LivePreviewOverlay
          node={node}
          preview={nodeData.preview}
          onInterrupt={nodeData.onInterrupt}
        />
      </div>
    </NodeShell>
  );
});

const FrameNodeCard = memo(function FrameNodeCard({ id, data, selected }: NodeProps) {
  const nodeData = data as StudioNodeData;
  const node = nodeData.canvasNode;
  const width = node.frame?.width ?? 680;
  const height = node.frame?.height ?? 380;

  return (
    <div
      className="relative h-full w-full rounded-2xl border border-dashed"
      style={{
        minWidth: width,
        minHeight: height,
        background: 'color-mix(in srgb, var(--bg-surface) 38%, transparent)',
        borderColor: selected ? 'var(--line-selected)' : 'var(--line-default)',
      }}
    >
      <NodeResizer
        isVisible={Boolean(selected)}
        minWidth={280}
        minHeight={200}
        onResizeEnd={(_e, params) => {
          nodeData.onResizeFrame?.(id, Math.round(params.width), Math.round(params.height),
            { x: Math.round(params.x), y: Math.round(params.y) });
        }}
        lineStyle={{ borderColor: 'var(--line-selected)' }}
        handleStyle={{
          width: 8,
          height: 8,
          borderRadius: 2,
          background: 'var(--line-selected)',
          border: 'none',
        }}
      />
      <div className="flex cursor-grab items-center gap-1.5 px-3.5 py-2.5 active:cursor-grabbing" title="拖动分组及其节点">
        <Layers className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--ink-muted)' }} />
        <input
          key={node.title}
          aria-label="分组名称"
          defaultValue={node.title}
          onBlur={(e) => {
            const next = e.target.value.trim();
            if (next && next !== node.title) {
              nodeData.onRenameFrame?.(id, next);
            }
          }}
          className="nodrag nopan bg-transparent text-[12px] font-medium outline-none"
          style={{ color: 'var(--ink-secondary)' }}
        />
      </div>
    </div>
  );
});

const EditorNodeCard = memo(function EditorNodeCard({ data, selected }: NodeProps) {
  const nodeData = data as StudioNodeData;
  const node = nodeData.canvasNode;
  const shots = nodeData.shotCount ?? 0;
  const dur = nodeData.totalDurationSec ?? 0;

  return (
    <NodeShell
      node={node}
      data={nodeData}
      selected={Boolean(selected)}
      widthClass="w-[252px]"
      icon={<Film className="h-3.5 w-3.5" />}
      onDoubleClick={() => nodeData.onOpenTimeline?.()}
      headerRight={
        <span className="vf-tabular font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
          {shots}镜 · {dur.toFixed(1)}s
        </span>
      }
    >
      <div className="space-y-3 p-3.5">
        <div
          className="flex h-20 flex-col items-center justify-center gap-1 rounded-xl"
          style={{ background: 'var(--bg-elevated)' }}
        >
          <Film className="h-6 w-6" style={{ color: 'var(--ink-muted)', opacity: 0.6 }} />
          <span className="vf-tabular text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
            {shots} 个镜头 · {dur.toFixed(1)}s
          </span>
        </div>
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            nodeData.onOpenTimeline?.();
          }}
          className="nodrag nopan vf-btn-dark w-full rounded-lg py-1.5 text-[11px]"
        >
          打开时间线合成
        </button>
      </div>
    </NodeShell>
  );
});

export const studioNodeTypes = {
  Text: TextOrScriptNodeCard,
  Script: TextOrScriptNodeCard,
  Director: DirectorNodeCard,
  Image: ImageNodeCard,
  Video: VideoNodeCard,
  Audio: AudioNodeCard,
  Editor: EditorNodeCard,
  Stage3D: Stage3DNodeCard,
  ColabPlugin: ColabPluginNodeCard,
  Frame: FrameNodeCard,
  default: TextOrScriptNodeCard,
};

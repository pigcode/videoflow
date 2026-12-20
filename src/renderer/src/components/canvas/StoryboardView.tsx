import { editCanvas } from '../../canvas-edits';
import { timelineSpans } from '@shared/timeline';
import { useState } from 'react';
import { Film, GripVertical, Plus, SlidersHorizontal } from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import type {
  CanvasDocument,
  EpisodeRecord,
  SeriesDetail,
} from '@shared/studio-types';

export function StoryboardView({
  detail,
  episode,
  canvas,
  selectedNodeId,
  onSelectNode,
  onInspectNode,
  onCanvasUpdated,
}: {
  detail: SeriesDetail;
  episode: EpisodeRecord;
  canvas: CanvasDocument;
  canvasId?: string;
  selectedNodeId: string | null;
  onSelectNode: (id: string | null) => void;
  onInspectNode: (id: string) => void;
  onCanvasUpdated: (ep: EpisodeRecord, c: CanvasDocument) => void;
}) {
  const seriesId = detail.series.id;
  const nodeMap = new Map(canvas.nodes.map((n) => [n.id, n]));
  const spans = timelineSpans(episode, canvas);
  const shots = spans.map(span => span.node);

  const [dragId, setDragId] = useState<string | null>(null);

  const mutate = async (ops: Parameters<typeof window.videoflow.mutateCanvas>[3]) => {
    const res = await editCanvas(canvas, ops);
    onCanvasUpdated(res.episode, res.canvas);
    return res;
  };

  const addShot = async () => {
    const res = await mutate([
      {
        type: 'addNode',
        node: { kind: 'Video', title: `镜 ${shots.length + 1}`, prompt: '' },
        afterNodeId: selectedNodeId,
      },
    ]);
    const addedId = res.canvas.nodes.find(n => n.kind === 'Video' && !nodeMap.has(n.id))?.id;
    if (addedId) {
      onSelectNode(addedId);
      onInspectNode(addedId);
    }
  };

  const handleDropReorder = async (targetId: string) => {
    if (!dragId || dragId === targetId) return;
    const order = shots.map((s) => s.id);
    const fromIdx = order.indexOf(dragId);
    const toIdx = order.indexOf(targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    order.splice(fromIdx, 1);
    order.splice(toIdx, 0, dragId);
    setDragId(null);
    await mutate([{ type: 'reorderStoryboard', nodeIds: order }]);
  };

  return (
    <div
      className="h-full overflow-y-auto px-6 pb-16 pt-6"
      style={{ background: 'var(--bg-canvas)' }}
    >
      <div className="w-full space-y-5">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-medium" style={{ color: 'var(--ink-primary)' }}>
              故事板视图
            </h2>
            <p className="vf-tabular mt-0.5 text-xs" style={{ color: 'var(--ink-muted)' }}>
              共 {shots.length} 镜 · 拖拽卡片可调整成片顺序，点击「参数」展开编辑抽屉
            </p>
          </div>
          <button
            type="button"
            onClick={() => void addShot()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium transition-opacity hover:opacity-90"
            style={{ background: 'var(--cta-primary-bg)', color: 'var(--cta-primary-fg)' }}
          >
            <Plus className="h-3.5 w-3.5" />
            <span>新建镜头</span>
          </button>
        </div>

        {shots.length === 0 ? (
          <div
            className="rounded-2xl border border-dashed px-6 py-16 text-center text-xs"
            style={{
              background: 'var(--bg-surface)',
              borderColor: 'var(--line-default)',
              color: 'var(--ink-muted)',
            }}
          >
            本集还没有镜头，点击「新建镜头」或通过右侧创作 Agent 生成分镜。
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
            {spans.map(({ node: shot, durSec: duration, videoRel, posterRel: cover }) => {
              const isSel = selectedNodeId === shot.id;
              const durSec = duration.toFixed(1);
              return (
                <div
                  key={shot.id}
                  draggable
                  onDragStart={() => setDragId(shot.id)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => void handleDropReorder(shot.id)}
                  onClick={() => onSelectNode(shot.id)}
                  onDoubleClick={() => onInspectNode(shot.id)}
                  className="cursor-pointer overflow-hidden rounded-2xl p-2.5 transition-colors"
                  style={{
                    background: isSel ? 'var(--bg-node-selected)' : 'var(--bg-surface)',
                    border: `1px solid ${isSel ? 'var(--line-selected)' : 'var(--line-default)'}`,
                  }}
                >
                  <div className="mb-2 flex items-center justify-between text-[11px]">
                    <span
                      className="vf-tabular flex items-center gap-1 font-mono"
                      style={{ color: 'var(--ink-secondary)' }}
                    >
                      <GripVertical className="h-3 w-3" style={{ color: 'var(--ink-muted)' }} />
                      S{String(shot.shotMeta?.shotIndex ?? 0).padStart(2, '0')}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {shot.abBranchLabel && (
                        <span
                          className="rounded px-1.5 py-0.5 font-mono text-[9px] font-medium"
                          style={{
                            background: 'var(--bg-chip)',
                            border: '1px solid var(--line-default)',
                            color: 'var(--ink-primary)',
                          }}
                        >
                          {shot.abBranchLabel}
                        </span>
                      )}
                      {shot.stale && (
                        <span
                          className="rounded px-1.5 py-0.5 text-[9px]"
                          style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}
                        >
                          待重跑
                        </span>
                      )}
                      <span
                        className="vf-tabular font-mono text-[10px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        {shot.video?.steps ?? 4}步 · {durSec}s
                      </span>
                    </div>
                  </div>
                  <div
                    className="mb-2.5 flex aspect-video items-center justify-center overflow-hidden rounded-xl"
                    style={{ background: 'var(--bg-elevated)' }}
                  >
                    {cover ? (
                      <img
                        src={createMediaUrl(seriesId, cover)}
                        alt={shot.title}
                        className="h-full w-full object-cover"
                      />
                    ) : videoRel ? (
                      <video muted playsInline preload="metadata" src={createMediaUrl(seriesId, videoRel)}
                        className="pointer-events-none h-full w-full object-cover" />
                    ) : (
                      <Film className="h-5 w-5" style={{ color: 'var(--ink-muted)', opacity: 0.45 }} />
                    )}
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className="truncate text-xs font-medium"
                      style={{ color: 'var(--ink-primary)' }}
                    >
                      {shot.title}
                    </span>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onSelectNode(shot.id);
                        onInspectNode(shot.id);
                      }}
                      className="vf-btn-ghost h-6 w-6 shrink-0"
                      title="编辑参数"
                    >
                      <SlidersHorizontal className="h-3 w-3" />
                    </button>
                  </div>
                  <p
                    className="mt-1 line-clamp-2 text-[11px] leading-relaxed"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {shot.shotMeta?.dialogue || shot.prompt || '双击编辑台词与画面提示词'}
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

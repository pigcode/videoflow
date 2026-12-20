import { useState } from 'react';
import {
  ArrowUpRight,
  Clapperboard,
  Folder,
  Image as ImageIcon,
  Plus,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import type { SeriesDetail } from '@shared/studio-types';

export interface DroppedAssetPayload {
  kind: 'Image' | 'Audio' | 'Video';
  title: string;
  assetPath: string;
  entityId?: string;
}

export type AssetDrawerTab = 'entities' | 'scenes' | 'broll' | 'batches';

export function AssetDrawer({
  detail,
  selectedShotId,
  initialTab = 'entities',
  leftClass = 'left-[68px]',
  onClose,
  onOpenLibraryTab,
  onMoveEpisode,
  onInsertNode,
  onAttachToShot,
}: {
  detail: SeriesDetail;
  selectedShotId: string | null;
  initialTab?: AssetDrawerTab;
  leftClass?: string;
  onClose: () => void;
  onOpenLibraryTab?: () => void;
  onMoveEpisode?: () => void;
  onInsertNode: (payload: DroppedAssetPayload) => void;
  onAttachToShot: (payload: DroppedAssetPayload) => void;
}) {
  const [tab, setTab] = useState<AssetDrawerTab>(initialTab);
  const seriesId = detail.series.id;
  const isInbox = Boolean(detail.index.isInbox);
  const currentTabEmpty =
    (tab === 'entities' && detail.entities.length === 0) ||
    (tab === 'scenes' && detail.sceneAssets.length === 0) ||
    (tab === 'broll' && detail.brollAssets.length === 0) ||
    (tab === 'batches' && detail.batches.length === 0);

  const startDrag = (e: React.DragEvent, payload: DroppedAssetPayload) => {
    e.dataTransfer.setData('application/x-videoflow-asset', JSON.stringify(payload));
    e.dataTransfer.effectAllowed = 'copy';
  };

  return (
    <aside
      className={`vf-float-strong absolute top-4 bottom-16 z-20 flex w-[300px] flex-col overflow-hidden rounded-2xl ${leftClass}`}
      style={{ background: 'var(--bg-popover)' }}
    >
      <div
        className="flex items-center justify-between gap-2 px-4 py-3"
        style={{ borderBottom: '1px solid var(--line-subtle)' }}
      >
        <div className="flex min-w-0 items-center gap-1.5">
          <Folder
            className="h-3.5 w-3.5 shrink-0"
            style={{ color: isInbox ? 'var(--ink-muted)' : 'var(--accent-edge)' }}
          />
          <span className="truncate text-xs font-medium" style={{ color: 'var(--ink-primary)' }}>
            {isInbox ? '未归类 · 独立剧集' : `${detail.series.name} · 共享资源`}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {!isInbox && onOpenLibraryTab && (
            <button
              type="button"
              onClick={onOpenLibraryTab}
              title="在新标签页打开完整共享库"
              className="vf-btn-ghost h-6 w-6 p-0"
            >
              <ArrowUpRight className="h-3.5 w-3.5" />
            </button>
          )}
          <button type="button" onClick={onClose} className="vf-btn-ghost h-6 w-6 p-0" title="关闭">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div
        className="flex gap-1 px-3 py-2 text-[11px]"
        style={{ borderBottom: '1px solid var(--line-subtle)' }}
      >
        {(
          [
            ['entities', '实体'],
            ['scenes', '场景'],
            ['broll', '空镜'],
            ['batches', '选角'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className="flex-1 cursor-pointer rounded-md py-1 transition-colors"
            style={{
              background: tab === k ? 'var(--bg-chip)' : 'transparent',
              color: tab === k ? 'var(--ink-primary)' : 'var(--ink-muted)',
            }}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto p-3 text-xs">
        {isInbox && currentTabEmpty && (
          <div
            className="mb-2 rounded-xl px-3 py-3 text-[11px] leading-relaxed"
            style={{
              background: 'var(--bg-surface)',
              border: '1px solid var(--line-subtle)',
              color: 'var(--ink-secondary)',
            }}
          >
            <p>当前为未归类独立剧集。移入系列文件夹后即可自动共享角色、声线、场景与视觉圣经。</p>
            {onMoveEpisode && (
              <button
                type="button"
                onClick={onMoveEpisode}
                className="vf-btn-dark mt-2.5 px-2.5 py-1 text-[11px]"
              >
                移入系列文件夹
              </button>
            )}
          </div>
        )}
        {tab === 'entities' &&
          detail.entities.map((entity) => {
            const img = entity.images.find((i) => i.role === 'Primary') ?? entity.images[0];
            const voice = entity.voiceAnchors.find((v) => v.isDefault) ?? entity.voiceAnchors[0];
            return (
              <div
                key={entity.id}
                className="rounded-xl p-2.5"
                style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-subtle)' }}
              >
                <div className="flex items-center gap-2.5">
                  <div
                    className="h-11 w-11 shrink-0 overflow-hidden rounded-lg"
                    style={{ background: 'var(--bg-elevated)' }}
                  >
                    {img ? (
                      <img
                        src={createMediaUrl(seriesId, img.assetPath)}
                        alt={entity.name}
                        draggable
                        onDragStart={(e) =>
                          startDrag(e, {
                            kind: 'Image',
                            title: entity.name,
                            assetPath: img.assetPath,
                            entityId: entity.id,
                          })
                        }
                        className="h-full w-full cursor-grab object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center">
                        <Users className="h-4 w-4" style={{ color: 'var(--ink-muted)' }} />
                      </div>
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {entity.name}
                    </div>
                    <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                      图 {entity.images.length} · 声线 {entity.voiceAnchors.length}
                    </div>
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {img && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          onInsertNode({
                            kind: 'Image',
                            title: entity.name,
                            assetPath: img.assetPath,
                            entityId: entity.id,
                          })
                        }
                        className="vf-btn-outline px-2 py-1 text-[10px]"
                      >
                        <Plus className="h-3 w-3" /> 放入画板
                      </button>
                      {selectedShotId && (
                        <button
                          type="button"
                          onClick={() =>
                            onAttachToShot({
                              kind: 'Image',
                              title: entity.name,
                              assetPath: img.assetPath,
                              entityId: entity.id,
                            })
                          }
                          className="vf-btn-outline px-2 py-1 text-[10px]"
                        >
                          挂载到当前镜
                        </button>
                      )}
                    </>
                  )}
                  {voice && (
                    <button
                      type="button"
                      onClick={() =>
                        selectedShotId
                          ? onAttachToShot({
                              kind: 'Audio',
                              title: `${entity.name} 声线`,
                              assetPath: voice.assetPath,
                              entityId: entity.id,
                            })
                          : onInsertNode({
                              kind: 'Audio',
                              title: `${entity.name} 声线`,
                              assetPath: voice.assetPath,
                              entityId: entity.id,
                            })
                      }
                      className="vf-btn-outline px-2 py-1 text-[10px]"
                    >
                      <Volume2 className="h-3 w-3" style={{ color: 'var(--ok)' }} /> 声线
                    </button>
                  )}
                </div>
              </div>
            );
          })}

        {tab === 'entities' && detail.entities.length === 0 && (
          <p className="py-10 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            当前系列暂无角色或场景实体
          </p>
        )}

        {tab === 'scenes' && (
          <div className="grid grid-cols-2 gap-2">
            {detail.sceneAssets.map((rel) => {
              const name = rel.split('/').pop() ?? rel;
              const payload: DroppedAssetPayload = { kind: 'Image', title: name, assetPath: rel };
              return (
                <div
                  key={rel}
                  draggable
                  onDragStart={(e) => startDrag(e, payload)}
                  onClick={() => (selectedShotId ? onAttachToShot(payload) : onInsertNode(payload))}
                  className="cursor-grab overflow-hidden rounded-lg transition-opacity hover:opacity-90"
                  style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-subtle)' }}
                  title="拖入白板，或点击挂载/放置"
                >
                  <img
                    src={createMediaUrl(seriesId, rel)}
                    alt={name}
                    className="aspect-video w-full object-cover"
                  />
                  <div className="truncate px-2 py-1 text-[10px]" style={{ color: 'var(--ink-secondary)' }}>
                    {name}
                  </div>
                </div>
              );
            })}
            {detail.sceneAssets.length === 0 && (
              <div
                className="col-span-full flex flex-col items-center py-10 text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                <ImageIcon className="mb-1.5 h-5 w-5 opacity-50" />
                暂无场景底图
              </div>
            )}
          </div>
        )}

        {tab === 'broll' && (
          <div className="space-y-2">
            {detail.brollAssets.map((rel) => {
              const name = rel.split('/').pop() ?? rel;
              const payload: DroppedAssetPayload = { kind: 'Video', title: name, assetPath: rel };
              return (
                <div
                  key={rel}
                  draggable
                  onDragStart={(e) => startDrag(e, payload)}
                  className="cursor-grab overflow-hidden rounded-lg"
                  style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-subtle)' }}
                >
                  <video
                    src={createMediaUrl(seriesId, rel)}
                    className="aspect-video w-full bg-[var(--bg-shell)] object-cover"
                  />
                  <div className="flex items-center justify-between px-2 py-1.5 text-[10px]">
                    <span className="truncate" style={{ color: 'var(--ink-secondary)' }}>
                      {name}
                    </span>
                    <button
                      type="button"
                      onClick={() => onInsertNode(payload)}
                      className="vf-btn-outline px-1.5 py-0.5 text-[10px]"
                    >
                      放入
                    </button>
                  </div>
                </div>
              );
            })}
            {detail.brollAssets.length === 0 && (
              <div
                className="flex flex-col items-center py-10 text-[11px]"
                style={{ color: 'var(--ink-muted)' }}
              >
                <Clapperboard className="mb-1.5 h-5 w-5 opacity-50" />
                暂无空镜素材
              </div>
            )}
          </div>
        )}

        {tab === 'batches' &&
          detail.batches.map((b) => (
            <div key={b.id} className="space-y-1.5">
              <div className="text-[11px] font-medium" style={{ color: 'var(--ink-secondary)' }}>
                {b.label}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                {b.items.map((it) => {
                  const payload: DroppedAssetPayload = {
                    kind: 'Image',
                    title: it.fileName,
                    assetPath: it.assetPath,
                  };
                  return (
                    <div
                      key={it.id}
                      draggable
                      onDragStart={(e) => startDrag(e, payload)}
                      onClick={() => (selectedShotId ? onAttachToShot(payload) : onInsertNode(payload))}
                      className="cursor-grab overflow-hidden rounded-lg"
                      style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-subtle)' }}
                    >
                      <img
                        src={createMediaUrl(seriesId, it.assetPath)}
                        alt={it.fileName}
                        className="aspect-video w-full object-cover"
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        {tab === 'batches' && detail.batches.length === 0 && (
          <p className="py-10 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            暂无选角批次
          </p>
        )}
      </div>

      <div
        className="px-3.5 py-2 text-[10px]"
        style={{ borderTop: '1px solid var(--line-subtle)', color: 'var(--ink-muted)' }}
      >
        直接拖拽素材到白板任意位置即可创建节点
      </div>
    </aside>
  );
}

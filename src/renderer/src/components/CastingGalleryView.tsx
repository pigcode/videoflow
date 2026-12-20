import { useEffect, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  FolderInput,
  Link2,
  Maximize2,
  Plus,
  Save,
  Star,
  Trash2,
  Volume2,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import type { AssetUsageRecord } from '@shared/ipc';
import type {
  CastBatch,
  EntityImageRole,
  SeriesDetail,
  StoryEntity,
} from '@shared/studio-types';
import { ModalShell } from './SeriesModals';

export type AssetSubTab = 'batches' | 'entities' | 'scenes' | 'broll' | 'bible';

function formatUsageTooltip(usages: AssetUsageRecord[] | undefined): string {
  if (!usages || usages.length === 0) return '当前未被任何画布节点引用';
  return usages.map((u) => `${u.episodeTitle} · ${u.nodeTitle}`).join('\n');
}

export function CastingGalleryView({
  detail,
  activeSubTab,
  onSubTabChange,
  onRefresh,
  hideSubTabs = false,
}: {
  detail: SeriesDetail;
  activeSubTab?: AssetSubTab;
  onSubTabChange?: (tab: AssetSubTab) => void;
  onRefresh: () => Promise<void>;
  hideSubTabs?: boolean;
}) {
  const [internalSubTab, setInternalSubTab] = useState<AssetSubTab>(activeSubTab ?? 'batches');
  const subTab = activeSubTab ?? internalSubTab;
  const setSubTab = (tab: AssetSubTab) => {
    setInternalSubTab(tab);
    onSubTabChange?.(tab);
  };

  const [batchFilter, setBatchFilter] = useState<'active' | 'archived'>('active');
  const [compareItems, setCompareItems] = useState<Array<{ fileName: string; assetPath: string }>>([]);
  const [compareOpen, setCompareOpen] = useState(false);
  const [bibleText, setBibleText] = useState('');
  const [bibleSavedMsg, setBibleSavedMsg] = useState<string | null>(null);
  const [newEntityName, setNewEntityName] = useState('');
  const [newEntityKind, setNewEntityKind] = useState<'Character' | 'Scene' | 'Prop'>('Character');
  const [bindTarget, setBindTarget] = useState<{ batchId: string; assetPath: string } | null>(null);
  const [bindEntityId, setBindEntityId] = useState('');
  const [bindRole, setBindRole] = useState<EntityImageRole>('Primary');
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [usageMap, setUsageMap] = useState<Record<string, AssetUsageRecord[]>>({});

  const seriesId = detail.series.id;

  useEffect(() => {
    if (subTab !== 'bible') return;
    let cancelled = false;
    void window.videoflow
      .readBible(seriesId)
      .then((text) => {
        if (!cancelled) setBibleText(text);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [subTab, seriesId]);

  useEffect(() => {
    if (subTab !== 'scenes' && subTab !== 'broll') return;
    const paths = subTab === 'scenes' ? detail.sceneAssets : detail.brollAssets;
    if (paths.length === 0) return;
    let cancelled = false;
    void Promise.all(
      paths.map(async (rel) => {
        try {
          const list = await window.videoflow.findAssetUsages(seriesId, rel);
          return [`${seriesId}:${rel}`, list] as const;
        } catch {
          return [`${seriesId}:${rel}`, [] as AssetUsageRecord[]] as const;
        }
      }),
    ).then((entries) => {
      if (cancelled) return;
      setUsageMap((prev) => {
        const next = { ...prev };
        for (const [k, list] of entries) {
          next[k] = list;
        }
        return next;
      });
    });
    return () => {
      cancelled = true;
    };
  }, [subTab, seriesId, detail.sceneAssets, detail.brollAssets]);

  const importFolder = async () => {
    const dir = await window.videoflow.openDirectory('选择选角候选目录（支持 x4 或含 profile.json 的角色目录）');
    if (!dir) return;
    const res = await window.videoflow.importFolderToBatch(seriesId, dir);
    setStatusMsg(
      `已导入批次「${res.batch.label}」：${res.batch.items.length} 张素材${
        res.importedEntities.length > 0 ? `，自动建档 ${res.importedEntities.length} 个角色` : ''
      }`,
    );
    await onRefresh();
  };

  const importSingle = async (target: 'scenes' | 'broll' | 'voices') => {
    const exts =
      target === 'broll'
        ? ['mp4', 'mov', 'webm']
        : target === 'voices'
          ? ['wav', 'mp3', 'm4a']
          : ['png', 'jpg', 'jpeg', 'webp'];
    const file = await window.videoflow.openFile({
      title: `导入素材到 ${target}`,
      filters: [{ name: '素材', extensions: exts }],
    });
    if (!file) return;
    await window.videoflow.importAssetFile({ seriesId, sourcePath: file, target });
    setStatusMsg(`已导入至 library/${target}/`);
    await onRefresh();
  };

  const toggleBatchStatus = async (batch: CastBatch) => {
    await window.videoflow.setCastBatchStatus(
      seriesId,
      batch.id,
      batch.status === 'active' ? 'archived' : 'active',
    );
    await onRefresh();
  };

  const createEntity = async () => {
    if (!newEntityName.trim()) return;
    await window.videoflow.mutateEntity(seriesId, {
      type: 'upsert',
      entity: { kind: newEntityKind, name: newEntityName.trim() },
    });
    setNewEntityName('');
    await onRefresh();
  };

  const confirmBind = async () => {
    if (!bindTarget || !bindEntityId) return;
    await window.videoflow.mutateEntity(seriesId, {
      type: 'bindImage',
      entityId: bindEntityId,
      assetPath: bindTarget.assetPath,
      role: bindRole,
      batchId: bindTarget.batchId,
    });
    setBindTarget(null);
    setStatusMsg('已绑定至角色或实体');
    await onRefresh();
  };

  const filteredBatches = detail.batches.filter((b) => b.status === batchFilter);

  const toggleCompare = (item: { fileName: string; assetPath: string }) => {
    setCompareItems((prev) => {
      if (prev.some((x) => x.assetPath === item.assetPath)) {
        return prev.filter((x) => x.assetPath !== item.assetPath);
      }
      if (prev.length >= 4) return [...prev.slice(1), item];
      return [...prev, item];
    });
  };

  const sectionMeta: Record<AssetSubTab, { title: string; desc: string }> = {
    batches: { title: '选角画廊', desc: '管理多批次角色候选图，支持星标筛选、2×2 对比与绑定定妆照。' },
    entities: { title: '角色与声线', desc: '跨单集共享的角色、场景与道具档案，统一维护参考图与声线锚点。' },
    scenes: { title: '场景底图', desc: '系列共享的场景基准图，可在单集白板中直接拖入或绑定镜头。' },
    broll: { title: '空镜素材', desc: '可跨集复用的空镜视频片段，可从废片 Take 一键沉淀入库。' },
    bible: { title: '视觉圣经', desc: '写入 series-bible.md，导演 AI 每次规划分镜时自动读取。' },
  };

  const renderUsageBadge = (rel: string) => {
    const usages = usageMap[`${seriesId}:${rel}`];
    const count = usages?.length ?? 0;
    return (
      <span
        title={formatUsageTooltip(usages)}
        className="vf-tabular inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[10px]"
        style={{
          background: count > 0 ? 'var(--accent-edge-soft)' : 'var(--bg-chip)',
          color: count > 0 ? 'var(--accent-edge)' : 'var(--ink-muted)',
        }}
      >
        <Link2 className="h-2.5 w-2.5" />
        <span>引用 {count} 处</span>
      </span>
    );
  };

  return (
    <div className="space-y-5 px-6 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-[16px] font-medium tracking-tight" style={{ color: 'var(--ink-primary)' }}>
            {sectionMeta[subTab].title}
          </h2>
          <p className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
            {sectionMeta[subTab].desc}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {!hideSubTabs && (
            <div
              className="flex gap-0.5 rounded-xl p-1"
              style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
            >
              {(
                [
                  ['batches', '选角'],
                  ['entities', `实体 (${detail.entities.length})`],
                  ['scenes', `场景 (${detail.sceneAssets.length})`],
                  ['broll', `空镜 (${detail.brollAssets.length})`],
                  ['bible', '圣经'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setSubTab(key)}
                  className="cursor-pointer rounded-lg px-2.5 py-1 transition-colors"
                  style={{
                    background: subTab === key ? 'var(--bg-btn-dark)' : 'transparent',
                    color: subTab === key ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}

          {subTab === 'batches' && (
            <>
              <button
                type="button"
                disabled={compareItems.length < 2}
                onClick={() => setCompareOpen(true)}
                className="vf-btn-dark px-3 py-1.5"
              >
                <Maximize2 className="h-3.5 w-3.5" />
                <span>2×2 对比 ({compareItems.length}/4)</span>
              </button>
              <button type="button" onClick={() => void importFolder()} className="vf-btn-primary px-3.5 py-1.5">
                <FolderInput className="h-3.5 w-3.5" />
                <span>导入文件夹</span>
              </button>
            </>
          )}
          {(subTab === 'scenes' || subTab === 'broll') && (
            <button type="button" onClick={() => void importSingle(subTab)} className="vf-btn-primary px-3.5 py-1.5">
              <Plus className="h-3.5 w-3.5" />
              <span>导入{subTab === 'scenes' ? '场景底图' : '空镜视频'}</span>
            </button>
          )}
        </div>
      </div>

      {statusMsg && (
        <div
          className="rounded-xl px-3.5 py-2 text-xs"
          style={{
            background: 'var(--accent-edge-soft)',
            border: '1px solid var(--accent-edge)',
            color: 'var(--ink-primary)',
          }}
        >
          {statusMsg}
        </div>
      )}

      {subTab === 'batches' && (
        <div className="space-y-5">
          <div className="flex gap-2 text-xs">
            <button
              type="button"
              onClick={() => setBatchFilter('active')}
              className="vf-pill cursor-pointer px-3 py-1"
              style={{
                background: batchFilter === 'active' ? 'var(--bg-btn-dark)' : 'transparent',
                borderColor: batchFilter === 'active' ? 'var(--line-strong)' : 'var(--line-subtle)',
                color: batchFilter === 'active' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              活跃批次 ({detail.batches.filter((b) => b.status === 'active').length})
            </button>
            <button
              type="button"
              onClick={() => setBatchFilter('archived')}
              className="vf-pill cursor-pointer px-3 py-1"
              style={{
                background: batchFilter === 'archived' ? 'var(--bg-btn-dark)' : 'transparent',
                borderColor: batchFilter === 'archived' ? 'var(--line-strong)' : 'var(--line-subtle)',
                color: batchFilter === 'archived' ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              已归档 ({detail.batches.filter((b) => b.status === 'archived').length})
            </button>
          </div>

          {filteredBatches.length === 0 ? (
            <div
              className="rounded-2xl border border-dashed px-6 py-14 text-center text-xs"
              style={{ borderColor: 'var(--line-default)', color: 'var(--ink-muted)' }}
            >
              暂无{batchFilter === 'active' ? '活跃' : '已归档'}选角批次。点击右上角「导入文件夹」引入候选图目录或角色档案目录。
            </div>
          ) : (
            filteredBatches.map((batch) => (
              <div
                key={batch.id}
                className="rounded-2xl p-5"
                style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
              >
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
                      {batch.label}
                    </h3>
                    <p className="vf-tabular mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      {batch.items.length} 张素材
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void toggleBatchStatus(batch)}
                    className="vf-btn-dark px-2.5 py-1 text-xs"
                  >
                    {batch.status === 'active' ? (
                      <>
                        <Archive className="h-3.5 w-3.5" />
                        <span>归档</span>
                      </>
                    ) : (
                      <>
                        <ArchiveRestore className="h-3.5 w-3.5" />
                        <span>恢复</span>
                      </>
                    )}
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4 xl:grid-cols-5">
                  {batch.items.map((item) => {
                    const selected = compareItems.some((c) => c.assetPath === item.assetPath);
                    return (
                      <div
                        key={item.id}
                        className="overflow-hidden rounded-xl transition-colors"
                        style={{
                          background: 'var(--bg-canvas)',
                          border: `1px solid ${selected ? 'var(--accent-edge)' : 'var(--line-subtle)'}`,
                        }}
                      >
                        <button
                          type="button"
                          onClick={() => toggleCompare(item)}
                          className="block aspect-video w-full cursor-pointer overflow-hidden"
                          style={{ background: 'var(--bg-hover)' }}
                        >
                          <img
                            src={createMediaUrl(seriesId, item.assetPath)}
                            alt={item.fileName}
                            className="h-full w-full object-cover transition-transform duration-200 hover:scale-[1.02]"
                          />
                        </button>
                        <div className="flex items-center justify-between gap-2 px-2.5 py-2 text-[11px]">
                          <span className="truncate" style={{ color: 'var(--ink-secondary)' }} title={item.fileName}>
                            {item.fileName}
                          </span>
                          <div className="flex shrink-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                void window.videoflow
                                  .toggleBatchItemStar(seriesId, batch.id, item.id, !item.starred)
                                  .then(onRefresh)
                              }
                              className="cursor-pointer transition-colors"
                              style={{ color: item.starred ? 'var(--warn)' : 'var(--ink-muted)' }}
                              aria-label="星标"
                            >
                              <Star className="h-3.5 w-3.5" fill={item.starred ? 'currentColor' : 'none'} />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setBindTarget({ batchId: batch.id, assetPath: item.assetPath });
                                setBindEntityId(detail.entities[0]?.id ?? '');
                              }}
                              className="vf-btn-outline px-2 py-0.5 text-[10px]"
                            >
                              {item.boundRole ?? '绑定'}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {subTab === 'entities' && (
        <div className="space-y-4">
          <div
            className="flex flex-wrap items-center gap-2 rounded-2xl p-3 text-xs"
            style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
          >
            <select
              value={newEntityKind}
              onChange={(e) => setNewEntityKind(e.target.value as 'Character' | 'Scene' | 'Prop')}
              className="vf-select w-24 px-2.5 py-1.5"
            >
              <option value="Character">角色</option>
              <option value="Scene">场景</option>
              <option value="Prop">道具</option>
            </select>
            <input
              value={newEntityName}
              onChange={(e) => setNewEntityName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void createEntity();
              }}
              placeholder="输入名称（例如：孙磊 / 办公室）"
              className="vf-input flex-1 px-3 py-1.5"
            />
            <button type="button" onClick={() => void createEntity()} className="vf-btn-primary px-3.5 py-1.5">
              <Plus className="h-3.5 w-3.5" />
              <span>新增实体</span>
            </button>
          </div>

          <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
            {detail.entities.map((entity: StoryEntity) => (
              <div
                key={entity.id}
                className="rounded-2xl p-4 text-xs"
                style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
                        {entity.name}
                      </span>
                      <span className="vf-pill text-[10px]">
                        {entity.kind === 'Character' ? '角色' : entity.kind === 'Scene' ? '场景' : '道具'}
                      </span>
                    </div>
                    {entity.description && (
                      <p className="mt-1.5 leading-relaxed" style={{ color: 'var(--ink-secondary)' }}>
                        {entity.description}
                      </p>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void window.videoflow
                        .mutateEntity(seriesId, { type: 'delete', entityId: entity.id })
                        .then(onRefresh)
                    }
                    className="vf-btn-ghost h-7 w-7 shrink-0"
                    title="删除实体"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>

                {entity.images.length > 0 && (
                  <div className="mt-3.5 flex flex-wrap gap-2">
                    {entity.images.map((img) => (
                      <div
                        key={img.id}
                        className="relative h-16 w-24 overflow-hidden rounded-lg"
                        style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
                      >
                        <img
                          src={createMediaUrl(seriesId, img.assetPath)}
                          alt={img.label ?? entity.name}
                          className="h-full w-full object-cover"
                        />
                        <span
                          className="absolute bottom-1 left-1 rounded px-1 py-0.5 text-[9px] font-medium"
                          style={{
                            background: 'var(--bg-glass-strong)',
                            color: 'var(--ink-primary)',
                            border: '1px solid var(--line-subtle)',
                          }}
                        >
                          {img.role}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {entity.voiceAnchors.length > 0 && (
                  <div className="mt-3.5 space-y-2 pt-3" style={{ borderTop: '1px solid var(--line-subtle)' }}>
                    {entity.voiceAnchors.map((v) => (
                      <div key={v.id} className="space-y-1">
                        <div className="flex items-center justify-between text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                          <span className="flex items-center gap-1.5">
                            <Volume2 className="h-3 w-3" style={{ color: 'var(--port-audio)' }} />
                            <span>{v.label ?? '声线锚点'}</span>
                            {v.isDefault && (
                              <span
                                className="rounded px-1.5 py-0.5 text-[9px]"
                                style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}
                              >
                                默认
                              </span>
                            )}
                          </span>
                          <span className="vf-tabular font-mono" style={{ color: 'var(--ink-muted)' }}>
                            {v.durationSec.toFixed(1)}s
                          </span>
                        </div>
                        <audio controls src={createMediaUrl(seriesId, v.assetPath)} className="h-7 w-full" />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
            {detail.entities.length === 0 && (
              <div
                className="col-span-full rounded-2xl border border-dashed px-6 py-12 text-center text-xs"
                style={{ borderColor: 'var(--line-default)', color: 'var(--ink-muted)' }}
              >
                暂无共享实体，先在上方新增角色、场景或道具，或从「选角画廊」批量导入。
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === 'scenes' && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4 xl:grid-cols-5">
          {detail.sceneAssets.map((rel) => (
            <div
              key={rel}
              className="overflow-hidden rounded-xl"
              style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
            >
              <div className="aspect-video w-full overflow-hidden" style={{ background: 'var(--bg-hover)' }}>
                <img src={createMediaUrl(seriesId, rel)} alt={rel} className="h-full w-full object-cover" />
              </div>
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="truncate font-mono text-[11px]" style={{ color: 'var(--ink-secondary)' }} title={rel}>
                  {rel.split('/').pop()}
                </span>
                {renderUsageBadge(rel)}
              </div>
            </div>
          ))}
          {detail.sceneAssets.length === 0 && (
            <div
              className="col-span-full rounded-2xl border border-dashed px-6 py-14 text-center text-xs"
              style={{ borderColor: 'var(--line-default)', color: 'var(--ink-muted)' }}
            >
              暂无共享场景底图
            </div>
          )}
        </div>
      )}

      {subTab === 'broll' && (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {detail.brollAssets.map((rel) => (
            <div
              key={rel}
              className="overflow-hidden rounded-xl"
              style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
            >
              <video
                controls
                src={createMediaUrl(seriesId, rel)}
                className="aspect-video w-full"
                style={{ background: 'var(--bg-shell)' }}
              />
              <div className="flex items-center justify-between gap-2 px-3 py-2">
                <span className="truncate font-mono text-[11px]" style={{ color: 'var(--ink-secondary)' }} title={rel}>
                  {rel.split('/').pop()}
                </span>
                {renderUsageBadge(rel)}
              </div>
            </div>
          ))}
          {detail.brollAssets.length === 0 && (
            <div
              className="col-span-full rounded-2xl border border-dashed px-6 py-14 text-center text-xs"
              style={{ borderColor: 'var(--line-default)', color: 'var(--ink-muted)' }}
            >
              暂无可复用空镜素材（可在单集白板或故事板中从 Take 一键沉淀入库）
            </div>
          )}
        </div>
      )}

      {subTab === 'bible' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-mono" style={{ color: 'var(--ink-muted)' }}>
              series-bible.md
            </span>
            <button
              type="button"
              onClick={() => {
                void window.videoflow.writeBible(seriesId, bibleText).then(() => {
                  setBibleSavedMsg('已保存');
                  setTimeout(() => setBibleSavedMsg(null), 2000);
                });
              }}
              className="vf-btn-primary px-3.5 py-1.5"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{bibleSavedMsg ?? '保存圣经'}</span>
            </button>
          </div>
          <textarea
            value={bibleText}
            onChange={(e) => setBibleText(e.target.value)}
            rows={20}
            className="vf-textarea p-4 font-mono text-xs leading-relaxed"
            placeholder="记录本系列的世界观、美术风格、色调与镜头语言约束…"
          />
        </div>
      )}

      {compareOpen && (
        <ModalShell title="选角 2×2 放大对比" maxWidthClass="max-w-3xl" onClose={() => setCompareOpen(false)}>
          <div className="grid grid-cols-2 gap-3.5">
            {compareItems.map((it) => (
              <div
                key={it.assetPath}
                className="overflow-hidden rounded-xl"
                style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
              >
                <img
                  src={createMediaUrl(seriesId, it.assetPath)}
                  alt={it.fileName}
                  className="aspect-square w-full object-contain"
                  style={{ background: 'var(--bg-shell)' }}
                />
                <div className="truncate px-2.5 py-1.5 text-center text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  {it.fileName}
                </div>
              </div>
            ))}
          </div>
        </ModalShell>
      )}

      {bindTarget && (
        <ModalShell title="绑定参考图至实体" maxWidthClass="max-w-md" onClose={() => setBindTarget(null)}>
          <div className="space-y-3.5 text-xs">
            <div>
              <label className="mb-1.5 block" style={{ color: 'var(--ink-secondary)' }}>
                目标实体
              </label>
              <select value={bindEntityId} onChange={(e) => setBindEntityId(e.target.value)} className="vf-select px-3 py-2">
                {detail.entities.length === 0 && <option value="">请先在「角色与声线」创建实体</option>}
                {detail.entities.map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} ({e.kind === 'Character' ? '角色' : e.kind === 'Scene' ? '场景' : '道具'})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1.5 block" style={{ color: 'var(--ink-secondary)' }}>
                图像用途
              </label>
              <select
                value={bindRole}
                onChange={(e) => setBindRole(e.target.value as EntityImageRole)}
                className="vf-select px-3 py-2"
              >
                <option value="Primary">定妆主图 (Primary)</option>
                <option value="Sheet">多格参考拼图 (Sheet)</option>
                <option value="Angle">角度与表情 (Angle)</option>
                <option value="Candidate">候选图 (Candidate)</option>
              </select>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setBindTarget(null)} className="vf-btn-outline px-3.5 py-1.5">
                取消
              </button>
              <button
                type="button"
                disabled={!bindEntityId}
                onClick={() => void confirmBind()}
                className="vf-btn-primary px-4 py-1.5"
              >
                确认绑定
              </button>
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
}

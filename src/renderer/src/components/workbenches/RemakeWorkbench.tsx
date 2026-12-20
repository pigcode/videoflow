import { useSaveOnLeave } from './useSaveOnLeave';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  Film,
  FolderUp,
  Save,
  Scissors,
  SkipForward,
  Upload,
  X,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import type { RemakeDocument, RemakeShot, RemakeShotStatus } from '@shared/ipc';

export const REMAKE_THRESHOLD_MIN = 0.15;
export const REMAKE_THRESHOLD_MAX = 0.65;
export const REMAKE_THRESHOLD_DEFAULT = 0.35;

export function clampRemakeThreshold(value: number): number {
  if (!Number.isFinite(value)) return REMAKE_THRESHOLD_DEFAULT;
  const clamped = Math.min(REMAKE_THRESHOLD_MAX, Math.max(REMAKE_THRESHOLD_MIN, value));
  return Number(clamped.toFixed(2));
}

export function formatTimecode(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  return `${safe.toFixed(1)}s`;
}

export function summarizeRemakeShots(shots: RemakeShot[]): {
  pending: number;
  approved: number;
  skip: number;
  total: number;
} {
  let pending = 0;
  let approved = 0;
  let skip = 0;
  for (const shot of shots) {
    if (shot.status === 'approved') approved += 1;
    else if (shot.status === 'skip') skip += 1;
    else pending += 1;
  }
  return { pending, approved, skip, total: shots.length };
}

type StatusFilter = 'all' | RemakeShotStatus;

export function RemakeWorkbench({
  seriesId,
  episodeId,
  onClose,
  canvasId,
  onCompiled,
  onNotify,
}: {
  seriesId: string;
  episodeId: string;
  onClose?: () => void;
  canvasId?: string;
  onCompiled?: (addedNodes: number) => void;
  onNotify?: (msg: string) => void;
}) {
  const [doc, setDoc] = useState<RemakeDocument | null>(null);
  const [threshold, setThreshold] = useState<number>(REMAKE_THRESHOLD_DEFAULT);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false);
  useSaveOnLeave(doc, dirty, target => window.videoflow.saveRemake(seriesId, episodeId, target), onNotify);
  const [picking, setPicking] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [compiling, setCompiling] = useState(false);

  const autosaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const docRef = useRef<RemakeDocument | null>(null);
  docRef.current = doc;

  useEffect(() => {
    if (typeof window === 'undefined' || !window.videoflow) return;
    let cancelled = false;
    setLoading(true);
    void window.videoflow
      .loadRemake(seriesId, episodeId)
      .then((loaded) => {
        if (cancelled) return;
        setDoc(loaded);
        setThreshold(clampRemakeThreshold(loaded.threshold));
        setDirty(false);
      })
      .catch((err) => {
        if (cancelled) return;
        onNotify?.(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [seriesId, episodeId, onNotify]);

  const saveDocument = useCallback(
    async (target: RemakeDocument, silent = false): Promise<RemakeDocument | null> => {
      setSaving(true);
      try {
        const saved = await window.videoflow.saveRemake(seriesId, episodeId, target);
        if (docRef.current === target) {
          setDoc(saved);
          setDirty(false);
        }
        if (!silent) onNotify?.('拉片复核已保存');
        return saved;
      } catch (err) {
        onNotify?.(err instanceof Error ? err.message : String(err));
        return null;
      } finally {
        setSaving(false);
      }
    },
    [seriesId, episodeId, onNotify],
  );

  // Debounced auto-save after edits
  useEffect(() => {
    if (!dirty || !doc) return;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      const current = docRef.current;
      if (current) {
        void saveDocument(current, true);
      }
    }, 1200);
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
  }, [dirty, doc, saveDocument]);

  const counts = useMemo(() => summarizeRemakeShots(doc?.shots ?? []), [doc?.shots]);

  const visibleShots = useMemo(() => {
    const list = doc?.shots ?? [];
    if (filter === 'all') return list;
    return list.filter((s) => s.status === filter);
  }, [doc?.shots, filter]);

  const handlePickVideo = async () => {
    setPicking(true);
    try {
      const sourcePath = await window.videoflow.openFile({
        title: '选择参考视频',
        filters: [{ name: '视频文件', extensions: ['mp4', 'mov', 'webm'] }],
      });
      if (!sourcePath) return;
      const imported = await window.videoflow.importAssetFile({
        seriesId,
        sourcePath,
        target: 'episode_clip',
        episodeId,
      });
      const base: RemakeDocument = doc ?? {
        schemaVersion: 1,
        episodeId,
        sourceVideoRelPath: null,
        threshold,
        shots: [],
        updatedAt: new Date().toISOString(),
      };
      const next: RemakeDocument = {
        ...base,
        sourceVideoRelPath: imported.assetPath,
        threshold,
      };
      docRef.current = next;
      setDoc(next);
      const saved = await saveDocument(next, true);
      if (saved) onNotify?.('参考视频已导入，可点击「自动检测镜头」');
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    } finally {
      setPicking(false);
    }
  };

  const handleDetectCuts = async () => {
    if (!doc?.sourceVideoRelPath) {
      onNotify?.('请先选择参考视频');
      return;
    }
    setDetecting(true);
    try {
      const safeThreshold = clampRemakeThreshold(threshold);
      const detected = await window.videoflow.detectRemakeCuts(
        seriesId,
        episodeId,
        doc.sourceVideoRelPath,
        safeThreshold,
      );
      setDoc(detected);
      setThreshold(clampRemakeThreshold(detected.threshold));
      setDirty(false);
      onNotify?.(`检测完成，共识别 ${detected.shots.length} 个镜头`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    } finally {
      setDetecting(false);
    }
  };

  const patchShot = (shotId: string, patch: Partial<RemakeShot>) => {
    setDoc((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        shots: prev.shots.map((s) => (s.id === shotId ? { ...s, ...patch } : s)),
      };
    });
    setDirty(true);
  };

  const setAllStatus = (status: RemakeShotStatus) => {
    setDoc((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        shots: prev.shots.map((s) => ({ ...s, status })),
      };
    });
    setDirty(true);
  };

  const handleCompile = async () => {
    if (!doc || counts.approved === 0) return;
    setCompiling(true);
    try {
      if (dirty) {
        if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
        const saved = await saveDocument(doc, true);
        if (!saved) return;
      }
      const res = await window.videoflow.compileRemakeToCanvas(seriesId, episodeId, canvasId);
      if (!res.addedNodes) return onNotify?.('没有可导入的镜头，请先确认镜头');
      if (onCompiled) onCompiled(counts.approved);
      else onNotify?.(`已导入 ${counts.approved} 个镜头到画布`);
    } catch (err) {
      onNotify?.(err instanceof Error ? err.message : String(err));
    } finally {
      setCompiling(false);
    }
  };

  const busy = picking || detecting || compiling;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      style={{ background: 'var(--bg-canvas)', color: 'var(--ink-primary)' }}
    >
      {/* Top toolbar */}
      <header
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5"
        style={{ background: 'var(--bg-surface)', borderBottom: '1px solid var(--line-default)' }}
      >
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex items-center gap-2">
            <Scissors className="h-4 w-4" style={{ color: 'var(--accent-edge)' }} />
            <span className="text-xs font-semibold">拉片改片</span>
          </div>

          <button
            type="button"
            disabled={busy}
            onClick={() => void handlePickVideo()}
            className="vf-btn-outline px-2.5 py-1.5 text-xs"
          >
            <FolderUp className="h-3.5 w-3.5" />
            <span>{picking ? '导入中…' : '选择参考视频'}</span>
          </button>

          <label
            className="flex items-center gap-2 rounded-lg px-2.5 py-1 text-[11px]"
            style={{ background: 'var(--bg-elevated)', border: '1px solid var(--line-subtle)' }}
          >
            <span style={{ color: 'var(--ink-secondary)' }}>切分灵敏度</span>
            <input
              type="range"
              min={REMAKE_THRESHOLD_MIN}
              max={REMAKE_THRESHOLD_MAX}
              step={0.01}
              value={threshold}
              onChange={(e) => {
                const next = clampRemakeThreshold(Number(e.target.value));
                setThreshold(next);
                setDoc((prev) => (prev ? { ...prev, threshold: next } : prev));
                setDirty(true);
              }}
              className="w-24 accent-[var(--accent-edge)]"
            />
            <span className="vf-tabular w-8 text-right font-mono" style={{ color: 'var(--ink-primary)' }}>
              {threshold.toFixed(2)}
            </span>
          </label>

          <button
            type="button"
            disabled={busy || !doc?.sourceVideoRelPath}
            onClick={() => void handleDetectCuts()}
            className="vf-btn-dark px-3 py-1.5 text-xs"
          >
            <Film className="h-3.5 w-3.5" />
            <span>{detecting ? '检测镜头中…' : '自动检测镜头'}</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 text-[11px]">
            <span className="vf-pill vf-tabular">待复核 {counts.pending}</span>
            <span
              className="vf-pill vf-tabular"
              style={{
                color: 'var(--ok)',
                borderColor: 'color-mix(in srgb, var(--ok) 40%, transparent)',
                background: 'var(--ok-soft)',
              }}
            >
              已通过 {counts.approved}
            </span>
            <span className="vf-pill vf-tabular" style={{ color: 'var(--ink-muted)' }}>
              已跳过 {counts.skip}
            </span>
          </div>

          <button
            type="button"
            disabled={!doc || saving || !dirty}
            onClick={() => {
              if (!doc) return;
              if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
              void saveDocument(doc);
            }}
            className="vf-btn-outline px-2.5 py-1.5 text-xs"
          >
            <Save className="h-3.5 w-3.5" />
            <span>{saving ? '保存中…' : dirty ? '保存复核' : '已保存'}</span>
          </button>

          <button
            type="button"
            disabled={busy || counts.approved === 0}
            onClick={() => void handleCompile()}
            className="vf-btn-primary px-3 py-1.5 text-xs"
          >
            <Upload className="h-3.5 w-3.5" />
            <span>{compiling ? '导入中…' : `导入画布 (${counts.approved} 镜)`}</span>
          </button>

          {onClose && (
            <button type="button" onClick={onClose} className="vf-btn-ghost h-8 w-8" title="关闭拉片改片">
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </header>

      {/* Secondary source info & filter row */}
      <div
        className="flex flex-wrap items-center justify-between gap-2 px-5 py-2 text-[11px]"
        style={{ background: 'var(--bg-shell)', borderBottom: '1px solid var(--line-subtle)' }}
      >
        <div className="flex min-w-0 items-center gap-2" style={{ color: 'var(--ink-secondary)' }}>
          <span style={{ color: 'var(--ink-muted)' }}>参考源：</span>
          <span className="truncate font-mono">
            {doc?.sourceVideoRelPath ? doc.sourceVideoRelPath.split('/').pop() : '未选择视频'}
          </span>
        </div>

        <div className="flex items-center gap-2">
          {counts.total > 0 && (
            <>
              <div className="flex items-center gap-1">
                {(
                  [
                    ['all', `全部 ${counts.total}`],
                    ['pending', `待定 ${counts.pending}`],
                    ['approved', `通过 ${counts.approved}`],
                    ['skip', `跳过 ${counts.skip}`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setFilter(key)}
                    className="vf-tabular cursor-pointer rounded-md px-2 py-0.5 text-[10px] transition-colors"
                    style={{
                      background: filter === key ? 'var(--bg-btn-dark)' : 'transparent',
                      color: filter === key ? 'var(--ink-primary)' : 'var(--ink-muted)',
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <span style={{ color: 'var(--line-default)' }}>|</span>
              <button
                type="button"
                onClick={() => setAllStatus('approved')}
                className="cursor-pointer text-[10px] hover:underline"
                style={{ color: 'var(--ok)' }}
              >
                全部通过
              </button>
              <button
                type="button"
                onClick={() => setAllStatus('pending')}
                className="cursor-pointer text-[10px] hover:underline"
                style={{ color: 'var(--ink-muted)' }}
              >
                重置待定
              </button>
            </>
          )}
        </div>
      </div>

      {/* Shot review grid */}
      <div className="min-h-0 flex-1 overflow-y-auto p-5">
        {loading && !doc ? (
          <div className="flex h-full items-center justify-center text-xs" style={{ color: 'var(--ink-muted)' }}>
            正在加载拉片文档…
          </div>
        ) : !doc?.sourceVideoRelPath ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <div
              className="flex h-12 w-12 items-center justify-center rounded-2xl"
              style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
            >
              <Film className="h-5 w-5" style={{ color: 'var(--ink-muted)' }} />
            </div>
            <div className="space-y-1">
              <div className="text-sm font-medium">选择一部参考视频开始拆片</div>
              <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                支持 MP4 / MOV / WebM，自动检测转场切点并抽取关键帧供逐镜复核
              </p>
            </div>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handlePickVideo()}
              className="vf-btn-primary mt-1 px-4 py-2 text-xs"
            >
              <FolderUp className="h-3.5 w-3.5" />
              <span>选择参考视频</span>
            </button>
          </div>
        ) : counts.total === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
            <div className="text-sm font-medium">尚未检测镜头切点</div>
            <p className="text-xs" style={{ color: 'var(--ink-muted)' }}>
              当前灵敏度 {threshold.toFixed(2)}（值越小切分越细，越大越严格）
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleDetectCuts()}
              className="vf-btn-primary mt-1 px-4 py-2 text-xs"
            >
              <Scissors className="h-3.5 w-3.5" />
              <span>{detecting ? '正在检测…' : '自动检测镜头'}</span>
            </button>
          </div>
        ) : visibleShots.length === 0 ? (
          <div className="flex h-full items-center justify-center text-xs" style={{ color: 'var(--ink-muted)' }}>
            当前筛选条件下暂无镜头
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {visibleShots.map((shot) => {
              const borderColor =
                shot.status === 'approved'
                  ? 'color-mix(in srgb, var(--ok) 55%, var(--line-default))'
                  : 'var(--line-default)';
              return (
                <article
                  key={shot.id}
                  className="flex flex-col overflow-hidden rounded-xl transition-opacity"
                  style={{
                    background: 'var(--bg-surface)',
                    border: `1px solid ${borderColor}`,
                    opacity: shot.status === 'skip' ? 0.62 : 1,
                  }}
                >
                  {/* Keyframe */}
                  <div
                    className="relative aspect-video w-full overflow-hidden"
                    style={{ background: 'var(--bg-shell)', borderBottom: '1px solid var(--line-subtle)' }}
                  >
                    {shot.keyframeRelPath ? (
                      <img
                        src={createMediaUrl(seriesId, shot.keyframeRelPath)}
                        alt={`镜头 ${shot.index}`}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div
                        className="flex h-full w-full items-center justify-center text-[11px]"
                        style={{ color: 'var(--ink-muted)' }}
                      >
                        <Film className="mr-1.5 h-4 w-4 opacity-50" />
                        无关键帧
                      </div>
                    )}
                    <div
                      className="vf-tabular absolute left-2 top-2 rounded-md px-1.5 py-0.5 font-mono text-[10px] font-medium"
                      style={{
                        background: 'var(--bg-glass-strong)',
                        color: 'var(--ink-primary)',
                        border: '1px solid var(--line-subtle)',
                      }}
                    >
                      #{String(shot.index).padStart(2, '0')}
                    </div>
                    <div
                      className="vf-tabular absolute bottom-2 right-2 rounded-md px-1.5 py-0.5 font-mono text-[10px]"
                      style={{
                        background: 'var(--bg-glass-strong)',
                        color: 'var(--ink-secondary)',
                        border: '1px solid var(--line-subtle)',
                      }}
                    >
                      {formatTimecode(shot.startSec)} – {formatTimecode(shot.endSec)}
                    </div>
                  </div>

                  {/* Controls */}
                  <div className="flex flex-1 flex-col gap-2.5 p-3">
                    <div className="grid grid-cols-3 gap-1">
                      {(
                        [
                          ['approved', '通过', Check, 'var(--ok)', 'var(--ok-soft)'],
                          ['pending', '待定', Clock, 'var(--warn)', 'var(--warn-soft)'],
                          ['skip', '跳过', SkipForward, 'var(--ink-secondary)', 'var(--bg-elevated)'],
                        ] as const
                      ).map(([status, label, Icon, activeFg, activeBg]) => {
                        const active = shot.status === status;
                        return (
                          <button
                            key={status}
                            type="button"
                            onClick={() => patchShot(shot.id, { status })}
                            className="flex cursor-pointer items-center justify-center gap-1 rounded-lg py-1 text-[11px] font-medium transition-colors"
                            style={{
                              background: active ? activeBg : 'transparent',
                              color: active ? activeFg : 'var(--ink-muted)',
                              border: `1px solid ${active ? activeFg : 'var(--line-subtle)'}`,
                            }}
                          >
                            <Icon className="h-3 w-3" />
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>

                    <div>
                      <label className="mb-1 block text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        拆片笔记 / 台词
                      </label>
                      <input
                        value={shot.notes}
                        onChange={(e) => patchShot(shot.id, { notes: e.target.value })}
                        placeholder="记录景别、运镜或节奏要点…"
                        className="vf-input px-2 py-1 text-[11px]"
                      />
                    </div>

                    <div>
                      <label className="mb-1 block text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                        重拍提示词草稿
                      </label>
                      <textarea
                        rows={2}
                        value={shot.promptDraft}
                        onChange={(e) => patchShot(shot.id, { promptDraft: e.target.value })}
                        placeholder="导入画布后将作为视频节点提示词…"
                        className="vf-textarea resize-none px-2 py-1.5 text-[11px]"
                      />
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

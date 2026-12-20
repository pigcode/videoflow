import { useEffect, useState } from 'react';
import { FolderOpen, X } from 'lucide-react';
import type { SeriesIndexRow } from '@shared/studio-types';

export function ModalShell({
  title,
  subtitle,
  onClose,
  maxWidthClass = 'max-w-lg',
  children,
}: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  maxWidthClass?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 backdrop-blur-xs"
      style={{ background: 'var(--bg-scrim)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={`w-full ${maxWidthClass} overflow-hidden rounded-2xl`}
        style={{
          background: 'var(--bg-popover)',
          border: '1px solid var(--line-default)',
          boxShadow: 'var(--shadow-modal)',
        }}
      >
        <div
          className="flex items-center justify-between gap-3 px-5 py-3.5"
          style={{ borderBottom: '1px solid var(--line-subtle)' }}
        >
          <div className="min-w-0">
            <h3 className="truncate text-sm font-medium" style={{ color: 'var(--ink-primary)' }}>
              {title}
            </h3>
            {subtitle && (
              <p className="mt-0.5 truncate text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                {subtitle}
              </p>
            )}
          </div>
          <button type="button" onClick={onClose} className="vf-btn-ghost h-7 w-7 shrink-0" aria-label="关闭">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="max-h-[78vh] overflow-y-auto p-5">{children}</div>
      </div>
    </div>
  );
}

export function NewSeriesModal({
  defaultRoot,
  onClose,
  onCreated,
}: {
  defaultRoot: string;
  onClose: () => void;
  onCreated: (seriesId: string) => void;
}) {
  const [name, setName] = useState('');
  const [parentDir, setParentDir] = useState(defaultRoot);
  const [aspectRatio, setAspectRatio] = useState<'16:9' | '9:16' | '1:1'>('16:9');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickParent = async () => {
    const dir = await window.videoflow.openDirectory('选择系列存放目录');
    if (dir) setParentDir(dir);
  };

  const submit = async () => {
    if (!name.trim()) {
      setError('请输入系列名称');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const detail = await window.videoflow.createSeries({
        name: name.trim(),
        parentDir: parentDir.trim() || undefined,
        aspectRatio,
      });
      onCreated(detail.series.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="新建系列文件夹" subtitle="创建一个独立的本地文件夹与跨集共享资产库" onClose={onClose}>
      <div className="space-y-4 text-xs">
        <div>
          <label className="mb-1.5 block" style={{ color: 'var(--ink-secondary)' }}>
            文件夹名称
          </label>
          <input
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
            }}
            placeholder="例如：明天上线"
            className="vf-input px-3 py-2 text-sm"
          />
        </div>
        <div>
          <label className="mb-1.5 block" style={{ color: 'var(--ink-secondary)' }}>
            存放父目录
          </label>
          <div className="flex gap-2">
            <input
              value={parentDir}
              onChange={(e) => setParentDir(e.target.value)}
              className="vf-input flex-1 px-3 py-1.5 font-mono text-xs"
            />
            <button type="button" onClick={() => void pickParent()} className="vf-btn-dark shrink-0 px-3 py-1.5">
              <FolderOpen className="h-3.5 w-3.5" />
              浏览
            </button>
          </div>
        </div>
        <div>
          <label className="mb-1.5 block" style={{ color: 'var(--ink-secondary)' }}>
            默认画幅
          </label>
          <div className="grid grid-cols-3 gap-2">
            {(
              [
                ['16:9', '16:9 横屏', '1344×768'],
                ['9:16', '9:16 竖屏', '768×1344'],
                ['1:1', '1:1 方形', '1024×1024'],
              ] as const
            ).map(([ratio, label, size]) => {
              const active = aspectRatio === ratio;
              return (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => setAspectRatio(ratio)}
                  className="cursor-pointer rounded-xl px-3 py-2.5 text-left transition-colors"
                  style={{
                    background: active ? 'var(--bg-btn-dark)' : 'var(--bg-canvas)',
                    border: `1px solid ${active ? 'var(--accent-edge)' : 'var(--line-default)'}`,
                    color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                  }}
                >
                  <div className="text-xs font-medium">{label}</div>
                  <div className="vf-tabular mt-0.5 font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    {size}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
        {error && (
          <p className="rounded-lg px-3 py-2" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" onClick={onClose} className="vf-btn-outline px-3.5 py-1.5">
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submit()}
            className="vf-btn-primary px-4 py-1.5"
          >
            {busy ? '创建中…' : '创建文件夹'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

export function NewEpisodeModal({
  seriesName,
  defaultTitle,
  folders,
  initialSeriesId = null,
  onClose,
  onCreate,
}: {
  seriesName?: string;
  defaultTitle: string;
  folders?: Array<{ seriesId: string; name: string }>;
  initialSeriesId?: string | null;
  onClose: () => void;
  onCreate: (title: string, targetSeriesId: string | null) => Promise<void>;
}) {
  const [title, setTitle] = useState(defaultTitle);
  const [targetId, setTargetId] = useState<string>(initialSeriesId ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedFolderName = folders
    ? targetId
      ? folders.find((f) => f.seriesId === targetId)?.name ?? '未归类'
      : '未归类（独立剧集）'
    : seriesName ?? '未归类';

  const submit = async () => {
    if (!title.trim()) {
      setError('请输入单集标题');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onCreate(title.trim(), folders ? (targetId || null) : initialSeriesId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell title="新建单集" subtitle={`归属文件夹：${selectedFolderName}`} maxWidthClass="max-w-md" onClose={onClose}>
      <div className="space-y-4 text-xs">
        <div>
          <label className="mb-1.5 block" style={{ color: 'var(--ink-secondary)' }}>
            单集标题
          </label>
          <input
            autoFocus
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void submit();
            }}
            placeholder="例如：EP02 凌晨部署"
            className="vf-input px-3 py-2 text-sm"
          />
        </div>
        {folders && (
          <div>
            <label className="mb-1.5 block" style={{ color: 'var(--ink-secondary)' }}>
              归属文件夹
            </label>
            <select
              value={targetId}
              onChange={(e) => setTargetId(e.target.value)}
              className="vf-select px-3 py-2 text-xs"
            >
              <option value="">未归类（独立剧集）</option>
              {folders.map((f) => (
                <option key={f.seriesId} value={f.seriesId}>
                  {f.name}
                </option>
              ))}
            </select>
            <p className="mt-1.5 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
              {targetId
                ? '创建后自动继承该文件夹的角色、声线、场景与视觉圣经。'
                : '独立草稿剧集，后续可随时拖入或移入任意系列文件夹。'}
            </p>
          </div>
        )}
        {error && (
          <p className="rounded-lg px-3 py-2" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="vf-btn-outline px-3.5 py-1.5">
            取消
          </button>
          <button type="button" disabled={busy} onClick={() => void submit()} className="vf-btn-primary px-4 py-1.5">
            {busy ? '创建中…' : '创建并进入白板'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

export function MoveEpisodeModal({
  episodeTitle,
  fromSeriesId,
  fromIsInbox,
  folders,
  onClose,
  onMove,
  onCreateFolderAndMove,
}: {
  episodeTitle: string;
  fromSeriesId: string;
  fromIsInbox: boolean;
  folders: Array<{ seriesId: string; name: string }>;
  onClose: () => void;
  onMove: (toSeriesId: string | null) => Promise<void>;
  onCreateFolderAndMove?: () => void;
}) {
  const candidates = folders.filter((f) => f.seriesId !== fromSeriesId);
  const defaultDest = candidates[0]?.seriesId ?? (!fromIsInbox ? '__inbox__' : '');
  const [selected, setSelected] = useState(defaultDest);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!selected) {
      setError('请选择目标文件夹');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onMove(selected === '__inbox__' ? null : selected);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <ModalShell
      title="移入系列文件夹"
      subtitle={`移动单集：${episodeTitle}`}
      maxWidthClass="max-w-md"
      onClose={onClose}
    >
      <div className="space-y-4 text-xs">
        <div
          className="rounded-xl px-3.5 py-2.5 text-[11px] leading-relaxed"
          style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)', color: 'var(--ink-secondary)' }}
        >
          该集引用的原文件夹共享素材会自动拷贝到目标文件夹，不会断链。
        </div>

        <div className="space-y-1.5">
          {candidates.map((f) => {
            const active = selected === f.seriesId;
            return (
              <button
                key={f.seriesId}
                type="button"
                onClick={() => setSelected(f.seriesId)}
                className="flex w-full cursor-pointer items-center justify-between rounded-xl px-3.5 py-2.5 text-left transition-colors"
                style={{
                  background: active ? 'var(--bg-btn-dark)' : 'var(--bg-canvas)',
                  border: `1px solid ${active ? 'var(--accent-edge)' : 'var(--line-default)'}`,
                  color: active ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                }}
              >
                <span className="truncate font-medium">{f.name}</span>
                {active && (
                  <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: 'var(--accent-edge)' }} />
                )}
              </button>
            );
          })}
          {!fromIsInbox && (
            <button
              type="button"
              onClick={() => setSelected('__inbox__')}
              className="flex w-full cursor-pointer items-center justify-between rounded-xl px-3.5 py-2.5 text-left transition-colors"
              style={{
                background: selected === '__inbox__' ? 'var(--bg-btn-dark)' : 'var(--bg-canvas)',
                border: `1px solid ${selected === '__inbox__' ? 'var(--accent-edge)' : 'var(--line-default)'}`,
                color: selected === '__inbox__' ? 'var(--ink-primary)' : 'var(--ink-secondary)',
              }}
            >
              <span>未归类（独立剧集）</span>
              {selected === '__inbox__' && (
                <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: 'var(--accent-edge)' }} />
              )}
            </button>
          )}
          {candidates.length === 0 && fromIsInbox && (
            <div
              className="rounded-xl border border-dashed px-4 py-6 text-center"
              style={{ borderColor: 'var(--line-default)', color: 'var(--ink-muted)' }}
            >
              <p>还没有其他系列文件夹</p>
              {onCreateFolderAndMove && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onCreateFolderAndMove();
                  }}
                  className="vf-btn-dark mt-3 px-3 py-1.5 text-[11px]"
                >
                  新建系列文件夹
                </button>
              )}
            </div>
          )}
        </div>

        {error && (
          <p className="rounded-lg px-3 py-2" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>
            {error}
          </p>
        )}

        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="vf-btn-outline px-3.5 py-1.5">
            取消
          </button>
          <button
            type="button"
            disabled={busy || !selected}
            onClick={() => void submit()}
            className="vf-btn-primary px-4 py-1.5"
          >
            {busy ? '移动中…' : '确认移动'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

export function RelocateSeriesModal({
  row,
  onClose,
  onRelocated,
}: {
  row: SeriesIndexRow;
  onClose: () => void;
  onRelocated: (seriesId: string) => void;
}) {
  const [newPath, setNewPath] = useState(row.rootPath);
  const [error, setError] = useState<string | null>(null);

  const pick = async () => {
    const dir = await window.videoflow.openDirectory('重新定位系列目录');
    if (dir) setNewPath(dir);
  };

  const confirm = async () => {
    try {
      await window.videoflow.relocateSeries(row.seriesId, newPath);
      onRelocated(row.seriesId);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <ModalShell title={`重新定位：${row.name}`} subtitle="原路径已不可访问，请选择移动后的本地目录" onClose={onClose}>
      <div className="space-y-4 text-xs">
        <div className="flex gap-2">
          <input value={newPath} onChange={(e) => setNewPath(e.target.value)} className="vf-input flex-1 px-3 py-1.5 font-mono" />
          <button type="button" onClick={() => void pick()} className="vf-btn-dark shrink-0 px-3 py-1.5">
            浏览
          </button>
        </div>
        {error && (
          <p className="rounded-lg px-3 py-2" style={{ background: 'var(--err-soft)', color: 'var(--err)' }}>
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={onClose} className="vf-btn-outline px-3.5 py-1.5">
            取消
          </button>
          <button type="button" onClick={() => void confirm()} className="vf-btn-primary px-4 py-1.5">
            确认重定位
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

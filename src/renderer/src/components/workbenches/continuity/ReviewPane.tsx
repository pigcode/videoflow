import { useState, useRef } from 'react';
import { AlertTriangle, Check, ChevronRight, LoaderCircle, ScanLine, RotateCcw, X } from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import {
  statusLabel,
  type ShotInputs,
  type ReviewState,
  type Decision,
  type CheckState,
} from '@shared/continuity';
import type { WatchRegion } from '@shared/staging';
import type { CanvasNode } from '@shared/studio-types';
import { captureForNode } from '@shared/continuity';
import { ModalShell } from '../../SeriesModals';

export function Status({ value, still = false }: { value?: CheckState; still?: boolean }) {
  if (!value) return null;
  const type =
    value === 'approved' || (value === 'clear' && !still)
      ? 'ok'
      : value === 'rejected'
        ? 'err'
        : value === 'missing'
          ? ''
          : 'warn';
  return (
    <span
      className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-[10px] font-medium"
      style={{
        color: type ? `var(--${type})` : 'var(--ink-secondary)',
        background: type ? `var(--${type}-soft)` : 'var(--bg-elevated)',
      }}
    >
      {still && value === 'clear' ? '抽检无疑点 · 待确认' : statusLabel[value]}
    </span>
  );
}

export function InputPreview({ inputs, seriesId }: { inputs: ShotInputs; seriesId: string }) {
  return (
    <details className="space-y-3 rounded-lg border border-[var(--line-subtle)] px-3 py-2">
      <summary className="cursor-pointer text-[11px] font-medium">
        核对生成输入 · {inputs.pictures.length} 图 / {inputs.voices.length} 声线
      </summary>
      <div className="grid grid-cols-3 gap-2">
        {inputs.pictures.map(({ path, name, slot }) => (
          <div className="space-y-1 text-center text-[10px]" key={slot}>
            <img
              className="h-[78px] w-full rounded-md bg-[var(--bg-canvas)] object-contain"
              alt={slot + ' · ' + name}
              src={createMediaUrl(seriesId, path)}
            />
            <p className="truncate font-mono">{slot}</p>
            <p className="truncate" title={path}>
              {name}
            </p>
          </div>
        ))}
      </div>
      {inputs.voices.map(({ path, name, slot }) => (
        <div key={slot} className="space-y-1">
          <p className="text-[11px]">
            {slot} · {name}
          </p>
          <audio controls preload="none" className="h-8 w-full" src={createMediaUrl(seriesId, path)} />
        </div>
      ))}
      <div className="max-h-52 overflow-y-auto whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-canvas)] p-2 text-[11px] leading-relaxed">
        {inputs.prompt}
      </div>
      <p className="text-[11px] text-[var(--ink-secondary)]">
        发送前核对图号和声线。可用的输入取决于所选模型和工作流。
      </p>
    </details>
  );
}

export function ReviewPane({
  state,
  video,
  busy,
  onScan,
  onDecide,
  onSeek,
  onTrim,
  onCanvas,
  notes,
  errors,
}: {
  state: ReviewState;
  video: boolean;
  busy: boolean;
  onScan: () => void;
  onDecide: (decision: Decision, reason: string) => void;
  onSeek: (sec: number) => void;
  onTrim: (sec: number) => void;
  onCanvas: () => void;
  notes: string[];
  errors: string[];
}) {
  const [reason, setReason] = useState('');
  const working = state.running || busy;
  const unavailable = state.status === 'missing';
  const scan = state.scan;
  const requireNote = !!notes.length || !!scan?.alerts.length || !scan;
  return (
    <section className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h4 className="font-medium">{video ? '版本检查' : '构图检查'}</h4>
        <Status value={state.status} still={!video} />
      </div>
      {errors.length > 0 && (
        <div
          role="status"
          className="space-y-1 rounded-lg bg-[var(--err-soft)] p-3 text-[11px] leading-relaxed text-[var(--err)]"
        >
          {errors.map((e, i) => (
            <p key={i}>{e}</p>
          ))}
        </div>
      )}
      {notes.map((text, i) => (
        <div
          key={i}
          className="rounded-lg bg-[var(--warn-soft)] p-2.5 text-[11px] leading-relaxed text-[var(--warn)]"
        >
          {text}
        </div>
      ))}
      <button
        type="button"
        className="vf-btn-dark w-full px-3 py-2"
        disabled={working || unavailable}
        onClick={onScan}
      >
        {working ? <LoaderCircle className="animate-spin" size={15} /> : <ScanLine size={15} />}
        {state.running ? '本机检查中…' : scan ? '重新抽检' : video ? '抽检视频与尾段' : '检查关键帧'}
      </button>
      {!!state.error && (
        <p role="alert" className="break-words text-[11px] text-[var(--err)]">
          {state.error}
        </p>
      )}
      {scan && (
        <div className="space-y-2">
          <p className="text-[11px] text-[var(--ink-secondary)]">{scan.summary}</p>
          {scan.alerts.map((alert, i) => (
            <button
              type="button"
              key={i}
              disabled={!video}
              className="block w-full rounded-lg border border-[var(--line-subtle)] bg-[var(--bg-canvas)] p-2.5 text-left text-[11px] leading-relaxed enabled:hover:border-[var(--brand-border)]"
              onClick={() => onSeek(alert.atSec)}
            >
              <span className="mb-1 flex items-center gap-1.5 font-mono text-[var(--warn)]">
                <AlertTriangle size={13} />
                {video ? `${alert.atSec.toFixed(2)} – ${alert.untilSec.toFixed(2)} s` : '画面疑点'}
                {video && <ChevronRight className="ml-auto" size={13} />}
              </span>
              {alert.message}
            </button>
          ))}
          {video && scan.suggestedEndSec != null && (
            <div className="space-y-2 rounded-lg bg-[var(--brand-soft)] p-3">
              <p className="text-[11px] leading-relaxed">
                尾段存在疑点。回看前面的动作，再决定是否缩短本镜。
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="vf-btn-outline px-2 py-1"
                  onClick={() => onSeek(scan.suggestedEndSec!)}
                >
                  查看 {scan.suggestedEndSec.toFixed(2)} s
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="vf-btn-dark px-2 py-1"
                  onClick={() => onTrim(scan.suggestedEndSec!)}
                >
                  <RotateCcw size={12} />
                  退回此处
                </button>
              </div>
            </div>
          )}
        </div>
      )}
      <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
        本地 CPU 抽检。脸部朝向仅辅助判断视线，手掌和遮挡可能漏检。请结合画面复核。
      </p>
      {!!state.note && (
        <p className="whitespace-pre-wrap break-words rounded-lg bg-[var(--bg-canvas)] p-2.5">
          上次意见 · {state.note}
        </p>
      )}
      {!unavailable && (
        <>
          <textarea
            rows={2}
            aria-label="复核意见"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={1000}
            placeholder={requireNote ? '有疑点或跳过抽检，确认时请说明原因' : '复核意见（可选）'}
            className="vf-textarea w-full resize-y px-3 py-2 text-[11px]"
          />
          <div className="flex gap-2">
            <button
              type="button"
              className="vf-btn-outline flex-1 px-2 py-2"
              disabled={working}
              onClick={() => onDecide('rejected', reason)}
            >
              <X size={14} />
              {video ? '标记重拍' : '退回修改'}
            </button>
            <button
              type="button"
              className="vf-btn-primary flex-1 px-2 py-2"
              disabled={working || !!errors.length || (requireNote && !reason.trim())}
              onClick={() => onDecide('approved', reason)}
            >
              <Check size={14} />
              {video ? '确认版本' : '确认关键帧'}
            </button>
          </div>
          {(state.status === 'approved' || state.status === 'rejected') && (
            <button type="button" className="vf-btn-dark w-full px-2 py-2" onClick={onCanvas}>
              {video && state.status === 'approved' ? '在画布查看' : '回到画布选中本镜'}{' '}
              <ChevronRight size={14} />
            </button>
          )}
        </>
      )}
    </section>
  );
}

export function StagePicker({
  seriesId,
  views,
  initial,
  current,
  onPick,
  onStage,
  onClose,
}: {
  seriesId: string;
  views: CanvasNode[];
  initial?: string;
  current?: CanvasNode;
  onPick: (n: CanvasNode, replace: boolean) => Promise<void>;
  onStage: () => void;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(initial ?? views[0]?.stage3d?.snapshotId);
  const view = picked ? views.find((n) => n.stage3d?.snapshotId === picked) : views[0];
  const [saving, setSaving] = useState(false);
  const save = async (replace: boolean) => {
    if (!view || saving) return;
    setSaving(true);
    try {
      await onPick(view, replace);
    } finally {
      setSaving(false);
    }
  };
  return (
    <ModalShell
      title="选择独立机位快照"
      subtitle="新建分镜会保留机位、站位、视线和道具状态。此处不提交生成任务。"
      maxWidthClass="max-w-3xl"
      onClose={onClose}
    >
      {picked && !view && (
        <p role="alert" className="mb-2 text-xs text-[var(--warn)]">
          所选快照不在当前画布，请重新选择。
        </p>
      )}
      <div className="grid grid-cols-3 gap-3 sm:grid-cols-4">
        {views.map((n) => {
          const shot = captureForNode(n)!;
          return (
            <button
              key={n.id}
              type="button"
              aria-pressed={view?.stage3d?.snapshotId === shot.id}
              onClick={() => setPicked(shot.id)}
              className="overflow-hidden rounded-xl border p-1.5 text-left"
              style={{
                borderColor: view?.stage3d?.snapshotId === shot.id ? 'var(--brand)' : 'var(--line-default)',
                background: view?.stage3d?.snapshotId === shot.id ? 'var(--brand-soft)' : 'var(--bg-canvas)',
              }}
            >
              <img
                className="h-40 w-full rounded-lg object-contain"
                alt={shot.label}
                src={createMediaUrl(seriesId, shot.assetRelPath)}
              />
              <div className="mt-2 truncate px-1 text-xs font-medium">{shot.view?.camera.name}</div>
              <div className="my-1 truncate px-1 text-[10px] text-[var(--ink-secondary)]">{shot.label}</div>
            </button>
          );
        })}
      </div>
      {!views.length && <p className="py-6 text-sm">请先在 3D 片场拍一张机位快照。</p>}
      <div className="mt-4 flex items-center justify-end gap-2 text-xs">
        <button type="button" onClick={onStage} className="vf-btn-ghost mr-auto px-2 py-2">
          去 3D 片场
        </button>
        {current && (
          <button
            type="button"
            disabled={saving || !view}
            className="vf-btn-outline max-w-60 px-3 py-2"
            title={current.title}
            onClick={() => void save(true)}
          >
            <span className="truncate">绑定到「{current.title}」</span>
          </button>
        )}
        <button
          type="button"
          disabled={saving || !view}
          className="vf-btn-primary px-3 py-2"
          onClick={() => void save(false)}
        >
          新建分镜
        </button>
      </div>
    </ModalShell>
  );
}

export function ReferenceImage({
  src,
  alt,
  regions,
  mark,
  onRegion,
}: {
  src: string;
  alt: string;
  regions?: WatchRegion[];
  mark?: WatchRegion['kind'];
  onRegion?: (r: WatchRegion) => void;
}) {
  const origin = useRef<{ x: number; y: number } | undefined>(undefined);
  const [box, setBox] = useState<WatchRegion>();
  const point = (ev: React.PointerEvent<HTMLDivElement>) => {
    const r = ev.currentTarget.getBoundingClientRect();
    const bound = (x: number) => Math.max(0, Math.min(1, x));
    return { x: bound((ev.clientX - r.left) / r.width), y: bound((ev.clientY - r.top) / r.height) };
  };
  return (
    <div
      className="relative flex min-h-0 max-w-full"
      style={{ cursor: mark ? 'crosshair' : undefined, touchAction: mark ? 'none' : undefined }}
      onPointerDown={(ev) => {
        if (!mark || ev.button !== 0) return;
        ev.currentTarget.setPointerCapture(ev.pointerId);
        origin.current = point(ev);
      }}
      onPointerMove={(ev) => {
        const a = origin.current;
        if (!a || !mark) return;
        const b = point(ev);
        setBox({
          kind: mark,
          label: (mark === 'prop' ? '道具' : '背景') + ' ' + ((regions?.length ?? 0) + 1),
          x: Math.min(a.x, b.x),
          y: Math.min(a.y, b.y),
          width: Math.abs(b.x - a.x),
          height: Math.abs(b.y - a.y),
        });
      }}
      onPointerCancel={() => {
        origin.current = undefined;
        setBox(undefined);
      }}
      onPointerUp={() => {
        if (box && box.width > 0.02 && box.height > 0.02) onRegion?.(box);
        origin.current = undefined;
        setBox(undefined);
      }}
    >
      <img
        src={src}
        alt={alt}
        draggable={false}
        style={{ maxHeight: '100cqh', maxWidth: '100cqw', width: 'auto', height: 'auto' }}
        className="block select-none rounded-lg"
      />
      {[...(regions ?? []), ...(box ? [box] : [])].map((region, i) => (
        <div
          key={i}
          className="pointer-events-none absolute border-2"
          style={{
            left: region.x * 100 + '%',
            top: region.y * 100 + '%',
            width: region.width * 100 + '%',
            height: region.height * 100 + '%',
            background: 'var(--brand-soft)',
            borderColor: region.kind === 'prop' ? 'var(--warn)' : 'var(--brand)',
          }}
        />
      ))}
    </div>
  );
}

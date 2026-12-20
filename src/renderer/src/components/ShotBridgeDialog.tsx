import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, Film, LoaderCircle } from 'lucide-react';
import {
  BRIDGE_FPS,
  BRIDGE_LENGTHS,
  DEFAULT_BRIDGE_PROMPT,
  type ShotBridgePreview,
} from '@shared/shot-bridge';
import type { CanvasDocument } from '@shared/studio-types';
import { ModalShell } from './SeriesModals';

export function ShotBridgeDialog({
  canvas,
  nodeId,
  onClose,
  onCreate,
}: {
  canvas: CanvasDocument;
  nodeId: string;
  onClose: () => void;
  onCreate: (preview: ShotBridgePreview) => Promise<void>;
}) {
  const [keepDuration, setKeepDuration] = useState(true);
  const [lengthFrames, setLengthFrames] = useState(39);
  const [prompt, setPrompt] = useState(DEFAULT_BRIDGE_PROMPT);
  const [result, setResult] = useState<{ key: string; preview?: ShotBridgePreview; error?: string }>();
  const [saving, setSaving] = useState(false);
  const { seriesId, episodeId, id: canvasId, revision: expectedRevision } = canvas;
  const key = JSON.stringify([
    seriesId,
    episodeId,
    canvasId,
    expectedRevision,
    nodeId,
    keepDuration,
    lengthFrames,
  ]);
  const current = result?.key === key ? result : null;
  const preview = current?.preview;
  useEffect(() => {
    let active = true;
    const timer = window.setTimeout(() => {
      void window.videoflow
        .previewShotBridge({
          seriesId,
          episodeId,
          canvasId,
          expectedRevision,
          nodeId,
          keepDuration,
          lengthFrames,
        })
        .then((value) => {
          if (active) setResult({ key, preview: value });
        })
        .catch((err) => {
          if (active) setResult({ key, error: String(err.message ?? err).replace(/^.*?Error: /, '') });
        });
    }, 110);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [seriesId, episodeId, canvasId, expectedRevision, nodeId, keepDuration, lengthFrames, key]);

  const create = async () => {
    if (!preview || !prompt.trim() || saving) return;
    setSaving(true);
    try {
      const ready = await window.videoflow.prepareShotBridge(
        {
          seriesId,
          episodeId,
          canvasId,
          expectedRevision,
          nodeId,
          keepDuration,
          lengthFrames,
        },
        prompt.trim(),
      );
      if (
        ready.first.assetPath !== preview.first.assetPath ||
        ready.last.assetPath !== preview.last.assetPath
      ) {
        throw new Error('衔接素材已变化，请重新预览');
      }
      await onCreate(ready);
    } catch (err) {
      setResult({ key, error: String(err instanceof Error ? err.message : err).replace(/^.*?Error: /, '') });
    } finally {
      setSaving(false);
    }
  };
  return createPortal(
    <ModalShell
      title="衔接到下一镜"
      subtitle="MiniMax H3 · 首尾帧生成 · 8 步"
      maxWidthClass="max-w-2xl"
      onClose={() => {
        if (!saving) onClose();
      }}
    >
      <div className="flex flex-col gap-4 text-xs" style={{ color: 'var(--ink-secondary)' }}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1 rounded-lg p-1" style={{ background: 'var(--bg-canvas)' }}>
            {[true, false].map((keep) => (
              <button
                key={String(keep)}
                type="button"
                aria-pressed={keepDuration === keep}
                className="rounded-md px-3 py-1.5 transition-colors"
                disabled={saving}
                onClick={() => setKeepDuration(keep)}
                style={{
                  background: keepDuration === keep ? 'var(--bg-elevated)' : 'transparent',
                  color: keepDuration === keep ? 'var(--ink-primary)' : 'var(--ink-muted)',
                }}
              >
                {keep ? '保持片长' : '插入镜头'}
              </button>
            ))}
          </div>
          <label className="flex items-center gap-2">
            衔接时长
            <select
              aria-label="衔接时长"
              className="vf-select vf-tabular w-auto px-2 py-1.5"
              disabled={saving}
              value={lengthFrames}
              onChange={(e) => setLengthFrames(Number(e.target.value))}
            >
              {BRIDGE_LENGTHS.map((n) => (
                <option key={n} value={n}>
                  {((n - 2) / BRIDGE_FPS).toFixed(2)} 秒
                </option>
              ))}
            </select>
          </label>
        </div>
        {preview ? (
          <div className="grid grid-cols-[1fr_auto_1fr] items-center gap-2">
            {[preview.first, preview.last].map((boundary, i) => (
              <div key={i} className={`min-w-0 row-start-1 ${i ? 'col-start-3' : 'col-start-1'}`}>
                <img
                  className="aspect-video w-full rounded-lg bg-black object-contain"
                  draggable={false}
                  src={boundary.previewUrl}
                  alt={i ? '下一镜首帧' : '当前镜尾帧'}
                />
                <div className="mt-2 flex items-center gap-2 text-[11px]">
                  <span className="shrink-0 font-medium" style={{ color: 'var(--ink-primary)' }}>
                    {i ? '下一镜首帧' : '当前镜尾帧'}
                  </span>
                  <span className="truncate" title={boundary.title} style={{ color: 'var(--ink-muted)' }}>
                    {boundary.title}
                  </span>
                </div>
              </div>
            ))}
            <ArrowRight aria-hidden className="col-start-2 row-start-1 mb-6 h-4 w-4" />
          </div>
        ) : (
          <div
            role="status"
            className="flex min-h-40 items-center justify-center gap-2 rounded-lg px-4 text-center"
            style={{ background: 'var(--bg-canvas)' }}
          >
            {current?.error ?? (
              <>
                <LoaderCircle className="h-4 w-4 animate-spin" />
                正在读取两个镜头的剪辑点…
              </>
            )}
          </div>
        )}
        {preview && (
          <p className="vf-tabular text-[11px] leading-relaxed" style={{ color: 'var(--ink-muted)' }}>
            {keepDuration
              ? `前镜收短 ${Number(preview.first.cutSec.toFixed(3))} 秒，后镜从入点裁去 ${Number(preview.last.cutSec.toFixed(3))} 秒，总片长不变。`
              : `保留两个镜头的完整剪辑，成片延长 ${preview.addedSec.toFixed(2)} 秒。`}
            {preview.replacesTransition ? '原转场将被替换。' : ''}自动去掉重复的首尾两帧。
          </p>
        )}
        <label className="flex flex-col gap-2" style={{ color: 'var(--ink-primary)' }}>
          运动与声音
          <textarea
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            disabled={saving}
            rows={3}
            className="vf-input resize-y px-3 py-2 text-xs leading-relaxed"
            placeholder="描述主体如何移动、相机跟随的方向和环境声"
          />
        </label>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            仅添加到画布。点击生成后才会使用算力。
          </span>
          <div className="flex items-center gap-2">
            <button type="button" className="vf-btn-ghost px-3 py-2" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button
              type="button"
              className="vf-btn-primary px-3.5 py-2"
              disabled={!preview || !prompt.trim() || saving}
              onClick={() => void create()}
            >
              <Film className="h-3.5 w-3.5" />
              添加衔接镜头
            </button>
          </div>
        </div>
      </div>
    </ModalShell>,
    document.body,
  );
}

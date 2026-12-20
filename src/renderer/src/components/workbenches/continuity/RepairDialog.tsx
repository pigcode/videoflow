import { useRef, useState } from 'react';
import { FileVideo, Play, Pause, Scissors } from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import type { PictureRepair } from '@shared/continuity';
import type { ShotSpan } from '@shared/timeline';
import { ModalShell } from '../../SeriesModals';

const round = (n: number) => Number(n.toFixed(3));
export function RepairDialog({
  seriesId,
  shot,
  otherShots,
  start,
  onImport,
  onSave,
  onClose,
}: {
  seriesId: string;
  shot: ShotSpan;
  otherShots: ShotSpan[];
  start: number;
  onImport: () => Promise<string | null>;
  onSave: (patch: PictureRepair) => Promise<void>;
  onClose: () => void;
}) {
  const { trimStartSec, trimEndSec } = shot.edits;
  const base = shot.videoRel!;
  const [external, setExternal] = useState('');
  const [sourcePath, setPath] = useState(base);
  const [startSec, setStart] = useState(round(Math.min(trimEndSec - 0.2, Math.max(trimStartSec, start))));
  const [endSec, setEnd] = useState(round(trimEndSec));
  const [sourceIn, setIn] = useState(startSec);
  const [zoom, setZoom] = useState(1);
  const [panX, setX] = useState(0.5),
    [panY, setY] = useState(0.5);
  const [duration, setDuration] = useState(0);
  const [cursor, setCursor] = useState(startSec);
  const [working, setWorking] = useState(false),
    [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const original = useRef<HTMLVideoElement>(null),
    insert = useRef<HTMLVideoElement>(null);
  const choices = new Map<string, string>([[base, '本镜重新构图']]);
  for (const s of otherShots)
    if (s.videoRel && !choices.has(s.videoRel)) choices.set(s.videoRel, s.node.title);
  if (external) choices.set(external, external.split('/').at(-1) ?? '补拍素材');
  const sourceTime = cursor - startSec + sourceIn;
  const stop = () => {
    insert.current?.pause();
    original.current?.pause();
    setPlaying(false);
  };
  const seek = (t: number, inPoint = sourceIn, begin = startSec) => {
    stop();
    setCursor(t);
    if (original.current) original.current.currentTime = Math.max(0, t);
    if (insert.current) insert.current.currentTime = Math.max(0, inPoint + t - begin);
  };
  function changePath(path: string) {
    stop();
    setDuration(0);
    setPath(path);
    setIn(path === base ? startSec : 0);
    setZoom(1);
    setX(0.5);
    setY(0.5);
    seek(startSec, path === base ? startSec : 0);
  }
  const failure = (err: unknown) =>
    setError((err instanceof Error ? err.message : String(err)).replace(/^.*?Error: /, ''));
  async function load() {
    stop();
    setError('');
    try {
      const path = await onImport();
      if (path) {
        setExternal(path);
        changePath(path);
      }
    } catch (err) {
      failure(err);
    }
  }
  const problem =
    endSec <= startSec || startSec < trimStartSec - 0.001 || endSec > trimEndSec + 0.001
      ? '请在当前剪辑范围内选择有效区间'
      : sourceIn < 0 || (duration && sourceIn + endSec - startSec > duration + 0.5 / shot.fps)
        ? '补拍素材时长不足，请调整入点或结束时间'
        : sourcePath === base && zoom === 1 && Math.abs(sourceIn - startSec) < 0.5 / shot.fps
          ? '请选择其他视频，或放大画面切到另一位角色'
          : '';
  async function apply() {
    stop();
    setWorking(true);
    setError('');
    try {
      await onSave({ startSec, endSec, sourceIn, sourcePath, zoom, panX, panY });
    } catch (err) {
      failure(err);
      setWorking(false);
    }
  }
  function togglePlay() {
    if (playing) {
      stop();
      return;
    }
    seek(startSec);
    setPlaying(true);
    void Promise.all([original.current?.play(), insert.current?.play()]).catch((err) => {
      stop();
      failure(err);
    });
  }
  function numberField(label: string, value: number, onValue: (v: number) => void) {
    return (
      <label className="block min-w-0 space-y-1.5 text-[11px] text-[var(--ink-secondary)]">
        <span>{label}</span>
        <input
          type="number"
          aria-label={label}
          className="vf-input w-full px-2 py-1.5 font-mono text-xs"
          step=".001"
          min="0"
          value={value}
          onChange={(e) => {
            if (Number.isFinite(e.target.valueAsNumber)) onValue(e.target.valueAsNumber);
          }}
        />
      </label>
    );
  }
  function slider(label: string, value: number, max: number, min: number, change: (v: number) => void) {
    return (
      <label className="flex items-center gap-2 text-[11px]">
        <span>{label}</span>
        <input
          className="min-w-0 flex-1"
          aria-label={label}
          type="range"
          step=".01"
          min={min}
          max={max}
          value={value}
          onChange={(ev) => change(ev.target.valueAsNumber)}
        />
        <span className="w-10 text-right font-mono">{value.toFixed(2)}</span>
      </label>
    );
  }
  const aspect = (shot.node.video?.width ?? 720) / (shot.node.video?.height ?? 1280);
  const viewport = {
    aspectRatio: String(aspect),
    height: 'min(49vh,360px,' + 202 / Math.max(0.5, aspect) + 'px)',
  };
  return (
    <ModalShell
      title="保留原声换画面"
      maxWidthClass="max-w-4xl"
      onClose={() => {
        if (!working) onClose();
      }}
      subtitle="用反应镜头、手部特写或另一版素材盖住问题片段。原片保留，另存一版。"
    >
      <div className="flex flex-wrap gap-5 text-xs">
        <div className="min-w-[300px] flex-[1.5] space-y-3">
          <div className="flex justify-center gap-3 rounded-xl bg-[var(--bg-canvas)] p-3">
            <div className="min-w-0 flex-1 space-y-2 text-center">
              <span>原画面 · 保留声音</span>
              <div
                className="mx-auto flex max-w-full items-center overflow-hidden rounded-lg"
                style={viewport}
              >
                <video
                  ref={original}
                  className="h-full w-full object-contain"
                  playsInline
                  src={createMediaUrl(seriesId, base)}
                  onLoadedMetadata={(e) => {
                    e.currentTarget.currentTime = cursor;
                  }}
                  onEnded={stop}
                  onTimeUpdate={(e) => {
                    const v = e.currentTarget;
                    if (!playing || v.paused) return;
                    setCursor(v.currentTime);
                    if (v.currentTime >= endSec) {
                      seek(endSec);
                      return;
                    }
                    const other = insert.current;
                    const desired = sourceIn + v.currentTime - startSec;
                    if (other && !other.seeking && Math.abs(other.currentTime - desired) > 0.12)
                      other.currentTime = desired;
                  }}
                />
              </div>
            </div>
            <div className="min-w-0 flex-1 space-y-2 text-center">
              <span>替换预览 · 静音</span>
              <div className="mx-auto max-w-full overflow-hidden rounded-lg" style={viewport}>
                <video
                  ref={insert}
                  muted
                  playsInline
                  className="h-full w-full object-cover"
                  key={sourcePath}
                  src={createMediaUrl(seriesId, sourcePath)}
                  style={{
                    transform: 'scale(' + zoom + ')',
                    transformOrigin: panX * 100 + '% ' + panY * 100 + '%',
                  }}
                  onLoadedMetadata={(e) => {
                    setDuration(e.currentTarget.duration);
                    e.currentTarget.currentTime = Math.max(0, sourceTime);
                  }}
                  onError={() => setError('无法预览该视频，请换用可解码的素材')}
                />
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              className="vf-btn-dark px-2 py-1.5"
              onClick={togglePlay}
              disabled={endSec <= startSec || working}
            >
              {playing ? <Pause size={14} /> : <Play size={14} />}对照播放
            </button>
            <input
              className="min-w-0 flex-1"
              aria-label="对照进度"
              type="range"
              min={startSec}
              max={Math.max(startSec, endSec)}
              step={1 / shot.fps}
              value={cursor}
              onChange={(e) => seek(e.target.valueAsNumber)}
            />
            <span className="font-mono">{cursor.toFixed(2)} s</span>
          </div>
          <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
            按原片秒数选择区间。只替换画面，已烧录在画面上的字幕也会被替换。原有时间线字幕和镜头时长保留。
          </p>
        </div>
        <div className="min-w-[278px] flex-1 space-y-3">
          <div className="flex items-center gap-2">
            <select
              aria-label="补画面素材"
              className="vf-select min-w-0 flex-1 px-2 py-2"
              value={sourcePath}
              onChange={(e) => changePath(e.target.value)}
            >
              {[...choices].map(([path, name]) => (
                <option value={path} key={path}>
                  {name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="vf-btn-outline px-2 py-2"
              onClick={() => void load()}
              disabled={working}
            >
              <FileVideo size={14} />
              导入补拍
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {numberField('替换开始', startSec, (v) => {
              const s = sourcePath === base && sourceIn === startSec ? v : sourceIn;
              setStart(v);
              setIn(s);
              seek(v, s, v);
            })}
            {numberField('替换结束', endSec, (v) => {
              setEnd(v);
              seek(startSec);
            })}
            {numberField('素材入点', sourceIn, (v) => {
              setIn(v);
              seek(startSec, v);
            })}
          </div>
          <p className="text-[11px] text-[var(--ink-secondary)]">
            替换 {Math.max(0, endSec - startSec).toFixed(2)} s · 素材可用{' '}
            {Math.max(0, duration - sourceIn).toFixed(2)} s
          </p>
          {slider('放大', zoom, 3, 1, setZoom)}
          {zoom > 1 && (
            <>
              {slider('左右', panX, 1, 0, setX)}
              {slider('上下', panY, 1, 0, setY)}
            </>
          )}
          {(error || problem) && (
            <p role="alert" className="break-words text-[11px] leading-relaxed text-[var(--warn)]">
              {error || problem}
            </p>
          )}
          <button
            type="button"
            className="vf-btn-primary w-full px-3 py-2"
            disabled={working || !!problem || !duration}
            onClick={() => void apply()}
          >
            <Scissors size={14} />
            {working ? '正在本机合成…' : '另存为新版本'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}

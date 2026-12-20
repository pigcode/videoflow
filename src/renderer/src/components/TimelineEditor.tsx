import { editCanvas, waitForCanvasEdits } from '../canvas-edits';
import { ShotBridgeDialog } from './ShotBridgeDialog';
import { storyboardOrder } from '@shared/storyboard';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Film,
  Blend,
  FolderOpen,
  Grid2x2,
  Maximize2,
  Music,
  Pause,
  Play,
  Plus,
  Scissors,
  SkipBack,
  SkipForward,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { createMediaUrl, uuidv7 } from '@shared/ids';
import type {
  CanvasDocument,
  CanvasNode,
  EpisodeRecord,
  SeriesDetail,
  ShotMeta,
  SubtitleCue,
  SubtitleMode,
  TimelineClipEdits,
  TimelineColorFilterPreset,
  TimelineTransitionPreset,
} from '@shared/studio-types';

import {
  clampClipEdits, clampVolume, computeEffectiveClipDuration, splitClipEdits, timelineSpans, trimVideoPatch, round2,
  MIN_EFFECTIVE_DUR_SEC, MIN_SPLIT_SOURCE_SPAN, dialogueTiming,
  COLOR_FILTER_OPTIONS, SPEED_PRESETS, TRANSITION_OPTIONS, TRANSITION_DURATION_OPTIONS,
  type ShotSpan,
} from '@shared/timeline';

export {
  clampClipEdits, clampVolume, computeEffectiveClipDuration, splitClipEdits,
  COLOR_FILTER_OPTIONS, SPEED_PRESETS, TRANSITION_OPTIONS, TRANSITION_DURATION_OPTIONS,
} from '@shared/timeline';

export function getPreviewCssFilter(preset?: TimelineColorFilterPreset): string {
  switch (preset) {
    case 'warm':
      return 'sepia(0.22) saturate(1.18) brightness(1.03)';
    case 'cool':
      return 'hue-rotate(12deg) saturate(1.08) contrast(1.02)';
    case 'bw':
      return 'grayscale(1) contrast(1.12)';
    case 'cinematic':
      return 'contrast(1.14) saturate(0.88) brightness(0.97)';
    case 'none':
    default:
      return 'none';
  }
}

function ensureShotMeta(node: CanvasNode, index: number): ShotMeta {
  return {
    shotIndex: index + 1,
    sceneLabel: '',
    dialogue: '',
    subtitles: [],
    titleCard: null,
    approvedTakeId: null,
    audioDuckBgm: true,
    ...(node.shotMeta ?? {}),
  };
}

function fmtClock(sec: number): string {
  const s = Math.max(0, sec);
  const mins = Math.floor(s / 60);
  const rem = s - mins * 60;
  return `${String(mins).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

function formatFilterLabel(preset: TimelineColorFilterPreset): string {
  return COLOR_FILTER_OPTIONS.find((o) => o.value === preset)?.label ?? '无';
}

function formatTransitionLabel(preset: TimelineTransitionPreset): string {
  return TRANSITION_OPTIONS.find((o) => o.value === preset)?.label ?? '无';
}

function PlaybackLayer({ src, time, playing, volume, rate = 1, video = false, loop = false }: {
  src: string; time: number; playing: boolean; volume: number; rate?: number; video?: boolean; loop?: boolean;
}) {
  const player = useRef<HTMLMediaElement | null>(null);
  useEffect(() => {
    const media = player.current;
    if (!media) return;
    const sync = () => {
      media.playbackRate = rate;
      media.volume = clampVolume(volume);
      const target = loop && media.duration > 0 ? time % media.duration : time;
      if (!loop && target >= media.duration) {
        media.pause();
        return;
      }
      // A preloaded clip may be a few milliseconds behind the first playback tick.
      // Seeking again here would discard its already decoded first frame.
      const tolerance = !playing ? 0.002 : media.paused ? 0.04 : 0.085;
      if (Math.abs(media.currentTime - target) > tolerance) {
        media.currentTime = Math.max(0, target);
      }
      if (playing && media.paused) void media.play().catch(() => {});
      if (!playing && !media.paused) media.pause();
    };
    if (media.readyState >= 1) sync();
    else media.addEventListener('loadedmetadata', sync, { once: true });
    return () => media.removeEventListener('loadedmetadata', sync);
  }, [src, time, rate, volume, playing, loop]);
  const bind = (el: HTMLMediaElement | null) => { player.current = el; };
  return video
    ? <video ref={bind} src={src} playsInline preload="auto" className="h-full w-full bg-black object-contain" />
    : <audio ref={bind} src={src} loop={loop} preload="auto" />;
}

export function TimelineEditor({
  detail,
  episode,
  canvas,
  selectedNodeId,
  mediaProgress,
  layoutMode = 'expanded',
  onToggleExpand,
  onClose,
  onSelectNode,
  onInspectNode,
  onCanvasUpdated,
  onEpisodeUpdated,
  onNotify,
}: {
  detail: SeriesDetail;
  episode: EpisodeRecord;
  canvas: CanvasDocument;
  selectedNodeId: string | null;
  mediaProgress: { percent: number; stage: string } | null;
  layoutMode?: 'docked' | 'expanded';
  onToggleExpand?: () => void;
  onClose?: () => void;
  onSelectNode: (id: string | null) => void;
  onInspectNode: (id: string) => void;
  onCanvasUpdated: (ep: EpisodeRecord, c: CanvasDocument) => void;
  onEpisodeUpdated: (ep: EpisodeRecord) => void;
  onNotify: (msg: string) => void;
}) {
  const seriesId = detail.series.id;
  const dialogue = canvas.dialoguePath;

  const spans = useMemo(() => timelineSpans(episode, canvas), [canvas, episode.storyboardOrder, episode.master.fps]);
  const exportsForCanvas = useMemo(() => episode.exports.filter(
    e => (e.canvasId ?? 'main') === canvas.id,
  ), [episode.exports, canvas.id]);

  const [voiceProbe, setVoiceProbe] = useState<{path:string;seconds:number}>();
  useEffect(() => {
    let active = true;
    if (dialogue) {
      window.videoflow.probeMedia(seriesId, dialogue).then((m) => {
        if (active) setVoiceProbe({ path: dialogue, seconds: m.durationSec ?? 0 });
      }).catch(() => { if (active) setVoiceProbe(undefined); });
    }
    return () => { active = false; };
  }, [seriesId, dialogue]);
  const videoDuration = spans.at(-1)?.endSec ?? 0;
  const dialogueDuration = voiceProbe && voiceProbe.path === dialogue ? voiceProbe.seconds : 0;
  const totalDurSec = videoDuration || dialogueDuration;
  const audioAdjustment = dialogueTiming(videoDuration, dialogueDuration, episode.master.fps);
  const masterSizes = [
    { width: detail.series.defaults.width, height: detail.series.defaults.height, name: '系列默认' },
    { width: 1080, height: 1920, name: '竖屏' },
    { width: 1920, height: 1080, name: '横屏' },
    { width: 1080, height: 1080, name: '方形' },
    { width: episode.master.width, height: episode.master.height, name: '当前' },
  ].filter((s,i,a) => a.findIndex(other => other.width === s.width && other.height === s.height) === i);

  const [playheadSec, setPlayheadSec] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [bridgeFrom, setBridgeFrom] = useState<string | null>(null);
  useEffect(() => {
    if (bridgeFrom && bridgeFrom !== selectedNodeId) setBridgeFrom(null);
  }, [bridgeFrom, selectedNodeId]);
  const [previewMode, setPreviewMode] = useState<'live' | 'master'>('live');
  const [railTab, setRailTab] = useState<'export' | 'selected'>('export');
  const [pxPerSec, setPxPerSec] = useState(72);
  const [selectedCueRef, setSelectedCueRef] = useState<{ nodeId: string; cueId: string } | null>(null);
  const [dragShotId, setDragShotId] = useState<string | null>(null);
  const [busyExport, setBusyExport] = useState<string | null>(null);
  const subtitleMode = episode.master.subtitleMode;
  const [bgmVolume, setBgmVolume] = useState<number>(() => clampVolume(episode.master.bgmVolume, 0.35));
  const [sfxVolume, setSfxVolume] = useState<number>(() =>
    clampVolume(episode.master.sfxVolume ?? 0.8, 0.8),
  );
  const [qcPreviewRel, setQcPreviewRel] = useState<string | null>(null);

  const tracksScrollRef = useRef<HTMLDivElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const lastTickRef = useRef<number>(0);

  useEffect(() => {
    setBgmVolume(clampVolume(episode.master.bgmVolume, 0.35));
  }, [episode.id, episode.master.bgmVolume]);
  useEffect(() => {
    setSfxVolume(clampVolume(episode.master.sfxVolume ?? 0.8, 0.8));
  }, [episode.id, episode.master.sfxVolume]);

  useEffect(() => {
    setPlayheadSec((prev) => Math.min(prev, totalDurSec));
  }, [totalDurSec]);

  useEffect(() => {
    if (!playing || previewMode !== 'live') {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      return;
    }
    lastTickRef.current = performance.now();
    const step = (now: number) => {
      // requestAnimationFrame can timestamp the first tick before the start click.
      const dt = Math.max(0, now - lastTickRef.current) / 1000;
      lastTickRef.current = Math.max(now, lastTickRef.current);
      setPlayheadSec((prev) => {
        const next = prev + dt;
        if (next >= totalDurSec) {
          setPlaying(false);
          return totalDurSec;
        }
        return next;
      });
      rafRef.current = requestAnimationFrame(step);
    };
    rafRef.current = requestAnimationFrame(step);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    };
  }, [playing, previewMode, totalDurSec]);

  const togglePlayback = useCallback(() => {
    if (!spans.length) return;
    setPlayheadSec(prev => prev >= totalDurSec ? 0 : prev);
    setPlaying(p => !p);
  }, [spans.length, totalDurSec]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Space' || bridgeFrom) return;
      const el = document.activeElement as HTMLElement | null;
      const tag = el?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || el?.isContentEditable) return;
      e.preventDefault();
      if (previewMode === 'live') togglePlayback();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previewMode, togglePlayback, bridgeFrom]);

  const activeSpan = useMemo(() => {
    if (spans.length === 0) return null;
    return (
      spans.find((s) => playheadSec >= s.startSec && playheadSec < s.endSec) ??
      spans[spans.length - 1]
    );
  }, [spans, playheadSec]);

  const localSec = activeSpan ? Math.max(0, playheadSec - activeSpan.startSec) : 0;

  const incoming = activeSpan && spans[activeSpan.index + 1];
  const blend = incoming && incoming.overlapSec > 0 && playheadSec >= incoming.startSec
    ? Math.min(1, (playheadSec - incoming.startSec) / incoming.overlapSec)
    : 0;
  // Keep the incoming element mounted at its in point. Reusing its key avoids a black
  // frame and a cold audio decoder when the playhead crosses a cut.
  const layers = activeSpan ? [activeSpan, ...(incoming ? [incoming] : [])] : [];
  const liveLayers = layers.map((span, index) => {
    const wipe = index === 1 && activeSpan?.edits.transition === 'wipeleft';
    const waiting = index === 1 && playheadSec < span.startSec;
    const gain = index === 0 ? Math.cos(blend * Math.PI / 2) : Math.sin(blend * Math.PI / 2);
    const offset = Math.max(0, Math.min(playheadSec - span.startSec, span.durSec - 1 / episode.master.fps));
    return (
      <div key={span.node.id} className="absolute inset-0 bg-black"
        style={{
          filter: getPreviewCssFilter(span.edits.colorFilter),
          opacity: index === 1 && !wipe ? blend : 1,
          clipPath: wipe ? `inset(0 0 0 ${(1 - blend) * 100}%)` : undefined,
        }}>
        {span.videoRel ? (
          <PlaybackLayer src={createMediaUrl(seriesId, span.videoRel)} video
            time={span.edits.trimStartSec + offset * span.edits.speed}
            rate={span.edits.speed} playing={playing && !waiting}
            volume={dialogue || span.node.video?.nativeAudio === false ? 0 : gain} />
        ) : span.posterRel ? (
          <img src={createMediaUrl(seriesId, span.posterRel)} alt={span.node.title}
            className="h-full w-full object-contain" />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-xs text-[var(--ink-muted)]">
            <Film className="h-7 w-7 opacity-40" />
            <span>#{String(span.index + 1).padStart(2, '0')} {span.node.title}</span>
          </div>
        )}
      </div>
    );
  });

  const activeCue: SubtitleCue | null = useMemo(() => {
    if (!activeSpan) return null;
    return (
      activeSpan.node.shotMeta?.subtitles.find((c) => localSec >= c.startSec && localSec < c.endSec) ??
      null
    );
  }, [activeSpan, localSec]);

  const activeCard = useMemo(() => {
    const tc = activeSpan?.node.shotMeta?.titleCard;
    if (!tc || !tc.text.trim()) return null;
    return localSec >= tc.startSec && localSec <= tc.endSec ? tc : null;
  }, [activeSpan, localSec]);

  const mutate = useCallback(
    async (ops: Parameters<typeof window.videoflow.mutateCanvas>[3]) => {
      try {
        const res = await editCanvas(canvas, ops);
        onCanvasUpdated(res.episode, res.canvas);
        return res;
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err));
        return null;
      }
    },
    [seriesId, episode.id, canvas.id, canvas.revision, onCanvasUpdated, onNotify],
  );

  const explicitSelectedSpan = useMemo(() => {
    if (!selectedNodeId) return null;
    return spans.find((s) => s.node.id === selectedNodeId) ?? null;
  }, [spans, selectedNodeId]);

  const selectedSpan = explicitSelectedSpan ?? activeSpan;

  const selectedCueObj = useMemo(() => {
    if (!selectedCueRef) return null;
    const idx = spans.findIndex((s) => s.node.id === selectedCueRef.nodeId);
    const n = idx >= 0 ? spans[idx].node : canvas.nodes.find((x) => x.id === selectedCueRef.nodeId);
    const cue = n?.shotMeta?.subtitles.find((c) => c.id === selectedCueRef.cueId);
    return n && cue ? { node: n, cue, index: Math.max(0, idx) } : null;
  }, [selectedCueRef, spans, canvas.nodes]);

  const latestMaster = exportsForCanvas.find(e => e.kind === 'master' || e.kind === 'animatic');
  const latestQc = exportsForCanvas.find(e => e.kind === 'qc_sheet');

  const updateClipEdits = useCallback(
    (span: ShotSpan, patch: Partial<TimelineClipEdits>) => {
      const next = clampClipEdits({ ...span.edits, ...patch }, span.rawDurSec);
      const nextMeta: ShotMeta = {
        ...ensureShotMeta(span.node, span.index),
        trimStartSec: next.trimStartSec,
        trimEndSec: next.trimEndSec,
        speed: next.speed,
        transition: next.transition,
        transitionDurationSec: next.transitionDurationSec,
        colorFilter: next.colorFilter,
      };
      const nodePatch = { ...trimVideoPatch(span, next.trimStartSec), shotMeta: nextMeta };
      void mutate([{ type: 'updateNode', nodeId: span.node.id, patch: nodePatch }]);
    },
    [mutate],
  );

  const splitSelectedClip = useCallback(
    async (span: ShotSpan) => {
      const offset =
        playheadSec > span.startSec + 0.15 && playheadSec < span.endSec - 0.15
          ? playheadSec - span.startSec
          : undefined;
      const split = splitClipEdits(span.rawDurSec, span.edits, offset);
      if (!split) {
        onNotify('镜头时长过短，无法继续分割');
        return;
      }

      const leftDur = computeEffectiveClipDuration(span.rawDurSec, split.left, episode.master.fps);
      const baseMeta = ensureShotMeta(span.node, span.index);
      const leftSubs: SubtitleCue[] = [];
      const rightSubs: SubtitleCue[] = [];
      for (const cue of baseMeta.subtitles) {
        if (cue.startSec < leftDur - 0.05) {
          const clippedEnd = round2(Math.min(cue.endSec, leftDur));
          if (clippedEnd - cue.startSec >= 0.05) {
            leftSubs.push({ ...cue, endSec: clippedEnd });
          }
        }
        if (cue.endSec > leftDur + 0.05) {
          const shiftedStart = round2(Math.max(0, cue.startSec - leftDur));
          const shiftedEnd = round2(cue.endSec - leftDur);
          if (shiftedEnd - shiftedStart >= 0.05) {
            rightSubs.push({
              ...cue,
              id: uuidv7().slice(-6),
              startSec: shiftedStart,
              endSec: shiftedEnd,
            });
          }
        }
      }

      const clonedTakes = span.node.takes.map((t) => ({
        ...t,
        outputAssets: [...t.outputAssets],
        tags: [...t.tags],
      }));
      const rightNodeId = `node-${uuidv7().slice(-8)}`;
      const res = await mutate([
        {
          type: 'updateNode',
          nodeId: span.node.id,
          patch: {
            shotMeta: {
              ...baseMeta,
              ...split.left,
              subtitles: leftSubs,
              titleCard: baseMeta.titleCard && baseMeta.titleCard.startSec < leftDur
                ? {...baseMeta.titleCard, endSec: Math.min(leftDur, baseMeta.titleCard.endSec)} : null,
            },
            ...trimVideoPatch(span, split.left.trimStartSec),
          },
        },
        {
          type: 'addNode',
          afterNodeId: span.node.id,
          node: {
            id: rightNodeId,
            kind: 'Video',
            title: `${span.node.title} (2)`,
            position: { x: span.node.position.x + 340, y: span.node.position.y },
            prompt: span.node.prompt,
            entityIds: span.node.entityIds ? [...span.node.entityIds] : [],
            consistencyLock: span.node.consistencyLock
              ? { ...span.node.consistencyLock, entityIds: [...span.node.consistencyLock.entityIds] }
              : null,
            groupId: span.node.groupId ?? null,
            stylePresets: span.node.stylePresets ? { ...span.node.stylePresets } : null,
            video: span.node.video
              ? {
                  ...(trimVideoPatch(span, split.right.trimStartSec).video ?? span.node.video),
                  refImages: [...span.node.video.refImages],
                  refAudios: [...span.node.video.refAudios],
                  trimStartSec: split.right.trimStartSec,
                }
              : null,
            shotMeta: {
              ...baseMeta,
              ...split.right,
              subtitles: rightSubs,
              titleCard: baseMeta.titleCard && baseMeta.titleCard.endSec > leftDur ? {
                ...baseMeta.titleCard, startSec: Math.max(0, baseMeta.titleCard.startSec - leftDur),
                endSec: baseMeta.titleCard.endSec - leftDur,
              } : null,
            },
            outputPath: span.node.outputPath,
            takes: clonedTakes,
            selectedTakeId: span.node.selectedTakeId ?? null,
          },
        },
        ...canvas.edges
          .filter(e => e.toNodeId === span.node.id ||
            (e.fromNodeId === span.node.id && canvas.nodes.find(n => n.id === e.toNodeId)?.kind === 'Editor'))
          .map(e => ({
            type: 'addEdge' as const,
            edge: { ...e, id: uuidv7(),
              fromNodeId: e.fromNodeId === span.node.id ? rightNodeId : e.fromNodeId,
              toNodeId: e.toNodeId === span.node.id ? rightNodeId : e.toNodeId },
          })),
      ]);
      if (res) {
        onSelectNode(rightNodeId);
        onNotify('已分割为两段连续镜头');
      }
    },
    [canvas, mutate, onNotify, onSelectNode, playheadSec, episode.master.fps],
  );

  const startScrubRuler = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = e.currentTarget;
    const updateFromClientX = (clientX: number) => {
      const rect = el.getBoundingClientRect();
      const x = Math.max(0, clientX - rect.left);
      setPlayheadSec(Math.min(totalDurSec, x / pxPerSec));
    };
    setPlaying(false);
    updateFromClientX(e.clientX);
    const onMove = (ev: MouseEvent) => updateFromClientX(ev.clientX);
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startTrimRight = (e: React.MouseEvent, span: ShotSpan) => {
    e.stopPropagation();
    const startX = e.clientX;
    const initDur = span.durSec;
    let finalDur = initDur;
    const onMove = (ev: MouseEvent) => {
      finalDur = Math.max(MIN_EFFECTIVE_DUR_SEC, initDur + (ev.clientX - startX) / pxPerSec);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (Math.abs(finalDur - initDur) < 0.05 || !span.node.video) return;
      const targetSourceEnd = round2(span.edits.trimStartSec + finalDur * span.edits.speed);
      const hasExplicitTrimEnd = span.node.shotMeta?.trimEndSec !== undefined;
      if (hasExplicitTrimEnd && targetSourceEnd <= span.rawDurSec) {
        updateClipEdits(span, { trimEndSec: targetSourceEnd });
        return;
      }
      const nextRawDur = Math.max(0.5, targetSourceEnd);
      const lengthFrames = Math.max(12, Math.round(nextRawDur * span.fps));
      const patch: Partial<CanvasNode> = {
        video: { ...span.node.video, lengthFrames },
      };
      if (hasExplicitTrimEnd) {
        patch.shotMeta = {
          ...ensureShotMeta(span.node, span.index),
          trimEndSec: nextRawDur,
        };
      }
      void mutate([{ type: 'updateNode', nodeId: span.node.id, patch }]);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const startMoveCue = (
    e: React.MouseEvent,
    span: ShotSpan,
    cue: SubtitleCue,
    mode: 'move' | 'resize',
  ) => {
    e.stopPropagation();
    setSelectedCueRef({ nodeId: span.node.id, cueId: cue.id });
    onSelectNode(span.node.id);
    setRailTab('selected');
    const startX = e.clientX;
    const initStart = cue.startSec;
    const initEnd = cue.endSec;
    const dur = Math.max(0.2, initEnd - initStart);
    let nextStart = initStart;
    let nextEnd = initEnd;
    const onMove = (ev: MouseEvent) => {
      const ds = (ev.clientX - startX) / pxPerSec;
      if (mode === 'move') {
        nextStart = Math.max(0, Math.min(span.durSec - dur, initStart + ds));
        nextEnd = nextStart + dur;
      } else {
        nextEnd = Math.max(initStart + 0.3, Math.min(span.durSec, initEnd + ds));
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (Math.abs(nextStart - initStart) < 0.04 && Math.abs(nextEnd - initEnd) < 0.04) return;
      const baseMeta = ensureShotMeta(span.node, span.index);
      const nextSubs = baseMeta.subtitles.map((c) =>
        c.id === cue.id
          ? { ...c, startSec: round2(nextStart), endSec: round2(nextEnd) }
          : c,
      );
      void mutate([
        {
          type: 'updateNode',
          nodeId: span.node.id,
          patch: { shotMeta: { ...baseMeta, subtitles: nextSubs } },
        },
      ]);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleDropShotReorder = (targetNodeId: string) => {
    if (!dragShotId || dragShotId === targetNodeId) return;
    const order = [...storyboardOrder(episode, canvas)];
    const from = order.indexOf(dragShotId);
    const to = order.indexOf(targetNodeId);
    if (from < 0 || to < 0) return;
    order.splice(from, 1);
    order.splice(to, 0, dragShotId);
    setDragShotId(null);
    void mutate([{ type: 'reorderStoryboard', nodeIds: order }]);
  };

  const addCueAtPlayhead = () => {
    if (!activeSpan) return;
    const baseMeta = ensureShotMeta(activeSpan.node, activeSpan.index);
    const start = round2(Math.max(0, Math.min(activeSpan.durSec - 0.5, localSec)));
    const end = round2(Math.min(activeSpan.durSec, start + 2.0));
    const cueId = uuidv7().slice(-6);
    void mutate([
      {
        type: 'updateNode',
        nodeId: activeSpan.node.id,
        patch: {
          shotMeta: {
            ...baseMeta,
            subtitles: [
              ...baseMeta.subtitles,
              { id: cueId, startSec: start, endSec: end, text: baseMeta.dialogue || '新字幕' },
            ],
          },
        },
      },
    ]).then((res) => {
      if (!res) return;
      setSelectedCueRef({ nodeId: activeSpan.node.id, cueId });
      setRailTab('selected');
    });
  };

  const persistMasterPatch = useCallback(
    async (patch: Partial<EpisodeRecord['master']>, successMsg?: string) => {
      try {
        const ep = await window.videoflow.updateEpisodeMaster(seriesId, episode.id, patch);
        onEpisodeUpdated(ep);
        if (successMsg) onNotify(successMsg);
      } catch (err) {
        onNotify(err instanceof Error ? err.message : String(err));
      }
    },
    [seriesId, episode.id, onEpisodeUpdated, onNotify],
  );

  const setDialogue = async (path: string | null) => {
    setPlaying(false);
    const res = await mutate([{ type: 'setDialogueTrack', path }]);
    if (!res) return;
    setPreviewMode('live');
    onNotify(path ? '本画布将使用连续对白，已静音各镜原声' : '已恢复各镜头的原声设置');
  };

  const pickAudioTrack = async (kind: 'bgm' | 'sfx' | 'dialogue') => {
    try {
      const file = await window.videoflow.openFile({
        title: kind === 'dialogue' ? '选择从零秒开始的连续对白' : kind === 'bgm' ? '选择背景音乐' : '选择音效文件',
        filters: [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'aac', 'flac'] }],
      });
      if (!file) return;
      const imported = await window.videoflow.importAssetFile({
        seriesId,
        sourcePath: file,
        target: 'episode_audio',
        episodeId: episode.id,
      });
      if (kind === 'dialogue') {
        const media = await window.videoflow.probeMedia(seriesId, imported.assetPath);
        if (!media.hasAudio || !media.durationSec) throw Error('音频无法读取，请选择有声音的对白文件');
        const change = dialogueTiming(videoDuration, media.durationSec, episode.master.fps);
        if (change) {
          if (!window.confirm(`对白 ${media.durationSec.toFixed(2)} 秒，画面 ${totalDurSec.toFixed(2)} 秒。\n${change}，继续使用吗？`)) return;
        }
        setVoiceProbe({path: imported.assetPath, seconds: media.durationSec});
        await setDialogue(imported.assetPath);
      } else if (kind === 'bgm') {
        await persistMasterPatch({ bgmPath: imported.assetPath, bgmVolume }, '已挂载背景音乐');
      } else {
        await persistMasterPatch({ sfxPath: imported.assetPath, sfxVolume }, '已挂载音效轨');
      }
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    }
  };

  const runExport = async (kind: 'animatic' | 'qc' | 'master') => {
    setPlaying(false);
    setBusyExport(kind);
    try {
      await waitForCanvasEdits(canvas);
      await window.videoflow.updateEpisodeMaster(seriesId, episode.id, {
        subtitleMode,
        bgmVolume,
        sfxVolume,
      });
      if (kind === 'animatic') {
        const res = await window.videoflow.renderAnimatic(seriesId, episode.id, subtitleMode, canvas.id);
        onNotify(`动态故事板导出完成 (${res.durationSec.toFixed(1)}s)`);
      } else if (kind === 'qc') {
        const res = await window.videoflow.renderQcSheet(seriesId, episode.id, canvas.id);
        setQcPreviewRel(res.assetPath);
        onNotify('质检拼图已生成');
      } else {
        const res = await window.videoflow.renderMaster(seriesId, episode.id, {
          canvasId: canvas.id,
          sfxVolume,
          subtitleMode,
          bgmPath: episode.master.bgmPath,
          bgmVolume,
        });
        onNotify(`成片母版导出完成 (${res.durationSec.toFixed(1)}s · ${res.effectiveSubtitleMode})`);
        if (layoutMode === 'expanded') setPreviewMode('master');
      }
      const freshEp = await window.videoflow.getEpisode(seriesId, episode.id);
      onEpisodeUpdated(freshEp);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyExport(null);
    }
  };

  const fitTimeline = () => {
    const avail = (tracksScrollRef.current?.clientWidth ?? 800) - 180;
    const next = Math.max(24, Math.min(160, Math.floor(avail / Math.max(1, totalDurSec))));
    setPxPerSec(next);
  };

  const timelineWidthPx = Math.max(760, Math.ceil(totalDurSec * pxPerSec) + 96);
  const rulerTicks = useMemo(() => {
    const step = pxPerSec < 40 ? 2 : 1;
    const arr: number[] = [];
    for (let t = 0; t <= Math.ceil(totalDurSec) + 1; t += step) arr.push(t);
    return arr;
  }, [totalDurSec, pxPerSec]);

  const isDocked = layoutMode === 'docked';
  const canSplitExplicit = Boolean(
    explicitSelectedSpan &&
      explicitSelectedSpan.edits.trimEndSec - explicitSelectedSpan.edits.trimStartSec >=
        MIN_SPLIT_SOURCE_SPAN - 1e-6,
  );

  const nextSpan = explicitSelectedSpan && spans[explicitSelectedSpan.index + 1];
  const canBridge = Boolean(explicitSelectedSpan?.videoRel && nextSpan?.videoRel);

  return (
    <div className="flex h-full min-h-0 flex-col" style={{ background: 'var(--bg-canvas)' }}>
      {bridgeFrom && explicitSelectedSpan?.node.id === bridgeFrom && (
        <ShotBridgeDialog canvas={canvas} nodeId={bridgeFrom} onClose={() => setBridgeFrom(null)}
          onCreate={async (preview) => {
            const saved = await mutate(preview.ops);
            if (!saved) return;
            setBridgeFrom(null);
            onSelectNode(preview.nodeId);
            const inserted = timelineSpans(saved.episode, saved.canvas).find(span => span.node.id === preview.nodeId);
            if (inserted) setPlayheadSec(inserted.startSec);
            onNotify('已添加衔接镜头，请在画布上选中该镜头生成视频');
          }} />
      )}
      {previewMode === 'live' && (
        <>
          {dialogue && <PlaybackLayer key={dialogue} src={createMediaUrl(seriesId, dialogue)}
            time={playheadSec} volume={1} playing={playing} />}
          {episode.master.bgmPath && <PlaybackLayer src={createMediaUrl(seriesId, episode.master.bgmPath)}
            time={playheadSec} volume={bgmVolume} playing={playing} loop />}
          {episode.master.sfxPath && <PlaybackLayer src={createMediaUrl(seriesId, episode.master.sfxPath)}
            time={playheadSec} volume={sfxVolume} playing={playing} />}
          {isDocked && <div aria-hidden className="hidden">{liveLayers}</div>}
        </>
      )}
      {/* Upper stage + right inspector rail (only in expanded mode) */}
      {!isDocked && (
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Stage */}
          <div
            className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 p-5"
            style={{ background: 'var(--bg-canvas)' }}
          >
            {/* Preview source switcher */}
            <div className="flex items-center gap-2 text-xs">
              <div
                className="flex rounded-lg p-0.5"
                style={{ background: 'var(--bg-shell)', border: '1px solid var(--line-default)' }}
              >
                <button
                  type="button"
                  onClick={() => setPreviewMode('live')}
                  className="cursor-pointer rounded-md px-3 py-1 transition-colors"
                  style={{
                    background: previewMode === 'live' ? 'var(--bg-elevated)' : 'transparent',
                    color: previewMode === 'live' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  实时时间线
                </button>
                <button
                  type="button"
                  disabled={!latestMaster}
                  onClick={() => {
                    setPlaying(false);
                    if (layoutMode === 'expanded') setPreviewMode('master');
                  }}
                  className="cursor-pointer rounded-md px-3 py-1 transition-colors disabled:opacity-40"
                  style={{
                    background: previewMode === 'master' ? 'var(--bg-elevated)' : 'transparent',
                    color: previewMode === 'master' ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  已导出母版
                </button>
              </div>
              {mediaProgress && (
                <span
                  className="vf-pill vf-tabular"
                  style={{ color: 'var(--accent-edge)', borderColor: 'var(--brand-border)' }}
                >
                  {mediaProgress.stage} {mediaProgress.percent}%
                </span>
              )}
            </div>

            {/* Match the selected export aspect ratio. */}
            <div
              className="relative min-h-0 w-full max-w-[780px] overflow-hidden rounded-2xl"
              style={{
                aspectRatio: episode.master.width / episode.master.height,
                maxHeight: 'calc(100% - 88px)',
                width: `min(100%, calc((100vh - 520px) * ${episode.master.width / episode.master.height}))`,
                background: 'var(--bg-shell)',
                border: '1px solid var(--line-default)',
                boxShadow: 'var(--shadow-modal)',
              }}
            >
              {previewMode === 'master' && latestMaster ? (
                <video
                  key={latestMaster.assetPath}
                  controls
                  src={createMediaUrl(seriesId, latestMaster.assetPath)}
                  className="h-full w-full bg-black object-contain"
                />
              ) : activeSpan ? (
                <>
                  {liveLayers}
                  {activeSpan.node.shotMeta?.bridge && !activeSpan.videoRel && (
                    <button type="button" className="vf-btn-dark absolute bottom-3 left-3 px-3 py-1.5 text-[11px]"
                      onClick={() => onInspectNode(activeSpan.node.id)}>
                      衔接镜头待生成 · 在画布查看
                    </button>
                  )}

                  {/* Active filter/speed indicator */}
                  {(activeSpan.edits.speed !== 1 || activeSpan.edits.colorFilter !== 'none') && (
                    <div
                      className="pointer-events-none absolute right-3 top-3 flex items-center gap-1.5 rounded-md px-2 py-0.5 text-[10px]"
                      style={{
                        background: 'var(--bg-glass-strong)',
                        border: '1px solid var(--line-default)',
                        color: 'var(--ink-primary)',
                      }}
                    >
                      {activeSpan.edits.speed !== 1 && (
                        <span className="vf-tabular font-mono">{activeSpan.edits.speed}x</span>
                      )}
                      {activeSpan.edits.colorFilter !== 'none' && (
                        <span>{formatFilterLabel(activeSpan.edits.colorFilter)}</span>
                      )}
                    </div>
                  )}

                  {/* Title Card overlay */}
                  {activeCard && (
                    <div
                      className={`pointer-events-none absolute rounded-lg px-3.5 py-2 ${
                        activeCard.position === 'top-left'
                          ? 'left-6 top-6'
                          : activeCard.position === 'bottom-center'
                            ? 'bottom-16 left-1/2 -translate-x-1/2 text-center'
                            : 'bottom-14 left-6'
                      }`}
                      style={{
                        background: 'var(--bg-glass-strong)',
                        color: 'var(--ink-primary)',
                        border: '1px solid var(--line-default)',
                        borderLeft:
                          activeCard.position === 'bottom-center'
                            ? '1px solid var(--line-default)'
                            : '3px solid var(--accent-edge)',
                      }}
                    >
                      <div className="text-sm font-medium">{activeCard.text}</div>
                      {activeCard.subtitle && (
                        <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                          {activeCard.subtitle}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Subtitle Cue overlay */}
                  {activeCue && (
                    <div className="pointer-events-none absolute inset-x-8 bottom-5 flex justify-center">
                      <div
                        className="rounded-md px-3.5 py-1 text-center text-sm font-medium"
                        style={{
                          background: 'var(--bg-glass-strong)',
                          color: 'var(--ink-primary)',
                          border: '1px solid var(--line-subtle)',
                        }}
                      >
                        {activeCue.text}
                      </div>
                    </div>
                  )}
                </>
              ) : (
                <div
                  className="flex h-full w-full items-center justify-center text-xs"
                  style={{ color: 'var(--ink-muted)' }}
                >
                  当前单集暂无视频镜头
                </div>
              )}
            </div>

            {/* Transport bar */}
            {previewMode === 'live' && (
              <div className="flex items-center gap-2 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    setPlayheadSec(0);
                  }}
                  className="vf-btn-ghost h-8 w-8"
                  title="跳回开头"
                >
                  <SkipBack className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={togglePlayback}
                  className="vf-btn-primary h-8 w-8 rounded-full p-0"
                  title="播放 / 暂停 (Space)"
                >
                  {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="ml-0.5 h-3.5 w-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setPlaying(false);
                    const next = spans.find((s) => s.startSec > playheadSec + 0.05);
                    setPlayheadSec(next ? next.startSec : totalDurSec);
                  }}
                  className="vf-btn-ghost h-8 w-8"
                  title="下一镜头"
                >
                  <SkipForward className="h-3.5 w-3.5" />
                </button>
                <span className="vf-tabular ml-2 font-mono text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  {fmtClock(playheadSec)} / {fmtClock(totalDurSec)}
                </span>
              </div>
            )}
          </div>

          {/* Right rail: Export | Selected */}
          <aside
            className="flex w-[312px] shrink-0 flex-col overflow-hidden text-xs"
            style={{
              background: 'var(--bg-surface)',
              borderLeft: '1px solid var(--line-shell)',
            }}
          >
            <div className="flex gap-1 p-2" style={{ borderBottom: '1px solid var(--line-shell)' }}>
              {(
                [
                  ['export', '导出设置'],
                  ['selected', '当前选中'],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setRailTab(k)}
                  className="flex-1 cursor-pointer rounded-lg py-1.5 transition-colors"
                  style={{
                    background: railTab === k ? 'var(--bg-elevated)' : 'transparent',
                    color: railTab === k ? 'var(--ink-primary)' : 'var(--ink-muted)',
                  }}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
              {railTab === 'export' && (
                <>
                  <label className="block space-y-1.5">
                    <span style={{color:'var(--ink-secondary)'}}>母版分辨率</span>
                    <select aria-label="母版分辨率" disabled={busyExport!==null}
                      value={episode.master.width+'x'+episode.master.height}
                      onChange={(e) => {
                        const size=masterSizes.find(v=>v.width+'x'+v.height===e.target.value);
                        if (size) void persistMasterPatch({width:size.width,height:size.height},'已更新本集母版尺寸，保留原始镜头');
                      }}
                      className="vf-select w-full px-2 py-1.5 text-[11px]">
                      {masterSizes.map(s=><option key={s.width+'x'+s.height} value={s.width+'x'+s.height}>{s.name} · {s.width} × {s.height}</option>)}
                    </select>
                  </label>
                  <div className="grid grid-cols-2 gap-2.5">
                    <div>
                      <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                        字幕模式
                      </label>
                      <select
                        value={subtitleMode}
                        aria-label="字幕模式"
                        disabled={busyExport !== null}
                        onChange={(e) => void persistMasterPatch({ subtitleMode: e.target.value as SubtitleMode })}
                        className="vf-select px-2 py-1.5 text-[11px]"
                      >
                        <option value="hard_png_overlay">硬字幕 (PNG)</option>
                        <option value="soft">软字幕 (SRT)</option>
                        <option value="hard_libass">硬字幕 (libass)</option>
                      </select>
                    </div>
                    <div>
                      <label className="mb-1 block" style={{ color: 'var(--ink-secondary)' }}>
                        响度目标
                      </label>
                      <div
                        className="vf-tabular rounded-lg px-2.5 py-1.5 font-mono text-[11px]"
                        style={{
                          background: 'var(--bg-canvas)',
                          border: '1px solid var(--line-default)',
                          color: 'var(--ink-secondary)',
                        }}
                      >
                        {episode.master.loudnessLufs} LUFS
                      </div>
                    </div>
                  </div>

                  <section className="space-y-2 text-[11px]" aria-label="对白来源">
                    <div className="flex items-center justify-between gap-2">
                      <b className="font-medium">A1 · {dialogue ? '连续对白' : '镜头原声'}</b>
                      <button type="button" className="vf-btn-outline px-2 py-1"
                        disabled={busyExport !== null} onClick={() => void pickAudioTrack('dialogue')}>
                        {dialogue ? '更换对白' : '替换对白'}
                      </button>
                    </div>
                    {dialogue ? (
                      <>
                        <p className="truncate font-mono" title={dialogue}>{dialogue.split('/').pop()}</p>
                        {dialogueDuration > 0 && <p className="vf-tabular" role="status">
                          对白 {dialogueDuration.toFixed(2)} 秒 · {videoDuration === 0 ? '待添加画面' : audioAdjustment ? '导出时' + audioAdjustment : '已对齐画面'}
                        </p>}
                        <p className="text-[var(--ink-secondary)]">从零秒连续播放，各镜原声已静音。改动剪辑后请复核同步。</p>
                        <button type="button" disabled={busyExport !== null}
                          className="vf-btn-ghost px-2 py-1" onClick={() => void setDialogue(null)}>
                          恢复镜头原声
                        </button>
                      </>
                    ) : (
                      <p className="text-[var(--ink-secondary)]">若原片已混入杂音或配乐，可用一条纯对白替换本画布的镜头原声。</p>
                    )}
                  </section>

                  <div className="space-y-3">
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <span style={{ color: 'var(--ink-secondary)' }}>A2 BGM 音量</span>
                        <span className="vf-tabular font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                          {Math.round(bgmVolume * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={bgmVolume}
                        onChange={(e) => setBgmVolume(clampVolume(Number(e.target.value), bgmVolume))}
                        onMouseUp={() => void persistMasterPatch({ bgmVolume })}
                        onKeyUp={() => void persistMasterPatch({ bgmVolume })}
                        className="w-full accent-[var(--accent-edge)]"
                      />
                    </div>
                    <div>
                      <div className="mb-1 flex items-center justify-between">
                        <span style={{ color: 'var(--ink-secondary)' }}>A3 SFX 音量</span>
                        <span className="vf-tabular font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                          {Math.round(sfxVolume * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={sfxVolume}
                        onChange={(e) => setSfxVolume(clampVolume(Number(e.target.value), sfxVolume))}
                        onMouseUp={() => void persistMasterPatch({ sfxVolume })}
                        onKeyUp={() => void persistMasterPatch({ sfxVolume })}
                        className="w-full accent-[var(--accent-edge)]"
                      />
                    </div>
                  </div>

                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={busyExport !== null || spans.length === 0}
                      onClick={() => void runExport('master')}
                      className="vf-btn-primary w-full py-2"
                    >
                      <Film className="h-3.5 w-3.5" />
                      <span>{busyExport === 'master' ? '正在渲染母版…' : '导出成片母版'}</span>
                    </button>
                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        disabled={busyExport !== null || spans.length === 0}
                        onClick={() => void runExport('animatic')}
                        className="vf-btn-outline py-1.5 text-[11px]"
                      >
                        {busyExport === 'animatic' ? '渲染中…' : '动态故事板'}
                      </button>
                      <button
                        type="button"
                        disabled={busyExport !== null || spans.length === 0}
                        onClick={() => void runExport('qc')}
                        className="vf-btn-outline py-1.5 text-[11px]"
                      >
                        <Grid2x2 className="h-3 w-3" />
                        <span>{busyExport === 'qc' ? '生成中…' : '质检拼图'}</span>
                      </button>
                    </div>
                  </div>

                  {(qcPreviewRel || latestQc) && (
                    <div className="space-y-1.5 pt-2" style={{ borderTop: '1px solid var(--line-shell)' }}>
                      <span className="text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                        质检拼图预览
                      </span>
                      <img
                        src={createMediaUrl(seriesId, qcPreviewRel ?? latestQc!.assetPath)}
                        alt="质检拼图"
                        className="w-full rounded-lg"
                        style={{ border: '1px solid var(--line-default)' }}
                      />
                    </div>
                  )}

                  <div className="space-y-2 pt-2" style={{ borderTop: '1px solid var(--line-shell)' }}>
                    <div style={{ color: 'var(--ink-secondary)' }}>最近导出 ({exportsForCanvas.length})</div>
                    {exportsForCanvas.length === 0 ? (
                      <p className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                        尚未导出成品
                      </p>
                    ) : (
                      exportsForCanvas.slice(0, 6).map((exp) => (
                        <div
                          key={exp.id}
                          className="flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-[11px]"
                          style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
                        >
                          <div className="min-w-0">
                            <div className="truncate font-mono" style={{ color: 'var(--ink-primary)' }}>
                              {exp.assetPath.split('/').pop()}
                            </div>
                            <div className="vf-tabular text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                              {exp.kind === 'master' ? '母版' : exp.kind === 'animatic' ? '故事板' : '质检图'}
                              {exp.durationSec ? ` · ${exp.durationSec.toFixed(1)}s` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void window.videoflow.revealInFolder({ seriesId, relPath: exp.assetPath })}
                            className="vf-btn-ghost h-6 w-6 shrink-0"
                            title="在访达中显示"
                          >
                            <FolderOpen className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </>
              )}

              {railTab === 'selected' && (
                <>
                  {selectedCueObj ? (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between">
                        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                          编辑字幕条
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const baseMeta = ensureShotMeta(selectedCueObj.node, selectedCueObj.index);
                            const next = baseMeta.subtitles.filter((c) => c.id !== selectedCueObj.cue.id);
                            void mutate([
                              {
                                type: 'updateNode',
                                nodeId: selectedCueObj.node.id,
                                patch: { shotMeta: { ...baseMeta, subtitles: next } },
                              },
                            ]);
                            setSelectedCueRef(null);
                          }}
                          className="vf-btn-ghost h-6 w-6"
                          title="删除字幕"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <textarea
                        rows={3}
                        value={selectedCueObj.cue.text}
                        onChange={(e) => {
                          const baseMeta = ensureShotMeta(selectedCueObj.node, selectedCueObj.index);
                          const next = baseMeta.subtitles.map((c) =>
                            c.id === selectedCueObj.cue.id ? { ...c, text: e.target.value } : c,
                          );
                          void mutate([
                            {
                              type: 'updateNode',
                              nodeId: selectedCueObj.node.id,
                              patch: { shotMeta: { ...baseMeta, subtitles: next } },
                            },
                          ]);
                        }}
                        className="vf-textarea p-2"
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            入点 (秒)
                          </label>
                          <input
                            type="number"
                            step={0.1}
                            value={selectedCueObj.cue.startSec}
                            onChange={(e) => {
                              const baseMeta = ensureShotMeta(selectedCueObj.node, selectedCueObj.index);
                              const next = baseMeta.subtitles.map((c) =>
                                c.id === selectedCueObj.cue.id
                                  ? { ...c, startSec: Math.max(0, Number(e.target.value) || 0) }
                                  : c,
                              );
                              void mutate([
                                {
                                  type: 'updateNode',
                                  nodeId: selectedCueObj.node.id,
                                  patch: { shotMeta: { ...baseMeta, subtitles: next } },
                                },
                              ]);
                            }}
                            className="vf-input vf-tabular px-2 py-1 font-mono"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            出点 (秒)
                          </label>
                          <input
                            type="number"
                            step={0.1}
                            value={selectedCueObj.cue.endSec}
                            onChange={(e) => {
                              const baseMeta = ensureShotMeta(selectedCueObj.node, selectedCueObj.index);
                              const next = baseMeta.subtitles.map((c) =>
                                c.id === selectedCueObj.cue.id
                                  ? { ...c, endSec: Math.max(0.2, Number(e.target.value) || 0.2) }
                                  : c,
                              );
                              void mutate([
                                {
                                  type: 'updateNode',
                                  nodeId: selectedCueObj.node.id,
                                  patch: { shotMeta: { ...baseMeta, subtitles: next } },
                                },
                              ]);
                            }}
                            className="vf-input vf-tabular px-2 py-1 font-mono"
                          />
                        </div>
                      </div>
                    </div>
                  ) : selectedSpan && selectedSpan.node.video ? (
                    <div className="space-y-3">
                      <div>
                        <div className="text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                          镜头 #{String(selectedSpan.index + 1).padStart(2, '0')} · 有效时长{' '}
                          {selectedSpan.durSec.toFixed(1)}s
                        </div>
                        <input
                          value={selectedSpan.node.title}
                          onChange={(e) =>
                            void mutate([
                              { type: 'updateNode', nodeId: selectedSpan.node.id, patch: { title: e.target.value } },
                            ])
                          }
                          className="vf-input mt-1 px-2.5 py-1.5"
                        />
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <div>
                          <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            源时长（秒）
                          </label>
                          <input
                            type="number"
                            min={0.5}
                            step={0.1}
                            value={Number(selectedSpan.rawDurSec.toFixed(1))}
                            onChange={(e) => {
                              const dur = Math.max(0.5, Number(e.target.value) || 1);
                              void mutate([
                                {
                                  type: 'updateNode',
                                  nodeId: selectedSpan.node.id,
                                  patch: {
                                    video: { ...selectedSpan.node.video!, lengthFrames: Math.round(dur * selectedSpan.fps) },
                                  },
                                },
                              ]);
                            }}
                            className="vf-input vf-tabular px-2 py-1 font-mono"
                          />
                        </div>
                        <div>
                          <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                            片头裁剪（秒）
                          </label>
                          <input
                            type="number"
                            min={0}
                            step={0.1}
                            value={Number(selectedSpan.edits.trimStartSec.toFixed(3))}
                            onChange={(e) =>
                              updateClipEdits(selectedSpan, {
                                trimStartSec: Math.max(0, Number(e.target.value) || 0),
                              })
                            }
                            className="vf-input vf-tabular px-2 py-1 font-mono"
                          />
                        </div>
                      </div>
                      <label className="flex cursor-pointer items-center gap-2" style={{ color: 'var(--ink-secondary)' }}>
                        <input
                          type="checkbox"
                          disabled={!!dialogue}
                          checked={!dialogue && selectedSpan.node.video.nativeAudio}
                          onChange={(e) =>
                            void mutate([
                              {
                                type: 'updateNode',
                                nodeId: selectedSpan.node.id,
                                patch: { video: { ...selectedSpan.node.video!, nativeAudio: e.target.checked } },
                              },
                            ])
                          }
                        />
                        <span>{dialogue ? '已由连续对白替换' : '保留原生音轨 (A1 VO)'}</span>
                      </label>
                      <button
                        type="button"
                        onClick={() => onInspectNode(selectedSpan.node.id)}
                        className="vf-btn-outline w-full py-1.5 text-[11px]"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        <span>展开完整参数抽屉</span>
                      </button>
                    </div>
                  ) : (
                    <p className="py-8 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                      在下方时间线点击镜头或字幕条即可调整
                    </p>
                  )}
                </>
              )}
            </div>
          </aside>
        </div>
      )}

      {/* Lower Multi-Track Timeline */}
      <div
        className={`flex shrink-0 flex-col ${isDocked ? 'h-full flex-1' : 'h-[312px]'}`}
        style={{
          background: 'var(--bg-shell)',
          borderTop: '1px solid var(--line-default)',
        }}
      >
        {/* Timeline toolbar */}
        <div
          className="flex h-9 shrink-0 items-center justify-between px-3 text-[11px]"
          style={{ background: 'var(--bg-surface)', borderBottom: '1px solid var(--line-shell)' }}
        >
          <div className="flex items-center gap-2">
            {isDocked && (
              <button
                type="button"
                onClick={togglePlayback}
                className="vf-btn-primary h-6 w-6 rounded-full p-0"
                title="播放 / 暂停 (Space)"
              >
                {playing ? <Pause className="h-3 w-3" /> : <Play className="ml-0.5 h-3 w-3" />}
              </button>
            )}
            <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
              {isDocked ? '时间线' : '多轨时间线'}
            </span>
            <span className="vf-tabular font-mono" style={{ color: 'var(--ink-muted)' }}>
              {isDocked
                ? `${fmtClock(playheadSec)} / ${fmtClock(totalDurSec)}`
                : `${spans.length} 镜 · ${totalDurSec.toFixed(1)}s`}
            </span>
            <button
              type="button"
              onClick={addCueAtPlayhead}
              disabled={!activeSpan}
              className="vf-btn-outline px-2 py-0.5 text-[10px]"
            >
              <Plus className="h-3 w-3" /> 播放头加字幕
            </button>
          </div>
          <div className="flex items-center gap-2">
            <span className="vf-tabular font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
              {pxPerSec}px/s
            </span>
            <input
              type="range"
              min={24}
              max={160}
              value={pxPerSec}
              onChange={(e) => setPxPerSec(Number(e.target.value))}
              className="w-24 accent-[var(--accent-edge)]"
            />
            <button type="button" onClick={fitTimeline} className="vf-btn-ghost h-6 w-6" title="适应宽度">
              <Maximize2 className="h-3 w-3" />
            </button>
            {isDocked && (
              <button
                type="button"
                disabled={busyExport !== null || spans.length === 0}
                onClick={() => void runExport('master')}
                className="vf-btn-primary px-2.5 py-0.5 text-[10px]"
              >
                <Film className="h-3 w-3" />
                <span>{busyExport === 'master' ? '渲染中…' : '导出母版'}</span>
              </button>
            )}
            {onToggleExpand && (
              <button
                type="button"
                onClick={onToggleExpand}
                className="vf-btn-outline px-2 py-0.5 text-[10px]"
              >
                {isDocked ? '展开全屏' : '收起到画布底部'}
              </button>
            )}
            {onClose && (
              <button type="button" onClick={onClose} className="vf-btn-ghost px-2 py-0.5 text-[10px]">
                收起
              </button>
            )}
          </div>
        </div>

        {/* Compact Clip Edit Bar (shown when a video clip is selected) */}
        {explicitSelectedSpan && (
          <div
            className="flex min-h-[36px] shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 px-3 py-1 text-[10px]"
            style={{
              background: 'var(--bg-popover)',
              borderBottom: '1px solid var(--line-default)',
              color: 'var(--ink-secondary)',
            }}
          >
            <span
              className="vf-pill max-w-[140px] truncate font-medium"
              style={{ color: 'var(--ink-primary)', borderColor: 'var(--line-default)' }}
              title={explicitSelectedSpan.node.title}
            >
              #{String(explicitSelectedSpan.index + 1).padStart(2, '0')} {explicitSelectedSpan.node.title}
            </span>

            <label className="flex items-center gap-1">
              <span style={{ color: 'var(--ink-muted)' }}>入点</span>
              <input
                type="number"
                min={0}
                max={explicitSelectedSpan.rawDurSec}
                step={0.1}
                value={Number(explicitSelectedSpan.edits.trimStartSec.toFixed(3))}
                onChange={(e) =>
                  updateClipEdits(explicitSelectedSpan, {
                    trimStartSec: Number(e.target.value),
                  })
                }
                className="vf-input vf-tabular w-[72px] px-1.5 py-0.5 font-mono text-[10px]"
              />
              <span style={{ color: 'var(--ink-muted)' }}>s</span>
            </label>

            <label className="flex items-center gap-1">
              <span style={{ color: 'var(--ink-muted)' }}>出点</span>
              <input
                type="number"
                min={0.2}
                max={explicitSelectedSpan.rawDurSec}
                step={0.1}
                value={Number(explicitSelectedSpan.edits.trimEndSec.toFixed(3))}
                onChange={(e) =>
                  updateClipEdits(explicitSelectedSpan, {
                    trimEndSec: Number(e.target.value),
                  })
                }
                className="vf-input vf-tabular w-[72px] px-1.5 py-0.5 font-mono text-[10px]"
              />
              <span style={{ color: 'var(--ink-muted)' }}>s</span>
            </label>

            <div className="flex items-center gap-1">
              <span style={{ color: 'var(--ink-muted)' }}>倍速</span>
              <div
                className="flex rounded-md p-0.5"
                style={{ background: 'var(--bg-shell)', border: '1px solid var(--line-subtle)' }}
              >
                {SPEED_PRESETS.map((spd) => {
                  const active = Math.abs(explicitSelectedSpan.edits.speed - spd) < 0.01;
                  return (
                    <button
                      key={spd}
                      type="button"
                      onClick={() => updateClipEdits(explicitSelectedSpan, { speed: spd })}
                      className="vf-tabular cursor-pointer rounded px-1.5 py-0.5 font-mono text-[10px] transition-colors"
                      style={{
                        background: active ? 'var(--bg-btn-dark)' : 'transparent',
                        color: active ? 'var(--ink-primary)' : 'var(--ink-muted)',
                      }}
                    >
                      {spd}x
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="flex items-center gap-1">
              <span style={{ color: 'var(--ink-muted)' }}>转场</span>
              <select
                value={explicitSelectedSpan.edits.transition}
                onChange={(e) =>
                  updateClipEdits(explicitSelectedSpan, {
                    transition: e.target.value as TimelineTransitionPreset,
                  })
                }
                className="vf-select w-auto px-1.5 py-0.5 text-[10px]"
              >
                {TRANSITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1">
              <span style={{ color: 'var(--ink-muted)' }}>时长</span>
              <select
                disabled={explicitSelectedSpan.edits.transition === 'none'}
                value={explicitSelectedSpan.edits.transitionDurationSec}
                onChange={(e) =>
                  updateClipEdits(explicitSelectedSpan, {
                    transitionDurationSec: Number(e.target.value),
                  })
                }
                className="vf-select vf-tabular w-auto px-1.5 py-0.5 font-mono text-[10px] disabled:opacity-40"
              >
                {TRANSITION_DURATION_OPTIONS.map((sec) => (
                  <option key={sec} value={sec}>
                    {sec.toFixed(1)}s
                  </option>
                ))}
              </select>
            </label>

            <label className="flex items-center gap-1">
              <span style={{ color: 'var(--ink-muted)' }}>滤镜</span>
              <select
                value={explicitSelectedSpan.edits.colorFilter}
                onChange={(e) =>
                  updateClipEdits(explicitSelectedSpan, {
                    colorFilter: e.target.value as TimelineColorFilterPreset,
                  })
                }
                className="vf-select w-auto px-1.5 py-0.5 text-[10px]"
              >
                {COLOR_FILTER_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              disabled={!canSplitExplicit}
              onClick={() => void splitSelectedClip(explicitSelectedSpan)}
              className="vf-btn-dark px-2 py-0.5 text-[10px]"
              title="在播放头或中点处将镜头分割为两段"
            >
              <Scissors className="h-3 w-3" />
              <span>分割</span>
            </button>

            <button type="button"
              title={!nextSpan ? '请选择有下一镜的片段' : canBridge ? '用当前镜尾帧与下一镜首帧衔接' : '请先生成或导入两侧视频'}
              disabled={!canBridge} className="vf-btn-dark px-2 py-0.5 text-[10px]"
              onClick={() => { setPlaying(false); setBridgeFrom(explicitSelectedSpan.node.id); }}>
              <Blend className="h-3 w-3" />衔接镜头
            </button>

            <button
              type="button"
              onClick={() => onSelectNode(null)}
              className="vf-btn-ghost ml-auto h-5 w-5"
              title="关闭片段编辑条"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}

        {/* Synchronized scroll container: sticky track headers + scrollable track lanes */}
        <div
          ref={tracksScrollRef}
          className="flex min-h-0 flex-1 overflow-auto"
          style={{ background: 'var(--bg-canvas)' }}
        >
          <div className="flex min-w-full shrink-0 items-stretch">
            {/* Sticky track headers */}
            <div
              className="sticky left-0 z-20 flex w-[132px] shrink-0 flex-col text-[11px]"
              style={{
                background: 'var(--bg-surface)',
                borderRight: '1px solid var(--line-default)',
              }}
            >
              <div
                className="sticky top-0 z-10 h-[26px] shrink-0"
                style={{ background: 'var(--bg-surface)', borderBottom: '1px solid var(--line-shell)' }}
              />
              <div
                className="flex h-[52px] shrink-0 items-center gap-2 px-3"
                style={{ borderBottom: '1px solid var(--line-shell)', color: 'var(--ink-secondary)' }}
              >
                <Film className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--port-video)' }} />
                <span className="truncate">V1 视频轨</span>
              </div>
              <div
                className="flex h-9 shrink-0 items-center gap-2 px-3"
                style={{ borderBottom: '1px solid var(--line-shell)', color: 'var(--ink-secondary)' }}
              >
                <span className="font-mono text-[10px] font-semibold" style={{ color: 'var(--port-image)' }}>
                  T
                </span>
                <span className="truncate">T1 字幕轨</span>
              </div>
              <div
                className="flex h-9 shrink-0 items-center gap-2 px-3"
                style={{ borderBottom: '1px solid var(--line-shell)', color: 'var(--ink-secondary)' }}
              >
                <Volume2 className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--port-audio)' }} />
                <span className="truncate">A1 VO</span>
              </div>
              <div
                className="flex h-9 shrink-0 items-center gap-2 px-3"
                style={{ borderBottom: '1px solid var(--line-shell)', color: 'var(--ink-secondary)' }}
              >
                <Music className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--accent-edge)' }} />
                <span className="truncate">A2 BGM</span>
              </div>
              <div
                className="flex h-9 shrink-0 items-center gap-2 px-3"
                style={{ color: 'var(--ink-secondary)' }}
              >
                <Sparkles className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--warn)' }} />
                <span className="truncate">A3 SFX</span>
              </div>
            </div>

            {/* Track lanes */}
            <div className="relative flex shrink-0 flex-col" style={{ width: timelineWidthPx }}>
              {/* Ruler */}
              <div
                onMouseDown={startScrubRuler}
                className="sticky top-0 z-10 h-[26px] shrink-0 cursor-ew-resize select-none"
                style={{ borderBottom: '1px solid var(--line-shell)', background: 'var(--bg-surface)' }}
              >
                {rulerTicks.map((t) => (
                  <div
                    key={t}
                    className="pointer-events-none absolute top-0 flex h-full flex-col justify-end"
                    style={{ left: t * pxPerSec }}
                  >
                    <span className="vf-tabular pl-1 font-mono text-[9px]" style={{ color: 'var(--ink-muted)' }}>
                      {t}s
                    </span>
                    <div className="h-2 w-px" style={{ background: 'var(--line-default)' }} />
                  </div>
                ))}
              </div>

              {/* V1 Video Track */}
              <div className="relative h-[52px] shrink-0" style={{ borderBottom: '1px solid var(--line-shell)' }}>
                {spans.map((span) => {
                  const isSel = selectedNodeId === span.node.id;
                  const hasBadge =
                    span.edits.speed !== 1 ||
                    span.edits.colorFilter !== 'none' ||
                    span.edits.transition !== 'none';
                  return (
                    <div
                      key={span.node.id}
                      draggable
                      onDragStart={() => setDragShotId(span.node.id)}
                      onDragOver={(e) => e.preventDefault()}
                      onDrop={() => handleDropShotReorder(span.node.id)}
                      onClick={() => {
                        onSelectNode(span.node.id);
                        setSelectedCueRef(null);
                        setRailTab('selected');
                        setPlayheadSec(span.startSec);
                      }}
                      className="absolute bottom-1.5 top-1.5 cursor-pointer overflow-hidden rounded-lg transition-colors"
                      style={{
                        left: span.startSec * pxPerSec + 1,
                        width: Math.max(6, (span.durSec - (spans[span.index + 1]?.overlapSec ?? 0)) * pxPerSec - 2),
                        background: 'var(--bg-elevated)',
                        border: `1.5px solid ${isSel ? 'var(--accent-edge)' : 'var(--line-default)'}`,
                      }}
                    >
                      {span.videoRel && !span.posterRel && (
                        <video muted playsInline preload="metadata" src={createMediaUrl(seriesId, span.videoRel)}
                          className="pointer-events-none h-full w-full object-cover opacity-45"
                          onLoadedMetadata={e => { e.currentTarget.currentTime = span.edits.trimStartSec; }} />
                      )}
                      {span.posterRel && (
                        <img
                          src={createMediaUrl(seriesId, span.posterRel)}
                          alt=""
                          className="h-full w-full object-cover opacity-45"
                          style={{ filter: getPreviewCssFilter(span.edits.colorFilter) }}
                          draggable={false}
                        />
                      )}
                      <div className="pointer-events-none absolute inset-0 flex items-center justify-between gap-1 px-1 text-[10px] font-medium">
                        <span
                          className="truncate rounded px-1.5 py-0.5"
                          style={
                            span.posterRel
                              ? {
                                  background: 'var(--bg-glass-strong)',
                                  color: 'var(--ink-primary)',
                                  border: '1px solid var(--line-subtle)',
                                }
                              : { color: 'var(--ink-primary)' }
                          }
                        >
                          #{String(span.index + 1).padStart(2, '0')} {span.node.title}
                        </span>
                        <div className={span.durSec * pxPerSec < 90 ? 'hidden' : 'flex shrink-0 items-center gap-1'}>
                          {hasBadge && span.durSec * pxPerSec > 110 && (
                            <span
                              className="rounded px-1 py-0.5 text-[9px]"
                              style={{
                                background: 'var(--accent-edge-soft)',
                                color: 'var(--accent-edge)',
                              }}
                            >
                              {[
                                span.edits.speed !== 1 ? `${span.edits.speed}x` : null,
                                span.edits.transition !== 'none'
                                  ? formatTransitionLabel(span.edits.transition)
                                  : null,
                                span.edits.colorFilter !== 'none'
                                  ? formatFilterLabel(span.edits.colorFilter)
                                  : null,
                              ]
                                .filter(Boolean)
                                .join('·')}
                            </span>
                          )}
                          <span
                            className="vf-tabular shrink-0 rounded px-1 py-0.5 font-mono"
                            style={
                              span.posterRel
                                ? {
                                    background: 'var(--bg-glass-strong)',
                                    color: 'var(--ink-primary)',
                                    border: '1px solid var(--line-subtle)',
                                  }
                                : { color: 'var(--ink-secondary)' }
                            }
                          >
                            {span.durSec.toFixed(1)}s
                          </span>
                        </div>
                      </div>
                      {/* Right resize handle */}
                      <div
                        onMouseDown={(e) => startTrimRight(e, span)}
                        className="absolute bottom-0 right-0 top-0 w-2 cursor-ew-resize hover:bg-[var(--accent-edge)]/50"
                        title="拖拽调整时长"
                      />
                    </div>
                  );
                })}
              </div>

              {/* T1 Subtitle Track */}
              <div className="relative h-9 shrink-0" style={{ borderBottom: '1px solid var(--line-shell)' }}>
                {spans.flatMap((span) =>
                  (span.node.shotMeta?.subtitles ?? []).map((cue) => {
                    const left = (span.startSec + cue.startSec) * pxPerSec;
                    const width = Math.max(24, (cue.endSec - cue.startSec) * pxPerSec);
                    const isSel = selectedCueRef?.cueId === cue.id;
                    return (
                      <div
                        key={`${span.node.id}-${cue.id}`}
                        onMouseDown={(e) => startMoveCue(e, span, cue, 'move')}
                        className="absolute bottom-1 top-1 flex cursor-grab items-center overflow-hidden rounded-md px-2 text-[10px]"
                        style={{
                          left,
                          width,
                          background: isSel ? 'var(--accent-edge-soft)' : 'var(--bg-elevated)',
                          border: `1px solid ${isSel ? 'var(--accent-edge)' : 'var(--line-default)'}`,
                          color: 'var(--ink-primary)',
                        }}
                        title={cue.text}
                      >
                        <span className="truncate">{cue.text}</span>
                        <div
                          onMouseDown={(e) => startMoveCue(e, span, cue, 'resize')}
                          className="absolute bottom-0 right-0 top-0 w-1.5 cursor-ew-resize"
                        />
                      </div>
                    );
                  }),
                )}
              </div>

              {/* A1 VO Track (Native / Dialogue Audio) */}
              <div className="relative h-9 shrink-0" style={{ borderBottom: '1px solid var(--line-shell)' }}>
                {dialogue ? (
                  <button type="button" onClick={() => void pickAudioTrack('dialogue')}
                    className="absolute bottom-1.5 left-px top-1.5 truncate rounded-md px-2 text-left text-[10px]"
                    disabled={busyExport !== null} title="更换连续对白"
                    style={{ width: Math.max(6, totalDurSec * pxPerSec - 2), background: 'var(--ok-soft)', color: 'var(--ok)' }}>
                    连续对白 · {dialogue.split('/').pop()}
                  </button>
                ) : spans.map((span) => {
                  const enabled = span.node.video?.nativeAudio ?? true;
                  return (
                    <button
                      key={`a1-${span.node.id}`}
                      type="button"
                      onClick={() => {
                        if (!span.node.video) return;
                        void mutate([
                          {
                            type: 'updateNode',
                            nodeId: span.node.id,
                            patch: { video: { ...span.node.video, nativeAudio: !enabled } },
                          },
                        ]);
                      }}
                      className="absolute bottom-1.5 top-1.5 flex cursor-pointer items-center gap-1 overflow-hidden rounded-md px-2 text-[10px] transition-opacity"
                      style={{
                        left: span.startSec * pxPerSec + 1,
                        width: Math.max(6, (span.durSec - (spans[span.index + 1]?.overlapSec ?? 0)) * pxPerSec - 2),
                        background: enabled ? 'var(--ok-soft)' : 'var(--bg-elevated)',
                        border: `1px solid ${
                          enabled ? 'color-mix(in srgb, var(--ok) 38%, transparent)' : 'var(--line-subtle)'
                        }`,
                        color: enabled ? 'var(--ok)' : 'var(--ink-muted)',
                        opacity: enabled ? 1 : 0.65,
                      }}
                      title="点击切换静音"
                    >
                      {enabled ? <Volume2 className="h-3 w-3 shrink-0" /> : <VolumeX className="h-3 w-3 shrink-0" />}
                      <span className="truncate">{enabled ? 'VO 原生音轨' : '已静音'}</span>
                    </button>
                  );
                })}
              </div>

              {/* A2 BGM Track */}
              <div
                className="relative flex h-9 shrink-0 items-center px-2"
                style={{ borderBottom: '1px solid var(--line-shell)' }}
              >
                {episode.master.bgmPath ? (
                  <div
                    className="flex h-6 items-center justify-between gap-2 rounded-md px-2.5 text-[10px]"
                    style={{
                      width: Math.max(240, totalDurSec * pxPerSec),
                      background: 'var(--info-soft)',
                      border: '1px solid var(--brand-border)',
                      color: 'var(--accent-edge)',
                    }}
                  >
                    <span className="truncate font-mono">{episode.master.bgmPath.split('/').pop()}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={bgmVolume}
                        aria-label="A2 BGM 音量"
                        onChange={(e) => setBgmVolume(clampVolume(Number(e.target.value), bgmVolume))}
                        onMouseUp={() => void persistMasterPatch({ bgmVolume })}
                        onKeyUp={() => void persistMasterPatch({ bgmVolume })}
                        className="w-16 accent-[var(--accent-edge)]"
                      />
                      <span className="vf-tabular w-7 text-right font-mono">{Math.round(bgmVolume * 100)}%</span>
                      <button
                        type="button"
                        onClick={() => void persistMasterPatch({ bgmPath: null })}
                        className="cursor-pointer opacity-70 hover:opacity-100"
                        title="清除背景音乐"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void pickAudioTrack('bgm')}
                    className="vf-btn-outline px-2.5 py-0.5 text-[10px]"
                  >
                    <Plus className="h-3 w-3" /> 挂载背景音乐
                  </button>
                )}
              </div>

              {/* A3 SFX Track */}
              <div className="relative flex h-9 shrink-0 items-center px-2">
                {episode.master.sfxPath ? (
                  <div
                    className="flex h-6 items-center justify-between gap-2 rounded-md px-2.5 text-[10px]"
                    style={{
                      width: Math.max(240, totalDurSec * pxPerSec),
                      background: 'var(--warn-soft)',
                      border: '1px solid color-mix(in srgb, var(--warn) 40%, transparent)',
                      color: 'var(--warn)',
                    }}
                  >
                    <span className="truncate font-mono">{episode.master.sfxPath.split('/').pop()}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.05}
                        value={sfxVolume}
                        aria-label="A3 SFX 音量"
                        onChange={(e) => setSfxVolume(clampVolume(Number(e.target.value), sfxVolume))}
                        onMouseUp={() => void persistMasterPatch({ sfxVolume })}
                        onKeyUp={() => void persistMasterPatch({ sfxVolume })}
                        className="w-16 accent-[var(--warn)]"
                      />
                      <span className="vf-tabular w-7 text-right font-mono">{Math.round(sfxVolume * 100)}%</span>
                      <button
                        type="button"
                        onClick={() => void persistMasterPatch({ sfxPath: null })}
                        className="cursor-pointer opacity-70 hover:opacity-100"
                        title="清除音效"
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => void pickAudioTrack('sfx')}
                    className="vf-btn-outline px-2.5 py-0.5 text-[10px]"
                  >
                    <Plus className="h-3 w-3" /> 挂载音效
                  </button>
                )}
              </div>

              {/* Playhead vertical line */}
              <div
                className="pointer-events-none absolute bottom-0 top-0 z-10 w-px"
                style={{ left: playheadSec * pxPerSec, background: 'var(--accent-edge)' }}
              >
                <div
                  className="-ml-[4.5px] h-2.5 w-2.5 rounded-b-sm"
                  style={{ background: 'var(--accent-edge)' }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

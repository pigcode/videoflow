import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Box,
  Camera,
  ChevronRight,
  ClipboardCheck,
  FileVideo,
  Film,
  ImagePlus,
  Plus,
  ScanLine,
  X,
} from 'lucide-react';
import type { CanvasDocument, CanvasMutationOp, CanvasNode, EpisodeRecord } from '@shared/studio-types';
import {
  backgroundCandidates,
  backgroundFrame,
  captureForNode,
  imageDraft,
  positionForNewNode,
  selectedMedia,
  shotWithStage,
  type ReviewTarget,
  type ReviewRequest,
  type Decision,
  type ShotAssessment,
  type MotionGuide,
} from '@shared/continuity';
import { type BlockingPlan, type WatchRegion } from '@shared/staging';
import { createMediaUrl, uuidv7 } from '@shared/ids';
import { timelineSpans } from '@shared/timeline';
import { editCanvas, waitForCanvasEdits } from '../../canvas-edits';
import { PlanEditor, CommitText } from './continuity/PlanEditor';
import { RepairDialog } from './continuity/RepairDialog';
import { StagePicker, Status, ReviewPane, ReferenceImage, InputPreview } from './continuity/ReviewPane';

type Tab = 'plan' | 'keyframe' | 'take';
type Result = { episode: EpisodeRecord; canvas: CanvasDocument };
interface Props {
  episode: EpisodeRecord;
  canvas: CanvasDocument;
  initialId: string | null;
  initialSnapshot?: string;
  onClose: () => void;
  onStage: (sceneId?: string, cameraId?: string) => void;
  onFocus: (nodeId: string) => void;
  onSaved: (ep: EpisodeRecord, canvas: CanvasDocument) => void;
  onNotify: (message: string) => void;
}
const empty = (
  <div className="flex flex-col items-center gap-2 px-2 text-center text-xs text-[var(--ink-secondary)]">
    <FileVideo size={26} />
    尚无画面
  </div>
);

function Preview({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
      <div className="truncate text-center text-[11px] font-medium text-[var(--ink-secondary)]">{label}</div>
      <div
        style={{
          containerType: 'size',
          gridTemplateRows: 'minmax(0,1fr)',
          gridTemplateColumns: 'minmax(0,1fr)',
        }}
        className="grid min-h-0 min-w-0 flex-1 place-items-center overflow-hidden rounded-xl border border-[var(--line-subtle)] bg-[var(--bg-shell)]"
      >
        {children}
      </div>
    </div>
  );
}

export function ContinuityWorkbench({
  episode,
  canvas,
  initialId,
  initialSnapshot,
  onClose,
  onStage,
  onFocus,
  onSaved,
  onNotify,
}: Props) {
  const api = globalThis.window?.videoflow;
  const seriesId = canvas.seriesId,
    episodeId = episode.id,
    canvasId = canvas.id;
  const media = (path: string) => createMediaUrl(seriesId, path);
  const shots = useMemo(() => timelineSpans(episode, canvas), [episode, canvas]);
  const initial = shots.find((n) => n.node.id === initialId) ?? shots[0];
  const [selected, setSelected] = useState(initial?.node.id);
  const active = shots.find((n) => n.node.id === selected) ?? shots[0];
  const node = active?.node,
    plan = node?.shotMeta?.blocking;
  const [tab, setTab] = useState<Tab>(
    initial?.videoRel ? 'take' : initial?.node.shotMeta?.blocking ? 'plan' : 'keyframe',
  );
  const [adjacent, setAdjacent] = useState(false);
  const [repairStart, setRepairStart] = useState<number | null>(null);
  const [picker, setPicker] = useState(Boolean(initialSnapshot));
  const [reviews, setReviews] = useState<ShotAssessment[]>([]);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState('');
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [progress, setProgress] = useState('');
  const cancelBatch = useRef(false);
  useEffect(
    () => () => {
      cancelBatch.current = true;
    },
    [],
  );
  const [error, setError] = useState('');
  const [mark, setMark] = useState<WatchRegion['kind']>();
  const [previousEnd, setPreviousEnd] = useState<{ id: string; end: number } | null>(null);
  const player = useRef<HTMLVideoElement>(null);
  const restorePlayhead = useRef<{ id: string; time: number } | null>(null);
  const busyRef = useRef(false);
  const selection = reviews.find((r) => r.nodeId === node?.id);
  const views = canvas.nodes.filter((n) => captureForNode(n)).reverse();
  const prior = active && shots[active.index - 1];
  const anchors = node ? backgroundCandidates(canvas, node) : [];
  const reference = node && backgroundFrame(canvas, node);
  const compareSet = tab === 'keyframe' && reference;
  const hasIssue = (r?: ShotAssessment) =>
    !!r &&
    (!!r.keyframe.error ||
      !!r.take.error ||
      [r.keyframe.status, r.take.status].some(
        (s) => s === 'flagged' || s === 'rejected' || s === 'changed',
      ) ||
      (!!r.notes.length && r.keyframe.status !== 'approved' && r.take.status !== 'approved'));
  const flags = reviews.filter(hasIssue).length;
  const pending = shots.flatMap(({ node, videoRel }) => {
    const r = reviews.find((row) => row.nodeId === node.id);
    if (!r) return [];
    const items: Array<{ nodeId: string; target: ReviewTarget }> = [];
    for (const target of ['keyframe', 'take'] as const) {
      if (
        (target === 'take' && !videoRel) ||
        (target === 'keyframe' && !node.shotMeta?.blocking?.keyframePath)
      )
        continue;
      if (!r[target].running && ['pending', 'changed'].includes(r[target].status))
        items.push({ nodeId: node.id, target });
    }
    return items;
  });
  const imgPaths = useMemo(() => {
    const options = new Map<string, string>();
    const add = (path?: string | null, title?: string) => {
      if (path && /\.(png|jpe?g|webp)$/i.test(path))
        options.set(path, title || path.split('/').at(-1) || path);
    };
    if (node) {
      for (const path of node.video?.refImages ?? []) add(path);
      add(node.video?.firstFrame);
      add(plan?.keyframePath);
    }
    for (const n of canvas.nodes)
      if (n.kind === 'Image' && !n.stage3d?.snapshotId) add(selectedMedia(n), n.title);
    return options;
  }, [node, plan, canvas]);
  useEffect(() => {
    let canceled = false;
    const fetchReviews = () =>
      api
        .listShotReviews(seriesId, episodeId, canvasId)
        .then((data) => {
          if (!canceled) setReviews(data);
        })
        .catch((err) => {
          if (!canceled) setError(String(err));
        });
    void fetchReviews();
    const off = api.onCanvasUpdated((ev) => {
      if (ev.seriesId === seriesId && ev.episodeId === episodeId) void fetchReviews();
    });
    return () => {
      canceled = true;
      off();
    };
  }, [api, seriesId, episodeId, canvasId, canvas.revision, version]);

  const reportError = (err: unknown) =>
    setError((err instanceof Error ? err.message : String(err)).replace(/^.*?Error: /, ''));
  async function task(label: string, fn: () => Promise<void>) {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(label);
    setError('');
    try {
      await fn();
    } catch (err) {
      reportError(err);
    } finally {
      busyRef.current = false;
      setBusy('');
      setVersion((i) => i + 1);
    }
  }
  function accept(r: Result) {
    onSaved(r.episode, r.canvas);
  }
  async function mutate(ops: CanvasMutationOp[]) {
    const res = await editCanvas(canvas, ops);
    accept(res);
    return res;
  }
  async function request(): Promise<ReviewRequest> {
    if (!node) throw new Error('请选择镜头');
    const current = await waitForCanvasEdits(canvas);
    return { seriesId, episodeId, canvasId, nodeId: node.id, expectedRevision: current.revision };
  }
  function patch(patch: Partial<CanvasNode>) {
    if (!node) return;
    setError('');
    void mutate([{ type: 'updateNode', nodeId: node.id, patch }]).catch(reportError);
  }
  function savePlan(next: BlockingPlan) {
    if (node?.shotMeta) patch({ shotMeta: { ...node.shotMeta, blocking: next } });
  }
  function setFrame(path: string | null, tail: BlockingPlan['tail'] = null) {
    if (!node?.shotMeta || !plan) return;
    const next = { ...plan, keyframePath: path, tail };
    const usesFirst = node.video && (node.video.mode === 'I2v' || node.video.mode === 'Fl2va');
    patch({
      shotMeta: { ...node.shotMeta, blocking: next },
      ...(usesFirst && { video: { ...node.video!, firstFrame: path } }),
    });
    setMark(undefined);
  }
  function pickShot(id: string, next: Tab) {
    restorePlayhead.current = null;
    player.current?.pause();
    setSelected(id);
    setTab(next);
    setMark(undefined);
    setError('');
    setAdjacent(false);
  }
  async function stage(n: CanvasNode, replace: boolean) {
    await task('保存机位', async () => {
      if (replace && plan && !window.confirm('切换机位需要重新核对关键帧。已有视频会保留，继续吗？')) return;
      const { nodeId, ops } = shotWithStage(canvas, n, episode, replace ? node : undefined);
      await mutate(ops);
      setOnlyIssues(false);
      pickShot(nodeId, 'plan');
      setPicker(false);
      onNotify(replace ? '已更新机位，请核对动作和参考图' : '已添加分镜。填写表演调度后，再确认关键帧');
    });
  }
  function scan(kind: ReviewTarget) {
    void task('本机抽检', async () => {
      player.current?.pause();
      const result = await api.scanShot(await request(), kind);
      accept(result);
    });
  }
  function scanPending() {
    void task('整场抽检', async () => {
      cancelBatch.current = false;
      player.current?.pause();
      let current = await waitForCanvasEdits(canvas);
      let done = 0;
      const failed: string[] = [];
      try {
        for (const [i, item] of pending.entries()) {
          if (cancelBatch.current) break;
          setProgress(`正在抽检 ${i + 1}/${pending.length}`);
          try {
            const saved = await api.scanShot(
              { seriesId, episodeId, canvasId, nodeId: item.nodeId, expectedRevision: current.revision },
              item.target,
            );
            current = saved.canvas;
            accept(saved);
            done++;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            if (message.includes('画布已变化')) throw err;
            failed.push(current.nodes.find((n) => n.id === item.nodeId)?.title || item.nodeId);
          }
        }
        if (failed.length) setError('以下素材抽检未完成，请选中查看原因。' + failed.join('、'));
        onNotify((cancelBatch.current ? '已停止后续检查，' : '') + `已抽检 ${done} 项。请逐镜确认关键帧`);
      } finally {
        setProgress('');
      }
    });
  }
  function decide(kind: ReviewTarget, decision: Decision, note: string) {
    void task('保存复核意见', async () => {
      const result = await api.decideShot(await request(), kind, decision, note);
      accept(result);
      onNotify(decision === 'approved' ? '已记录人工确认' : '已退回，不会自动重拍');
    });
  }
  function changeVersion(takeId: string) {
    const video = player.current;
    if (video) {
      video.pause();
      restorePlayhead.current = { id: node.id, time: video.currentTime };
    }
    void mutate([{ type: 'selectTake', nodeId: node.id, takeId }]).catch((e) => {
      restorePlayhead.current = null;
      reportError(e);
    });
  }
  function seek(relative: number) {
    if (adjacent) {
      setAdjacent(false);
      window.setTimeout(() => jump(relative), 100);
      return;
    }
    jump(relative);
  }
  function jump(relative: number) {
    const video = player.current;
    if (!video || !active) return;
    video.pause();
    const start = active.edits.trimStartSec;
    video.currentTime = Math.max(start, Math.min(start + relative, active.edits.trimEndSec - 1 / active.fps));
  }
  function trim(end: number) {
    if (!active || !node?.shotMeta) return;
    const edit = active.edits;
    const endSec = Math.floor((edit.trimStartSec + end) * active.fps) / active.fps;
    if (endSec - edit.trimStartSec < 0.2) return reportError('退回后镜头过短，请手动调整出点');
    if (
      !window.confirm(
        `将本镜出点退到 ${endSec.toFixed(2)} 秒？原视频保留，后续时间线会提前。请另行核对台词和音轨。`,
      )
    )
      return;
    setPreviousEnd({ id: node.id, end: edit.trimEndSec });
    patch({ shotMeta: { ...node.shotMeta, trimEndSec: endSec } });
  }
  async function pickFile(image: boolean, title?: string) {
    const path = await api.openFile({
      title: title ?? (image ? '导入本镜定稿关键帧' : '选择本地视频'),
      filters: [
        image
          ? { name: '关键帧', extensions: ['jpg', 'jpeg', 'png', 'webp'] }
          : { name: '视频', extensions: ['mp4', 'webm', 'mov'] },
      ],
    });
    if (!path) return null;
    const file = await api.importAssetFile({
      seriesId,
      episodeId,
      target: image ? 'episode_keyframe' : 'episode_clip',
      sourcePath: path,
    });
    return file.assetPath;
  }
  function importMovie() {
    void task('导入审片', async () => {
      const path = await pickFile(false);
      if (!path) return;
      const info = await api.probeMedia(seriesId, path);
      if (!(info.width && info.height && info.fps && info.durationSec > 0)) throw new Error('视频读取失败');
      const id = 'clip-' + uuidv7().slice(-10);
      const sourceTitle = path
        .split('/')
        .at(-1)
        ?.replace(/-[a-z0-9]{6}\.[a-z0-9]+$/i, '');
      await mutate([
        {
          type: 'addNode',
          node: {
            id,
            kind: 'Video',
            title: sourceTitle || '本地审片',
            position: positionForNewNode(canvas, { x: 96, y: 110 }),
            outputPath: path,
            prompt: '本地导入',
            video: {
              mode: 'T2v',
              seed: 1,
              steps: 4,
              refImages: [],
              refAudios: [],
              nativeAudio: info.hasAudio,
              fps: info.fps,
              width: info.width,
              height: info.height,
              lengthFrames: Math.round(info.durationSec * info.fps),
            },
          },
        },
      ]);
      setOnlyIssues(false);
      pickShot(id, 'take');
    });
  }
  const guide = (motion: MotionGuide | null) => {
    if (node?.video) patch({ video: { ...node.video, motion } });
  };
  function importActionImage(frame: number) {
    void task('核对动作完成帧', async () => {
      const video = node?.video;
      if (!video?.motion || !plan?.control || !plan.keyframePath) return;
      const path = await pickFile(true, '选择同机位的动作完成图');
      if (!path) return;
      const img = new Image();
      img.src = media(path);
      await img.decode();
      const target = video.width / video.height;
      if (Math.abs(img.naturalWidth / img.naturalHeight / target - 1) > 0.06)
        throw Error('画幅与控制镜头不符');
      guide({ ...video.motion, actionGuide: { path, frame } });
      onNotify('已设置控制 F' + frame + ' 的动作完成图，请重新核对定帧');
    });
  }
  function importGuide(kind: MotionGuide['kind']) {
    void task('核对控制视频', async () => {
      if (!node?.video) return;
      if (kind === 'dialogue') {
        const sourcePath = await api.openFile({
          title: '选择本镜对白',
          filters: [{ name: '音频', extensions: ['wav', 'mp3', 'm4a', 'flac', 'ogg'] }],
        });
        if (!sourcePath) return;
        const { assetPath } = await api.importAssetFile({ seriesId, episodeId, sourcePath, target: 'episode_audio' });
        const audio = await api.probeMedia(seriesId, assetPath);
        if (!audio.hasAudio || !audio.durationSec) throw Error('音轨无法读取');
        if (Math.abs(audio.durationSec - node.video.lengthFrames / node.video.fps) > 0.08)
          onNotify('对白与本镜时长不同，请检查出入点，避免截断台词');
        guide({ kind, path: assetPath, strength: 1 });
        return;
      }
      if (kind === 'rehearsal') {
        const result = await api.prepareRehearsal(await request());
        if (!result) return;
        if (result.durationSec + 0.08 < node.video.lengthFrames / node.video.fps)
          onNotify('排练短于本镜，余下时间延用排练的最后一帧');
        guide({ kind, path: result.assetPath, strength: node.video.motion?.strength ?? 1 });
        return;
      }
      const path = await pickFile(false);
      if (!path) return;
      const meta = await api.probeMedia(seriesId, path);
      if (!meta.height || !meta.width || meta.durationSec <= 0) throw new Error('控制视频不可读');
      const ratio = meta.width / meta.height / (node.video.width / node.video.height);
      if (Math.abs(ratio - 1) > 0.06) throw new Error('控制视频画幅与本镜不符，请在预处理时匹配构图');
      if (Math.abs(meta.fps - 24) > 0.06) throw new Error('控制视频需先转为 24 fps，避免动作错位');
      if (Math.abs(meta.durationSec - node.video.lengthFrames / node.video.fps) > 0.08)
        onNotify('引导片长与镜头不同，过长会截断，过短会保持尾帧');
      guide({ kind, path, strength: node.video.motion?.strength ?? 1 });
    });
  }
  function chooseBackground(id: string) {
    if (!plan) return;
    const inherited =
      anchors.find((n) => n.id === id)?.shotMeta?.blocking?.regions?.filter((r) => r.kind === 'set') ?? [];
    const current = plan.regions ?? [];
    const regions = current.some((r) => r.kind === 'set') ? current : [...current, ...inherited].slice(0, 12);
    savePlan({ ...plan, backgroundFrom: id || null, regions });
  }
  function addRegion(region: WatchRegion) {
    if (plan && (!plan.regions || plan.regions.length < 12))
      savePlan({ ...plan, regions: [...(plan.regions ?? []), region] });
    setMark(undefined);
  }
  function still(path: string | null | undefined, alt: string) {
    return path ? (
      <img className="h-full max-h-full w-full rounded-lg object-contain" alt={alt} src={media(path)} />
    ) : (
      empty
    );
  }
  const stageButton = () => onStage(plan?.view.sceneId, plan?.view.camera.id);
  const openFrameDraft = () =>
    void task('创建定帧节点', async () => {
      const next = imageDraft(canvas, node);
      await mutate(next.ops);
      onFocus(next.id);
      onNotify('已连入片场构图。生成定帧后，回到场记选择图片并审核');
    });
  const approved = selection?.keyframe.status === 'approved';
  const Review = (kind: ReviewTarget) => {
    if (!selection) return null;
    const state = selection[kind];
    return (
      <ReviewPane
        key={node.id + kind + state.status}
        state={state}
        video={kind === 'take'}
        busy={!!busy}
        notes={selection.notes}
        errors={kind === 'keyframe' ? selection.errors : []}
        onScan={() => scan(kind)}
        onDecide={(v, note) => decide(kind, v, note)}
        onSeek={seek}
        onTrim={trim}
        onCanvas={() => onFocus(node.id)}
      />
    );
  };

  return (
    <div
      className="flex h-full min-h-0 flex-col bg-[var(--bg-canvas)] text-xs text-[var(--ink-primary)]"
      data-testid="continuity"
    >
      <header className="flex min-h-12 shrink-0 flex-wrap items-center gap-2 border-b border-[var(--line-subtle)] bg-[var(--bg-surface)] px-4 py-2">
        <ClipboardCheck size={16} />
        <span className="mr-1 font-medium">分镜与场记</span>
        <span className="text-[11px] text-[var(--ink-secondary)]">
          {shots.length} 镜 · {flags} 镜有疑点
        </span>
        <div className="ml-auto flex items-center gap-2">
          {progress ? (
            <button
              type="button"
              className="vf-btn-outline px-3 py-1.5"
              onClick={() => {
                cancelBatch.current = true;
                setProgress('本项完成后停止');
              }}
            >
              {progress} · 停止
            </button>
          ) : (
            pending.length > 0 && (
              <button
                type="button"
                disabled={!!busy}
                className="vf-btn-outline px-3 py-1.5"
                title="只检查尚未抽检或已变化的关键帧和视频，不覆盖审批"
                onClick={scanPending}
              >
                <ScanLine size={14} />
                抽检待查项 ({pending.length})
              </button>
            )
          )}
          <button className="vf-btn-outline px-3 py-1.5" onClick={stageButton}>
            <Box size={14} />
            3D 片场
          </button>
          <button className="vf-btn-dark px-3 py-1.5" disabled={!!busy} onClick={importMovie}>
            <FileVideo size={14} />
            导入审片
          </button>
          <button className="vf-btn-primary px-3 py-1.5" disabled={!!busy} onClick={() => setPicker(true)}>
            <Plus size={14} />
            从快照排镜
          </button>
          <button className="vf-btn-ghost h-8 w-8" title="关闭场记" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
      </header>
      {!!error && (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 break-words bg-[var(--err-soft)] px-4 py-2 text-[var(--err)]"
        >
          {error}
          <button type="button" onClick={() => setError('')} aria-label="关闭提示">
            <X size={15} />
          </button>
        </div>
      )}
      <div className="flex min-h-0 flex-1">
        <aside className="w-[180px] shrink-0 overflow-y-auto border-r border-[var(--line-subtle)] bg-[var(--bg-surface)] p-2 xl:w-[215px]">
          <div className="flex items-center justify-between gap-2 px-2 py-2 text-[11px] text-[var(--ink-secondary)]">
            时间线顺序
            <span className="vf-tabular">
              {episode.master.width} × {episode.master.height}
            </span>
          </div>
          {(flags > 0 || onlyIssues) && (
            <button
              type="button"
              aria-pressed={onlyIssues}
              disabled={!!busy}
              className="vf-btn-outline mb-2 w-full py-1.5 text-[11px]"
              onClick={() => {
                if (!onlyIssues) {
                  const suspect = shots.find((shot) =>
                    hasIssue(reviews.find((r) => r.nodeId === shot.node.id)),
                  );
                  if (suspect) {
                    const r = reviews.find((row) => row.nodeId === suspect.node.id);
                    pickShot(
                      suspect.node.id,
                      suspect.videoRel && ['flagged', 'rejected', 'changed'].includes(r!.take.status)
                        ? 'take'
                        : 'keyframe',
                    );
                  }
                }
                setOnlyIssues(!onlyIssues);
              }}
            >
              {onlyIssues ? '显示全部镜头' : '只看疑点 · ' + flags}
            </button>
          )}
          {shots.map((shot) => {
            const info = reviews.find((r) => r.nodeId === shot.node.id);
            if (onlyIssues && !hasIssue(info)) return null;
            const status = shot.videoRel ? info?.take : info?.keyframe;
            const poster =
              shot.node.shotMeta?.blocking?.keyframePath ??
              shot.posterRel ??
              shot.node.shotMeta?.blocking?.snapshotPath;
            return (
              <button
                key={shot.node.id}
                aria-pressed={shot.node.id === node?.id}
                disabled={!!busy}
                type="button"
                onClick={() =>
                  pickShot(
                    shot.node.id,
                    shot.videoRel ? 'take' : shot.node.shotMeta?.blocking ? 'plan' : 'keyframe',
                  )
                }
                className="mb-1 flex w-full items-center gap-2 rounded-xl border p-2 text-left transition-colors hover:bg-[var(--bg-hover)]"
                style={{
                  background: shot.node.id === node?.id ? 'var(--brand-soft)' : undefined,
                  borderColor: shot.node.id === node?.id ? 'var(--brand-border)' : 'transparent',
                }}
              >
                <div className="grid h-[60px] w-11 shrink-0 place-items-center overflow-hidden rounded-md bg-[var(--bg-canvas)]">
                  {poster ? (
                    <img className="h-full w-full object-contain" src={media(poster)} alt="" />
                  ) : shot.videoRel ? (
                    <video
                      muted
                      playsInline
                      preload="metadata"
                      className="h-full w-full object-contain"
                      src={media(shot.videoRel)}
                    />
                  ) : (
                    <Film size={14} />
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium" title={shot.node.title}>
                    {String(shot.index + 1).padStart(2, '0')} · {shot.node.title}
                  </div>
                  <div className="mt-1 truncate text-[10px] text-[var(--ink-secondary)]">
                    {shot.durSec.toFixed(2)} s ·{' '}
                    {shot.node.shotMeta?.blocking?.view.camera.name ?? '自由镜头'}
                  </div>
                  <div className="mt-1">
                    {status?.running ? '抽检中…' : <Status value={status?.status} still={!shot.videoRel} />}
                  </div>
                </div>
              </button>
            );
          })}
          {!shots.length && (
            <p className="px-2 py-3 leading-relaxed text-[var(--ink-secondary)]">
              从机位快照排镜，或导入已有视频检查。
            </p>
          )}
        </aside>
        {node && active ? (
          <>
            <main className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
              <div className="flex items-center gap-2">
                <h3 className="min-w-0 flex-1 truncate text-sm font-medium">{node.title}</h3>
                {shots.length > 1 && (
                  <button
                    type="button"
                    className="vf-btn-outline px-2.5 py-1.5 text-[11px]"
                    aria-pressed={adjacent}
                    onClick={() => {
                      setAdjacent(!adjacent);
                      setMark(undefined);
                    }}
                  >
                    {adjacent ? '回到本镜' : '相邻分镜'}
                  </button>
                )}
                <button
                  className="vf-btn-dark px-2.5 py-1.5 text-[11px]"
                  type="button"
                  onClick={() => onFocus(node.id)}
                >
                  在画布查看 <ChevronRight size={12} />
                </button>
              </div>
              <div className="flex min-h-56 flex-1 items-stretch justify-center gap-3">
                {adjacent ? (
                  [prior, active, shots[active.index + 1]].filter(Boolean).map((clip) => (
                    <Preview
                      key={clip.node.id}
                      label={`${clip.index === active.index ? '本镜' : clip.index < active.index ? '上镜' : '下镜'} · ${clip.node.title}`}
                    >
                      {clip.videoRel ? (
                        <video
                          controls
                          muted
                          preload="metadata"
                          className="h-full max-h-[55vh] w-full object-contain"
                          src={media(clip.videoRel) + '#t=' + clip.edits.trimStartSec}
                        />
                      ) : (
                        still(clip.posterRel ?? clip.node.shotMeta?.blocking?.snapshotPath, clip.node.title)
                      )}
                    </Preview>
                  ))
                ) : (
                  <>
                    {plan && (
                      <Preview
                        label={
                          compareSet
                            ? '同机位对照 · ' + anchors.find((n) => n.id === plan.backgroundFrom)?.title
                            : tab === 'take' && plan.keyframePath
                              ? '定稿构图'
                              : '片场快照 · ' + plan.view.camera.name
                        }
                      >
                        {compareSet ? (
                          <ReferenceImage
                            src={media(compareSet)}
                            alt="同机位背景参考"
                            regions={plan.regions?.filter((r) => r.kind === 'set')}
                          />
                        ) : (
                          still(
                            tab === 'take' && plan.keyframePath ? plan.keyframePath : plan.snapshotPath,
                            '机位参考',
                          )
                        )}
                      </Preview>
                    )}
                    {tab === 'take' ? (
                      <Preview label="所选视频版本">
                        {active.videoRel ? (
                          <video
                            key={active.videoRel}
                            ref={player}
                            controls
                            playsInline
                            preload="auto"
                            className="h-full w-full rounded-lg object-contain"
                            src={media(active.videoRel)}
                            onLoadedMetadata={(e) => {
                              const saved = restorePlayhead.current;
                              const first = active.edits.trimStartSec;
                              const last =
                                Math.min(active.edits.trimEndSec, e.currentTarget.duration) - 1 / active.fps;
                              e.currentTarget.currentTime =
                                saved?.id === node.id ? Math.max(first, Math.min(saved.time, last)) : first;
                              restorePlayhead.current = null;
                            }}
                            onTimeUpdate={(e) => {
                              const video = e.currentTarget;
                              if (!video.paused && video.currentTime >= active.edits.trimEndSec)
                                video.pause();
                            }}
                          />
                        ) : (
                          empty
                        )}
                      </Preview>
                    ) : tab === 'keyframe' && plan?.keyframePath ? (
                      <Preview label={mark ? '拖动选择检查区域' : '待核对的关键帧'}>
                        <ReferenceImage
                          src={media(plan.keyframePath)}
                          alt="关键帧"
                          regions={plan.regions}
                          mark={mark}
                          onRegion={addRegion}
                        />
                      </Preview>
                    ) : (
                      (!plan || plan.keyframePath) && (
                        <Preview label="当前参考">
                          {still(plan?.keyframePath ?? active.posterRel, '本镜参考')}
                        </Preview>
                      )
                    )}
                  </>
                )}
              </div>
              {tab === 'take' && active.videoRel && !adjacent && (
                <div className="flex flex-wrap items-center justify-center gap-2 text-[11px]">
                  <button type="button" className="vf-btn-outline px-2 py-1.5" onClick={() => seek(0)}>
                    定位入点
                  </button>
                  <button
                    type="button"
                    className="vf-btn-dark px-2 py-1.5"
                    onClick={() => {
                      seek(Math.max(0, active.edits.trimEndSec - active.edits.trimStartSec - 1));
                      void player.current?.play().catch(reportError);
                    }}
                  >
                    看末尾 1 秒
                  </button>
                  <button
                    type="button"
                    className="vf-btn-outline px-2 py-1.5"
                    disabled={!!busy || selection?.take.running}
                    onClick={() => {
                      const p = player.current;
                      p?.pause();
                      const time = p?.currentTime ?? active.edits.trimStartSec;
                      setRepairStart(
                        time > active.edits.trimStartSec + 0.05
                          ? time
                          : active.edits.trimStartSec + (selection?.take.scan?.suggestedEndSec ?? 0),
                      );
                    }}
                  >
                    保留原声换画面
                  </button>
                  <span className="vf-tabular text-[var(--ink-secondary)]">
                    源片段 {active.edits.trimStartSec.toFixed(2)} – {active.edits.trimEndSec.toFixed(2)} s
                  </span>
                  {previousEnd?.id === node.id && (
                    <button
                      className="vf-btn-outline px-2 py-1"
                      onClick={() => {
                        patch({ shotMeta: { ...node.shotMeta!, trimEndSec: previousEnd.end } });
                        setPreviousEnd(null);
                      }}
                    >
                      恢复原出点
                    </button>
                  )}
                </div>
              )}
              <div className="space-y-1.5 rounded-xl border border-[var(--line-subtle)] bg-[var(--bg-surface)] p-3">
                <div className="flex items-center gap-1.5 text-[11px] font-medium">
                  <Camera size={13} />
                  {plan ? plan.view.sceneName + ' · ' + plan.view.camera.name : '未绑定场景'}
                  {plan && (
                    <span className="ml-auto text-[var(--ink-secondary)]">
                      {plan.view.camera.fov}° · {plan.view.actors.filter((a) => a.visible).length} 人入画
                    </span>
                  )}
                </div>
                <p className="line-clamp-2 leading-relaxed text-[var(--ink-secondary)]">
                  {node.shotMeta?.dialogue || node.prompt || '请补充本镜台词或动作。'}
                </p>
                {tab === 'plan' &&
                  selection?.notes.map((text, i) => (
                    <p key={i} className="text-[11px] text-[var(--warn)]">
                      {text}
                    </p>
                  ))}
              </div>
            </main>
            <aside className="flex w-[315px] shrink-0 flex-col border-l border-[var(--line-subtle)] bg-[var(--bg-surface)] xl:w-[348px]">
              <div className="mx-3 mt-3 flex shrink-0 gap-1 rounded-lg bg-[var(--bg-canvas)] p-1">
                {(
                  [
                    ['plan', '调度'],
                    ['keyframe', '关键帧'],
                    ['take', '审片'],
                  ] as const
                ).map(([v, name]) => (
                  <button
                    type="button"
                    key={v}
                    aria-pressed={tab === v}
                    className="flex-1 rounded-md px-2 py-2 font-medium"
                    style={{
                      background: v === tab ? 'var(--bg-elevated)' : 'transparent',
                      color: v === tab ? 'var(--ink-primary)' : 'var(--ink-secondary)',
                    }}
                    onClick={() => {
                      setTab(v);
                      setMark(undefined);
                      setAdjacent(false);
                    }}
                  >
                    {name}
                  </button>
                ))}
              </div>
              <div
                inert={!!progress}
                key={node.id + tab}
                className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4"
              >
                {tab !== 'take' && !plan ? (
                  <div className="space-y-3 leading-relaxed">
                    <Camera size={18} />
                    <p>选择机位并绑定本镜，即可编辑说话者、视线和道具。未绑定的旧镜头仍可直接审片。</p>
                    <button className="vf-btn-primary w-full px-3 py-2" onClick={() => setPicker(true)}>
                      绑定机位
                    </button>
                  </div>
                ) : tab === 'plan' && plan ? (
                  <>
                    <div className="flex items-center gap-2">
                      <span className="min-w-0 flex-1 truncate">{plan.view.camera.name}</span>
                      <button
                        type="button"
                        className="vf-btn-outline px-2 py-1"
                        onClick={() => setPicker(true)}
                      >
                        换机位
                      </button>
                    </div>
                    <details className="space-y-2 rounded-lg border border-[var(--line-subtle)] px-3 py-2">
                      <summary className="cursor-pointer font-medium">镜头名称、台词与提示词</summary>
                      <CommitText
                        value={node.title}
                        label="镜头名称"
                        onSave={(title) => {
                          if (title) patch({ title });
                        }}
                      />
                      <CommitText
                        value={node.shotMeta?.dialogue ?? ''}
                        lines={3}
                        label="本镜台词"
                        placeholder="填写台词，选定说话者后会引用角色声线"
                        onSave={(dialogue) => patch({ shotMeta: { ...node.shotMeta!, dialogue } })}
                      />
                      <CommitText
                        value={node.prompt}
                        label="本镜提示词"
                        lines={3}
                        onSave={(prompt) => patch({ prompt })}
                      />
                      <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                        内置 Ref2va 自动引用入画角色主图和发言人的默认声线。首尾帧模式只使用定帧。
                      </p>
                    </details>
                    <PlanEditor
                      key={[node.id, plan.control?.release, node.video?.motion?.actionGuide?.frame].join('-')}
                      seriesId={seriesId}
                      plan={plan}
                      prior={prior?.node.shotMeta?.blocking}
                      node={node}
                      save={savePlan}
                      onGuide={guide}
                      importGuide={importGuide}
                      onActionImage={importActionImage}
                      onFrame={() => {
                        setTab('keyframe');
                        setAdjacent(false);
                      }}
                    />
                    <button
                      type="button"
                      className="text-[11px] text-[var(--ink-muted)] hover:underline"
                      onClick={() => {
                        if (window.confirm('解除绑定后，本镜恢复自由镜头模式，已有素材会保留。'))
                          patch({ shotMeta: { ...node.shotMeta!, blocking: null } });
                      }}
                    >
                      解除本镜的场记约束
                    </button>
                  </>
                ) : tab === 'keyframe' && plan ? (
                  <>
                    <div className="space-y-2">
                      <div className="flex items-center gap-2">
                        <span className="font-medium">定稿关键帧</span>
                        {plan.control&&<span className="text-[11px] text-[var(--ink-secondary)]">对应回剪起点 {plan.control.first} 帧</span>}
                        {approved && <CheckMark />}
                      </div>
                      <select
                        aria-label="选择定稿关键帧"
                        className="vf-select w-full px-2 py-2"
                        value={plan.keyframePath ?? ''}
                        onChange={(e) => setFrame(e.target.value || null)}
                      >
                        <option value="">选择已生成或已导入的图片</option>
                        {[...imgPaths].map(([path, name]) => (
                          <option key={path} value={path}>
                            {name}
                          </option>
                        ))}
                      </select>
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          className="vf-btn-outline flex-1 px-2 py-1.5"
                          disabled={!!busy}
                          onClick={() =>
                            void task('导入图片', async () => {
                              const path = await pickFile(true);
                              if (path) setFrame(path);
                            })
                          }
                        >
                          导入图片
                        </button>
                        <button
                          type="button"
                          className="vf-btn-dark flex-1 px-2 py-1.5"
                          disabled={!!busy}
                          onClick={openFrameDraft}
                        >
                          <ImagePlus size={14} />
                          新建定帧节点
                        </button>
                      </div>
                      {active.videoRel && (
                        <button
                          type="button"
                          className="vf-btn-outline w-full px-2 py-1.5"
                          disabled={!!busy}
                          onClick={() =>
                            void task('提取当前画面', async () => {
                              const r = await api.captureReviewFrame(await request(), false);
                              setFrame(r.assetPath);
                            })
                          }
                        >
                          取本镜入点作参考
                        </button>
                      )}
                      {plan.entry === 'continuous' && (
                        <button
                          type="button"
                          className="vf-btn-dark w-full px-2 py-1.5"
                          disabled={!!busy}
                          onClick={() =>
                            void task('提取尾帧', async () => {
                              const r = await api.captureReviewFrame(await request(), true);
                              setFrame(r.assetPath, r.tail);
                            })
                          }
                        >
                          取上镜已复核的尾帧
                        </button>
                      )}
                      {plan.keyframePath && (
                        <>
                          {(anchors.length > 0 || plan.backgroundFrom) && (
                            <label className="block text-[11px]">
                              固定背景对照
                              <select
                                aria-label="固定背景对照"
                                className="vf-select mt-1 w-full px-2 py-1.5"
                                value={plan.backgroundFrom ?? ''}
                                onChange={(e) => {
                                  chooseBackground(e.target.value);
                                  setAdjacent(false);
                                }}
                              >
                                <option value="">只检查本镜</option>
                                {plan.backgroundFrom && !reference && (
                                  <option value={plan.backgroundFrom}>原参考不可用</option>
                                )}
                                {anchors.map((n) => (
                                  <option key={n.id} value={n.id}>
                                    {n.title} · 同机位
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}
                          <p className="text-[11px] leading-relaxed text-[var(--ink-secondary)]">
                            可在参考图上框选应保持不变的区域，审片时检查变化。请避开人物走动区域。
                          </p>
                          <div className="flex gap-2">
                            {(['prop', 'set'] as const).map((k) => (
                              <button
                                key={k}
                                type="button"
                                className="vf-btn-outline flex-1 px-2 py-1.5"
                                aria-pressed={mark === k}
                                onClick={() => {
                                  setMark(mark === k ? undefined : k);
                                  setAdjacent(false);
                                }}
                              >
                                {mark === k ? '取消框选' : k === 'prop' ? '框选道具' : '框选背景'}
                              </button>
                            ))}
                          </div>
                          {plan.regions?.map((r, i) => (
                            <div key={i} className="flex items-center gap-1.5">
                              <CommitText
                                label={'检查区域 ' + (i + 1)}
                                value={r.label}
                                onSave={(label) => {
                                  if (label)
                                    savePlan({
                                      ...plan,
                                      regions: plan.regions?.map((o, j) => (i === j ? { ...o, label } : o)),
                                    });
                                }}
                              />
                              <button
                                type="button"
                                className="vf-btn-ghost p-1.5"
                                aria-label="移除区域"
                                onClick={() =>
                                  savePlan({ ...plan, regions: plan.regions?.filter((_, j) => i !== j) })
                                }
                              >
                                <X size={14} />
                              </button>
                            </div>
                          ))}
                        </>
                      )}
                    </div>
                    {selection?.inputs && <InputPreview seriesId={seriesId} inputs={selection.inputs} />}
                    {Review('keyframe')}
                  </>
                ) : (
                  <>
                    {node.takes.length > 1 && (
                      <label className="block">
                        视频版本
                        <select
                          aria-label="视频版本"
                          className="vf-select mt-1.5 w-full px-2 py-1.5"
                          value={node.selectedTakeId ?? node.takes.at(-1)?.takeId}
                          disabled={!!busy || selection?.take.running}
                          onChange={(e) => changeVersion(e.target.value)}
                        >
                          {node.takes.map((t, i) => (
                            <option key={t.takeId} value={t.takeId}>
                              版本 {i + 1} ·{' '}
                              {t.origin === 'LocalEdit'
                                ? '保留原声补画面'
                                : t.origin === 'ManualImport'
                                  ? '本地素材'
                                  : (t.steps ?? '') + ' 步 · ' + (t.seed ?? t.origin)}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    {!active.videoRel && (
                      <p className="leading-relaxed text-[var(--ink-secondary)]">
                        还没有视频。关键帧通过后，回到画布选择要生成的镜头。
                      </p>
                    )}
                    {Review('take')}
                  </>
                )}
              </div>
            </aside>
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
            <div className="rounded-2xl bg-[var(--brand-soft)] p-4 text-[var(--accent-edge)]">
              <ScanLine size={32} />
            </div>
            <h3 className="text-base font-medium">先排好人物与机位，再拍对话</h3>
            <p className="max-w-sm text-xs leading-relaxed text-[var(--ink-secondary)]">
              在 3D 片场选择双人对谈，拍摄不同机位。已有素材也可以直接导入审片。
            </p>
            <button
              className="vf-btn-primary px-4 py-2"
              onClick={views.length ? () => setPicker(true) : stageButton}
            >
              {views.length ? '从快照开始' : '打开 3D 片场'}
            </button>
          </div>
        )}
      </div>
      {repairStart !== null && active && active.videoRel && (
        <RepairDialog
          seriesId={seriesId}
          shot={active}
          otherShots={shots}
          start={repairStart}
          onImport={() => pickFile(false)}
          onClose={() => setRepairStart(null)}
          onSave={async (edit) => {
            const res = await api.repairShot(await request(), edit);
            restorePlayhead.current = {
              id: node.id,
              time: Math.max(active.edits.trimStartSec, edit.startSec - 0.5),
            };
            accept(res);
            setRepairStart(null);
            setOnlyIssues(false);
            setPreviousEnd(null);
            onNotify('本地新版本已保存，原声和原视频保留。请查看切入切出和最新抽检结果');
          }}
        />
      )}
      {picker && (
        <StagePicker
          seriesId={seriesId}
          views={views}
          initial={initialSnapshot}
          current={node}
          onPick={stage}
          onStage={stageButton}
          onClose={() => setPicker(false)}
        />
      )}
    </div>
  );
}

function CheckMark() {
  return <span className="text-[11px] text-[var(--ok)]">已锁定</span>;
}

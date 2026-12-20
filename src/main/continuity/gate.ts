import { frameDigest, mediaVersion } from './asset-key';
import { castBindings, type CastContext } from './casting';
import { createHash } from 'node:crypto';
import { stableStringify } from '@shared/ids';
import { FREE, LENS, sameCamera, planSchema, type BlockingPlan } from '@shared/staging';
import {
  backgroundFrame,
  selectedMedia,
  selectedVideo,
  shotBefore,
  type ContinuityReview,
  type Decision,
  type ReviewEntry,
  type ReviewState,
  type ReviewTarget,
  type ShotAssessment,
} from '@shared/continuity';
import type { CanvasDocument, CanvasNode } from '@shared/studio-types';

function keyOf(value: unknown) {
  return createHash('sha256').update(stableStringify(value)).digest('hex');
}

export function latestReview(review: ContinuityReview | undefined, target: ReviewTarget, key: string) {
  const last = review?.[target];
  if (target !== 'take' || last?.key === key) return last;
  return review?.takeHistory?.find((entry) => entry.key === key) ?? last;
}

export function recordReview(
  review: ContinuityReview | undefined,
  target: ReviewTarget,
  entry: ReviewEntry,
): ContinuityReview {
  if (target === 'keyframe') return { ...review, keyframe: entry };
  const prior = [...(review?.take ? [review.take] : []), ...(review?.takeHistory ?? [])];
  return { ...review, take: entry, takeHistory: prior.filter((item) => item.key !== entry.key).slice(0, 31) };
}
function upstream(node: CanvasNode, canvas: CanvasDocument) {
  return canvas.edges
    .filter((e) => e.toNodeId === node.id)
    .map((e) => {
      const n = canvas.nodes.find((x) => x.id === e.fromNodeId);
      return [
        e.fromNodeId,
        e.toChannel,
        e.toPortId,
        n && selectedMedia(n),
        n?.selectedTakeId,
        n?.directorNode?.lastPlan || n?.directorNode?.systemHint || n?.textContent || n?.prompt,
      ];
    });
}
function approvalInputs(n: CanvasNode, canvas: CanvasDocument) {
  const v = n.video;
  const plan = n.shotMeta?.blocking;
  const prior = shotBefore(canvas, n);
  const prev = prior?.shotMeta?.blocking;
  const boundary =
    prev?.view.sceneId === plan?.view.sceneId && prev && plan?.entry !== 'reset'
      ? [
          prior?.id,
          prev.view.axis,
          prev.view.side,
          prev.props.map((p) => [p.id, p.end]),
          prev.view.actors.map((a) => [a.id, a.pos]),
        ]
      : null;
  return {
    plan,
    boundary,
    background: backgroundFrame(canvas, n),
    prompt: n.prompt,
    dialogue: n.shotMeta?.dialogue,
    entityIds: n.entityIds,
    ...(n.characterCast!=null?{characterCast:n.characterCast}:{}),
    lock: n.consistencyLock ?? canvas.consistencyLock,
    style: n.stylePresets,
    mode: v?.mode,
    first: v?.firstFrame,
    last: v?.lastFrame,
    refs: v?.refImages,
    audios: v?.refAudios,
    native: v?.nativeAudio,
    motion: v?.motion,
    width: v?.width,
    height: v?.height,
    fps: v?.fps,
    length: v?.lengthFrames,
    workflow: v?.customWorkflowJson,
    upstream: upstream(n, canvas),
  };
}
export function takeSignature(n: CanvasNode, canvas: CanvasDocument, root: string) {
  const take = n.takes.find((t) => t.takeId === n.selectedTakeId) ?? n.takes.at(-1);
  const meta = n.shotMeta;
  return keyOf({
    input: approvalInputs(n, canvas),
    id: n.id,
    video: selectedVideo(n),
    media: mediaVersion(root, selectedVideo(n)),
    reference: frameDigest(root, meta?.blocking?.keyframePath),
    background: meta?.blocking?.backgroundFrom ? frameDigest(root, backgroundFrame(canvas, n)) : undefined,
    take: take?.modelId === 'source-clip' ? undefined : take?.takeId,
    digest: take?.modelId === 'source-clip' ? undefined : take?.outputDigest,
    trimStart: meta?.trimStartSec ?? n.video?.trimStartSec,
    trimEnd: meta?.trimEndSec,
    speed: meta?.speed,
    filter: meta?.colorFilter,
  });
}
export function reviewKey(
  n: CanvasNode,
  canvas: CanvasDocument,
  root: string,
  kind: ReviewTarget,
  context?: CastContext,
) {
  if (kind === 'take') return takeSignature(n, canvas, root);
  const v = n.video,
    plan = n.shotMeta?.blocking;
  const cast = castBindings(n, canvas, context);
  const files = [
    backgroundFrame(canvas, n),
    plan?.keyframePath,
    plan?.snapshotPath,
    v?.firstFrame,
    v?.lastFrame,
    v?.motion?.path,
    v?.motion?.audioPath,
    v?.motion?.actionGuide?.path,
    ...(v?.refImages ?? []),
    ...(v?.refAudios ?? []),
    ...cast.refs.flatMap((r) => [r.image, r.voice]),
    ...canvas.edges
      .filter((e) => e.toNodeId === n.id && e.fromChannel !== 'Text')
      .map((e) => {
        const node = canvas.nodes.find((a) => a.id === e.fromNodeId);
        return node && selectedMedia(node);
      }),
  ];
  return keyOf({
    input: approvalInputs(n, canvas),
    cast,
    reuse: reuseWarnings(n, canvas, root),
    assets: [...new Set(files.filter(Boolean))].map((rel) => mediaVersion(root, rel)),
  });
}
function checkEntry(entry: ReviewEntry | undefined, key: string, available: boolean): ReviewState {
  if (!available) return { status: 'missing' };
  if (!entry) return { status: 'pending' };
  if (entry.key !== key) return { status: 'changed' };
  return {
    status: entry.decision ?? (entry.scan?.alerts.length ? 'flagged' : entry.scan ? 'clear' : 'pending'),
    scan: entry.scan,
    note: entry.note,
  };
}

function reuseWarnings(n: CanvasNode, canvas: CanvasDocument, root: string): string[] {
  const meta = n.shotMeta,
    plan = meta?.blocking;
  if (!meta || !plan?.keyframePath) return [];
  const hash = frameDigest(root, plan.keyframePath);
  if (!hash) return [];
  const warnings = new Set<string>();
  for (const other of canvas.nodes) {
    if (other.kind !== 'Video' || !other.shotMeta || other.shotMeta.shotIndex >= meta.shotIndex) continue;
    const prior = other.shotMeta.blocking;
    if (
      !prior?.keyframePath ||
      prior.view.sceneId !== plan.view.sceneId ||
      frameDigest(root, prior.keyframePath) !== hash
    )
      continue;
    if (!sameCamera(prior.view, plan.view)) warnings.add('当前关键帧曾用于另一机位，请核对是否选错构图');
    const changed = plan.props.filter((p) =>
      prior.props.some((a) => a.id === p.id && a.start.trim() !== p.start.trim()),
    );
    if (changed.length)
      warnings.add(
        '同图复用，但' +
          changed.map((p) => p.name).join('、') +
          '的初始状态已改变。请确认画面中的道具也已更新',
      );
  }
  return [...warnings];
}

function restrictions(n: CanvasNode, plan: BlockingPlan, canvas: CanvasDocument, root: string) {
  const errors: string[] = [],
    notes = reuseWarnings(n, canvas, root);
  const { actors, props, axis, side, referenceSide } = plan.view;
  if (plan.backgroundFrom) {
    if (!frameDigest(root, backgroundFrame(canvas, n)))
      errors.push('同机位背景图已变化或缺失，请重新选择对照镜头');
    if (!plan.regions?.some((r) => r.kind === 'set')) errors.push('请选择要对照的固定背景区域');
  }
  const previous = shotBefore(canvas, n);
  const before = previous?.shotMeta?.blocking;
  const adjacent = before && before.view.sceneId === plan.view.sceneId && plan.entry !== 'reset';
  const video = n.video;
  if (video && Math.abs(video.width / video.height / (plan.view.width / plan.view.height) - 1) > 0.05)
    errors.push('片场快照与镜头画幅不一致，请重新构图');
  if (axis && side === 0 && plan.entry !== 'insert') notes.push('相机落在对话轴线上');
  const reversed = before?.view.axis?.[0] === axis?.[1] && before?.view.axis?.[1] === axis?.[0];
  const same = before?.view.axis?.[0] === axis?.[0] && before?.view.axis?.[1] === axis?.[1];
  if (
    axis &&
    plan.entry !== 'reset' &&
    (side * referenceSide < 0 ||
      (adjacent && (same || reversed) && side * before.view.side * (reversed ? -1 : 1) < 0))
  )
    notes.push('机位越轴，检查左右关系与视线方向');
  if (!actors.some((a) => a.visible) && plan.entry !== 'insert' && actors.length)
    notes.push('人物均在画外，若为特写可改用插入镜');
  const ids = new Set(actors.map((a) => a.id));
  const available = new Set([...ids, ...props.map((p) => p.id), FREE, LENS]);
  if (plan.control) {
    const ctl = plan.control,
      motion = n.video?.motion;
    const action = motion?.actionGuide;
    if (action) {
      if (action.frame <= ctl.first || action.frame >= ctl.last)
        errors.push('动作完成帧不在本镜主定帧之后的保留区间');
      const digest = frameDigest(root, action.path);
      if (
        !digest ||
        digest === frameDigest(root, plan.snapshotPath) ||
        digest === frameDigest(root, plan.keyframePath)
      )
        errors.push('动作完成帧缺失或与主定帧、白模重复');
    }
    if (
      !motion ||
      !n.video ||
      n.video.fps !== 24 ||
      motion.anchorFrame !== ctl.first ||
      (motion.kind !== 'depth' && motion.kind !== 'pose') ||
      motion.path !== ctl[motion.kind] ||
      Math.abs(n.video.width - plan.view.width) > 1 ||
      Math.abs(n.video.height - plan.view.height) > 1 ||
      n.video.lengthFrames < ctl.last ||
      (ctl.length !== undefined && ctl.length !== n.video.lengthFrames)
    )
      errors.push('预演控制或尺寸已经变化，请重新拆镜');
    notes.push('按预演核对视线、指尖和道具交接，确认后再放行');
  }
  const first = plan.beats[0];
  if (!first || first.startSec !== 0) errors.push('第一个动作必须从 0 秒开始');
  for (const [i, beat] of plan.beats.entries()) {
    if (i > 0 && beat.startSec <= plan.beats[i - 1].startSec) errors.push('动作时间必须严格递增');
    if (video && beat.startSec >= video.lengthFrames / video.fps) errors.push('动作时间超出镜头时长');
    if (beat.speakerId && !ids.has(beat.speakerId)) errors.push('说话角色不在当前片场');
    if (beat.listenerId && (!ids.has(beat.listenerId) || beat.listenerId === beat.speakerId))
      errors.push('请指定与说话人不同的听者');
    const g = beat.gesture;
    if (g && (!ids.has(g.actorId) || !props.some((p) => p.id === g.targetId)))
      errors.push('手部动作的演员或道具已不在片场');
    for (const [who, what] of Object.entries(beat.looks)) {
      if (!ids.has(who) || !available.has(what) || who === what)
        errors.push('视线目标无效，请重选角色或物体');
    }
  }
  if (adjacent) {
    for (const prop of plan.props) {
      const prior = before.props.find((p) => p.id === prop.id);
      if (prior?.end.trim() && prior.end.trim() !== prop.start.trim())
        notes.push(
          `${prop.name} 的交接不一致，前镜结束为「${prior.end}」，本镜开始为「${prop.start || '未标记'}」`,
        );
    }
    for (const a of actors) {
      const old = before.view.actors.find((actor) => actor.id === a.id);
      if (old && Math.hypot(a.pos[0] - old.pos[0], a.pos[2] - old.pos[2]) > 0.32)
        notes.push(a.name + ' 的站位变化超过 32 厘米，请确认走位');
    }
  }
  if (plan.entry === 'continuous') {
    if (!previous || !before || before.view.sceneId !== plan.view.sceneId)
      errors.push('续拍需要同一片场的上一镜');
    else {
      if (!sameCamera(before.view, plan.view)) errors.push('续拍机位与前镜不同，请换用同机位或改为切镜');
      if (
        !plan.tail ||
        plan.tail.nodeId !== previous.id ||
        plan.tail.signature !== takeSignature(previous, canvas, root) ||
        plan.tail.path !== plan.keyframePath
      )
        errors.push('请先复核上一镜的尾段，再提取合格尾帧');
    }
  }
  return { errors: [...new Set(errors)], notes: [...new Set(notes)] };
}
export function assessShot(
  n: CanvasNode,
  canvas: CanvasDocument,
  root: string,
  context?: CastContext,
): ShotAssessment {
  const plan = n.shotMeta?.blocking;
  const result = plan ? restrictions(n, plan, canvas, root) : { errors: [], notes: [] };
  if(plan&&context)result.errors.push(...(castBindings(n,canvas,context).errors??[]));
  const keyframe = checkEntry(
    n.review?.keyframe,
    reviewKey(n, canvas, root, 'keyframe', context),
    !!plan?.keyframePath,
  );
  const key = takeSignature(n, canvas, root);
  const take = checkEntry(latestReview(n.review, 'take', key), key, !!selectedVideo(n));
  if (plan) {
    if (!plan.keyframePath) result.errors.push('未指定写实关键帧，请在场记中导入或选择图片');
    else if (
      plan.keyframePath === plan.snapshotPath ||
      (frameDigest(root, plan.keyframePath) &&
        frameDigest(root, plan.keyframePath) === frameDigest(root, plan.snapshotPath))
    )
      result.errors.push('请使用定稿关键帧，不要把片场白模直接送入视频生成');
    else if (!frameDigest(root, plan.keyframePath))
      result.errors.push('关键帧文件缺失、格式不支持或大于 64 MB');
    if (plan.entry === 'continuous') {
      const previous = shotBefore(canvas, n);
      if (previous && gateForOutput(previous, canvas, root)) result.errors.push('上一镜还没有通过视频复核');
    }
  }
  return { nodeId: n.id, errors: result.errors, notes: result.notes, keyframe, take };
}

export function decideReview(
  n: CanvasNode,
  canvas: CanvasDocument,
  root: string,
  kind: ReviewTarget,
  decision: Decision,
  reason: string,
  context?: CastContext,
): ContinuityReview {
  const result = assessShot(n, canvas, root, context);
  if (kind === 'keyframe' && !n.shotMeta?.blocking) throw new Error('请先指定机位');
  if (decision === 'approved' && kind === 'keyframe' && result.errors.length)
    throw new Error(result.errors.join('；'));
  if (result[kind].status === 'missing') throw new Error('缺少可审核的素材');
  if (decision === 'approved' && !reason.trim() && (result.notes.length || result[kind].scan?.alerts.length))
    throw new Error('场记发现疑点，请复核并填写放行说明');
  const entry: ReviewEntry = {
    key: reviewKey(n, canvas, root, kind, context),
    decision,
    note: reason.trim(),
    decidedAt: new Date().toISOString(),
    scan: result[kind].scan,
  };
  return recordReview(n.review, kind, entry);
}

export function gateForOutput(n: CanvasNode, canvas: CanvasDocument, root: string): string | null {
  const plan = n.shotMeta?.blocking;
  if (!plan && !n.review?.take) return null;
  const key = takeSignature(n, canvas, root);
  const result = checkEntry(latestReview(n.review, 'take', key), key, true);
  if (!plan && result.status !== 'rejected') return null;
  if (!selectedVideo(n) || !mediaVersion(root, selectedVideo(n))) return `「${n.title}」没有可用视频`;
  const check = plan && restrictions(n, plan, canvas, root);
  const clear = result.status === 'clear' && check && !check.notes.length && !check.errors.length;
  return result.status === 'approved' || clear
    ? null
    : `「${n.title}」${result.status === 'rejected' ? '已标记重拍，' : ''}请到场记复核所选视频，确认尾段和调度`;
}
export function gateForGeneration(
  n: CanvasNode,
  canvas: CanvasDocument,
  root: string,
  context?: CastContext,
): string[] {
  const errors: string[] = n.shotMeta?.blocking?[]:[...(castBindings(n,canvas,context).errors??[])];
  const plan = n.shotMeta?.blocking;
  if (plan) {
    if (!planSchema.safeParse(plan).success) return ['分镜调度数据无效'];
    const status = assessShot(n, canvas, root, context);
    errors.push(...status.errors);
    if (status.keyframe.status !== 'approved')
      errors.push(
        status.keyframe.status === 'changed'
          ? '构图、参考或调度已变更，请重新审核关键帧'
          : '请先在场记完成关键帧审核',
      );
  }
  for (const edge of canvas.edges.filter((e) => e.toNodeId === n.id && e.toChannel === 'Video')) {
    const parent = canvas.nodes.find((p) => p.id === edge.fromNodeId);
    if (!parent) continue;
    const blocked = gateForOutput(parent, canvas, root);
    if (blocked) errors.push(blocked);
  }
  return errors;
}

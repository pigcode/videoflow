import { Worker } from 'node:worker_threads';
import { join } from 'node:path';
import {
  backgroundFrame,
  selectedVideo,
  shotBefore,
  type ReviewRequest,
  type ReviewTarget,
  type Inspection,
  type Decision,
  type ShotAssessment,
} from '@shared/continuity';
import type { CanvasDocument, CanvasNode, FfmpegStatus } from '@shared/studio-types';
import { timelineSpans } from '@shared/timeline';
import { extractClipBoundary, frameFileName, probeMedia } from '../media/ffmpeg';
import { resolveAssetAbsPath, type StudioStore, writeFileAtomic } from '../studio/store';
import { sameCamera } from '@shared/staging';
import { castBindings, type CastContext } from './casting';
import { resolveNodeInputs } from '../orders/fingerprint';
import {
  assessShot,
  decideReview,
  gateForOutput,
  reviewKey,
  takeSignature,
  latestReview,
  recordReview,
} from './gate';
import type { ScanSpec } from './scan';

type Updated = Awaited<ReturnType<StudioStore['updateReview']>>;
type Key = Omit<ReviewRequest, 'expectedRevision'>;
interface ReviewEnvironment {
  store: StudioStore;
  models: string;
  workerPath?: string;
  getMedia: () => Promise<FfmpegStatus>;
  notify: (request: Key) => void;
}
function assertFresh(req: ReviewRequest, canvas: CanvasDocument) {
  if (canvas.revision !== req.expectedRevision) throw new Error('画布已变化，请刷新分镜后再操作');
}
export class ReviewService {
  private busy = new Map<string, Promise<Updated>>();
  private errors = new Map<string, string>();
  private tail: Promise<unknown> = Promise.resolve();
  private worker?: Worker;
  private stopped = false;
  constructor(private env: ReviewEnvironment) {}
  private key(req: Key, target: ReviewTarget) {
    return JSON.stringify([req.seriesId, req.episodeId, req.canvasId, req.nodeId, target]);
  }
  getStatus(req: Key, canvas: CanvasDocument, node: CanvasNode, context: CastContext): ShotAssessment {
    const result = assessShot(node, canvas, this.env.store.requireSeriesRoot(req.seriesId), context);
    if (node.shotMeta?.blocking) {
      const refs = resolveNodeInputs(node, canvas, context);
      const cast = castBindings(node, canvas, context);
      const frame = node.shotMeta.blocking.keyframePath;
      const pictures = refs.refImages.map((path, i) => ({
        slot: 'Picture ' + (i + 1),
        path,
        name:
          refs.anchorIndex === i
            ? '第 0 帧引导'
            : path === frame
              ? '定稿构图'
              : (cast.refs.find((r) => r.image === path)?.name ?? '参考图'),
      }));
      const paired = node.video?.mode === 'Fl2va' || node.video?.mode === 'I2v';
      result.inputs = {
        prompt: refs.effectivePrompt,
        pictures: paired
          ? [refs.firstFrame, refs.lastFrame].flatMap((path, i) =>
              path ? [{ slot: i ? '尾帧' : '首帧', path, name: path === frame ? '定稿构图' : '帧参考' }] : [],
            )
          : pictures,
        voices: refs.refAudios.map((path, i) => ({
          slot: 'Audio ' + (i + 1),
          path,
          name: cast.refs.find((r) => r.voice === path)?.name ?? '声线参考',
        })),
      };
    }
    for (const kind of ['keyframe', 'take'] as const) {
      const key = this.key(req, kind);
      result[kind].running = this.busy.has(key);
      result[kind].error = this.errors.get(key);
    }
    return result;
  }
  async list(s: string, e: string, c: string) {
    const [canvas, context] = await Promise.all([
      this.env.store.getCanvas(s, e, c),
      this.env.store.generationContext(s),
    ]);
    return canvas.nodes
      .filter((n) => n.kind === 'Video' && n.stage3d?.role !== 'move')
      .map((n) =>
        this.getStatus({ seriesId: s, episodeId: e, canvasId: c, nodeId: n.id }, canvas, n, context),
      );
  }
  async decide(req: ReviewRequest, target: ReviewTarget, decision: Decision, note: string) {
    const { seriesId: s, episodeId: e, canvasId: c, nodeId: id } = req;
    if (this.busy.has(this.key(req, target))) throw new Error('正在抽检，请等待结果');
    const root = this.env.store.requireSeriesRoot(s);
    const context = await this.env.store.generationContext(s);
    if (target === 'keyframe' && decision === 'approved') {
      const doc = await this.env.store.getCanvas(s, e, c);
      assertFresh(req, doc);
      const plan = doc.nodes.find((x) => x.id === id)?.shotMeta?.blocking;
      if (plan?.keyframePath) {
        const { ffprobePath } = await this.env.getMedia();
        if (ffprobePath) {
          const info = await probeMedia(ffprobePath, resolveAssetAbsPath(root, plan.keyframePath));
          if (!info.width || !info.height) throw new Error('无法读取关键帧，请选择可解码的图片');
          if (Math.abs(info.width / info.height / (plan.view.width / plan.view.height) - 1) > 0.06)
            throw new Error('关键帧与片场画幅不符，请重新构图或裁剪后再审核');
        }
      }
    }
    const updated = await this.env.store.updateReview(s, e, c, id, (n, doc) => {
      assertFresh(req, doc);
      const current = assessShot(n, doc, root, context)[target];
      if (decision === 'approved' && !current.scan && !note.trim())
        throw new Error('请先执行抽检，或填写人工检查说明');
      return decideReview(n, doc, root, target, decision, note, context);
    });
    this.env.notify(req);
    return updated;
  }
  scan(req: ReviewRequest, target: ReviewTarget, automatic = false): Promise<Updated> {
    const key = this.key(req, target);
    const active = this.busy.get(key);
    if (active) return automatic ? active.catch(() => {}).then(() => this.scan(req, target, true)) : active;
    this.errors.delete(key);
    const job = this.tail
      .catch(() => {})
      .then(() => this.inspect(req, target, automatic))
      .catch((error) => {
        this.errors.set(key, error instanceof Error ? error.message : String(error));
        throw error;
      })
      .finally(() => {
        this.busy.delete(key);
        this.env.notify(req);
      });
    this.tail = job;
    this.busy.set(key, job);
    this.env.notify(req);
    return job;
  }
  private async invoke(spec: ScanSpec) {
    if (this.stopped) throw new Error('场记已停止');
    if (!this.env.workerPath) return (await import('./scan')).scanMedia(spec);
    const file = this.env.workerPath;
    return new Promise<Inspection>((resolve, reject) => {
      const worker = (this.worker = new Worker(file, { workerData: spec }));
      const timeout = setTimeout(() => {
        worker.postMessage('abort');
        reject(new Error('场记抽检超时，可缩短片段再试'));
      }, 300_000);
      worker.once('message', ({ report, error }: { report?: Inspection; error?: string }) => {
        if (report) resolve(report);
        else reject(new Error(error || '检查失败'));
      });
      worker.once('error', reject);
      worker.once('exit', () => {
        clearTimeout(timeout);
        if (this.worker === worker) this.worker = undefined;
        reject(new Error('场记进程已退出'));
      });
    });
  }
  private async inspect(req: ReviewRequest, target: ReviewTarget, automatic: boolean) {
    if (this.stopped) throw new Error('场记已停止');
    const { seriesId: s, episodeId: e, canvasId: c, nodeId: id } = req;
    const { store } = this.env;
    const root = store.requireSeriesRoot(s);
    const [doc, context] = await Promise.all([store.getCanvas(s, e, c), store.generationContext(s)]);
    if (!automatic) assertFresh(req, doc);
    const n = doc.nodes.find((node) => node.kind === 'Video' && node.id === id);
    if (!n) throw new Error('镜头已被移除');
    const plan = n.shotMeta?.blocking;
    const key = reviewKey(n, doc, root, target, context);
    const still = target === 'keyframe';
    const path = still ? plan?.keyframePath : selectedVideo(n);
    if (!path) throw new Error(still ? '请先指定关键帧' : '请先导入或生成视频');
    const ff = await this.env.getMedia();
    if (!ff.ffmpegPath || !ff.ffprobePath) throw new Error('请在本地媒体设置中启用 FFmpeg 和 FFprobe');
    const ep = await store.getEpisode(s, e);
    const span = timelineSpans(ep, doc).find((x) => x.node.id === id);
    const background = backgroundFrame(doc, n);
    if (plan?.backgroundFrom && (!background || !plan.regions?.some((r) => r.kind === 'set')))
      throw new Error('请指定同机位对照镜头并框选至少一个固定背景区域');
    const spec: ScanSpec = {
      source: resolveAssetAbsPath(root, path),
      models: this.env.models,
      ffmpeg: ff.ffmpegPath,
      ffprobe: ff.ffprobePath,
      plan,
      image: still,
      background: background ? resolveAssetAbsPath(root, background) : undefined,
      reference: !still && plan?.keyframePath ? resolveAssetAbsPath(root, plan.keyframePath) : undefined,
      start: span?.edits.trimStartSec,
      end: span?.edits.trimEndSec,
    };
    const report = await this.invoke(spec);
    if (this.stopped) throw new Error('场记已停止');
    const after = await store.generationContext(s);
    return store.updateReview(s, e, c, id, (current, canvas) => {
      if (key !== reviewKey(current, canvas, root, target, after))
        throw new Error('扫描期间切换了版本或修改了剪辑点，请重新抽检');
      const prior = latestReview(current.review, target, key);
      const keep =
        prior?.key === key &&
        (prior.decision === 'rejected' ||
          !report.alerts.length ||
          JSON.stringify(prior.scan?.alerts) === JSON.stringify(report.alerts));
      return recordReview(current.review, target, { ...(keep ? prior : {}), key, scan: report });
    });
  }
  async capture(req: ReviewRequest, fromPrevious: boolean) {
    const { store } = this.env;
    const { seriesId: s, episodeId: e, canvasId: c, nodeId: id } = req;
    const root = store.requireSeriesRoot(s);
    const [ep, doc, ff] = await Promise.all([
      store.getEpisode(s, e),
      store.getCanvas(s, e, c),
      this.env.getMedia(),
    ]);
    assertFresh(req, doc);
    const n = doc.nodes.find((v) => v.id === id);
    if (!n || !ff.ffmpegPath) throw new Error('找不到镜头或 FFmpeg');
    const source = fromPrevious ? shotBefore(doc, n) : n;
    if (!source) throw new Error('没有上一镜');
    const span = timelineSpans(ep, doc).find((v) => v.node.id === source.id);
    if (!span?.videoRel) throw new Error('该镜头还没有可用的视频');
    if (fromPrevious) {
      const warning = gateForOutput(source, doc, root);
      if (warning) throw new Error(warning);
      const prev = source.shotMeta?.blocking;
      if (!prev || !n.shotMeta?.blocking || !sameCamera(prev.view, n.shotMeta.blocking.view))
        throw new Error('续拍仅适用于同场景同机位。正反打应使用当前机位定帧');
    }
    const signature = takeSignature(source, doc, root);
    const file = frameFileName(signature, fromPrevious ? Math.max(0, span.durSec - 1 / ep.master.fps) : 0);
    const assetPath = `episodes/${e}/assets/keyframes/${file}`;
    const bytes = await extractClipBoundary(
      ff.ffmpegPath,
      {
        id: source.id,
        videoPath: resolveAssetAbsPath(root, span.videoRel),
        durationSec: span.durSec,
        ...span.edits,
      },
      ep.master,
      fromPrevious ? 'last' : 'first',
      false,
    );
    await writeFileAtomic(resolveAssetAbsPath(root, assetPath), bytes);
    return { assetPath, tail: fromPrevious ? { nodeId: source.id, signature, path: assetPath } : null };
  }
  stop() {
    this.stopped = true;
    this.worker?.postMessage('abort');
  }
}
export function makeReviews(env: Omit<ReviewEnvironment, 'models'>, resourcesDir: string) {
  return new ReviewService({ ...env, models: join(resourcesDir, 'continuity') });
}

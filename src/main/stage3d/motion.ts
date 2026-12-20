import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { mkdir, writeFile, rm, mkdtemp } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { uuidv7 } from '@shared/ids';
import type { FfmpegStatus } from '@shared/studio-types';
import { placeCameraMove, placePerformance, type MoveRequest } from '@shared/stage-publish';
import { validatePerformance } from '@shared/acting/score';
import type { Stage3DScene } from '@shared/staging';
import { splitAction } from '@shared/stage-tools';
import { resolveAssetAbsPath, type StudioStore } from '../studio/store';
import { probeMedia, videoEncoderArgs } from '../media/ffmpeg';
import { loadStage3DScene } from './service';

type Task = {
  req: MoveRequest;
  owner: number;
  next: number;
  folder: string;
  closing: boolean;
  sceneKey?: string;
  ff: FfmpegStatus;
  timer: ReturnType<typeof setTimeout>;
  detach: () => void;
};
const run = promisify(execFile);
const rate = 24;
function checkBytes(frame: Uint8Array) {
  if (
    !(frame instanceof Uint8Array) ||
    frame.length < 10 ||
    frame.length > 8 * 1024 * 1024 ||
    frame[0] !== 255 ||
    frame[1] !== 216
  )
    throw new Error('运镜帧格式无效');
}
function playKey(scene: Stage3DScene) {
  const { actors, lights, environment, cameras, performance, camera } = scene;
  return JSON.stringify({ actors, lights, environment, camera, cameras, performance });
}
export class MoveRecorder {
  private active = new Map<string, Task>();
  constructor(private store: StudioStore) {}
  async start(owner: number, req: MoveRequest, ff: FfmpegStatus, watch: (stop: () => void) => () => void) {
    if (!ff.ffmpegPath || !ff.ffprobePath || !ff.preferredEncoder)
      throw new Error('录制需要 FFmpeg、FFprobe 和 H.264 编码器，请检查本机媒体设置');
    if ([...this.active.values()].some((x) => x.owner === owner)) throw new Error('另一次录制尚未完成');
    const root = this.store.requireSeriesRoot(req.seriesId);
    await this.store.getCanvas(req.seriesId, req.episodeId, req.canvasId);
    const scene = await loadStage3DScene(join(root, 'episodes', req.episodeId), req.sceneId);
    const { a, b, seconds } = splitAction(scene);
    if (req.acting) {
      const score = scene.performance;
      if (
        !score ||
        score.id !== req.acting.id ||
        Math.round(score.seconds * rate) !== req.frames ||
        score.dialogue !== req.acting.audio
      )
        throw new Error('请保存表演，再录制这个版本');
      const errors = validatePerformance(scene, score);
      if (errors.length) throw new Error(errors.join('，'));
      if (req.acting.audio) {
        if (
          !req.acting.audio.startsWith('episodes/' + req.episodeId + '/assets/audio/') ||
          !/[.](?:wav|mp3|m4a|ogg|flac|aac)$/i.test(req.acting.audio)
        )
          throw new Error('表演对白需要先导入本集的音频目录');
        resolveAssetAbsPath(root, req.acting.audio);
      }
    } else if (
      a.id === b.id ||
      req.from !== a.id ||
      req.to !== b.id ||
      Math.round(seconds * rate) !== req.frames
    )
      throw new Error('请先保存有效的运镜起止机位与时长');
    const id = uuidv7(),
      folder = await mkdtemp(join(tmpdir(), 'videoflow-shot-'));
    const dispose = () => {
      void this.cancel(owner, id);
    };
    this.active.set(id, {
      req,
      sceneKey: req.acting ? playKey(scene) : undefined,
      folder,
      owner,
      next: 0,
      ff,
      closing: false,
      detach: watch(dispose),
      timer: setTimeout(dispose, 180000),
    });
    return id;
  }
  private require(owner: number, id: string) {
    const task = this.active.get(id);
    if (!task || task.owner !== owner || task.closing) throw new Error('运镜已关闭，请重新录制');
    task.timer.refresh();
    return task;
  }
  async put(owner: number, id: string, index: number, rgb: Uint8Array, depth: Uint8Array) {
    const t = this.require(owner, id);
    if (t.next !== index || index >= t.req.frames) throw new Error('运镜帧顺序错误');
    checkBytes(rgb);
    checkBytes(depth);
    const n = index.toString().padStart(4, '0');
    await Promise.all([
      writeFile(join(t.folder, `color-${n}.jpg`), rgb),
      writeFile(join(t.folder, `distance-${n}.jpg`), depth),
    ]);
    t.next++;
  }
  async finish(owner: number, id: string) {
    const t = this.require(owner, id);
    if (t.next !== t.req.frames) throw new Error('录制未完成，请重试');
    t.closing = true;
    const { seriesId, episodeId, canvasId, sceneId, width, height, frames } = t.req;
    const root = this.store.requireSeriesRoot(seriesId);
    const files = {
      width,
      height,
      frames,
      videoPath: `episodes/${episodeId}/assets/clips/desk-${id}.mp4`,
      depthPath: `episodes/${episodeId}/assets/clips/depth-${id}.mp4`,
    };
    const encode = async (pattern: string, rel: string) => {
      const output = resolveAssetAbsPath(root, rel);
      const audio = pattern === 'color' ? t.req.acting?.audio : undefined;
      const sound = audio
        ? [
            '-i',
            resolveAssetAbsPath(root, audio),
            '-map',
            '0:v:0',
            '-map',
            '1:a:0',
            '-af',
            'apad,atrim=duration=' + frames / rate,
            '-c:a',
            'aac',
            '-b:a',
            '192k',
          ]
        : ['-an'];
      await mkdir(dirname(output), { recursive: true });
      await run(
        t.ff.ffmpegPath!,
        [
          '-v',
          'error',
          '-nostdin',
          '-framerate',
          String(rate),
          '-start_number',
          '0',
          '-i',
          join(t.folder, pattern + '-%04d.jpg'),
          ...sound,
          '-t',
          String(frames / rate),
          '-vf',
          'scale=out_range=tv:out_color_matrix=bt709,setsar=1',
          '-colorspace',
          'bt709',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          ...videoEncoderArgs(t.ff.preferredEncoder).map((a) => (t.req.acting && a === '4M' ? '16M' : a)),
          '-movflags',
          '+faststart',
          output,
        ],
        { timeout: 110000, windowsHide: true },
      );
      const info = await probeMedia(t.ff.ffprobePath!, output);
      if (
        info.width !== width ||
        info.height !== height ||
        info.videoCodec !== 'h264' ||
        Math.abs(info.durationSec * rate - frames) > 0.51
      )
        throw new Error('录制画幅、帧数或编码不符合预期');
    };
    try {
      await encode('color', files.videoPath);
      await encode('distance', files.depthPath);
      if (!this.active.has(id)) throw new Error('录制已中止');
      const scene = await loadStage3DScene(join(root, 'episodes', episodeId), sceneId);
      const { a, b } = splitAction(scene);
      if (t.req.acting) {
        if (t.sceneKey !== playKey(scene)) throw new Error('录制过程中片场或表演已变更，请重新录制');
      } else if (a.id !== t.req.from || b.id !== t.req.to) throw new Error('录制中起止机位已更改');
      const canvas = await this.store.getCanvas(seriesId, episodeId, canvasId);
      const { ops, ...result } = t.req.acting
        ? placePerformance(canvas, scene, files, t.req.acting)
        : placeCameraMove(canvas, scene, files);
      await this.store.mutateCanvas(seriesId, episodeId, canvas.revision, ops, canvasId);
      return { ...result, ...files, seriesId, episodeId };
    } catch (error) {
      await Promise.all(
        [files.videoPath, files.depthPath].map((p) => rm(resolveAssetAbsPath(root, p), { force: true })),
      );
      throw error;
    } finally {
      await this.cancel(owner, id);
    }
  }
  async cancel(owner: number, id: string) {
    const t = this.active.get(id);
    if (!t || t.owner !== owner) return;
    this.active.delete(id);
    clearTimeout(t.timer);
    t.detach();
    await rm(t.folder, { force: true, recursive: true });
  }
}

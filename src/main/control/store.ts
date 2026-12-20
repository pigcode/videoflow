import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile, copyFile, rm, rename, readdir } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { uuidv7 } from '@shared/ids';
import { type Stage3DScene } from '@shared/staging';
import type { FfmpegStatus } from '@shared/studio-types';
import { planShots, renderSize, type ControlShot } from '@shared/control/plan';
import {
  streams,
  type TransferRequest,
  type PassData,
  type TransferRecord,
  type ShotFiles,
  type TransferResult,
} from '@shared/control/types';
import { croppedTableFace, type ControlFrame } from '@shared/control/tracks';
import { resolveAssetAbsPath as abs, type StudioStore, sha256File, writeJsonAtomic } from '../studio/store';
import { probeMedia, videoEncoderArgs } from '../media/ffmpeg';
import { loadStage3DScene } from '../stage3d/service';
import { jobGraph, documentComposite, dualControl, checkGraph, type Repair } from './graph';
import { describe } from './describe';
import {checkTransferIdentities} from './library';
import {verifyBinding} from '../space/library';
import { catalog, freezeAssets, infoOf, indexVersion, poseKey, releasePath } from './library';
import weights from './weights.json';

const run = promisify(execFile);
type Task = {
  root: string;
  owner: number;
  request: TransferRequest;
  record: TransferRecord;
  shots: ControlShot[];
  data: ControlFrame[];
  ff: FfmpegStatus;
  pending: string;
  key: string;
  writing: boolean;
  aborted: boolean;
  timeout: ReturnType<typeof setTimeout>;
  unwatch: () => void;
};
export async function runMedia(program: string, args: string[]) {
  await run(program, ['-v', 'error', '-nostdin', '-y', ...args], { windowsHide: true, timeout: 160000 });
}
export async function validateClip(
  ff: FfmpegStatus,
  path: string,
  width: number,
  height: number,
  count: number,
) {
  const detail = await probeMedia(ff.ffprobePath!, path);
  if (
    detail.width !== width ||
    detail.height !== height ||
    Math.abs(detail.durationSec * 24 - count) > 0.45 ||
    detail.videoCodec !== 'h264'
  )
    throw new Error('控制视频尺寸或帧数不一致，请重新导出');
}
async function archiveShot(t: Task, shot: ControlShot) {
  const { pending, record: r, ff } = t;
  const { width, height, settings, source, assets } = r;
  const { key, length, head, end, start } = shot;
  const clips = { pose: '', depth: '', matte: '', clay: '' };
  const input = join(pending, 'inputs');
  const still = 'stills/' + key + '.jpg';
  await copyFile(join(pending, 'temp', 'clay-' + head + '.jpg'), join(pending, still));
  for (const layer of streams) {
    if (t.aborted) throw new Error('已取消拆镜');
    const filename = key + '_' + layer + '.mp4';
    clips[layer] = filename;
    const dst = join(input, filename);
    await runMedia(ff.ffmpegPath!, [
      '-framerate',
      '24',
      '-start_number',
      '0',
      '-i',
      join(pending, 'temp', layer + '-%d.jpg'),
      '-frames:v',
      String(length),
      '-an',
      '-vf',
      'scale=out_range=tv:out_color_matrix=bt709,setsar=1',
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      ...videoEncoderArgs(ff.preferredEncoder).map((a) => (a === '4M' ? '12M' : a)),
      '-movflags',
      '+faststart',
      dst,
    ]);
    await validateClip(ff, dst, width, height, length);
  }
  const sound = settings.sound && source.performance?.dialogue ? key + '_sync.wav' : undefined;
  if (sound && source.performance?.dialogue) {
    const wav = abs(t.root, source.performance.dialogue);
    await runMedia(ff.ffmpegPath!, [
      '-i',
      wav,
      '-map',
      '0:a:0',
      '-af',
      'aresample=48000,atrim=start_sample=' +
        shot.offset * 2000 +
        ',asetpts=PTS-STARTPTS,apad,atrim=end_sample=' +
        length * 2000,
      '-c:a',
      'pcm_s16le',
      '-ac',
      '2',
      '-ar',
      '48000',
      join(input, sound),
    ]);
  }
  const tracks = 'tracks/' + key + '.json';
  const job: ShotFiles = {
    ...shot,
    clips,
    sound,
    still,
    tracks,
    seed: settings.seed + shot.index,
    ...describe(source, settings, assets, shot, t.data),
    workflow: 'workflows/' + key + '.json',
    check: 'checks/' + key + '.json',
    repairs: {},
  };
  await writeFile(
    join(pending, tracks),
    JSON.stringify(t.data, (_k, v) => (typeof v === 'number' ? +v.toFixed(6) : v)),
  );
  const kept = t.data.slice(head, head + end - start);
  const regions: Repair[] = [];
  if (kept.some((f) => f.people.some((p) => p.contacts.length > 0) || f.props?.penHeld))
    regions.push('hands');
  if (
    kept.some((f) =>
      f.people.some(
        (p) => p.face_keypoints_2d.filter((v, i) => i % 3 === 2 && v > 0.5).length > 24
          && !croppedTableFace(f, p),
      ),
    )
  )
    regions.push('face');
  if (kept.some((f) => f.props?.page[2] && f.props.ink > 0 && f.props.stowed !== 1)) {
    regions.push('paper');
    await writeJsonAtomic(join(pending, 'repairs', key + '_plate.json'), documentComposite(job));
  }
  for (const part of regions) {
    const path = 'repairs/' + key + '_' + part + '.json';
    job.repairs[part] = path;
    await writeJsonAtomic(join(pending, path), jobGraph(job, settings, part));
  }
  await writeJsonAtomic(join(pending, job.workflow), jobGraph(job, settings));
  await writeJsonAtomic(join(pending, job.check), checkGraph(job));
  await writeJsonAtomic(join(pending, 'experiments', key + '_dual.json'), dualControl(job, settings));
  if (shot.mode === 'depth')
    await writeJsonAtomic(
      join(pending, 'experiments', key + '_edges.json'),
      dualControl(job, settings, true),
    );
  await rm(join(pending, 'temp'), { recursive: true, force: true });
  await mkdir(join(pending, 'temp'));
  return job;
}

export class TransferWriter {
  private tasks = new Map<string, Task>();
  private busy = new Set<number>();
  constructor(private store: StudioStore) {}
  private async read(r: TransferRequest) {
    const root = this.store.requireSeriesRoot(r.seriesId);
    await this.store.getCanvas(r.seriesId, r.episodeId, r.canvasId);
    return loadStage3DScene(abs(root, 'episodes/' + r.episodeId), r.sceneId);
  }
  async begin(owner: number, r: TransferRequest, ff: FfmpegStatus, watch: (stop: () => void) => () => void) {
    if (!ff.ffmpegPath || !ff.ffprobePath || !ff.preferredEncoder)
      throw new Error('需要本机 FFmpeg、FFprobe 和 H.264 编码器');
    if (this.busy.has(owner)) throw new Error('已在导出控制素材');
    this.busy.add(owner);
    let pending = '';
    try {
      const root = this.store.requireSeriesRoot(r.seriesId),
        scene: Stage3DScene = await this.read(r);
      const score = scene.performance;
      if (!score || score.id !== r.performanceId) throw new Error('请先保存当前表演');
      const { settings } = r;
      const shots = planShots(scene, score, settings.aspect, settings.mode).filter(
        (s) => settings.shot === undefined || settings.shot === s.index,
      );
      if (!shots.length) throw new Error('请选择有效的预演镜头');
      const id = 'control-' + uuidv7(),
        rel = releasePath(r.episodeId, id);
      pending = abs(root, rel + '.partial');
      await mkdir(dirname(pending), { recursive: true });
      await mkdir(pending);
      for (const dir of [
        'inputs',
        'workflows',
        'checks',
        'tracks',
        'repairs',
        'temp',
        'stills',
        'experiments',
      ])
        await mkdir(join(pending, dir));
      verifyBinding(scene);
      const key = poseKey(scene);
      const { style, assets, source } = await freezeAssets(root, scene, settings.style, pending,await this.store.listEntities(r.seriesId));
      const [width, height] = renderSize(settings.aspect, settings.density);
      const record: TransferRecord = {
        id,
        episodeId: r.episodeId,
        sceneId: scene.id,
        performanceId: score.id,
        originalFrames: Math.round(24 * score.seconds),
        path: rel,
        count: shots.length,
        width,
        height,
        name: scene.title,
        createdAt: new Date().toISOString(),
        signature: key,
        style,
        assets,
        source,
        settings: { ...settings, style },
        shots: [],
        files: {},
      };
      const close = () => {
        void this.cancel(owner, id);
      };
      this.tasks.set(id, {
        root,
        owner,
        request: r,
        record,
        ff,
        pending,
        shots,
        data: [],
        key,
        writing: false,
        aborted: false,
        unwatch: watch(close),
        timeout: setTimeout(close, 240000),
      });
      return { id, shots, width, height };
    } catch (e) {
      this.busy.delete(owner);
      if (pending) await rm(pending, { recursive: true, force: true });
      throw e;
    }
  }
  private job(owner: number, id: string) {
    const t = this.tasks.get(id);
    if (!t || t.owner !== owner || t.aborted || t.writing) throw new Error('转绘任务不存在或仍在写入');
    t.timeout.refresh();
    return t;
  }
  async frame(owner: number, id: string, key: string, pass: PassData) {
    const t = this.job(owner, id);
    const s = t.shots[t.record.shots.length],
      n = t.data.length;
    if (
      !s ||
      key !== s.key ||
      pass?.info?.index !== n ||
      n >= s.length ||
      pass.info.frame !== Math.min(t.record.originalFrames - 1, s.offset + n) ||
      t.record.width !== pass.info.canvas_width ||
      t.record.height !== pass.info.canvas_height
    )
      throw new Error('控制帧序号或尺寸不一致');
    if (
      !Array.isArray(pass.info.people) ||
      pass.info.people.length !==
        t.record.source.actors.filter((a) => !a.hidden && a.kind === 'character').length ||
      JSON.stringify(pass.info).length > 768000
    )
      throw new Error('角色轨道不完整');
    for (const layer of streams) {
      const img = pass[layer];
      if (
        !(img instanceof Uint8Array) ||
        img.length < 32 ||
        img.length > 8 * 1024 * 1024 ||
        img[0] !== 255 ||
        img[1] !== 216
      )
        throw new Error('控制数据格式非法');
    }
    t.writing = true;
    try {
      await Promise.all(
        streams.map((layer) => writeFile(join(t.pending, 'temp', layer + '-' + n + '.jpg'), pass[layer])),
      );
      t.data.push(pass.info);
      if (n + 1 === s.length) {
        t.record.shots.push(await archiveShot(t, s));
        t.data = [];
      }
    } finally {
      t.writing = false;
      if (t.aborted) await this.cancel(owner, id);
    }
  }
  async finish(owner: number, id: string): Promise<TransferResult> {
    const t = this.job(owner, id),
      r = t.record;
    if (r.shots.length !== r.count || t.data.length) throw new Error('请等所有控制帧完成');
    t.writing = true;
    let moved = false;
    const location = abs(t.root, r.path);
    try {
      await checkTransferIdentities(t.root,r,await this.store.listEntities(t.request.seriesId));
      const required = weights.filter(
        (x) => !x.path.includes('turbo') || x.path.includes('_' + r.settings.steps + 'step'),
      );
      await writeJsonAtomic(join(t.pending, 'weights.json'), required);
      await writeJsonAtomic(join(t.pending, 'scene.json'), r.source);
      const edits = [
        'shot,source_in,source_out_exclusive,generate_frames,keep_in,keep_out_exclusive,guide,seed',
        ...r.shots.map((s) =>
          [s.key, s.start, s.end, s.length, s.head, s.length - s.tail, s.mode, s.seed].join(','),
        ),
      ];
      await writeFile(join(t.pending, 'edit.csv'), edits.join('\n') + '\n');
      await rm(join(t.pending, 'temp'), { recursive: true, force: true });
      const names = await readdir(t.pending, { recursive: true, withFileTypes: true });
      for (const f of names.filter((ent) => ent.isFile())) {
        const file = join(f.parentPath, f.name);
        r.files[file.slice(t.pending.length + 1).replaceAll('\\', '/')] = await sha256File(file);
      }
      await writeJsonAtomic(join(t.pending, 'control.json'), r);
      if (t.aborted || poseKey(await this.read(t.request)) !== t.key)
        throw new Error('排演已修改或导出已取消，请重新拆镜');
      const info = infoOf(r);
      const inventory = await catalog(t.root);
      const seen = new Set(inventory.history.flatMap((v) => v.assets.map((a) => a.sha256)));
      const reused = r.assets.filter((a) => seen.has(a.sha256)).length;
      if (t.aborted) throw new Error('已取消拆镜');
      await rename(t.pending, location);
      moved = true;
      await indexVersion(t.root, info);
      return { info, reused };
    } catch (e) {
      if (moved) await rm(location, { recursive: true, force: true });
      throw e;
    } finally {
      t.writing = false;
      await this.cancel(owner, id);
    }
  }
  async cancel(owner: number, id: string) {
    const t = this.tasks.get(id);
    if (!t || owner !== t.owner) return;
    t.aborted = true;
    if (t.writing) return;
    this.tasks.delete(id);
    this.busy.delete(owner);
    clearTimeout(t.timeout);
    t.unwatch();
    await rm(t.pending, { recursive: true, force: true });
  }
}

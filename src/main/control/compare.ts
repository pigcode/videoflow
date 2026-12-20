import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, extname } from 'node:path';
import { mkdir, readFile, copyFile, readdir, rm } from 'node:fs/promises';
import { uuidv7 } from '@shared/ids';
import { selectedVideo } from '@shared/continuity';
import type { FfmpegStatus, CanvasDocument, NodeTake } from '@shared/studio-types';
import type { Candidate, ShotFiles, TransferRecord, CandidateRequest } from '@shared/control/types';
import { croppedTableFace, type ControlFrame } from '@shared/control/tracks';
import { resolveAssetAbsPath as abs, sha256File, writeJsonAtomic, type StudioStore } from '../studio/store';
import { loadDetector, type Face, type Detection } from '../continuity/vision';
import { gateForOutput, assessShot, takeSignature, latestReview } from '../continuity/gate';
import { probeMedia, videoEncoderArgs } from '../media/ffmpeg';
import { pool, token, vault } from './library';
import { runMedia } from './store';
import { visible } from './describe';

const run = promisify(execFile);
type Point = { x: number; y: number };
function centroid(flat: number[], ids: number[], w: number, h: number) {
  const pts = ids.filter((i) => flat[3 * i + 2] > 0.5);
  if (!pts.length) return;
  return {
    x: pts.reduce((t, i) => t + flat[3 * i], 0) / pts.length / w,
    y: pts.reduce((t, i) => t + flat[3 * i + 1], 0) / pts.length / h,
  };
}
export function samples(shot: ShotFiles, frames: ControlFrame[]) {
  const keep = frames.slice(shot.head, shot.length - shot.tail);
  const stride = Math.max(2, Math.floor(keep.length / 14));
  const hits = keep.filter((f, i) => {
    const contact = f.people.flatMap((p) => p.contacts.map((c) => c.action));
    return (
      i % stride === 0 || i === keep.length - 1 || (contact.includes('push') && contact.includes('receive'))
    );
  });
  return hits;
}
export function deviations(
  frame: ControlFrame,
  found: { faces: Face[]; palms: Detection[] },
): Candidate['checks'][number] {
  const { canvas_width: w, canvas_height: h } = frame;
  const faces: { point: Point; direction: number }[] = [],
    palms: Point[] = [];
  for (const p of frame.people) {
    const pt = centroid(p.pose_keypoints_2d, [0, 14, 15], w, h);
    if (pt && visible(p.face_keypoints_2d) > 26 && !croppedTableFace(frame, p)) {
      const dx = p.eyes.projected[0] / w - pt.x;
      faces.push({
        point: pt,
        direction: p.eyes.target === '$free' || Math.abs(dx) < 0.09 ? 0 : Math.sign(dx),
      });
    }
    for (const flat of [p.hand_left_keypoints_2d, p.hand_right_keypoints_2d]) {
      const middle = centroid(flat, [0, 5, 9, 13, 17], w, h);
      if (middle && visible(flat) >= 9) palms.push(middle);
    }
  }
  const flags = new Set<string>(),
    errors: number[] = [];
  function match<A extends Detection>(expected: Point, options: A[]) {
    if (!options.length) return;
    const dist = (b: Point) => Math.hypot((expected.x - b.x) * w, (expected.y - b.y) * h) / Math.hypot(w, h);
    options.sort((a, b) => dist(a) - dist(b));
    const pick = options.shift()!;
    const error = dist(pick);
    errors.push(error);
    return { pick, error };
  }
  if (found.faces.length !== faces.length) flags.add('入画人脸数不同');
  if (found.palms.length !== palms.length) flags.add('可见手掌数不同');
  const people = [...found.faces],
    hands = [...found.palms];
  for (const f of faces) {
    const matched = match(f.point, people);
    if (!matched) continue;
    if (matched.error > 0.1) flags.add('脸部位置偏移');
    if (f.direction && matched.pick.turn * f.direction < -0.19) flags.add('头部朝向可能相反');
  }
  for (const palm of palms) {
    const paired = match(palm, hands);
    if (paired && paired.error > 0.085) flags.add('手部位置偏移');
  }
  return {
    time: frame.index / 24,
    people: found.faces.length,
    palms: found.palms.length,
    expectedFaces: faces.length,
    expectedHands: palms.length,
    deviation: errors.length ? +Math.max(...errors).toFixed(4) : undefined,
    flags: [...flags],
  };
}
const folder = (rec: TransferRecord) => rec.path + '/reviews';
export async function candidates(root: string, r: TransferRecord): Promise<Candidate[]> {
  const rel = folder(r);
  const dirs = await readdir(abs(root, rel)).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const list: Candidate[] = [];
  for (const dir of dirs.filter((d) => /^take-[0-9a-f-]+$/.test(d))) {
    const file = abs(root, rel + '/' + dir + '/review.json');
    const data = await readFile(file, 'utf8').catch((e) => {
      if (e.code === 'ENOENT') return null;
      throw e;
    });
    if (data) list.push(JSON.parse(data));
  }
  return list.sort((a, b) => b.date.localeCompare(a.date));
}
async function assertMedia(ff: FfmpegStatus, file: string, r: TransferRecord, s: ShotFiles) {
  const details = await probeMedia(ff.ffprobePath!, file);
  if (details.width !== r.width || details.height !== r.height || details.fps !== 24)
    throw new Error('请导入本镜完整输出，要求 ' + r.width + ' × ' + r.height + '，24 fps，未回剪');
  const { stdout } = await run(
    ff.ffprobePath!,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-count_frames',
      '-show_entries',
      'stream=nb_read_frames',
      '-of',
      'csv=p=0',
      file,
    ],
    { timeout: 50000 },
  );
  if (Number(stdout.trim().split(',')[0]) !== s.length)
    throw new Error('候选视频帧数不符，需要包含前后预留的 ' + s.length + ' 帧');
  return details;
}
export async function makeComparison(
  root: string,
  r: TransferRecord,
  s: ShotFiles,
  source: string,
  ff: FfmpegStatus,
  resources: string,
): Promise<Candidate> {
  if (!ff.ffmpegPath || !ff.ffprobePath || !ff.preferredEncoder)
    throw new Error('回片检测需要本机 FFmpeg 和 FFprobe');
  if (!/\.(?:mp4|mov|webm)$/i.test(source)) throw new Error('仅接收视频文件');
  const probe = await assertMedia(ff, source, r, s);
  const sha256 = await sha256File(source);
  if (Object.values(r.files).includes(sha256)) throw new Error('该文件是预演控制素材，请选择真人候选视频');
  const prior = (await candidates(root, r)).find((c) => c.key === s.key && c.sha256 === sha256);
  if (prior) return prior;
  const id = 'take-' + uuidv7();
  const prefix = folder(r) + '/' + id;
  const clip = prefix + '/candidate' + extname(source).toLowerCase(),
    image = prefix + '/poster.jpg',
    comparison = prefix + '/compare.mp4';
  const dir = abs(root, prefix);
  await mkdir(dir, { recursive: true });
  try {
    const path = abs(root, clip);
    await copyFile(source, path);
    if ((await sha256File(path)) !== sha256) throw new Error('视频在导入期间改变，请重试');
    const track: ControlFrame[] = JSON.parse(await readFile(abs(root, r.path + '/' + s.tracks), 'utf8'));
    const points = samples(s, track);
    const factor = 512 / Math.max(r.width, r.height),
      w = Math.round((r.width * factor) / 32) * 32,
      h = Math.round((r.height * factor) / 32) * 32;
    const filter =
      'select=' +
      points.map((p) => 'eq(n\\,' + p.index + ')').join('+') +
      ',scale=' +
      w +
      ':' +
      h +
      ':flags=area,format=rgb24';
    const pixels = w * h * 3;
    const { stdout } = await run(
      ff.ffmpegPath,
      [
        '-nostdin',
        '-v',
        'error',
        '-i',
        path,
        '-an',
        '-vf',
        filter,
        '-fps_mode',
        'passthrough',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      { encoding: 'buffer', timeout: 60000, maxBuffer: pixels * (points.length + 2) },
    );
    if (stdout.length !== pixels * points.length) throw new Error('无法逐帧对齐候选视频');
    const detector = await loadDetector(join(resources, 'continuity'));
    const checks: Candidate['checks'] = [];
    try {
      for (const [i, f] of points.entries()) {
        checks.push(
          deviations(
            f,
            await detector.detect({
              width: w,
              height: h,
              pixels: stdout.subarray(i * pixels, (i + 1) * pixels),
            }),
          ),
        );
      }
    } finally {
      await detector.close();
    }
    const raw = (name: string) => abs(root, r.path + '/inputs/' + name);
    const size = Math.min(896, r.height, Math.round((1860 * r.height) / (r.width * 2)) & ~1);
    const stack = [0, 1]
      .map(
        (n) =>
          '[' +
          n +
          ':v]trim=start_frame=' +
          s.head +
          ':end_frame=' +
          (s.length - s.tail) +
          ',settb=1/24,setpts=N,scale=-2:' +
          size +
          ',setsar=1[v' +
          n +
          ']',
      )
      .join(';');
    await runMedia(ff.ffmpegPath, [
      '-i',
      raw(s.clips.clay),
      '-i',
      path,
      '-filter_complex',
      stack + ';[v0][v1]hstack=inputs=2[out]',
      '-map',
      '[out]',
      '-an',
      '-r',
      '24',
      ...videoEncoderArgs(ff.preferredEncoder),
      abs(root, comparison),
    ]);
    await runMedia(ff.ffmpegPath, [
      '-ss',
      String((s.head + Math.floor((s.end - s.start) / 2)) / 24),
      '-i',
      path,
      '-frames:v',
      '1',
      '-q:v',
      '2',
      abs(root, image),
    ]);
    const review: Candidate = {
      id,
      key: s.key,
      path: clip,
      thumbnail: image,
      comparison,
      sha256,
      checks,
      status: 'pending',
      note: '',
      date: new Date().toISOString(),
      probe: { start: s.head, count: s.length, width: r.width, height: r.height, fps: probe.fps },
    };
    await writeJsonAtomic(join(dir, 'review.json'), review);
    return review;
  } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}
export function shotNode(doc: CanvasDocument, release: string, shot: string) {
  const found = doc.nodes.find(
    (n) =>
      n.kind === 'Video' &&
      n.shotMeta?.blocking?.control?.release === release &&
      n.shotMeta.blocking.control.shot === shot,
  );
  if (!found) throw new Error('请先把该版控制镜头放回当前画布');
  return found;
}
export async function applyCandidate(
  store: StudioStore,
  req: CandidateRequest,
  r: TransferRecord,
  s: ShotFiles,
  id: string,
) {
  const { seriesId, episodeId, canvasId } = req;
  const root = store.requireSeriesRoot(seriesId);
  const doc = await store.getCanvas(seriesId, episodeId, canvasId),
    n = shotNode(doc, r.id, s.key);
  const item = (await candidates(root, r)).find((c) => c.key === s.key && c.id === id);
  if (
    !item ||
    item.status === 'rejected' ||
    !item.path.startsWith(folder(r) + '/' + token(id) + '/') ||
    (await sha256File(abs(root, item.path))) !== item.sha256
  )
    throw new Error('该候选已退回或文件发生变化');
  const take: NodeTake = {
    takeId: uuidv7(),
    providerId: 'local-import',
    modelId: 'external-candidate',
    mode: 'Ref2va',
    prompt: s.prompt,
    inputFingerprint: r.files[s.workflow],
    outputAssets: [item.path],
    outputDigest: item.sha256,
    inputs: {
      width: r.width,
      height: r.height,
      fps: 24,
      lengthFrames: s.length,
      nativeAudio: true,
      refImages: s.refs.map((x) => r.path + '/inputs/' + x),
      refAudios: s.voices.map((x) => r.path + '/inputs/' + x),
      motion: {
        kind: s.mode,
        path: r.path + '/inputs/' + s.clips[s.mode],
        strength: r.settings.strength,
        anchorFrame: s.head,
        ...(s.sound ? { audioPath: r.path + '/inputs/' + s.sound } : {}),
      },
    },
    durationMs: 0,
    computeUnits: 0,
    costUsd: 0,
    origin: 'ManualImport',
    tags: ['转绘待复核'],
    createdAt: new Date().toISOString(),
  };
  const result = await store.appendTake(seriesId, episodeId, n.id, take, true, canvasId, {
    expectedRevision: doc.revision,
  });
  if (result.skippedDuplicate) {
    const old = n.takes.find((v) => v.outputDigest === item.sha256)!;
    if (old.takeId !== n.selectedTakeId)
      await store.mutateCanvas(
        seriesId,
        episodeId,
        doc.revision,
        [{ type: 'selectTake', nodeId: n.id, takeId: old.takeId }],
        canvasId,
      );
  }
  return n.id;
}
export async function promote(store: StudioStore, req: CandidateRequest, r: TransferRecord, s: ShotFiles) {
  const { seriesId, episodeId, canvasId } = req,
    root = store.requireSeriesRoot(seriesId);
  const doc = await store.getCanvas(seriesId, episodeId, canvasId);
  const n = shotNode(doc, r.id, s.key),
    path = selectedVideo(n);
  const assessment = assessShot(n, doc, root, await store.generationContext(seriesId));
  const gate = gateForOutput(n, doc, root);
  if (
    gate ||
    !path ||
    assessment.errors.length ||
    assessment.keyframe.status !== 'approved' ||
    assessment.take.status !== 'approved'
  )
    throw new Error(gate ?? '请在场记人工核对定帧和所选成片后再入库');
  const asset = await vault(root, 'result', n.title, path);
  const rel = pool + '/accepted/' + r.id + '-' + s.key + '-' + asset.sha256.slice(0, 16) + '.json';
  await writeJsonAtomic(abs(root, rel), {
    asset,
    release: r.id,
    shot: s.key,
    title: n.title,
    date: new Date().toISOString(),
    inputKey: n.review!.keyframe!.key,
    outputKey: takeSignature(n, doc, root),
    review: latestReview(n.review, 'take', takeSignature(n, doc, root)),
    selectedTake: n.takes.find((t) => t.takeId === n.selectedTakeId)?.takeId,
    requestedModel: n.video?.modelId,
    seed: n.video?.seed,
    steps: n.video?.steps,
    control: n.video?.motion,
    prompt: n.prompt,
    workflow: r.files[s.workflow],
    weightLock: r.files['weights.json'],
    anchorSha256: await sha256File(abs(root, n.shotMeta!.blocking!.keyframePath!)),
    inputDigests: r.assets.map((a) => ({ kind: a.kind, label: a.label, sha256: a.sha256 })),
  });
  return asset.path;
}

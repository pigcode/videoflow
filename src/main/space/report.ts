import { readFile, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import type { ControlFrame } from '@shared/control/tracks';
import type { TransferRecord } from '@shared/control/types';
import type { StillBoard } from '@shared/keyframes';
import { roomsOf, chairAt, plot, fixtures } from '@shared/space/floor';
import { auditWalk } from '@shared/space/take';
import { verifyBinding } from './library';
import { resolveAssetAbsPath as abs, sha256File } from '../studio/store';
import template from './screening.html?raw';

export const safeReportData = (v: unknown) =>
  JSON.stringify(v).replace(/</g, '\\u003c').replace(/>/g, '\\u003e').replace(/&/g, '\\u0026');
const round = (n: number) => Math.round(n * 1000) / 1000;
export async function spaceReport(root: string, r: TransferRecord, b: StillBoard) {
  const { space, performance: score } = r.source;
  if (!space || !score) throw Error('请打开有工位调度的镜头');
  if (b.scope.release !== r.id || b.scope.sceneId !== r.sceneId || b.scope.episodeId !== r.episodeId)
    throw Error('镜头与片场不一致');
  verifyBinding(r.source);
  const f = space.floor,
    s = f.survey;
  let total = 0;
  async function asset(name: string, hash: string | undefined, clip = false) {
    const path = abs(root, name);
    const size = await stat(path);
    total += size.size;
    if (total > 256 * 1024 * 1024) throw Error('空间审片页过大，请分段导出。');
    if (!hash || (await sha256File(path)) !== hash) throw Error('导出时素材内容已改变，请重新选择');
    const ext = extname(name).toLowerCase();
    const fmt = clip
      ? 'video/mp4'
      : ext === '.png'
        ? 'image/png'
        : ext === '.webp'
          ? 'image/webp'
          : 'image/jpeg';
    return 'data:' + fmt + ';base64,' + (await readFile(path)).toString('base64');
  }
  const shots: unknown[] = [];
  let cumulative = 0;
  for (const shot of r.shots) {
    const row = b.rows.find((v) => v.key === shot.key);
    if (!row) throw Error('找不到镜号 ' + shot.key);
    const v = row.versions.find((a) => a.path === row.current);
    const video = 'inputs/' + shot.clips.clay;
    const track: ControlFrame[] = JSON.parse(await readFile(abs(root, r.path + '/' + shot.tracks), 'utf8'));
    const frames = track.slice(shot.head, shot.head + shot.end - shot.start);
    if (frames.length !== shot.end - shot.start || frames.some((v, i) => v.frame !== shot.start + i))
      throw Error('镜头轨迹时序异常');
    const clip = await asset(r.path + '/' + video, r.files[video], true);
    const white = await asset(r.path + '/' + shot.still, r.files[shot.still]);
    const image = v ? await asset(v.path, v.hash) : undefined;
    const review = v?.spatialReview;
    const record = {
      key: shot.key,
      name: shot.name.replace(/^\d+\s*·\s*/, ''),
      in: cumulative,
      first: shot.start,
      last: shot.end,
      head: shot.head,
      image,
      clip,
      white,
      status: row.status,
      provider: v?.provider,
      review:
        review && review.signature === f.signature && review.hash === v?.hash
          ? {
              by: review.agent,
              verdict: review.verdict,
              notes: review.observations,
              suggestion: review.correction,
            }
          : undefined,
      marks: row.projection?.markers,
      frames: frames.map((q) => ({
        people: q.people.map((actor) => {
          const tag = r.source.actors.find((a) => a.id === actor.id);
          return {
            seat: tag?.seatId,
            name: tag?.name,
            x: round(actor.root[0]),
            z: round(actor.root[2]),
            y: round(actor.eyes.origin[1]),
            yaw: round(actor.yaw),
            dx: round(actor.eyes.direction[0]),
            dz: round(actor.eyes.direction[2]),
            target: r.source.actors.find((n) => n.id === actor.eyes.target)?.name,
          };
        }),
        cam: [q.camera.pos[0], q.camera.pos[2], q.camera.target[0], q.camera.target[2], q.camera.fov].map(
          round,
        ),
      })),
    };
    cumulative += frames.length;
    shots.push(record);
  }
  const floor = {
    title: s.title,
    length: s.length,
    depth: s.depth,
    aisle: s.aisle,
    sign: plot(s).sign,
    center: plot(s).center,
    rooms: roomsOf(s),
    seats: f.seats.map((a) => ({
      id: a.id,
      x: a.x,
      z: a.z,
      w: a.w,
      d: a.d,
      chair: chairAt(a),
      owner: a.owner,
    })),
    marks: fixtures(f)
      .filter((a) => ['plant', 'board', 'column'].includes(a.kind))
      .map((a) => ({ kind: a.kind, pos: a.pos })),
    origin: f.agent,
    version: f.version,
    signature: f.signature.slice(0, 12),
    cues: space.visit,
    route: space.route,
    source: space.director,
    survey: s.estimates,
    observed: s.evidence,
    reference: f.photos[0] ? await asset(f.photos[0].path, f.photos[0].sha256) : undefined,
  };
  return template.replace('__VF_DATA__', () =>
    safeReportData({
      floor,
      shots,
      count: cumulative,
      width: r.width,
      height: r.height,
      audit: auditWalk(r.source, score),
    }),
  );
}

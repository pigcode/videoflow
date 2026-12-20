import {findCharacter,identityMode} from '@shared/identity';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { createHash } from 'node:crypto';
import type { DirectorRuntime } from '../director/runtime';
import {
  type StudioStore,
  resolveAssetAbsPath as abs,
  writeFileAtomic,
  writeJsonAtomic,
  sha256File,
} from '../studio/store';
import {
  type SpacePhoto,
  type SurveyRequest,
  type SpaceScope,
  type FloorRequest,
  type FloorDraft,
  type FrozenFloor,
  type RehearsalRequest,
  type SpaceResult,
  parseObject,
  floorKey,
  floorSchema,
  frozenFloorSchema,
  surveySchema,
  visitSchema,
} from '@shared/space/types';
import { surveyPrompt, visitPrompt } from '@shared/space/prompts';
import { seatsOf, validateFloor, costume, fixtureActors, roleId, chairAt } from '@shared/space/floor';
import { auditWalk, stageForFloor, spaceTake } from '@shared/space/take';
import type { Stage3DScene } from '@shared/staging';
import { validatePerformance } from '@shared/acting/score';
import { uuidv7 } from '@shared/ids';
import { positionForNewNode } from '@shared/continuity';
import type { CanvasMutationOp } from '@shared/studio-types';

const folder = 'library/spaces';
const fingerprint = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
export function signature(draft: FloorDraft) {
  return fingerprint(JSON.stringify(floorSchema.parse(draft)));
}
const file = (data: { id: string; version: number }) => folder + '/' + floorKey(data) + '.json';
export async function readFloor(root: string, id: string, version: number) {
  if (!/^space-[0-9a-f-]+$/.test(id) || !Number.isSafeInteger(version) || version < 1)
    throw Error('空间版本编号无效');
  const f = frozenFloorSchema.parse(JSON.parse(await readFile(abs(root, file({ id, version })), 'utf8')));
  if (f.id !== id || f.version !== version || signature(f) !== f.signature)
    throw Error('空间版本内容已变更，请重新导入原版');
  return f;
}
export async function spaceLibrary(root: string) {
  const names = await readdir(abs(root, folder)).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const result: FrozenFloor[] = [];
  for (const name of names) {
    const match = name.match(/^(space-[0-9a-f-]+)-v(\d+)\.json$/);
    if (!match) continue;
    result.push(await readFloor(root, match[1], Number(match[2])));
  }
  return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}
export async function verifyPhotos(root: string, photos: SpacePhoto[]) {
  const seen = new Set<string>();
  for (const ref of photos) {
    if (
      !/^library\/spaces\/photos\/[0-9a-f]{64}\.(?:jpg|webp|png)$/.test(ref.path) ||
      !ref.path.includes('/' + ref.sha256 + '.')
    )
      throw Error('请从同一系列选择空间参考图');
    if (seen.has(ref.sha256)) throw Error('多张照片重复，请换一个视角');
    seen.add(ref.sha256);
    if ((await sha256File(abs(root, ref.path))) !== ref.sha256) throw Error('参考图发生变化 ' + ref.name);
  }
}
export async function savePhoto(
  root: string,
  path: string,
  inspect: (buf: Buffer) => { width: number; height: number },
): Promise<SpacePhoto> {
  const stat = await lstat(path);
  if (!stat.isFile() || stat.size > 20 * 1024 * 1024 || stat.size < 64)
    throw Error('请选择小于 20 MB 的普通图片文件');
  const bytes = await readFile(path);
  const ext =
    bytes[0] === 255 && bytes[1] === 216
      ? 'jpg'
      : bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
        ? 'png'
        : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
          ? 'webp'
          : '';
  if (!ext) throw Error('请选择 JPEG、PNG 或 WebP 空间参考');
  const size = inspect(bytes);
  if (Math.min(size.width, size.height) < 64 || size.width * size.height > 42000000)
    throw Error('照片无法解码或尺寸超出范围');
  const sha256 = fingerprint(bytes),
    rel = folder + '/photos/' + sha256 + '.' + ext,
    dest = abs(root, rel);
  if ((await sha256File(dest).catch(() => null)) !== sha256) await writeFileAtomic(dest, bytes);
  return { path: rel, name: basename(path, extname(path)).trim().slice(0, 96) || '场景', sha256, ...size };
}

export function verifyBinding(s: Stage3DScene, prior?: Stage3DScene) {
  if (!s.space && !prior?.space) return;
  if (!s.space) throw Error('已锁定的片场不能解除空间绑定，请另存新版本');
  const f = s.space.floor;
  if (
    signature(f) !== f.signature ||
    (prior?.space && floorKey(prior.space.floor) !== floorKey(f)) ||
    (prior?.space && prior.space.floor.signature !== f.signature)
  )
    throw Error('场景版本已锁定，修改布局请另存为新版本。');
  const fixed = fixtureActors(f);
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  for (const original of fixed) {
    const actual = s.actors.find((a) => a.id === original.id);
    if (
      !actual ||
      actual.hidden ||
      actual.fixture !== original.fixture ||
      actual.kind !== 'prop' ||
      actual.seatId !== original.seatId ||
      !same(actual.pos, original.pos) ||
      !same(actual.rot, original.rot) ||
      !same(actual.scale, original.scale) ||
      actual.asset ||
      actual.color !== original.color
    )
      throw Error(original.name + ' 已锁定。要调整尺寸或位置，请在空间工作台创建新版。');
  }
  if (s.actors.filter((a) => a.fixture).length !== fixed.length) throw Error('不能向锁定布局中追加固定设施');
  const visit = s.space.visit;
  const error = '角色工位已绑定。通过表演动作让演员离开，或在空间工作台另存新的座次。';
  if (prior?.space && (!same(visit, prior.space.visit) || !same(s.space.route, prior.space.route)))
    throw Error('已锁定到访关系。请按固定工位重新排演。');
  const occupied = new Set<string>();
  for (const actor of s.actors.filter((a) => a.kind === 'character')) {
    if (!actor.seatId) {
      if (
        f.seats.some(
          (seat) => seat.owner === actor.name || (seat.entityId && seat.entityId === actor.entityId),
        )
      )
        throw Error(error);
      continue;
    }
    const seat = f.seats.find((a) => a.id === actor.seatId);
    if (
      !seat?.owner ||
      occupied.has(seat.id) ||
      actor.id !== roleId(seat.id) ||
      actor.name !== seat.owner ||
      actor.entityId !== seat.entityId ||
      actor.hidden ||
      actor.pose !== 'seated' ||
      !same(actor.pos, chairAt(seat)) ||
      !same(actor.rot, [0, seat.yaw, 0]) ||
      !same(actor.scale, [1, 1, 1])
    )
      throw Error(error);
    occupied.add(seat.id);
  }
  if (visit && (visit.from === visit.to || !occupied.has(visit.from) || !occupied.has(visit.to)))
    throw Error(error);
  if (prior?.space && prior.actors.some((x) => x.kind === 'character' && x.seatId && !occupied.has(x.seatId)))
    throw Error(error);
  if (s.performance) {
    const audit = auditWalk(s, s.performance);
    if (audit?.reason) throw Error('F' + audit.frame + ' · ' + audit.reason);
  }
}

export class SpaceLibrary {
  constructor(
    private store: StudioStore,
    private director: DirectorRuntime,
  ) {}
  async survey(q: SurveyRequest, signal: AbortSignal): Promise<FloorDraft> {
    const root = this.store.requireSeriesRoot(q.seriesId);
    if (!q.photos.length) throw Error('请至少选择一张全景或能够看清通道的照片');
    await verifyPhotos(root, q.photos);
    const { answer, agent, model } = await this.director.focused(
      q.route,
      surveyPrompt(q.description, q.photos.length),
      q.photos.map((p) => abs(root, p.path)),
      signal,
    );
    const result = surveySchema.safeParse(parseObject(answer));
    if (!result.success)
      throw Error(
        '空间分析数据不完整，请补充视角或约束。未通过 ' +
          result.error.issues
            .slice(0, 3)
            .map((i) => i.path.join('.'))
            .join('、'),
      );
    const survey = result.data,
      seats = seatsOf(survey);
    const roles = (await this.store.listEntities(q.seriesId)).filter((v) => v.kind === 'Character');
    for (const s of seats)
      if (s.owner) {
        const entity=findCharacter(roles,s.owner);
        if(entity)s.owner=entity.name;
        s.entityId=entity?.id;
        s.wardrobe=costume(s,[entity?.faceAnchor,entity?.wardrobe?.[0],entity?.description].filter(Boolean).join(' '));
      }
    return floorSchema.parse({ survey, seats, photos: q.photos, agent, model, description: q.description });
  }
  async freeze(q: FloorRequest): Promise<FrozenFloor> {
    const root = this.store.requireSeriesRoot(q.seriesId);
    const draft = floorSchema.parse(q.draft);
    if (!draft.photos.length) throw Error('摄影测量版本必须保留来源照片');
    const issues = validateFloor(draft);
    if (issues.length) throw Error(issues.join('，'));
    const catalog = (await this.store.listEntities(q.seriesId)).filter((v) => v.kind === 'Character');
    for (const a of draft.seats) {
      const actor=a.owner?findCharacter(catalog,a.owner):undefined;
      if(actor&&identityMode(actor)==='voice')throw Error(actor.name+' 为仅声音角色，不可分配实体工位');
      if(actor)a.owner=actor.name;
      a.entityId = actor?.id;
      if (a.owner && !a.wardrobe)
        a.wardrobe = costume(a, [actor?.faceAnchor, actor?.wardrobe?.[0], actor?.description].filter(Boolean).join(' '));
    }
    const checked=validateFloor(draft);
    if(checked.length)throw Error(checked.join('，'));
    return this.store.withSeriesLock(q.seriesId, async () => {
      await verifyPhotos(root, draft.photos);
      const parent = q.parent ? await readFloor(root, q.parent.id, q.parent.version) : undefined;
      const key = signature(draft);
      const versions = await spaceLibrary(root);
      const same = versions.find((v) => v.signature === key && (!parent || v.id === parent.id));
      if (same) return same;
      const id = parent?.id ?? 'space-' + uuidv7();
      const latest = Math.max(0, ...versions.filter((v) => v.id === id).map((v) => v.version));
      if (parent && parent.version !== latest) throw Error('同一片场已有更新版本，请先重新载入。');
      const locked = frozenFloorSchema.parse({
        ...draft,
        signature: key,
        id,
        version: latest + 1,
        createdAt: new Date().toISOString(),
      });
      await writeJsonAtomic(abs(root, file(locked)), locked);
      return locked;
    });
  }
  async install(
    q: SpaceScope,
    floor: FrozenFloor,
    scene = stageForFloor(floor, 'set-' + uuidv7()),
    source?: string,
  ): Promise<SpaceResult> {
    const { seriesId: s, episodeId: e, canvasId: c } = q;
    const doc = await this.store.getCanvas(s, e, c);
    const id = 'stage-' + uuidv7().slice(-12);
    const ops: CanvasMutationOp[] = [];
    const isShow = !!scene.performance;
    const draft =
      source && doc.nodes.find((a) => a.id === source && (a.kind === 'Script' || a.kind === 'Text'));
    if (
      source &&
      (!draft || (draft.textContent || draft.prompt || '').trim() !== scene.performance?.script.trim())
    )
      throw Error('排演时源稿已更改，请重新选择');
    let scriptNodeId = source;
    const placement = positionForNewNode(doc, { x: 72, y: 62 }, isShow && !draft ? 847 : 426, 438);
    if (isShow && !draft) {
      scriptNodeId = 'script-' + uuidv7().slice(-12);
      ops.push({
        type: 'addNode',
        node: {
          id: scriptNodeId,
          kind: 'Script',
          title: scene.title + ' · 剧本',
          position: placement,
          prompt: scene.performance!.script,
          textContent: scene.performance!.script,
        },
      });
    }
    const pos = draft
      ? positionForNewNode(doc, { x: draft.position.x + 412, y: draft.position.y }, 414, 415)
      : { ...placement, x: placement.x + (isShow ? 403 : 0) };
    ops.push({
      type: 'addNode',
      node: {
        id,
        kind: 'Stage3D',
        title: scene.title,
        position: pos,
        stage3d: {
          sceneId: scene.id,
          role: 'desk',
          cameraId: scene.activeCameraId,
          cast: scene.actors.filter((a) => a.kind === 'character').length,
          cameras: scene.cameras?.length,
          setLabel:
            floor.survey.title +
            ' · V' +
            floor.version +
            (isShow ? ' · ' + scene.performance!.seconds + ' 秒' : ' · 已锁定'),
        },
      },
    });
    if (scriptNodeId)
      ops.push({
        type: 'addEdge',
        edge: { fromNodeId: scriptNodeId, toNodeId: id, fromChannel: 'Text', toChannel: 'Text' },
      });
    await this.store.mutateCanvas(s, e, doc.revision, ops, c, scene);
    return {
      ...{ seriesId: s, episodeId: e, canvasId: c },
      sceneId: scene.id,
      nodeId: id,
      floor,
      scriptNodeId,
    };
  }
  async rehearse(q: RehearsalRequest, signal: AbortSignal): Promise<SpaceResult> {
    const root = this.store.requireSeriesRoot(q.seriesId);
    const floor = await readFloor(root, q.floorId, q.version);
    const occupied = floor.seats.filter((a) => a.owner);
    if (occupied.length < 2) throw Error('请先绑定至少两名演员');
    const characters=await this.store.listEntities(q.seriesId);
    const aliases=occupied.flatMap(a=>{
      const role=findCharacter(characters,a.entityId??a.owner);
      return role?.aliases?.length?[a.id+' '+role.name+' 也称 '+role.aliases.join('、')]:[];
    });
    const instruction = [q.script,...aliases, q.from ? '指定到访席位 ' + q.from : '', q.to ? '指定留守席位 ' + q.to : '']
      .filter(Boolean)
      .join('\n');
    const response = await this.director.focused(
      q.route,
      visitPrompt(
        instruction,
        occupied.map(({ name, owner, id }) => ({ name, id, owner })),
        q.seconds,
      ),
      [],
      signal,
    );
    const v = visitSchema.safeParse(parseObject(response.answer));
    if (!v.success) throw Error('导演调度无效，请检查出场角色与时长。' + v.error.issues[0].path.join('.'));
    if ((q.from && q.from !== v.data.from) || (q.to && q.to !== v.data.to))
      throw Error('导演改变了指定到访关系，本次没有改动画布。');
    const scene = spaceTake(
      floor,
      v.data,
      q.script,
      q.seconds,
      'take-' + uuidv7(),
      'play-' + uuidv7(),
      response.agent,
      response.model,
    );
    const issues = validatePerformance(scene, scene.performance!);
    if (issues.length) throw Error(issues.join('，'));
    verifyBinding(scene);
    signal.throwIfAborted();
    return this.install(q, floor, scene, q.scriptNodeId);
  }
}

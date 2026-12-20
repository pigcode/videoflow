import { castSchema, imageRoles, imageCastKey, matchCharacters } from '@shared/identity';
import { resolveCharacterUse, characterNote } from '../continuity/casting';
import { dialog, ipcMain, nativeImage, type WebContents } from 'electron';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { IPC } from '@shared/ipc';
import { uuidv7 } from '@shared/ids';
import { routingSchema } from '@shared/director-choice';
import { floorSchema, photoSchema, type DirectorImage, type SpaceScope } from '@shared/space/types';
import type { NodeTake } from '@shared/studio-types';
import { positionForNewNode } from '@shared/continuity';
import type { DirectorRuntime } from '../director/runtime';
import { type StudioStore, resolveAssetAbsPath as abs, writeFileAtomic, sha256File } from '../studio/store';
import { checkFrameImage } from '../keyframes/service';
import { sceneSchema } from '@shared/staging';
import { agentPlay, prepareStage } from '../director/flow';
import { SpaceLibrary, savePhoto, verifyPhotos, readFloor, spaceLibrary } from './library';

const id = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9_-]+$/);
const version = z.number().int().positive();
const scope = z.object({ seriesId: id, episodeId: id, canvasId: id });
const photos = z.array(photoSchema).max(12);
const survey = scope.extend({ description: z.string().trim().max(6000), photos, route: routingSchema });
const freeze = scope.extend({ draft: floorSchema, parent: z.object({ id, version }).optional() });
const rehearse = scope.extend({
  floorId: id,
  version,
  route: routingSchema,
  script: z.string().trim().min(1).max(16000),
  seconds: z.number().min(7).max(90),
  scriptNodeId: id.optional(),
  from: id.optional(),
  to: id.optional(),
});
const draw = scope.extend({
  photos,
  characterCast: castSchema.optional(),
  expectedCast: z.string().max(16000).optional(),
  targetId: id.optional(),
  sources: z.array(id).max(8),
  aspect: z.enum(['16:9', '9:16', '1:1']),
  prompt: z.string().trim().min(1).max(6000),
  route: routingSchema,
});
const inspect = (b: Buffer) => nativeImage.createFromBuffer(b).getSize();

async function selected(store: StudioStore, q: SpaceScope, ids: string[]) {
  const doc = await store.getCanvas(q.seriesId, q.episodeId, q.canvasId);
  const files = ids.map((id) => {
    const n = doc.nodes.find((a) => a.id === id);
    const path =
      n?.kind === 'Image'
        ? n.outputPath
        : n?.kind === 'Video'
          ? (n.shotMeta?.blocking?.keyframePath ?? n.shotMeta?.blocking?.snapshotPath)
          : null;
    if (!path || !/\.(png|webp|jpe?g)$/i.test(path)) throw Error('该节点没有可用图片');
    return path;
  });
  return { doc, files };
}
async function createImage(
  store: StudioStore,
  director: DirectorRuntime,
  q: DirectorImage,
  signal: AbortSignal,
) {
  const s = q.seriesId,
    e = q.episodeId,
    c = q.canvasId,
    root = store.requireSeriesRoot(s);
  await verifyPhotos(root, q.photos);
  const { doc, files } = await selected(store, q, q.sources);
  const target = q.targetId
    ? doc.nodes.find((n) => n.id === q.targetId && n.kind === 'Image' && !n.stage3d)
    : undefined;
  if (q.targetId && !target) throw Error('原图片节点已变动，请重新选择或生成独立节点');
  if (target && ['running', 'queued'].includes(target.status))
    throw Error('原节点正在生成，请等待结束或另存新节点');
  const context = await store.generationContext(s);
  const people = context.entities.filter((a) => a.kind === 'Character');
  const use = imageRoles(q.prompt, people, target, q.characterCast);
  const signature = imageCastKey(use, people);
  if (q.expectedCast !== undefined && q.expectedCast !== signature)
    throw Error('角色版本已变化，请重新核对固定人脸');
  if (use.some((p) => p.use !== 'face')) throw Error('生图只使用人脸参考，请检查角色选择');
  const cast = resolveCharacterUse(context, use, 'Image');
  if (cast.errors.length) throw Error(cast.errors.join('，'));
  const refs = Array.from(
    new Set([
      ...files,
      ...q.photos.map((item) => item.path),
      ...cast.refs.flatMap((v) => (v.image ? [v.image] : [])),
    ]),
  );
  const notes = cast.refs.map((v) =>
    characterNote(people.find((a) => a.id === v.id)!, refs.indexOf(v.image!) + 1),
  );
  const outside = matchCharacters(
    q.prompt,
    people.filter((a) => a.identity),
  ).filter((r) => r.voiceOnly && !use.some((p) => p.entityId === r.entity.id));
  if (outside.length)
    notes.push(outside.map((r) => r.entity.name).join('、') + '只在画外，画面不得出现其面部或身体。');
  if (refs.length > 8) throw Error('一次最多使用八张参考图');
  const agent = director.listInstances().find((a) => a.instanceId === q.route.instanceId && a.enabled);
  if (!agent) throw Error('请先启用出图 Agent');
  const [width, height] =
    q.aspect === '16:9' ? [1536, 864] : q.aspect === '9:16' ? [864, 1536] : [1024, 1024];
  const recipe = {
    key: 'image',
    name: '画布图片',
    time: 0,
    anchor: 0,
    prompt: ['画幅 ' + q.aspect + '。' + q.prompt, ...notes].join('\n'),
    width,
    height,
    detail: '',
    refs: refs.map((path, i) => ({ path, kind: 'set' as const, label: '参考 ' + (i + 1) })),
  };
  const input = refs.map((path) => abs(root, path)),
    model = q.route.modelId === undefined ? (agent.config.defaultModelId ?? null) : q.route.modelId;
  const started = Date.now();
  const hashes = await Promise.all(input.map(sha256File));
  for (const role of use) {
    const face = people.find((e) => e.id === role.entityId)?.identity?.face;
    if (!face || hashes[refs.indexOf(face.path)] !== face.hash)
      throw Error('固定人脸内容发生变化，未提交出图');
  }
  const bytes = await director.requestStill(agent, model, recipe, input, signal);
  signal.throwIfAborted();
  const img = checkFrameImage(bytes, inspect, recipe);
  const hash = createHash('sha256').update(bytes).digest('hex');
  if (hashes.includes(hash) || target?.takes.some((a) => a.outputDigest === hash))
    throw Error('返回的是原始参考图或已有版本');
  const unchanged =
    JSON.stringify(hashes) ===
    JSON.stringify(await Promise.all(input.map((p) => sha256File(p).catch(() => null))));
  const current = await store.getCanvas(s, e, c);
  const out = 'episodes/' + e + '/assets/keyframes/agent-' + uuidv7() + '.' + img.ext;
  await writeFileAtomic(abs(root, out), bytes);
  const fingerprint = createHash('sha256')
    .update(JSON.stringify([q.prompt, q.aspect, hashes, agent.instanceId, model]))
    .digest('hex');
  const take: NodeTake = {
    takeId: 'image-' + uuidv7(),
    providerId: 'agent:' + agent.instanceId,
    modelId: model || '@default',
    prompt: q.prompt,
    inputFingerprint: fingerprint,
    outputAssets: [out],
    outputDigest: hash,
    durationMs: Date.now() - started,
    costUsd: 0,
    computeUnits: 0,
    tags: [agent.label, ...cast.refs.map((a) => a.name + ' V' + a.version)],
    origin: 'Online',
    createdAt: new Date().toISOString(),
  };
  const meta = {
    path: out,
    agent: agent.label,
    model: model || '默认模型',
    width: img.width,
    height: img.height,
  };
  const sameCharacters = signature === imageCastKey(use, await store.listEntities(s));
  if (target && unchanged && sameCharacters && doc.revision === current.revision) {
    const old =
      target.outputPath && !target.takes.length
        ? await sha256File(abs(root, target.outputPath)).catch(() => null)
        : null;
    const original =
      old && target.outputPath
        ? {
            ...take,
            takeId: 'original-' + uuidv7(),
            modelId: target.compute?.modelId || '原图',
            providerId: target.compute?.providerId || 'manual',
            origin: 'ManualImport' as const,
            outputAssets: [target.outputPath],
            outputDigest: old,
            inputFingerprint: old,
            durationMs: 0,
            tags: [],
            prompt: target.prompt ?? '',
          }
        : undefined;
    if (!target.outputPath || target.takes.length || original) {
      const saved = await store.appendTake(s, e, target.id, take, true, c, {
        expectedRevision: doc.revision,
        ...(q.characterCast !== undefined || use.length ? { characterCast: use } : {}),
        original,
      });
      if (saved.skippedDuplicate) throw Error('Agent 返回了已有版本，已保留原图。');
      return { ...meta, nodeId: target.id, notice: '已回填原节点，并保留现有连线。' };
    }
  }
  const nodeId = 'photo-' + uuidv7().slice(-12);
  const origin = doc.nodes.find((a) => a.id === q.sources[0])?.position;
  const position = positionForNewNode(
    current,
    origin ? { x: origin.x + 368, y: origin.y } : { x: 100, y: 100 },
    365,
    426,
  );
  await store.mutateCanvas(
    s,
    e,
    current.revision,
    [
      {
        type: 'addNode',
        node: {
          id: nodeId,
          kind: 'Image',
          title: agent.label + ' · ' + q.prompt.slice(0, 32),
          position,
          outputPath: out,
          ...(q.characterCast !== undefined || use.length ? { characterCast: use } : {}),
          prompt: q.prompt,
          takes: [take],
          selectedTakeId: take.takeId,
          compute: { providerId: 'agent:' + agent.instanceId, modelId: model },
        },
      },
    ],
    c,
  );
  return { nodeId, ...meta, notice: target ? '原节点或参考有变化，新图已另存，未替换原图。' : undefined };
}

export function registerSpaces(
  store: StudioStore,
  director: DirectorRuntime,
  notify: (s: string, e: string) => void,
) {
  const library = new SpaceLibrary(store, director),
    controllers = new Map<number, AbortController>();
  async function scoped<T>(owner: WebContents, fn: (signal: AbortSignal) => Promise<T>) {
    if (controllers.has(owner.id)) throw Error('请等待当前空间或图像任务完成');
    const ctl = new AbortController(),
      key = owner.id;
    controllers.set(key, ctl);
    const stop = () => ctl.abort();
    owner.once('destroyed', stop);
    try {
      return await fn(AbortSignal.any([ctl.signal, AbortSignal.timeout(480000)]));
    } finally {
      owner.removeListener('destroyed', stop);
      controllers.delete(key);
    }
  }
  ipcMain.handle(IPC.directAgentPlay, (ev, raw) =>
    scoped(ev.sender, async (signal) => {
      const q = z
        .object({
          route: routingSchema,
          scene: sceneSchema,
          script: z.string().trim().min(1).max(18000),
          seconds: z.number().min(1).max(120),
        })
        .parse(raw);
      return agentPlay(director, q.route, q.scene, q.script, q.seconds, signal);
    }),
  );
  ipcMain.handle(IPC.directorStage, (ev, raw) =>
    scoped(ev.sender, async (signal) => {
      const q = scope
        .extend({
          nodeId: id,
          seconds: z.number().min(1).max(120).optional(),
          route: routingSchema.optional(),
        })
        .parse(raw);
      const result = await prepareStage(store, q, director, signal);
      notify(q.seriesId, q.episodeId);
      return result;
    }),
  );
  ipcMain.handle(IPC.stopSpace, (ev) => controllers.get(ev.sender.id)?.abort());
  ipcMain.handle(IPC.spaceLibrary, (_, s) => spaceLibrary(store.requireSeriesRoot(id.parse(s))));
  ipcMain.handle(IPC.spacePhotos, async (_, options, ids) => {
    const q = scope.parse(options),
      root = store.requireSeriesRoot(q.seriesId);
    const requested = z.array(id).max(12).optional().parse(ids);
    if (requested?.length) {
      const { files } = await selected(store, q, requested);
      const extra = [];
      for (const f of files) extra.push(await savePhoto(root, abs(root, f), inspect));
      return extra;
    }
    const r = await dialog.showOpenDialog({
      title: '选择全景、正反打或房间照片',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '空间参考', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
    });
    if (r.canceled) return [];
    if (r.filePaths.length > 12) throw Error('最多一次选择 12 张照片');
    const result = [];
    for (const path of r.filePaths) result.push(await savePhoto(root, path, inspect));
    return result;
  });
  ipcMain.handle(IPC.spaceSurvey, (ev, data) =>
    scoped(ev.sender, (signal) => library.survey(survey.parse(data), signal)),
  );
  ipcMain.handle(IPC.spaceFreeze, (_, data) => library.freeze(freeze.parse(data)));
  ipcMain.handle(IPC.exportFloorGlb, async (_, data, payload: unknown) => {
    const q = scope.extend({ floorId: id, version }).parse(data);
    const f = await readFloor(store.requireSeriesRoot(q.seriesId), q.floorId, q.version);
    if (!(payload instanceof Uint8Array) || payload.length < 24 || payload.length > 200 * 1024 * 1024)
      throw Error('三维片场文件大小无效');
    const buf = Buffer.from(payload);
    if (
      buf.toString('ascii', 0, 4) !== 'glTF' ||
      buf.readUInt32LE(4) !== 2 ||
      buf.readUInt32LE(8) !== buf.length ||
      buf.toString('ascii', 16, 20) !== 'JSON'
    )
      throw Error('无法读取三维片场文件');
    const gltf = JSON.parse(buf.toString('utf8', 20, 20 + buf.readUInt32LE(12)));
    if (
      gltf.scenes?.[gltf.scene]?.extras?.signature !== f.signature ||
      gltf.skins?.length ||
      gltf.animations?.length ||
      [...(gltf.images ?? []), ...(gltf.buffers ?? [])].some((o) => o.uri)
    )
      throw Error('片场版本不匹配或包含外部附件');
    const dest = await dialog.showSaveDialog({
      title: '导出空场 GLB',
      defaultPath: 'Office-V' + f.version + '.glb',
      filters: [{ name: '二进制 glTF', extensions: ['glb'] }],
    });
    if (dest.canceled || !dest.filePath) return null;
    if (!/\.glb$/i.test(dest.filePath)) throw Error('请选择 GLB 文件名');
    await writeFileAtomic(dest.filePath, buf);
    return dest.filePath;
  });
  ipcMain.handle(IPC.spaceSet, async (_, data) => {
    const q = scope.extend({ floorId: id, version }).parse(data);
    const root = store.requireSeriesRoot(q.seriesId);
    const layout = await readFloor(root, q.floorId, q.version);
    await verifyPhotos(root, layout.photos);
    const out = await library.install(q, layout);
    notify(q.seriesId, q.episodeId);
    return out;
  });
  ipcMain.handle(IPC.spaceRehearse, (ev, data) =>
    scoped(ev.sender, async (signal) => {
      const q = rehearse.parse(data),
        created = await library.rehearse(q, signal);
      notify(q.seriesId, q.episodeId);
      return created;
    }),
  );
  ipcMain.handle(IPC.agentPicture, (ev, data) =>
    scoped(ev.sender, async (signal) => {
      const q = draw.parse(data),
        result = await createImage(store, director, q, signal);
      notify(q.seriesId, q.episodeId);
      return result;
    }),
  );
}

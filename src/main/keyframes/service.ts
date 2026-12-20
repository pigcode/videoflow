import { createHash } from 'node:crypto';
import { readFile, readdir, stat } from 'node:fs/promises';
import type { DirectorRuntime } from '../director/runtime';
import type { VideoFlowDb } from '../db';
import type { ProviderRegistry } from '../providers/registry';
import { uuidv7 } from '@shared/ids';
import {
  frameRecipe,
  includeContinuity,
  imageSize,
  supportsEdit,
  type FrameRow,
  type FrameScope,
  type StillRequest,
  type StillVersion,
  type StillRecipe,
} from '@shared/keyframes';
import type { ControlFrame } from '@shared/control/tracks';
import type { TransferRecord } from '@shared/control/types';
import type { CanvasMutationOp } from '@shared/studio-types';
import { checkAssets, release } from '../control/library';
import { assessShot } from '../continuity/gate';
import {
  resolveAssetAbsPath as abs,
  sha256File,
  writeFileAtomic,
  writeJsonAtomic,
  type StudioStore,
} from '../studio/store';

export type InspectImage = (bytes: Buffer) => { width: number; height: number };
const dir = (r: TransferRecord) => r.path + '/keyframes';
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
export function checkFrameImage(data: Buffer, inspect: InspectImage, recipe: StillRecipe) {
  if (!data.length || data.length > 50 * 1024 * 1024) throw new Error('定帧图为空或超过 50 MB');
  const ext = data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    ? 'png'
    : data[0] === 255 && data[1] === 216
      ? 'jpg'
      : data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP'
        ? 'webp'
        : null;
  if (!ext) throw new Error('定帧需要可解码的 PNG、JPEG 或 WebP');
  const { width, height } = inspect(data);
  if (!(width >= 256 && height >= 256 && width * height <= 42000000))
    throw new Error('无法解码定帧，或尺寸超出可用范围');
  if (Math.abs(width / height / (recipe.width / recipe.height) - 1) > 0.06)
    throw new Error('返回图片比例与白模不同，请使用支持当前画幅的出图模型');
  return { ext, width, height };
}
export async function recipeFor(root: string, r: TransferRecord, key: string) {
  const shot = r.shots.find((s) => s.key === key);
  if (!shot || !/^S\d+$/.test(key)) throw new Error('镜头不属于该预演版本');
  const track: ControlFrame[] = JSON.parse(await readFile(abs(root, r.path + '/' + shot.tracks), 'utf8'));
  return frameRecipe(r, shot, track[shot.head]);
}
export async function versions(root: string, r: TransferRecord) {
  const folder = dir(r);
  const entries = await readdir(abs(root, folder)).catch((e) => {
    if (e.code === 'ENOENT') return [];
    throw e;
  });
  const all: StillVersion[] = [];
  for (const file of entries.filter((f) => /^still-[a-f0-9-]+\.json$/.test(f))) {
    const item = JSON.parse(await readFile(abs(root, folder + '/' + file), 'utf8')) as StillVersion;
    if (
      file !== item.id + '.json' ||
      !item.path.startsWith(folder + '/' + item.id + '.') ||
      !/^S\d+$/.test(item.key)
    )
      throw new Error('定帧版本记录异常');
    abs(root, item.path);
    all.push(item);
  }
  return all.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export class FrameService {
  private running = new Map<number, AbortController>();
  constructor(
    private store: StudioStore,
    private db: VideoFlowDb,
    private providers: ProviderRegistry,
    private inspect: InspectImage,
    private notify: (s: string, e: string) => void,
    private director?: DirectorRuntime,
  ) {}
  async source(q: FrameScope, verify = false) {
    const root = this.store.requireSeriesRoot(q.seriesId);
    const r = await release(root, q.release);
    if (r.episodeId !== q.episodeId || r.sceneId !== q.sceneId) throw new Error('请打开对应单集和片场');
    if (verify) await checkAssets(root, r);
    return { root, r };
  }
  async board(q: FrameScope) {
    const { root, r } = await this.source(q);
    const list = await versions(root, r);
    const doc = await this.store.getCanvas(q.seriesId, q.episodeId, q.canvasId);
    const ctx = await this.store.generationContext(q.seriesId);
    const rows: FrameRow[] = [];
    for (const shot of r.shots) {
      const node = doc.nodes.find(
        (n) =>
          n.shotMeta?.blocking?.control?.release === q.release &&
          n.shotMeta.blocking.control.shot === shot.key,
      );
      rows.push({
        ...(await recipeFor(root, r, shot.key)),
        current: node?.shotMeta?.blocking?.keyframePath ?? undefined,
        nodeId: node?.id,
        status: node ? assessShot(node, doc, root, ctx).keyframe.status : 'unlinked',
        versions: list.filter((a) => a.key === shot.key),
      });
    }
    return { scope: q, name: r.name, rows };
  }
  async save(
    q: FrameScope,
    recipe: StillRecipe,
    bytes: Buffer,
    meta: Pick<StillVersion, 'provider' | 'model' | 'source'>,
  ) {
    const { root, r } = await this.source(q);
    const { ext, width, height } = checkFrameImage(bytes, this.inspect, recipe);
    const hash = digest(bytes);
    if (
      hash === (await sha256File(abs(root, recipe.refs[0].path))) ||
      r.assets.some((x) => x.sha256 === hash) ||
      r.shots.some((s) => r.files[s.still] === hash) ||
      (recipe.refs.at(-1)?.kind === 'continuity' &&
        hash === (await sha256File(abs(root, recipe.refs.at(-1)!.path))))
    )
      throw new Error('返回的是白模或原始参考，请检查出图服务');
    return this.store.withSeriesLock(q.seriesId, async () => {
      const prior = (await versions(root, r)).find((a) => a.key === recipe.key && a.hash === hash);
      if (prior && (await sha256File(abs(root, prior.path)).catch(() => '')) === hash) return prior;
      const id = 'still-' + uuidv7(),
        path = dir(r) + '/' + id + '.' + ext;
      const item: StillVersion = {
        id,
        path,
        width,
        height,
        hash,
        key: recipe.key,
        createdAt: new Date().toISOString(),
        prompt: recipe.prompt,
        refs: meta.source === 'import' ? [] : recipe.refs,
        ...meta,
      };
      await writeFileAtomic(abs(root, path), bytes);
      await writeJsonAtomic(abs(root, dir(r) + '/' + id + '.json'), item);
      return item;
    });
  }
  async importFile(q: FrameScope, key: string, src: string, meta?: { model: string; prompt: string }) {
    const { root, r } = await this.source(q);
    const recipe = await recipeFor(root, r, key);
    if ((await stat(src)).size > 50 * 1024 * 1024) throw new Error('导入图片太大');
    recipe.prompt = meta?.prompt ?? '';
    return this.save(q, recipe, await readFile(src), {
      source: 'import',
      model: meta?.model ?? '',
      provider: meta ? '带记录导入' : '手动导入',
    });
  }
  cancel(owner: number) {
    this.running.get(owner)?.abort();
  }
  async generate(owner: number, q: StillRequest) {
    if (this.running.has(owner)) throw new Error('请等待当前出图完成');
    const ctl = new AbortController();
    this.running.set(owner, ctl);
    try {
      const { root, r } = await this.source(q, true);
      const provider = this.db.getProvider(q.route.providerId);
      const agent = q.route.providerId.startsWith('agent:')
        ? this.db.getAgentInstance(q.route.providerId.slice(6))
        : undefined;
      if (!agent && (!provider || !supportsEdit(provider))) throw new Error('请选择已启用的多图编辑服务');
      let recipe = await recipeFor(root, r, q.key);
      if (q.continuityId) {
        const image = (await versions(root, r)).find((v) => v.id === q.continuityId);
        if (!image || image.hash !== (await sha256File(abs(root, image.path))))
          throw new Error('连续性参考已变化');
        recipe = includeContinuity(recipe, image);
      }
      if (q.note?.trim()) recipe.prompt += '\n本轮修订意见\n' + q.note.trim();
      const input = recipe.refs.map((ref) => {
        if (!/\.(jpg|jpeg|png|webp)$/i.test(ref.path)) throw new Error('参考图类型不受支持');
        return abs(root, ref.path);
      });
      if (agent && this.director) {
        const model =
          q.route.modelId === '@default' ? (agent.config.defaultModelId ?? null) : q.route.modelId;
        const image = await this.director.requestStill(agent, model, recipe, input, ctl.signal);
        ctl.signal.throwIfAborted();
        return await this.save(q, recipe, image, {
          provider: agent.label,
          model: model || 'Agent 默认',
          source: 'agent',
        });
      }
      if (!provider) throw Error('请配置出图服务');
      if (provider.kind === 'gemini' && recipe.width / recipe.height > 2)
        throw Error('此图像通道暂不支持超宽白模，请改用支持指定尺寸的服务');
      const [width, height] = imageSize(recipe.width, recipe.height, q.route.modelId);
      const adapter = this.providers.getProvider(provider.kind);
      const ctx = await this.providers.buildContext(provider);
      ctl.signal.throwIfAborted();
      const result = await adapter.submit(ctx, {
        modelId: q.route.modelId,
        modality: 'image',
        width,
        height,
        prompt: recipe.prompt,
        refImagePaths: input,
        signal: ctl.signal,
      });
      ctl.signal.throwIfAborted();
      const image = result.kind === 'immediate' && result.outputs.find((o) => o.kind === 'image');
      if (!image) throw new Error('出图服务未返回图片，未进行自动重试');
      return await this.save(q, recipe, image.data, {
        provider: provider.label,
        model: q.route.modelId,
        source: 'provider',
      });
    } finally {
      this.running.delete(owner);
    }
  }
  async attach(q: FrameScope, choices: { key: string; id: string; previous?: string }[]) {
    const { root, r } = await this.source(q, true);
    const list = await versions(root, r);
    const { seriesId: s, episodeId: e, canvasId: c } = q;
    const doc = await this.store.getCanvas(s, e, c);
    const ops: CanvasMutationOp[] = [];
    const used = new Set<string>();
    for (const choice of choices) {
      if (used.has(choice.key)) throw new Error('同一镜头不能选择两张主定帧');
      used.add(choice.key);
      const row = list.find((v) => v.key === choice.key && v.id === choice.id);
      if (!row || (await sha256File(abs(root, row.path))) !== row.hash)
        throw new Error('候选图缺失或内容已变更');
      const node = doc.nodes.find(
        (n) =>
          n.shotMeta?.blocking?.control?.release === r.id && n.shotMeta.blocking.control.shot === row.key,
      );
      const plan = node?.shotMeta?.blocking;
      if (!node?.shotMeta || !plan) throw new Error('请先将控制镜头放回当前画布');
      if (plan.keyframePath === row.path) continue;
      if ((plan.keyframePath ?? '') !== (choice.previous ?? ''))
        throw new Error('定帧已有更改，请重新核对后选择');
      if (plan.entry === 'continuous') throw new Error('连续镜头绑定了尾帧，请先在场记调整入镜方式');
      ops.push({
        type: 'updateNode',
        nodeId: node.id,
        patch: { shotMeta: { ...node.shotMeta, blocking: { ...plan, keyframePath: row.path } } },
      });
    }
    if (ops.length) {
      await this.store.mutateCanvas(s, e, doc.revision, ops, c);
      this.notify(s, e);
    }
    return ops.length;
  }
}

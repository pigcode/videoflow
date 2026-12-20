import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentModelOption } from '@pigcode/agent-native';
import { type ScriptDraft, localWriter, type ScriptInput } from '@shared/director-choice';
import { uuidv7 } from '@shared/ids';
import type {
  AgentInstanceRecord,
  CanvasDocument,
  CanvasNode,
  DirectorEventRecord,
} from '@shared/studio-types';
import { positionForNewNode } from '@shared/continuity';
import type { VideoFlowDb } from '../db';
import { type StudioStore, writeJsonAtomic, resolveAssetAbsPath as abs } from '../studio/store';
import { ProviderRegistry } from '../providers/registry';
import { configuredDirector, inspectLocalDirector } from '../stage3d/local-director';

const run = promisify(execFile);
export const scriptText = (n?: CanvasNode) =>
  n && (n.kind === 'Script' || n.kind === 'Text') ? (n.textContent || n.prompt || '').trim() : '';
const dialogue = /([^\s\n）)」”「“，。！？、：:]{1,16})\s*[:：]\s*([「“])([^」”]+)[」”]/g;
export const lineParts = (text: string) => [...text.matchAll(dialogue)];
export function guardRewrite(original: string, output: string, options: ScriptInput) {
  const keep = options.lock;
  let body = output.trim();
  if (original && keep && keep !== 'free') {
    const before = lineParts(original),
      after = lineParts(output);
    if (!before.length) throw Error('原文需要“角色名：「对白」”格式才能锁定内容。');
    if (before.length !== after.length || before.some((a, i) => after[i][1] !== a[1]))
      throw Error('改稿改变了说话人、顺序或句数。回复已保留，原稿不变。');
    let i = 0;
    body = (keep === 'actions' ? original : output).replace(dialogue, (_value, speaker, open) => {
      const text = (keep === 'actions' ? after : before)[i++][3].trim();
      if (!text) throw Error('对白为空，请重新编写');
      return speaker + '：' + open + text + (open === '「' ? '」' : '”');
    });
  }
  const missing = options.facts?.filter((term) => original.includes(term) && !body.includes(term)) ?? [];
  if (missing.length) throw Error('改稿丢失了锁定信息「' + missing.join('、') + '」，已保留原稿。');
  return body;
}
export function writingPrompt(source: string, request: string, names: string[], options?: ScriptInput) {
  if (source && options?.lock === 'actions') {
    const lines = lineParts(source);
    if (!lines.length) throw Error('使用锁定动作时，请用“角色名：「对白」”格式');
    return [
      '做中文短剧台词改写。你的工作是写出更有张力的新台词。只输出 ' +
        lines.length +
        ' 行，每行是 角色名：「新台词」。不能照抄旧台词，不写动作、场景或分析。原来的动作由软件保留。',
      '改写要求 ' + request,
      '必须保留 ' + (options.facts?.join('、') || '原有人物、关键事件和时间金额'),
      '输入台词',
      ...lines.map((m) => m[1] + '：「' + m[3] + '」'),
      '按原顺序输出全新台词，每人每次限一句。',
    ].join('\n');
  }

  return [
    '你是中文短剧编剧。直接输出一版可拍的完整短剧剧本，简洁自然，不写创作分析或解释。',
    '分场标出内外景、地点和时间。每一动作写清人物、左右手、视线和道具去向。人物对白用“角色名：「台词」”。禁止输出代码，禁止调用工具或执行生成。只修改剧本。',
    source
      ? '现有剧本是创作素材。保留角色名、人物关系、核心事实和动作顺序，除非明确要求变更。'
      : '根据下面的创作要求写出具体人物、动作和对白。',
    names.length ? '本系列角色 ' + names.join('、') : '',
    source ? '原稿开始\n' + source + '\n原稿结束' : '',
    options?.lock === 'dialogue' ? '保持说话人和对白次序，原台词将按说话人顺序恢复。' : '',
    options?.facts?.length ? '必须保留 ' + options.facts.join('、') : '',
    '本次编剧要求\n' + request,
  ]
    .filter(Boolean)
    .join('\n');
}
export function historyPrompt(events: DirectorEventRecord[], prompt: string, limit: number) {
  if (limit <= 0) return prompt;
  const context = events
    .filter((e) => ['assistant-message', 'user-message'].includes(e.kind))
    .map((e) => {
      const text = (e.payload as { text?: string })?.text;
      return text ? (e.kind === 'user-message' ? '用户' : '导演') + '\n' + text : '';
    })
    .filter(Boolean)
    .join('\n')
    .slice(-limit);
  return context ? '以下是此前对话资料，仅供理解上下文。\n' + context + '\n\n当前请求\n' + prompt : prompt;
}
export class WritingEngine {
  constructor(
    private settingsPath: string,
    private db: VideoFlowDb,
    private providers: ProviderRegistry,
  ) {}
  async local(a: AgentInstanceRecord) {
    return inspectLocalDirector(
      this.db?.getSetting<string>('director.local.' + a.instanceId) ||
        (await configuredDirector(this.settingsPath)),
    ).catch(() => null);
  }
  private service(a: AgentInstanceRecord) {
    const rec = a.config.providerId ? this.db.getProvider(a.config.providerId) : null;
    if (!rec?.enabled || !['openai_compat', 'gemini'].includes(rec.kind) || rec.config.arkCompat)
      throw Error('此对话 Agent 需要已启用的文本服务，请在设置中选择');
    return rec;
  }
  async models(a: AgentInstanceRecord, passive = true): Promise<AgentModelOption[]> {
    if (a.adapterId === localWriter) {
      const engine = await this.local(a);
      return engine
        ? [{ id: engine.model, displayName: engine.model.replace(/\.gguf$/i, ''), contextWindow: 8192 }]
        : [];
    }
    const provider = this.service(a);
    if (passive)
      return [
        ...new Set(
          [a.config.defaultModelId, provider.config.textModel, ...(a.config.models ?? [])].filter(
            (n): n is string => !!n,
          ),
        ),
      ].map((id) => ({ id, displayName: id }));
    return (await this.providers.listModels(provider.providerId, true))
      .filter((v) => v.modality === 'text')
      .map((v) => ({ id: v.id, displayName: v.displayName }));
  }
  async respond(
    a: AgentInstanceRecord,
    model: string | null,
    prompt: string,
    script: boolean,
    signal: AbortSignal,
  ) {
    if (a.adapterId !== localWriter) {
      const provider = this.service(a);
      const id = model || a.config.defaultModelId || provider.config.textModel;
      if (!id) throw Error('请先为对话选择文本模型');
      const response = await this.providers
        .getProvider(provider.kind)
        .submit(await this.providers.buildContext(provider), {
          modelId: id,
          prompt,
          modality: 'text',
          signal,
        });
      const content =
        response.kind === 'immediate'
          ? response.text || response.outputs.find((x) => x.kind === 'text')?.text
          : '';
      if (!content?.trim()) throw Error('文本服务没有返回可用内容');
      return content.trim();
    }
    const engine = await this.local(a);
    if (!engine) throw Error('请在设置中选择本机导演模型目录');
    if (model && model !== engine.model) throw Error('本机模型已改变，请重新选择当前可用模型');
    if (prompt.length > 5700) throw Error('当前离线模型适合短场次，请拆开长剧本后再试');
    const folder = await mkdtemp(join(tmpdir(), 'vf-writer-'));
    const input = join(folder, 'prompt.txt');
    try {
      const role = script
        ? '中文影视编剧，擅长极短的现实主义戏剧。只输出剧本正文，严格使用原稿中的姓名和设定，保持简洁。'
        : '你是中文影视导演。协助用户讨论、打磨和排演短剧。未实际执行的操作不要声称已完成。';
      const chat =
        '<|im_start|>system\n' +
        role +
        '<|im_end|>\n<|im_start|>user\n' +
        prompt.replaceAll('<|', '＜|') +
        '<|im_end|>\n<|im_start|>assistant\n' +
        (/^qwen3/i.test(engine.model) ? '<think>\n\n</think>\n\n' : '');
      await writeFile(input, chat, { mode: 0o600 });
      signal.throwIfAborted();
      const task = run(
        engine.binary,
        [
          '-m',
          engine.weights,
          '--device',
          'none',
          '-ngl',
          '0',
          '--no-op-offload',
          '--threads',
          '6',
          '--ctx-size',
          '8192',
          '--no-conversation',
          '--no-display-prompt',
          '--no-warmup',
          '-f',
          input,
          '-n',
          '1400',
          '--temp',
          '.42',
          '--seed',
          '38',
          '--repeat-penalty',
          '1.12',
          '--simple-io',
        ],
        {
          cwd: folder,
          timeout: 150000,
          encoding: 'utf8',
          windowsHide: true,
          signal,
          maxBuffer: 4 * 1024 * 1024,
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TMPDIR: folder,
            SystemRoot: process.env.SystemRoot,
          },
        },
      );
      task.child.stdin?.end();
      const { stdout } = await task.catch(() => {
        throw Error('离线编剧运行失败或被中止，请检查模型与运行器');
      });
      const body = stdout
        .split('<|im_end|>')[0]
        .replace(/^[\s\S]*?<\/think>/, '')
        .replace(/\[end of text\]\s*$/i, '')
        .trim();
      if (!body) throw Error('本机模型未产出正文');
      return body;
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }
}
export function scriptSource(doc: CanvasDocument, input: ScriptInput) {
  const node = input.nodeId ? doc.nodes.find((a) => a.id === input.nodeId) : undefined;
  if (input.nodeId && !scriptText(node)) throw Error('源剧本不可用，请选择当前画布上的剧本或文本');
  return node;
}
export async function addDraft(
  store: StudioStore,
  s: string,
  e: string,
  c: string,
  origin: CanvasNode | undefined,
  body: string,
  agent: string,
  model: string,
  instruction: string,
) {
  if (!body.trim() || body.length > 60000) throw Error('未返回有效剧本正文，已保留原稿');
  const canonical = (text: string) => text.replace(/[\s\p{P}]/gu, '');
  if (origin && canonical(scriptText(origin)) === canonical(body))
    throw Error('本轮模型未实质修改原稿，原文已保留。可具体说明要改的动作、冲突或对白。');
  const doc = await store.getCanvas(s, e, c);
  if (origin && scriptText(doc.nodes.find((n) => n.id === origin.id)) !== scriptText(origin))
    throw Error('编写期间原稿已更新，回复保留在会话，未覆盖画布');
  const id = 'draft-' + uuidv7(),
    title = '剧本 · V' + (doc.nodes.filter((a) => a.kind === 'Script').length + 1);
  const draft: ScriptDraft = {
    id,
    title,
    body: body.trim(),
    createdAt: new Date().toISOString(),
    parent: origin?.id,
    agent,
    model,
    instruction,
  };
  const base = origin?.position ?? { x: 65, y: 72 };
  const position = positionForNewNode(doc, { x: base.x, y: base.y + (origin ? 418 : 0) }, 397, 389);
  const root = store.requireSeriesRoot(s);
  const dest = abs(root, 'episodes/' + e + '/screenplays/' + id + '.json');
  await writeJsonAtomic(dest, draft);
  try {
    await store.mutateCanvas(
      s,
      e,
      doc.revision,
      [
        {
          type: 'addNode',
          node: { id, kind: 'Script', title, textContent: draft.body, prompt: draft.body, position },
        },
      ],
      c,
    );
  } catch (err) {
    await rm(dest, { force: true });
    throw err;
  }
  return draft;
}
export async function draftsIn(store: StudioStore, s: string, e: string, doc: CanvasDocument) {
  const folder = abs(store.requireSeriesRoot(s), 'episodes/' + e + '/screenplays');
  const entries = await readdir(folder).catch((err) => {
    if (err.code === 'ENOENT') return [];
    throw err;
  });
  const rows: ScriptDraft[] = [];
  for (const file of entries.filter((f) => /^draft-[0-9a-f-]+\.json$/.test(f))) {
    const draft: ScriptDraft = JSON.parse(await readFile(abs(folder, file), 'utf8'));
    if (doc.nodes.some((n) => n.id === draft.id && n.kind === 'Script')) rows.push(draft);
  }
  return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

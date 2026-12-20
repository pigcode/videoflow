import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { z } from 'zod';
import { directScript, isPaperwork, resolveAction } from '@shared/acting/score';
import { localCastSchema, type Cue, type Score } from '@shared/acting/types';
import type { Stage3DScene } from '@shared/staging';

const run = promisify(execFile);
const engineFile = process.platform === 'win32' ? 'llama-completion.exe' : 'llama-completion';
export async function inspectLocalDirector(dir: string) {
  const model = (await readdir(dir)).filter((s) => s.toLowerCase().endsWith('.gguf'));
  if (model.length !== 1) throw new Error('本机导演目录中需要一份 GGUF 权重文件');
  const binary = join(dir, 'engine', engineFile),
    weights = join(dir, model[0]);
  const ok = await stat(binary)
    .then((m) => m.isFile())
    .catch(() => false);
  if (!ok) throw new Error('请选择包含 engine/' + engineFile + ' 和模型的本机导演目录');
  if (!(await stat(weights)).isFile()) throw new Error('模型路径不是文件');
  return { binary, weights, model: basename(weights) };
}
const quoted = (s: string) => JSON.stringify(JSON.stringify(s));
function promptFor(scene: Stage3DScene, script: string) {
  const actors = scene.actors.filter((a) => a.kind === 'character' && !a.hidden);
  const names = actors.map((a) => a.name);
  if (!names.length || names.some((n) => !n || n.length > 64) || new Set(names).size !== names.length)
    throw new Error('请先给演员设置不重复的短名称');
  const rule = 'actor ::= ' + names.map(quoted).join(' | ');
  const hand = 'hand ::= ' + ['left', 'right'].map(quoted).join(' | ');
  const paper = isPaperwork(script);
  const titles = Array.from(
    new Set([
      ...scene.actors
        .filter((a) => !a.hidden && a.kind === 'prop' && /表$|书$|文件$|合同$/.test(a.name))
        .map((a) => a.name),
      ...(script.includes('红头承诺书') ? ['红头承诺书'] : []),
    ]),
  );
  const grammar = paper
    ? [
        String.raw`root ::= "{\"writer\":" actor ",\"receiver\":" actor ",\"document\":" item ",\"sign\":" hand ",\"pass\":" hand ",\"receive\":" hand ",\"file\":" hand ",\"glances\":" eyes "}"`,
        rule,
        'item ::= ' + (titles.length ? titles : ['签署文件']).map(quoted).join(' | '),
        hand,
        'target ::= actor | ' + quoted('paper') + ' | ' + quoted('folder'),
        'eyes ::= "[" target "," target "," target "," target "]"',
      ]
    : [
        String.raw`root ::= "{\"actions\":[" cue ("," cue){0,15} "]}"`,
        rule,
        hand,
        String.raw`cue ::= "[" actor "," (act | aim | gesture | walk) "]"`,
        'act ::= ' + ['nod', 'lean', 'speak'].map(quoted).join(' | '),
        'aim ::= ' + quoted('gaze') + ' "," actor',
        'gesture ::= (' +
          quoted('point') +
          ' | ' +
          quoted('reach') +
          ') "," actor "," hand | ' +
          quoted('relax') +
          ' "," hand',
        'walk ::= ' +
          quoted('move') +
          ' "," (' +
          ['left', 'right', 'front', 'back', 'coordinate'].map(quoted).join(' | ') +
          ')',
      ];
  const system = paper
    ? '你是短剧演员调度师。分析表演指令，writer 是签字人，receiver 是收件人，document 是被签字的文件名称。sign、pass、receive、file 分别为签字、递纸、接纸和收进夹子用的手，惯用手为右。接纸和收进夹子必须同手。glances 是四个动作的注视目标顺序，签字看纸，递交看对方，接纸看纸，入夹看文件夹。只输出 JSON。'
    : '你是调度师。按剧本先后顺序列出动作，不能增加动作。actions 示例格式为 [["姓名","move","coordinate"],["姓名","gaze","对方姓名"],["姓名","point","对方姓名","right"],["姓名","relax","right"],["对方姓名","nod"]]。遇到坐标用 coordinate，其余行走用 left/right/front/back。看向用 gaze，指向用 point，收手用 relax，点头用 nod。无明确用手时用 right。只输出 JSON。';
  const clean = (str: string) => str.replaceAll('<|', '＜|');
  const constraint =
    paper && !/左手|左撇/.test(script)
      ? '未指定用手时，签、递、接、收都用右手，收件者左手只负责开合夹子。'
      : '';
  const prompt =
    '<|im_start|>system\n' +
    system +
    '<|im_end|>\n<|im_start|>user\n' +
    constraint +
    '场上角色为' +
    clean(names.join('，')) +
    '。保持站位关系，不看镜头。\n' +
    clean(script) +
    '\n<|im_end|>\n<|im_start|>assistant\n';
  return { prompt, grammar: grammar.join('\n') + '\n', paper };
}
const movement = z.object({ actions: z.array(z.array(z.string()).min(2).max(4)).min(1).max(16) });
export function interpretMovement(state: Stage3DScene, text: string, value: unknown, seconds: number) {
  const orders = movement.parse(value).actions;
  const coords = Array.from(text.matchAll(/[（(]\s*(-?[\d.]+)\s*[,，]\s*(-?[\d.]+)\s*[）)]/g));
  const map = new Map(state.actors.map((a) => [a.id, a.pos]));
  const actions: Cue[] = [];
  const gap = seconds / (orders.length + 0.39);
  for (const [i, [who, kind, target, hand]] of orders.entries()) {
    const cue = resolveAction(state, {
      actorId: who,
      kind: kind as Cue['kind'],
      start: (i + 0.095) * gap,
      duration: Math.min(
        gap * 0.92,
        kind === 'move' ? 2.68 : kind === 'gaze' ? 0.44 : kind === 'speak' ? 2 : 0.69,
      ),
    });
    if (cue.kind === 'move') {
      const p = map.get(cue.actorId)!;
      const pt = coords.shift();
      if (!pt && target === 'coordinate') throw new Error('剧本中没有给出走位坐标，请填写 (X, Z)');
      cue.to = pt
        ? [Number(pt[1]), p[1], Number(pt[2])]
        : [
            p[0] + (target === 'left' ? -1 : target === 'right' ? 1 : 0),
            p[1],
            p[2] + (target === 'front' ? 1 : target === 'back' ? -1 : 0),
          ];
      map.set(cue.actorId, cue.to);
    }
    if (['point', 'gaze', 'reach'].includes(kind)) cue.targetId = target;
    if (kind === 'point' || kind === 'reach' || kind === 'relax')
      cue.hand = (kind === 'relax' ? target : hand) === 'left' ? 'left' : 'right';
    actions.push(cue);
  }
  return directScript(state, text, { seconds, actions, origin: 'local' });
}
export async function inferOnCpu(dir: string, state: Stage3DScene, script: string, seconds: number) {
  if (!script.trim() || script.length > 3600) throw new Error('本机模型每次解析 1 至 3600 字的剧本');
  const { binary, weights, model } = await inspectLocalDirector(dir);
  const { prompt, grammar, paper } = promptFor(state, script);
  const folder = await mkdtemp(join(tmpdir(), 'videoflow-acting-'));
  const input = join(folder, 'direction.txt'),
    rules = join(folder, 'plan.gbnf');
  try {
    await Promise.all([
      writeFile(input, prompt, { mode: 0o600 }),
      writeFile(rules, grammar, { mode: 0o600 }),
    ]);
    // Paths come only from a native picker, never from a project or an agent.
    // Pass the script as data. No shell, network model, or GPU offloading.
    const completed = run(
      binary,
      [
        '-m',
        weights,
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
        '780',
        '--temp',
        '0',
        '--seed',
        '5',
        '--simple-io',
        '--grammar-file',
        rules,
      ],
      {
        timeout: 120000,
        cwd: folder,
        maxBuffer: 3 * 1024 * 1024,
        windowsHide: true,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          SystemRoot: process.env.SystemRoot,
          TMPDIR: folder,
        },
      },
    );
    completed.child.stdin?.end();
    const { stdout } = await completed.catch(() => {
      throw new Error('本机推理失败或超时。检查模型、运行器及可用内存，也可选规则草稿');
    });
    const obj = stdout.slice(stdout.indexOf('{'), stdout.lastIndexOf('}') + 1);
    if (!obj) throw new Error('模型没有返回调度表，请缩短剧本重试');
    const data = JSON.parse(obj);
    let score: Score;
    const notes: string[] = [];
    if (paper) {
      const decision = localCastSchema.parse(data);
      if (decision.file !== decision.receive) notes.push('已保持接表与入夹同手');
      if (decision.glances?.[1] !== decision.receiver || decision.glances[3] !== 'folder')
        notes.push('已按道具接触顺序校正视线');
      score = directScript(state, script, { decision, seconds });
      if (
        score.actions.some(
          (k) =>
            (k.kind === 'sign' || k.kind === 'pass' || k.kind === 'receive') && k.hand !== decision[k.kind],
        )
      )
        notes.push('已按剧本注明的左右手调整动作');
    } else {
      score = interpretMovement(state, script, data, seconds);
      if (
        movement.parse(data).actions.some((a) => a[1] === 'move' && a[2] !== 'coordinate') &&
        /[（(]\s*-?[\d.]+\s*[,，]/.test(script)
      )
        notes.push('已用剧本中的坐标校正走位方向');
    }
    const proposal = JSON.stringify(data);
    score.proposal = { model, notes, raw: proposal };
    return { score, model, notes, proposal };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
export async function configuredDirector(path: string) {
  const file = await readFile(path, 'utf8').catch(() => '');
  return file.trim() || process.env.VIDEOFLOW_LOCAL_DIRECTOR_DIR || '';
}

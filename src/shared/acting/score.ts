import { cameraList, type Stage3DScene, type Stage3DActor } from '../staging';
import { uid, round } from '../stage-tools';
import {
  cueSchema,
  endOf,
  propsNeeded,
  scoreSchema,
  type CastDecision,
  type Cue,
  type Score,
  verbLabel,
} from './types';
export const meetingExample =
  '甲拿起黑笔，低头在承诺书上签字，放下笔，抬眼看向乙，把表推过去。乙接住签好的表，收进红色文件夹，合上红夹，抬头看甲。';
const signed = /签下|签上|签了|签署|签[字名]|落笔|sign\b/i;
const passed = /递|推(给|向|过|出)|送到|拍向|交给|传给|pass\b|hand over/i;
const filed = /收入|收进|收起|收表|放进|放入|归档|夹入|装进|file\b/i;
const actors = (s: Stage3DScene) => s.actors.filter((a) => a.kind === 'character' && !a.hidden);
const find = (list: Stage3DActor[], id?: string) =>
  list.find((a) => a.id === id) ?? list.find((a) => a.name === id);
function locate(s: Stage3DScene, word: string) {
  const role = actors(s);
  return find(role, word) ?? (['甲', '乙', '丙'].includes(word) ? role['甲乙丙'.indexOf(word)] : undefined);
}
function oneOf(s: Stage3DScene, known: string, match: RegExp) {
  const candidates = s.actors.filter((a) => !a.hidden && a.kind !== 'character');
  return (
    candidates.find((a) => a.id === known)?.id ?? candidates.find((a) => match.test(a.name))?.id ?? known
  );
}
export function resolveAction(s: Stage3DScene, entry: Cue): Cue {
  const cue = cueSchema.parse(entry);
  const role = locate(s, cue.actorId);
  if (!role) throw new Error('找不到场上演员「' + cue.actorId + '」');
  const target =
    cue.targetId && !['$camera', '$free'].includes(cue.targetId)
      ? (find(s.actors, cue.targetId) ?? locate(s, cue.targetId))?.id
      : cue.targetId;
  if (cue.targetId && !target) throw new Error('找不到动作目标「' + cue.targetId + '」');
  return { ...cue, actorId: role.id, ...(target ? { targetId: target } : {}) };
}
function actorOf(text: string, who: Stage3DActor[], pattern: RegExp) {
  const index = text.search(pattern);
  if (index < 0) return undefined;
  const head = text.slice(0, index);
  return who
    .map((r) => [r, head.lastIndexOf(r.name)] as const)
    .filter(([, i]) => i >= 0)
    .sort((a, b) => b[1] - a[1])[0]?.[0];
}
export function isPaperwork(text: string) {
  return (
    signed.test(text) ||
    (/表|文件|纸|承诺书|合同|资料|档案/.test(text) && (passed.test(text) || filed.test(text)))
  );
}
type Direction = {
  actions?: Cue[];
  seconds?: number;
  decision?: CastDecision;
  origin?: Score['origin'];
  cuts?: Score['cuts'];
};
export function directScript(s: Stage3DScene, raw: string, opts: Direction = {}): Score {
  const text = raw.trim(),
    cast = actors(s);
  if (!cast.length) throw new Error('请先在片场添加演员');
  const seconds = opts.seconds ?? 16;
  const score: Score = {
    id: uid('act'),
    script: text,
    seconds,
    origin: opts.origin ?? (opts.decision ? 'local' : 'rules'),
    style: 'clay',
    cuts: opts.cuts ?? [],
    actions: [],
  };
  const add = (o: Stage3DActor, kind: Cue['kind'], start: number, len: number, extra: Partial<Cue> = {}) => {
    score.actions.push({
      actorId: o.id,
      kind,
      start: round((start * seconds) / 16),
      duration: round((len * seconds) / 16),
      ...extra,
    });
  };
  const custom = opts.actions?.map((a) => resolveAction(s, a));
  const paperwork = custom ? custom.some((a) => propsNeeded.has(a.kind)) : isPaperwork(text);
  if (paperwork) {
    if (cast.length < 2) throw new Error('交接需要两位演员，请先建双人对谈片场');
    const decision = opts.decision;
    const writerHint =
      custom?.find((a) => a.kind === 'sign' || a.kind === 'pass')?.actorId ?? decision?.writer;
    const receiverHint =
      custom?.find((a) => a.kind === 'receive' || a.kind === 'file')?.actorId ?? decision?.receiver;
    const writer = writerHint
      ? locate(s, writerHint)
      : (actorOf(text, cast, signed) ?? actorOf(text, cast, passed) ?? cast[0]);
    const receiver = receiverHint ? locate(s, receiverHint) : cast.find((a) => a.id !== writer?.id);
    if (!writer || !receiver || writer.id === receiver.id)
      throw new Error('签字与收件不能分给同一位演员，请核对角色');
    const heading =
      decision?.document ||
      s.actors.find((a) => a.id === 'paper' && a.name !== '文件')?.name ||
      '项目责任承诺书';
    const props = (score.stationery = {
      writer: writer.id,
      receiver: receiver.id,
      desk: oneOf(s, 'desk', /桌|台面/),
      document: oneOf(s, 'paper', /承诺|文件$|纸|表格/),
      pen: oneOf(s, 'pen', /笔/),
      folder: oneOf(s, 'folder', /夹/),
      second: s.actors.find(
        (a) => !a.hidden && a.kind === 'prop' && (a.id === 'blue' || a.name.includes('蓝色表')),
      )?.id,
      heading,
    });
    const previous = s.performance?.stationery;
    if (previous?.writer === writer.id && previous.document === props.document) {
      Object.assign(props, {
        subject: previous.subject,
        strokes: previous.strokes,
        secondTitle: previous.secondTitle,
      });
    }
    const w = writer,
      r = receiver,
      p = props.document,
      lid = props.folder;
    const explicit = (pattern: RegExp) => {
      const m = text.match(pattern);
      return m?.[1] === '左' ? 'left' : m?.[1] === '右' ? 'right' : undefined;
    };
    const signHand = explicit(/([左右])手[^，。]{0,6}签/) ?? decision?.sign ?? 'right';
    const push = explicit(/([左右])手[^，。]{0,6}(?:递|推|传|送)/) ?? decision?.pass ?? signHand;
    const receive = explicit(/([左右])手[^，。]{0,6}(?:接|收)/) ?? decision?.receive ?? 'right';
    const wHand = { hand: signHand },
      passHand = { hand: push },
      rHand = { hand: receive };
    const shouldPass = passed.test(text) || filed.test(text);
    if (!custom) {
      add(w, 'gaze', 0, 0.25, { targetId: r.id });
      add(r, 'gaze', 0, 0.25, { targetId: w.id });
      if (/「|说|道|问|喊/.test(text)) {
        add(w, 'speak', 0.13, 8.46);
        add(r, 'speak', 8.76, 7.08);
      }
      if (signed.test(text)) {
        add(w, 'nod', 0.3, 0.59, { value: 6 });
        add(w, 'gaze', 0.83, 0.38, { targetId: props.pen });
        add(w, 'lean', 0.84, 1.1, { value: 18 });
        add(w, 'pick', 0.89, 1.45, { ...wHand, targetId: props.pen });
        add(w, 'gaze', 1.7, 0.35, { targetId: p });
        add(r, 'gaze', 1.92, 0.46, { targetId: p });
        add(w, 'sign', 2.34, 2.82, { ...wHand, targetId: p });
        add(w, 'put', 5.16, 1.1, { ...wHand, targetId: props.pen });
        add(w, 'gaze', 5.57, 0.37, { targetId: r.id });
        add(w, 'lean', 5.53, 0.63, { value: 7 });
      }
      if (shouldPass) {
        add(w, 'lean', 6.24, 1.47, { value: 31 });
        add(w, 'pass', 6.31, 1.82, { ...passHand, targetId: p });
        add(r, 'gaze', 6.58, 0.38, { targetId: p });
        add(r, 'lean', 7.04, 1.08, { value: 24 });
        add(r, 'receive', 7.46, 2.01, { ...rHand, targetId: p });
        add(w, 'lean', 8.04, 1.18, { value: -6 });
        add(w, 'gaze', 8.16, 0.4, { targetId: p });
        add(r, 'gaze', 8.37, 0.35, { targetId: w.id });
        add(r, 'nod', 8.88, 0.49, { value: 7 });
        if (filed.test(text)) add(r, 'gaze', 9.32, 0.41, { targetId: lid });
        add(w, 'gaze', 10.25, 0.47, { targetId: r.id });
      }
      if (filed.test(text)) {
        add(r, 'file', 9.5, 2.24, { ...rHand, targetId: lid });
        add(r, 'close', 11.96, 1.18, { hand: receive === 'right' ? 'left' : 'right', targetId: lid });
        add(r, 'lean', 12.5, 1.23, { value: 5 });
        add(r, 'gaze', 12.18, 0.46, { targetId: w.id });
        add(w, 'nod', 13.28, 0.74, { value: 6 });
        add(w, 'lean', 13.02, 1.24, { value: 4 });
        add(r, 'nod', 15.06, 0.61, { value: 4 });
      }
    }
  } else if (!custom) {
    // Deliberately conservative offline draft. A director can provide arbitrary
    // timed cues using the same schema instead of this small verb vocabulary.
    let role = cast[0],
      lastHand: Cue['hand'] = 'right';
    const lines = text
      .replace(/（([-+\d.，,\s]+)）/g, '($1)')
      .replace(/(\d)\s*[,，]\s*(-?[\d.]+\s*\))/g, '$1/$2')
      .split(/[。，,；;\n]/)
      .map((v) => v.trim())
      .filter(Boolean);
    const positions = new Map(cast.map((a) => [a.id, a.pos]));
    for (const [i, line] of lines.entries()) {
      role = cast.find((a) => line.startsWith(a.name)) ?? locate(s, line[0]) ?? role;
      const other =
        s.actors.find((a) => a.id !== role.id && a.name && line.includes(a.name)) ??
        cast.find((a, j) => a.id !== role.id && j < 3 && line.includes('甲乙丙'[j]));
      const t = 0.25 + (12 * i) / Math.max(1, lines.length);
      if (/走|迈|退|靠近|跑/.test(line)) {
        const pt = line.match(/\(\s*(-?[\d.]+)\s*\/\s*(-?[\d.]+)\s*\)/);
        const pos = positions.get(role.id)!;
        const distance = Number(line.match(/([0-9.]+)\s*米/)?.[1] ?? 1);
        const to: Stage3DActor['pos'] = pt
          ? [Number(pt[1]), pos[1], Number(pt[2])]
          : [
              pos[0] + (/左/.test(line) ? -distance : /右/.test(line) ? distance : 0),
              pos[1],
              pos[2] + (/退/.test(line) ? -distance : /左|右/.test(line) ? 0 : distance),
            ];
        positions.set(role.id, to);
        add(role, 'move', t, Math.min(/跑/.test(line) ? 1.2 : 2.5, 11.9 / lines.length), { to });
      }
      if (/看|转头|注视|望/.test(line) && other) add(role, 'gaze', t, 0.44, { targetId: other.id });
      if (/指向|指着|伸手|接触/.test(line) && other) {
        lastHand = /左手/.test(line) ? 'left' : 'right';
        add(role, /指/.test(line) ? 'point' : 'reach', t, 0.82, { targetId: other.id, hand: lastHand });
      }
      if (/放下手|收手|收回|放松/.test(line))
        add(role, 'relax', t, 0.69, {
          hand: /左手/.test(line) ? 'left' : /右手/.test(line) ? 'right' : lastHand,
        });
      if (/点头/.test(line)) add(role, 'nod', t, 0.65, { value: 10 });
      if (/探身|前倾/.test(line)) add(role, 'lean', t, 0.72, { value: 18 });
    }
  }
  if (custom) score.actions = custom;
  if (!score.actions.length)
    throw new Error('没有提取到可执行动作。可写「甲走向右侧，看向乙」，或让 AI 导演给出分段动作。');
  score.actions.sort((a, b) => a.start - b.start);
  const parsed = scoreSchema.parse(score);
  const issues = validatePerformance(s, parsed);
  if (issues.length) throw new Error(issues.join('；'));
  return parsed;
}

export function validatePerformance(scene: Stage3DScene, score: Score) {
  const issues = new Set<string>();
  const performers = actors(scene);
  for (const action of score.actions) {
    if (!performers.some((a) => a.id === action.actorId)) issues.add('演员不存在或已隐藏');
    if (endOf(action) > score.seconds + 0.001) issues.add(verbLabel[action.kind] + '超出片长');
    if (
      action.targetId &&
      !['$camera', '$free'].includes(action.targetId) &&
      !scene.actors.some((n) => n.id === action.targetId && !n.hidden)
    )
      issues.add('目标已移除或隐藏');
    if (
      ['reach', 'point', 'gaze'].includes(action.kind) &&
      (!action.targetId || action.actorId === action.targetId)
    )
      issues.add('请指定动作或注视的目标');
    if (['reach', 'point'].includes(action.kind) && ['$free', '$camera'].includes(action.targetId ?? ''))
      issues.add('请指定场内接触或指向的物体');
    if (['reach', 'point', 'relax'].includes(action.kind) && !action.hand) issues.add('请指定动作的左右手');
    if (action.kind === 'move' && action.to?.some((v) => Math.abs(v) > 200))
      issues.add('走位坐标超出片场范围');
    if (action.kind === 'move' && !action.to) issues.add('请填写走位终点');
    if(action.kind==='pivot'&&action.yaw===undefined)issues.add('转身需要明确目标朝向');
    if(['move','rise','sit'].includes(action.kind)){
      const change=score.actions.filter(b=>b.actorId===action.actorId&&b!==action&&['rise','sit'].includes(b.kind)&&endOf(b)<=action.start+.0001).sort((a,b)=>b.start-a.start)[0];
      const seated=change?change.kind==='sit':performers.find(a=>a.id===action.actorId)?.pose==='seated';
      if(action.kind==='move'&&seated)issues.add('坐姿演员应先起身，桌边调度请用探身');
      if(action.kind==='rise'&&!seated)issues.add('起身前演员需要处于坐姿');
      if(action.kind==='sit'&&seated)issues.add('演员已经入座');
      if(score.actions.some(b=>b!==action&&b.actorId===action.actorId&&['move','rise','sit'].includes(b.kind)&&
        b.start<endOf(action)-.001&&action.start<endOf(b)-.001))issues.add('走位和起坐时间不能重叠');
    }
    if (
      ['move', 'lean', 'sign', 'pick', 'put', 'pass', 'receive', 'file', 'close'].includes(action.kind) &&
      score.actions.some(
        (b) =>
          b !== action &&
          b.kind === action.kind &&
          b.actorId === action.actorId &&
          b.start < endOf(action) - 0.001 &&
          action.start < endOf(b) - 0.001,
      )
    )
      issues.add('同一演员的动作重叠');
  }
  const props = score.stationery;
  if (score.actions.some((k) => propsNeeded.has(k.kind))) {
    if (!props) return ['请先绑定纸、笔和文件夹所在的片场'];
    for (const [id, label] of [
      [props.desk, '桌子'],
      [props.document, '表格'],
      [props.pen, '笔'],
      [props.folder, '文件夹'],
    ]) {
      if (!scene.actors.some((a) => a.id === id && !a.hidden && a.kind === 'prop'))
        issues.add('找不到' + label + '，请使用隔桌对谈模板或重新绑定道具');
    }
    if (new Set([props.desk, props.document, props.pen, props.folder]).size !== 4)
      issues.add('桌、表、笔、文件夹需要使用不同道具');
    if (
      !performers.some((p) => p.id === props.writer) ||
      !performers.some((p) => p.id === props.receiver) ||
      props.writer === props.receiver
    )
      issues.add('请为交接指定两名不同的演员');
    const used = new Set<Cue['kind']>();
    for (const step of score.actions.filter((a) => propsNeeded.has(a.kind))) {
      if (used.has(step.kind)) issues.add('每段只支持一次文件交接，请分段排演');
      used.add(step.kind);
      if (!step.hand) issues.add(verbLabel[step.kind] + '需要指定用手');
      const expected =
        step.kind === 'close' || step.kind === 'file'
          ? props.folder
          : step.kind === 'pick' || step.kind === 'put'
            ? props.pen
            : props.document;
      if (step.targetId && step.targetId !== expected) issues.add(verbLabel[step.kind] + '的道具绑定错误');
    }
    const findCue = (kind: Cue['kind']) => score.actions.find((a) => a.kind === kind);
    const sign = findCue('sign'),
      pick = findCue('pick'),
      put = findCue('put'),
      pass = findCue('pass'),
      receive = findCue('receive'),
      file = findCue('file'),
      close = findCue('close');
    for (const a of [sign, pick, put, pass])
      if (a && a.actorId !== props.writer) issues.add('请检查签字人的动作');
    for (const a of [receive, file, close])
      if (a && a.actorId !== props.receiver) issues.add('请检查收件人的动作');
    if ((pick || put) && !sign) issues.add('执笔与放笔需要包含签字动作');
    if (file && !close) issues.add('收表入夹需要安排合夹动作');
    if (sign && (!pick || !put || endOf(pick) > sign.start + 0.001 || endOf(sign) > put.start + 0.001))
      issues.add('签字要按执笔、落笔、放笔的顺序');
    if (pick && sign && put) {
      const conflict = score.actions.some(
        (c) =>
          c.actorId === props.writer &&
          ['reach', 'point'].includes(c.kind) &&
          c.start < endOf(put) &&
          endOf(c) > pick.start,
      );
      if (conflict) issues.add('签字时双手已占用，请错开手势或先放笔');
    }
    if (sign && (pick?.hand !== sign.hand || put?.hand !== sign.hand)) issues.add('签字过程中不能直接换手');
    if (put && pass && endOf(put) > pass.start + 0.001) issues.add('递表前要放下笔');
    if (pass || receive) {
      if (
        !pass ||
        !receive ||
        receive.start <= pass.start ||
        endOf(pass) - receive.start < Math.min(0.04, pass.duration * 0.2) ||
        endOf(receive) < endOf(pass)
      )
        issues.add('交接需递出后再接住，双方应有重叠时间');
    }
    if (file && (!receive || file.start < endOf(receive) - 0.001 || file.hand !== receive.hand))
      issues.add('先接稳，再用同一只手将文件收进夹子');
    if (close && (!file || close.start < endOf(file) - 0.001 || close.hand === file.hand))
      issues.add('合夹前要把送纸的手撤出');
  }
  for (const cut of score.cuts)
    if (!cameraList(scene).some((c) => c.id === cut.cameraId) || cut.start >= score.seconds)
      issues.add('切镜时间或机位无效');
  return [...issues];
}

import { useEffect, useRef, useState } from 'react';
import { ChevronRight, Clock3, Plus, Trash2 } from 'lucide-react';
import { cameraList, type Stage3DScene } from '@shared/staging';
import { endOf, propsNeeded, verbs, verbLabel, type Cue, type Score } from '@shared/acting/types';
import { round } from '@shared/stage-tools';

export const getName = (s: Stage3DScene, id?: string) =>
  id === '$camera'
    ? '摄影机'
    : id === '$free'
      ? '自由'
      : (s.actors.find((a) => a.id === id)?.name ?? id ?? '');
export const who = (s: Stage3DScene) => s.actors.filter((a) => a.kind === 'character' && !a.hidden);
const both = ['reach', 'point', 'relax'];
export const word = (s: Stage3DScene, c: Cue) =>
  [c.hand ? (c.hand === 'left' ? '左手' : '右手') : '', verbLabel[c.kind], getName(s, c.targetId)]
    .filter(Boolean)
    .join(' ');
export type EditScore = (patch: Partial<Score>) => void;
export function Numeric({
  label,
  value,
  min = -100,
  max = 120,
  step = 0.05,
  set,
}: {
  label: string;
  value: number;
  min?: number;
  max?: number;
  step?: number;
  set: (n: number) => void;
}) {
  const [draft, write] = useState(String(round(value, 3)));
  useEffect(() => {
    write(String(round(value, 3)));
  }, [value]);
  return (
    <label className="act-num">
      <span>{label}</span>
      <input
        type="number"
        aria-label={label}
        value={draft}
        min={min}
        max={max}
        step={step}
        onChange={(e) => write(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.currentTarget.blur();
        }}
        onBlur={() => {
          const number = Number(draft);
          if (draft.trim() && Number.isFinite(number) && number >= min && number <= max && number !== value)
            set(number);
          else write(String(round(value, 3)));
        }}
      />
    </label>
  );
}
function CutList({
  s,
  score,
  edit,
  time,
  jump,
}: {
  s: Stage3DScene;
  score: Score;
  edit: EditScore;
  time: number;
  jump: (v: number) => void;
}) {
  const pins = cameraList(s);
  const [pin, select] = useState(pins[0]?.id);
  const active = score.cuts.filter((c) => c.start <= time).sort((a, b) => b.start - a.start)[0];
  return (
    <>
      <div className="act-padding">
        <p className="act-note">
          {score.cuts.length
            ? '手动切镜已启用，首个切点前使用当前机位。'
            : '目前按动作自动取景，添加切点后以指定机位为准。'}
        </p>
        <div className="act-row">
          <select aria-label="切入机位" value={pin} onChange={(e) => select(e.target.value)}>
            {pins.map((a) => (
              <option value={a.id} key={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <button
            className="act-btn"
            disabled={time >= score.seconds || !pin}
            onClick={() => {
              const start = round(time, 3);
              edit({
                cuts: [...score.cuts.filter((a) => a.start !== start), { start, cameraId: pin }].sort(
                  (a, b) => a.start - b.start,
                ),
              });
            }}
          >
            <Plus size={13} />
            切点
          </button>
        </div>
      </div>
      <div className="act-scroll act-list">
        {score.cuts.map((c, i) => (
          <div key={i} className="act-row act-cut">
            <button data-current={active === c} onClick={() => jump(c.start)}>
              {c.start.toFixed(2)} s · {pins.find((p) => p.id === c.cameraId)?.name ?? c.cameraId}
            </button>
            <button title="删除切点" onClick={() => edit({ cuts: score.cuts.filter((a) => a !== c) })}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
      </div>
      {score.cuts.length > 0 && (
        <div className="act-padding">
          <button className="act-btn" onClick={() => edit({ cuts: [] })}>
            恢复自动切镜
          </button>
        </div>
      )}
    </>
  );
}
interface CuesProps {
  s: Stage3DScene;
  score: Score;
  time: number;
  jump: (time: number) => void;
  select: (idx: number) => void;
  index: number;
  edit: EditScore;
  tab: 'action' | 'cut';
  setTab: (v: 'action' | 'cut') => void;
}
export function Cues({ s, score, time, jump, select, index, edit, tab, setTab }: CuesProps) {
  const row = useRef<HTMLButtonElement>(null);
  const actors = who(s),
    actions = score.actions,
    c = actions[index];
  const [pending, setPending] = useState<Cue['kind']>('gaze');
  const [actor, choose] = useState(actors[0]?.id);
  const selected = actors.find((a) => a.id === actor) ?? actors[0];
  useEffect(() => {
    if (index >= 0) row.current?.scrollIntoView({ block: 'nearest' });
  }, [index, tab]);
  function modify(patch: Partial<Cue>) {
    const next = { ...c, ...patch };
    const list = actions.map((a, i) => (i === index ? next : a)).sort((a, b) => a.start - b.start);
    edit({ actions: list });
    select(list.indexOf(next));
  }
  function add() {
    if (!selected) return;
    const target =
      actors.find((a) => a.id !== selected.id) ?? s.actors.find((a) => a.kind === 'prop' && !a.hidden);
    const start = round(Math.min(time, score.seconds - 0.25));
    const cue: Cue = {
      actorId: selected.id,
      kind: pending,
      start,
      duration: round(Math.min(score.seconds - start, pending === 'move' ? 2 : 0.55)),
    };
    if(pending==='pivot')cue.yaw=0;
    if(pending==='rise'||pending==='sit')cue.to=[...selected.pos];
    if (pending === 'move') cue.to = [selected.pos[0] + 1, selected.pos[1], selected.pos[2]];
    if (['gaze', 'point', 'reach'].includes(pending)) cue.targetId = target?.id ?? '$free';
    if (both.includes(pending)) cue.hand = 'right';
    const list = [...actions, cue].sort((a, b) => a.start - b.start);
    edit({ actions: list });
    select(list.indexOf(cue));
  }
  function toggleHand(value: 'left' | 'right') {
    const family = ['sign', 'pick', 'put'].includes(c.kind)
      ? ['pick', 'sign', 'put']
      : ['receive', 'file', 'close'].includes(c.kind)
        ? ['receive', 'file', 'close']
        : [];
    if (!family.length) {
      modify({ hand: value });
      return;
    }
    edit({
      actions: actions.map((a) =>
        !family.includes(a.kind)
          ? a
          : {
              ...a,
              hand:
                (c.kind === 'close') === (a.kind === 'close') ? value : value === 'left' ? 'right' : 'left',
            },
      ),
    });
  }
  return (
    <>
      <div className="act-label act-tab">
        <button aria-pressed={tab === 'action'} onClick={() => setTab('action')}>
          动作表 <em>{actions.length}</em>
        </button>
        <button aria-pressed={tab === 'cut'} onClick={() => setTab('cut')}>
          切镜 <em>{score.cuts.length || '自动'}</em>
        </button>
      </div>
      {tab === 'cut' ? (
        <CutList {...{ s, score, time, edit, jump }} />
      ) : (
        <>
          <div className="act-row act-add">
            <select aria-label="新增动作演员" value={selected?.id} onChange={(e) => choose(e.target.value)}>
              {actors.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
            <select
              aria-label="新增动作类型"
              value={pending}
              onChange={(e) => setPending(e.target.value as Cue['kind'])}
            >
              {verbs
                .filter((v) => !propsNeeded.has(v))
                .map((v) => (
                  <option key={v} value={v}>
                    {verbLabel[v]}
                  </option>
                ))}
            </select>
            <button className="act-btn" title="在播放头新增动作" onClick={add} disabled={!selected}>
              <Plus size={15} />
            </button>
          </div>
          <div className="act-scroll act-list">
            {actions.map((cue, i) => {
              const name = getName(s, cue.actorId),
                text = word(s, cue);
              return (
                <button
                  ref={index === i ? row : undefined}
                  className="act-cue"
                  key={i}
                  aria-pressed={index === i}
                  data-current={time >= cue.start && time < endOf(cue)}
                  title={name + ' · ' + text}
                  onClick={() => {
                    select(i);
                    jump(cue.start);
                  }}
                >
                  <time>{cue.start.toFixed(2)}</time>
                  <span
                    className="act-role"
                    data-warm={actors.findIndex((a) => a.id === cue.actorId) % 2 === 1}
                  >
                    {name}
                  </span>
                  <span>{text}</span>
                  <ChevronRight size={12} />
                </button>
              );
            })}
          </div>
          {c && (
            <section className="act-edit">
              <div className="act-row">
                <Clock3 size={14} />
                <strong>
                  {getName(s, c.actorId)} · {verbLabel[c.kind]}
                </strong>
                <span className="act-grow" />
                <button
                  title="移除所选动作"
                  disabled={actions.length <= 1}
                  onClick={() => {
                    select(Math.max(0, index - 1));
                    edit({ actions: actions.filter((_a, i) => i !== index) });
                  }}
                >
                  <Trash2 size={14} />
                </button>
              </div>
              <div className="act-row">
                <Numeric label="开始秒数" min={0} value={c.start} set={(start) => modify({ start })} />
                <Numeric
                  label="持续秒数"
                  min={0.01}
                  value={c.duration}
                  set={(duration) => modify({ duration })}
                />
              </div>
              {c.kind==='pivot'&&<Numeric label="目标朝向 °" min={-180} max={180} step={1} value={round((c.yaw??0)*180/Math.PI)} set={n=>modify({yaw:n*Math.PI/180})}/>}
              {c.to && (
                <div className="act-row">
                  {c.to.map((v, i) => (
                    <Numeric
                      key={i}
                      label={'XYZ'[i] + ' 米'}
                      value={v}
                      set={(n) => {
                        const to = [...c.to!] as [number, number, number];
                        to[i] = n;
                        modify({ to });
                      }}
                    />
                  ))}
                </div>
              )}
              {(c.kind === 'lean' || c.kind === 'nod') && (
                <Numeric
                  label="角度"
                  step={1}
                  min={-65}
                  max={65}
                  value={c.value ?? (c.kind === 'lean' ? 18 : 10)}
                  set={(value) => modify({ value })}
                />
              )}
              <div className="act-row">
                {c.hand && (
                  <select
                    value={c.hand}
                    aria-label="动作使用手"
                    onChange={(e) => toggleHand(e.target.value as 'left' | 'right')}
                  >
                    <option value="left">左手</option>
                    <option value="right">右手</option>
                  </select>
                )}
                {c.targetId && !propsNeeded.has(c.kind) && (
                  <select
                    aria-label="动作目标"
                    value={c.targetId}
                    onChange={(e) => modify({ targetId: e.target.value })}
                  >
                    {c.kind === 'gaze' && (
                      <>
                        <option value="$free">自由</option>
                        <option value="$camera">看向摄影机</option>
                      </>
                    )}
                    {s.actors
                      .filter((n) => !n.hidden && n.id !== c.actorId)
                      .map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                  </select>
                )}
              </div>
              {propsNeeded.has(c.kind) && (
                <p className="act-note">绑定{getName(s, c.targetId)}。换手会同步关联动作。</p>
              )}
            </section>
          )}
        </>
      )}
    </>
  );
}

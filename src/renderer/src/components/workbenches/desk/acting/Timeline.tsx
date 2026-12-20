import { ChevronFirst, ChevronLast, Pause, Play, Repeat2, SkipBack } from 'lucide-react';
import { clamp } from '@shared/stage-tools';
import type { Stage3DScene } from '@shared/staging';
import { endOf, verbLabel, type Score } from '@shared/acting/types';
import { who, word } from './Cues';
const clock = (t: number) => Math.floor(t / 60) + ':' + (t % 60).toFixed(2).padStart(5, '0');
interface Props {
  s: Stage3DScene;
  score: Score;
  time: number;
  playing: boolean;
  toggle: () => void;
  jump: (sec: number) => void;
  index: number;
  pick: (idx: number) => void;
  loop: boolean;
  repeat: () => void;
  rate: number;
  speed: (n: number) => void;
}
export function Timeline({
  s,
  score,
  time,
  playing,
  toggle,
  jump,
  index,
  pick,
  loop,
  repeat,
  rate,
  speed,
}: Props) {
  const len = score.seconds;
  const pct = (n: number) => (n / len) * 100 + '%';
  return (
    <div className="act-transport">
      <div className="act-controls">
        <time>
          {clock(time)} <span>/ {clock(len)}</span>
        </time>
        <div className="act-row">
          <button title="回到开头" onClick={() => jump(0)}>
            <SkipBack size={15} />
          </button>
          <button title="上一帧" onClick={() => jump(time - 1 / 24)}>
            <ChevronFirst size={17} />
          </button>
          <button className="act-play" aria-label={playing ? '暂停表演' : '播放表演'} onClick={toggle}>
            {playing ? <Pause size={15} fill="currentColor" /> : <Play size={15} fill="currentColor" />}
          </button>
          <button title="下一帧" onClick={() => jump(time + 1 / 24)}>
            <ChevronLast size={17} />
          </button>
          <button title="循环播放" aria-pressed={loop} onClick={repeat}>
            <Repeat2 size={16} />
          </button>
        </div>
        <select title="预演速度" value={rate} onChange={(e) => speed(Number(e.target.value))}>
          {[0.25, 0.5, 1, 1.5, 2].map((r) => (
            <option value={r} key={r}>
              {r} ×
            </option>
          ))}
        </select>
      </div>
      <input
        className="act-seek"
        type="range"
        aria-label="表演时间"
        min={0}
        max={len}
        step="any"
        value={time}
        onChange={(e) => jump(Number(e.target.value))}
      />
      <div className="act-tracks act-scroll">
        {who(s).map((person, i) => (
          <div key={person.id} className="act-track">
            <span className="act-role" data-warm={i % 2 === 1}>
              {person.name}
            </span>
            <div
              className="act-lanes"
              data-warm={i % 2 === 1}
              onClick={(e) => {
                const b = e.currentTarget.getBoundingClientRect();
                jump(clamp((e.clientX - b.left) / b.width, 0, 1) * len);
              }}
            >
              {score.actions.map((a, k) => {
                if (a.actorId !== person.id) return null;
                const lane =
                  a.kind === 'gaze'
                    ? 0
                    : a.kind === 'speak'
                      ? 3
                      : ['lean', 'nod', 'move'].includes(a.kind)
                        ? 1
                        : 2;
                const wide = a.duration / len > 0.079;
                return (
                  <button
                    key={k}
                    title={word(s, a) + ' · ' + a.start.toFixed(2) + 's'}
                    style={{ left: pct(a.start), width: pct(a.duration), top: [0, 9, 18, 37][lane] }}
                    aria-pressed={index === k}
                    data-lane={lane}
                    data-current={time >= a.start && time < endOf(a)}
                    onClick={(e) => {
                      e.stopPropagation();
                      pick(k);
                      jump(a.start);
                    }}
                  >
                    {lane === 2 && wide ? verbLabel[a.kind] : ''}
                  </button>
                );
              })}
              <i style={{ left: pct(time) }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

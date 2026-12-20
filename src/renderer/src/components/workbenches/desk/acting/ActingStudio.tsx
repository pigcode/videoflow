import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bone,
  Box,
  Check,
  CircleAlert,
  Clapperboard,
  ChevronsRight,
  Film,
  Focus,
  FolderOpen,
  Globe,
  LoaderCircle,
  Redo2,
  RotateCcw,
  Save,
  Undo2,
  X,
} from 'lucide-react';
import { clamp, ratio, round, uid } from '@shared/stage-tools';
import { createMediaUrl } from '@shared/ids';
import type { Score } from '@shared/acting/types';
import { validatePerformance } from '@shared/acting/score';
import { tableAt } from '@shared/acting/step';
import type { Desk } from '../useDesk';
import { IconTap } from '../fields';
import { CastPanel, ScriptPanel, draftText, type RunJob } from './Cast';
import { Cues, getName, who, type EditScore } from './Cues';
import { Timeline } from './Timeline';
import { Player, outputSize } from './player';
import type { View } from './theater';
import { takeAt } from '@shared/control/lens';
import './acting.css';
import { ControlStudio } from '../control/ControlStudio';

const source = { rules: '规则草稿', local: '本机 AI', manual: '手动编排', assistant: 'AI 导演' };
export default function ActingStudio({ d, close }: { d: Desk; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const player = useRef<Player | null>(null);
  const sound = useRef<HTMLAudioElement>(null);
  const [transfer, control] = useState(d.opts.command==='references');
  const s = d.stage,
    stored = s.performance;
  const [duration, length] = useState(16);
  const score: Score = stored ?? {
    id: 'preview',
    origin: 'manual',
    seconds: duration,
    style: 'clay',
    actions: [],
    script: '',
    cuts: [],
  };
  const [script, setScript] = useState(() => stored?.script || d.opts.incoming?.trim() || draftText(d));
  const previousText = useRef(stored?.script);
  useEffect(() => {
    const before = previousText.current;
    if (stored?.script && before !== stored.script)
      setScript((current) => (!before || current.trim() === before ? stored.script : current));
    previousText.current = stored?.script;
  }, [stored?.script]);
  const [engine, setEngine] = useState<string | null>(null);
  const [view, setView] = useState<View>('stage');
  const [tab, setTab] = useState<'action' | 'cut'>('action');
  const [helpers, show] = useState(false);
  const [time, place] = useState(0),
    now = useRef(0);
  const [playing, play] = useState(false);
  const [loop, repeat] = useState(false),
    [rate, speed] = useState(1);
  const [index, select] = useState(() =>
    Math.max(
      0,
      score.actions.findIndex((c) => c.kind === 'sign' || c.kind === 'move'),
    ),
  );
  const [status, message] = useState(''),
    [error, fail] = useState('');
  const [task, doing] = useState(''),
    [progress, setProgress] = useState(0);
  const [result, setResult] = useState<{ path: string; node?: string; depth?: string }>();
  const stop = useRef(false),
    locked = useRef(false);
  const [ready, setReady] = useState(false);
  const stageAspect = view === 'cut' ? ratio(d.aspect) : 16 / 9;
  const [width, height] = outputSize(stageAspect);
  const issue = stored ? validatePerformance(s, score)[0] : undefined;
  const blocked = !stored || !!issue || !ready || !!task || script.trim() !== stored.script.trim();
  const q = tableAt(s, score, time);
  const shot = takeAt(s, score, q, time, stageAspect);
  const setTime = (t: number) => {
    now.current = t;
    place(t);
  };
  const jump = (t: number) => {
    play(false);
    setTime(clamp(t, 0, score.seconds));
  };
  const toggle = () => {
    if (!playing && time >= score.seconds - 1e-4) setTime(0);
    play(!playing);
  };
  const notice = (str: string) => {
    message(str);
    fail('');
  };
  const problem = useCallback((msg: string) => {
    fail(msg.replace(/^.*?Error: /, ''));
    play(false);
  }, []);
  useEffect(() => {
    window.videoflow
      .localDirector()
      .then(setEngine)
      .catch((e) => problem(String(e)));
  }, [problem]);
  useLayoutEffect(() => {
    if (!ref.current) return;
    stop.current = false;
    try {
      player.current = new Player(ref.current, problem);
    } catch (e) {
      problem('WebGL 初始化失败。' + String(e));
    }
    return () => {
      stop.current = true;
      player.current?.dispose();
      player.current = null;
    };
  }, [problem]);
  useLayoutEffect(() => {
    let live = true;
    const engine = player.current;
    if (!engine) return;
    setReady(false);
    try {
      const plan = s.performance ?? {
        id: 'idle',
        origin: 'manual' as const,
        style: 'clay' as const,
        script: '',
        actions: [],
        cuts: [],
        seconds: 16,
      };
      void engine
        .load(d.s, s, plan)
        .then(() => {
          if (live) setReady(true);
        })
        .catch((e) => {
          if (live) problem(String(e));
        });
    } catch (e) {
      problem(String(e));
    }
    return () => {
      live = false;
    };
  }, [s, d.s, problem]);
  useLayoutEffect(() => {
    try {
      player.current?.seek(time, { view, helpers, aspect: stageAspect });
    } catch (e) {
      problem(String(e));
    }
  }, [time, view, helpers, stageAspect, ready, problem]);
  useEffect(() => {
    if (!status) return;
    const reset = setTimeout(() => message(''), 7200);
    return () => clearTimeout(reset);
  }, [status]);
  useEffect(() => {
    if (!playing) return;
    let frame = 0,
      prev = 0;
    let base = performance.now() - (now.current * 1000) / rate;
    const audio = sound.current;
    const sync = () => {
      if (!audio) return;
      audio.currentTime = now.current;
      audio.playbackRate = rate;
      void audio.play().catch((e) => {
        if (e.name !== 'AbortError') problem('音频读取失败，可移除音轨后重试');
      });
    };
    sync();
    const tick = (stamp: number) => {
      let t = ((stamp - base) * rate) / 1000;
      if (t >= score.seconds) {
        if (!loop) {
          setTime(score.seconds);
          play(false);
          return;
        }
        base = stamp;
        t = 0;
        setTime(0);
        sync();
      }
      if (stamp - prev >= 1000 / 27) {
        prev = stamp;
        setTime(clamp(t, 0, score.seconds));
        if (audio && !audio.paused && Math.abs(audio.currentTime - t) > 0.25) audio.currentTime = t;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      audio?.pause();
    };
  }, [playing, loop, rate, score.seconds, score.dialogue, problem]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (transfer || document.querySelector('.space-lab, .vf-pick')) return;
      const el = e.target as HTMLElement;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!task) close();
        else if (task === 'Agent 正在排演') void window.videoflow.stopSpace();
        else if (task.startsWith('导出') && progress < 0.94) stop.current = true;
        return;
      }
      if (el.matches('input,textarea,select,[contenteditable="true"]') || task) return;
      if (e.code === 'Space' && stored) toggle();
      else if (e.key === 'ArrowLeft') jump(time - 1 / 24);
      else if (e.key === 'ArrowRight') jump(time + 1 / 24);
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') undo(!e.shiftKey);
      else return;
      e.stopPropagation();
      e.preventDefault();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  const run: RunJob = async (title, fn) => {
    if (locked.current) return;
    locked.current = true;
    stop.current = false;
    play(false);
    fail('');
    message('');
    doing(title);
    setProgress(0);
    try {
      await fn();
    } catch (e) {
      problem(String(e));
    } finally {
      locked.current = false;
      doing('');
      setProgress(0);
    }
  };
  const edit: EditScore = (patch) => {
    play(false);
    setResult(undefined);
    fail('');
    d.setScene({ performance: { ...score, origin: 'manual', ...patch, id: uid('act') } });
  };
  const apply = (next: Score) => {
    setTime(0);
    setResult(undefined);
    setTab('action');
    select(
      Math.max(
        0,
        next.actions.findIndex((a) => a.kind === 'sign' || a.kind === 'move'),
      ),
    );
    d.setScene({ performance: { ...next, dialogue: next.script.trim() === score.script.trim() ? score.dialogue : undefined } });
    setScript(next.script);
    setView('stage');
    show(false);
  };
  function undo(back = true) {
    play(false);
    d.undo(back);
    setTime(0);
    select(0);
    setResult(undefined);
    fail('');
  }
  const resize = (n: number) => {
    const k = n / score.seconds;
    setTime(time * k);
    if (stored)
      edit({
        seconds: n,
        actions: score.actions.map((a) => ({
          ...a,
          start: round(a.start * k, 6),
          duration: round(a.duration * k, 6),
        })),
        cuts: score.cuts.map((c) => ({ ...c, start: round(c.start * k, 6) })),
      });
    else length(n);
  };
  function output(kind: 'mp4' | 'glb') {
    const p = player.current;
    if (!p || blocked) return;
    run(kind === 'mp4' ? '导出白模与深度视频' : '导出骨骼动画', async () => {
      await d.save();
      const res = await p.export(
        { seriesId: d.s, episodeId: d.e, sceneId: s.id, canvasId: d.opts.canvasId ?? 'main' },
        kind,
        setProgress,
        () => stop.current,
      );
      setResult(res);
      notice(kind === 'mp4' ? '表演参考已放回画布' : 'GLB 已保存到本集的三维素材中');
    });
  }
  const reveal = (relPath: string) => void window.videoflow.revealInFolder({ seriesId: d.s, relPath });
  return (
    <section className="act-studio" data-testid="acting-studio" aria-label="表演预演">
      <div className="act-inner" inert={!!task || transfer}>
        <header className="act-top titlebar-drag">
          <button className="act-btn" title="返回 3D 导演台" onClick={close}>
            <ArrowLeft size={15} />
            导演台
          </button>
          <strong>表演预演</strong>
          <span className="act-ellip act-muted">{s.title}</span>
          <span className="act-grow" />
          <IconTap title="撤销表演编辑" disabled={!d.canUndo} onClick={() => undo()}>
            <Undo2 />
          </IconTap>
          <IconTap title="重做表演编辑" disabled={!d.canRedo} onClick={() => undo(false)}>
            <Redo2 />
          </IconTap>
          <button
            className="act-btn"
            onClick={() =>
              run('保存表演', async () => {
                await d.save();
                notice('片场与调度已保存');
              })
            }
          >
            {d.dirty ? <Save size={14} /> : <Check size={14} />}
            {d.dirty ? '保存' : '已保存'}
          </button>
          <button className="act-btn" disabled={blocked} onClick={() => output('glb')}>
            <Box size={14} />
            骨骼 GLB
          </button>
          <button className="act-btn act-primary" disabled={blocked} onClick={() => output('mp4')}>
            <Film size={14} />
            导出预演
          </button>
          <button
            className="act-btn"
            onClick={() => {
              play(false);
              control(true);
            }}
          >
            <ChevronsRight size={15} />
            ComfyUI 转绘
          </button>
        </header>
        <div className="act-grid">
          <aside className="act-side act-scroll">
            <ScriptPanel
              {...{ d, engine, setEngine, apply, run, script, setScript, notice }}
              busy={!!task}
              seconds={score.seconds}
              length={resize}
            />
            <CastPanel
              {...{ d, run, notice }}
              score={stored}
              audio={(dialogue) => edit({ dialogue, origin: score.origin })}
            />
          </aside>
          <main className="act-screen">
            <div className="act-view">
              <div className="act-switch">
                <button aria-pressed={view === 'stage'} onClick={() => setView('stage')}>
                  <Focus size={14} />
                  固定全景
                </button>
                <button aria-pressed={view === 'cut'} onClick={() => setView('cut')}>
                  <Clapperboard size={14} />
                  分镜
                </button>
                <button aria-pressed={view === 'free'} onClick={() => setView('free')}>
                  <Globe size={14} />
                  自由
                </button>
              </div>
              {view === 'free' && (
                <button title="重置自由视角" onClick={() => player.current?.reset()}>
                  <RotateCcw size={14} />
                </button>
              )}
              <span className="act-grow" />
              <button className="act-btn" aria-pressed={helpers} onClick={() => show(!helpers)}>
                <Bone size={14} />
                骨骼与视线
              </button>
            </div>
            <div className="act-window">
              <div className="act-host" ref={ref} />
              {!stored && <span className="act-empty">填写剧本并排演，或从动作表添加第一个动作</span>}
              {(issue || error || status || result) && (
                <div role="status" className="act-flash" data-fail={!!issue || !!error}>
                  {issue || error ? <CircleAlert size={15} /> : <Check size={15} />}
                  <span>{error || issue || status || '已导出'}</span>
                  {!error && !issue && result && (
                    <>
                      <button onClick={() => reveal(result.path)}>
                        <FolderOpen size={13} />
                        定位
                      </button>
                      {result.depth && <button onClick={() => reveal(result.depth!)}>深度</button>}
                      {result.node && d.opts.onPublished && (
                        <button onClick={() => d.opts.onPublished!(result.node!)}>查看画布</button>
                      )}
                    </>
                  )}
                  {!issue && (
                    <button
                      title="关闭提示"
                      onClick={() => {
                        message('');
                        fail('');
                        setResult(undefined);
                      }}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              )}
            </div>
            <div className="act-meta">
              <span>{stored ? source[score.origin] : '尚未排演'}</span>
              <span>{view === 'cut' ? shot.name : view === 'free' ? '拖动旋转，滚轮缩放' : '固定机位'}</span>
              {q && <span>文件 · {getName(s, q.owner)}</span>}
              <span className="act-grow" />
              <span>
                {width} × {height} · 24 fps
              </span>
            </div>
            {stored ? (
              <Timeline
                {...{ s, score, time, playing, toggle, jump, index, loop, rate, speed }}
                repeat={() => repeat(!loop)}
                pick={(i) => {
                  setTab('action');
                  select(i);
                }}
              />
            ) : (
              <div className="act-start">
                支持走位、视线、探身和手部动作。
                {who(s).some((a) => a.pose === 'seated')
                  ? '隔桌对谈支持签字、交接和收表。'
                  : '可用 (X, Z) 指定地面坐标。'}
              </div>
            )}
          </main>
          <aside className="act-right">
            <Cues
              {...{ s, score, time, jump, select, index, edit, tab }}
              setTab={(v) => {
                setTab(v);
                if (v === 'cut') setView('cut');
              }}
            />
          </aside>
        </div>
      </div>
      {transfer && (
        <ControlStudio
          d={d}
          close={() => control(false)}
          active={!blocked}
          applied={() => {
            control(false);
            jump(0);
            select(0);
            notice('已套用动作，请核对当前演员和道具');
          }}
        />
      )}
      {score.dialogue && <audio preload="auto" ref={sound} src={createMediaUrl(d.s, score.dialogue)} />}
      {task && (
        <div className="act-busy" role="status">
          <div>
            <LoaderCircle className="animate-spin" size={19} />
            <strong>{progress >= 0.94 && task.includes('视频') ? '正在封装视频' : task}</strong>
            {task === 'Agent 正在排演' && (
              <button className="act-btn" onClick={() => void window.videoflow.stopSpace()}>取消</button>
            )}
            {task.startsWith('导出') && (
              <>
                <progress max={1} value={progress} />
                <span>{Math.round(progress * 100)}%</span>
                {progress < 0.94 && (
                  <button
                    className="act-btn"
                    onClick={() => {
                      stop.current = true;
                    }}
                  >
                    取消
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

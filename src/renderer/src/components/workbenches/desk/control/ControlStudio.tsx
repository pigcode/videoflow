import FrameDesk from '../../../director/FrameDesk';
import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Check,
  ChevronsRight,
  CircleAlert,
  FolderOpen,
  Layers3,
  LoaderCircle,
  MonitorPlay,
  RefreshCcw,
  ScanLine,
  X,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import { type LiveStyle, planShots, renderSize, type TransferSettings } from '@shared/control/plan';
import { actorRole, actors, inheritStyle, restage } from '@shared/control/reuse';
import {
  type LibraryResponse,
  type ReviewResult,
  type ShotFiles,
  type TransferInfo,
  streams,
  type Stream,
} from '@shared/control/types';
import type { Desk } from '../useDesk';
import { renderControls } from './render';
import './control.css';

const label: Record<Stream, string> = { clay: '白模', pose: '姿态', depth: '深度', matte: '修复区' };
const slotLabel = { portrait: '角色脸', outfit: '服装', voice: '声线', set: '布景' };
const bytes = (n: number) => (n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.ceil(n / 1024) + ' KB');
const stamp = (x: string) => new Date(x).toLocaleString('zh-CN', { hour12: false });
const catalog0: LibraryResponse = { history: [], bytes: 0, unique: 0, accepted: [] };
const url = (s: string, rel: string) => createMediaUrl(s, rel);
type Slot = keyof typeof slotLabel;
type Job = (text: string, fn: () => Promise<void>) => void;

function Asset({
  s,
  path,
  slot,
  onPick,
  fixed,
  clear,
}: {
  s: string;
  path?: string;
  slot: Slot;
  onPick: () => void;
  fixed?:boolean;
  clear: () => void;
}) {
  return (
    <span className="ctl-asset">
      <button onClick={onPick} disabled={fixed} title={fixed?'跟随共享库锁定版本':path || '选择' + slotLabel[slot]}>
        {path && slot !== 'voice' ? (
          <img src={url(s, path)} alt={slotLabel[slot]} />
        ) : (
          <span>{path ? '已选' : '＋'}</span>
        )}
        {slotLabel[slot]}
      </button>
      {path && !fixed && (
        <button className="ctl-clear" title={'移除' + slotLabel[slot]} onClick={clear}>
          <X size={11} />
        </button>
      )}
    </span>
  );
}
interface PlaybackProps {
  s: string;
  record: ReviewResult['record'];
  shot: ShotFiles;
  track: Stream;
  setTrack: (kind: Stream) => void;
}
function Playback({ s, record, shot, track, setTrack }: PlaybackProps) {
  const ref = useRef<HTMLVideoElement>(null);
  const [time, set] = useState(shot.head / 24);
  const [full, whole] = useState(false);
  const request = useRef(shot.head / 24);
  const lo = full ? 0 : shot.head / 24,
    hi = (shot.length - (full ? 0 : shot.tail)) / 24;
  const at = (n: number) => {
    const value = Math.min(hi, Math.max(lo, n));
    set(value);
    request.current = value;
    if (ref.current) ref.current.currentTime = value;
  };
  const activate = (kind: Stream) => {
    request.current = time;
    setTrack(kind);
  };
  return (
    <div className="ctl-film">
      <div className="ctl-row ctl-tools">
        {streams.map((id) => (
          <button key={id} aria-pressed={track === id} onClick={() => activate(id)}>
            {label[id]}
          </button>
        ))}
      </div>
      <div className="ctl-watch">
        <video
          ref={ref}
          key={shot.key + track}
          src={url(s, record.path + '/inputs/' + shot.clips[track])}
          muted
          preload="auto"
          controls
          playsInline
          onLoadedMetadata={() => at(request.current)}
          onPlay={() => {
            if (time >= hi - 1 / 24 || time < lo) at(lo);
          }}
          onTimeUpdate={(e) => {
            const video = e.currentTarget;
            if (!video.paused && video.currentTime >= hi) {
              video.pause();
              at(Math.max(lo, hi - 1 / 24));
              return;
            }
            set(video.currentTime);
          }}
        />
      </div>
      <div className="ctl-row">
        <strong>
          {shot.key} · {shot.name}
        </strong>
        <span className="act-grow" />
        <span>
          {Math.round(time * 24)} / {shot.length - 1} 帧
        </span>
      </div>
      <input
        type="range"
        min={lo}
        max={Math.max(lo, hi - 1 / 24)}
        step={1 / 24}
        value={Math.max(lo, Math.min(hi - 1 / 24, time))}
        aria-label="转绘逐帧"
        onChange={(e) => {
          ref.current?.pause();
          at(Number(e.target.value));
        }}
      />
      <div className="ctl-row">
        <label>
          <input
            type="checkbox"
            checked={full}
            onChange={() => {
              whole(!full);
              at(shot.head / 24);
            }}
          />{' '}
          显示预留帧
        </label>
        <span className="act-grow" />
        <button
          onClick={() => {
            ref.current?.pause();
            at(time - 1 / 24);
          }}
        >
          上一帧
        </button>
        <button
          onClick={() => {
            ref.current?.pause();
            at(time + 1 / 24);
          }}
        >
          下一帧
        </button>
      </div>
      <small>
        {track === 'matte'
          ? '红色为手和交互道具，黄色为可见纸面，蓝色为头部。'
          : '原片 ' +
            shot.start +
            ' 至 ' +
            (shot.end - 1) +
            ' 帧，回剪保留控制视频 ' +
            shot.head +
            ' 至 ' +
            (shot.length - shot.tail - 1) +
            ' 帧。'}
      </small>
    </div>
  );
}
export function ControlStudio({
  d,
  close,
  applied,
  active,
}: {
  d: Desk;
  close: () => void;
  applied: () => void;
  active: boolean;
}) {
  const api = window.videoflow;
  const scene = d.stage,
    score = scene.performance;
  const people = actors(scene),
    scope = { seriesId: d.s, episodeId: d.e, sceneId: scene.id, canvasId: d.opts.canvasId ?? 'main' };
  const pinOf=(i:number)=>people[i]?actorRole(people[i],d.opts.entities??[])?.identity:undefined;
  const [catalog, library] = useState(catalog0),
    [chosen, choice] = useState<ReviewResult>();
  const [index, select] = useState(0),
    [tab, page] = useState<'prepare' | 'review' | 'library'>('prepare');
  const [track, change] = useState<Stream>('clay');
  const [message, note] = useState(''),
    [error, warn] = useState('');
  const [task, setTask] = useState(''),
    [percent, progress] = useState(-1);
  const [output, open] = useState('');
  const [prefs, write] = useState<TransferSettings>({
    aspect: d.aspect,
    steps: 8,
    density: 'preview',
    strength: 1,
    seed: 610401,
    mode: 'auto',
    sound: !!score?.dialogue,
    style: inheritStyle(scene, d.opts.entities ?? []),
  });
  const [stills,showStills]=useState(false);
  const [edition, revise] = useState('');
  const [previous, pickPrevious] = useState('');
  const busy = useRef(false),
    interrupted = useRef(false),
    dirty = useRef(false);
  const record = chosen?.record,
    shot = record?.shots[index];
  const outcomes = chosen?.candidates.filter((c) => c.key === shot?.key) ?? [];
  const result = outcomes.find((c) => c.id === previous) ?? outcomes[0];
  const self = record?.episodeId === d.e && record?.sceneId === scene.id;
  const planned = score && active ? planShots(scene, score, prefs.aspect, prefs.mode) : [];
  const [width, height] = renderSize(prefs.aspect, prefs.density);
  function fail(e: unknown) {
    warn(
      String(e)
        .replace(/^.*?Error: (?!Error: )/, '')
        .replace(/^.*?Error: /, ''),
    );
  }
  async function refresh() {
    const shelf = await api.controlLibrary(d.s);
    library(shelf);
    return shelf;
  }
  async function inspect(info: TransferInfo) {
    const version = await api.controlVersion(d.s, info.id);
    choice(version);
    revise(info.id);
    select(0);
    change('clay');
    return version;
  }
  useEffect(() => {
    let live = true;
    interrupted.current = false;
    void api
      .controlLibrary(d.s)
      .then(async (data) => {
        if (!live) return;
        library(data);
        const item = data.history.find((v) => v.episodeId === d.e && v.sceneId === scene.id);
        if (!item) return;
        const detail = await api.controlVersion(d.s, item.id);
        if (!live || dirty.current) return;
        choice(detail);
        revise(item.id);
        if (!dirty.current)
          write({
            ...detail.record.settings,
            style: inheritStyle(d.stage, d.opts.entities ?? [], item),
            aspect: d.aspect,
            shot: undefined,
            sound: !!score?.dialogue,
          });
        if(d.opts.command!=='references')page('review');
      })
      .catch(fail);
    return () => {
      live = false;
      interrupted.current = true;
    };
  }, [d.s, d.e, scene.id, d.aspect, api, score?.dialogue]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if(stills)return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!busy.current) close();
        else if (percent >= 0 && percent < 1) interrupted.current = true;
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  const job: Job = async (title, fn) => {
    if (busy.current) return;
    dirty.current = true;
    busy.current = true;
    interrupted.current = false;
    setTask(title);
    progress(-1);
    warn('');
    note('');
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      busy.current = false;
      setTask('');
      progress(-1);
    }
  };
  const update = (patch: Partial<TransferSettings>) => {
    dirty.current = true;
    write((p) => ({ ...p, ...patch }));
  };
  const style = (patch: Partial<LiveStyle>) => update({ style: { ...prefs.style, ...patch } });
  const bind = (slot: Slot, i: number, path?: string) => {
    if (slot === 'set') style({ set: path });
    else style({ cast: prefs.style.cast.map((r, k) => (i === k ? { ...r, [slot]: path } : r)) });
  };
  const choose = (slot: Slot, i = -1) =>
    job('导入' + slotLabel[slot], async () => {
      const audio = slot === 'voice';
      const sourcePath = await api.openFile({
        title: '选择' + slotLabel[slot],
        filters: [
          {
            name: slotLabel[slot],
            extensions: audio ? ['wav', 'flac', 'mp3', 'm4a', 'ogg'] : ['png', 'webp', 'jpg', 'jpeg'],
          },
        ],
      });
      if (!sourcePath) return;
      const target = slot === 'set' ? 'scenes' : audio ? 'voices' : 'cast';
      const file = await api.importAssetFile({
        seriesId: d.s,
        target,
        sourcePath,
        entityId: people[i]?.entityId ?? undefined,
      });
      bind(slot, i, file.assetPath);
    });
  const reveal = (relPath: string) => void api.revealInFolder({ seriesId: d.s, relPath }).catch(fail);
  const build = () =>
    job('准备控制素材', async () => {
      const state = await d.save();
      if (!state.performance) throw new Error('请先创建表演');
      const made = await renderControls(
        { ...scope, settings: prefs, performanceId: state.performance.id },
        state,
        (label, val) => {
          setTask(label);
          progress(val);
        },
        () => interrupted.current,
      );
      open('');
      await refresh();
      await inspect(made.info);
      page('review');
      note('本地导出 ' + made.info.count + ' 镜，复用 ' + made.reused + ' 个历史素材引用。未提交生成。');
    });
  const req = record && shot ? { ...scope, release: record.id, shot: shot.key } : null;
  const draft = () =>
    record &&
    job('核对文件并创建草稿', async () => {
      const result = await api.draftControl({ ...scope, release: record.id });
      open(result.nodes[0] ?? '');
      note(
        result.added
          ? '已新增 ' + result.added + ' 个待审核镜头，未启动推理。'
          : '本版本已经在画布中，保留已有编辑。',
      );
    });
  const read = () =>
    req &&
    job('按原帧号对比手和脸的位置', async () => {
      const item = await api.inspectControl(req);
      if (!item) return;
      pickPrevious(item.id);
      choice(
        (prev) =>
          prev && {
            record: prev.record,
            candidates: [item, ...prev.candidates.filter((x) => x.id !== item.id)],
          },
      );
      note('已完成本地抽检。疑点需人工复核。');
    });
  const submit = () =>
    req &&
    result &&
    job('挂入场记', async () => {
      const next = await api.useControl(req, result.id);
      open(next);
      note('已放进镜头版本并选中。请回场记复核。');
    });
  const promote = () =>
    req &&
    job('核验放行记录', async () => {
      const path = await api.promoteControl(req);
      await refresh();
      note('已归档审核通过的所选成片。');
      reveal(path);
    });
  const reuse = (info: TransferInfo, motion: boolean) =>
    job('载入归档', async () => {
      const { record } = await inspect(info);
      if (motion) {
        const copy = restage(record.source, d.stage);
        d.setScene({ performance: copy });
        applied();
      } else {
        style(inheritStyle(d.stage, d.opts.entities ?? [], info));
        page('prepare');
        note('已匹配角色与场景。检查演员和服装后再导出。');
      }
    });
  const selected = planned.filter((x) => prefs.shot === undefined || prefs.shot === x.index);
  return (
    <section className="ctl-room" data-testid="control-studio" aria-label="ComfyUI 转绘">
      {stills&&record&&<FrameDesk scope={{...scope,release:record.id}} initial={shot?.key} close={()=>showStills(false)} onReview={d.opts.onReview} onRefs={()=>page('prepare')}/>}
      <div className="ctl-main" inert={!!task||stills}>
        <header className="act-top titlebar-drag">
          <button className="act-btn" onClick={close}>
            <ArrowLeft size={15} />
            返回表演
          </button>
          <strong>ComfyUI 转绘</strong>
          <span className="act-muted act-ellip">{scene.title}</span>
          <span className="act-grow" />
          <span className="ctl-local">仅本机准备</span>
        </header>
        <div className="ctl-tabs">
          <button
            aria-pressed={tab === 'prepare'}
            onClick={() => {
              dirty.current = true;
              page('prepare');
            }}
          >
            <Layers3 size={15} />
            拆镜与参考
          </button>
          <button aria-pressed={tab === 'review'} disabled={!chosen} onClick={() => page('review')}>
            <MonitorPlay size={15} />
            控制与回片
          </button>
          <button
            aria-pressed={tab === 'library'}
            onClick={() => {
              dirty.current = true;
              page('library');
            }}
          >
            <FolderOpen size={15} />
            系列资产 · {catalog.history.length}
          </button>
        </div>
        {(error || message) && (
          <div className="ctl-note ctl-row" role="status" data-error={!!error}>
            {error ? <CircleAlert size={15} /> : <Check size={15} />}
            <span>{error || message}</span>
            <span className="act-grow" />
            {output && d.opts.onPublished && (
              <button onClick={() => d.opts.onPublished!(output)}>查看草稿</button>
            )}
            <button
              title="关闭消息"
              onClick={() => {
                note('');
                warn('');
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}
        {tab === 'prepare' && (
          <div className="ctl-grid">
            <aside className="ctl-pane act-scroll">
              <h3>角色与场景</h3>
              {people.some((_,i)=>pinOf(i))&&<button type="button" className="act-btn" onClick={()=>{
                const fixed=inheritStyle(scene,d.opts.entities??[]);
                style({cast:prefs.style.cast.map((v,i)=>pinOf(i)?{...v,voice:fixed.cast[i].voice,portrait:fixed.cast[i].portrait}:v)});
              }}>重新载入固定角色</button>}
              <p>只参考外观、服装与光线。真人定帧在场记中单独审核。</p>
              {prefs.style.cast.map((actor, i) => (
                <div key={actor.actorId} className="ctl-bind">
                  <b>{people[i]?.name}{pinOf(i)&&' · 已锁定 V'+pinOf(i)?.version}</b>
                  <div className="ctl-row">
                    {(['portrait', 'outfit', 'voice'] as const).map((slot) => (
                      <Asset
                        s={d.s}
                        key={slot}
                        path={actor[slot]}
                        fixed={!!pinOf(i)&&slot!=='outfit'}
                        slot={slot}
                        onPick={() => choose(slot, i)}
                        clear={() => bind(slot, i)}
                      />
                    ))}
                  </div>
                  <textarea
                    aria-label={people[i]?.name + '外观'}
                    value={actor.description}
                    maxLength={300}
                    placeholder="服装、配饰和惯用手"
                    rows={2}
                    onChange={(e) =>
                      style({
                        cast: prefs.style.cast.map((item, j) =>
                          i === j ? { ...item, description: e.target.value } : item,
                        ),
                      })
                    }
                  />
                </div>
              ))}
              <div className="ctl-bind">
                <Asset
                  s={d.s}
                  path={prefs.style.set}
                  slot="set"
                  onPick={() => choose('set')}
                  clear={() => bind('set', -1)}
                />
                <textarea
                  aria-label="场景和导演要求"
                  rows={3}
                  maxLength={1200}
                  value={prefs.style.direction}
                  placeholder="布景、光线和导演要求"
                  onChange={(e) => style({ direction: e.target.value })}
                />
              </div>
            </aside>
            <main className="ctl-pane act-scroll ctl-plan">
              <div className="ctl-row">
                <h3>时间轴</h3>
                <span className="act-grow" />
                <span>{score?.seconds ?? 0} 秒 · 24 fps</span>
              </div>
              <p>按分镜拆开，每镜补足同一机位的前后动作。回剪时仅取保留区间，帧编号从 0 开始。</p>
              <div className="ctl-strip">
                {planned.map((a, i) => (
                  <i
                    key={a.key}
                    style={{ flex: a.end - a.start }}
                    data-mode={a.mode}
                    data-selected={prefs.shot === undefined || prefs.shot === i}
                  >
                    {a.key}
                  </i>
                ))}
              </div>
              <div className="ctl-line ctl-caption">
                <span>镜头</span>
                <span>原片帧号</span>
                <span>控制</span>
                <span>保留 / 生成</span>
              </div>
              {planned.map((a) => (
                <button
                  key={a.key}
                  className="ctl-line"
                  data-selected={prefs.shot === a.index}
                  onClick={() => update({ shot: prefs.shot === a.index ? undefined : a.index })}
                >
                  <span className="act-ellip">
                    {a.key} · {a.name}
                  </span>
                  <span>
                    {a.start}–{a.end - 1}
                  </span>
                  <span data-mode={a.mode}>{label[a.mode]}</span>
                  <span>
                    {a.end - a.start} / {a.length}
                  </span>
                </button>
              ))}
              {!active && (
                <p className="act-alert">需要已排演且通过动作检查的场景。可以在系列资产中套用动作。</p>
              )}
            </main>
            <aside className="ctl-pane act-scroll ctl-settings">
              <h3>H3 多参考</h3>
              <label>
                导出范围
                <select
                  aria-label="导出镜头"
                  value={prefs.shot ?? 'all'}
                  onChange={(e) =>
                    update({ shot: e.target.value === 'all' ? undefined : Number(e.target.value) })
                  }
                >
                  <option value="all">全部 {planned.length} 镜</option>
                  {planned.map((s) => (
                    <option key={s.key} value={s.index}>
                      {s.key} · {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                主控制
                <select
                  value={prefs.mode}
                  onChange={(e) => update({ mode: e.target.value as TransferSettings['mode'] })}
                >
                  <option value="auto">按动作选择</option>
                  <option value="pose">姿态</option>
                  <option value="depth">深度</option>
                </select>
              </label>
              <label>
                分辨率
                <select
                  value={prefs.density}
                  onChange={(e) => update({ density: e.target.value as TransferSettings['density'] })}
                >
                  <option value="preview">预览 · 小尺寸</option>
                  <option value="detail">精细 · 大尺寸</option>
                </select>
              </label>
              <label>
                采样步数
                <select
                  value={prefs.steps}
                  onChange={(e) => update({ steps: Number(e.target.value) as 4 | 8 })}
                >
                  <option value={8}>8 步</option>
                  <option value={4}>4 步</option>
                </select>
              </label>
              <label>
                种子
                <input
                  aria-label="转绘种子"
                  type="number"
                  value={prefs.seed}
                  min={1}
                  max={2147400000}
                  onChange={(e) => update({ seed: Number(e.target.value) })}
                />
              </label>
              <label>
                控制强度 {prefs.strength.toFixed(2)}
                <input
                  type="range"
                  min=".1"
                  max="1.5"
                  step=".05"
                  value={prefs.strength}
                  onChange={(e) => update({ strength: Number(e.target.value) })}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={prefs.sound}
                  disabled={!score?.dialogue}
                  onChange={(e) => update({ sound: e.target.checked })}
                />
                原声按帧引导
              </label>
              {score?.dialogue && prefs.sound && (
                <div className="space-y-1">
                  <audio
                    controls
                    preload="metadata"
                    aria-label="试听发送给模型的原声"
                    className="h-9 w-full"
                    src={url(d.s, score.dialogue)}
                  />
                  <p>这条声音也会进入回片。请先试听纯对白，拟音和配乐可在时间线单独添加。</p>
                </div>
              )}
              <p>
                {width} × {height} · · · {selected.length} 镜<br />
                保留 {selected.reduce((sum, v) => sum + v.end - v.start, 0)} 帧，模型需生成{' '}
                {selected.reduce((sum, v) => sum + v.length, 0)} 帧。
              </p>
              <button
                className="act-btn act-primary"
                disabled={
                  !active ||
                  !selected.length ||
                  !Number.isInteger(prefs.seed) ||
                  prefs.seed < 1 ||
                  prefs.seed > 2147400000
                }
                onClick={build}
              >
                生成本地控制包 <ChevronsRight size={15} />
              </button>
              <p>不连接远程算力。工作流和素材写入本集，可选择放回画布。</p>
            </aside>
          </div>
        )}
        {tab === 'review' && record && shot && (
          <div className="ctl-grid">
            <aside className="ctl-pane act-scroll">
              <h3>版本和机位</h3>
              <select
                aria-label="选择转绘版本"
                value={edition}
                onChange={(e) =>
                  job('载入版本', async () => {
                    const next = catalog.history.find((v) => v.id === e.target.value);
                    if (next) {
                      open('');
                      await inspect(next);
                    }
                  })
                }
              >
                {catalog.history.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} · {v.count} 镜 · {stamp(v.createdAt)}
                  </option>
                ))}
              </select>
              <p>
                {record.width} × {record.height} · · · {record.settings.steps} 步 · · · {record.assets.length}{' '}
                个素材引用
              </p>
              {record.shots.map((s, i) => (
                <button className="ctl-shot" aria-pressed={i === index} key={s.key} onClick={() => select(i)}>
                  <img src={url(d.s, record.path + '/' + s.still)} alt="" />
                  <span>
                    <strong>
                      {s.key} · {s.name}
                    </strong>
                    <small>
                      {label[s.mode]} · {((s.end - s.start) / 24).toFixed(2)} 秒 · 编号 {s.seed}
                    </small>
                  </span>
                </button>
              ))}
            </aside>
            <Playback key={edition + shot.key} {...{ s: d.s, record, shot, track, setTrack: change }} />
            <aside className="ctl-pane act-scroll ctl-right">
              <h3>白模转真人</h3>
              <button className="act-btn" disabled={!self} onClick={()=>showStills(true)}>真人定帧</button>
              <h3>交给 ComfyUI</h3>
              <button className="act-btn act-primary" disabled={!self} onClick={draft}>
                <Layers3 size={15} />
                放回画布 · {record.count} 镜
              </button>
              <p>
                {self
                  ? '创建待审核镜头。需在场记确认写实定帧后才能提交，复用同一版不重复建镜。'
                  : '请回到这一版所属的单集和片场后操作。'}
              </p>
              <div className="ctl-row">
                <button className="act-btn" onClick={() => reveal(record.path + '/' + shot.workflow)}>
                  <FolderOpen size={14} />
                  工作流
                </button>
                <button className="act-btn" onClick={() => reveal(record.path + '/control.json')}>
                  控制包
                </button>
              </div>
              <div className="ctl-row">
                <button className="act-btn" onClick={() => reveal(record.path + '/' + shot.tracks)}>
                  逐帧数据
                </button>
                <button className="act-btn" onClick={() => reveal(record.path + '/weights.json')}>
                  权重清单
                </button>
              </div>
              <details>
                <summary>查看本镜提示词和参考</summary>
                <div className="ctl-thumbs">
                  {shot.refs.map((f, i) => (
                    <img src={url(d.s, record.path + '/inputs/' + f)} key={f} alt={'参考 ' + (i + 1)} />
                  ))}
                </div>
                <p className="ctl-detail">{shot.prompt}</p>
              </details>
              <h3>回片对照</h3>
              <p>导入本镜完整 {shot.length} 帧输出，左侧对照白模，右侧核对真人动作。抽检只能提示部分偏移。</p>
              <button className="act-btn" disabled={!self} onClick={read}>
                <ScanLine size={14} />
                导入候选并抽查
              </button>
              {result && (
                <>
                  {outcomes.length > 1 && (
                    <select
                      aria-label="回片版本"
                      value={result.id}
                      onChange={(e) => pickPrevious(e.target.value)}
                    >
                      {outcomes.map((c) => (
                        <option key={c.id} value={c.id}>
                          {stamp(c.date)} · {c.checks.filter((check) => check.flags.length).length} 个疑点
                        </option>
                      ))}
                    </select>
                  )}
                  <video
                    controls
                    key={result.id}
                    muted
                    preload="metadata"
                    src={url(d.s, result.comparison)}
                    poster={url(d.s, result.thumbnail)}
                  />
                  <p>
                    {result.checks.filter((c) => c.flags.length).length} / {result.checks.length}{' '}
                    个抽查点有疑问，需人工检查眼神、手势、道具和运镜。
                  </p>
                  <details>
                    <summary>检查明细</summary>
                    {result.checks.map((c) => (
                      <p key={c.time}>
                        {c.time.toFixed(2)} 秒 · {c.flags.join('、') || '未检出位置异常'}
                      </p>
                    ))}
                  </details>
                  <button className="act-btn" disabled={!self} onClick={submit}>
                    选中候选并送场记复核
                  </button>
                </>
              )}
              {Object.keys(shot.repairs).length > 0 && (
                <details>
                  <summary>本镜可用的局部修复</summary>
                  <p>
                    把完整候选放到 ComfyUI 输入目录，命名为 {shot.key}_candidate.mp4。先核对遮罩是否对齐。
                  </p>
                  {Object.entries(shot.repairs).map(([k, v]) => (
                    <button className="act-btn" key={k} onClick={() => reveal(record.path + '/' + v)}>
                      {k === 'hands' ? '手和道具' : k === 'face' ? '头部' : '可见纸面'}
                    </button>
                  ))}
                  {shot.repairs.paper && (
                    <button
                      className="act-btn"
                      onClick={() => reveal(record.path + '/repairs/' + shot.key + '_plate.json')}
                    >
                      保留原字迹合成
                    </button>
                  )}
                </details>
              )}
              <button className="act-btn" disabled={!self} onClick={promote}>
                <Check size={14} />
                归档场记已确认的成片
              </button>
            </aside>
          </div>
        )}
        {tab === 'library' && (
          <div className="ctl-library act-scroll">
            <div className="ctl-row">
              <h3>系列表演资产</h3>
              <span className="act-grow" />
              <button
                className="act-btn"
                onClick={() =>
                  job('刷新资产', async () => {
                    await refresh();
                  })
                }
              >
                <RefreshCcw size={14} />
                刷新
              </button>
            </div>
            <p>
              共 {catalog.history.length} 个版本，引用 {catalog.unique} 份不同的源素材，共{' '}
              {bytes(catalog.bytes)}。已确认成片 {catalog.accepted.length} 份。
            </p>
            <p>
              套用动作按演员在片场的顺序分配，保留当前集的音轨。角色变更会清除原签名字迹。复用参考按角色身份匹配。
            </p>
            {catalog.history.map((v) => (
              <div className="ctl-version" key={v.id}>
                <div>
                  <strong>
                    {v.name} · {v.count} 镜
                  </strong>
                  <small>
                    {stamp(v.createdAt)} · {v.width} × {v.height} · {v.id.slice(-8)}
                  </small>
                  <small>{Array.from(new Set(v.assets.map((a) => a.label))).join('、')}</small>
                </div>
                <div className="ctl-row">
                  <button
                    className="act-btn"
                    onClick={() =>
                      job('查看控制', async () => {
                        open('');
                        await inspect(v);
                        page('review');
                      })
                    }
                  >
                    查看
                  </button>
                  <button className="act-btn" onClick={() => reuse(v, false)}>
                    复用参考
                  </button>
                  <button className="act-btn" onClick={() => reuse(v, true)}>
                    套用动作
                  </button>
                </div>
              </div>
            ))}
            {!catalog.history.length && (
              <p>导出第一版后，这里会显示冻结的演员、布景、对白、动作与控制版本。</p>
            )}
            {catalog.accepted.map((v) => (
              <div className="ctl-version" key={v.path + v.release + v.shot}>
                <strong>{v.title} · 已审成片</strong>
                <button onClick={() => reveal(v.path)}>定位原片</button>
              </div>
            ))}
          </div>
        )}
      </div>
      {task && (
        <div className="act-busy" role="status">
          <div>
            <LoaderCircle size={17} className="animate-spin" />
            <strong>{task}</strong>
            {percent >= 0 && (
              <>
                <progress max={1} value={percent} />
                <span>{Math.round(percent * 100)}%</span>
                {percent < 1 && (
                  <button
                    className="act-btn"
                    onClick={() => {
                      interrupted.current = true;
                    }}
                  >
                    取消导出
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

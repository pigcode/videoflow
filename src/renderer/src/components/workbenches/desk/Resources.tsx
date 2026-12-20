import { useState, type ReactNode } from 'react';
import {
  Box,
  Camera,
  Check,
  ChevronRight,
  Code2,
  Copy,
  Eye,
  EyeOff,
  Grid2X2,
  ImageIcon,
  Layers3,
  Maximize2,
  Play,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sun,
  Trash2,
  Upload,
  UsersRound,
  Video,
  X,
} from 'lucide-react';
import { createMediaUrl } from '@shared/ids';
import { cameraWarnings, type Stage3DActor, type Stage3DSnapshot } from '@shared/staging';
import {
  frameFor,
  poseLabels,
  poseOf,
  lenses,
  lensMm,
  lensAngle,
  sets,
  propLabels,
  propTypes,
  splitAction,
  type Formation,
  type SetTemplate,
} from '@shared/stage-tools';
import { IconTap, Group, Range } from './fields';
import type { Desk, Rail } from './useDesk';
import type { DeskOutput } from './useOutput';
import type { LocalSetModel } from '@shared/ipc';

const rails = [
  ['scene', '场景', Layers3],
  ['actors', '角色', UsersRound],
  ['cameras', '机位', Camera],
  ['models', '白模', Box],
  ['lights', '灯光', Sun],
  ['gallery', '画廊', ImageIcon],
] as const;
const formations: Record<Formation, string> = {
  dialogue: '正反打对话',
  pursuit: '前后追逐',
  duel: '双人对峙',
  circle: '三人围合',
};
const actions: Record<Rail, string> = {
  scene: '场景层级树',
  actors: '角色与站位队形',
  cameras: '机位与镜头组',
  models: '道具与白模资产',
  lights: '灯光与片场环境',
  gallery: '机位截图画廊',
};
export function DeskRail({ d }: { d: Desk }) {
  return (
    <nav aria-label="导演台工具栏" className="desk-rail">
      {rails.map(([id, name, Icon]) => (
        <button
          type="button"
          key={id}
          aria-pressed={d.open && d.rail === id}
          onClick={() => (d.open && d.rail === id ? d.setOpen(false) : d.show(id))}
        >
          <Icon size={16.5} />
          <span>{name}</span>
        </button>
      ))}
    </nav>
  );
}
function Entries({ d, items, detail = false }: { d: Desk; items: Stage3DActor[]; detail?: boolean }) {
  return (
    <>
      {items.map((a) => (
        <div key={a.id} className="desk-row" data-selected={d.focus?.id === a.id}>
          <button
            className="desk-item"
            type="button"
            onClick={() => d.select({ kind: 'object', id: a.id })}
            title={a.name}
          >
            {a.kind === 'character' ? <i style={{ background: a.color }} /> : <Box size={13} />}
            <span style={{ opacity: a.hidden ? 0.5 : 1 }}>{a.name}</span>
            {detail && <small>{poseLabels[poseOf(a)]}</small>}
          </button>
          {detail ? (
            <ChevronRight size={13} />
          ) : (
            <>
              <IconTap
                title={(a.hidden ? '显示' : '隐藏') + a.name}
                onClick={() => d.patchActor(a.id, { hidden: !a.hidden })}
              >
                {a.hidden ? <EyeOff /> : <Eye />}
              </IconTap>
              {a.kind !== 'character' && (
                <IconTap title={'复制' + a.name} onClick={() => d.addProp('box', a)}>
                  <Copy />
                </IconTap>
              )}
              <IconTap title={'删除' + a.name} onClick={() => d.drop(a.id)}>
                <Trash2 />
              </IconTap>
            </>
          )}
        </div>
      ))}
    </>
  );
}
function Tree({ d }: { d: Desk }) {
  const [query, filter] = useState('');
  const match = (a: { name: string }) => a.name.toLowerCase().includes(query.toLowerCase().trim());
  const cast = d.stage.actors.filter((n) => n.kind === 'character' && match(n));
  const props = d.stage.actors
    .filter((n) => n.kind !== 'character' && match(n))
    .sort((a, b) => Number(!!b.tracked) - Number(!!a.tracked));
  const cameras = d.cams.filter(match);
  const warnings = cameraWarnings(d.stage, ...frameFor(d.camera, d.opts.frameWidth, d.opts.frameHeight));
  return (
    <>
      <label className="desk-search">
        <Search size={14} />
        <input value={query} placeholder="搜索角色、道具或机位…" onChange={(e) => filter(e.target.value)} />
        {query && (
          <button onClick={() => filter('')}>
            <X size={13} />
          </button>
        )}
      </label>
      <Group
        label={'角色 (' + cast.length + ')'}
        extra={
          <IconTap title="新增角色" onClick={d.addPerson}>
            <Plus />
          </IconTap>
        }
      >
        <Entries d={d} items={cast} />
      </Group>
      <Group
        label={'道具与白模 (' + props.length + ')'}
        extra={
          <IconTap title="添加道具" onClick={() => d.show('models')}>
            <Plus />
          </IconTap>
        }
      >
        <div className="desk-props">
          <Entries d={d} items={props} />
        </div>
        {!props.length && (
          <p className="desk-muted">{query ? '未找到匹配的道具' : '暂无自建白模道具，可在「白模」页添加'}</p>
        )}
      </Group>
      <Group
        label={'机位 (' + cameras.length + ')'}
        extra={
          <IconTap title="存当前视角为机位" onClick={() => d.storeView(true)}>
            <Plus />
          </IconTap>
        }
      >
        {cameras.map((c) => (
          <div className="desk-row" key={c.id} data-selected={d.focus?.id === c.id}>
            <button
              type="button"
              className="desk-item"
              onClick={() => d.select({ kind: 'camera', id: c.id })}
              onDoubleClick={() => d.selectCameraView(c.id)}
            >
              <Camera size={13} />
              <span>{c.name}</span>
              {d.camera.id === c.id && <small>当前</small>}
            </button>
            <IconTap
              title={'删除机位 ' + c.name}
              disabled={d.cams.length === 1}
              onClick={() => d.removeCam(c.id)}
            >
              <Trash2 />
            </IconTap>
          </div>
        ))}
      </Group>
      {!!warnings.length && <p className="desk-alert">{warnings.join(' · ')}</p>}
      {d.opts.onSwitchScene && (
        <div className="desk-grid">
          <button className="desk-pill" onClick={() => void d.newScene()}>
            ＋ 双人对谈
          </button>
          <button className="desk-pill" onClick={() => void d.newScene(undefined, true)}>
            ＋ 新片场
          </button>
        </div>
      )}
      {d.opts.inboundPictures?.map((p) => (
        <img key={p} className="desk-poster" alt="上游场景参考" src={createMediaUrl(d.s, p)} />
      ))}
    </>
  );
}
function Actors({ d }: { d: Desk }) {
  const roles = d.stage.actors.filter((a) => a.kind === 'character');
  return (
    <>
      <Group label="一键戏剧站位">
        <div className="desk-grid">
          {Object.entries(formations).map(([id, label]) => (
            <button key={id} className="desk-btn" onClick={() => d.form(id as Formation)}>
              {label}
            </button>
          ))}
        </div>
        <button className="desk-pill full" onClick={() => void d.newScene()}>
          ＋ 双人对谈
        </button>
      </Group>
      <Group label="场上角色列表">
        <Entries d={d} items={roles} detail />
      </Group>
      {roles.length >= 2 && (
        <Group
          label="对话轴"
          extra={
            d.stage.axis && (
              <button className="desk-inline" onClick={() => d.setScene({ axis: undefined })}>
                解除
              </button>
            )
          }
        >
          <div className="desk-grid">
            {[0, 1].map((i) => (
              <select
                key={i}
                value={d.stage.axis?.[i] ?? ''}
                aria-label={i ? '轴线终点' : '轴线起点'}
                onChange={(ev) => {
                  const a = ev.target.value;
                  const b = d.stage.axis?.[1 - i] ?? roles.find((n) => n.id !== a)!.id;
                  if (a === b || !a) return;
                  d.setScene({ axis: i ? [b, a] : [a, b] });
                }}
              >
                <option value="">指定角色</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id} disabled={r.id === d.stage.axis?.[1 - i]}>
                    {r.name}
                  </option>
                ))}
              </select>
            ))}
          </div>
          <p className="desk-muted">首个机位确定轴线的拍摄侧。换到反侧时，场记会提示核对人物的左右关系。</p>
        </Group>
      )}
    </>
  );
}
function Cameras({ d, io }: { d: Desk; io: DeskOutput }) {
  const { a, b, seconds } = splitAction(d.stage);
  return (
    <>
      <div className="desk-pin-list">
        {d.cams.map((c) => (
          <button
            key={c.id}
            className="desk-pin"
            aria-pressed={d.camera.id === c.id}
            onClick={() => d.select({ kind: 'camera', id: c.id })}
            onDoubleClick={() => d.selectCameraView(c.id)}
          >
            <Camera size={15} />
            <span>
              <b>{c.name}</b>
              <small>
                {Math.round(lensMm(c.fov))}mm · {c.aspect ?? d.aspect}
              </small>
            </span>
            {a.id === c.id ? 'A' : b.id === c.id ? 'B' : ''}
          </button>
        ))}
      </div>
      <Group label="快捷焦段预设">
        <div className="desk-grid">
          {lenses.map((l, i) => (
            <button
              className="desk-btn"
              key={l}
              onClick={() => d.changeCam(d.camera.id, { fov: lensAngle(l) })}
            >
              {l}mm {['极广角', '广角全景', '人文中景', '标准镜头', '电影特写', '长焦压缩'][i]}
            </button>
          ))}
        </div>
      </Group>
      <Group label="A → B 运镜轨迹">
        <div className="desk-grid">
          {(['first', 'last'] as const).map((side, i) => (
            <select
              key={side}
              aria-label={i ? '运镜终点 B' : '运镜起点 A'}
              value={i ? b.id : a.id}
              onChange={(ev) => d.moveEnd(side, ev.target.value)}
            >
              {d.cams.map((c) => (
                <option key={c.id} value={c.id}>
                  {i ? 'B' : 'A'} · {c.name}
                </option>
              ))}
            </select>
          ))}
        </div>
        <Range
          name="运镜时长"
          value={seconds}
          unit=" s"
          low={1}
          high={15}
          step={0.5}
          onSet={(v) => d.setScene({ move: { first: a.id, last: b.id, seconds: v } }, 'duration')}
        />
        {a.aspect !== b.aspect && <p className="desk-muted">起止画幅不同，整段沿用当前机位的画幅。</p>}
        <div className="desk-grid">
          <button className="desk-btn" onClick={() => void io.animate(false)}>
            <Play size={13} />
            A→B 预演
          </button>
          <button className="desk-btn primary" onClick={() => void io.animate(true)}>
            <Video size={13} />
            录制白模视频
          </button>
        </div>
        <p className="desk-muted">本地录制 24 fps，生成白模与深度引导文件，回到画布后可单独发起重绘。</p>
      </Group>
    </>
  );
}
function Models({ d, io, onModel }: { d: Desk; io: DeskOutput; onModel: (m: LocalSetModel) => void }) {
  return (
    <>
      <Group label="基础建筑与道具白模">
        <div className="desk-grid">
          {propTypes.map((v) => (
            <button className="desk-btn" key={v} onClick={() => d.addProp(v)}>
              <Plus size={13} />
              {propLabels[v]}
            </button>
          ))}
        </div>
      </Group>
      <Group label="导入本地 3D 模型 (.glb / .gltf / .obj)">
        <div className="desk-grid">
          <button
            type="button"
            className="desk-btn"
            onClick={() =>
              void io.task('导入模型', async () => {
                const item = await window.videoflow.importSetModel(d.s, d.e);
                if (item) onModel(item);
              })
            }
          >
            <Upload size={13} />
            上传 GLB / OBJ
          </button>
          <button type="button" className="desk-btn" onClick={() => d.setCoding(true)}>
            <Code2 size={14} />
            建模代码
          </button>
        </div>
      </Group>
      <Group label="3D 场景预设">
        {Object.entries(sets).map(([id, name]) => (
          <button key={id} className="desk-set" onClick={() => d.changeSet(id as SetTemplate)}>
            <Box size={15} />
            <span>{name}</span>
            <Plus size={14} />
          </button>
        ))}
        <p className="desk-muted">更换预设将替换当前布景，保留角色和拍好的快照。可撤销。</p>
      </Group>
    </>
  );
}
function Lighting({ d, io }: { d: Desk; io: DeskOutput }) {
  const env = d.env;
  return (
    <>
      <Group label="电影布光氛围">
        {(['studio', 'neon', 'sunset'] as const).map((name, i) => (
          <button
            key={name}
            className="desk-set"
            aria-pressed={env.light === name}
            onClick={() => d.changeEnv({ light: name })}
          >
            <i className={'desk-shade ' + name} />
            <span>{['棚拍 Studio', '赛博 Cyber', '落日 Golden'][i]}</span>
            {env.light === name && <Check size={14} />}
          </button>
        ))}
      </Group>
      <Range
        name="主光方向角"
        value={env.azimuth}
        low={0}
        high={360}
        onSet={(azimuth) => d.changeEnv({ azimuth }, 'sun')}
      />
      <Range
        name="环境补光强度"
        value={env.ambient}
        low={0.2}
        high={2}
        step={0.05}
        unit=""
        onSet={(ambient) => d.changeEnv({ ambient }, 'sky')}
      />
      <button className="desk-btn full" onClick={() => d.changeEnv({ grid: !env.grid })}>
        <Grid2X2 size={13} />
        {env.grid ? '隐藏' : '显示'}地面网格
      </button>
      <button className="desk-btn full" onClick={() => d.changeEnv({ thirds: !env.thirds })}>
        {env.thirds ? '隐藏' : '显示'}九宫格
      </button>
      <button className="desk-btn full" onClick={() => d.changeEnv({ hideCameras: !env.hideCameras })}>
        <Camera size={13} />
        {env.hideCameras ? '显示' : '隐藏'}机位标记
      </button>
      <Group label="360° 全景环境背景图">
        {env.panorama && (
          <img className="desk-poster" src={createMediaUrl(d.s, env.panorama)} alt="全景背景" />
        )}
        <button
          type="button"
          className="desk-btn full"
          onClick={() =>
            void io.task('读取全景背景', async () => {
              const api = window.videoflow;
              const path = await api.openFile({
                title: '选择等距柱状全景图',
                filters: [{ name: '全景背景', extensions: ['jpg', 'jpeg', 'png', 'webp'] }],
              });
              if (path) {
                const image = await api.importAssetFile({
                  seriesId: d.s,
                  episodeId: d.e,
                  sourcePath: path,
                  target: 'episode_keyframe',
                });
                d.changeEnv({ panorama: image.assetPath });
              }
            })
          }
        >
          <Upload size={13} />
          上传全景图
        </button>
        {env.panorama && (
          <button className="desk-btn full" onClick={() => d.changeEnv({ panorama: undefined })}>
            清除背景
          </button>
        )}
      </Group>
      <details className="desk-more">
        <summary>三点灯光强度</summary>
        {d.stage.lights.map((l) => (
          <Range
            key={l.id}
            name={{ key: '主光', fill: '补光', rim: '轮廓光' }[l.kind]}
            low={0}
            high={6}
            step={0.1}
            unit=""
            value={l.intensity}
            onSet={(v) =>
              d.setScene(
                {
                  lights: d.stage.lights.map((item) => (item.id === l.id ? { ...item, intensity: v } : item)),
                },
                l.id,
              )
            }
          />
        ))}
      </details>
    </>
  );
}
function Gallery({ d, io }: { d: Desk; io: DeskOutput }) {
  const [peek, view] = useState<Stage3DSnapshot>();
  return (
    <>
      {!d.stage.snapshots.length && (
        <p className="desk-muted">截取当前视角或批量同步后，可在这里回看和恢复机位。</p>
      )}
      <div className="desk-gallery">
        {[...d.stage.snapshots].reverse().map((snap) => (
          <div key={snap.id} className="desk-shot">
            <button className="desk-thumb" onClick={() => view(snap)} title={snap.label}>
              <img src={createMediaUrl(d.s, snap.assetRelPath)} alt={snap.label} loading="lazy" />
              <Maximize2 size={12} />
            </button>
            <span title={snap.label}>{snap.view?.camera.name ?? snap.label}</span>
            <div className="desk-row">
              <IconTap title="发送到画布" onClick={() => void io.send(snap)}>
                <Send />
              </IconTap>
              {snap.layout && (
                <IconTap title="恢复拍摄时的布置" onClick={() => d.restore(snap)}>
                  <RotateCcw />
                </IconTap>
              )}
              <IconTap title="截机位并连线生视频" onClick={() => void io.send(snap, 'movie')}>
                <Video />
              </IconTap>
            </div>
            {snap.view && d.opts.onArrange && (
              <button type="button" className="desk-pill full" onClick={() => void io.arrange(snap)}>
                用此快照排镜
              </button>
            )}
          </div>
        ))}
      </div>
      {peek && (
        <div className="desk-zoom" role="dialog" aria-label="放大快照" onClick={() => view(undefined)}>
          <IconTap title="关闭快照" onClick={() => view(undefined)}>
            <X />
          </IconTap>
          <img src={createMediaUrl(d.s, peek.assetRelPath)} alt={peek.label} />
          <span>{peek.label}</span>
        </div>
      )}
    </>
  );
}

export function Resources({
  d,
  io,
  onModel,
}: {
  d: Desk;
  io: DeskOutput;
  onModel: (v: LocalSetModel) => void;
}) {
  const extra: Partial<Record<Rail, ReactNode>> = {
    scene: d.stage.actors.length + d.cams.length,
    actors: (
      <button className="desk-btn primary small" onClick={d.addPerson}>
        <Plus size={12} />
        添加角色
      </button>
    ),
    cameras: (
      <button className="desk-btn primary small" onClick={() => d.storeView(true)}>
        <Plus size={12} />
        存当前视角
      </button>
    ),
    gallery: d.stage.snapshots.length,
  };
  return (
    <aside className="desk-resources desk-panel">
      <div className="desk-heading">
        <b>{actions[d.rail]}</b>
        {extra[d.rail]}
      </div>
      <div key={d.rail} className="desk-fields">
        {d.rail === 'scene' ? (
          <Tree d={d} />
        ) : d.rail === 'actors' ? (
          <Actors d={d} />
        ) : d.rail === 'cameras' ? (
          <Cameras d={d} io={io} />
        ) : d.rail === 'models' ? (
          <Models d={d} io={io} onModel={onModel} />
        ) : d.rail === 'lights' ? (
          <Lighting d={d} io={io} />
        ) : (
          <Gallery d={d} io={io} />
        )}
      </div>
    </aside>
  );
}

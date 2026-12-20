import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { createPortal } from 'react-dom';
import {
  Bone,
  Box,
  Camera,
  Clapperboard,
  ClipboardCheck,
  Film,
  Focus,
  Globe,
  Grid2X2,
  Grid3X3,
  Maximize2,
  Move,
  PanelLeft,
  Plus,
  Redo2,
  RotateCcw,
  RotateCw,
  Save,
  Scan,
  Undo2,
  X,
} from 'lucide-react';
import { baseDirector, frameFor, lensMm, makeProp } from '@shared/stage-tools';
import type { LocalSetModel } from '@shared/ipc';
import { ModalShell } from '../SeriesModals';
import { Inspector } from './StageControls';
import { IconTap } from './desk/fields';
import { DeskRail, Resources } from './desk/Resources';
import { Viewport, type Axis } from './desk/viewport';
import { useDesk, type Desk, type StageProps } from './desk/useDesk';
import { useOutput, type DeskOutput } from './desk/useOutput';
import { drawCanvas2DWireframe } from './desk/flat';
import { ModelStudio } from './desk/ModelStudio';
import './desk/studio.css';

export {
  radToDeg,
  degToRad,
  orbitCamera,
  zoomCamera,
  projectPointToCanvas,
  STAGE3D_CLEAR_HEX,
  DEFAULT_STAGE3D_CAMERA,
} from './desk/flat';

const ActingStudio = lazy(() => import('./desk/acting/ActingStudio'));
function Header({ d, io, perform }: { d: Desk; io: DeskOutput; perform: () => void }) {
  const { opts } = d;
  return (
    <header className="desk-bar titlebar-drag">
      <div className="desk-identity">
        <IconTap title="关闭 3D 片场" aria-label="关闭 3D 导演台" onClick={opts.onClose}>
          <X />
        </IconTap>
        <span className="desk-badge">
          <Clapperboard size={15} />
        </span>
        <strong>3D 导演台</strong>
        {opts.onSpace&&<button className="vf-btn-dark text-[11px] px-2 py-1" style={{WebkitAppRegion:'no-drag'} as React.CSSProperties} title="空间与工位" onClick={()=>opts.onSpace?.(d.stage.space?.floor.id,d.stage.space?.floor.version)}>
          {d.stage.space?'工位锁定 V'+d.stage.space.floor.version:'照片还原'}</button>}
        <input
          className="desk-title"
          placeholder="场景名称"
          title="编辑场景名称"
          aria-label="场景名称"
          value={d.stage.title}
          maxLength={96}
          onChange={(e) => d.setScene({ title: e.target.value }, 'name')}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur();
          }}
        />
        {opts.onSwitchScene && (
          <select
            className="desk-select-room"
            value={d.stage.id}
            aria-label="切换片场"
            title="切换片场"
            onChange={(e) => {
              if (e.target.value === '__new') {
                void d.newScene(undefined, true);
                return;
              }
              if (e.target.value === '__dialogue') {
                void d.newScene();
                return;
              }
              opts.onSwitchScene!(e.target.value);
            }}
          >
            <option value={d.stage.id}>{d.stage.title}</option>
            {d.scenes
              .filter((c) => c.id !== d.stage.id)
              .map((c) => (
                <option value={c.id} key={c.id}>
                  {c.title}
                </option>
              ))}
            <option value="__new">＋ 新片场</option>
            <option value="__dialogue">＋ 双人对谈</option>
          </select>
        )}
        <span className="desk-divider" />
        <IconTap title="切换左侧资源栏" aria-pressed={d.open} onClick={() => d.setOpen(!d.open)}>
          <PanelLeft />
        </IconTap>
        <IconTap title="撤销 (Ctrl/Cmd+Z)" disabled={!d.canUndo} onClick={() => d.undo()}>
          <Undo2 />
        </IconTap>
        <IconTap title="重做 (Ctrl/Cmd+Shift+Z)" disabled={!d.canRedo} onClick={() => d.undo(false)}>
          <Redo2 />
        </IconTap>
        <IconTap
          title="保存场景"
          className={d.dirty ? 'changed' : ''}
          onClick={() => void d.save(true).catch(d.report)}
        >
          <Save />
        </IconTap>
      </div>
      <div className="desk-view-switch">
        <div className="desk-switch" aria-label="视口模式">
          <button aria-pressed={d.mode === 'director'} onClick={() => d.setMode('director')}>
            <Focus size={14} />
            导演视角
          </button>
          <button aria-pressed={d.mode === 'camera'} onClick={() => d.setMode('camera')}>
            <Globe size={14} />
            机位视角
          </button>
        </div>
        {d.mode === 'camera' && (
          <select
            className="desk-pin-select"
            aria-label="切换当前机位"
            value={d.camera.id}
            onChange={(e) => d.selectCameraView(e.target.value)}
          >
            {d.cams.map((c) => (
              <option value={c.id} key={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
      </div>
      <div className="desk-outputs">
        <button
          type="button"
          className="desk-btn desk-play"
          title="表演预演"
          aria-label="表演预演"
          disabled={!d.ready}
          onClick={perform}
        >
          <Bone size={15} />
          <span>表演预演</span>
        </button>
        {opts.onArrange && (
          <IconTap title="分镜与场记" onClick={() => opts.onArrange?.()}>
            <ClipboardCheck />
          </IconTap>
        )}
        <button
          type="button"
          className="desk-btn"
          title="批量同步全部机位"
          onClick={() => void io.take(true)}
        >
          <Box size={15} />
          <span>批量同步全部机位</span>
        </button>
        <button
          type="button"
          className="desk-btn"
          title="录制 A→B 运镜"
          onClick={() => void io.animate(true)}
        >
          <Film size={15} />
          <span>录制 A→B 运镜</span>
        </button>
        <button
          type="button"
          className="desk-btn primary"
          title="拍摄快照"
          onClick={() => void io.take(false)}
        >
          <Scan size={15} />
          <span>截取当前视角 → 画布</span>
        </button>
      </div>
    </header>
  );
}

function Surface({ d, io }: { d: Desk; io: DeskOutput }) {
  const host = useRef<HTMLDivElement>(null);
  const [failed, fallback] = useState(false);
  const [bright, theme] = useState(() => document.documentElement.dataset.theme === 'light');
  const fallbackView = useRef<HTMLCanvasElement>(null);
  const startup = useRef(false);
  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => theme(root.dataset.theme === 'light'));
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!host.current) return;
    let viewport: Viewport;
    try {
      viewport = new Viewport(host.current, d.s, d.note);
      d.viewport.current = viewport;
    } catch {
      fallback(true);
      return;
    }
    return () => {
      viewport.dispose();
      d.viewport.current = null;
    };
  }, [d.s, d.viewport, d.note]);
  useLayoutEffect(() => {
    const v = d.viewport.current;
    if (v) {
      v.sync({
        stage: d.stage,
        mode: d.mode,
        tool: d.tool,
        focus: d.focus,
        commit: d.change,
        select: d.select,
        bright,
        busy: !!io.status,
      });
    } else if (failed && fallbackView.current) {
      const c = fallbackView.current;
      drawCanvas2DWireframe(
        c,
        d.stage,
        d.mode === 'camera' ? d.camera : (d.stage.director ?? baseDirector),
        d.focus?.id ?? null,
        bright ? 'light' : 'dark',
        c.clientWidth,
        c.clientHeight,
      );
    }
  });
  useEffect(() => {
    if (startup.current || !d.ready || !d.opts.command || !d.viewport.current) return;
    const id = requestAnimationFrame(() => {
      startup.current = true;
      if (d.opts.command === 'sync') void io.take(true);
      else if (d.opts.command === 'actor') {
        d.addPerson();
        d.show('actors');
      }
    });
    return () => cancelAnimationFrame(id);
  }, [d.ready, d.opts.command]);
  const pin = d.camera;
  const [w, h] = frameFor(pin, d.opts.frameWidth, d.opts.frameHeight);
  const gated = d.mode === 'camera' || io.preview;
  const style = { '--lens-ratio': w / h } as CSSProperties;
  const axes: Axis[] = ['+X', '+Y', '+Z', '-X', '-Z', 'home'];
  const warn = !!io.status;
  return (
    <main className="desk-surface" data-mode={gated ? 'camera' : 'director'}>
      <div className={'desk-frame ' + (gated ? 'gated' : '')} style={style}>
        <div ref={host} className="desk-holder" data-testid="director-viewport">
          {failed && <canvas ref={fallbackView} />}
        </div>
        {gated && (
          <div className="desk-gate">
            {d.env.thirds && <div className="desk-thirds" />}
            <span className="desk-slate">
              <i />
              {io.preview ? 'A → B' : pin.name} · {Math.round(lensMm(pin.fov))}mm · {pin.aspect ?? d.aspect}
            </span>
            {!io.preview && <small>拖拽微调机位构图（实时保存）</small>}
          </div>
        )}
      </div>
      {!gated && (
        <div className="desk-axis">
          {axes.map((n) => (
            <button
              key={n}
              type="button"
              title={n === 'home' ? '重置导演视角' : '从 ' + n + ' 方向观察'}
              onClick={() => d.viewport.current?.look(n)}
            >
              {n === 'home' ? (
                <>
                  <RotateCcw size={13} />
                  重置
                </>
              ) : (
                n
              )}
            </button>
          ))}
        </div>
      )}
      {failed && <div className="desk-warning">WebGL 不可用，已切到线框预览。请开启图形加速后再拍摄。</div>}
      {!warn && (
        <>
          <div className="desk-tools">
            {(
              [
                ['translate', '移动', 'W', Move],
                ['rotate', '旋转', 'E', RotateCw],
                ['scale', '缩放', 'R', Maximize2],
              ] as const
            ).map(([mode, label, key, Icon]) => (
              <button
                key={mode}
                aria-pressed={d.tool === mode}
                title={label + ' (' + key + ')'}
                onClick={() => {
                  d.setMode('director');
                  d.setTool(mode);
                }}
              >
                <Icon size={13} />
                {key}
              </button>
            ))}
            <span className="desk-divider" />
            <button
              aria-pressed={d.env.grid}
              onClick={() => d.changeEnv({ grid: !d.env.grid })}
              title="显示/隐藏地面网格"
            >
              <Grid2X2 size={13} />
              网格
            </button>
            <button
              aria-pressed={d.env.thirds}
              onClick={() => d.changeEnv({ thirds: !d.env.thirds })}
              title="机位九宫格参考线"
            >
              <Grid3X3 size={13} />
              九宫格
            </button>
            <span className="desk-divider" />
            <button onClick={() => void io.take()} title="截图到画布">
              <Camera size={13} />
              截图
            </button>
          </div>
          <form
            className="desk-prompt"
            onSubmit={(e) => {
              e.preventDefault();
              d.build();
            }}
          >
            <Box size={16} />
            <input
              aria-label="场景描述"
              maxLength={4000}
              value={d.command}
              onChange={(e) => d.setCommand(e.target.value)}
              placeholder="描述想搭建的 3D 场景，如科幻气闸门前三人会合、夜巷追逐…"
            />
            <button type="submit" className="desk-btn primary" disabled={!d.command.trim()}>
              <Plus size={16} />
              搭建
            </button>
          </form>
        </>
      )}
    </main>
  );
}

export function Stage3DWorkbench(opts: StageProps) {
  const d = useDesk(opts);
  const io = useOutput(d);
  const [performing, setPerforming] = useState(opts.command === 'perform'||opts.command==='references');
  const activeModel = (m: LocalSetModel) => {
    const object = makeProp('model', { name: m.label, asset: m.path });
    d.setScene({ actors: [...d.stage.actors, object] });
    d.setMode('director');
    d.show('scene');
    d.select({ kind: 'object', id: object.id });
    d.note('已导入「' + m.label + '」');
  };
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if(document.querySelector('.kf-desk'))return;
      if (d.coding || d.casting || (performing && d.ready)) return;
      const el = event.target as HTMLElement;
      if (event.key === 'Escape') {
        const closePreview = document.querySelector<HTMLButtonElement>('.desk-zoom button');
        if (closePreview) closePreview.click();
        else if (io.status) io.stop();
        else opts.onClose?.();
      } else {
        if (el.matches('input,textarea,select,[contenteditable="true"]') || io.status) return;
        const key = event.key.toLowerCase();
        if (event.metaKey || event.ctrlKey) {
          if (key === 'z') d.undo(!event.shiftKey);
          else if (key === 'y') d.undo(false);
          else return;
        } else if (['w', 'e', 'r'].includes(key)) {
          d.setMode('director');
          d.setTool(key === 'w' ? 'translate' : key === 'e' ? 'rotate' : 'scale');
        } else return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
    window.addEventListener('keydown', press, true);
    return () => window.removeEventListener('keydown', press, true);
  });
  const mac = typeof navigator !== 'undefined' && navigator.userAgent.toLowerCase().includes('mac');
  const content = (
    <div className="vf-desk" data-testid="director-desk" data-mac={mac}>
      <div className="desk-inner" inert={!!io.status || d.coding || !!d.casting || (performing && d.ready)}>
        <Header d={d} io={io} perform={() => setPerforming(true)} />
        {d.ready ? (
          <div className="desk-body">
            <DeskRail d={d} />
            {d.open && <Resources d={d} io={io} onModel={activeModel} />}
            <Surface d={d} io={io} />
            <Inspector d={d} />
          </div>
        ) : (
          <div className="desk-loading">{d.loadError || '加载片场…'}</div>
        )}
      </div>
      {io.status ? (
        <div className="desk-status" role="status">
          <span>{io.status}</span>
          {io.progress > 0 && <progress max="1" value={io.progress} />}
          {!io.status.startsWith('正在编码') && (
            <button className="desk-pill" onClick={io.stop}>
              停止
            </button>
          )}
        </div>
      ) : (
        d.message && (
          <div className="desk-toast" role="status">
            <span>{d.message}</span>
            {io.lastOutput && opts.onPublished && (
              <button type="button" onClick={() => opts.onPublished?.(io.lastOutput!)}>
                查看画布
              </button>
            )}
          </div>
        )
      )}
      {performing && d.ready && (
        <Suspense fallback={<div className="desk-status">正在载入表演预演…</div>}>
          <ActingStudio d={d} close={() => setPerforming(false)} />
        </Suspense>
      )}
      {d.coding && <ModelStudio d={d} onModel={activeModel} close={() => d.setCoding(false)} />}
      {d.casting && (
        <ModalShell
          title="选择对谈角色"
          subtitle="选择桌子两侧的角色。正反打将共用两人的座位。"
          onClose={() => d.setCasting(null)}
        >
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-2 gap-4">
              {d.casting.map((id, i) => (
                <label key={i} className="min-w-0 font-medium">
                  {i === 0 ? '画左 · 朝右看' : '画右 · 朝左看'}
                  <select
                    aria-label={i ? '画右角色' : '画左角色'}
                    className="vf-select mt-2 w-full px-2.5 py-2"
                    value={id}
                    onChange={(e) =>
                      d.setCasting(d.casting!.map((other, j) => (i === j ? e.target.value : other)))
                    }
                  >
                    {d.characters.map((a) => (
                      <option value={a.id} key={a.id}>
                        {a.name}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <div className="flex justify-between gap-2">
              <button
                type="button"
                className="vf-btn-outline px-3 py-2"
                onClick={() => d.setCasting([...d.casting!].reverse())}
              >
                互换左右
              </button>
              <button
                type="button"
                disabled={d.casting[0] === d.casting[1]}
                className="vf-btn-primary px-3 py-2"
                onClick={() => void d.newScene(d.casting!)}
              >
                建双人片场
              </button>
            </div>
          </div>
        </ModalShell>
      )}
    </div>
  );
  return typeof document === 'undefined' ? content : createPortal(content, document.body);
}

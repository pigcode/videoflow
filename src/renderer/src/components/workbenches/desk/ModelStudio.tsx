import { useEffect, useMemo, useState, useRef } from 'react';
import { Check, Box, Camera, Code2, Grid2X2, FolderOpen, Upload, Video, X } from 'lucide-react';
import type { LocalSetModel, ModelRecipe } from '@shared/ipc';
import { baseEnvironment, makeProp, starterStage, sets, uid, type SetTemplate } from '@shared/stage-tools';
import type { CameraPreset, Stage3DCamera, Vec3, Stage3DScene } from '@shared/staging';
import { Viewport } from './viewport';
import { recipes } from './model-templates';
import { IconTap } from './fields';
import type { Desk } from './useDesk';

const points: Record<string, Vec3> = {
  正面: [0, 1.4, 6.3],
  等轴: [4.8, 3.7, 4.8],
  低机位: [-1.72, 0.46, 5.85],
  左侧: [-6.6, 1.45, 0],
  右侧: [6.6, 1.45, 0],
  俯拍: [0, 7.7, 0.001],
};
function pose(name: string): Stage3DCamera {
  return { pos: points[name], target: [0, 1.25, 0], fov: 43 };
}
export function ModelStudio({
  d,
  close,
  onModel,
}: {
  d: Desk;
  close: () => void;
  onModel: (item: LocalSetModel) => void;
}) {
  const [models, setModels] = useState<LocalSetModel[]>([]);
  const [item, choose] = useState<LocalSetModel>();
  const [recipe, setRecipe] = useState<ModelRecipe>({
    unit: 'm',
    code: recipes.station,
    view: 'quad',
    draw: false,
    title: '科幻舱门',
    allowPackage: false,
  });
  const [support, setSupport] = useState({ native: false, npx: false });
  const [busy, setBusy] = useState('');
  const [status, setStatus] = useState('');
  const [director, setDirector] = useState<Stage3DCamera>(pose('等轴'));
  const [env, light] = useState({ ...baseEnvironment });
  const host = useRef<HTMLDivElement>(null),
    render = useRef<Viewport | null>(null);
  const api = window.videoflow;
  const { s, e } = d;
  const buildScene = useMemo(() => {
    const scene = starterStage(uid('model'), '16:9');
    scene.title = item?.label ?? recipe.title;
    scene.actors = item ? [makeProp('model', { name: item.label, asset: item.path })] : [];
    scene.environment = env;
    scene.director = director;
    return scene;
  }, [item, recipe.title, env, director]);
  useEffect(() => {
    let canceled = false;
    void api
      .modelerSupport()
      .then((v) => {
        if (!canceled) setSupport(v);
      })
      .catch((err) => setStatus(String(err)));
    void api
      .listSetModels(s, e)
      .then((list) => {
        if (!canceled) {
          setModels(list);
          choose(list[0]);
        }
      })
      .catch((err) => setStatus(String(err)));
    return () => {
      canceled = true;
    };
  }, [s, e, api]);
  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && !busy) close();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, busy]);
  useEffect(() => {
    if (!host.current) return;
    try {
      const v = new Viewport(host.current, s, setStatus);
      render.current = v;
      return () => {
        v.dispose();
        render.current = null;
      };
    } catch {
      setStatus('请启用 WebGL 以预览建模结果');
    }
  }, [s]);
  useEffect(() => {
    render.current?.sync({
      stage: buildScene,
      mode: 'director',
      tool: 'translate',
      busy: !!busy,
      focus: null,
      modelOnly: true,
      bright: false,
      select: () => {},
      commit: (scene: Stage3DScene) => {
        if (scene.director) setDirector(scene.director);
      },
    });
  }, [buildScene, busy]);
  function selectModel(m: LocalSetModel) {
    choose(m);
    setDirector(pose('等轴'));
    setModels((all) => [m, ...all.filter((a) => a.path !== m.path)]);
  }
  async function job(name: string, fn: () => Promise<void>) {
    if (busy) return;
    setBusy(name);
    setStatus('');
    try {
      await fn();
    } catch (err) {
      setStatus((err instanceof Error ? err.message : String(err)).replace(/^.*?Error: /, ''));
    } finally {
      setBusy('');
    }
  }
  function build() {
    void job('建模中…', async () => {
      const result = await api.buildSetModel(s, e, recipe);
      selectModel(result);
      setStatus('已保存 GLB 模型和预览图，可继续转动查看。');
    });
  }
  async function take(mode: 'still' | 'movie' | 'quad') {
    const v = render.current;
    if (!item || !v) return;
    await v.ready();
    const pin: CameraPreset = { ...v.pose(), name: item.label, id: 'design', aspect: '16:9' };
    const scene = { ...buildScene, camera: pin, cameras: [pin], activeCameraId: pin.id };
    await api.saveStage3DScene(s, e, scene);
    let pngDataUrl: string;
    if (mode === 'quad') {
      const board = document.createElement('canvas');
      board.width = 1536;
      board.height = 1024;
      const ctx = board.getContext('2d')!;
      for (const [i, name] of ['正面', '等轴', '左侧', '俯拍'].entries()) {
        const img = new Image();
        img.src = v.snapshot({ ...pin, ...pose(name) }, 768, 512);
        await img.decode();
        ctx.drawImage(img, (i % 2) * 768, Math.floor(i / 2) * 512);
      }
      pngDataUrl = board.toDataURL('image/png');
    } else pngDataUrl = v.snapshot(pin, 1280, 720);
    const scope = { seriesId: s, episodeId: e, sceneId: scene.id, canvasId: d.opts.canvasId ?? 'main' };
    const snap = await api.saveStage3DSnapshot({
      ...scope,
      pngDataUrl,
      label: pin.name + (mode === 'quad' ? ' · 四视图' : ''),
      storeOnly: true,
    });
    await api.publishDeskViews({
      ...scope,
      mode: mode === 'movie' ? 'movie' : 'still',
      snapshotIds: [snap.id],
    });
    setStatus(mode === 'movie' ? '机位图已连接视频草稿，未提交生成' : '已保存参考图并加入画布');
  }
  const patch = (delta: Partial<ModelRecipe>) => setRecipe({ ...recipe, ...delta });
  const enabled = !!recipe.code.trim() && (support.native || (support.npx && recipe.allowPackage));
  return (
    <div className="desk-modal" role="dialog" aria-label="3D 建模工作室">
      <div className="desk-modeler">
        <header className="desk-model-top">
          <Box size={18} />
          <b>3D 建模工作室</b>
          <small>
            {support.native
              ? '本机 Sculta 已就绪'
              : support.npx
                ? '首次使用可下载建模工具'
                : '可导入已有模型'}
          </small>
          <select
            aria-label="已有模型"
            value={item?.path ?? ''}
            onChange={(ev) => choose(models.find((m) => m.path === ev.target.value))}
          >
            <option value="">已有 3D 模型 ({models.length})</option>
            {models.map((m) => (
              <option key={m.path} value={m.path}>
                {m.label}
              </option>
            ))}
          </select>
          <button
            className="desk-btn"
            disabled={!!busy}
            onClick={() =>
              void job('导入模型', async () => {
                const m = await api.importSetModel(s, e);
                if (m) selectModel(m);
              })
            }
          >
            <Upload size={13} />
            导入模型
          </button>
          <IconTap title="关闭建模工作室" disabled={!!busy} onClick={close}>
            <X />
          </IconTap>
        </header>
        <div className="desk-model-body">
          <div className="desk-model-script">
            <b>短剧 / 漫剧建模预设</b>
            <div className="desk-model-actions">
              {Object.entries(sets).map(([id, title]) => (
                <button
                  key={id}
                  className="desk-pill"
                  onClick={() => patch({ title, code: recipes[id as SetTemplate] })}
                >
                  {title}
                </button>
              ))}
            </div>
            <label className="desk-field">
              模型名称
              <input type="text" value={recipe.title} onChange={(e) => patch({ title: e.target.value })} />
            </label>
            <span className="desk-type">
              <Code2 size={14} />
              Sculta-Pipe 建模代码
            </span>
            <textarea
              value={recipe.code}
              aria-label="Sculta-Pipe 建模代码"
              spellCheck={false}
              onChange={(e) => patch({ code: e.target.value })}
            />
            <div className="desk-grid">
              <label className="desk-field">
                建模单位
                <select
                  value={recipe.unit}
                  onChange={(e) => patch({ unit: e.target.value as ModelRecipe['unit'] })}
                >
                  {['m', 'cm', 'mm', 'in', 'ft'].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </label>
              <label className="desk-field">
                预览图视角
                <select
                  value={recipe.view}
                  onChange={(e) => patch({ view: e.target.value as ModelRecipe['view'] })}
                >
                  {Object.entries({
                    quad: '四视图',
                    iso: '等轴',
                    front: '正面',
                    back: '背面',
                    left: '左侧',
                    right: '右侧',
                    top: '俯视',
                  }).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="desk-check">
              <input
                type="checkbox"
                checked={recipe.draw}
                onChange={(e) => patch({ draw: e.target.checked })}
              />
              同时导出三视图蓝图 SVG
            </label>
            {!support.native &&
              (support.npx ? (
                <label className="desk-check">
                  <input
                    type="checkbox"
                    checked={recipe.allowPackage}
                    onChange={(e) => patch({ allowPackage: e.target.checked })}
                  />
                  允许用 npx 运行 sculta-3d 0.4.7，首次需下载
                </label>
              ) : (
                <p className="desk-muted">
                  未找到本地 Sculta。安装外部命令行工具后重新打开，或在白模栏直接选用离线布景。
                </p>
              ))}
            <button type="button" className="desk-btn primary" disabled={!enabled || !!busy} onClick={build}>
              {busy || '生成 3D 并预览'}
            </button>
          </div>
          <div className="desk-model-view">
            <div className="desk-model-nav">
              {Object.keys(points).map((n) => (
                <button type="button" key={n} className="desk-pill" onClick={() => setDirector(pose(n))}>
                  {n}
                </button>
              ))}
              <IconTap
                title="显示/隐藏地面网格"
                aria-pressed={env.grid}
                onClick={() => light({ ...env, grid: !env.grid })}
              >
                <Grid2X2 />
              </IconTap>
              <select
                value={env.light}
                aria-label="预览布光"
                onChange={(e) => light({ ...env, light: e.target.value as typeof env.light })}
              >
                <option value="studio">棚拍</option>
                <option value="neon">赛博</option>
                <option value="sunset">落日</option>
              </select>
            </div>
            <div ref={host} className="desk-holder" />
            {!item && (
              <div className="desk-empty studio-empty">
                <Box size={36} />
                <b>导入模型或运行左侧建模代码</b>
              </div>
            )}
            <div className="desk-model-actions">
              <button
                type="button"
                className="desk-btn"
                disabled={!item || !!busy}
                onClick={() => void job('保存机位', () => take('still'))}
              >
                <Camera size={14} />
                截取当前机位 → 图片
              </button>
              <button
                type="button"
                className="desk-btn"
                disabled={!item || !!busy}
                onClick={() => void job('准备视频草稿', () => take('movie'))}
              >
                <Video size={14} />
                截机位 + 连线生视频
              </button>
              <button
                type="button"
                className="desk-btn"
                disabled={!item || !!busy}
                onClick={() => void job('保存四视图', () => take('quad'))}
              >
                4 视角图加入画布
              </button>
            </div>
          </div>
        </div>
        <footer className="desk-model-footer">
          <span>{status || '左键环绕，滚轮推拉，右键平移构图。模型以独立文件保存至本集。'}</span>
          {item && (
            <IconTap
              title="定位模型文件"
              onClick={() => void api.revealInFolder({ seriesId: s, relPath: item.path })}
            >
              <FolderOpen />
            </IconTap>
          )}
          <button className="desk-btn" disabled={!!busy} onClick={close}>
            返回导演台
          </button>
          <button
            className="desk-btn primary"
            disabled={!item || !!busy}
            onClick={() => {
              if (item) {
                onModel(item);
                close();
              }
            }}
          >
            <Check size={14} />
            放入当前片场
          </button>
        </footer>
      </div>
    </div>
  );
}

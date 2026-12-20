import { useMemo, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ArrowLeftRight,
  ChevronLeft,
  ChevronRight,
  FolderInput,
  ImagePlus,
  LoaderCircle,
  RefreshCcw,
  Sparkles,
  SplitSquareHorizontal,
  StopCircle,
  X,
} from 'lucide-react';
import type { AgentInstanceRecord, ProviderConfigRecord } from '@shared/studio-types';
import type { InteractionRequestEnvelope } from '@pigcode/agent-native';
import {
  imageSetting,
  supportsEdit,
  type FrameScope,
  type FrameRow,
  type StillBoard,
  type ImageRoute,
} from '@shared/keyframes';
import { writerOnly } from '@shared/director-choice';
import { createMediaUrl } from '@shared/ids';
import { SpatialMarks } from './SpatialMarks';
import { DirectorInteraction } from '../DirectorInteraction';
import './frames.css';

export const editOptions = (providers: ProviderConfigRecord[], agents: AgentInstanceRecord[]) => [
  ...providers.filter(supportsEdit).map((v) => ({
    id: v.providerId,
    label: v.label,
    model: String(
      v.config.imageModel ||
        (v.kind === 'gemini' ? 'gemini-2.5-flash-image' : v.config.arkCompat ? '' : 'gpt-image-2'),
    ),
    info: v.config.baseUrl || v.kind,
    agent: false,
  })),
  ...agents
    .filter((a) => a.enabled && !writerOnly(a.adapterId))
    .map((a) => ({
      id: 'agent:' + a.instanceId,
      label: a.label + ' · 原生工具',
      model: a.config.defaultModelId || '@default',
      info: '需安装并启用图片工具。Agent 可能使用其账号额度。',
      agent: true,
    })),
];
type Props = {
  scope: FrameScope;
  initial?: string;
  close: () => void;
  onChanged?: () => void;
  onReview?: (id: string) => void;
  initialNote?: string;
  onRefs?: () => void;
  onSettings?: () => void;
};
const errorText = (e: unknown) =>
  String(e)
    .replace(/^.*?Error: /, '')
    .replace(/^.*?Error: /, '');
export default function FrameDesk({
  scope: incoming,
  initial,
  close,
  onChanged,
  onReview,
  onRefs,
  onSettings,
  initialNote = '',
}: Props) {
  const api = window.videoflow;
  const { seriesId, episodeId, canvasId, sceneId, release } = incoming;
  const scope = useMemo(
    () => ({ seriesId, episodeId, canvasId, sceneId, release }),
    [seriesId, episodeId, canvasId, sceneId, release],
  );
  const [board, setBoard] = useState<StillBoard>();
  const [choices, setChoices] = useState<ReturnType<typeof editOptions>>([]);
  const [route, setRoute] = useState<ImageRoute>({ providerId: '', modelId: '' });
  const [index, step] = useState(initial || '');
  const [modelOptions, setOptions] = useState<string[]>([]);
  const [pick, version] = useState<Record<string, string>>({});
  const [markers, toggle] = useState(false);
  const [reviewers, setReviewers] = useState<AgentInstanceRecord[]>([]);
  const [inspector, inspect] = useState('');
  const [split, compare] = useState(false),
    [percent, slide] = useState(50);
  const [note, explain] = useState(initialNote),
    [matching, match] = useState('');
  const [busy, wait] = useState(''),
    [error, fail] = useState(''),
    [message, tell] = useState('');
  const [queue, plan] = useState<FrameRow[]>([]);
  const [confirm, replace] = useState(false);
  const [approvals, require] = useState<InteractionRequestEnvelope[]>([]);
  const cancel = useRef(false),
    mounted = useRef(false),
    running = useRef(false);
  const url = (path: string) => createMediaUrl(scope.seriesId, path);
  const rows = board?.rows ?? [];
  const current = rows.find((r) => r.key === index) ?? rows[0];
  const chosen = (r: FrameRow) =>
    r.versions.find((x) => x.id === pick[r.key]) ??
    r.versions.find((x) => x.path === r.current) ??
    r.versions[0];
  const selected = current ? chosen(current) : undefined;
  const check = selected?.spatialReview;
  const assessment =
    check && check.signature === current?.projection?.hash && check.hash === selected?.hash
      ? check
      : undefined;
  const live = selected?.path ?? current?.current;
  const images = rows.flatMap((r) => r.versions);
  const routeInfo = choices.find((v) => v.id === route.providerId);
  const empty = rows.filter((r) => !r.versions.length && !r.current);
  const canFill = rows.filter((r) => r.nodeId && !r.current && chosen(r));
  const update = useCallback(async () => {
    const next = await api.frameBoard(scope);
    if (mounted.current) setBoard(next);
    return next;
  }, [api, scope]);
  const chooseRoute = async (id: string, explicit?: string) => {
    setOptions([]);
    setRoute({ providerId: id, modelId: explicit ?? choices.find((c) => c.id === id)?.model ?? '' });
  };
  useEffect(() => {
    mounted.current = true;
    void update().catch((e) => fail(errorText(e)));
    void Promise.all([
      api.listProviders(),
      api.listAgentInstances(),
      api.getSetting<ImageRoute>(imageSetting),
    ])
      .then(([p, a, pref]) => {
        if (!mounted.current) return;
        const items = editOptions(p, a);
        setChoices(items);
        const eligible = a.filter((v) => v.enabled && !writerOnly(v.adapterId));
        setReviewers(eligible);
        inspect(
          eligible.find((x) => x.isDefault)?.instanceId ??
            eligible.find((x) => x.adapterId === 'codex')?.instanceId ??
            '',
        );
        if (pref && items.some((i) => i.id === pref.providerId)) setRoute(pref);
        else if (pref) fail('默认图片服务已不可用，请手动选择。');
        else if (items.length && !items[0].agent)
          setRoute({ providerId: items[0].id, modelId: items[0].model });
      })
      .catch((e) => fail(errorText(e)));
    const off = api.onInteraction(({ threadId, envelope }) => {
      if (threadId === 'still-generation')
        require((old) => (old.some((v) => v.requestId === envelope.requestId) ? old : [...old, envelope]));
    });
    return () => {
      mounted.current = false;
      off();
      if (running.current) {
        cancel.current = true;
        void api.stopStill();
      }
    };
  }, [api, update]);
  const move = (dir: number) => {
    if (!rows.length) return;
    step(rows[(rows.indexOf(current) + dir + rows.length) % rows.length].key);
    match('');
    replace(false);
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!busy) {
          if (confirm) replace(false);
          else if (queue.length) plan([]);
          else close();
        }
        return;
      }
      if (busy || queue.length || confirm || (e.target as HTMLElement).matches('input,textarea,select'))
        return;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        e.stopImmediatePropagation();
        move(e.key === 'ArrowRight' ? 1 : -1);
      }
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  });
  async function run(title: string, fn: () => Promise<void>) {
    if (running.current) return;
    running.current = true;
    cancel.current = false;
    fail('');
    tell('');
    wait(title);
    try {
      await fn();
    } catch (e) {
      fail(cancel.current ? '已停止当前请求。上游可能已经开始计费，请检查提供方记录。' : errorText(e));
    } finally {
      running.current = false;
      wait('');
      require([]);
    }
  }
  function receive(single: boolean) {
    void run('正在核对图片', async () => {
      const list = await api.receiveStills(scope, single ? current.key : undefined);
      if (!list.length) return;
      version((v) => ({ ...v, ...Object.fromEntries(list.map((x) => [x.key, x.id])) }));
      await update();
      tell('已导入 ' + list.length + ' 张真人候选，未改变已选定帧。');
    });
  }
  function attach(selection: FrameRow[]) {
    replace(false);
    void run('正在写入场记', async () => {
      const inputs = selection.map((row) => ({ key: row.key, id: chosen(row)!.id, previous: row.current }));
      const n = await api.selectStills(scope, inputs);
      await update();
      onChanged?.();
      tell('已将 ' + n + ' 张定帧送入场记，请核对后确认。');
    });
  }
  function create() {
    const list = queue;
    plan([]);
    void run('准备出图', async () => {
      if (!routeInfo || !route.modelId.trim()) throw Error('请先选择可用的图像服务或有图片工具的 Agent');
      const received: string[] = [];
      for (const [i, r] of list.entries()) {
        if (cancel.current) break;
        wait('正在生成 ' + r.key + ' · ' + (i + 1) + ' / ' + list.length);
        const next = await api
          .generateStill({
            ...scope,
            key: r.key,
            route,
            note: note.trim(),
            continuityId: list.length === 1 ? matching || undefined : undefined,
          })
          .catch((e) => {
            throw Error(r.key + ' 未完成。此前已保存 ' + received.length + ' 张。' + errorText(e));
          });
        received.push(r.key);
        version((v) => ({ ...v, [r.key]: next.id }));
        step(r.key);
        await update();
      }
      tell(
        (cancel.current ? '已停止，' : '') + '已保存 ' + received.length + ' 张候选。确认构图后再送场记。',
      );
    });
  }
  const missing = [...new Set(queue.flatMap((r) => r.missing ?? []))];
  const single = current && selected && current.nodeId && current.current !== selected.path;
  return createPortal(
    <div className="kf-desk" role="dialog" aria-label="真人定帧工作台" data-testid="still-desk">
      <div className="kf-body" inert={!!busy || !!queue.length || confirm}>
        <header className="kf-top titlebar-drag">
          <button onClick={close}>
            <ArrowLeft size={15} />
            返回
          </button>
          <strong>真人定帧</strong>
          <span className="kf-ellipsis">{board?.name}</span>
          <i />
          <span>
            已选 {rows.filter((r) => r.current).length} / {rows.length}
          </span>
          {current?.projection && (
            <button
              title="包含白模视频、已选真人定帧、工位名册和空间复核意见"
              onClick={() =>
                void run('正在打包空间走位与已选定帧', async () => {
                  if (await api.exportSpaceReport(scope))
                    tell('已导出空间审片页，包含完整工位信息、白模视频与已选定帧。');
                })
              }
            >
              导出空间审片
            </button>
          )}
          <button onClick={() => receive(false)} disabled={!current}>
            <FolderInput size={14} />
            批量导入
          </button>
          <button onClick={() => attach(canFill)} disabled={!canFill.length}>
            缺帧送场记 · {canFill.length}
          </button>
          <button
            className="kf-primary"
            disabled={!empty.length || !routeInfo || !route.modelId.trim()}
            onClick={() => plan(empty)}
          >
            <Sparkles size={14} />
            补齐 {empty.length} 镜
          </button>
        </header>
        {(error || message) && (
          <div role="status" className="kf-note" data-error={!!error}>
            <span>{error || message}</span>
            <button
              onClick={() => {
                fail('');
                tell('');
              }}
            >
              <X size={13} />
            </button>
          </div>
        )}
        {current && (
          <div className="kf-content">
            <aside>
              <h3>
                镜头顺序 <small>{rows.length} 镜</small>
              </h3>
              {rows.map((r) => (
                <button
                  key={r.key}
                  className="kf-shot"
                  aria-pressed={r.key === current.key}
                  onClick={() => {
                    step(r.key);
                    match('');
                    replace(false);
                  }}
                >
                  <img src={url(chosen(r)?.path || r.current || r.refs[0].path)} alt="" />
                  <span>
                    <b>
                      {r.key} · {r.name}
                    </b>
                    <small>
                      {r.time.toFixed(2)} s ·{' '}
                      {r.status === 'approved'
                        ? '已确认'
                        : r.current
                          ? '待审核'
                          : r.versions.length
                            ? '有候选'
                            : '未生成'}
                    </small>
                  </span>
                </button>
              ))}
            </aside>
            <main>
              <div className="kf-row">
                <strong>
                  {current.key} / {current.name}
                </strong>
                <i />
                {current.projection && (
                  <button aria-pressed={markers} onClick={() => toggle(!markers)}>
                    工位投影
                  </button>
                )}
                <button aria-pressed={!split} onClick={() => compare(false)}>
                  <ArrowLeftRight size={13} />
                  并排
                </button>
                <button aria-pressed={split} disabled={!live} onClick={() => compare(true)}>
                  <SplitSquareHorizontal size={13} />
                  滑动对比
                </button>
              </div>
              <div className="kf-view" data-wipe={split && !!live}>
                <figure>
                  <img src={url(current.refs[0].path)} alt="白模构图" />
                  {markers && <SpatialMarks row={current} />}
                  <figcaption>白模</figcaption>
                </figure>
                <figure style={split && live ? { clipPath: 'inset(0 0 0 ' + percent + '%)' } : {}}>
                  {live ? (
                    <img src={url(live)} alt="真人定帧候选" />
                  ) : (
                    <div className="kf-empty">
                      <ImagePlus size={27} />
                      <b>等待真人定帧</b>
                      <button onClick={() => receive(true)}>导入本镜图片</button>
                    </div>
                  )}
                  {markers && live && <SpatialMarks row={current} />}
                  <figcaption>{live === current.current && live ? '已选定帧' : '真人候选'}</figcaption>
                </figure>
                {split && live && (
                  <label className="kf-wipe">
                    <i style={{ left: percent + '%' }} />
                    <input
                      aria-label="滑动分界"
                      type="range"
                      value={percent}
                      onChange={(e) => slide(Number(e.target.value))}
                    />
                  </label>
                )}
              </div>
              <div className="kf-row">
                <button onClick={() => move(-1)}>
                  <ChevronLeft size={14} />
                  上一镜
                </button>
                <i />
                <small>
                  原片 F{Math.round(current.time * 24)} · 控制 F{current.anchor} · {current.time.toFixed(2)}{' '}
                  秒
                </small>
                <i />
                <button onClick={() => move(1)}>
                  下一镜
                  <ChevronRight size={14} />
                </button>
              </div>
              <div className="kf-row">
                <select
                  value={selected?.id ?? ''}
                  disabled={!selected}
                  aria-label="候选版本"
                  onChange={(e) => version((v) => ({ ...v, [current.key]: e.target.value }))}
                >
                  {!selected && <option>暂无定帧版本</option>}
                  {current.versions.map((v, i) => (
                    <option value={v.id} key={v.id}>
                      {v.path === current.current ? '已选 · ' : ''}V{current.versions.length - i} ·{' '}
                      {v.provider} · {v.model || '图片'}
                    </option>
                  ))}
                </select>
                <button
                  disabled={!selected}
                  onClick={() =>
                    selected && void api.revealInFolder({ seriesId: scope.seriesId, relPath: selected.path })
                  }
                >
                  定位
                </button>
                <button onClick={() => receive(true)}>导入本镜</button>
                {!current.nodeId ? (
                  <button
                    onClick={() =>
                      void run('创建画布草稿', async () => {
                        await api.draftControl(scope);
                        onChanged?.();
                        await update();
                      })
                    }
                  >
                    先放回画布
                  </button>
                ) : single ? (
                  <button
                    className="kf-primary"
                    onClick={() => (current.current ? replace(true) : attach([current]))}
                  >
                    选用并送场记
                  </button>
                ) : (
                  <button
                    disabled={!current.current}
                    onClick={() => {
                      close();
                      onReview?.(current.nodeId!);
                    }}
                  >
                    去场记复核
                  </button>
                )}
              </div>
            </main>
            <aside className="kf-right">
              <div className="kf-row">
                <h3>出图配置</h3>
                <i />
                {onSettings && (
                  <button
                    onClick={() => {
                      close();
                      onSettings();
                    }}
                  >
                    设置
                  </button>
                )}
              </div>
              <label>
                提供方或 Agent
                <select
                  aria-label="定帧提供方"
                  value={route.providerId}
                  onChange={(e) => void chooseRoute(e.target.value)}
                >
                  <option value="">{choices.length ? '选择服务或 Agent' : '请先在设置中配置'}</option>
                  {choices.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                模型 ID
                <div className="kf-row">
                  <input
                    aria-label="定帧模型"
                    list="kf-models"
                    placeholder="模型 ID"
                    value={route.modelId}
                    onChange={(e) => setRoute({ ...route, modelId: e.target.value })}
                  />
                  <datalist id="kf-models">
                    {modelOptions.map((id) => (
                      <option key={id} value={id} />
                    ))}
                  </datalist>
                  <button
                    title="查询可用模型"
                    disabled={!routeInfo}
                    onClick={() =>
                      void run('查询模型', async () => {
                        const options = routeInfo?.agent
                          ? await api.listAgentModels(route.providerId.slice(6), false)
                          : (await api.listProviderModels(route.providerId, true)).filter(
                              (v) => v.modality === 'image',
                            );
                        setOptions(options.map((x) => x.id));
                        tell(
                          options.length
                            ? '已加载 ' + options.length + ' 个模型，可在输入框内查找。'
                            : '未返回模型列表，可填写服务支持的 ID。',
                        );
                      })
                    }
                  >
                    <RefreshCcw size={14} />
                  </button>
                </div>
              </label>
              {routeInfo && (
                <small>
                  {routeInfo.info}
                  {routeInfo.agent ? ' “@default” 跟随所选 Agent。' : ''}
                </small>
              )}
              <div className="kf-row">
                <h3>输入参考</h3>
                <i />
                {onRefs && (
                  <button
                    onClick={() => {
                      close();
                      onRefs();
                    }}
                  >
                    绑定参考
                  </button>
                )}
              </div>
              {current.projection && (
                <div className="kf-location">
                  <b>
                    {current.projection.title} · V{current.projection.version}
                  </b>
                  <small>工位锁定 · {current.projection.hash.slice(0, 10)}</small>
                  {selected?.reused && (
                    <p>
                      复用自同机位 ·{' '}
                      {selected.reused.identicalStill ? '白模一致' : '投影相同，白模细节变化，需再次复核'}
                    </p>
                  )}
                  {empty.length > 0 && (
                    <button
                      onClick={() =>
                        void run('检查前版工位、相机和定妆参考', async () => {
                          const imported = await api.reuseSpaceFrames(scope);
                          await update();
                          tell(
                            imported.length
                              ? '已复用 ' + imported.length + ' 张构图相同的图片，仅作为待审候选。'
                              : '没有找到相同空间、构图、演员和时间点的已选图。',
                          );
                        })
                      }
                    >
                      复用同机位候选
                    </button>
                  )}
                  <p>投影十字来自白模。和右侧真人图上的桌面、屏幕与头部比对，检查位置偏差。</p>
                  {assessment && (
                    <>
                      <b>
                        {assessment.verdict === 'possible'
                          ? '大致吻合'
                          : assessment.verdict === 'mismatch'
                            ? '发现空间偏差'
                            : '建议人工核对'}{' '}
                        · {assessment.agent}
                      </b>
                      {assessment.observations.map((v, i) => (
                        <p key={i}>{v}</p>
                      ))}
                      {assessment.correction && (
                        <button onClick={() => explain(assessment.correction)}>填入修订建议</button>
                      )}
                    </>
                  )}
                  {selected && (
                    <details>
                      <summary>导演查穿帮</summary>
                      <select
                        aria-label="空间复核 Agent"
                        value={inspector}
                        onChange={(e) => inspect(e.target.value)}
                      >
                        {reviewers.map((v) => (
                          <option key={v.instanceId} value={v.instanceId}>
                            {v.label}
                          </option>
                        ))}
                      </select>
                      <p>发送当前白模、候选和投影说明，使用所选 Agent 的默认模型。复核不会替你批准镜头。</p>
                      <button
                        disabled={!inspector}
                        onClick={() =>
                          void run('正在复核 ' + current.key + ' 的空间位置', async () => {
                            await api.assessSpatialImage({ ...scope, key: current.key }, selected.id, {
                              instanceId: inspector,
                            });
                            await update();
                            tell('已有复核意见，请查看空间偏差。');
                          })
                        }
                      >
                        发送两图并复核
                      </button>
                    </details>
                  )}
                </div>
              )}
              {!!current.missing?.length && (
                <div className="kf-advice">
                  缺少{current.missing.join('、')}。人物外形可能变化，建议先绑定参考。
                </div>
              )}
              <div className="kf-images">
                {current.refs.map((x, i) => (
                  <div key={x.path}>
                    <img alt={x.label} src={url(x.path)} />
                    <small>
                      {i + 1} · {x.label}
                    </small>
                  </div>
                ))}
              </div>
              <label>
                场景连续性
                <select aria-label="连续性参考" value={matching} onChange={(e) => match(e.target.value)}>
                  <option value="">不额外引用</option>
                  {images
                    .filter((v) => v.key !== current.key)
                    .map((v, i) => (
                      <option key={v.id} value={v.id}>
                        {v.key} · {v.provider} · {i + 1}
                      </option>
                    ))}
                </select>
              </label>
              <details>
                <summary>查看本镜自动提示词</summary>
                <p>{current.prompt}</p>
              </details>
              {selected && (
                <details>
                  <summary>本版生成记录</summary>
                  <p>
                    {selected.provider} · {selected.model} · {selected.width} × {selected.height}\n
                    {selected.prompt}
                  </p>
                </details>
              )}
              <label>
                修订要求
                <textarea
                  rows={3}
                  value={note}
                  onChange={(e) => explain(e.target.value)}
                  maxLength={2400}
                  placeholder="例如保持两手位置不变，去掉腕表"
                />
              </label>
              <button
                disabled={!routeInfo || !route.modelId.trim()}
                className="kf-primary"
                onClick={() => plan([current])}
              >
                <Sparkles size={14} />
                {live ? '另生成一版' : '生成本镜'}
              </button>
              <small>出图只创建候选，原定帧和视频保持不变。人物、视线和纸面文字仍需逐镜核对。</small>
            </aside>
          </div>
        )}
      </div>
      {(queue.length > 0 || confirm || busy) && (
        <div className="kf-scrim">
          <div className="kf-popup">
            {busy ? (
              <>
                <div className="kf-row">
                  <LoaderCircle size={18} className="animate-spin" />
                  <strong>{busy}</strong>
                </div>
                {approvals.map((r) => (
                  <DirectorInteraction
                    key={r.requestId}
                    request={r}
                    onDone={() => require((v) => v.filter((a) => a.requestId !== r.requestId))}
                  />
                ))}
                {(busy.startsWith('正在生成') || busy.startsWith('正在复核')) && (
                  <button
                    onClick={() => {
                      cancel.current = true;
                      void api.stopStill();
                    }}
                  >
                    <StopCircle size={14} />
                    {busy.startsWith('正在复核') ? '停止复核' : '停止出图'}
                  </button>
                )}
              </>
            ) : (
              <>
                <strong>{confirm ? '替换已选定帧' : '确认本次图片生成'}</strong>
                <p>
                  {confirm
                    ? '原版会留在候选列表，场记需要重新审核。'
                    : '将通过 ' +
                      routeInfo?.label +
                      ' 使用 ' +
                      route.modelId +
                      ' 生成 ' +
                      queue.length +
                      ' 张图片。会将对应白模及角色、服装与场景参考交给所选服务，可能消耗该服务额度。不会提交视频任务。' +
                      (queue.length > 1 && note.trim() ? '当前修订要求会用于每一镜。' : '') +
                      (queue.length === 1 && matching ? '还会发送所选的同场定帧。' : '')}
                </p>
                {!!missing.length && (
                  <div className="kf-advice">
                    本次有镜头缺少{missing.join('、')}。如需固定外观，先绑定参考并重新生成控制包。
                  </div>
                )}
                <div className="kf-row">
                  <button
                    onClick={() => {
                      plan([]);
                      replace(false);
                    }}
                  >
                    取消
                  </button>
                  <button className="kf-primary" onClick={() => (confirm ? attach([current]) : create())}>
                    {confirm ? '替换并送审' : '确认生成'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

import { useEffect, useState } from 'react';
import { ArrowUpRight, Check, FolderOpen, Plus, RefreshCcw, Save, Trash2 } from 'lucide-react';
import type { MediaModelOption, ProviderConfigRecord, ProviderKind } from '@shared/studio-types';
import { defaultRoute } from '@shared/director-choice';
import { imageSetting, type ImageRoute } from '@shared/keyframes';
import { uid } from '@shared/stage-tools';
import { AgentPicker } from '../director/AgentPicker';
import { editOptions } from '../director/FrameDesk';
import type { AgentsProps } from './Agents';
const api = () => window.videoflow;
export interface ServiceType {
  kind: ProviderKind;
  label: string;
  hint: string;
  placeholderUrl: string;
}
export function Providers({ specs, providers, reload, show, fail }: AgentsProps & { specs: ServiceType[] }) {
  const records = providers.filter((a) => a.kind !== 'comfyui');
  const [pending, put] = useState<ProviderConfigRecord>();
  const [key, secret] = useState(''),
    [clear, forget] = useState(false),
    [erase, confirm] = useState(false);
  const [models, refresh] = useState<MediaModelOption[]>([]),
    [search, filter] = useState('');
  const [busy, load] = useState(false);
  const v = pending ?? records[0],
    existing = v && providers.some((p) => p.providerId === v.providerId);
  const spec = specs.find((a) => a.kind === v?.kind);
  function choose(row?: ProviderConfigRecord) {
    put(row);
    secret('');
    forget(false);
    confirm(false);
    refresh([]);
    filter('');
  }
  function patch(fields: Partial<ProviderConfigRecord['config']>) {
    put({ ...v, config: { ...v.config, ...fields } });
  }
  function add(kind: ProviderKind) {
    const template = specs.find((s) => s.kind === kind)!;
    choose({
      providerId: uid('service'),
      label: kind === 'openai_compat' ? '兼容服务' : template.label,
      kind,
      enabled: true,
      secretRef: null,
      updatedAt: 0,
      config: { baseUrl: template.placeholderUrl },
    });
  }
  const run = async (fn: () => Promise<void>) => {
    load(true);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      load(false);
    }
  };
  return (
    <div className="set-columns">
      <aside className="set-master">
        <strong>已配置的服务</strong>
        <div className="set-items">
          {records.map((s) => (
            <button
              key={s.providerId}
              aria-pressed={s.providerId === v?.providerId}
              onClick={() => choose(s)}
            >
              <span>{s.label}</span>
              <small>{s.enabled ? '已启用' : '停用'}</small>
            </button>
          ))}
          {!records.length && <p>选择下方提供方添加连接。</p>}
          <h4>添加服务</h4>
          {specs.map((s) => (
            <button key={s.kind} title={s.hint} aria-label={'添加 ' + s.kind} onClick={() => add(s.kind)}>
              <Plus size={13} />
              <span>{s.kind === 'openai_compat' ? 'OpenAI 兼容' : s.label}</span>
            </button>
          ))}
        </div>
      </aside>
      <div className="set-detail">
        {v ? (
          <>
            <div className="set-line">
              <strong>{spec?.label || v.label}</strong>
              <i />
              {existing && (
                <button
                  className="set-btn"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      const result = await api().probeProvider(v.providerId);
                      if (!result.ok) throw Error(result.message || '连接失败');
                      show('连接正常 · ' + result.latencyMs + ' ms');
                    })
                  }
                >
                  测试连接
                </button>
              )}
            </div>
            <p>{spec?.hint}。可为同一类型配置多个独立端点。</p>
            <label className="set-line">
              显示名称
              <input
                aria-label="供应商名称"
                value={v.label}
                onChange={(e) => put({ ...v, label: e.target.value })}
              />
            </label>
            <label className="set-line">
              API 地址
              <input
                aria-label="供应商地址"
                placeholder={spec?.placeholderUrl}
                value={v.config.baseUrl ?? ''}
                onChange={(e) => patch({ baseUrl: e.target.value })}
              />
            </label>
            <label className="set-line">
              密钥
              <input
                aria-label="供应商密钥"
                type="password"
                autoComplete="off"
                value={key}
                placeholder={v.hasSecret ? '留空保留当前密钥' : '本机服务可留空'}
                onChange={(e) => {
                  secret(e.target.value);
                  forget(false);
                }}
              />
            </label>
            <div className="set-line">
              <label>
                <input
                  type="checkbox"
                  checked={v.enabled}
                  onChange={(e) => put({ ...v, enabled: e.target.checked })}
                />{' '}
                启用服务
              </label>
              {v.hasSecret && (
                <label>
                  <input
                    type="checkbox"
                    checked={clear}
                    onChange={(e) => {
                      forget(e.target.checked);
                      secret('');
                    }}
                  />{' '}
                  清除密钥
                </label>
              )}
              <label>
                <input
                  type="checkbox"
                  checked={!!v.config.allowLanHttp}
                  onChange={(e) => patch({ allowLanHttp: e.target.checked })}
                />{' '}
                信任局域网 HTTP
              </label>
            </div>
            {['openai_compat', 'gemini'].includes(v.kind) && (
              <div className="set-block">
                <h4>编剧与图像编辑</h4>
                <label className="set-line">
                  文本模型
                  <input
                    aria-label="提供方文本模型"
                    value={v.config.textModel ?? ''}
                    onChange={(e) => patch({ textModel: e.target.value.trim() })}
                    placeholder="服务支持的文本模型 ID"
                  />
                </label>
                <label className="set-line">
                  定帧模型
                  <input
                    aria-label="提供方出图模型"
                    value={String(v.config.imageModel ?? '')}
                    onChange={(e) => patch({ imageModel: e.target.value.trim() })}
                    placeholder={v.kind === 'gemini' ? 'gemini-2.5-flash-image' : 'gpt-image-2'}
                  />
                </label>
                {v.kind === 'openai_compat' && (
                  <>
                    <label>
                      <input
                        type="checkbox"
                        checked={!!v.config.arkCompat}
                        onChange={(e) => patch({ arkCompat: e.target.checked })}
                      />{' '}
                      使用方舟兼容模式
                    </label>
                    {!v.config.arkCompat && (
                      <label className="set-line">
                        语音模型
                        <input
                          aria-label="提供方语音模型"
                          value={v.config.audioModel ?? ''}
                          onChange={(e) => patch({ audioModel: e.target.value.trim() })}
                          placeholder="可选，使用本机语音服务时填写"
                        />
                      </label>
                    )}
                    {v.config.arkCompat ? (
                      <label className="set-line">
                        视频模型
                        <input
                          aria-label="方舟视频模型 ID"
                          value={v.config.videoModel ?? ''}
                          onChange={(e) => patch({ videoModel: e.target.value.trim() })}
                        />
                      </label>
                    ) : (
                      <p>多参考出图需要提供方支持 /v1/images/edits。文本对话使用 /v1/chat/completions。</p>
                    )}
                  </>
                )}
              </div>
            )}
            {existing && (
              <div className="set-block">
                <div className="set-line">
                  <h4>可用模型</h4>
                  <i />
                  <button
                    className="set-btn"
                    disabled={busy}
                    onClick={() =>
                      void run(async () => {
                        const rows = await api().listProviderModels(v.providerId, true);
                        refresh(rows);
                        show('可选模型 ' + rows.length + ' 个，部分提供方返回内置候选。');
                      })
                    }
                  >
                    <RefreshCcw size={13} />
                    刷新列表
                  </button>
                </div>
                {models.length > 0 && (
                  <>
                    <input
                      value={search}
                      placeholder="搜索该服务的模型"
                      onChange={(e) => filter(e.target.value)}
                    />
                    <div className="set-pins">
                      {models
                        .filter((m) =>
                          (m.displayName + ' ' + m.id).toLowerCase().includes(search.toLowerCase()),
                        )
                        .map((m) => (
                          <button
                            key={m.id}
                            title={m.id}
                            onClick={() => {
                              if (m.modality === 'image') patch({ imageModel: m.id });
                              else if (m.modality === 'text') patch({ textModel: m.id });
                              else if (m.modality === 'audio') patch({ audioModel: m.id });
                              else if (m.modality === 'video') patch({ videoModel: m.id });
                              else show('请在默认模型或镜头参数里选择 ' + m.id);
                            }}
                          >
                            {m.displayName}
                          </button>
                        ))}
                    </div>
                  </>
                )}
              </div>
            )}
            <div className="set-line set-bottom">
              {existing && (
                <button
                  className="set-btn"
                  disabled={busy}
                  onClick={() => {
                    if (!erase) {
                      confirm(true);
                      return;
                    }
                    void run(async () => {
                      await api().deleteProvider(v.providerId);
                      await reload();
                      choose();
                      show('已删除该连接');
                    });
                  }}
                >
                  <Trash2 size={13} />
                  {erase ? '确认删除连接' : '删除'}
                </button>
              )}
              <i />
              <button
                className="set-btn primary"
                disabled={!v.config.baseUrl?.trim() || !v.label.trim() || busy}
                onClick={() =>
                  void run(async () => {
                    if (v.config.arkCompat && !v.config.videoModel?.trim()) throw Error('请填写方舟模型 ID');
                    const row = await api().upsertProvider({
                      ...v,
                      config: { ...v.config, baseUrl: v.config.baseUrl?.trim() },
                      secretValue: key || undefined,
                      clearSecret: clear,
                    });
                    await reload();
                    choose(row);
                    show('已保存 ' + row.label);
                  })
                }
              >
                <Save size={14} />
                保存服务
              </button>
            </div>
          </>
        ) : (
          <div className="set-hint">
            <h4>添加你的第一个模型服务</h4>
            <p>可以连接已有的兼容 API 或本机推理服务。保存后在默认 Agent 与模型中分配用途。</p>
            <button className="set-btn" onClick={() => add('openai_compat')}>
              <Plus size={14} />
              添加兼容服务
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

const labels = { Still: '真人定帧', Image: '通用图片', Video: '视频生成', Audio: '配音与音频' };
type Usage = keyof typeof labels;
export function ModelDefaults({
  providers,
  instances,
  show,
  fail,
  reload,
  go,
}: AgentsProps & { go: (s: string) => void }) {
  const [prefs, update] = useState<Partial<Record<Usage, ImageRoute>>>({});
  const available = instances.filter((a) => a.enabled);
  const agent = available.find((a) => a.isDefault) ?? available[0];
  const [list, offer] = useState<Record<string, string[]>>({});
  const [busy, set] = useState('');
  const [local, store] = useState('');
  const image = editOptions(providers, instances);
  const routes = (kind: Usage) =>
    kind === 'Still'
      ? image
      : [...(kind==='Image'?image.filter(v=>v.agent):[]),...providers
          .filter(
            (p) =>
              p.enabled &&
              (kind === 'Video' ? p.kind !== 'openai_compat' || p.config.arkCompat : p.kind !== 'comfyui'),
          )
          .map((p) => ({
            id: p.providerId,
            label: p.label,
            model:
              p.kind === 'comfyui'
                ? 'minimax_h3_ref2va'
                : kind === 'Video'
                  ? p.config.videoModel
                  : kind === 'Image'
                    ? p.config.imageModel
                    : p.config.audioModel,
          }))];
  const setting = (k: Usage) => (k === 'Still' ? imageSetting : 'media.default.' + k);
  useEffect(() => {
    for (const k of Object.keys(labels) as Usage[])
      void api()
        .getSetting<ImageRoute>(setting(k))
        .then((r) => {
          if (r) update((old) => ({ ...old, [k]: r }));
        });
    void api()
      .localDirector()
      .then((x) => store(x ?? ''))
      .catch(() => {});
  }, []);
  return (
    <div className="set-defaults">
      <div className="set-section">
        <h3>新对话</h3>
        <div className="set-line">
          <div>
            <b>默认 Agent 与文本模型</b>
            <p>导演对话和剧本创作都使用本组合，已有对话可单独切换。</p>
          </div>
          <AgentPicker
            current={defaultRoute(agent)}
            agents={instances}
            settings={() => go('agents')}
            onApply={async (r) => {
              const target = available.find((v) => v.instanceId === r.instanceId);
              if (!target) throw Error('选择的 Agent 已停用');
              await api().upsertAgentInstance({
                ...target,
                isDefault: true,
                config: { ...target.config, defaultModelId: r.modelId, defaultEffort: r.effort },
              });
              await reload();
              show('已保存默认 Agent 和模型');
            }}
          />
        </div>
        <div className="set-line">
          <div>
            <b>本机排演模型</b>
            <p>{local || '可使用规则草稿，或选择带推理程序的 GGUF 目录。'}</p>
          </div>
          <button
            className="set-btn"
            onClick={() =>
              void api()
                .localDirector(true)
                .then((v) => {
                  if (v) store(v);
                })
                .catch(fail)
            }
          >
            <FolderOpen size={14} />
            选择目录
          </button>
        </div>
      </div>
      <div className="set-section">
        <h3>默认生成模型</h3>
        <p>单个节点上指定的模型优先。已绑定运动控制的 H3 镜头保持原工作流。</p>
        {(Object.keys(labels) as Usage[]).map((k) => {
          const items = routes(k),
            pref = prefs[k],
            current = items.find((x) => x.id === pref?.providerId);
          return (
            <div className="set-line set-route" key={k}>
              <b>{labels[k]}</b>
              <div className="set-field">
                <select
                  aria-label={labels[k] + '提供方'}
                  value={current?.id ?? ''}
                  onChange={(e) => {
                    const option = items.find((v) => v.id === e.target.value);
                    update((old) => ({
                      ...old,
                      [k]: { providerId: option?.id || '', modelId: option?.model || '' },
                    }));
                  }}
                >
                  <option value="">自动选择</option>
                  {items.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.label}
                    </option>
                  ))}
                </select>
                <input
                  aria-label={labels[k] + '模型 ID'}
                  disabled={!current}
                  list={'set-' + k}
                  placeholder={current ? '输入模型 ID' : '跟随工作流'}
                  value={pref?.modelId || ''}
                  onChange={(e) =>
                    update((old) => ({
                      ...old,
                      [k]: { providerId: current?.id || '', modelId: e.target.value },
                    }))
                  }
                />
                <datalist id={'set-' + k}>
                  {list[k]?.map((x) => (
                    <option value={x} key={x} />
                  ))}
                </datalist>
              </div>
              <button
                className="set-btn"
                title={'查询' + labels[k] + '模型'}
                disabled={!current || !!busy}
                onClick={() => {
                  if (!current) return;
                  set(k);
                  void (
                    current.id.startsWith('agent:')
                      ? api().listAgentModels(current.id.slice(6), false)
                      : api()
                          .listProviderModels(current.id, true)
                          .then((rows) =>
                            rows.filter((r) => r.modality === (k === 'Still' ? 'image' : k.toLowerCase())),
                          )
                  )
                    .then((rows) => {
                      offer((v) => ({ ...v, [k]: rows.map((x) => x.id) }));
                      show('可选 ' + rows.length + ' 个模型，也可手动填写已支持的 ID');
                    })
                    .catch(fail)
                    .finally(() => set(''));
                }}
              >
                <RefreshCcw size={14} className={busy === k ? 'animate-spin' : ''} />
              </button>
              <button
                className="set-btn"
                title={'保存' + labels[k]}
                onClick={() =>
                  void api()
                    .setSetting(
                      setting(k),
                      current
                        ? { providerId: current.id, modelId: pref?.modelId.trim() || current.model || '' }
                        : null,
                    )
                    .then(() => show('已保存' + labels[k] + '默认值'))
                    .catch(fail)
                }
              >
                <Check size={14} />
                保存
              </button>
            </div>
          );
        })}
      </div>
      <div className="set-line">
        <button className="set-btn" onClick={() => go('agents')}>
          管理 Agent <ArrowUpRight size={13} />
        </button>
        <button className="set-btn" onClick={() => go('providers')}>
          管理模型供应商 <ArrowUpRight size={13} />
        </button>
      </div>
    </div>
  );
}

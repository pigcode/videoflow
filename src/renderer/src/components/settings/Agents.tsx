import { useEffect, useState } from 'react';
import { CheckCircle2, Copy, FolderOpen, Plus, RefreshCcw, Trash2 } from 'lucide-react';
import type { AdapterInfo, AgentModelOption } from '@pigcode/agent-native';
import type { AgentInstanceRecord, ProviderConfigRecord } from '@shared/studio-types';
import { apiWriter, localWriter, writerOnly } from '@shared/director-choice';
import { uid } from '@shared/stage-tools';
import { Badge } from '../director/AgentPicker';

export interface AgentsProps {
  instances: AgentInstanceRecord[];
  providers: ProviderConfigRecord[];
  reload: () => Promise<void>;
  show: (message: string) => void;
  fail: (e: unknown) => void;
}
function blank(id: string, label: string): AgentInstanceRecord {
  return {
    instanceId: uid('director'),
    adapterId: id,
    label,
    enabled: true,
    isDefault: false,
    config: {},
    secretRef: null,
    updatedAt: 0,
  };
}
export function Agents({ instances, providers, reload, show, fail }: AgentsProps) {
  const api = window.videoflow;
  const [adapters, choices] = useState<AdapterInfo[]>([]);
  const [entry, set] = useState<AgentInstanceRecord | undefined>(
    () => instances.find((r) => r.isDefault) ?? instances[0],
  );
  const [query, find] = useState(''),
    [adding, add] = useState(false);
  const [key, secret] = useState(''),
    [remove, clear] = useState(false);
  const [erase, confirm] = useState(false),
    [args, params] = useState('');
  const [models, list] = useState<AgentModelOption[]>([]);
  const [status, note] = useState('');
  const [writerTicket, hold] = useState<string>();
  const [loading, wait] = useState(false);
  const active = entry ?? instances.find((r) => r.isDefault) ?? instances[0];
  const cfg = active?.config ?? {},
    id = active?.instanceId;
  const enabled = instances.some((a) => a.instanceId === id);
  const native = active && !writerOnly(active.adapterId);
  const types = [
    { id: localWriter, displayName: '离线编剧 · CPU' },
    { id: apiWriter, displayName: '自选文本服务' },
    {id:'agy',displayName:'Antigravity · 本机登录'},
    ...adapters,
  ];
  const services = providers.filter(
    (p) => p.enabled && !p.config.arkCompat && ['openai_compat', 'gemini'].includes(p.kind),
  );
  const effort = models.find((m) => m.id === cfg.defaultModelId)?.efforts;
  function choose(item: AgentInstanceRecord, fresh = false) {
    set(item);
    add(fresh);
    hold(undefined);
    params((item.config.launchArgs ?? []).join('\n'));
    confirm(false);
    secret('');
    clear(false);
    note('');
    list([]);
  }
  useEffect(() => {
    void api
      .listAdapters()
      .then(choices)
      .catch(() => {});
  }, [api]);
  useEffect(() => {
    if (!active || !enabled) return;
    let alive = true;
    params((active.config.launchArgs ?? []).join('\n'));
    void api
      .listAgentModels(id, true)
      .then((rows) => {
        if (alive) list(rows);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api, id, enabled]);
  const config = (patch: Partial<AgentInstanceRecord['config']>) =>
    set({ ...active, config: { ...cfg, ...patch } });
  const task = async (fn: () => Promise<void>) => {
    if (loading) return;
    wait(true);
    try {
      await fn();
    } catch (e) {
      fail(e);
    } finally {
      wait(false);
    }
  };
  async function save() {
    if (!active.label.trim()) throw Error('请给这个 Agent 命名');
    if (active.adapterId === apiWriter && active.enabled && (!cfg.providerId || !cfg.defaultModelId))
      throw Error('请选择已启用的文本供应商并填写模型 ID');
    if (active.adapterId === localWriter && !cfg.defaultModelId)
      throw Error('请先选择带有 GGUF 模型的本机引擎目录');
    const next = await api.upsertAgentInstance({
      ...active,
      label: active.label.trim(),
      config: {
        ...cfg,
        models: cfg.models?.map((v) => v.trim()).filter(Boolean),
        defaultModelId: cfg.defaultModelId?.trim() || null,
        defaultEffort: cfg.defaultEffort?.trim() || null,
        ...(native
          ? {
              launchArgs: args
                .split('\n')
                .map((a) => a.trim())
                .filter(Boolean),
            }
          : {}),
      },
      writerTicket,
      secretValue: key || undefined,
      clearSecret: remove,
    });
    await reload();
    choose(next);
    show('已保存 ' + next.label);
  }
  const narrow = instances.filter((a) =>
    (a.label + ' ' + a.adapterId).toLowerCase().includes(query.toLowerCase()),
  );
  return (
    <div className="set-columns">
      <aside className="set-master">
        <input
          placeholder="搜索 Agent"
          aria-label="搜索 Agent"
          value={query}
          onChange={(e) => find(e.target.value)}
        />
        <div className="set-items">
          {narrow.map((i) => (
            <button
              key={i.instanceId}
              onClick={() => choose(i)}
              aria-pressed={!adding && id === i.instanceId}
            >
              <Badge agent={i} />
              <span>{i.label}</span>
              <small>{i.isDefault ? '默认' : i.enabled ? '' : '停用'}</small>
            </button>
          ))}
        </div>
        <button className="set-btn" onClick={() => choose(blank('', ''), true)}>
          <Plus size={14} />
          添加 Agent
        </button>
      </aside>
      <div className="set-detail">
        {adding && (
          <div className="set-line">
            <span>实例类型</span>
            <select
              aria-label="实例类型"
              value={active.adapterId}
              onChange={(e) => {
                const selected = types.find((a) => a.id === e.target.value);
                if (selected)choose(selected.id==='agy'?{...blank('acp','Antigravity'),config:{binaryPath:'agy',launchArgs:['acp','--disable-telemetry']}}:blank(selected.id,selected.displayName),true);
              }}
            >
              <option value="">选择执行引擎</option>
              {types.map((a) => (
                <option value={a.id} key={a.id}>
                  {a.displayName}
                </option>
              ))}
            </select>
          </div>
        )}
        {!active?.adapterId ? (
          <div className="set-hint">
            可以选择本机 Agent、兼容文本服务或离线编剧。允许为同一引擎添加多个实例。
          </div>
        ) : (
          <>
            <div className="set-line">
              <Badge agent={active} />
              <strong>{active.label}</strong>
              <i />
              {enabled && (
                <button
                  className="set-btn"
                  disabled={loading}
                  onClick={() =>
                    void task(async () => {
                      const status = await api.detectAgentInstance(id);
                      note(
                        [
                          status.available ? '程序可用' : '程序不可用',
                          status.version,
                          status.auth?.loggedIn ? '已登录' : '',
                          status.reason,
                        ]
                          .filter(Boolean)
                          .join(' · '),
                      );
                    })
                  }
                >
                  探测
                </button>
              )}
              {enabled&&active.enabled&&<button className="set-btn" disabled={loading} title="对已保存的配置发送一条短文测试，可能消耗账号额度" onClick={()=>void task(async()=>{
                note('正在验证已保存的模型能否回复…');
                try{note(await api.testAgentConnection(id))}catch(e){note(String(e).replace(/^.*?Error: /,''))}
              })}>测试对话</button>}
              {enabled && native && (
                <button
                  title="添加同类型实例，不复制凭证"
                  className="set-btn"
                  disabled={loading}
                  onClick={() =>
                    choose(
                      {
                        ...blank(active.adapterId, active.label + ' 2'),
                        config: { ...active.config, profileDir: null },
                      },
                      true,
                    )
                  }
                >
                  <Copy size={14} />
                  多开
                </button>
              )}
            </div>
            {status && <p className="set-hint">{status}</p>}
            <label className="set-line">
              显示名称
              <input
                aria-label="Agent 名称"
                value={active.label}
                onChange={(e) => set({ ...active, label: e.target.value })}
              />
            </label>
            <div className="set-line">
              <label>
                <input
                  type="checkbox"
                  disabled={active.isDefault}
                  checked={active.enabled}
                  onChange={(e) => set({ ...active, enabled: e.target.checked })}
                />{' '}
                启用
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={active.isDefault}
                  onChange={(e) =>
                    set({
                      ...active,
                      isDefault: e.target.checked,
                      enabled: e.target.checked || active.enabled,
                    })
                  }
                />{' '}
                作为新对话默认
              </label>
            </div>
            {active.adapterId === localWriter && (
              <div className="set-block">
                <h4>离线引擎</h4>
                <p>
                  仅用本机 CPU 生成剧本或讨论创作。选择含一个 GGUF 文件及 engine/llama-completion 的可信目录。
                </p>
                <button
                  className="set-btn"
                  onClick={() =>
                    void task(async () => {
                      const pending = await api.chooseWriter(id);
                      if (pending) {
                        hold(pending.ticket);
                        config({ defaultModelId: pending.model, models: [pending.model] });
                        list([]);
                        note('保存 Agent 后使用所选模型。');
                      }
                    })
                  }
                >
                  <FolderOpen size={14} />
                  选择离线模型目录
                </button>
              </div>
            )}
            {active.adapterId === apiWriter && (
              <label className="set-line">
                文本服务
                <select
                  aria-label="文本供应商"
                  value={cfg.providerId ?? ''}
                  onChange={(e) =>
                    config({
                      providerId: e.target.value || undefined,
                      defaultModelId:
                        services.find((x) => x.providerId === e.target.value)?.config.textModel || null,
                    })
                  }
                >
                  <option value="">先在模型供应商中配置</option>
                  {services.map((s) => (
                    <option key={s.providerId} value={s.providerId}>
                      {s.label}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="set-block">
              <div className="set-line">
                <h4>模型管理</h4>
                <i />
                {enabled && (
                  <button
                    className="set-btn"
                    disabled={loading}
                    onClick={() =>
                      void task(async () => {
                        const items = await api.listAgentModels(id, false);
                        list(items);
                        note('已获取 ' + items.length + ' 个模型');
                      })
                    }
                  >
                    <RefreshCcw size={14} />
                    刷新模型
                  </button>
                )}
              </div>
              <label className="set-line">
                默认模型
                <input
                  list="set-model-ids"
                  aria-label="Agent 默认模型"
                  readOnly={active.adapterId === localWriter}
                  placeholder="跟随 Agent，或输入模型 ID"
                  value={cfg.defaultModelId ?? ''}
                  onChange={(e) => config({ defaultModelId: e.target.value, defaultEffort: null })}
                />
              </label>
              <datalist id="set-model-ids">
                {models.map((row) => (
                  <option value={row.id} key={row.id}>
                    {row.displayName}
                  </option>
                ))}
              </datalist>
              {models.length > 0 && (
                <div className="set-pins">
                  {models.slice(0, 14).map((m) => (
                    <button
                      key={m.id}
                      title={m.id}
                      aria-pressed={cfg.defaultModelId === m.id}
                      onClick={() => config({ defaultModelId: m.id, defaultEffort: m.defaultEffort })}
                    >
                      {m.displayName}
                    </button>
                  ))}
                </div>
              )}
              {native && (
                <label className="set-line">
                  默认推理强度
                  <select
                    aria-label="默认推理强度"
                    value={cfg.defaultEffort || ''}
                    onChange={(e) => config({ defaultEffort: e.target.value || null })}
                  >
                    <option value="">跟随模型</option>
                    {(effort ?? []).map((v) => (
                      <option value={v.value} key={v.value}>
                        {v.label}
                      </option>
                    ))}
                    {cfg.defaultEffort && !effort?.some((v) => v.value === cfg.defaultEffort) && (
                      <option value={cfg.defaultEffort}>{cfg.defaultEffort}</option>
                    )}
                  </select>
                </label>
              )}
              {active.adapterId !== localWriter && (
                <label>
                  额外模型 ID
                  <textarea
                    placeholder="每行一个模型 ID，可在对话中直接选择"
                    rows={2}
                    aria-label="额外模型 ID"
                    value={(cfg.models ?? []).join('\n')}
                    onChange={(e) => config({ models: e.target.value.split('\n') })}
                  />
                </label>
              )}
            </div>
            {native && (
              <div className="set-block">
                <h4>启动与认证</h4>
                {active.adapterId==='claude'&&<>
                  <label><input type="checkbox" aria-label="OpenCode Go 套餐" checked={!!cfg.useOpenCodeGo} onChange={e=>config({useOpenCodeGo:e.target.checked,
                    defaultModelId:e.target.checked?(cfg.defaultModelId||'hy4-flash'):cfg.defaultModelId==='hy4-flash'?null:cfg.defaultModelId})}/> 使用 OpenCode Go 套餐</label>
                  <p>仅适用于本机已通过 OpenCode 登录 Claude Code 的实例。勾选后仅本实例改用同一域名的 Go 地址。请核对套餐、模型与超额计费设置。</p>
                </>}
                <label className="set-line">
                  可执行文件
                  <input
                    placeholder="自动查找"
                    aria-label="Agent 可执行文件"
                    value={cfg.binaryPath ?? ''}
                    onChange={(e) => config({ binaryPath: e.target.value.trim() || null })}
                  />
                </label>
                <label>
                  启动参数
                  <textarea
                    aria-label="Agent 启动参数"
                    value={args}
                    rows={2}
                    placeholder="每行一个参数，请勿在此填写密钥"
                    onChange={(e) => params(e.target.value)}
                  />
                </label>
                <label className="set-line">
                  配置目录
                  <input
                    aria-label="Agent 配置目录"
                    value={cfg.profileDir ?? ''}
                    placeholder="跟随本机配置"
                    onChange={(e) => config({ profileDir: e.target.value || null })}
                  />
                </label>
                <label className="set-line">
                  密钥
                  <input
                    type="password"
                    autoComplete="off"
                    aria-label="Agent 密钥"
                    value={key}
                    onChange={(e) => {
                      secret(e.target.value);
                      clear(false);
                    }}
                    placeholder={active.hasSecret ? '已保存，留空保持' : '可留空，使用 CLI 已有登录'}
                  />
                </label>
                {active.hasSecret && (
                  <label>
                    <input
                      type="checkbox"
                      checked={remove}
                      onChange={(e) => {
                        clear(e.target.checked);
                        secret('');
                      }}
                    />{' '}
                    清除已保存的凭据
                  </label>
                )}
              </div>
            )}
            <div className="set-line set-bottom">
              {enabled && (
                <button
                  className="set-btn"
                  disabled={active.isDefault || loading}
                  onClick={() => {
                    if (!erase) {
                      confirm(true);
                      return;
                    }
                    void task(async () => {
                      await api.deleteAgentInstance(id);
                      await reload();
                      set(undefined);
                      hold(undefined);
                      secret('');
                      clear(false);
                      confirm(false);
                      note('');
                      show('已删除实例');
                    });
                  }}
                >
                  <Trash2 size={13} />
                  {erase ? '确认删除此实例' : '删除'}
                </button>
              )}
              <i />
              {adding && (
                <button
                  className="set-btn"
                  onClick={() => {
                    set(undefined);
                    add(false);
                    hold(undefined);
                    secret('');
                    clear(false);
                    note('');
                    confirm(false);
                  }}
                >
                  取消
                </button>
              )}
              <button
                className="set-btn primary"
                disabled={loading || !active.label.trim()}
                onClick={() => void task(save)}
              >
                <CheckCircle2 size={14} />
                保存 Agent
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

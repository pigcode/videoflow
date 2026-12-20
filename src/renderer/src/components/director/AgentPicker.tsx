import { useEffect, useState, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, LoaderCircle, RefreshCcw, Search, Settings2, Star, X } from 'lucide-react';
import type { AgentModelOption } from '@pigcode/agent-native';
import { defaultRoute, localWriter, apiWriter, sameRoute, type Route } from '@shared/director-choice';
import type { AgentInstanceRecord } from '@shared/studio-types';
import './picker.css';

type Choice = Route & { label?: string };
interface Props {
  agents: AgentInstanceRecord[];
  current: Route;
  onApply: (choice: Route) => Promise<void>;
  disabled?: boolean;
  inThread?: boolean;
  settings?: () => void;
}
export const initials = (id: string) =>
  ({
    codex: 'CX',
    claude: 'CC',
    acp: 'AC',
    pi: 'Pi',
    muse: 'MU',
    cursor: 'CU',
    opencode: 'OC',
    [localWriter]: '本',
    [apiWriter]: 'AI',
  })[id] || id.slice(0, 2).toUpperCase();
export function Badge({ agent }: { agent: AgentInstanceRecord }) {
  return (
    <i className="vf-agent-sign" data-kind={agent.adapterId}>
      {agent.adapterId==='acp'&&agent.config.binaryPath?.endsWith('agy')?'AG':initials(agent.adapterId)}
    </i>
  );
}
const favoriteKey = 'director.favorites.v1';
export function AgentPicker({ agents, current, onApply, disabled, inThread, settings }: Props) {
  const ref = useRef<HTMLButtonElement>(null);
  const [open, show] = useState(false);
  const [pos, move] = useState({ left: 0, top: 0 });
  const [route, select] = useState<Choice>(current);
  const [find, search] = useState(''),
    [err, error] = useState('');
  const [favs, star] = useState<Choice[]>([]);
  const [saved, save] = useState(false);
  const [only, favorites] = useState(false);
  const [models, list] = useState<AgentModelOption[]>([]);
  const [busy, waiting] = useState(false);
  const [refresh, pull] = useState(0);
  const [typed, type] = useState('');
  const [handoff, remember] = useState(true);
  const allowed = agents.filter((a) => a.enabled);
  const active = agents.find((a) => a.instanceId === current.instanceId);
  const agent = allowed.find((a) => a.instanceId === route.instanceId);
  const chosen = models.find((m) => m.id === route.modelId);
  const name = (r: Route) => r.modelId?.replace(/\.gguf$/i, '') || '跟随 Agent';
  function start() {
    const b = ref.current!.getBoundingClientRect();
    const w = Math.min(624, window.innerWidth - 24),
      h = Math.min(484, window.innerHeight - 36);
    move({
      left: Math.min(window.innerWidth - w - 12, Math.max(12, b.right - w)),
      top: Math.min(window.innerHeight - h - 12, Math.max(12, b.top - h - 7)),
    });
    error('');
    search('');
    favorites(false);
    type('');
    pull(0);
    remember(true);
    select(active?.enabled ? current : defaultRoute(allowed[0]));
    void window.videoflow
      .getSetting<Choice[]>(favoriteKey)
      .then((rows) => star(Array.isArray(rows) ? rows : []))
      .catch(() => {});
    show(true);
  }
  useEffect(() => {
    if (!open || !agent) return;
    let mounted = true;
    const known = [...(agent.config.models ?? []), agent.config.defaultModelId].filter(
      (x): x is string => !!x,
    );
    const local = known.map((id) => ({ id, displayName: id }));
    list(local);
    waiting(true);
    error('');
    void window.videoflow
      .listAgentModels(agent.instanceId, !refresh)
      .then((items) => {
        if (!mounted) return;
        const merged = new Map<string, AgentModelOption>();
        for (const model of [...local, ...items]) merged.set(model.id, model);
        list([...merged.values()]);
      })
      .catch((e) => {
        if (mounted) error(String(e).replace(/^.*?Error: /, ''));
      })
      .finally(() => {
        if (mounted) waiting(false);
      });
    return () => {
      mounted = false;
    };
  }, [agent, refresh, open]);
  useEffect(() => {
    if (!open) return;
    const close = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        show(false);
        e.preventDefault();
        e.stopImmediatePropagation();
      }
    };
    window.addEventListener('keydown', close, true);
    return () => window.removeEventListener('keydown', close, true);
  }, [open]);
  function choose(a: AgentInstanceRecord) {
    pull(0);
    search('');
    type('');
    favorites(false);
    select(a.instanceId === current.instanceId ? current : defaultRoute(a));
  }
  function pin(entry: Choice) {
    const exists = favs.find((v) => sameRoute(v, entry));
    const next = exists ? favs.filter((v) => !sameRoute(v, entry)) : [entry, ...favs].slice(0, 36);
    star(next);
    void window.videoflow.setSetting(favoriteKey, next).catch((e) => error(String(e)));
  }
  const filter = find.trim().toLowerCase();
  const options: Choice[] = (
    only
      ? favs.filter((x) => allowed.some((a) => a.instanceId === x.instanceId))
      : [
          ...(agent && [apiWriter, localWriter].includes(agent.adapterId)
            ? []
            : [{ instanceId: route.instanceId, modelId: null, effort: null, label: '跟随 Agent 默认' }]),
          ...models.map((m) => ({
            instanceId: route.instanceId,
            modelId: m.id,
            effort: route.modelId === m.id ? route.effort : (m.defaultEffort ?? null),
            label: m.displayName,
          })),
        ]
  ).filter((row) =>
    [row.modelId, row.label, agents.find((a) => a.instanceId === row.instanceId)?.label]
      .join(' ')
      .toLowerCase()
      .includes(filter),
  );
  function row(v: Choice, index: number) {
    const model = models.find((m) => m.id === v.modelId);
    const label = v.label || name(v),
      isFavorite = favs.some((f) => sameRoute(f, v));
    const selected = route.instanceId === v.instanceId && (v.modelId || '') === (route.modelId || '');
    return (
      <div className="vf-model-entry" key={index} data-selected={selected}>
        <button
          title={v.modelId || label}
          className="vf-pick-option"
          aria-pressed={selected}
          onClick={() => {
            select(v);
            type('');
            if (only) {
              favorites(false);
              pull(0);
            }
          }}
        >
          <span>
            <b>{label}</b>
            <small>
              {only
                ? agents.find((a) => a.instanceId === v.instanceId)?.label
                : (label !== v.modelId && v.modelId) || agent?.label}
            </small>
          </span>
          {model?.contextWindow && <small>{Math.round(model.contextWindow / 1000)}K</small>}
          {selected && <Check size={14} />}
        </button>
        <button
          aria-label={(isFavorite ? '取消收藏 ' : '收藏 ') + label}
          className="vf-pick-star"
          onClick={() => pin(v)}
          data-star={isFavorite}
        >
          <Star size={14} fill={isFavorite ? 'currentColor' : 'none'} />
        </button>
      </div>
    );
  }
  async function apply() {
    if (saved || !agent) return;
    save(true);
    try {
      await onApply({ ...route, handoff });
      show(false);
    } catch (e) {
      error(String(e));
    } finally {
      save(false);
    }
  }
  return (
    <>
      <button
        type="button"
        ref={ref}
        title="切换 Agent 和模型"
        aria-label="切换 Agent 和模型"
        disabled={disabled}
        className="vf-model-trigger"
        onClick={start}
      >
        {active && <Badge agent={active} />}
        <span>
          {active?.label ?? '选择 Agent'} · {name(current)}
          {current.effort ? ' · ' + current.effort : ''}
        </span>
        <ChevronDown size={12} />
      </button>
      {open &&
        createPortal(
          <div
            className="vf-pick-back"
            onPointerDown={(e) => {
              if (e.target === e.currentTarget) show(false);
            }}
          >
            <div className="vf-pick" role="dialog" aria-label="选择导演和模型" style={pos}>
              <aside>
                <strong>选择 Agent</strong>
                <button onClick={() => favorites(true)} aria-pressed={only}>
                  <Star size={14} />
                  收藏 <small>{favs.length}</small>
                </button>
                <div className="vf-pick-agents">
                  {allowed.map((a) => (
                    <button
                      key={a.instanceId}
                      aria-pressed={!only && a.instanceId === route.instanceId}
                      onClick={() => choose(a)}
                      title={a.label}
                    >
                      <Badge agent={a} />
                      <span>{a.label}</span>
                      {a.isDefault && <small>默认</small>}
                    </button>
                  ))}
                </div>
                {settings && (
                  <button
                    className="vf-pick-config"
                    onClick={() => {
                      show(false);
                      settings();
                    }}
                  >
                    <Settings2 size={15} />
                    管理 Agent
                  </button>
                )}
              </aside>
              <div className="vf-model-list">
                <div className="vf-pick-search">
                  <Search size={14} />
                  <input
                    placeholder="搜索模型名称或 ID"
                    aria-label="搜索模型"
                    value={find}
                    onChange={(e) => search(e.target.value)}
                  />
                  {!only && (
                    <button
                      title="从当前 Agent 刷新可用模型"
                      disabled={!agent || busy}
                      onClick={() => pull((n) => n + 1)}
                    >
                      {busy ? <LoaderCircle className="animate-spin" size={14} /> : <RefreshCcw size={14} />}
                    </button>
                  )}
                  <button title="关闭模型选择器" onClick={() => show(false)}>
                    <X size={15} />
                  </button>
                </div>
                <div className="vf-pick-items">
                  {options.map(row)}
                  {!options.length && <p>{only ? '点击模型旁的星标即可收藏。' : '没有匹配项。'}</p>}
                  {!only && agent && !busy && models.length === 0 && agent.adapterId !== localWriter && (
                    <p>点右上角刷新模型，或输入模型 ID。刷新会查询当前 Agent。</p>
                  )}
                  {!only && agent && agent.adapterId !== localWriter && (
                    <div className="vf-pick-custom">
                      <input
                        value={typed}
                        aria-label="自定义模型 ID"
                        placeholder="自定义模型 ID"
                        onChange={(e) => type(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && typed.trim()) {
                            select({ instanceId: route.instanceId, modelId: typed.trim(), effort: null });
                            type('');
                          }
                        }}
                      />
                      <button
                        disabled={!typed.trim()}
                        onClick={() => {
                          select({ instanceId: route.instanceId, modelId: typed.trim(), effort: null });
                          type('');
                        }}
                      >
                        选用
                      </button>
                    </div>
                  )}
                </div>
                {err && <p className="vf-pick-warn">{err}</p>}
                <div className="vf-pick-foot">
                  {!!chosen?.efforts?.length && (
                    <label>
                      推理强度
                      <select
                        aria-label="推理强度"
                        value={route.effort || ''}
                        onChange={(e) => select({ ...route, effort: e.target.value || null })}
                      >
                        <option value="">模型默认</option>
                        {chosen.efforts.map((a) => (
                          <option key={a.value} value={a.value}>
                            {a.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {inThread &&
                    (route.instanceId !== current.instanceId || route.modelId !== current.modelId) && (
                      <label title="只包含用户和导演的最近对话，不传工具日志或密钥">
                        <input
                          type="checkbox"
                          checked={handoff}
                          onChange={(e) => remember(e.target.checked)}
                        />
                        让新模型接续最近对话
                      </label>
                    )}
                  <div>
                    <b title={route.modelId || ''}>
                      {agent?.label} · {name(route)}
                    </b>
                    <button
                      className="vf-btn-primary"
                      onClick={() => void apply()}
                      disabled={saved || !agent || !!typed.trim()}
                    >
                      应用选择
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}

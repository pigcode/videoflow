import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Cpu,
  Download,
  FolderInput,
  Package,
  Play,
  Plus,
  RefreshCw,
  Save,
  Square,
  Trash2,
} from 'lucide-react';
import type { ColabSessionPoolSnapshot } from '@shared/ipc';
import type {
  ColabCliDetection,
  ColabGpuTier,
  ColabSessionInfo,
  ComfyEndpointConfig,
  ProviderConfigRecord,
} from '@shared/studio-types';
import { batchChoices, type BatchChoice } from '@shared/continuity';
import { endpointOnline } from '@shared/compute-status';
import { colabSessionLabel } from '@shared/studio-types';
import { ModalShell } from './SeriesModals';

const startInstalled=`# 仅启动本运行时已安装的 ComfyUI，不重新安装或下载权重
import pathlib, subprocess, sys, time, urllib.request, json
root = pathlib.Path('/content/ComfyUI')
def ready():
    try:
        with urllib.request.urlopen('http://127.0.0.1:8188/system_stats', timeout=2) as response:
            return json.load(response).get('system',{}).get('comfyui_version')
    except (OSError, ValueError):
        return None
if not ready():
    if not (root/'main.py').is_file():
        raise RuntimeError('请先运行 VideoFlow 配套笔记本的安装单元')
    with open('/tmp/videoflow-comfy.log','ab') as log:
        proc = subprocess.Popen([sys.executable,'main.py','--listen','127.0.0.1','--port','8188','--disable-auto-launch'], cwd=root, stdout=log,stderr=subprocess.STDOUT, start_new_session=True)
    for _ in range(60):
        if ready() or proc.poll() is not None:
            break
        time.sleep(1)
if not ready():
    raise RuntimeError('服务尚未就绪，请检查 /tmp/videoflow-comfy.log')
print('ComfyUI', ready(), '已就绪，回到 VideoFlow 接入网页 GPU')`;

const capability={present:'已找到',missing:'缺少依赖',unknown:'未能核实'};
export function ColabHubModal({
  launchA100 = 0,
  providers,
  colabSessions,
  activeSeriesId,
  activeEpisodeId,
  activeCanvasId,
  onInsertPluginNode,
  onClose,
  onRefreshAll,
  onNotify,
}: {
  launchA100?: number;
  providers: ProviderConfigRecord[];
  colabSessions: ColabSessionInfo[];
  activeSeriesId: string | null;
  activeEpisodeId: string | null;
  activeCanvasId?: string;
  onInsertPluginNode?: (opts: { name: string; gpu: ColabGpuTier; highMem: boolean; mode: 'shared_comfy' | 'script' }) => void;
  onClose: () => void;
  onRefreshAll: () => Promise<void>;
  onNotify: (msg: string) => void;
}) {
  const [tab, setTab] = useState<'cli' | 'pool' | 'batch' | 'notebook'>('cli');
  const [detection, setDetection] = useState<ColabCliDetection | null>(null);
  const [sessionName, setSessionName] = useState('vf-a100');
  const [gpu, setGpu] = useState<ColabGpuTier>('A100');
  const [highMem, setHighMem] = useState(false);
  const [copiedCmd, setCopiedCmd] = useState(false);
  const [mcpEnabled, setMcpEnabled] = useState(false);

  const [poolSnapshot, setPoolSnapshot] = useState<ColabSessionPoolSnapshot | null>(null);
  const [maxConcurrentDraft, setMaxConcurrentDraft] = useState(2);
  const [idleTimeoutMinDraft, setIdleTimeoutMinDraft] = useState(15);

  const [endpointOptions, setEndpointOptions] = useState<Record<string, { header?: string; value?: string; lan?: boolean; rate?: number }>>({});
  const [draftUrls, setDraftUrls] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [shards, setShards] = useState(1);
  const [autoUnassign, setAutoUnassign] = useState(true);
  const [createZip, setCreateZip] = useState(true);
  const [choices, setBatchChoices] = useState<BatchChoice[] | null>(null);
  const picked = choices?.filter((node) => node.checked && node.enabled) ?? [];
  const [batchId, setBatchId] = useState('');
  const [batchMsg, setBatchMsg] = useState<string | null>(null);

  useEffect(() => {
    if (tab !== 'batch' || !activeSeriesId || !activeEpisodeId) return;
    let ignore = false;
    setBatchChoices(null);
    const id = activeCanvasId ?? 'main';
    const api = window.videoflow;
    void Promise.all([
      api.getCanvas(activeSeriesId, activeEpisodeId, id),
      api.listShotReviews(activeSeriesId, activeEpisodeId, id),
    ])
      .then(([doc, checks]) => {
        if (!ignore) setBatchChoices(batchChoices(doc, checks));
      })
      .catch((err) => {
        if (!ignore) {
          setBatchChoices([]);
          setBatchMsg(err instanceof Error ? err.message : String(err));
        }
      });
    return () => {
      ignore = true;
    };
  }, [tab, activeSeriesId, activeEpisodeId, activeCanvasId]);

  const refreshPoolSnapshot = useCallback(async () => {
    try {
      const snap = await window.videoflow.getColabPoolSnapshot();
      setPoolSnapshot(snap);
      setMaxConcurrentDraft(snap.maxConcurrent);
      setIdleTimeoutMinDraft(Math.max(1, Math.round(snap.idleTimeoutMs / 60_000)));
    } catch {
      // ignore snapshot errors when main pool is unavailable
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void window.videoflow
      .colabDetect()
      .then((d) => {
        if (!cancelled) setDetection(d);
      })
      .catch(() => {});
    void window.videoflow
      .getSetting<boolean>('colab.mcpEnabled')
      .then((v) => {
        if (!cancelled) setMcpEnabled(v === true);
      })
      .catch(() => {});
    void window.videoflow
      .getColabPoolSnapshot()
      .then((snap) => {
        if (cancelled) return;
        setPoolSnapshot(snap);
        setMaxConcurrentDraft(snap.maxConcurrent);
        setIdleTimeoutMinDraft(Math.max(1, Math.round(snap.idleTimeoutMs / 60_000)));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const comfyProvider = providers.find((p) => p.kind === 'comfyui') ?? null;
  const endpoints = comfyProvider?.config.endpoints ?? [];

  const copyInstallHint = async () => {
    const cmd = detection?.installHint ?? 'uv tool install google-colab-cli';
    await navigator.clipboard?.writeText(cmd).catch(() => {});
    setCopiedCmd(true);
    setTimeout(() => setCopiedCmd(false), 1800);
    onNotify(`已复制：${cmd}`);
  };

  const toggleMcpSetting = async (next: boolean) => {
    setMcpEnabled(next);
    await window.videoflow.setSetting('colab.mcpEnabled', next);
    onNotify(next ? '已开启 colab-mcp 导演 AI 旁路通道' : '已关闭 colab-mcp 旁路通道');
  };

  const startCliAndForward = async (forward: boolean) => {
    setBusyKey(forward ? 'cli-fwd' : 'cli-start');
    try {
      if (forward) {
        const info = await window.videoflow.colabStartComfyForward({
          name: sessionName.trim(),
          gpu,
          highMem,
          remotePort: 8188,
        });
        onNotify(`已启动并转发 ${info.name} → ${info.forwardedUrl ?? ''}`);
      } else {
        const info = await window.videoflow.colabStartSession({
          name: sessionName.trim(),
          gpu,
          highMem,
        });
        onNotify(`会话 ${info.name} 状态：${info.status}`);
      }
      await Promise.all([onRefreshAll(), refreshPoolSnapshot()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const webSessions = colabSessions.filter((s) => s.web && s.status !== 'stopped');
  const localSessions = colabSessions.filter((s) => !s.web);
  const [webStatus, setWebStatus] = useState('');
  const [queriedSessions, setQueriedSessions] = useState(false);
  useEffect(() => window.videoflow.onWebA100Progress?.(setWebStatus), []);
  const startWeb = async (name?: string) => {
    setBusyKey('web-start');
    setWebStatus('检查当前账号上的网页 A100…');
    try {
      const session = await window.videoflow.webA100('start', name);
      if (session?.forwardedUrl) {
        setWebStatus('网页 A100 已接入 · H3 与 ControlNet 已就绪。可在镜头的「选择模型或算力」里使用。');
        onNotify('网页 A100 准备完成');
      }
    } catch (e) {
      setWebStatus(e instanceof Error ? e.message.replace(/^.*?Error: /, '') : String(e));
    } finally {
      setBusyKey(null);
      setQueriedSessions(true);
      await Promise.all([onRefreshAll(), refreshPoolSnapshot()]);
    }
  };
  const startedFromLauncher = useRef(0);
  useEffect(() => {
    if (!launchA100 || startedFromLauncher.current === launchA100) return;
    startedFromLauncher.current = launchA100;
    setTab('cli');
    if (!busyKey) void startWeb();
    else if (busyKey !== 'web-start') setWebStatus('算力中心忙，请在当前操作结束后启动网页 A100。');
  }, [launchA100, busyKey, startWeb]);
  const webAction = async (session?: ColabSessionInfo) => {
    setBusyKey(session ? 'web:' + session.name : 'web-refresh');
    setWebStatus('');
    try {
      if (session?.forwardedUrl) {
        await window.videoflow.colabStopForward(session.name);
        setWebStatus('已断开转发。运行时仍在 Colab 网页中，请按需释放。');
      } else if (session) {
        const info = await window.videoflow.colabAttachWeb(session.name);
        setWebStatus(
          `${info.gpu} 已连接。在画布选中镜头，打开「选择模型或算力」，选择「在线 Colab 会话」下的网页卡。`,
        );
      }
      await Promise.all([onRefreshAll(), refreshPoolSnapshot()]);
      setQueriedSessions(true);
    } catch (error) {
      setWebStatus(error instanceof Error ? error.message.replace(/^.*?Error: /, '') : String(error));
    } finally {
      setBusyKey(null);
    }
  };

  const stopCliSession = async (name: string) => {
    setBusyKey(`stop:${name}`);
    try {
      await window.videoflow.colabStopSession(name);
      onNotify(`已释放 Colab 会话：${name}`);
      await Promise.all([onRefreshAll(), refreshPoolSnapshot()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const savePoolConfig = async () => {
    setBusyKey('pool-cfg');
    try {
      const clampedMax = Math.max(1, Math.min(8, Math.round(maxConcurrentDraft) || 1));
      const clampedMin = Math.max(1, Math.min(240, Math.round(idleTimeoutMinDraft) || 15));
      const snap = await window.videoflow.setColabPoolConfig({
        maxConcurrent: clampedMax,
        idleTimeoutMs: clampedMin * 60_000,
      });
      setPoolSnapshot(snap);
      setMaxConcurrentDraft(snap.maxConcurrent);
      setIdleTimeoutMinDraft(Math.max(1, Math.round(snap.idleTimeoutMs / 60_000)));
      onNotify(`已更新会话池策略：最大并发 ${snap.maxConcurrent} · 空闲 ${clampedMin} 分钟回收`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const sweepIdleSessions = async () => {
    setBusyKey('pool-sweep');
    try {
      const reclaimed = await window.videoflow.sweepIdleColabSessions();
      onNotify(
        reclaimed.length > 0
          ? `已回收 ${reclaimed.length} 个空闲会话：${reclaimed.join(', ')}`
          : '当前没有超时的空闲会话',
      );
      await Promise.all([onRefreshAll(), refreshPoolSnapshot()]);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const ensurePool = async () => {
    if (comfyProvider) return comfyProvider;
    const created = await window.videoflow.upsertProvider({
      providerId: 'comfyui-h3-pool',
      kind: 'comfyui',
      label: 'Google Colab ComfyUI 工作池',
      enabled: true,
      config: {
        endpoints: [],
      },
    });
    await onRefreshAll();
    return created;
  };

  const addEndpoint = async () => {
    const p = await ensurePool();
    const list: ComfyEndpointConfig[] = [...(p.config.endpoints ?? [])];
    list.push({
      id: `ep-${list.length + 1}-${Date.now().toString().slice(-3)}`,
      label: `Colab A100 #${list.length + 1}`,
      baseUrl: '',
      cuPerHour: 13.1,
      enabled: false,
    });
    await window.videoflow.upsertProvider({
      providerId: p.providerId,
      kind: 'comfyui',
      label: p.label,
      enabled: p.enabled,
      config: { ...p.config, endpoints: list },
    });
    await onRefreshAll();
  };

  const hotSwap = async (providerId: string, ep: ComfyEndpointConfig) => {
    const key = `${providerId}:${ep.id}`;
    const url = (draftUrls[key] ?? ep.baseUrl).trim();
    if (!url) return onNotify('请填写 ComfyUI 服务地址');
    setBusyKey(key);
    try {
      const options = endpointOptions[key];
      const parsed = new URL(url);
      if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('地址中不能包含账号、密钥或查询参数');
      if (ep.baseUrl && ep.authHeaderSecretRef && new URL(ep.baseUrl).origin !== parsed.origin && options?.value === undefined) {
        throw new Error('端点地址已更换，请重新输入认证值或在认证值框中清空原值');
      }
      if (options && comfyProvider) {
        const updated = endpoints.map(item => item.id === ep.id ? {
          ...item, allowLanHttp: options.lan ?? item.allowLanHttp,
          cuPerHour: options.rate ?? item.cuPerHour,
          authHeaderName: options.header === undefined ? item.authHeaderName : (options.header.trim() || null),
        } : item);
        await window.videoflow.upsertProvider({
          ...comfyProvider, config: { ...comfyProvider.config, endpoints: updated },
          ...(options.value !== undefined && { endpointAuth: { endpointId: ep.id, value: options.value } }),
        });
        setEndpointOptions(prev => ({ ...prev, [key]: {} }));
      }
      const res = await window.videoflow.hotSwapEndpointUrl(providerId, ep.id, url);
      const probe = await window.videoflow.probeProvider(providerId, ep.id);
      const msg = probe.ok
        ? `已热更新并探测成功 (${probe.latencyMs}ms)${res.resumedOrderIds.length > 0 ? `，续查 ${res.resumedOrderIds.length} 单` : ''}`
        : `地址已更新，探测失败：${probe.message ?? ''}`;
      onNotify(msg);
      await onRefreshAll();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const removeEndpoint = async (providerId: string, epId: string) => {
    if (!comfyProvider) return;
    const next = endpoints.filter((x) => x.id !== epId);
    await window.videoflow.upsertProvider({
      providerId,
      kind: 'comfyui',
      label: comfyProvider.label,
      enabled: comfyProvider.enabled,
      config: { ...comfyProvider.config, endpoints: next },
    });
    await onRefreshAll();
  };

  const runBatchExport = async () => {
    if (!activeSeriesId || !activeEpisodeId) {
      setBatchMsg('请先打开一个单集再导出批量任务包');
      return;
    }
    if (!picked.length) {
      setBatchMsg('请选择本次要生成的镜头');
      return;
    }
    setBusyKey('export');
    try {
      const res = await window.videoflow.exportBatchPackage(activeSeriesId, activeEpisodeId, {
        canvasId: activeCanvasId,
        nodeIds: picked.map((n) => n.id),
        shards: Math.min(shards, picked.length),
        autoUnassign,
        createZip,
      });
      setBatchId(res.batchId);
      setBatchMsg(`已导出 ${res.jobCount} 条任务（${res.shardFiles.length} 个分片，预估 ${res.totalEstimatedCu.toFixed(2)} CU）`);
      onNotify(`批次 ${res.batchId} 导出完成`);
    } catch (err) {
      setBatchMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const runBatchImport = async () => {
    if (!activeSeriesId || !batchId.trim()) {
      setBatchMsg('请填写批次 ID');
      return;
    }
    const dir = await window.videoflow.openDirectory('选择 Colab 离线批处理输出目录');
    if (!dir) return;
    setBusyKey('import');
    try {
      const res = await window.videoflow.importBatchOutputs(activeSeriesId, batchId.trim(), dir);
      setBatchMsg(`已回填 ${res.imported.length} 条 · 跳过 ${res.skipped.length} · 缺失 ${res.missing.length} · 无效 ${res.invalid.length}${res.invalid.length ? `（${res.invalid[0].reason}）` : ''}`);
      onNotify('批处理产物已导入');
    } catch (err) {
      setBatchMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const exportNotebook = async () => {
    const dest = await window.videoflow.saveFile({
      title: '导出配套 Colab Notebook 模板',
      defaultPath: 'colab_minimax_h3_batch.ipynb',
      filters: [{ name: 'Jupyter Notebook', extensions: ['ipynb'] }],
    });
    if (!dest) return;
    await window.videoflow.exportColabNotebook(dest);
    onNotify(`Notebook 模板已保存至 ${dest}`);
  };

  const busySlotCount = poolSnapshot?.slots.filter((s) => s.busy).length ?? 0;
  const totalSlotCount = poolSnapshot?.slots.length ?? 0;

  return (
    <ModalShell
      title="Google Colab 算力中心"
      subtitle="google-colab-cli SSH 端口转发与脚本插件 · 隧道兜底 · 离线分片 · 可选 colab-mcp"
      maxWidthClass="max-w-2xl"
      onClose={onClose}
    >
      <div className="space-y-4 text-xs">
        <div
          className="flex gap-1 rounded-xl p-1"
          style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
        >
          {(
            [
              ['cli', 'Colab CLI'],
              ['pool', '隧道池（兜底）'],
              ['batch', '离线批处理'],
              ['notebook', 'Notebook 与 MCP'],
            ] as const
          ).map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setTab(k)}
              className="flex-1 cursor-pointer rounded-lg py-1.5 font-medium transition-colors"
              style={{
                background: tab === k ? 'var(--bg-btn-dark)' : 'transparent',
                color: tab === k ? 'var(--ink-primary)' : 'var(--ink-muted)',
              }}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === 'cli' && (
          <div className="space-y-3.5">
            {/* Environment status card */}
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl p-3.5"
              style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
                  <span
                    className="h-2 w-2 rounded-full"
                    style={{ background: detection?.installed ? 'var(--ok)' : 'var(--warn)' }}
                  />
                  <span>
                    {detection?.installed
                      ? `已检测到 colab CLI${detection.version ? ` (${detection.version})` : ''}`
                      : '未检测到 google-colab-cli'}
                  </span>
                </div>
                <div className="flex gap-3 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  <span>uv: {detection?.uvInstalled ? '可用' : '缺失'}</span>
                  <span>ssh: {detection?.sshInstalled ? '可用' : '缺失'}</span>
                </div>
              </div>
              {!detection?.installed && (
                <button type="button" onClick={() => void copyInstallHint()} className="vf-btn-dark px-3 py-1.5 text-[11px]">
                  {copiedCmd ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>复制安装命令</span>
                </button>
              )}
            </div>

            {!detection?.installed && (
              <div
                className="rounded-lg px-3 py-2 font-mono text-[11px]"
                style={{ background: 'var(--bg-elevated)', color: 'var(--ink-secondary)' }}
              >
                uv tool install google-colab-cli && colab sessions
              </div>
            )}

            <section className="space-y-2.5 rounded-xl p-4" aria-label="已在网页申请的 GPU"
              style={{background:'var(--bg-canvas)',border:'1px solid var(--line-subtle)'}}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium" style={{color:'var(--ink-primary)'}}>已在 Colab 网页申请的 GPU</span>
                <button type="button" disabled={!detection?.installed || busyKey!==null} onClick={()=>void webAction()}
                  className="vf-btn-dark px-2.5 py-1 text-[11px]">
                  <RefreshCw className={`h-3 w-3 ${busyKey==='web-refresh'?'animate-spin':''}`} />刷新会话
                </button>
              </div>
              <p className="text-[11px] leading-relaxed" style={{color:'var(--ink-secondary)'}}>
                优先使用已连接的网页 A100。没有时打开 Colab，由你确认 GPU 并连接。首次安装约 57.7 GB，运行消耗现有额度。不会申请其他型号。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button type="button" disabled={!!busyKey || !detection?.installed || !detection?.sshInstalled}
                  title="准备独立环境、检查 H3 及 ControlNet 并接入本机"
                  className="vf-btn-primary px-3.5 py-2 text-xs" onClick={() => void startWeb()}>
                  <Play className="h-3.5 w-3.5" />
                  {busyKey === 'web-start' ? '正在准备网页 A100' : '一键启动网页 A100'}
                </button>
                {busyKey === 'web-start' ? (
                  <button type="button" className="vf-btn-ghost px-2 py-1 text-[11px]"
                    onClick={() => void window.videoflow.webA100('cancel')}>停止准备</button>
                ) : (
                  <button type="button" className="vf-btn-dark px-2 py-1 text-[11px]"
                    onClick={() => void window.videoflow.webA100('open')}>打开启动笔记本</button>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]" style={{color:'var(--ink-muted)'}}>
                <button type="button" className="vf-btn-dark px-2 py-1" onClick={()=>void navigator.clipboard.writeText(startInstalled).then(()=>setWebStatus('已复制。请在同一个网页运行时的新代码单元中粘贴并执行。')).catch(()=>setWebStatus('无法复制，请使用配套笔记本第 3 单元。'))}>复制启动代码</button>
                已安装但未运行时，在原笔记本执行。
              </div>
              {!webSessions.length && <div className="text-[11px]" style={{color:'var(--ink-muted)'}}>
                {queriedSessions?'未发现网页 GPU。请确认网页与 CLI 登录同一账号，或使用「离线批处理」。':'已在网页分配 GPU 时，点「刷新会话」获取列表。离线打包无需登录。'}
              </div>}
              {webSessions.map(s=>(
                <div key={s.name} className="flex flex-wrap items-center justify-between gap-2 rounded-lg px-3 py-2"
                  style={{background:'var(--bg-elevated)'}}>
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-2">
                      <Cpu className="h-3.5 w-3.5" style={{color:s.forwardedUrl?'var(--ok)':'var(--ink-muted)'}} />
                      <span className="font-medium">{s.gpu}</span>
                      <span className="text-[11px]">{s.forwardedUrl?'已连接':s.error?'请刷新':'已分配'}</span>
                    </div>
                    {s.forwardedUrl&&s.webComfy&&<div data-testid="web-readiness" className="space-y-1 text-[11px]" style={{color:'var(--ink-secondary)'}}>
                      <div>ComfyUI {s.webComfy.version} · 连接时运行 {s.webComfy.running} · 等待 {s.webComfy.pending}</div>
                      <div>H3 多参考 {capability[s.webComfy.reference]} · 深度与姿态 {capability[s.webComfy.control]}</div>
                      {s.webComfy.missing.some(v=>v.includes('fun_controlnet'))&&<div style={{color:'var(--warn,#be8634)'}}>需要白模控制时，请开启 INCLUDE_CONTROLNET 并运行权重下载单元。</div>}
                      {!!s.webComfy.missing.length&&<details><summary className="cursor-pointer">缺少的默认文件或节点 · {s.webComfy.missing.length}</summary>{s.webComfy.missing.map(n=><div key={n} className="break-all">{n}</div>)}</details>}
                    </div>}
                    <span className="font-mono text-[10px]" style={{color:'var(--ink-muted)'}}>{s.raw}{s.forwardedUrl ? ' · '+s.forwardedUrl:''}</span>
                  </div>
                  {s.gpu === 'A100' && !s.forwardedUrl && webSessions.filter(r => r.gpu === 'A100').length > 1 && (
                    <button type="button" disabled={!!busyKey} className="vf-btn-dark px-3 py-1 text-xs"
                      onClick={() => void startWeb(s.name)}>在此卡启动</button>
                  )}
                  <button type="button" disabled={busyKey!==null || (!s.forwardedUrl && (!detection?.sshInstalled || !!s.error))}
                    className={`${s.forwardedUrl?'vf-btn-dark':'vf-btn-primary'} px-3.5 py-1.5 text-[11px]`}
                    onClick={()=>void webAction(s)}>
                    {busyKey==='web:'+s.name ? '处理中…':s.forwardedUrl?'断开转发':'接入网页 GPU'}
                  </button>
                </div>
              ))}
              {webStatus && <p role="status" className="text-[11px] leading-relaxed" style={{color:'var(--ink-secondary)'}}>{webStatus}</p>}
            </section>

            {/* Keep fresh allocation separate from existing browser-owned compute. */}
            <details key={webSessions.length > 0 ? 'web' : 'named'} open={webSessions.length === 0}
              className="space-y-3 rounded-xl p-4"
              style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
            >
              <summary className="cursor-pointer font-medium" style={{ color: 'var(--ink-primary)' }}>
                CLI 命名会话 · 名称不存在时会申请新卡
              </summary>
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    会话名
                  </label>
                  <input value={sessionName} onChange={(e) => setSessionName(e.target.value)} className="vf-input px-2.5 py-1.5 font-mono" />
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    GPU 规格
                  </label>
                  <select value={gpu} onChange={(e) => setGpu(e.target.value as ColabGpuTier)} className="vf-select px-2.5 py-1.5">
                    {(['A100', 'L4', 'T4', 'H100', 'TPU', 'CPU'] as ColabGpuTier[]).map((g) => (
                      <option key={g} value={g}>
                        {g}
                      </option>
                    ))}
                  </select>
                </div>
                <label className="flex cursor-pointer items-center gap-2 pt-5" style={{ color: 'var(--ink-secondary)' }}>
                  <input type="checkbox" checked={highMem} onChange={(e) => setHighMem(e.target.checked)} />
                  <span>高内存</span>
                </label>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={!detection?.installed || busyKey !== null}
                  onClick={() => void startCliAndForward(true)}
                  className="vf-btn-primary px-3.5 py-1.5 text-[11px]"
                >
                  <Play className="h-3 w-3" />
                  <span>{busyKey === 'cli-fwd' ? '启动并转发中…' : '启动会话并转发 8188 端口'}</span>
                </button>
                <button
                  type="button"
                  disabled={!detection?.installed || busyKey !== null}
                  onClick={() => void startCliAndForward(false)}
                  className="vf-btn-dark px-3 py-1.5 text-[11px]"
                >
                  仅启动会话
                </button>
                {onInsertPluginNode && activeEpisodeId && (
                  <button
                    type="button"
                    onClick={() => {
                      onInsertPluginNode({ name: sessionName.trim() || 'vf-a100', gpu, highMem, mode: 'shared_comfy' });
                      onClose();
                    }}
                    className="vf-btn-outline px-3 py-1.5 text-[11px]"
                  >
                    <Cpu className="h-3 w-3" style={{ color: 'var(--accent-edge)' }} />
                    <span>插入画布插件节点</span>
                  </button>
                )}
              </div>
            </details>

            {/* Session Pool Auto-Reclaim */}
            <div
              className="space-y-3 rounded-xl p-4"
              style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                    会话池自动回收
                  </div>
                  <div className="vf-tabular mt-0.5 text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                    已发现会话 {totalSlotCount}（忙碌 {busySlotCount}）· 上限 {poolSnapshot?.maxConcurrent ?? maxConcurrentDraft} · 仅自动释放由 VideoFlow 启动的空闲会话
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busyKey !== null}
                  onClick={() => void sweepIdleSessions()}
                  className="vf-btn-dark px-2.5 py-1 text-[11px]"
                >
                  <RefreshCw className={`h-3 w-3 ${busyKey === 'pool-sweep' ? 'animate-spin' : ''}`} />
                  <span>{busyKey === 'pool-sweep' ? '回收中…' : '立即回收空闲'}</span>
                </button>
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    最大并发会话
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={maxConcurrentDraft}
                    onChange={(e) => setMaxConcurrentDraft(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
                    className="vf-input vf-tabular px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    空闲回收（分钟）
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={240}
                    value={idleTimeoutMinDraft}
                    onChange={(e) => setIdleTimeoutMinDraft(Math.max(1, Math.min(240, Number(e.target.value) || 1)))}
                    className="vf-input vf-tabular px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    disabled={busyKey !== null}
                    onClick={() => void savePoolConfig()}
                    className="vf-btn-outline h-[34px] w-full px-3 text-[11px]"
                  >
                    <Save className="h-3 w-3" />
                    <span>{busyKey === 'pool-cfg' ? '保存中…' : '保存策略'}</span>
                  </button>
                </div>
              </div>
              {poolSnapshot && poolSnapshot.slots.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-0.5">
                  {poolSnapshot.slots.map((slot) => (
                    <span
                      key={slot.name}
                      className="vf-pill vf-tabular font-mono text-[10px]"
                      style={{
                        background: 'var(--bg-elevated)',
                        color: slot.busy ? 'var(--accent-edge)' : 'var(--ink-secondary)',
                        borderColor: 'var(--line-default)',
                      }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{
                          background:
                            slot.status === 'running'
                              ? slot.busy
                                ? 'var(--accent-edge)'
                                : 'var(--ok)'
                              : slot.status === 'error'
                                ? 'var(--err)'
                                : 'var(--ink-muted)',
                        }}
                      />
                      <span>{slot.name}</span>
                      <span>{colabSessionLabel(slot.status, slot.busy)}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Active sessions list */}
            {localSessions.length > 0 && (
              <div className="space-y-2">
                <div className="px-0.5 text-[11px]" style={{ color: 'var(--ink-secondary)' }}>
                  命名会话 ({localSessions.length})
                </div>
                {localSessions.map((s) => (
                  <div
                    key={s.name}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl px-3.5 py-2.5"
                    style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
                        <span
                          className="h-2 w-2 rounded-full"
                          style={{
                            background:
                              s.status === 'running' ? 'var(--ok)' : s.status === 'error' ? 'var(--err)' : 'var(--ink-muted)',
                          }}
                        />
                        <span className="font-mono">{s.name}</span>
                        <span className="text-[11px]">{colabSessionLabel(s.status)}</span>
                        {s.gpu && <span className="vf-pill text-[9px]">{s.gpu}</span>}
                      </div>
                      {s.forwardedUrl && (
                        <div className="vf-tabular mt-0.5 font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                          {s.forwardedUrl} → :{s.remotePort ?? 8188}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busyKey === `stop:${s.name}` || s.status !== 'running'}
                      onClick={() => void stopCliSession(s.name)}
                      className="vf-btn-outline px-2.5 py-1 text-[10px]"
                    >
                      <Square className="h-2.5 w-2.5" fill="currentColor" /> 释放 GPU
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === 'pool' && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <p style={{ color: 'var(--ink-secondary)' }}>
                Pinggy / Cloudflare 隧道地址热更新兜底；在途订单不会中断。
              </p>
              <button type="button" onClick={() => void addEndpoint()} className="vf-btn-primary shrink-0 px-3 py-1.5 text-[11px]">
                <Plus className="h-3.5 w-3.5" /> 添加端点
              </button>
            </div>

            {endpoints.length === 0 ? (
              <div
                className="rounded-xl border border-dashed px-5 py-10 text-center"
                style={{ borderColor: 'var(--line-default)', color: 'var(--ink-muted)' }}
              >
                尚未配置 ComfyUI 隧道端点。
              </div>
            ) : (
              <div className="space-y-2.5">
                {endpoints.map((ep) => {
                  const key = `${comfyProvider!.providerId}:${ep.id}`;
                  const options = endpointOptions[key] ?? {};
                  const change = (patch: typeof options) => setEndpointOptions(prev => ({...prev, [key]: {...prev[key], ...patch}}));
                  const online = comfyProvider?.enabled && endpointOnline(ep, colabSessions);
                  const vram = !ep.enabled ? '已停用' : online && ep.lastProbe?.vramFreeBytes
                    ? `${(ep.lastProbe.vramFreeBytes / 1024 ** 3).toFixed(1)}G 空闲`
                    : '未探测';
                  return (
                    <div
                      key={ep.id}
                      className="space-y-2 rounded-xl p-3.5"
                      style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2 font-medium" style={{ color: 'var(--ink-primary)' }}>
                          <span
                            className="h-2 w-2 rounded-full"
                            style={{ background: online ? 'var(--ok)' : 'var(--ink-muted)' }}
                          />
                          <span>{ep.label}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="vf-tabular font-mono text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                            {vram}{online && ` · 队列 ${ep.lastProbe?.pendingCount ?? 0}`}
                          </span>
                          <button
                            type="button"
                            onClick={() => void removeEndpoint(comfyProvider!.providerId, ep.id)}
                            className="vf-btn-ghost h-6 w-6"
                            title="移除端点"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </div>
                      <details className="text-[11px] text-[var(--ink-secondary)]">
                        <summary className="cursor-pointer">认证、局域网与算力消耗</summary>
                        <div className="mt-2 grid grid-cols-3 gap-2">
                          <input aria-label="认证头名称" className="vf-input px-2 py-1.5"
                            value={options.header ?? ep.authHeaderName ?? ''} placeholder="Authorization"
                            onChange={e => change({header:e.target.value})} />
                          <input aria-label="认证密钥" type="password" autoComplete="off" className="vf-input px-2 py-1.5"
                            value={options.value ?? ''} placeholder={ep.authHeaderSecretRef ? '已保存 · 重新输入可更换' : '可选密钥'}
                            onChange={e => change({value:e.target.value})} />
                          <label className="flex items-center gap-1 whitespace-nowrap">
                            <input aria-label="每小时算力消耗" type="number" className="vf-input px-2 py-1.5" step="0.1" min="0"
                              value={options.rate ?? ep.cuPerHour} onChange={e => change({rate:Math.max(0,Number(e.target.value))})} /> CU/h
                          </label>
                        </div>
                        <label className="mt-2 flex items-center gap-2">
                          <input type="checkbox" checked={options.lan ?? ep.allowLanHttp ?? false}
                            onChange={e => change({lan:e.target.checked})} />允许通过 HTTP 连接可信局域网
                        </label>
                      </details>
                      <div className="flex gap-2">
                        <input
                          value={draftUrls[key] ?? ep.baseUrl}
                          onChange={(e) => setDraftUrls((prev) => ({ ...prev, [key]: e.target.value }))}
                          placeholder="https://xxxx.run.pinggy-free.link"
                          className="vf-input flex-1 px-2.5 py-1.5 font-mono text-[11px]"
                        />
                        <button
                          type="button"
                          disabled={busyKey === key}
                          onClick={() => void hotSwap(comfyProvider!.providerId, ep)}
                          className="vf-btn-dark shrink-0 px-3 py-1.5 text-[11px]"
                        >
                          <RefreshCw className={`h-3 w-3 ${busyKey === key ? 'animate-spin' : ''}`} />
                          <span>热更新并探测</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'batch' && (
          <div className="space-y-4">
            <div
              className="space-y-3 rounded-xl p-4"
              style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
            >
              <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                导出离线分片任务包（batch_jobs.json）
              </div>
              {choices&&choices.length>0?<div className="space-y-2">
                <p className="text-[11px] text-[var(--ink-secondary)]">只勾选本次要拍的镜头。未确认的机位镜头请先到场记核对，已有视频默认跳过。</p>
                <div className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-[var(--line-subtle)] bg-[var(--bg-surface)] p-2">
                 {choices.map((opt,i)=><label className="flex items-center gap-2 px-1 py-1.5 text-xs" key={opt.id}>
                    <input type="checkbox" checked={opt.checked} aria-label={'导出镜头 '+opt.title} disabled={!opt.enabled||busyKey==='export'}
                     onChange={e=>{const checked=e.target.checked;setBatchChoices(choices.map(n=>n===opt?{...n,checked}:n))}}/>
                    <span className="w-5 font-mono text-[var(--ink-secondary)]">{i+1}</span><span className="min-w-0 flex-1 truncate">{opt.title}</span>
                    <span className="max-w-[54%] truncate text-[11px]" title={opt.reason} style={{color:opt.enabled?'var(--ink-secondary)':'var(--warn)'}}>{opt.reason}</span>
                 </label>)}
                </div>
                {picked.some(n=>n.motion)&&<p className="text-[11px] leading-relaxed text-[var(--warn)]">
                  任务包将包含控制视频。{picked.some(n=>n.motion==='rehearsal')?'包含真人排练画面，请在配套笔记本开启 INCLUDE_REHEARSAL。':'请在配套笔记本开启 INCLUDE_CONTROLNET。'}
                </p>}
              </div>:<p className="text-xs text-[var(--ink-muted)]">{!activeEpisodeId?'请先打开一个单集':choices?'本画布暂无视频镜头':'正在核对镜头…'}</p>}
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="mb-1 block text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    分片数量
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={shards}
                    onChange={(e) => setShards(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
                    className="vf-input vf-tabular px-2.5 py-1.5 font-mono"
                  />
                </div>
                <label className="flex cursor-pointer items-center gap-2 pt-5" style={{ color: 'var(--ink-secondary)' }}>
                  <input type="checkbox" checked={autoUnassign} onChange={(e) => setAutoUnassign(e.target.checked)} />
                  <span title="需挂载 Google Drive，待所有成片校验完成后释放">备份到云盘后释放 GPU</span>
                </label>
                <label className="flex cursor-pointer items-center gap-2 pt-5" style={{ color: 'var(--ink-secondary)' }}>
                  <input type="checkbox" checked={createZip} onChange={(e) => setCreateZip(e.target.checked)} />
                  <span>打包 ZIP</span>
                </label>
              </div>
              <button
                type="button"
                disabled={busyKey === 'export'||!picked.length}
                onClick={() => void runBatchExport()}
                className="vf-btn-primary px-4 py-1.5"
              >
                <Package className="h-3.5 w-3.5" />
                <span>{busyKey === 'export' ? '导出中…' : '导出所选镜头（'+picked.length+'）'}</span>
              </button>
            </div>

            <div
              className="space-y-3 rounded-xl p-4"
              style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
            >
              <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                回填 Colab 离线渲染产物
              </div>
              <div className="flex gap-2">
                <input
                  value={batchId}
                  onChange={(e) => setBatchId(e.target.value)}
                  placeholder="输入批次 ID（例如 batch-ep01-...）"
                  className="vf-input flex-1 px-2.5 py-1.5 font-mono text-[11px]"
                />
                <button
                  type="button"
                  disabled={busyKey === 'import'}
                  onClick={() => void runBatchImport()}
                  className="vf-btn-dark shrink-0 px-3.5 py-1.5"
                >
                  <FolderInput className="h-3.5 w-3.5" />
                  <span>选择输出目录并导入</span>
                </button>
              </div>
            </div>

            {batchMsg && (
              <p
                className="rounded-lg px-3 py-2"
                style={{ background: 'var(--accent-edge-soft)', color: 'var(--ink-primary)' }}
              >
                {batchMsg}
              </p>
            )}
          </div>
        )}

        {tab === 'notebook' && (
          <div className="space-y-4">
            <div
              className="space-y-2 rounded-xl p-4 leading-relaxed"
              style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)', color: 'var(--ink-secondary)' }}
            >
              <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                配套 Colab Notebook 模板
              </div>
              <ol className="list-inside list-decimal space-y-1 text-[11px]">
                <li>导出内置模板 <code className="font-mono">colab_minimax_h3_batch.ipynb</code> 并上传至 Google Colab。</li>
                <li>在网页运行时依次执行单元 1 至 3，首尾帧任务需开启 INCLUDE_FL2VA。回到「Colab CLI」刷新会话，再点「接入网页 GPU」。</li>
                <li>离线任务需完整解压批处理包。自动释放要求挂载 Google Drive 并校验成片副本。</li>
              </ol>
              <button type="button" onClick={() => void exportNotebook()} className="vf-btn-primary mt-2 px-4 py-1.5 text-[11px]">
                <Download className="h-3.5 w-3.5" />
                <span>导出 Colab Notebook 模板</span>
              </button>
            </div>

            <div
              className="space-y-2.5 rounded-xl p-4"
              style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="font-medium" style={{ color: 'var(--ink-primary)' }}>
                    向导演 AI 暴露 colab-mcp（默认关闭）
                  </div>
                  <p className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    开启后仅在导演会话中按需挂载外部 stdio MCP，不影响主服务的 10 个核心工具预算；适合实验新开源模型与调试 OOM。
                  </p>
                </div>
                <label className="flex shrink-0 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    checked={mcpEnabled}
                    onChange={(e) => void toggleMcpSetting(e.target.checked)}
                  />
                  <span className="text-[11px]" style={{ color: mcpEnabled ? 'var(--ok)' : 'var(--ink-muted)' }}>
                    {mcpEnabled ? '已启用' : '已关闭'}
                  </span>
                </label>
              </div>
              <div
                className="rounded-lg px-3 py-2 font-mono text-[10px]"
                style={{ background: 'var(--bg-elevated)', color: 'var(--ink-muted)' }}
              >
                uvx git+https://github.com/googlecolab/colab-mcp
              </div>
            </div>
          </div>
        )}
      </div>
    </ModalShell>
  );
}

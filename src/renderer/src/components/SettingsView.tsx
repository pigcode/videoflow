import { useEffect, useState } from 'react';
import { Agents } from './settings/Agents';
import { ModelDefaults, Providers } from './settings/Models';
import './settings/settings.css';
import {
  Bot,
  Boxes,
  CheckCircle2,
  FolderOpen,
  HardDrive,
  Palette,
  Search,
  Server,
  Settings2,
  XCircle,
} from 'lucide-react';
import type { AppHealth } from '@shared/ipc';
import type {
  AgentInstanceRecord,
  FfmpegStatus,
  ProviderConfigRecord,
  ProviderKind,
} from '@shared/studio-types';
import type { ThemeMode } from '../theme';
import { ThemeToggle } from './ThemeToggle';

const CLOUD_KINDS: Array<{
  kind: ProviderKind;
  label: string;
  hint: string;
  placeholderUrl: string;
}> = [
  {
    kind: 'gemini',
    label: 'Google Gemini API',
    hint: '图像、视频与文本多模态生成',
    placeholderUrl: 'https://generativelanguage.googleapis.com',
  },
  {
    kind: 'minimax',
    label: 'MiniMax 官方 API',
    hint: '海螺视频、语音合成与配音',
    placeholderUrl: 'https://api.minimax.io',
  },
  {
    kind: 'wavespeed',
    label: 'WaveSpeed',
    hint: '高速多模态 BYOK 推理（REST v3）',
    placeholderUrl: 'https://api.wavespeed.ai/api/v3',
  },
  {
    kind: 'atlascloud',
    label: 'AtlasCloud',
    hint: '云端视频与图像模型聚合',
    placeholderUrl: 'https://api.atlascloud.ai',
  },
  {
    kind: 'fal',
    label: 'Fal',
    hint: '低延迟开源视频、图像与音频模型',
    placeholderUrl: 'https://queue.fal.run',
  },
  {
    kind: 'openai_compat',
    label: 'OpenAI-compatible（含 Ark / 本机 mlx-audio）',
    hint: '兼容 OpenAI 接口的自定义或本地服务',
    placeholderUrl: 'http://127.0.0.1:18000',
  },
];

const pages = [
  {
    key: 'defaults',
    label: '默认 Agent 与模型',
    icon: Boxes,
    words: '对话 默认 定帧 配音 视频 中文 编剧 默认模型',
  },
  {
    key: 'agents',
    label: '本机 Agent',
    icon: Bot,
    words: '新增 claude codex antigravity acp 本地 gguf cli 模型 推理强度 离线编剧',
  },
  {
    key: 'providers',
    label: '模型供应商',
    icon: Server,
    words: '连接 openai gemini 方舟 密钥 接口 服务商 API key',
  },
  { key: 'compute', label: '视频与算力', icon: HardDrive, words: 'colab gpu 隧道 comfyui' },
  { key: 'general', label: '外观与通用', icon: Palette, words: '主题 目录 默认 价格 空闲' },
  { key: 'media', label: '媒体工具', icon: Settings2, words: 'ffmpeg ffprobe 编码器' },
];
export function SettingsView({
  health,
  providers,
  ffmpegStatus,
  themeMode,
  onThemeChange,
  onOpenColabHub,
  onRefreshAll,
}: {
  health: AppHealth | null;
  providers: ProviderConfigRecord[];
  ffmpegStatus: FfmpegStatus | null;
  themeMode: ThemeMode;
  onThemeChange: (mode: ThemeMode) => void;
  onOpenColabHub: () => void;
  onRefreshAll: () => Promise<void>;
}) {
  const [instances, setInstances] = useState<AgentInstanceRecord[]>([]);
  const [defaultCuPrice, setDefaultCuPrice] = useState(13.1);
  const [idleWarnMin, setIdleWarnMin] = useState(5);
  const [page, pick] = useState(() => sessionStorage.getItem('vf.settings.open') || 'defaults');
  const [query, find] = useState('');
  useEffect(() => {
    sessionStorage.removeItem('vf.settings.open');
  }, []);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void window.videoflow
      .listAgentInstances()
      .then((list) => {
        if (!cancelled) setInstances(list);
      })
      .catch(() => {});
    void window.videoflow
      .getSetting<number>('default.cuPerHour')
      .then((v) => {
        if (!cancelled && typeof v === 'number' && v > 0) setDefaultCuPrice(v);
      })
      .catch(() => {});
    void window.videoflow
      .getSetting<number>('comfy.idleWarnMinutes')
      .then((v) => {
        if (!cancelled && typeof v === 'number' && v > 0) setIdleWarnMin(v);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  const comfyEndpoints = providers
    .filter((p) => p.kind === 'comfyui')
    .flatMap((p) => p.config.endpoints ?? []);

  const change = (id: string) => {
    pick(id);
    find('');
    setErr(null);
    setMsg(null);
  };
  const reload = async () => {
    setInstances(await window.videoflow.listAgentInstances());
    await onRefreshAll();
  };
  const pane = {
    instances,
    providers,
    reload,
    show: (text: string) => {
      setErr(null);
      setMsg(text);
    },
    fail: (err: unknown) => {
      setMsg(null);
      setErr(String(err).replace(/^.*?Error: /, ''));
    },
  };
  const visible = pages.filter((p) =>
    (p.label + ' ' + p.words).toLowerCase().includes(query.trim().toLowerCase()),
  );
  const title = pages.find((p) => p.key === page) ?? pages[0];

  const pickFfmpeg = async (which: 'ffmpeg' | 'ffprobe') => {
    const file = await window.videoflow.openFile({ title: `选择 ${which} 可执行文件` });
    if (!file) return;
    await window.videoflow.setFfmpegPaths(
      which === 'ffmpeg' ? { manualFfmpeg: file } : { manualFfprobe: file },
    );
    await onRefreshAll();
  };

  const tryManagedDownload = async () => {
    setErr(null);
    setMsg(null);
    try {
      await window.videoflow.downloadManagedFfmpeg();
      setMsg('托管 FFmpeg 下载并校验完成');
      await onRefreshAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    }
  };

  const cardStyle = {
    background: 'var(--bg-surface)',
    border: '1px solid var(--line-default)',
  } as const;

  return (
    <div className="vf-settings" data-testid="creation-settings">
      <aside className="set-nav">
        <h2>设置</h2>
        <div className="set-search">
          <Search size={14} />
          <input
            aria-label="搜索设置"
            placeholder="搜索设置"
            value={query}
            onChange={(e) => find(e.target.value)}
          />
        </div>
        {['模型与连接', '偏好与资源'].map((group, i) => {
          const records = visible.filter((v) => (i === 0) === pages.indexOf(v) < 4);
          return records.length ? (
            <div key={group}>
              <h4>{group}</h4>
              {records.map((item) => (
                <button key={item.key} aria-pressed={page === item.key} onClick={() => change(item.key)}>
                  <item.icon size={15} />
                  {item.label}
                </button>
              ))}
            </div>
          ) : null;
        })}
        {!visible.length && <p>没有匹配的设置</p>}
        <div className="set-brand">VideoFlow · {health?.version ?? ''}</div>
      </aside>
      <article className="set-pane" key={page}>
        <div className="set-page-top">
          <h2>{title.label}</h2>
          <small>
            {page === 'agents'
              ? instances.filter((v) => v.enabled).length + ' 个已启用'
              : page === 'providers'
                ? providers.filter((v) => v.enabled).length + ' 个已启用'
                : health?.secretsEncrypted
                  ? '本机密钥存储已加密'
                  : '本机设置'}
          </small>
        </div>
        {msg && (
          <div
            className="rounded-xl px-3.5 py-2"
            style={{ background: 'var(--ok-soft)', color: 'var(--ok)' }}
          >
            {msg}
          </div>
        )}
        {err && (
          <div
            className="rounded-xl px-3.5 py-2"
            style={{ background: 'var(--err-soft)', color: 'var(--err)' }}
          >
            {err}
          </div>
        )}

        {page === 'defaults' && <ModelDefaults {...pane} go={change} />}
        {page === 'agents' && <Agents {...pane} />}
        {page === 'providers' && <Providers {...pane} specs={CLOUD_KINDS} />}
        {page === 'general' && (
          <section className="space-y-2.5">
            <h3 className="px-0.5 text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
              外观与常规
            </h3>
            <div className="overflow-hidden rounded-2xl" style={cardStyle}>
              <div
                className="flex items-center justify-between gap-4 px-5 py-3.5"
                style={{ borderBottom: '1px solid var(--line-subtle)' }}
              >
                <div>
                  <div className="text-sm" style={{ color: 'var(--ink-primary)' }}>
                    界面主题
                  </div>
                  <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    中性暗色为默认，可切换亮色或跟随系统
                  </div>
                </div>
                <ThemeToggle mode={themeMode} onChange={onThemeChange} />
              </div>
              <div
                className="flex items-center justify-between gap-4 px-5 py-3.5"
                style={{ borderBottom: '1px solid var(--line-subtle)' }}
              >
                <div className="min-w-0">
                  <div className="text-sm" style={{ color: 'var(--ink-primary)' }}>
                    默认系列根目录
                  </div>
                  <div
                    className="mt-0.5 truncate font-mono text-[11px]"
                    style={{ color: 'var(--ink-muted)' }}
                  >
                    {health?.defaultSeriesRoot ?? '~/VideoFlow'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void window.videoflow.openDirectory('选择默认系列根目录').then(async (dir) => {
                      if (dir) {
                        await window.videoflow.setSetting('studio.defaultRoot', dir);
                        await onRefreshAll();
                      }
                    })
                  }
                  className="vf-btn-dark shrink-0 px-3 py-1.5"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  <span>更改目录</span>
                </button>
              </div>
              <div
                className="flex items-center justify-between gap-4 px-5 py-3.5"
                style={{ borderBottom: '1px solid var(--line-subtle)' }}
              >
                <div>
                  <div className="text-sm" style={{ color: 'var(--ink-primary)' }}>
                    Colab A100 单价 (CU/h)
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    用于估算队列与空闲提醒成本
                  </div>
                </div>
                <input
                  type="number"
                  step={0.1}
                  value={defaultCuPrice}
                  onChange={(e) => {
                    const v = Number(e.target.value) || 13.1;
                    setDefaultCuPrice(v);
                    void window.videoflow.setSetting('default.cuPerHour', v);
                  }}
                  className="vf-input vf-tabular w-24 px-2.5 py-1.5 text-right font-mono"
                />
              </div>
              <div className="flex items-center justify-between gap-4 px-5 py-3.5">
                <div>
                  <div className="text-sm" style={{ color: 'var(--ink-primary)' }}>
                    空闲看门狗阈值（分钟）
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                    隧道在线且无队列任务超过此时间发出提醒
                  </div>
                </div>
                <input
                  type="number"
                  min={1}
                  value={idleWarnMin}
                  onChange={(e) => {
                    const v = Number(e.target.value) || 5;
                    setIdleWarnMin(v);
                    void window.videoflow.setSetting('comfy.idleWarnMinutes', v);
                  }}
                  className="vf-input vf-tabular w-24 px-2.5 py-1.5 text-right font-mono"
                />
              </div>
            </div>
          </section>
        )}
        {page === 'compute' && (
          <section className="space-y-2.5">
            <h3 className="px-0.5 text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
              Google 算力中心
            </h3>
            <div
              className="flex flex-wrap items-center justify-between gap-4 rounded-2xl px-5 py-4"
              style={cardStyle}
            >
              <div>
                <div className="text-sm" style={{ color: 'var(--ink-primary)' }}>
                  Colab ComfyUI 隧道池与离线分片
                </div>
                <div className="mt-0.5 text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  当前已配置 {comfyEndpoints.length} 个端点 · 支持 SSH 端口转发、会话池回收、批量任务包与
                  Notebook 模板
                </div>
              </div>
              <button type="button" onClick={onOpenColabHub} className="vf-btn-primary px-3.5 py-1.5">
                <Server className="h-3.5 w-3.5" />
                <span>打开 Colab 算力中心</span>
              </button>
            </div>
          </section>
        )}
        {page === 'media' && (
          <section className="space-y-2.5">
            <h3 className="px-0.5 text-xs font-medium" style={{ color: 'var(--ink-secondary)' }}>
              本地媒体引擎（FFmpeg / FFprobe）
            </h3>
            <div
              className="flex flex-wrap items-center justify-between gap-4 rounded-2xl px-5 py-4"
              style={cardStyle}
            >
              <div className="min-w-0">
                <div
                  className="flex flex-wrap items-center gap-2 text-sm"
                  style={{ color: 'var(--ink-primary)' }}
                >
                  <span>状态</span>
                  <span className="vf-pill font-mono text-[10px]">{ffmpegStatus?.source ?? 'missing'}</span>
                  {ffmpegStatus?.hasLibass ? (
                    <span
                      className="inline-flex items-center gap-1 text-[11px]"
                      style={{ color: 'var(--ok)' }}
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> libass 可用
                    </span>
                  ) : (
                    <span
                      className="inline-flex items-center gap-1 text-[11px]"
                      style={{ color: 'var(--warn)' }}
                    >
                      <XCircle className="h-3.5 w-3.5" /> 无 libass（自动使用 PNG 硬字幕）
                    </span>
                  )}
                </div>
                <div className="mt-1 truncate font-mono text-[11px]" style={{ color: 'var(--ink-muted)' }}>
                  编码器：{ffmpegStatus?.preferredEncoder ?? '无'} · {ffmpegStatus?.ffmpegPath ?? '未找到'}
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => void pickFfmpeg('ffmpeg')}
                  className="vf-btn-outline px-3 py-1.5 text-[11px]"
                >
                  选择 ffmpeg
                </button>
                <button
                  type="button"
                  onClick={() => void pickFfmpeg('ffprobe')}
                  className="vf-btn-outline px-3 py-1.5 text-[11px]"
                >
                  选择 ffprobe
                </button>
                <button
                  type="button"
                  onClick={() => void tryManagedDownload()}
                  disabled={!ffmpegStatus?.managedDownloadAvailable}
                  title={ffmpegStatus?.manifestNote ?? '使用内置清单校验下载'}
                  className="vf-btn-primary px-3 py-1.5 text-[11px] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {ffmpegStatus?.managedDownloadAvailable ? '下载托管版' : '托管版暂未发布'}
                </button>
              </div>
            </div>
          </section>
        )}
      </article>
    </div>
  );
}

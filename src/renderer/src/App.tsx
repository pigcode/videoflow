import { useCallback, useEffect, useState } from 'react';
import type { AdapterInfo, AgentDetection } from '@pigcode/agent-native';
import {
  CheckCircle2,
  Cpu,
  Database,
  RefreshCw,
  Server,
  XCircle,
} from 'lucide-react';
import type { AppHealth, DbRoundtripResult } from '@shared/ipc';

type DetectMap = Record<string, { loading: boolean; result?: AgentDetection; error?: string }>;

export function App() {
  const [health, setHealth] = useState<AppHealth | null>(null);
  const [adapters, setAdapters] = useState<AdapterInfo[]>([]);
  const [detectMap, setDetectMap] = useState<DetectMap>({});
  const [roundtrip, setRoundtrip] = useState<DbRoundtripResult | null>(null);
  const [roundtripLoading, setRoundtripLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoadError(null);
    try {
      const [h, list] = await Promise.all([
        window.videoflow.getHealth(),
        window.videoflow.listAdapters(),
      ]);
      setHealth(h);
      setAdapters(list);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleDbRoundtrip = async () => {
    setRoundtripLoading(true);
    try {
      const res = await window.videoflow.runDbRoundtrip();
      setRoundtrip(res);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setRoundtripLoading(false);
    }
  };

  const handleDetect = async (adapterId: string) => {
    setDetectMap((prev) => ({ ...prev, [adapterId]: { loading: true } }));
    try {
      const result = await window.videoflow.detectAgent({ adapterId });
      setDetectMap((prev) => ({ ...prev, [adapterId]: { loading: false, result } }));
    } catch (err) {
      setDetectMap((prev) => ({
        ...prev,
        [adapterId]: {
          loading: false,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  };

  return (
    <div className="min-h-screen bg-zinc-950 text-zinc-100">
      <header className="border-b border-zinc-800 bg-zinc-900/60 px-6 py-4 backdrop-blur">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="text-lg font-semibold tracking-tight text-zinc-50">VideoFlow</h1>
              <span className="rounded-md border border-zinc-700 bg-zinc-800 px-2 py-0.5 text-xs text-zinc-300">
                Phase 0 联调骨架
              </span>
            </div>
            <p className="mt-1 text-xs text-zinc-400">
              {health
                ? `v${health.version} · ${health.platform}/${health.arch} · Electron ${health.electronVersion} · Node ${health.nodeVersion} · Worker 重启次数 ${health.workerCrashCount}`
                : '正在初始化运行状态…'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => void refresh()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-zinc-700 bg-zinc-800 px-3 py-1.5 text-xs font-medium text-zinc-200 transition hover:bg-zinc-700"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            刷新状态
          </button>
        </div>
      </header>

      <main className="mx-auto flex max-w-5xl flex-col gap-5 p-6">
        {loadError && (
          <div className="rounded-xl border border-red-900/60 bg-red-950/40 px-4 py-3 text-sm text-red-200">
            加载失败：{loadError}
          </div>
        )}

        <section className="grid gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
                <Database className="h-4 w-4 text-sky-400" />
                better-sqlite3 本地数据库
              </div>
              <button
                type="button"
                disabled={roundtripLoading}
                onClick={() => void handleDbRoundtrip()}
                className="cursor-pointer rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {roundtripLoading ? '检查中…' : '写入/读取自检'}
              </button>
            </div>
            {health ? (
              <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-zinc-400">
                <div>
                  <dt className="text-zinc-500">Schema 版本</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">v{health.db.userVersion}</dd>
                </div>
                <div>
                  <dt className="text-zinc-500">日志模式 / 外键</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">
                    {health.db.journalMode.toUpperCase()} / {health.db.foreignKeys ? 'ON' : 'OFF'}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">表数量 / 索引数</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">
                    {health.db.tableCount} / {health.db.indexCount}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">自检结果</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">
                    {roundtrip ? (roundtrip.matched ? '通过' : '不一致') : '未执行'}
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="mt-3 text-xs text-zinc-500">读取中…</p>
            )}
          </div>

          <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 p-4">
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
              <Server className="h-4 w-4 text-emerald-400" />
              本地 Streamable HTTP MCP 服务
            </div>
            {health ? (
              <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-zinc-400">
                <div>
                  <dt className="text-zinc-500">运行状态</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">
                    {health.mcp.running ? '监听中 (127.0.0.1)' : '已停止'}
                  </dd>
                </div>
                <div>
                  <dt className="text-zinc-500">监听端口</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">{health.mcp.port ?? '-'}</dd>
                </div>
                <div>
                  <dt className="text-zinc-500">工具数量预算</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">{health.mcp.toolCount} / 10</dd>
                </div>
                <div>
                  <dt className="text-zinc-500">Schema 字节预算</dt>
                  <dd className="mt-0.5 font-mono text-zinc-200">
                    {health.mcp.toolsSchemaBytes} / 8192 B
                  </dd>
                </div>
              </dl>
            ) : (
              <p className="mt-3 text-xs text-zinc-500">读取中…</p>
            )}
          </div>
        </section>

        <section className="rounded-xl border border-zinc-800 bg-zinc-900/60">
          <div className="flex items-center justify-between border-b border-zinc-800 px-4 py-3">
            <div className="flex items-center gap-2 text-sm font-medium text-zinc-100">
              <Cpu className="h-4 w-4 text-amber-400" />
              @pigcode/agent-native 适配器（utilityProcess）
            </div>
            <span className="text-xs text-zinc-400">共 {adapters.length} 个内置适配器</span>
          </div>

          <div className="divide-y divide-zinc-800/80">
            {adapters.map((adapter) => {
              const state = detectMap[adapter.id];
              const det = state?.result;
              return (
                <div
                  key={adapter.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium text-zinc-100">
                        {adapter.displayName}
                      </span>
                      <code className="rounded bg-zinc-800 px-1.5 py-0.5 text-[11px] text-zinc-300">
                        {adapter.id}
                      </code>
                    </div>
                    <p className="mt-1 text-xs text-zinc-500">
                      权限模式：{adapter.executionModes.join(' / ')}
                      {adapter.handlesImages ? ' · 支持图片附件' : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-3">
                    {state?.error && (
                      <span className="inline-flex items-center gap-1 text-xs text-red-300">
                        <XCircle className="h-3.5 w-3.5" />
                        {state.error}
                      </span>
                    )}
                    {det && (
                      <span
                        className={`inline-flex items-center gap-1 text-xs ${
                          det.available ? 'text-emerald-300' : 'text-zinc-400'
                        }`}
                      >
                        {det.available ? (
                          <CheckCircle2 className="h-3.5 w-3.5" />
                        ) : (
                          <XCircle className="h-3.5 w-3.5" />
                        )}
                        {det.available
                          ? `${det.version ?? '可用'}${det.auth?.loggedIn ? ' · 已登录' : ''}`
                          : (det.reason ?? '未安装')}
                      </span>
                    )}
                    <button
                      type="button"
                      disabled={state?.loading}
                      onClick={() => void handleDetect(adapter.id)}
                      className="cursor-pointer rounded-md border border-zinc-700 bg-zinc-800 px-2.5 py-1 text-xs text-zinc-200 transition hover:bg-zinc-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {state?.loading ? '探测中…' : '探测'}
                    </button>
                  </div>
                </div>
              );
            })}
            {adapters.length === 0 && (
              <div className="px-4 py-6 text-center text-xs text-zinc-500">
                暂无适配器数据…
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

import { useEffect, useState } from 'react';
import type { UsageBucket, UsageSummary } from '@shared/studio-types';

function BucketTable({ title, rows }: { title: string; rows: UsageBucket[] }) {
  return (
    <div
      className="overflow-hidden rounded-2xl"
      style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
    >
      <div
        className="px-4 py-3 text-xs font-medium"
        style={{ borderBottom: '1px solid var(--line-subtle)', color: 'var(--ink-secondary)' }}
      >
        {title}
      </div>
      {rows.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs" style={{ color: 'var(--ink-muted)' }}>
          暂无记录
        </div>
      ) : (
        <table className="w-full text-left text-xs">
          <thead style={{ borderBottom: '1px solid var(--line-subtle)', color: 'var(--ink-muted)' }}>
            <tr>
              <th className="px-4 py-2 font-normal">维度</th>
              <th className="px-4 py-2 text-right font-normal">次数</th>
              <th className="px-4 py-2 text-right font-normal">估算 CU</th>
              <th className="px-4 py-2 text-right font-normal">费用 (USD)</th>
              <th className="px-4 py-2 text-right font-normal">耗时</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr
                key={r.key}
                style={{
                  borderTop: i === 0 ? 'none' : '1px solid var(--line-subtle)',
                  color: 'var(--ink-primary)',
                }}
              >
                <td className="px-4 py-2.5 font-mono">{r.key}</td>
                <td className="vf-tabular px-4 py-2.5 text-right font-mono">{r.count}</td>
                <td className="vf-tabular px-4 py-2.5 text-right font-mono">{r.estimatedCu.toFixed(2)}</td>
                <td className="vf-tabular px-4 py-2.5 text-right font-mono">${r.costUsd.toFixed(3)}</td>
                <td className="vf-tabular px-4 py-2.5 text-right font-mono">{(r.durationMs / 1000).toFixed(1)}s</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function UsageView({ activeSeriesId }: { activeSeriesId: string | null }) {
  const [scope, setScope] = useState<'all' | 'series'>('all');
  const [summary, setSummary] = useState<UsageSummary | null>(null);

  useEffect(() => {
    let cancelled = false;
    void window.videoflow
      .getUsageSummary(scope === 'series' && activeSeriesId ? activeSeriesId : undefined)
      .then((res) => {
        if (!cancelled) setSummary(res);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [scope, activeSeriesId]);

  return (
    <div className="space-y-6 px-6 py-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="text-lg font-medium tracking-tight" style={{ color: 'var(--ink-primary)' }}>
            用量账本
          </h2>
          <p className="mt-1 text-xs" style={{ color: 'var(--ink-muted)' }}>
            按提供方、模态、系列与单集汇总本地生成消耗。
          </p>
        </div>
        <div
          className="flex rounded-xl p-1 text-xs"
          style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
        >
          <button
            type="button"
            onClick={() => setScope('all')}
            className="cursor-pointer rounded-lg px-3 py-1 font-medium transition-colors"
            style={{
              background: scope === 'all' ? 'var(--bg-btn-dark)' : 'transparent',
              color: scope === 'all' ? 'var(--ink-primary)' : 'var(--ink-muted)',
            }}
          >
            全部系列
          </button>
          <button
            type="button"
            disabled={!activeSeriesId}
            onClick={() => setScope('series')}
            className="cursor-pointer rounded-lg px-3 py-1 font-medium transition-colors disabled:opacity-40"
            style={{
              background: scope === 'series' ? 'var(--bg-btn-dark)' : 'transparent',
              color: scope === 'series' ? 'var(--ink-primary)' : 'var(--ink-muted)',
            }}
          >
            当前系列
          </button>
        </div>
      </div>

      {summary ? (
        <>
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div
              className="rounded-2xl p-5"
              style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
            >
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                累计任务数
              </div>
              <div className="vf-tabular mt-1.5 font-mono text-2xl font-medium" style={{ color: 'var(--ink-primary)' }}>
                {summary.totalOrders}
              </div>
            </div>
            <div
              className="rounded-2xl p-5"
              style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
            >
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                估算 CU
              </div>
              <div className="vf-tabular mt-1.5 font-mono text-2xl font-medium" style={{ color: 'var(--accent-edge)' }}>
                {summary.totalEstimatedCu.toFixed(2)}
              </div>
            </div>
            <div
              className="rounded-2xl p-5"
              style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
            >
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                估算费用 (USD)
              </div>
              <div className="vf-tabular mt-1.5 font-mono text-2xl font-medium" style={{ color: 'var(--ink-primary)' }}>
                ${summary.totalCostUsd.toFixed(3)}
              </div>
            </div>
            <div
              className="rounded-2xl p-5"
              style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)' }}
            >
              <div className="text-xs" style={{ color: 'var(--ink-muted)' }}>
                渲染耗时
              </div>
              <div className="vf-tabular mt-1.5 font-mono text-2xl font-medium" style={{ color: 'var(--ink-primary)' }}>
                {(summary.totalDurationMs / 60_000).toFixed(1)} min
              </div>
            </div>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <BucketTable title="按媒体提供方" rows={summary.byProvider} />
            <BucketTable title="按模态" rows={summary.byModality} />
            <BucketTable title="按系列" rows={summary.bySeries} />
            <BucketTable title="按单集" rows={summary.byEpisode} />
          </div>
        </>
      ) : (
        <div
          className="rounded-2xl px-6 py-12 text-center text-xs"
          style={{ background: 'var(--bg-surface)', border: '1px solid var(--line-default)', color: 'var(--ink-muted)' }}
        >
          正在加载用量统计…
        </div>
      )}
    </div>
  );
}

import { useEffect, useState } from 'react';
import { AlertTriangle, Play, RefreshCw, Square, X } from 'lucide-react';
import type {
  PoolIdleWarning,
  ProviderConfigRecord,
  QueuePausedEvent,
  VideoOrderRecord,
  VideoOrderStatus,
} from '@shared/studio-types';

function resolveComfyBaseUrl(
  order: VideoOrderRecord,
  providers: ProviderConfigRecord[],
): string | null {
  const provider = providers.find(p => p.providerId === order.providerId && p.kind === 'comfyui');
  return provider?.config.endpoints?.find(e => e.enabled && e.id === order.endpointId)?.baseUrl || null;
}

function statusTone(status: VideoOrderStatus): { bg: string; fg: string } {
  switch (status) {
    case 'Saved':
    case 'Succeeded':
      return { bg: 'var(--ok-soft)', fg: 'var(--ok)' };
    case 'Failed':
      return { bg: 'var(--err-soft)', fg: 'var(--err)' };
    case 'TimeoutUnknown':
    case 'ExpiredRuntime':
      return { bg: 'var(--warn-soft)', fg: 'var(--warn)' };
    case 'Submitted':
    case 'Polling':
      return { bg: 'var(--accent-edge-soft)', fg: 'var(--accent-edge)' };
    default:
      return { bg: 'var(--bg-chip)', fg: 'var(--ink-secondary)' };
  }
}

export function QueuePopover({
  orders,
  pausedEvents,
  idleWarnings,
  providers: providersProp,
  onClose,
  onRefreshOrders,
  onResumed,
}: {
  orders: VideoOrderRecord[];
  pausedEvents: QueuePausedEvent[];
  idleWarnings: PoolIdleWarning[];
  providers?: ProviderConfigRecord[];
  onClose: () => void;
  onRefreshOrders: () => Promise<void>;
  onResumed: (providerId: string) => void;
}) {
  const [loadedProviders, setLoadedProviders] = useState<ProviderConfigRecord[]>([]);
  const [stoppingOrderId, setStoppingOrderId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  useEffect(() => {
    if (providersProp) return;
    let cancelled = false;
    void window.videoflow
      .listProviders()
      .then((list) => {
        if (!cancelled) setLoadedProviders(list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [providersProp]);

  const providers = providersProp ?? loadedProviders;

  const reportError = (err: unknown) => setNotice({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
  const handleInterrupt = async (order: VideoOrderRecord) => {
    const unknown = order.status === 'TimeoutUnknown';
    if (unknown && !window.confirm('请先向提供方确认远端状态。解除本地阻止不会停止远端任务，再次生成可能重复扣费。确定解除？')) return;
    setStoppingOrderId(order.orderId);
    setNotice(null);
    try {
      const res = await window.videoflow.cancelOrder(order.orderId, !unknown);
      setNotice(res?.errorMessage
        ? { kind: 'err', text: res.errorMessage }
        : { kind: 'ok', text: `已取消订单 ${order.orderId.slice(-8)}` });
      await onRefreshOrders();
    } catch (err) {
      setNotice({ kind: 'err', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setStoppingOrderId(null);
    }
  };

  return (
    <div
      className="vf-float-strong absolute right-3 top-11 z-40 flex w-[356px] flex-col overflow-hidden rounded-2xl text-xs"
      style={{
        maxHeight: '65vh',
        background: 'var(--bg-popover)',
        border: '1px solid var(--line-default)',
      }}
    >
      <div
        className="flex items-center justify-between px-4 py-2.5"
        style={{ borderBottom: '1px solid var(--line-subtle)' }}
      >
        <span className="font-medium" style={{ color: 'var(--ink-primary)' }}>
          任务队列 ({orders.length})
        </span>
        <button type="button" onClick={onClose} className="vf-btn-ghost h-6 w-6" aria-label="关闭队列">
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto p-3">
        {notice && (
          <div
            className="rounded-lg px-2.5 py-1.5 text-[11px]"
            style={{
              background: notice.kind === 'ok' ? 'var(--ok-soft)' : 'var(--err-soft)',
              color: notice.kind === 'ok' ? 'var(--ok)' : 'var(--err)',
            }}
          >
            {notice.text}
          </div>
        )}

        {idleWarnings.map((w) => (
          <div
            key={`${w.providerId}:${w.endpointId}`}
            className="rounded-lg px-2.5 py-2 text-[11px]"
            style={{ background: 'var(--warn-soft)', color: 'var(--warn)' }}
          >
            <div className="flex items-center gap-1 font-medium">
              <AlertTriangle className="h-3 w-3" /> {w.endpointLabel} 已空闲 {w.idleMinutes} 分钟
            </div>
            <div className="vf-tabular mt-0.5 opacity-85">预计空耗 {w.estimatedWastedCu.toFixed(2)} CU</div>
          </div>
        ))}

        {pausedEvents.map((p) => (
          <div
            key={p.providerId}
            className="rounded-lg px-2.5 py-2 text-[11px]"
            style={{ background: 'var(--err-soft)', color: 'var(--err)' }}
          >
            <div className="font-medium">队列已熔断：{p.providerId}</div>
            <div className="mt-0.5 opacity-85">{p.lastError}</div>
            <button
              type="button"
              onClick={() => void window.videoflow.resumeProviderQueue(p.providerId).then(() => {
                onResumed(p.providerId);
                return onRefreshOrders();
              }).catch(reportError)}
              className="vf-btn-dark mt-1.5 px-2 py-0.5 text-[10px]"
            >
              <Play className="h-2.5 w-2.5" /> 恢复队列
            </button>
          </div>
        ))}

        {orders.length === 0 ? (
          <p className="py-8 text-center text-[11px]" style={{ color: 'var(--ink-muted)' }}>
            当前没有生成任务
          </p>
        ) : (
          orders.map((o) => {
            const isRunning = o.status === 'Submitted' || o.status === 'Polling';
            const comfyUrl = isRunning ? resolveComfyBaseUrl(o, providers) : null;
            const tone = statusTone(o.status);
            return (
              <div
                key={o.orderId}
                className="rounded-xl p-2.5"
                style={{ background: 'var(--bg-canvas)', border: '1px solid var(--line-subtle)' }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-[11px]" style={{ color: 'var(--ink-primary)' }}>
                    {o.orderId.slice(-8)} · {o.providerId}
                  </span>
                  <span
                    className="shrink-0 rounded-full px-2 py-0.5 text-[9px] font-medium"
                    style={{ background: tone.bg, color: tone.fg }}
                  >
                    {o.status}
                  </span>
                </div>
                {o.errorMessage && (
                  <p className="mt-1 line-clamp-2 text-[10px]" style={{ color: 'var(--err)' }}>
                    {o.errorMessage}
                  </p>
                )}
                <div className="mt-1.5 flex items-center justify-between text-[10px]" style={{ color: 'var(--ink-muted)' }}>
                  <span className="vf-tabular font-mono">{o.estimatedUsd > 0 ? `约 $${o.estimatedUsd.toFixed(2)}` : `${o.estimatedCu.toFixed(2)} CU`}</span>
                  <div className="flex items-center gap-1">
                    {comfyUrl && (
                      <button
                        type="button"
                        disabled={stoppingOrderId === o.orderId}
                        onClick={() => void handleInterrupt(o)}
                        title="中断当前 ComfyUI 推理（早停）"
                        className="vf-btn-ghost px-1.5 py-0.5 text-[10px]"
                        style={{ color: 'var(--warn)' }}
                      >
                        <Square className="h-2.5 w-2.5" fill="currentColor" />
                        <span>{stoppingOrderId === o.orderId ? '停止中…' : '早停'}</span>
                      </button>
                    )}
                    {(o.status === 'TimeoutUnknown' || o.status === 'ExpiredRuntime') && o.remoteTaskId && (
                      <button
                        type="button"
                        title="仅查询已提交的任务，不重新生成"
                        onClick={() => void window.videoflow.retryPollOrder(o.orderId).then(onRefreshOrders).catch(reportError)}
                        className="vf-btn-ghost px-1.5 py-0.5 text-[10px]"
                      >
                        <RefreshCw className="h-2.5 w-2.5" /> 续查
                      </button>
                    )}
                    {!comfyUrl && (o.status === 'Prepared' || isRunning || o.status === 'TimeoutUnknown') && (
                      <button
                        type="button"
                        disabled={stoppingOrderId === o.orderId}
                        onClick={() => void handleInterrupt(o)}
                        className="vf-btn-ghost px-1.5 py-0.5 text-[10px]"
                      >
                        {o.status === 'TimeoutUnknown' ? '解除阻止' : '取消'}
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}

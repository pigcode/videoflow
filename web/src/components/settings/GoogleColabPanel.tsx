import { useCallback, useEffect, useRef, useState } from 'react';
import RiAlertLine from 'open-design-ui/icons/alert-line';
import RiArrowDownSLine from 'open-design-ui/icons/arrow-down-s-line';
import RiArrowUpSLine from 'open-design-ui/icons/arrow-up-s-line';
import RiCheckLine from 'open-design-ui/icons/check-line';
import RiCloudLine from 'open-design-ui/icons/cloud-line';
import RiCpuLine from 'open-design-ui/icons/cpu-line';
import RiExternalLinkLine from 'open-design-ui/icons/external-link-line';
import RiLinkUnlink from 'open-design-ui/icons/link-unlink';
import RiPlayLine from 'open-design-ui/icons/play-line';
import RiPlugLine from 'open-design-ui/icons/plug-line';
import RiRefreshLine from 'open-design-ui/icons/refresh-line';
import RiStopLine from 'open-design-ui/icons/stop-line';
import { Button } from 'open-design-ui/button';
import {
  COLAB_DEFAULT_PORTS,
  type ColabDeployMirror,
  type ColabDeployPhase,
  type ColabDeployPreset,
  type ColabDeployStatus,
  type ColabExternalEngine,
  type ColabGpuTier,
  type ColabSessionInfo,
  type ColabStatusResponse,
} from '@shared/colab-types';
import {
  cancelColabDeploy,
  getColabDeployStatus,
  getColabStatus,
  startColabDeploy,
  startColabForward,
  startColabSession,
  stopColabForward,
  stopColabSession,
} from '../../api/colab';
import { getGoogleColabCopy, type GoogleColabCopy } from '../../i18n/colab';
import { useAppStore } from '../../store/useAppStore';

interface GoogleColabPanelProps {
  onConnected: () => Promise<void>;
}

const GPU_TIERS: readonly ColabGpuTier[] = ['L4', 'T4', 'A100', 'H100'];
const PRESETS: ReadonlyArray<{
  id: ColabDeployPreset;
  key: 'presetRecommended' | 'presetYzUltimate' | 'presetAllInOne' | 'presetImageDual' | 'presetFl2va' | 'presetRef2va';
}> = [
  { id: 'all-in-one', key: 'presetAllInOne' },
  { id: 'image-dual', key: 'presetImageDual' },
  { id: 'yz-ultimate', key: 'presetYzUltimate' },
  { id: 'recommended', key: 'presetRecommended' },
  { id: 'fl2va', key: 'presetFl2va' },
  { id: 'ref2va', key: 'presetRef2va' },
];
const ENGINES: ReadonlyArray<{
  id: ColabExternalEngine;
  key: 'engineComfy' | 'engineSglang' | 'engineTela';
}> = [
  { id: 'comfyui', key: 'engineComfy' },
  { id: 'sglang', key: 'engineSglang' },
  { id: 'tela', key: 'engineTela' },
];

function phaseLabel(phase: ColabDeployPhase, copy: GoogleColabCopy): string {
  switch (phase) {
    case 'probing': return copy.phaseProbing;
    case 'installing_comfy': return copy.phaseInstalling;
    case 'downloading_models': return copy.phaseDownloading;
    case 'starting_server': return copy.phaseStarting;
    case 'connecting_tunnel': return copy.phaseConnecting;
    case 'ready': return copy.phaseReady;
    case 'failed': return copy.phaseFailed;
    case 'cancelled': return copy.phaseCancelled;
    default: return '';
  }
}

export function GoogleColabPanel({ onConnected }: GoogleColabPanelProps) {
  const locale = useAppStore((s) => s.locale);
  const pushToast = useAppStore((s) => s.pushToast);
  const copy = getGoogleColabCopy(locale);

  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<ColabStatusResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [engine, setEngine] = useState<ColabExternalEngine>('comfyui');
  const [preset, setPreset] = useState<ColabDeployPreset>('yz-ultimate');
  const [mirror, setMirror] = useState<ColabDeployMirror>('default');
  const [deploy, setDeploy] = useState<ColabDeployStatus | null>(null);
  const [advancedExpanded, setAdvancedExpanded] = useState(false);
  const [sessionName, setSessionName] = useState('otv-gpu');
  const [gpu, setGpu] = useState<ColabGpuTier>('L4');
  const [highMem, setHighMem] = useState(false);
  const lastDeployPhaseRef = useRef<ColabDeployPhase>('idle');

  const loadStatus = useCallback(async (refresh = false) => {
    setLoading(true);
    setError(null);
    try {
      const next = await getColabStatus(refresh);
      setStatus(next);
      if (next.deploy) {
        setDeploy(next.deploy);
        lastDeployPhaseRef.current = next.deploy.phase;
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.failedToast);
    } finally {
      setLoading(false);
    }
  }, [copy.failedToast]);

  useEffect(() => {
    if (!expanded) return;
    void loadStatus(true);
  }, [expanded, loadStatus]);

  useEffect(() => {
    if (!expanded || !deploy?.active) return;
    const timer = window.setInterval(() => {
      void getColabDeployStatus()
        .then(async (res) => {
          const prev = lastDeployPhaseRef.current;
          lastDeployPhaseRef.current = res.deploy.phase;
          setDeploy(res.deploy);
          if (prev !== 'ready' && res.deploy.phase === 'ready') {
            pushToast(copy.deployedToast, 'success');
            await onConnected();
            await loadStatus(true);
          } else if (prev !== 'failed' && res.deploy.phase === 'failed' && res.deploy.error) {
            setError(res.deploy.error);
            pushToast(res.deploy.error, 'error');
          }
        })
        .catch(() => {
          // fail-open: Transient poll failure will retry on the next 1.5s interval.
        });
    }, 1500);
    return () => window.clearInterval(timer);
  }, [expanded, deploy?.active, copy.deployedToast, onConnected, loadStatus, pushToast]);

  const handleDeploy = async (session: ColabSessionInfo) => {
    setError(null);
    setBusyKey(`deploy:${session.name}`);
    try {
      const res = await startColabDeploy({
        name: session.name,
        preset,
        mirror,
        autoConnect: true,
        forceSsh: true,
      });
      lastDeployPhaseRef.current = res.deploy.phase;
      setDeploy(res.deploy);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.failedToast;
      setError(msg);
      pushToast(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancelDeploy = async () => {
    try {
      const res = await cancelColabDeploy();
      lastDeployPhaseRef.current = res.deploy.phase;
      setDeploy(res.deploy);
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.failedToast);
    }
  };

  const handleConnect = async (session: ColabSessionInfo) => {
    const key = `connect:${session.name}`;
    setBusyKey(key);
    setError(null);
    try {
      const res = await startColabForward({
        name: session.name,
        engine,
        remotePort: COLAB_DEFAULT_PORTS[engine],
        autoConnect: true,
      });
      if (res.connectError) {
        setError(res.connectError);
        pushToast(res.connectError, 'error');
      } else {
        pushToast(`${copy.connectedToast} (${session.name})`, 'success');
        await onConnected();
      }
      await loadStatus(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.failedToast;
      setError(msg);
      pushToast(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleDisconnect = async (name: string) => {
    const key = `disconnect:${name}`;
    setBusyKey(key);
    setError(null);
    try {
      await stopColabForward(name);
      pushToast(`${copy.disconnectedToast} (${name})`, 'info');
      await loadStatus(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.failedToast;
      setError(msg);
      pushToast(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleStopSession = async (name: string) => {
    const key = `stop:${name}`;
    setBusyKey(key);
    setError(null);
    try {
      await stopColabSession(name);
      pushToast(`${copy.stoppedToast} (${name})`, 'info');
      await loadStatus(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.failedToast;
      setError(msg);
      pushToast(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const handleAllocateAndConnect = async () => {
    const trimmed = sessionName.trim();
    if (!trimmed) return;
    setBusyKey('allocate');
    setError(null);
    try {
      await startColabSession({ name: trimmed, gpu, highMem });
      const res = await startColabForward({
        name: trimmed,
        engine,
        remotePort: COLAB_DEFAULT_PORTS[engine],
        autoConnect: true,
        gpu,
        highMem,
      });
      if (res.connectError) {
        setError(res.connectError);
        pushToast(res.connectError, 'error');
      } else {
        pushToast(`${copy.connectedToast} (${trimmed})`, 'success');
        await onConnected();
      }
      await loadStatus(true);
    } catch (err) {
      const msg = err instanceof Error ? err.message : copy.failedToast;
      setError(msg);
      pushToast(msg, 'error');
    } finally {
      setBusyKey(null);
    }
  };

  const detection = status?.detection;
  const sessions = status?.sessions ?? [];
  const rate = status?.singleSessionCuPerHour;
  const isBusy = busyKey !== null || Boolean(deploy?.active);

  return (
    <div className="otv-h3-reqs" data-testid="google-colab-panel">
      <div className="otv-h3-reqs-header">
        <span className="otv-h3-reqs-title">
          <RiCloudLine size={13} aria-hidden="true" className="otv-accent-text" />
          <span>{copy.title}</span>
          <span
            className="otv-badge"
            style={{ fontSize: 'var(--od-text-xs)', padding: '0 var(--od-space-5)' }}
          >
            {copy.badge}
          </span>
          {rate !== null && rate !== undefined && (
            <span className="otv-badge otv-badge-cyan" style={{ fontSize: 'var(--od-text-xs)' }}>
              {copy.rateLabel(rate)}
            </span>
          )}
        </span>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          data-testid="google-colab-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((prev) => !prev)}
        >
          <span>{expanded ? copy.collapseLabel : copy.expandLabel}</span>
          {expanded ? (
            <RiArrowUpSLine size={12} aria-hidden="true" />
          ) : (
            <RiArrowDownSLine size={12} aria-hidden="true" />
          )}
        </Button>
      </div>

      {expanded && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-10)' }}>
          <div className="otv-muted" style={{ fontSize: 'var(--od-text-xs)', lineHeight: 1.5 }}>
            {copy.description}
          </div>

          {/* CLI & SSH diagnostics */}
          <div className="otv-form-row" style={{ gap: 'var(--od-space-8)', flexWrap: 'wrap', alignItems: 'center' }}>
            {!detection && loading ? (
              <span className="otv-badge" data-testid="google-colab-cli-status">
                {copy.cliChecking}
              </span>
            ) : detection?.installed ? (
              <span className="otv-badge otv-badge-success" data-testid="google-colab-cli-status">
                <RiCheckLine size={11} aria-hidden="true" />
                <span>{detection.version ? `${copy.cliReady} · ${detection.version}` : copy.cliReady}</span>
              </span>
            ) : (
              <span className="otv-badge otv-badge-warning" data-testid="google-colab-cli-status">
                <RiAlertLine size={11} aria-hidden="true" />
                <span>{copy.cliMissing}</span>
              </span>
            )}
            {detection && !detection.sshInstalled && (
              <span className="otv-badge otv-badge-danger">
                <RiAlertLine size={11} aria-hidden="true" />
                <span>{copy.sshMissing}</span>
              </span>
            )}
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={loading || isBusy}
              icon={<RiRefreshLine size={12} aria-hidden="true" />}
              data-testid="google-colab-refresh-btn"
              onClick={() => void loadStatus(true)}
            >
              <span>{copy.refreshLabel}</span>
            </Button>
          </div>

          {detection && !detection.installed && (
            <div
              className="otv-muted"
              style={{
                fontSize: 'var(--od-text-xs)',
                padding: 'var(--od-space-8) var(--od-space-10)',
                borderRadius: 'var(--otv-radius-sm)',
                background: 'var(--otv-inset)',
                border: '1px solid var(--otv-border-subtle)',
              }}
            >
              <span>{copy.installLabel} </span>
              <code style={{ fontFamily: 'var(--otv-font-mono)' }}>{detection.installHint}</code>
            </div>
          )}

          {error && (
            <div
              role="alert"
              data-testid="google-colab-error"
              style={{
                fontSize: 'var(--od-text-xs)',
                color: 'var(--otv-danger)',
                padding: 'var(--od-space-8) var(--od-space-10)',
                borderRadius: 'var(--otv-radius-sm)',
                background: 'var(--otv-inset)',
                border: '1px solid var(--otv-border-subtle)',
                overflowWrap: 'anywhere',
              }}
            >
              {error}
            </div>
          )}

          {/* Web-GPU workflow guide + recommended model bundle */}
          <div
            className="otv-muted"
            style={{
              fontSize: 'var(--od-text-xs)',
              lineHeight: 1.5,
              padding: 'var(--od-space-8) var(--od-space-10)',
              borderRadius: 'var(--otv-radius-sm)',
              background: 'var(--otv-inset)',
              border: '1px solid var(--otv-border-subtle)',
            }}
          >
            {copy.webWorkflowHint}
          </div>

          <div className="otv-form-row" style={{ gap: 'var(--od-space-8)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)', flex: '1 1 260px' }}>
              <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                {copy.presetLabel}
              </span>
              <div className="otv-h3-reqs-tabs" role="tablist" aria-label={copy.presetLabel}>
                {PRESETS.map((item) => {
                  const active = preset === item.id;
                  return (
                    <Button
                      key={item.id}
                      type="button"
                      variant="plain"
                      role="tab"
                      aria-selected={active}
                      data-active={active ? 'true' : undefined}
                      data-testid={`google-colab-preset-${item.id}`}
                      className="otv-h3-reqs-tab"
                      onClick={() => setPreset(item.id)}
                    >
                      <span>{copy[item.key]}</span>
                    </Button>
                  );
                })}
              </div>
            </div>
            <label
              className="otv-muted"
              style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)', fontSize: 'var(--od-text-xs)', paddingBottom: 'var(--od-space-6)' }}
            >
              <input
                type="checkbox"
                checked={mirror === 'cn'}
                disabled={isBusy}
                data-testid="google-colab-mirror-cn"
                onChange={(e) => setMirror(e.target.checked ? 'cn' : 'default')}
              />
              <span>{copy.mirrorCnLabel}</span>
            </label>
          </div>

          {/* Engine preset selector */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)' }}>
            <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
              {copy.engineLabel}
            </span>
            <div className="otv-h3-reqs-tabs" role="tablist" aria-label={copy.engineLabel}>
              {ENGINES.map((preset) => {
                const active = engine === preset.id;
                return (
                  <Button
                    key={preset.id}
                    type="button"
                    variant="plain"
                    role="tab"
                    aria-selected={active}
                    data-active={active ? 'true' : undefined}
                    data-testid={`google-colab-engine-${preset.id}`}
                    className="otv-h3-reqs-tab"
                    onClick={() => setEngine(preset.id)}
                  >
                    <span>{copy[preset.key]}</span>
                  </Button>
                );
              })}
            </div>
          </div>

          {/* Active sessions & web runtimes */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)' }}>
            <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
              {copy.sessionsTitle}
            </span>
            {sessions.length === 0 ? (
              <div className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                {copy.noSessions}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)' }}>
                {sessions.map((session) => {
                  const connectingThis = busyKey === `connect:${session.name}`;
                  return (
                    <div
                      key={session.name}
                      data-testid={`google-colab-session-${session.name}`}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 'var(--od-space-8)',
                        padding: 'var(--od-space-8) var(--od-space-10)',
                        borderRadius: 'var(--otv-radius-sm)',
                        background: 'var(--otv-inset)',
                        border: '1px solid var(--otv-border-subtle)',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', flexWrap: 'wrap', minWidth: 0 }}>
                        <RiCpuLine size={12} aria-hidden="true" />
                        <span style={{ fontFamily: 'var(--otv-font-mono)', fontSize: 'var(--od-text-xs)' }}>
                          {session.name}
                        </span>
                        {session.gpu && (
                          <span className="otv-badge" style={{ fontSize: 'var(--od-text-xs)' }}>
                            {session.gpu}
                          </span>
                        )}
                        {session.web && (
                          <span className="otv-badge otv-badge-cyan" style={{ fontSize: 'var(--od-text-xs)' }}>
                            {copy.webBadge}
                          </span>
                        )}
                        {session.forwardedUrl && (
                          <span
                            className="otv-badge otv-badge-success"
                            style={{ fontSize: 'var(--od-text-xs)', fontFamily: 'var(--otv-font-mono)' }}
                          >
                            {copy.forwardedLabel} · {session.forwardedUrl}
                          </span>
                        )}
                      </div>

                      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', flexWrap: 'wrap' }}>
                        {engine === 'comfyui' && (
                          <Button
                            type="button"
                            variant={session.forwardedUrl ? 'secondary' : 'primary'}
                            size="sm"
                            disabled={isBusy || !detection?.installed || !detection?.sshInstalled}
                            icon={<RiPlayLine size={12} aria-hidden="true" />}
                            data-testid={`google-colab-deploy-btn-${session.name}`}
                            onClick={() => void handleDeploy(session)}
                          >
                            <span>
                              {deploy?.active && deploy.sessionName === session.name
                                ? copy.deployingBtn
                                : copy.deployAndConnectBtn}
                            </span>
                          </Button>
                        )}
                        {session.forwardedUrl ? (
                          <>
                            {engine === 'comfyui' && (
                              <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                icon={<RiExternalLinkLine size={12} aria-hidden="true" />}
                                data-testid={`google-colab-open-webui-${session.name}`}
                                onClick={() => window.open(session.forwardedUrl!, '_blank', 'noopener,noreferrer')}
                              >
                                <span>{copy.openWebUiBtn}</span>
                              </Button>
                            )}
                            <Button
                              type="button"
                              variant="secondary"
                              size="sm"
                              disabled={isBusy}
                              icon={<RiLinkUnlink size={12} aria-hidden="true" />}
                              onClick={() => void handleDisconnect(session.name)}
                            >
                              <span>{copy.disconnectBtn}</span>
                            </Button>
                          </>
                        ) : (
                          <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isBusy || !detection?.installed || !detection?.sshInstalled}
                            icon={<RiPlugLine size={12} aria-hidden="true" />}
                            onClick={() => void handleConnect(session)}
                          >
                            <span>{connectingThis ? copy.connectingBtn : copy.connectBtn}</span>
                          </Button>
                        )}
                        {!session.web && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            disabled={isBusy || !detection?.installed}
                            icon={<RiStopLine size={12} aria-hidden="true" />}
                            onClick={() => void handleStopSession(session.name)}
                          >
                            <span>{copy.stopBtn}</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Live CLI deploy progress */}
          {deploy && deploy.phase !== 'idle' && (
            <div
              data-testid="google-colab-deploy-status"
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 'var(--od-space-6)',
                padding: 'var(--od-space-8) var(--od-space-10)',
                borderRadius: 'var(--otv-radius-sm)',
                background: 'var(--otv-inset)',
                border: '1px solid var(--otv-border-subtle)',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 'var(--od-space-8)', flexWrap: 'wrap' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-6)', flexWrap: 'wrap' }}>
                  <span
                    className={`otv-badge ${deploy.phase === 'ready' ? 'otv-badge-success' : deploy.phase === 'failed' ? 'otv-badge-danger' : 'otv-badge-cyan'}`}
                  >
                    {phaseLabel(deploy.phase, copy)}
                  </span>
                  <span className="otv-muted" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {deploy.step}
                  </span>
                </div>
                {deploy.active && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    icon={<RiStopLine size={12} aria-hidden="true" />}
                    data-testid="google-colab-deploy-cancel-btn"
                    onClick={() => void handleCancelDeploy()}
                  >
                    <span>{copy.cancelDeployBtn}</span>
                  </Button>
                )}
              </div>
              {deploy.logs.length > 0 && (
                <pre
                  style={{
                    margin: 0,
                    maxHeight: 160,
                    overflowY: 'auto',
                    fontFamily: 'var(--otv-font-mono)',
                    fontSize: 'var(--od-text-xs)',
                    lineHeight: 1.45,
                    whiteSpace: 'pre-wrap',
                    overflowWrap: 'anywhere',
                    opacity: 0.88,
                  }}
                >
                  {deploy.logs.slice(-24).join('\n')}
                </pre>
              )}
            </div>
          )}

          {/* Advanced: New CLI session form (collapsed by default) */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--od-space-6)' }}>
            <div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                data-testid="google-colab-advanced-toggle"
                aria-expanded={advancedExpanded}
                onClick={() => setAdvancedExpanded((prev) => !prev)}
              >
                <span>{copy.advancedCliAllocLabel}</span>
                {advancedExpanded ? (
                  <RiArrowUpSLine size={12} aria-hidden="true" />
                ) : (
                  <RiArrowDownSLine size={12} aria-hidden="true" />
                )}
              </Button>
            </div>
            {advancedExpanded && (
              <div className="otv-form-row" style={{ gap: 'var(--od-space-8)', flexWrap: 'wrap', alignItems: 'flex-end' }}>
                <label style={{ flex: '1 1 160px', display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
                  <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {copy.sessionNameLabel}
                  </span>
                  <input
                    type="text"
                    className="otv-input"
                    value={sessionName}
                    disabled={isBusy}
                    placeholder={copy.sessionNamePlaceholder}
                    data-testid="google-colab-session-name"
                    onChange={(e) => setSessionName(e.target.value)}
                  />
                </label>
                <label style={{ flex: '0 0 110px', display: 'flex', flexDirection: 'column', gap: 'var(--od-space-4)' }}>
                  <span className="otv-subtle" style={{ fontSize: 'var(--od-text-xs)' }}>
                    {copy.gpuTierLabel}
                  </span>
                  <select
                    className="otv-input"
                    value={gpu}
                    disabled={isBusy}
                    data-testid="google-colab-gpu-tier"
                    onChange={(e) => setGpu(e.target.value as ColabGpuTier)}
                  >
                    {GPU_TIERS.map((tier) => (
                      <option key={tier} value={tier}>
                        {tier}
                      </option>
                    ))}
                  </select>
                </label>
                <label
                  className="otv-muted"
                  style={{ display: 'flex', alignItems: 'center', gap: 'var(--od-space-4)', fontSize: 'var(--od-text-xs)', paddingBottom: 'var(--od-space-8)' }}
                >
                  <input
                    type="checkbox"
                    checked={highMem}
                    disabled={isBusy}
                    data-testid="google-colab-high-mem"
                    onChange={(e) => setHighMem(e.target.checked)}
                  />
                  <span>{copy.highMemLabel}</span>
                </label>
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  disabled={isBusy || !detection?.installed || !detection?.sshInstalled || !sessionName.trim()}
                  icon={<RiPlayLine size={13} aria-hidden="true" />}
                  data-testid="google-colab-allocate-btn"
                  onClick={() => void handleAllocateAndConnect()}
                >
                  <span>{busyKey === 'allocate' ? copy.allocatingBtn : copy.allocateAndConnectBtn}</span>
                </Button>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

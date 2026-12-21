import type { Context, Hono } from 'hono';
import type {
  ColabDeployInput,
  ColabDeployMirror,
  ColabDeployPreset,
  ColabExternalEngine,
  ColabForwardStartInput,
  ColabGpuTier,
  ColabStartSessionInput,
  ColabStatusResponse,
} from '../../shared/colab-types.ts';
import { connectLocalH3Provider, type ConnectLocalH3Input } from '../providers/h3-connect.ts';
import {
  cancelLocalH3,
  getLocalH3LaunchStatus,
  startLocalH3,
  stopLocalH3,
} from '../providers/h3-install.ts';
import { runLocalH3Doctor } from '../providers/local-video.ts';
import type { ProviderService } from '../providers/store.ts';
import type { ColabCliRunner } from './colab-runner.ts';

const VALID_GPUS = new Set<ColabGpuTier>(['T4', 'L4', 'A100', 'H100', 'TPU', 'CPU']);
const VALID_ENGINES = new Set<ColabExternalEngine>(['comfyui', 'sglang', 'tela']);

export interface LocalComputeRouteDeps {
  api: Hono;
  runner: ColabCliRunner;
  providers: ProviderService;
  repoRoot: string;
  initialPolicy: Promise<void> | undefined;
  h3Enabled: () => boolean;
  unavailable: (c: Context) => Response;
}

async function parseJsonObject<T extends object>(c: Context): Promise<Partial<T>> {
  try {
    const raw = await c.req.text();
    return raw.trim() ? (JSON.parse(raw) as Partial<T>) : {};
  } catch {
    // fail-open: Treat empty or malformed JSON body as {} so route field validation returns 400.
    return {};
  }
}

export function registerLocalComputeRoutes(deps: LocalComputeRouteDeps): void {
  const { api, runner, providers, repoRoot, initialPolicy, h3Enabled, unavailable } = deps;

  // ==================== LOCAL MINIMAX H3 ====================

  api.get('/local-h3/status', async (c) => {
    const refresh = c.req.query('refresh') === 'true';
    const report = await runLocalH3Doctor(repoRoot, { refresh });
    return c.json(report);
  });

  api.post('/local-h3/connect', async (c) => {
    await initialPolicy;
    if (!h3Enabled()) return unavailable(c);
    const body = await parseJsonObject<ConnectLocalH3Input>(c);
    const outcome = await connectLocalH3Provider(providers, repoRoot, body, h3Enabled);
    if (!outcome.ok) return outcome.unavailable ? unavailable(c) : c.json({ error: outcome.error }, outcome.status);
    return c.json({ provider: outcome.provider, report: outcome.report });
  });

  api.post('/local-h3/start', async (c) => {
    await initialPolicy;
    if (!h3Enabled()) return unavailable(c);
    try {
      const raw = await c.req.text();
      return c.json(startLocalH3(providers, raw.trim() ? JSON.parse(raw) : {}));
    } catch {
      return c.json({ error: 'Cannot start H3 setup. Check installation options and directory access.' }, 400);
    }
  });

  api.post('/local-h3/stop', async (c) => c.json({ stopped: await stopLocalH3(providers) }));
  api.post('/local-h3/cancel', (c) => c.json({ cancelled: cancelLocalH3(providers) }));

  api.get('/local-h3/logs', async (c) => {
    const status = getLocalH3LaunchStatus(providers);
    return c.json(status);
  });

  // ==================== GOOGLE COLAB GPU ====================

  api.get('/colab/status', async (c) => {
    const refresh = c.req.query('refresh') === 'true';
    const detection = await runner.detect();
    if (!detection.installed) {
      const payload: ColabStatusResponse = {
        detection,
        sessions: [],
        singleSessionCuPerHour: null,
        deploy: runner.getDeployStatus(),
      };
      return c.json(payload);
    }
    const [sessions, singleSessionCuPerHour] = refresh
      ? await Promise.all([runner.listSessions(), runner.singleSessionRate()])
      : await Promise.all([runner.listSessions(), Promise.resolve(null)]);
    const payload: ColabStatusResponse = {
      detection,
      sessions,
      singleSessionCuPerHour,
      deploy: runner.getDeployStatus(),
    };
    return c.json(payload);
  });

  api.post('/colab/sessions/start', async (c) => {
    const body = await parseJsonObject<ColabStartSessionInput>(c);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const gpu: ColabGpuTier = body.gpu && VALID_GPUS.has(body.gpu) ? body.gpu : 'L4';
    try {
      const session = await runner.startSession({
        name,
        gpu,
        highMem: Boolean(body.highMem),
      });
      return c.json({ session });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/colab/sessions/stop', async (c) => {
    const body = await parseJsonObject<{ name?: string }>(c);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    try {
      const session = await runner.stopSession(name);
      return c.json({ session });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/colab/forward/start', async (c) => {
    const body = await parseJsonObject<ColabForwardStartInput>(c);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const engine: ColabExternalEngine =
      body.engine && VALID_ENGINES.has(body.engine) ? body.engine : 'comfyui';
    const gpu: ColabGpuTier | undefined =
      body.gpu && VALID_GPUS.has(body.gpu) ? body.gpu : undefined;
    try {
      const session = await runner.startPortForward({
        name,
        engine,
        ...(typeof body.remotePort === 'number' ? { remotePort: body.remotePort } : {}),
        ...(typeof body.localPort === 'number' ? { localPort: body.localPort } : {}),
        ensureSession: Boolean(body.ensureSession),
        ...(gpu ? { gpu } : {}),
        highMem: Boolean(body.highMem),
        verifyEndpoint: true,
        forceSsh: body.forceSsh !== false,
      });

      if (body.autoConnect === false || !session.forwardedUrl) {
        return c.json({ session });
      }

      await initialPolicy;
      if (!h3Enabled()) return unavailable(c);
      const outcome = await connectLocalH3Provider(
        providers,
        repoRoot,
        {
          baseUrl: session.forwardedUrl,
          engine,
          verify: true,
        },
        h3Enabled,
      );
      if (!outcome.ok) {
        return c.json({
          session,
          connectError: outcome.unavailable ? 'Temporarily disabled' : outcome.error,
        });
      }
      return c.json({
        session,
        provider: outcome.provider,
        report: outcome.report,
      });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.post('/colab/forward/stop', async (c) => {
    const body = await parseJsonObject<{ name?: string }>(c);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    try {
      const session = await runner.stopPortForward(name);
      return c.json({ session });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  api.get('/colab/deploy/status', (c) => c.json({ deploy: runner.getDeployStatus() }));

  api.post('/colab/deploy', async (c) => {
    const body = await parseJsonObject<ColabDeployInput>(c);
    const preset: ColabDeployPreset =
      body.preset === 'recommended' ||
      body.preset === 'fl2va' ||
      body.preset === 'ref2va' ||
      body.preset === 'yz-ultimate' ||
      body.preset === 'image-dual' ||
      body.preset === 'all-in-one'
        ? body.preset
        : 'yz-ultimate';
    const mirror: ColabDeployMirror = body.mirror === 'cn' ? 'cn' : 'default';
    const deploy = await runner.deploy.startDeploy(
      {
        ...(typeof body.name === 'string' && body.name.trim() ? { name: body.name.trim() } : {}),
        preset,
        mirror,
        autoConnect: body.autoConnect !== false,
        forceSsh: body.forceSsh !== false,
      },
      {
        connectProvider: async (forwardedUrl) => {
          await initialPolicy;
          if (!h3Enabled()) return { ok: false, error: 'Temporarily disabled' };
          const outcome = await connectLocalH3Provider(
            providers,
            repoRoot,
            {
              baseUrl: forwardedUrl,
              engine: 'comfyui',
              verify: true,
              ...(preset === 'yz-ultimate' || preset === 'all-in-one'
                ? { defaultVideoModel: 'local/minimax-h3-hybrid' }
                : {}),
              ...(preset === 'image-dual' || preset === 'all-in-one'
                ? { defaultImageModel: 'local/qwen-image-2.1' }
                : {}),
            },
            h3Enabled,
          );
          if (!outcome.ok) {
            return { ok: false, error: outcome.unavailable ? 'Temporarily disabled' : outcome.error };
          }
          return { ok: true };
        },
      },
    );
    return c.json({ deploy }, deploy.active ? 202 : 200);
  });

  api.post('/colab/deploy/cancel', (c) => c.json({ deploy: runner.deploy.cancelDeploy() }));
}

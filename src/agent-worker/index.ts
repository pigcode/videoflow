import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import type {
  AgentEvent,
  AgentRuntime as AgentRuntimeType,
  AgentSession as AgentSessionType,
  InteractionRequestEnvelope,
} from '@pigcode/agent-native';
import type {
  GenericWorkerError,
  SerializedAgentError,
  WorkerMessageToMain,
  WorkerRequest,
} from '../shared/worker-protocol';

export interface AgentNativeModule {
  AgentRuntime: typeof AgentRuntimeType;
  PigcodeAgentError: new (...args: never[]) => Error & {
    code: SerializedAgentError['code'];
    retryable: boolean;
    sessionNotFound: boolean;
    nativeSessionId: string | null;
    protocolCode: number | null;
  };
  toPigcodeAgentError(err: unknown): unknown;
  captureLoginShellPath(): Promise<string | null>;
}

export interface WorkerPort {
  postMessage(message: WorkerMessageToMain): void;
  on(event: 'message', listener: (event: { data: unknown }) => void): void;
}

function serializeError(
  nativeMod: AgentNativeModule,
  err: unknown,
): SerializedAgentError | GenericWorkerError {
  const mapped = nativeMod.toPigcodeAgentError(err);
  if (mapped instanceof nativeMod.PigcodeAgentError) {
    return {
      code: mapped.code,
      message: mapped.message,
      retryable: mapped.retryable,
      sessionNotFound: mapped.sessionNotFound,
      nativeSessionId: mapped.nativeSessionId,
      protocolCode: mapped.protocolCode,
    };
  }
  if (mapped instanceof Error) {
    const withCode = mapped as Error & { code?: unknown };
    return {
      message: mapped.message,
      ...(typeof withCode.code === 'string' ? { code: withCode.code } : {}),
    };
  }
  return { message: String(err) };
}

export function attachAgentWorker(port: WorkerPort, nativeMod: AgentNativeModule): void {
  let runtime: AgentRuntimeType | null = null;
  let capturedShellPath: string | null = null;
  const sessions = new Map<string, AgentSessionType>();

  const requireRuntime = (): AgentRuntimeType => {
    if (!runtime) {
      throw new Error('AgentRuntime has not been initialized');
    }
    return runtime;
  };

  const requireSession = (sessionId: string): AgentSessionType => {
    const session = sessions.get(sessionId);
    if (!session) {
      throw new Error(`AgentSession not found: ${sessionId}`);
    }
    return session;
  };

  const handleRequest = async (req: WorkerRequest): Promise<unknown> => {
    switch (req.method) {
      case 'init': {
        if (runtime) {
          return { initialized: true, shellPath: capturedShellPath };
        }
        const shellPath =
          req.params.shellPath !== undefined
            ? req.params.shellPath
            : ((await nativeMod.captureLoginShellPath()) ?? undefined);
        capturedShellPath = shellPath ?? null;
        runtime = new nativeMod.AgentRuntime({
          profileDir: req.params.profileDir,
          shellPath,
          sweepOrphansOnStart: req.params.sweepOrphansOnStart ?? true,
          orphanSweepGraceMs: req.params.orphanSweepGraceMs,
        });
        return { initialized: true, shellPath: capturedShellPath };
      }
      case 'listAdapters':
        return requireRuntime().listAdapters();
      case 'detect':
        return JSON.parse(
          await requireRuntime().detect(req.params.adapterId, JSON.stringify(req.params.config)),
        );
      case 'listModels':
        return JSON.parse(
          await requireRuntime().listModels(
            req.params.adapterId,
            JSON.stringify(req.params.config),
            req.params.passive,
          ),
        );
      case 'listCommands':
        return JSON.parse(
          await requireRuntime().listCommands(
            req.params.adapterId,
            JSON.stringify(req.params.config),
          ),
        );
      case 'createSession': {
        const session = await requireRuntime().createSession(
          req.params.adapterId,
          JSON.stringify(req.params.input),
          (requestJson) => {
            const envelope = JSON.parse(requestJson) as InteractionRequestEnvelope;
            port.postMessage({ type: 'interaction', envelope });
          },
        );
        sessions.set(session.sessionId, session);
        return {
          sessionId: session.sessionId,
          adapterId: session.adapterId,
          nativeSessionId: session.nativeSessionId,
          liveOnly: session.liveOnly,
        };
      }
      case 'send': {
        const session = requireSession(req.params.sessionId);
        const runId = req.params.input.runId ?? randomUUID();
        const payload = { ...req.params.input, runId };
        const raw = await session.send(JSON.stringify(payload), (eventJson) => {
          const event = JSON.parse(eventJson) as AgentEvent;
          port.postMessage({ type: 'event', sessionId: session.sessionId, runId, event });
        });
        return JSON.parse(raw);
      }
      case 'interrupt': {
        await requireSession(req.params.sessionId).interrupt(req.params.runId);
        return null;
      }
      case 'steer':
        return requireSession(req.params.sessionId).steer(JSON.stringify(req.params.input));
      case 'compact': {
        const session = requireSession(req.params.sessionId);
        const runId = req.params.input.runId ?? randomUUID();
        const payload = { ...req.params.input, runId };
        const raw = await session.compact(JSON.stringify(payload), (eventJson) => {
          const event = JSON.parse(eventJson) as AgentEvent;
          port.postMessage({ type: 'event', sessionId: session.sessionId, runId, event });
        });
        return JSON.parse(raw);
      }
      case 'dispose': {
        const session = sessions.get(req.params.sessionId);
        if (session) {
          sessions.delete(req.params.sessionId);
          await session.dispose();
        }
        return null;
      }
      case 'resolveInteraction':
        return requireRuntime().resolveInteraction(
          req.params.requestId,
          JSON.stringify(req.params.response),
        );
      case 'shutdown': {
        const active = runtime;
        runtime = null;
        sessions.clear();
        if (active) {
          await active.shutdown(req.params.graceMs);
        }
        return null;
      }
    }
  };

  port.on('message', (event) => {
    const req = event.data as WorkerRequest;
    void handleRequest(req).then(
      (result) => {
        port.postMessage({ type: 'response', id: req.id, ok: true, result });
      },
      (err) => {
        port.postMessage({
          type: 'response',
          id: req.id,
          ok: false,
          error: serializeError(nativeMod, err),
        });
      },
    );
  });
}

const parentPort = (process as NodeJS.Process & { parentPort?: WorkerPort }).parentPort;
if (parentPort) {
  const require = createRequire(import.meta.url);
  const nativeMod = require('@pigcode/agent-native') as AgentNativeModule;
  attachAgentWorker(parentPort, nativeMod);
}

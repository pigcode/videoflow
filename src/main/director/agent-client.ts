import { randomUUID } from 'node:crypto';
import { utilityProcess } from 'electron';
import type {
  AdapterInfo,
  AgentDetection,
  AgentErrorCode,
  AgentEvent,
  AgentModelOption,
  AgentSlashCommand,
  ApprovalResolution,
  CompactTurnInput,
  CreateSessionInput,
  InteractionRequestEnvelope,
  LaunchConfigInput,
  QuestionResolution,
  SendTurnInput,
  SteerTurnInput,
  TurnOutcome,
} from '@pigcode/agent-native';
import type {
  GenericWorkerError,
  SerializedAgentError,
  SessionSummary,
  WorkerMessageToMain,
  WorkerMethod,
  WorkerMethodMap,
  WorkerRequest,
} from '@shared/worker-protocol';

export class AgentBridgeError extends Error {
  readonly code: AgentErrorCode | string;
  readonly retryable: boolean;
  readonly sessionNotFound: boolean;
  readonly nativeSessionId: string | null;
  readonly protocolCode: number | null;

  constructor(payload: SerializedAgentError | GenericWorkerError) {
    super(payload.message);
    this.name = 'AgentBridgeError';
    if ('sessionNotFound' in payload) {
      this.code = payload.code;
      this.retryable = payload.retryable;
      this.sessionNotFound = payload.sessionNotFound;
      this.nativeSessionId = payload.nativeSessionId;
      this.protocolCode = payload.protocolCode;
    } else {
      this.code = payload.code ?? 'internal';
      this.retryable = false;
      this.sessionNotFound = false;
      this.nativeSessionId = null;
      this.protocolCode = null;
    }
  }
}

export interface WorkerHandle {
  postMessage(message: WorkerRequest): void;
  onMessage(listener: (message: WorkerMessageToMain) => void): void;
  onExit(listener: (code: number) => void): void;
  kill(): boolean;
}

export type WorkerFactory = (workerPath: string) => WorkerHandle;

function defaultWorkerFactory(workerPath: string): WorkerHandle {
  const child = utilityProcess.fork(workerPath, [], {
    serviceName: 'videoflow-agent-worker',
    stdio: 'inherit',
  });
  return {
    postMessage: (message) => child.postMessage(message),
    onMessage: (listener) => {
      child.on('message', (data) => listener(data as WorkerMessageToMain));
    },
    onExit: (listener) => {
      child.on('exit', (code) => listener(code));
    },
    kill: () => child.kill(),
  };
}

interface PendingCall {
  resolve: (value: unknown) => void;
  reject: (err: unknown) => void;
}

export class AgentWorkerClient {
  private readonly workerPath: string;
  private readonly workerFactory: WorkerFactory;
  private worker: WorkerHandle | null = null;
  private profileDir: string | null = null;
  private startingPromise: Promise<void> | null = null;
  private shuttingDown = false;
  private readonly pending = new Map<string, PendingCall>();
  private readonly eventListeners = new Map<string, (event: AgentEvent) => void>();
  private readonly interactionListeners = new Map<
    string,
    (envelope: InteractionRequestEnvelope) => void
  >();
  private _crashCount = 0;

  constructor(workerPath: string, workerFactory: WorkerFactory = defaultWorkerFactory) {
    this.workerPath = workerPath;
    this.workerFactory = workerFactory;
  }

  get crashCount(): number {
    return this._crashCount;
  }

  async start(profileDir: string): Promise<void> {
    this.profileDir = profileDir;
    this.shuttingDown = false;
    await this.ensureStarted();
  }

  private async ensureStarted(): Promise<void> {
    if (this.worker) {
      return;
    }
    if (!this.profileDir) {
      throw new Error('AgentWorkerClient profileDir has not been configured');
    }
    if (this.startingPromise) {
      await this.startingPromise;
      return;
    }
    const profileDir = this.profileDir;
    this.startingPromise = (async () => {
      const handle = this.workerFactory(this.workerPath);
      this.worker = handle;
      handle.onMessage((msg) => this.handleWorkerMessage(msg));
      handle.onExit((code) => this.handleWorkerExit(handle, code));
      await this.sendRaw('init', {
        profileDir,
        sweepOrphansOnStart: true,
      });
    })();
    try {
      await this.startingPromise;
    } catch (err) {
      const active = this.worker as WorkerHandle | null;
      this.worker = null;
      if (active) {
        active.kill();
      }
      throw err;
    } finally {
      this.startingPromise = null;
    }
  }

  private handleWorkerMessage(msg: WorkerMessageToMain): void {
    switch (msg.type) {
      case 'response': {
        const entry = this.pending.get(msg.id);
        if (!entry) {
          return;
        }
        this.pending.delete(msg.id);
        if (msg.ok) {
          entry.resolve(msg.result);
        } else {
          entry.reject(new AgentBridgeError(msg.error));
        }
        return;
      }
      case 'event': {
        const listener = this.eventListeners.get(`${msg.sessionId}:${msg.runId}`);
        listener?.(msg.event);
        return;
      }
      case 'interaction': {
        const listener = this.interactionListeners.get(msg.envelope.sessionId);
        listener?.(msg.envelope);
        return;
      }
    }
  }

  private handleWorkerExit(exited: WorkerHandle, code: number): void {
    if (this.worker !== exited) {
      return;
    }
    this.worker = null;
    if (!this.shuttingDown) {
      this._crashCount += 1;
    }
    const err = new AgentBridgeError({
      code: 'process',
      message: `agent-worker exited unexpectedly (code=${code})`,
      retryable: true,
      sessionNotFound: false,
      nativeSessionId: null,
      protocolCode: null,
    });
    for (const entry of this.pending.values()) {
      entry.reject(err);
    }
    this.pending.clear();
    this.eventListeners.clear();
    this.interactionListeners.clear();
  }

  private sendRaw<M extends WorkerMethod>(
    method: M,
    params: WorkerMethodMap[M]['params'],
  ): Promise<WorkerMethodMap[M]['result']> {
    const worker = this.worker;
    if (!worker) {
      return Promise.reject(
        new AgentBridgeError({
          code: 'process',
          message: 'agent-worker is not running',
          retryable: true,
          sessionNotFound: false,
          nativeSessionId: null,
          protocolCode: null,
        }),
      );
    }
    const id = randomUUID();
    return new Promise<WorkerMethodMap[M]['result']>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      worker.postMessage({ id, method, params } as WorkerRequest);
    });
  }

  async listAdapters(): Promise<AdapterInfo[]> {
    await this.ensureStarted();
    return this.sendRaw('listAdapters', {});
  }

  async detect(adapterId: string, config: LaunchConfigInput = {}): Promise<AgentDetection> {
    await this.ensureStarted();
    return this.sendRaw('detect', { adapterId, config });
  }

  async listModels(
    adapterId: string,
    config: LaunchConfigInput = {},
    passive?: boolean,
  ): Promise<AgentModelOption[]> {
    await this.ensureStarted();
    return this.sendRaw('listModels', { adapterId, config, passive });
  }

  async listCommands(
    adapterId: string,
    config: LaunchConfigInput = {},
  ): Promise<AgentSlashCommand[]> {
    await this.ensureStarted();
    return this.sendRaw('listCommands', { adapterId, config });
  }

  async createSession(
    adapterId: string,
    input: CreateSessionInput,
    onInteraction: (envelope: InteractionRequestEnvelope) => void,
  ): Promise<SessionSummary> {
    await this.ensureStarted();
    const summary = await this.sendRaw('createSession', { adapterId, input });
    this.interactionListeners.set(summary.sessionId, onInteraction);
    return summary;
  }

  async send(
    sessionId: string,
    input: SendTurnInput,
    onEvent: (event: AgentEvent) => void,
  ): Promise<TurnOutcome> {
    await this.ensureStarted();
    const runId = input.runId ?? randomUUID();
    const key = `${sessionId}:${runId}`;
    this.eventListeners.set(key, onEvent);
    try {
      return await this.sendRaw('send', { sessionId, input: { ...input, runId } });
    } finally {
      this.eventListeners.delete(key);
    }
  }

  async interrupt(sessionId: string, runId: string): Promise<void> {
    await this.ensureStarted();
    await this.sendRaw('interrupt', { sessionId, runId });
  }

  async steer(sessionId: string, input: SteerTurnInput): Promise<boolean> {
    await this.ensureStarted();
    return this.sendRaw('steer', { sessionId, input });
  }

  async compact(
    sessionId: string,
    input: CompactTurnInput,
    onEvent: (event: AgentEvent) => void,
  ): Promise<TurnOutcome> {
    await this.ensureStarted();
    const runId = input.runId ?? randomUUID();
    const key = `${sessionId}:${runId}`;
    this.eventListeners.set(key, onEvent);
    try {
      return await this.sendRaw('compact', { sessionId, input: { ...input, runId } });
    } finally {
      this.eventListeners.delete(key);
    }
  }

  async dispose(sessionId: string): Promise<void> {
    this.interactionListeners.delete(sessionId);
    if (!this.worker) {
      return;
    }
    await this.sendRaw('dispose', { sessionId });
  }

  async resolveInteraction(
    requestId: string,
    response: ApprovalResolution | QuestionResolution,
  ): Promise<boolean> {
    await this.ensureStarted();
    return this.sendRaw('resolveInteraction', { requestId, response });
  }

  async shutdown(graceMs = 1500): Promise<void> {
    this.shuttingDown = true;
    const active = this.worker;
    if (!active) {
      return;
    }
    try {
      await this.sendRaw('shutdown', { graceMs });
    } finally {
      if (this.worker === active) {
        this.worker = null;
        active.kill();
      }
      this.pending.clear();
      this.eventListeners.clear();
      this.interactionListeners.clear();
    }
  }

  killForTest(): boolean {
    if (!this.worker) {
      return false;
    }
    return this.worker.kill();
  }
}

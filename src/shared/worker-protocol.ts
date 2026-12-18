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

export interface SerializedAgentError {
  code: AgentErrorCode;
  message: string;
  retryable: boolean;
  sessionNotFound: boolean;
  nativeSessionId: string | null;
  protocolCode: number | null;
}

export interface GenericWorkerError {
  message: string;
  code?: string;
}

export interface SessionSummary {
  sessionId: string;
  adapterId: string;
  nativeSessionId: string | null;
  liveOnly: boolean;
}

export interface WorkerInitParams {
  profileDir: string;
  shellPath?: string;
  sweepOrphansOnStart?: boolean;
  orphanSweepGraceMs?: number;
}

export interface WorkerMethodMap {
  init: { params: WorkerInitParams; result: { initialized: true; shellPath: string | null } };
  listAdapters: { params: Record<string, never>; result: AdapterInfo[] };
  detect: { params: { adapterId: string; config: LaunchConfigInput }; result: AgentDetection };
  listModels: {
    params: { adapterId: string; config: LaunchConfigInput; passive?: boolean };
    result: AgentModelOption[];
  };
  listCommands: {
    params: { adapterId: string; config: LaunchConfigInput };
    result: AgentSlashCommand[];
  };
  createSession: {
    params: { adapterId: string; input: CreateSessionInput };
    result: SessionSummary;
  };
  send: { params: { sessionId: string; input: SendTurnInput }; result: TurnOutcome };
  interrupt: { params: { sessionId: string; runId: string }; result: null };
  steer: { params: { sessionId: string; input: SteerTurnInput }; result: boolean };
  compact: { params: { sessionId: string; input: CompactTurnInput }; result: TurnOutcome };
  dispose: { params: { sessionId: string }; result: null };
  resolveInteraction: {
    params: { requestId: string; response: ApprovalResolution | QuestionResolution };
    result: boolean;
  };
  shutdown: { params: { graceMs?: number }; result: null };
}

export type WorkerMethod = keyof WorkerMethodMap;

export type WorkerRequest = {
  [M in WorkerMethod]: {
    id: string;
    method: M;
    params: WorkerMethodMap[M]['params'];
  };
}[WorkerMethod];

export type WorkerMessageToMain =
  | { type: 'response'; id: string; ok: true; result: unknown }
  | { type: 'response'; id: string; ok: false; error: SerializedAgentError | GenericWorkerError }
  | { type: 'event'; sessionId: string; runId: string; event: AgentEvent }
  | { type: 'interaction'; envelope: InteractionRequestEnvelope };

import type {
  AdapterInfo,
  AgentDetection,
  ApprovalResolution,
  InteractionRequestEnvelope,
  LaunchConfigInput,
  QuestionResolution,
} from '@pigcode/agent-native';

export const IPC = {
  appHealth: 'app:health',
  dbRoundtrip: 'db:roundtrip',
  agentListAdapters: 'agent:listAdapters',
  agentDetect: 'agent:detect',
  mcpStatus: 'mcp:status',
  agentInteraction: 'agent:interaction',
  agentResolveInteraction: 'agent:resolveInteraction',
} as const;

export interface DbStatus {
  path: string;
  userVersion: number;
  journalMode: string;
  foreignKeys: boolean;
  tableCount: number;
  tables: string[];
  indexCount: number;
  indexes: string[];
}

export interface DbRoundtripResult {
  key: string;
  value: { checkedAt: string; nonce: string };
  matched: boolean;
}

export interface McpStatus {
  running: boolean;
  port: number | null;
  toolCount: number;
  toolsSchemaBytes: number;
  activeRunCount: number;
}

export interface AppHealth {
  version: string;
  platform: string;
  arch: string;
  electronVersion: string;
  nodeVersion: string;
  userDataDir: string;
  db: DbStatus;
  mcp: McpStatus;
  workerCrashCount: number;
}

export interface DetectAgentRequest {
  adapterId: string;
  config?: LaunchConfigInput;
}

export interface ResolveInteractionRequest {
  requestId: string;
  response: ApprovalResolution | QuestionResolution;
}

export interface VideoflowApi {
  getHealth(): Promise<AppHealth>;
  runDbRoundtrip(): Promise<DbRoundtripResult>;
  listAdapters(): Promise<AdapterInfo[]>;
  detectAgent(req: DetectAgentRequest): Promise<AgentDetection>;
  getMcpStatus(): Promise<McpStatus>;
  resolveInteraction(req: ResolveInteractionRequest): Promise<boolean>;
  onInteraction(listener: (envelope: InteractionRequestEnvelope) => void): () => void;
}

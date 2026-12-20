import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { CompiledMcpServer } from '@pigcode/agent-native';
import type { DbStatus, McpStatus } from '@shared/ipc';

export const MAX_MCP_TOOLS = 10;
export const MAX_MCP_TOOLS_BYTES = 8192;
export const STUDIO_MCP_SERVER_ID = 'videoflow:studio';
export const STUDIO_MCP_SERVER_NAME = 'videoflow-studio';
export const MCP_PROTOCOL_VERSION = '2025-03-26';

const MAX_REQUEST_BODY_BYTES = 1024 * 1024;
const MCP_PATH_PATTERN = /^\/mcp\/([^/]+)$/;

export interface TurnBinding {
  runId?: string;
  seriesId: string;
  episodeId: string;
  canvasId: string;
  selectedNodeIds: string[];
  autoApproveSpend: boolean;
  maxCuPerTurn: number;
  maxUsdPerTurn: number;
}

export interface McpToolDescriptor {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpToolDefinition extends McpToolDescriptor {
  handler: (args: Record<string, unknown>, binding: TurnBinding) => Promise<unknown>;
}

export interface RegisteredRun {
  token: string;
  url: string;
  compiledServer: CompiledMcpServer;
}

interface JsonRpcRequest {
  jsonrpc?: string;
  id?: string | number | null;
  method?: string;
  params?: Record<string, unknown>;
}

export function assertMcpBudget(tools: McpToolDescriptor[]): number {
  if (tools.length > MAX_MCP_TOOLS) {
    throw new Error(`MCP tool count ${tools.length} exceeds budget ${MAX_MCP_TOOLS}`);
  }
  const descriptors = tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
  const byteLength = Buffer.byteLength(JSON.stringify(descriptors), 'utf8');
  if (byteLength > MAX_MCP_TOOLS_BYTES) {
    throw new Error(
      `MCP tools/list schema size ${byteLength} bytes exceeds budget ${MAX_MCP_TOOLS_BYTES} bytes`,
    );
  }
  return byteLength;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload, 'utf8'),
  });
  res.end(payload);
}

function sendRpcResult(res: ServerResponse, id: string | number | null, result: unknown): void {
  sendJson(res, 200, { jsonrpc: '2.0', id, result });
}

function sendRpcError(
  res: ServerResponse,
  id: string | number | null,
  code: number,
  message: string,
  statusCode = 200,
): void {
  sendJson(res, statusCode, { jsonrpc: '2.0', id, error: { code, message } });
}

function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`;
}

function isAllowedOrigin(originHeader: string | undefined): boolean {
  if (!originHeader || originHeader === 'null') {
    return true;
  }
  try {
    const parsed = new URL(originHeader);
    return parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost';
  } catch {
    return false;
  }
}

async function readBody(req: IncomingMessage): Promise<{ tooLarge: boolean; text: string }> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_REQUEST_BODY_BYTES) {
      return { tooLarge: true, text: '' };
    }
    chunks.push(buf);
  }
  return { tooLarge: false, text: Buffer.concat(chunks).toString('utf8') };
}

export class LocalMcpServer {
  private server: Server | null = null;
  private boundPort: number | null = null;
  private readonly tools = new Map<string, McpToolDefinition>();
  private readonly turns = new Map<string, TurnBinding>();
  private schemaBytes = 2;

  registerTool(definition: McpToolDefinition): void {
    const candidate = [...this.tools.values()].filter((t) => t.name !== definition.name);
    candidate.push(definition);
    this.schemaBytes = assertMcpBudget(candidate);
    this.tools.set(definition.name, definition);
  }

  getDescriptors(): McpToolDescriptor[] {
    return [...this.tools.values()].map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: t.inputSchema,
    }));
  }

  async start(): Promise<{ port: number }> {
    if (this.server && this.boundPort !== null) {
      return { port: this.boundPort };
    }
    const server = createServer((req, res) => {
      void this.handleHttp(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject);
        resolve();
      });
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      throw new Error('Failed to resolve bound MCP server port');
    }
    this.server = server;
    this.boundPort = addr.port;
    return { port: addr.port };
  }

  registerRun(binding: TurnBinding, token = randomUUID()): RegisteredRun {
    if (this.boundPort === null) {
      throw new Error('LocalMcpServer must be started before registering a run');
    }
    const stored: TurnBinding = {
      ...binding,
      selectedNodeIds: [...binding.selectedNodeIds],
    };
    this.turns.set(token, stored);
    const url = `http://127.0.0.1:${this.boundPort}/mcp/${encodeURIComponent(token)}`;
    return {
      token,
      url,
      compiledServer: {
        id: STUDIO_MCP_SERVER_ID,
        name: STUDIO_MCP_SERVER_NAME,
        transport: {
          kind: 'http',
          url,
        },
      },
    };
  }

  isActiveBinding(binding: TurnBinding): boolean {
    return Array.from(this.turns.values()).includes(binding);
  }

  revokeRun(token: string): boolean {
    return this.turns.delete(token);
  }

  getStatus(): McpStatus {
    return {
      running: this.server !== null && this.boundPort !== null,
      port: this.boundPort,
      toolCount: this.tools.size,
      toolsSchemaBytes: this.schemaBytes,
      activeRunCount: this.turns.size,
    };
  }

  async stop(): Promise<void> {
    const active = this.server;
    this.server = null;
    this.boundPort = null;
    this.turns.clear();
    if (!active) {
      return;
    }
    await new Promise<void>((resolve, reject) => {
      active.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
  }

  private async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const port = this.boundPort;
    if (port === null) {
      sendJson(res, 503, { error: 'MCP server unavailable' });
      return;
    }
    if (!isAllowedHost(req.headers.host, port)) {
      sendJson(res, 403, { error: 'Invalid Host header' });
      return;
    }
    if (!isAllowedOrigin(req.headers.origin)) {
      sendJson(res, 403, { error: 'Invalid Origin header' });
      return;
    }

    const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${port}`);
    const match = MCP_PATH_PATTERN.exec(parsedUrl.pathname);
    if (!match) {
      sendJson(res, 404, { error: 'Not found' });
      return;
    }

    let token: string;
    try {
      token = decodeURIComponent(match[1]);
    } catch {
      sendJson(res, 404, { error: 'Invalid token encoding' });
      return;
    }

    const binding = this.turns.get(token);
    if (!binding) {
      sendJson(res, 401, { error: 'Invalid or revoked run token' });
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST', 'content-type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'Method not allowed' }));
      return;
    }

    const { tooLarge, text } = await readBody(req);
    if (tooLarge) {
      sendJson(res, 413, { error: 'Request body too large' });
      return;
    }

    let message: JsonRpcRequest;
    try {
      const parsed: unknown = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        sendRpcError(res, null, -32600, 'Invalid Request', 400);
        return;
      }
      message = parsed as JsonRpcRequest;
    } catch {
      sendRpcError(res, null, -32700, 'Parse error', 400);
      return;
    }

    const hasId = message.id !== undefined;
    const id = message.id ?? null;

    if (!hasId) {
      res.writeHead(202);
      res.end();
      return;
    }

    switch (message.method) {
      case 'initialize': {
        sendRpcResult(res, id, {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: { name: STUDIO_MCP_SERVER_NAME, version: '0.1.0' },
        });
        return;
      }
      case 'ping': {
        sendRpcResult(res, id, {});
        return;
      }
      case 'tools/list': {
        sendRpcResult(res, id, { tools: this.getDescriptors() });
        return;
      }
      case 'tools/call': {
        const toolName =
          typeof message.params?.name === 'string' ? message.params.name : '';
        const tool = this.tools.get(toolName);
        if (!tool) {
          sendRpcError(res, id, -32601, `Unknown tool: ${toolName}`);
          return;
        }
        const rawArgs = message.params?.arguments;
        const args =
          rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)
            ? (rawArgs as Record<string, unknown>)
            : {};
        try {
          const output = await tool.handler(args, binding);
          sendRpcResult(res, id, {
            content: [{ type: 'text', text: JSON.stringify(output) }],
            isError: false,
          });
        } catch (err) {
          sendRpcResult(res, id, {
            content: [
              {
                type: 'text',
                text: err instanceof Error ? err.message : String(err),
              },
            ],
            isError: true,
          });
        }
        return;
      }
      default: {
        sendRpcError(res, id, -32601, `Method not found: ${String(message.method)}`);
      }
    }
  }
}

export interface Phase0DoctorInfo {
  db: DbStatus;
  adaptersCount: number;
  mcpToolCount: number;
}

export function registerPhase0Tools(
  server: LocalMcpServer,
  getDoctorInfo: () => Promise<Phase0DoctorInfo> | Phase0DoctorInfo,
): void {
  server.registerTool({
    name: 'studio_doctor',
    description: '检查当前创作环境状态（数据库、Agent 适配器数量、MCP 工具数与当前绑定剧集）。',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
    handler: async (_args, binding) => {
      const info = await getDoctorInfo();
      return {
        ok: true,
        phase: 0,
        db: info.db,
        adaptersCount: info.adaptersCount,
        mcpToolCount: info.mcpToolCount,
        seriesId: binding.seriesId,
        episodeId: binding.episodeId,
      };
    },
  });
}

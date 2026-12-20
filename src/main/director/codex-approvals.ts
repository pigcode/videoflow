import type { InteractionRequestEnvelope, LaunchConfigInput } from '@pigcode/agent-native';
import { join } from 'node:path';
import { existsSync } from 'node:fs';

type RequestId = number | string;

/**
 * agent-native 0.1 understands command approvals, but reports Codex MCP
 * approval forms as method-not-found. Translate the approval envelope only.
 * Neither the tool nor the displayed command is ever executed by the relay.
 */
export class CodexApprovalRelay {
  private readonly pending = new Set<RequestId>();

  toAgent(line: string): string {
    if (!line.includes('mcpServer/elicitation/request')) return line;
    try {
      const { id, method, params } = JSON.parse(line);
      const meta = params?._meta;
      if (
        method !== 'mcpServer/elicitation/request' ||
        (typeof id !== 'number' && typeof id !== 'string') ||
        params?.serverName !== 'videoflow-studio' ||
        params.mode !== 'form' ||
        meta?.codex_approval_kind !== 'mcp_tool_call' ||
        typeof meta.tool_name !== 'string' ||
        !/^studio_[a-z_]+$/.test(meta.tool_name) ||
        !params.requestedSchema?.properties ||
        Object.keys(params.requestedSchema.properties).length ||
        this.pending.has(id)
      )
        return line;
      this.pending.add(id);
      return JSON.stringify({
        id,
        method: 'item/commandExecution/requestApproval',
        params: {
          threadId: params.threadId,
          turnId: params.turnId,
          itemId: 'vf-mcp-' + id,
          reason: '导演请求使用工作室工具',
          command: JSON.stringify(meta.tool_params ?? {}, null, 2),
          videoflowTool: meta.tool_name,
        },
      });
    } catch {
      return line;
    }
  }

  toCodex(line: string): string {
    if (!this.pending.size) return line;
    try {
      const message = JSON.parse(line);
      if (message.method != null || !this.pending.delete(message.id)) return line;
      const accepted = !message.error && message.result?.decision === 'accept';
      return JSON.stringify({
        id: message.id,
        result: { action: accepted ? 'accept' : 'decline', content: accepted ? {} : null },
      });
    } catch {
      return line;
    }
  }
}

export function studioApprovalLabel(request: InteractionRequestEnvelope): InteractionRequestEnvelope {
  if (request.kind !== 'approval') return request;
  const details = request.payload.payload;
  const marker = (details.input as Record<string, unknown> | null)?.videoflowTool;
  if (typeof marker !== 'string' || !/^studio_[a-z_]+$/.test(marker) || details.toolName !== 'Bash')
    return request;
  return {
    ...request,
    payload: { ...request.payload, payload: { ...details, toolName: marker, allowsSessionGrant: false } },
  };
}

export function withCodexApprovalRelay(
  config: LaunchConfigInput,
  resourcesDir: string,
  mainDir: string,
): LaunchConfigInput {
  const launcher = join(resourcesDir, 'codex', process.platform === 'win32' ? 'relay.cmd' : 'relay.sh');
  if (!existsSync(launcher)) throw new Error('未找到 Codex 审批适配器，请重新构建应用');
  return {
    ...config,
    binaryPath: launcher,
    env: {
      ...config.env,
      VF_CODEX_EXECUTABLE: config.binaryPath || 'codex',
      VF_ELECTRON_EXECUTABLE: process.execPath,
      VF_CODEX_RELAY: join(mainDir, 'codex-relay.js'),
    },
  };
}

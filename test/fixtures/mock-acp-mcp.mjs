#!/usr/bin/env node
'use strict';

import { createInterface } from 'node:readline';

if (process.argv.includes('--version')) {
  process.stdout.write('mock-acp-mcp 1.0.0\n');
  process.exit(0);
}

let sessionCounter = 0;
let nextClientReqId = 100;
const pendingClient = new Map();
const sessionMcpUrls = new Map();

function send(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sendResult(id, result) {
  send({ jsonrpc: '2.0', id, result });
}

function sendError(id, code, message) {
  send({ jsonrpc: '2.0', id, error: { code, message } });
}

function sendUpdate(sessionId, update) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: { sessionId, update },
  });
}

function requestPermission(sessionId, toolCall, options) {
  const id = nextClientReqId++;
  return new Promise((resolve) => {
    pendingClient.set(id, resolve);
    send({
      jsonrpc: '2.0',
      id,
      method: 'session/request_permission',
      params: { sessionId, toolCall, options },
    });
  });
}

async function postMcp(url, body) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`MCP HTTP ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) : null;
}

async function handlePrompt(reqId, params) {
  const sid = params?.sessionId;
  const mcpUrl = sessionMcpUrls.get(sid);
  if (!mcpUrl) {
    sendUpdate(sid, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'error: missing HTTP MCP server in session/new' },
    });
    sendResult(reqId, { stopReason: 'end_turn' });
    return;
  }

  sendUpdate(sid, {
    sessionUpdate: 'tool_call',
    toolCallId: 'tc_doctor_1',
    title: 'Call studio_doctor',
    kind: 'other',
    status: 'pending',
    rawInput: { tool: 'studio_doctor' },
  });

  const resp = await requestPermission(
    sid,
    {
      toolCallId: 'tc_doctor_1',
      title: 'Call studio_doctor',
      kind: 'other',
      rawInput: { tool: 'studio_doctor' },
    },
    [
      { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
    ],
  );

  const outcome = resp?.result?.outcome ?? { outcome: 'cancelled' };
  const allowed =
    outcome.optionId === 'allow-once' ||
    (outcome.outcome === 'selected' && outcome.optionId !== 'reject-once');

  if (!allowed) {
    sendUpdate(sid, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc_doctor_1',
      status: 'completed',
      rawOutput: { denied: true },
    });
    sendUpdate(sid, {
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'denied' },
    });
    sendResult(reqId, { stopReason: 'end_turn' });
    return;
  }

  await postMcp(mcpUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'mock', version: '1.0.0' } },
  });
  await postMcp(mcpUrl, {
    jsonrpc: '2.0',
    method: 'notifications/initialized',
  });
  const listRes = await postMcp(mcpUrl, {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
    params: {},
  });
  const callRes = await postMcp(mcpUrl, {
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'studio_doctor', arguments: {} },
  });

  const toolText = callRes?.result?.content?.[0]?.text ?? JSON.stringify(callRes);
  sendUpdate(sid, {
    sessionUpdate: 'tool_call_update',
    toolCallId: 'tc_doctor_1',
    status: 'completed',
    rawOutput: { toolsCount: listRes?.result?.tools?.length ?? 0, toolText },
  });
  sendUpdate(sid, {
    sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text: `doctor:${toolText}` },
  });
  sendResult(reqId, { stopReason: 'end_turn' });
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }

  if (msg.id !== undefined && msg.method === undefined) {
    const waiter = pendingClient.get(msg.id);
    if (waiter) {
      pendingClient.delete(msg.id);
      waiter(msg);
    }
    return;
  }

  const { id, method, params } = msg;
  switch (method) {
    case 'initialize':
      sendResult(id, {
        protocolVersion: 1,
        agentCapabilities: {
          loadSession: false,
          mcpCapabilities: { http: true, sse: false },
          sessionCapabilities: { close: {} },
        },
        authMethods: [],
        agentInfo: { name: 'mock-acp-mcp', version: '1.0.0' },
      });
      break;
    case 'session/new': {
      const sid = `acp_mcp_${++sessionCounter}`;
      const servers = Array.isArray(params?.mcpServers) ? params.mcpServers : [];
      const httpServer = servers.find((s) => s && s.type === 'http' && typeof s.url === 'string');
      if (httpServer) {
        sessionMcpUrls.set(sid, httpServer.url);
      }
      sendResult(id, {
        sessionId: sid,
        models: {
          currentModelId: 'mock-fast',
          availableModels: [{ modelId: 'mock-fast', name: 'Mock Fast' }],
        },
        modes: {
          currentModeId: 'default',
          availableModes: [{ id: 'default', name: 'Default' }],
        },
      });
      break;
    }
    case 'session/set_mode':
    case 'session/set_model':
    case 'session/set_config_option':
    case 'session/close':
      sendResult(id, {});
      break;
    case 'session/prompt':
      void handlePrompt(id, params).catch((err) => {
        sendError(id, -32603, err instanceof Error ? err.message : String(err));
      });
      break;
    case 'session/cancel':
      break;
    default:
      if (id !== undefined) {
        sendError(id, -32601, `method not found: ${method}`);
      }
      break;
  }
});

rl.on('close', () => {
  process.exit(0);
});

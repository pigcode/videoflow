import { request as httpRequest } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  LocalMcpServer,
  MAX_MCP_TOOLS,
  MAX_MCP_TOOLS_BYTES,
  STUDIO_MCP_SERVER_NAME,
  assertMcpBudget,
  registerPhase0Tools,
} from '../src/main/mcp/server';

const servers: LocalMcpServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    await servers.pop()!.stop();
  }
});

function rawPost(
  port: number,
  path: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body, 'utf8')),
          ...headers,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on('end', () => {
          resolve({
            status: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function makeServer(): LocalMcpServer {
  const server = new LocalMcpServer();
  servers.push(server);
  return server;
}

describe('assertMcpBudget', () => {
  it('accepts tools within budget and rejects >10 tools or >8192 bytes', () => {
    const okTools = Array.from({ length: MAX_MCP_TOOLS }, (_, i) => ({
      name: `tool_${i}`,
      description: 'ok',
      inputSchema: { type: 'object' },
    }));
    expect(assertMcpBudget(okTools)).toBeLessThanOrEqual(MAX_MCP_TOOLS_BYTES);

    expect(() =>
      assertMcpBudget([
        ...okTools,
        { name: 'tool_extra', description: 'too many', inputSchema: { type: 'object' } },
      ]),
    ).toThrow(/tool count/i);

    expect(() =>
      assertMcpBudget([
        {
          name: 'huge_tool',
          description: 'x'.repeat(MAX_MCP_TOOLS_BYTES),
          inputSchema: { type: 'object' },
        },
      ]),
    ).toThrow(/schema size/i);
  });
});

describe('LocalMcpServer', () => {
  it('enforces Host, Origin, path, and TurnGuard token checks', async () => {
    const server = makeServer();
    const { port } = await server.start();
    const { token } = server.registerRun({
      seriesId: 's1',
      episodeId: 'e1',
      canvasId: 'main',
      selectedNodeIds: [],
      autoApproveSpend: false,
      maxCuPerTurn: 1,
      maxUsdPerTurn: 0.1,
    });

    const badHost = await rawPost(port, `/mcp/${token}`, '{}', { host: 'evil.example' });
    expect(badHost.status).toBe(403);

    const badOrigin = await rawPost(port, `/mcp/${token}`, '{}', { origin: 'https://evil.example' });
    expect(badOrigin.status).toBe(403);

    const badPath = await rawPost(port, '/wrong/path', '{}');
    expect(badPath.status).toBe(404);

    const badToken = await rawPost(port, '/mcp/unknown-token', '{}');
    expect(badToken.status).toBe(401);

    expect(server.revokeRun(token)).toBe(true);
    const revoked = await rawPost(port, `/mcp/${token}`, '{}');
    expect(revoked.status).toBe(401);
  });

  it('serves initialize, notifications, ping, tools/list, tools/call, and unknown tool errors', async () => {
    const server = makeServer();
    registerPhase0Tools(server, () => ({
      db: {
        path: ':memory:',
        userVersion: 1,
        journalMode: 'wal',
        foreignKeys: true,
        tableCount: 10,
        tables: [],
        indexCount: 3,
        indexes: [],
      },
      adaptersCount: 7,
      mcpToolCount: 1,
    }));

    const { port } = await server.start();
    const { token, compiledServer } = server.registerRun({
      seriesId: 'series-abc',
      episodeId: 'ep-02',
      canvasId: 'main',
      selectedNodeIds: ['shot-1'],
      autoApproveSpend: false,
      maxCuPerTurn: 5,
      maxUsdPerTurn: 1,
    });

    expect(compiledServer.name).toBe(STUDIO_MCP_SERVER_NAME);
    expect(compiledServer.name).not.toBe('pigcode-mcp-bridge');
    expect(compiledServer.transport.kind).toBe('http');

    const init = await rawPost(
      port,
      `/mcp/${token}`,
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    );
    expect(init.status).toBe(200);
    expect(JSON.parse(init.text).result.serverInfo.name).toBe(STUDIO_MCP_SERVER_NAME);

    const notified = await rawPost(
      port,
      `/mcp/${token}`,
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    );
    expect(notified.status).toBe(202);

    const ping = await rawPost(
      port,
      `/mcp/${token}`,
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    );
    expect(JSON.parse(ping.text).result).toEqual({});

    const list = await rawPost(
      port,
      `/mcp/${token}`,
      JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }),
    );
    const listBody = JSON.parse(list.text);
    expect(listBody.result.tools).toHaveLength(1);
    expect(listBody.result.tools[0].name).toBe('studio_doctor');
    expect(server.getStatus().toolsSchemaBytes).toBeLessThanOrEqual(MAX_MCP_TOOLS_BYTES);

    const call = await rawPost(
      port,
      `/mcp/${token}`,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'studio_doctor', arguments: {} },
      }),
    );
    const callBody = JSON.parse(call.text);
    expect(callBody.result.isError).toBe(false);
    const payload = JSON.parse(callBody.result.content[0].text);
    expect(payload.ok).toBe(true);
    expect(payload.seriesId).toBe('series-abc');
    expect(payload.episodeId).toBe('ep-02');
    expect(payload.adaptersCount).toBe(7);

    const unknown = await rawPost(
      port,
      `/mcp/${token}`,
      JSON.stringify({
        jsonrpc: '2.0',
        id: 5,
        method: 'tools/call',
        params: { name: 'does_not_exist', arguments: {} },
      }),
    );
    expect(JSON.parse(unknown.text).error.code).toBe(-32601);
  });
});

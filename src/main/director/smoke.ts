import assert from 'node:assert/strict';
import type { AgentDetection, InteractionRequestEnvelope, LaunchConfigInput } from '@pigcode/agent-native';
import type { VideoFlowDb } from '../db';
import type { LocalMcpServer } from '../mcp/server';
import type { AgentWorkerClient } from './agent-client';

export interface Phase0SmokeOptions {
  agentClient: AgentWorkerClient;
  mcpServer: LocalMcpServer;
  db: VideoFlowDb;
  nodeBin: string;
  mockAcpScript: string;
  workDir: string;
}

export interface Phase0SmokeResult {
  ok: true;
  db: {
    userVersion: number;
    journalMode: string;
    tableCount: number;
    indexCount: number;
    roundtripMatched: boolean;
  };
  adapters: string[];
  mockDetectAvailable: boolean;
  mockDetectVersion: string | null;
  interactionsResolved: number;
  stopReason: string | null;
  doctorOutputMatched: boolean;
  revokedTokenStatus: number;
  crashCountAfterRecovery: number;
  adaptersAfterRecovery: number;
  localCliDetects: Record<string, { available: boolean; version: string | null }>;
}

const EXPECTED_ADAPTERS = ['acp', 'claude', 'codex', 'cursor', 'muse', 'opencode', 'pi'];

async function waitUntilCrashCount(client: AgentWorkerClient, minCount: number): Promise<void> {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (client.crashCount >= minCount) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`Expected worker crashCount >= ${minCount}, got ${client.crashCount}`);
}

export async function runPhase0Smoke(options: Phase0SmokeOptions): Promise<Phase0SmokeResult> {
  const { agentClient, mcpServer, db, nodeBin, mockAcpScript, workDir } = options;

  // 1. Verify better-sqlite3 schema & read/write round-trip
  const smokeMarker = { ok: true, at: new Date().toISOString() };
  db.setSetting('phase0.smoke', smokeMarker);
  const readBack = db.getSetting<typeof smokeMarker>('phase0.smoke');
  assert.deepEqual(readBack, smokeMarker);
  const dbStatus = db.getStatus();
  assert.equal(dbStatus.userVersion, 1);
  assert.equal(dbStatus.journalMode, 'wal');
  assert.equal(dbStatus.tableCount, 10);
  assert.equal(dbStatus.indexCount, 3);

  // 2. Verify all 7 adapters loaded inside utilityProcess
  const adapters = await agentClient.listAdapters();
  const adapterIds = adapters.map((a) => a.id).sort();
  assert.deepEqual(adapterIds, EXPECTED_ADAPTERS);

  // 3. Build launch config for mock ACP agent
  const launchConfig: LaunchConfigInput = {
    instanceId: 'phase0-mock',
    binaryPath: nodeBin,
    launchArgs: [mockAcpScript],
    ...(nodeBin === process.execPath ? { env: { ELECTRON_RUN_AS_NODE: '1' } } : {}),
  };

  // 4. Verify detect()
  const detection = await agentClient.detect('acp', launchConfig);
  assert.equal(detection.available, true, `mock ACP detect failed: ${detection.reason ?? 'unknown'}`);

  // 5. Register TurnGuard token with local Streamable HTTP MCP server
  const { token, url, compiledServer } = mcpServer.registerRun({
    seriesId: 'smoke-series',
    episodeId: 'ep01',
    canvasId: 'main',
    selectedNodeIds: [],
    autoApproveSpend: false,
    maxCuPerTurn: 1,
    maxUsdPerTurn: 0.1,
  });

  // 6. Create ACP session with compiled HTTP MCP + approval enforcement
  const interactions: InteractionRequestEnvelope[] = [];
  const interactionErrors: unknown[] = [];
  const session = await agentClient.createSession(
    'acp',
    {
      cwd: workDir,
      policy: {
        permissionMode: 'approval-required',
        planMode: false,
        enforceHostApprovalHooks: true,
      },
      launchConfig,
      compiledMcp: [compiledServer],
    },
    (envelope) => {
      interactions.push(envelope);
      if (envelope.kind === 'approval') {
        void agentClient
          .resolveInteraction(envelope.requestId, { decision: 'allow-once' })
          .catch((err) => interactionErrors.push(err));
      }
    },
  );

  // 7. Run 1 turn triggering approval callback + real HTTP tools/call (studio_doctor)
  const streamedChunks: string[] = [];
  const outcome = await agentClient.send(
    session.sessionId,
    {
      prompt: 'phase0_mcp_check',
      policy: {
        permissionMode: 'approval-required',
        planMode: false,
        enforceHostApprovalHooks: true,
      },
      compiledMcp: [compiledServer],
    },
    (event) => {
      if (event.type === 'delta' && event.kind === 'text') {
        streamedChunks.push(event.delta);
      } else if (event.type === 'message-assistant') {
        streamedChunks.push(event.text);
      }
    },
  );

  assert.equal(interactionErrors.length, 0, `interaction resolve error: ${String(interactionErrors[0])}`);
  assert.equal(interactions.length, 1, `expected 1 approval interaction, got ${interactions.length}`);
  assert.equal(interactions[0].kind, 'approval');
  assert.equal(outcome.stopReason, 'end_turn');

  const combinedText = streamedChunks.join('');
  assert.ok(
    combinedText.includes('smoke-series') && combinedText.includes('ep01'),
    `expected studio_doctor output with smoke-series/ep01, got: ${combinedText}`,
  );

  // 8. Dispose session and revoke TurnGuard token
  await agentClient.dispose(session.sessionId);
  assert.equal(mcpServer.revokeRun(token), true);

  // 9. Verify revoked token is rejected with 401
  const revokedRes = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(revokedRes.status, 401, `expected 401 for revoked token, got ${revokedRes.status}`);

  // 10. Verify utilityProcess crash recovery & automatic restart
  const crashesBefore = agentClient.crashCount;
  assert.equal(agentClient.killForTest(), true);
  await waitUntilCrashCount(agentClient, crashesBefore + 1);
  const recoveredAdapters = await agentClient.listAdapters();
  assert.equal(recoveredAdapters.length, 7);

  // 11. Optional non-failing read-only detect for local CLIs
  const localCliDetects: Record<string, { available: boolean; version: string | null }> = {};
  for (const id of ['claude', 'codex']) {
    try {
      const det: AgentDetection = await agentClient.detect(id, {});
      localCliDetects[id] = { available: det.available, version: det.version ?? null };
    } catch {
      localCliDetects[id] = { available: false, version: null };
    }
  }

  return {
    ok: true,
    db: {
      userVersion: dbStatus.userVersion,
      journalMode: dbStatus.journalMode,
      tableCount: dbStatus.tableCount,
      indexCount: dbStatus.indexCount,
      roundtripMatched: true,
    },
    adapters: adapterIds,
    mockDetectAvailable: detection.available,
    mockDetectVersion: detection.version ?? null,
    interactionsResolved: interactions.length,
    stopReason: outcome.stopReason ?? null,
    doctorOutputMatched: true,
    revokedTokenStatus: revokedRes.status,
    crashCountAfterRecovery: agentClient.crashCount,
    adaptersAfterRecovery: recoveredAdapters.length,
    localCliDetects,
  };
}

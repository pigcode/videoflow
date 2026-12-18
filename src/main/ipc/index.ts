import { randomUUID } from 'node:crypto';
import { app, ipcMain } from 'electron';
import { z } from 'zod';
import {
  IPC,
  type AppHealth,
  type DbRoundtripResult,
} from '@shared/ipc';
import type { VideoFlowDb } from '../db';
import type { AgentWorkerClient } from '../director/agent-client';
import type { LocalMcpServer } from '../mcp/server';

const detectSchema = z.object({
  adapterId: z.string().min(1).max(64),
  config: z.record(z.string(), z.unknown()).optional(),
});

const approvalResolutionSchema = z.object({
  decision: z.enum(['allow-once', 'allow-for-session', 'deny']),
  autoApproved: z.boolean().optional(),
  reason: z.string().nullable().optional(),
  updatedInput: z.unknown().optional(),
  updatedPermissions: z.unknown().optional(),
});

const questionResolutionSchema = z.object({
  answered: z.boolean(),
  answers: z
    .array(
      z.object({
        questionId: z.string(),
        selected: z.array(z.string()).optional(),
        customText: z.string().nullable().optional(),
      }),
    )
    .optional(),
  reason: z.string().nullable().optional(),
});

const resolveInteractionSchema = z.object({
  requestId: z.string().min(1).max(128),
  response: z.union([approvalResolutionSchema, questionResolutionSchema]),
});

export interface IpcDeps {
  db: VideoFlowDb;
  mcpServer: LocalMcpServer;
  agentClient: AgentWorkerClient;
}

export function registerIpcHandlers(deps: IpcDeps): void {
  const { db, mcpServer, agentClient } = deps;

  ipcMain.handle(IPC.appHealth, (): AppHealth => ({
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    electronVersion: process.versions.electron,
    nodeVersion: process.versions.node,
    userDataDir: app.getPath('userData'),
    db: db.getStatus(),
    mcp: mcpServer.getStatus(),
    workerCrashCount: agentClient.crashCount,
  }));

  ipcMain.handle(IPC.dbRoundtrip, (): DbRoundtripResult => {
    const key = 'phase0.ui_roundtrip';
    const value = { checkedAt: new Date().toISOString(), nonce: randomUUID() };
    db.setSetting(key, value);
    const read = db.getSetting<typeof value>(key);
    return {
      key,
      value,
      matched: read?.checkedAt === value.checkedAt && read?.nonce === value.nonce,
    };
  });

  ipcMain.handle(IPC.agentListAdapters, () => agentClient.listAdapters());

  ipcMain.handle(IPC.agentDetect, (_event, raw: unknown) => {
    const parsed = detectSchema.parse(raw);
    return agentClient.detect(parsed.adapterId, parsed.config ?? {});
  });

  ipcMain.handle(IPC.mcpStatus, () => mcpServer.getStatus());

  ipcMain.handle(IPC.agentResolveInteraction, (_event, raw: unknown) => {
    const parsed = resolveInteractionSchema.parse(raw);
    return agentClient.resolveInteraction(parsed.requestId, parsed.response);
  });
}

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { VideoFlowDb } from '../src/main/db';

const tempDirs: string[] = [];

function createTempDbPath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'videoflow-db-test-'));
  tempDirs.push(dir);
  return join(dir, 'nested', 'videoflow.db');
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('VideoFlowDb', () => {
  it('initializes WAL mode, foreign keys, user_version=1, 10 tables, and 3 indexes', () => {
    const dbPath = createTempDbPath();
    const db = new VideoFlowDb(dbPath);
    try {
      const status = db.getStatus();
      expect(status.userVersion).toBe(1);
      expect(status.journalMode).toBe('wal');
      expect(status.foreignKeys).toBe(true);
      expect(status.tables).toEqual([
        'agent_instances',
        'app_settings',
        'director_events',
        'director_runs',
        'director_threads',
        'provider_configs',
        'series_index',
        'upload_cache',
        'usage_ledger',
        'video_orders',
      ]);
      expect(status.indexes).toEqual([
        'idx_events_thread_seq',
        'idx_orders_fingerprint',
        'idx_orders_provider_status',
      ]);
    } finally {
      db.close();
    }
  });

  it('supports idempotent reopen and settings CRUD', () => {
    const dbPath = createTempDbPath();
    const first = new VideoFlowDb(dbPath);
    first.setSetting('default.cuPerHour', 13.1);
    first.setSetting('nested.cfg', { steps: 4, autoUnassign: true });
    first.close();

    const second = new VideoFlowDb(dbPath);
    try {
      expect(second.getStatus().userVersion).toBe(1);
      expect(second.getSetting<number>('default.cuPerHour')).toBe(13.1);
      expect(second.getSetting('nested.cfg')).toEqual({ steps: 4, autoUnassign: true });
      expect(second.deleteSetting('default.cuPerHour')).toBe(true);
      expect(second.deleteSetting('default.cuPerHour')).toBe(false);
      expect(second.getSetting('default.cuPerHour')).toBeNull();
    } finally {
      second.close();
    }
  });

  it('enforces foreign keys and rolls back failed transactions', () => {
    const db = new VideoFlowDb(createTempDbPath());
    try {
      expect(() => {
        db.raw
          .prepare(
            `INSERT INTO director_runs
              (run_id, thread_id, status, prompt_text, turn_binding_json, started_at)
             VALUES (?, ?, ?, ?, ?, ?)`,
          )
          .run('run-1', 'missing-thread', 'running', 'hello', '{}', Date.now());
      }).toThrow(/FOREIGN KEY/i);

      const failTx = db.raw.transaction(() => {
        db.setSetting('tx.key', 'should-rollback');
        throw new Error('boom');
      });
      expect(() => failTx()).toThrow('boom');
      expect(db.getSetting('tx.key')).toBeNull();
    } finally {
      db.close();
    }
  });
});

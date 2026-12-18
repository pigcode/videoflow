import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { DbStatus } from '@shared/ipc';

const MIGRATION_V1_SQL = `
CREATE TABLE IF NOT EXISTS series_index (
  series_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  root_path TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'ok',
  last_opened_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS video_orders (
  order_id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  episode_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  endpoint_id TEXT,
  model_id TEXT NOT NULL,
  remote_task_id TEXT,
  input_fingerprint TEXT NOT NULL,
  status TEXT NOT NULL,
  steps INTEGER,
  seed INTEGER,
  estimated_cu REAL,
  estimated_usd REAL,
  actual_usd REAL,
  error_message TEXT,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS usage_ledger (
  entry_id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  episode_id TEXT,
  order_id TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  modality TEXT NOT NULL,
  duration_ms INTEGER,
  estimated_cu REAL,
  cost_usd REAL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS upload_cache (
  provider_id TEXT NOT NULL,
  endpoint_url TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  remote_name TEXT NOT NULL,
  subfolder TEXT NOT NULL DEFAULT '',
  uploaded_at INTEGER NOT NULL,
  PRIMARY KEY (provider_id, endpoint_url, sha256)
);

CREATE TABLE IF NOT EXISTS provider_configs (
  provider_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  config_json TEXT NOT NULL,
  secret_ref TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_instances (
  instance_id TEXT PRIMARY KEY,
  adapter_id TEXT NOT NULL,
  label TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  is_default INTEGER NOT NULL DEFAULT 0,
  config_json TEXT NOT NULL,
  secret_ref TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS director_threads (
  thread_id TEXT PRIMARY KEY,
  series_id TEXT NOT NULL,
  episode_id TEXT,
  title TEXT NOT NULL,
  instance_id TEXT NOT NULL,
  model_id TEXT,
  native_session_id TEXT,
  continuation_key TEXT,
  archived INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS director_runs (
  run_id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  status TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  turn_binding_json TEXT NOT NULL,
  usage_json TEXT,
  error_message TEXT,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  FOREIGN KEY (thread_id) REFERENCES director_threads (thread_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS director_events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  FOREIGN KEY (thread_id) REFERENCES director_threads (thread_id) ON DELETE CASCADE,
  FOREIGN KEY (run_id) REFERENCES director_runs (run_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_orders_fingerprint
  ON video_orders (node_id, input_fingerprint, status);

CREATE INDEX IF NOT EXISTS idx_orders_provider_status
  ON video_orders (provider_id, status);

CREATE INDEX IF NOT EXISTS idx_events_thread_seq
  ON director_events (thread_id, seq);
`;

export class VideoFlowDb {
  readonly path: string;
  private readonly db: Database.Database;

  constructor(dbPath: string) {
    this.path = dbPath;
    if (dbPath !== ':memory:') {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('foreign_keys = ON');
    this.db.pragma('busy_timeout = 5000');
    this.migrate();
  }

  get raw(): Database.Database {
    return this.db;
  }

  private migrate(): void {
    const currentVersion = this.db.pragma('user_version', { simple: true }) as number;
    if (currentVersion < 1) {
      const applyV1 = this.db.transaction(() => {
        this.db.exec(MIGRATION_V1_SQL);
        this.db.pragma('user_version = 1');
      });
      applyV1();
    }
  }

  getStatus(): DbStatus {
    const userVersion = this.db.pragma('user_version', { simple: true }) as number;
    const journalMode = String(this.db.pragma('journal_mode', { simple: true })).toLowerCase();
    const foreignKeys = (this.db.pragma('foreign_keys', { simple: true }) as number) === 1;
    const tables = (
      this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);
    const indexes = (
      this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as Array<{ name: string }>
    ).map((r) => r.name);

    return {
      path: this.path,
      userVersion,
      journalMode,
      foreignKeys,
      tableCount: tables.length,
      tables,
      indexCount: indexes.length,
      indexes,
    };
  }

  getSetting<T = unknown>(key: string): T | null {
    const row = this.db
      .prepare('SELECT value_json FROM app_settings WHERE key = ?')
      .get(key) as { value_json: string } | undefined;
    if (!row) {
      return null;
    }
    return JSON.parse(row.value_json) as T;
  }

  setSetting(key: string, value: unknown): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value_json, updated_at)
         VALUES (?, ?, ?)
         ON CONFLICT (key) DO UPDATE SET
           value_json = excluded.value_json,
           updated_at = excluded.updated_at`,
      )
      .run(key, JSON.stringify(value), now);
  }

  deleteSetting(key: string): boolean {
    const info = this.db.prepare('DELETE FROM app_settings WHERE key = ?').run(key);
    return info.changes > 0;
  }

  close(): void {
    this.db.close();
  }
}

import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';
import type { DbStatus } from '@shared/ipc';
import type {
  AgentInstanceRecord,
  DirectorEventRecord,
  DirectorRunRecord,
  DirectorThreadRecord,
  ProviderConfigData,
  ProviderConfigRecord,
  ProviderKind,
  SeriesIndexRow,
  SeriesIndexStatus,
  UsageBucket,
  UsageLedgerEntry,
  UsageSummary,
  VideoOrderRecord,
  VideoOrderStatus,
} from '@shared/studio-types';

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

interface RawSeriesRow {
  series_id: string;
  name: string;
  root_path: string;
  status: string;
  last_opened_at: number;
  created_at: number;
}

interface RawOrderRow {
  order_id: string;
  series_id: string;
  episode_id: string;
  node_id: string;
  provider_id: string;
  endpoint_id: string | null;
  model_id: string;
  remote_task_id: string | null;
  input_fingerprint: string;
  status: string;
  steps: number | null;
  seed: number | null;
  estimated_cu: number | null;
  estimated_usd: number | null;
  actual_usd: number | null;
  error_message: string | null;
  payload_json: string;
  created_at: number;
  updated_at: number;
}

interface RawProviderRow {
  provider_id: string;
  kind: string;
  label: string;
  enabled: number;
  config_json: string;
  secret_ref: string | null;
  updated_at: number;
}

interface RawInstanceRow {
  instance_id: string;
  adapter_id: string;
  label: string;
  enabled: number;
  is_default: number;
  config_json: string;
  secret_ref: string | null;
  updated_at: number;
}

interface RawThreadRow {
  thread_id: string;
  series_id: string;
  episode_id: string | null;
  title: string;
  instance_id: string;
  model_id: string | null;
  native_session_id: string | null;
  continuation_key: string | null;
  archived: number;
  created_at: number;
  updated_at: number;
}

interface RawRunRow {
  run_id: string;
  thread_id: string;
  status: string;
  prompt_text: string;
  turn_binding_json: string;
  usage_json: string | null;
  error_message: string | null;
  started_at: number;
  finished_at: number | null;
}

interface RawEventRow {
  seq: number;
  thread_id: string;
  run_id: string;
  kind: string;
  payload_json: string;
  created_at: number;
}

function mapSeriesRow(r: RawSeriesRow): SeriesIndexRow {
  return {
    seriesId: r.series_id,
    name: r.name,
    rootPath: r.root_path,
    status: r.status === 'missing' ? 'missing' : 'ok',
    lastOpenedAt: r.last_opened_at,
    createdAt: r.created_at,
  };
}

function mapOrderRow(r: RawOrderRow): VideoOrderRecord {
  return {
    orderId: r.order_id,
    seriesId: r.series_id,
    episodeId: r.episode_id,
    nodeId: r.node_id,
    providerId: r.provider_id,
    endpointId: r.endpoint_id,
    modelId: r.model_id,
    remoteTaskId: r.remote_task_id,
    inputFingerprint: r.input_fingerprint,
    status: r.status as VideoOrderStatus,
    steps: r.steps,
    seed: r.seed,
    estimatedCu: r.estimated_cu ?? 0,
    estimatedUsd: r.estimated_usd ?? 0,
    actualUsd: r.actual_usd,
    errorMessage: r.error_message,
    payload: JSON.parse(r.payload_json) as Record<string, unknown>,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapProviderRow(r: RawProviderRow): ProviderConfigRecord {
  return {
    providerId: r.provider_id,
    kind: r.kind as ProviderKind,
    label: r.label,
    enabled: r.enabled === 1,
    config: JSON.parse(r.config_json) as ProviderConfigData,
    secretRef: r.secret_ref,
    updatedAt: r.updated_at,
  };
}

function mapInstanceRow(r: RawInstanceRow): AgentInstanceRecord {
  return {
    instanceId: r.instance_id,
    adapterId: r.adapter_id,
    label: r.label,
    enabled: r.enabled === 1,
    isDefault: r.is_default === 1,
    config: JSON.parse(r.config_json) as AgentInstanceRecord['config'],
    secretRef: r.secret_ref,
    updatedAt: r.updated_at,
  };
}

function mapThreadRow(r: RawThreadRow): DirectorThreadRecord {
  return {
    threadId: r.thread_id,
    seriesId: r.series_id,
    episodeId: r.episode_id,
    title: r.title,
    instanceId: r.instance_id,
    modelId: r.model_id,
    nativeSessionId: r.native_session_id,
    continuationKey: r.continuation_key,
    archived: r.archived === 1,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

function mapRunRow(r: RawRunRow): DirectorRunRecord {
  return {
    runId: r.run_id,
    threadId: r.thread_id,
    status: r.status as DirectorRunRecord['status'],
    promptText: r.prompt_text,
    turnBinding: JSON.parse(r.turn_binding_json) as Record<string, unknown>,
    usage: r.usage_json ? (JSON.parse(r.usage_json) as Record<string, unknown>) : null,
    errorMessage: r.error_message,
    startedAt: r.started_at,
    finishedAt: r.finished_at,
  };
}

function mapEventRow(r: RawEventRow): DirectorEventRecord {
  return {
    seq: r.seq,
    threadId: r.thread_id,
    runId: r.run_id,
    kind: r.kind,
    payload: JSON.parse(r.payload_json) as unknown,
    createdAt: r.created_at,
  };
}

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

  /** Only call after acquiring the profile's single-instance lock. */
  recoverInterruptedWork(): VideoOrderRecord[] {
    return this.db.transaction(() => {
      this.db.prepare(
        "UPDATE director_runs SET status = 'interrupted', finished_at = ?, error_message = ? WHERE status = 'running'",
      ).run(Date.now(), '应用已退出，本轮导演任务已中断');
      // Addresses can be reused by new runtimes with empty input folders.
      this.db.prepare('DELETE FROM upload_cache').run();
      // A local forward only lives as long as the process that created it.
      for (const provider of this.listProviders()) {
        if (provider.kind !== 'comfyui') continue;
        const stale = provider.config.endpoints?.filter(e => (e.enabled || e.lastProbe) && e.id.startsWith('colab-cli:'));
        if (!stale?.length) continue;
        for (const ep of stale) {
          ep.enabled = false;
          ep.lastProbe = null;
        }
        this.upsertProvider({ ...provider, updatedAt: Date.now() });
      }
      return this.listOrders({ statuses: ['Prepared', 'Submitted', 'Polling', 'Succeeded'] }).map(order => {
        // Only jobs explicitly known to be queued locally are safe to discard.
        // Old builds did not distinguish a queued request from an in-flight POST.
        const waiting = order.status === 'Prepared' && order.payload.dispatchStarted === false && !order.remoteTaskId;
        return this.updateOrder(order.orderId, {
          status: waiting ? 'Canceled' : 'TimeoutUnknown',
          errorMessage: waiting ? '退出前尚未提交，已取消排队'
            : order.remoteTaskId ? '退出时任务未保存，可续查原订单，应用不会自动重提'
            : '退出前未取得回执，请先到提供方核实是否扣费，再解除本地阻止',
        })!;
      });
    })();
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

  // ---- app_settings ----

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

  // ---- series_index ----

  listSeries(): SeriesIndexRow[] {
    const rows = this.db
      .prepare('SELECT * FROM series_index ORDER BY last_opened_at DESC')
      .all() as RawSeriesRow[];
    return rows.map(mapSeriesRow);
  }

  getSeries(seriesId: string): SeriesIndexRow | null {
    const row = this.db
      .prepare('SELECT * FROM series_index WHERE series_id = ?')
      .get(seriesId) as RawSeriesRow | undefined;
    return row ? mapSeriesRow(row) : null;
  }

  getSeriesByRootPath(rootPath: string): SeriesIndexRow | null {
    const row = this.db
      .prepare('SELECT * FROM series_index WHERE root_path = ?')
      .get(rootPath) as RawSeriesRow | undefined;
    return row ? mapSeriesRow(row) : null;
  }

  upsertSeries(entry: SeriesIndexRow): void {
    this.db
      .prepare(
        `INSERT INTO series_index (series_id, name, root_path, status, last_opened_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (series_id) DO UPDATE SET
           name = excluded.name,
           root_path = excluded.root_path,
           status = excluded.status,
           last_opened_at = excluded.last_opened_at`,
      )
      .run(
        entry.seriesId,
        entry.name,
        entry.rootPath,
        entry.status,
        entry.lastOpenedAt,
        entry.createdAt,
      );
  }

  updateSeriesStatus(seriesId: string, status: SeriesIndexStatus): void {
    this.db.prepare('UPDATE series_index SET status = ? WHERE series_id = ?').run(status, seriesId);
  }

  updateSeriesRootPath(seriesId: string, newRootPath: string, name?: string): void {
    if (name !== undefined) {
      this.db
        .prepare(
          'UPDATE series_index SET root_path = ?, name = ?, status = ?, last_opened_at = ? WHERE series_id = ?',
        )
        .run(newRootPath, name, 'ok', Date.now(), seriesId);
    } else {
      this.db
        .prepare(
          'UPDATE series_index SET root_path = ?, status = ?, last_opened_at = ? WHERE series_id = ?',
        )
        .run(newRootPath, 'ok', Date.now(), seriesId);
    }
  }

  touchSeries(seriesId: string): void {
    this.db
      .prepare('UPDATE series_index SET last_opened_at = ? WHERE series_id = ?')
      .run(Date.now(), seriesId);
  }

  deleteSeries(seriesId: string): boolean {
    const info = this.db.prepare('DELETE FROM series_index WHERE series_id = ?').run(seriesId);
    return info.changes > 0;
  }

  // ---- video_orders ----

  insertOrders(orders: VideoOrderRecord[]): void {
    this.db.transaction(() => {
      for (const order of orders) this.insertOrder(order);
    })();
  }

  insertOrder(order: VideoOrderRecord): void {
    this.db
      .prepare(
        `INSERT INTO video_orders (
          order_id, series_id, episode_id, node_id, provider_id, endpoint_id,
          model_id, remote_task_id, input_fingerprint, status, steps, seed,
          estimated_cu, estimated_usd, actual_usd, error_message, payload_json,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        order.orderId,
        order.seriesId,
        order.episodeId,
        order.nodeId,
        order.providerId,
        order.endpointId,
        order.modelId,
        order.remoteTaskId,
        order.inputFingerprint,
        order.status,
        order.steps,
        order.seed,
        order.estimatedCu,
        order.estimatedUsd,
        order.actualUsd,
        order.errorMessage,
        JSON.stringify(order.payload),
        order.createdAt,
        order.updatedAt,
      );
  }

  updateOrder(
    orderId: string,
    patch: Partial<{
      endpointId: string | null;
      remoteTaskId: string | null;
      inputFingerprint: string;
      status: VideoOrderStatus;
      actualUsd: number | null;
      errorMessage: string | null;
      payload: Record<string, unknown>;
    }>,
  ): VideoOrderRecord | null {
    const existing = this.getOrder(orderId);
    if (!existing) {
      return null;
    }
    const next: VideoOrderRecord = {
      ...existing,
      endpointId: patch.endpointId !== undefined ? patch.endpointId : existing.endpointId,
      remoteTaskId: patch.remoteTaskId !== undefined ? patch.remoteTaskId : existing.remoteTaskId,
      inputFingerprint: patch.inputFingerprint ?? existing.inputFingerprint,
      status: patch.status !== undefined ? patch.status : existing.status,
      actualUsd: patch.actualUsd !== undefined ? patch.actualUsd : existing.actualUsd,
      errorMessage: patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
      payload: patch.payload !== undefined ? patch.payload : existing.payload,
      updatedAt: Date.now(),
    };
    this.db
      .prepare(
        `UPDATE video_orders SET
          endpoint_id = ?,
          remote_task_id = ?,
          input_fingerprint = ?,
          status = ?,
          actual_usd = ?,
          error_message = ?,
          payload_json = ?,
          updated_at = ?
         WHERE order_id = ?`,
      )
      .run(
        next.endpointId,
        next.remoteTaskId,
        next.inputFingerprint,
        next.status,
        next.actualUsd,
        next.errorMessage,
        JSON.stringify(next.payload),
        next.updatedAt,
        orderId,
      );
    return next;
  }

  getOrder(orderId: string): VideoOrderRecord | null {
    const row = this.db
      .prepare('SELECT * FROM video_orders WHERE order_id = ?')
      .get(orderId) as RawOrderRow | undefined;
    return row ? mapOrderRow(row) : null;
  }

  listOrders(filter?: {
    seriesId?: string;
    episodeId?: string;
    nodeId?: string;
    canvasId?: string;
    statuses?: VideoOrderStatus[];
    limit?: number;
  }): VideoOrderRecord[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filter?.seriesId) {
      where.push('series_id = ?');
      params.push(filter.seriesId);
    }
    if (filter?.episodeId) {
      where.push('episode_id = ?');
      params.push(filter.episodeId);
    }
    if (filter?.nodeId) {
      where.push('node_id = ?');
      params.push(filter.nodeId);
    }
    if (filter?.canvasId) {
      where.push("COALESCE(json_extract(payload_json, '$.canvasId'), 'main') = ?");
      params.push(filter.canvasId);
    }
    if (filter?.statuses && filter.statuses.length > 0) {
      where.push(`status IN (${filter.statuses.map(() => '?').join(', ')})`);
      params.push(...filter.statuses);
    }
    const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const limitSql = filter?.limit ? `LIMIT ${Math.max(1, Math.min(500, filter.limit))}` : '';
    const rows = this.db
      .prepare(`SELECT * FROM video_orders ${whereSql} ORDER BY created_at DESC ${limitSql}`)
      .all(...params) as RawOrderRow[];
    return rows.map(mapOrderRow);
  }

  findActiveOrderByFingerprint(
    nodeId: string,
    inputFingerprint: string,
    scope?: { seriesId: string; episodeId: string; canvasId: string },
  ): VideoOrderRecord | null {
    const row = this.db
      .prepare(
        `SELECT * FROM video_orders
         WHERE node_id = ? AND input_fingerprint = ?
           ${scope ? "AND series_id = ? AND episode_id = ? AND COALESCE(json_extract(payload_json, '$.canvasId'), 'main') = ?" : ''}
           AND status IN ('Prepared', 'Submitted', 'Polling', 'Succeeded', 'TimeoutUnknown')
         ORDER BY created_at DESC LIMIT 1`,
      )
      .get(nodeId, inputFingerprint, ...(scope ? [scope.seriesId, scope.episodeId, scope.canvasId] : [])) as RawOrderRow | undefined;
    return row ? mapOrderRow(row) : null;
  }

  listOrdersByProvider(
    providerId: string,
    statuses: VideoOrderStatus[],
  ): VideoOrderRecord[] {
    if (statuses.length === 0) {
      return [];
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM video_orders
         WHERE provider_id = ? AND status IN (${statuses.map(() => '?').join(', ')})
         ORDER BY created_at ASC`,
      )
      .all(providerId, ...statuses) as RawOrderRow[];
    return rows.map(mapOrderRow);
  }

  // ---- usage_ledger ----

  insertUsage(entry: UsageLedgerEntry): void {
    this.db
      .prepare(
        `INSERT INTO usage_ledger (
          entry_id, series_id, episode_id, order_id, provider_id,
          model_id, modality, duration_ms, estimated_cu, cost_usd, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.entryId,
        entry.seriesId,
        entry.episodeId,
        entry.orderId,
        entry.providerId,
        entry.modelId,
        entry.modality,
        entry.durationMs,
        entry.estimatedCu,
        entry.costUsd,
        entry.createdAt,
      );
  }

  recentRenderTimes(filter: {
    providerId: string; endpointId: string | null; modelId: string; modality: string;
    width: number; height: number; fps: number; lengthFrames: number; workflow: string | null;
  }): Array<{steps:number; durationMs:number}> {
    // Provider totals mix models and machines. Match only finished renders with a receipt.
    return this.db.prepare(
      `SELECT o.steps AS steps, u.duration_ms AS durationMs
       FROM video_orders o JOIN usage_ledger u ON o.order_id = u.order_id
       WHERE o.status = 'Saved' AND u.duration_ms > 0 AND o.steps > 0
         AND o.provider_id = @providerId AND o.endpoint_id IS @endpointId
         AND o.model_id = @modelId AND u.modality = @modality
         AND json_extract(o.payload_json, '$.width') = @width
         AND json_extract(o.payload_json, '$.height') = @height
         AND json_extract(o.payload_json, '$.fps') = @fps
         AND json_extract(o.payload_json, '$.lengthFrames') = @lengthFrames
         AND json_extract(o.payload_json, '$.customWorkflowJson') IS @workflow
       ORDER BY u.created_at DESC LIMIT 30`,
    ).all(filter) as Array<{steps:number; durationMs:number}>;
  }

  getUsageSummary(seriesId?: string): UsageSummary {
    const whereSql = seriesId ? 'WHERE series_id = ?' : '';
    const params = seriesId ? [seriesId] : [];
    const totals = this.db
      .prepare(
        `SELECT COUNT(*) as count,
                COALESCE(SUM(estimated_cu), 0) as cu,
                COALESCE(SUM(cost_usd), 0) as usd,
                COALESCE(SUM(duration_ms), 0) as ms
         FROM usage_ledger ${whereSql}`,
      )
      .get(...params) as { count: number; cu: number; usd: number; ms: number };

    const groupBy = (col: string): UsageBucket[] => {
      const rows = this.db
        .prepare(
          `SELECT COALESCE(${col}, 'unknown') as key,
                  COUNT(*) as count,
                  COALESCE(SUM(estimated_cu), 0) as estimatedCu,
                  COALESCE(SUM(cost_usd), 0) as costUsd,
                  COALESCE(SUM(duration_ms), 0) as durationMs
           FROM usage_ledger ${whereSql}
           GROUP BY ${col}
           ORDER BY costUsd DESC, estimatedCu DESC`,
        )
        .all(...params) as UsageBucket[];
      return rows;
    };

    return {
      totalOrders: totals.count,
      totalEstimatedCu: totals.cu,
      totalCostUsd: totals.usd,
      totalDurationMs: totals.ms,
      bySeries: groupBy('series_id'),
      byEpisode: groupBy('episode_id'),
      byProvider: groupBy('provider_id'),
      byModality: groupBy('modality'),
    };
  }

  // ---- upload_cache ----

  clearEndpointUploads(providerId: string, endpointUrl: string): void {
    this.db.prepare('DELETE FROM upload_cache WHERE provider_id = ? AND endpoint_url = ?')
      .run(providerId, endpointUrl.replace(/\/+$/, ''));
  }

  getUploadCache(
    providerId: string,
    endpointUrl: string,
    sha256: string,
  ): { remoteName: string; subfolder: string; uploadedAt: number } | null {
    const row = this.db
      .prepare(
        `SELECT remote_name, subfolder, uploaded_at FROM upload_cache
         WHERE provider_id = ? AND endpoint_url = ? AND sha256 = ?`,
      )
      .get(providerId, endpointUrl, sha256) as
      | { remote_name: string; subfolder: string; uploaded_at: number }
      | undefined;
    if (!row) {
      return null;
    }
    return {
      remoteName: row.remote_name,
      subfolder: row.subfolder,
      uploadedAt: row.uploaded_at,
    };
  }

  setUploadCache(
    providerId: string,
    endpointUrl: string,
    sha256: string,
    remoteName: string,
    subfolder = '',
  ): void {
    this.db
      .prepare(
        `INSERT INTO upload_cache (provider_id, endpoint_url, sha256, remote_name, subfolder, uploaded_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT (provider_id, endpoint_url, sha256) DO UPDATE SET
           remote_name = excluded.remote_name,
           subfolder = excluded.subfolder,
           uploaded_at = excluded.uploaded_at`,
      )
      .run(providerId, endpointUrl, sha256, remoteName, subfolder, Date.now());
  }

  // ---- provider_configs ----

  listProviders(): ProviderConfigRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM provider_configs ORDER BY kind ASC, label ASC')
      .all() as RawProviderRow[];
    return rows.map(mapProviderRow);
  }

  getProvider(providerId: string): ProviderConfigRecord | null {
    const row = this.db
      .prepare('SELECT * FROM provider_configs WHERE provider_id = ?')
      .get(providerId) as RawProviderRow | undefined;
    return row ? mapProviderRow(row) : null;
  }

  upsertProvider(record: ProviderConfigRecord): void {
    this.db
      .prepare(
        `INSERT INTO provider_configs (provider_id, kind, label, enabled, config_json, secret_ref, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (provider_id) DO UPDATE SET
           kind = excluded.kind,
           label = excluded.label,
           enabled = excluded.enabled,
           config_json = excluded.config_json,
           secret_ref = excluded.secret_ref,
           updated_at = excluded.updated_at`,
      )
      .run(
        record.providerId,
        record.kind,
        record.label,
        record.enabled ? 1 : 0,
        JSON.stringify(record.config),
        record.secretRef,
        record.updatedAt,
      );
  }

  deleteProvider(providerId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM provider_configs WHERE provider_id = ?')
      .run(providerId);
    return info.changes > 0;
  }

  // ---- agent_instances ----

  listAgentInstances(): AgentInstanceRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM agent_instances ORDER BY is_default DESC, adapter_id ASC, label ASC')
      .all() as RawInstanceRow[];
    return rows.map(mapInstanceRow);
  }

  getAgentInstance(instanceId: string): AgentInstanceRecord | null {
    const row = this.db
      .prepare('SELECT * FROM agent_instances WHERE instance_id = ?')
      .get(instanceId) as RawInstanceRow | undefined;
    return row ? mapInstanceRow(row) : null;
  }

  upsertAgentInstance(record: AgentInstanceRecord): void {
    const tx = this.db.transaction(() => {
      if (record.isDefault) {
        this.db.prepare('UPDATE agent_instances SET is_default = 0 WHERE instance_id != ?').run(record.instanceId);
      }
      this.db
        .prepare(
          `INSERT INTO agent_instances (instance_id, adapter_id, label, enabled, is_default, config_json, secret_ref, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT (instance_id) DO UPDATE SET
             adapter_id = excluded.adapter_id,
             label = excluded.label,
             enabled = excluded.enabled,
             is_default = excluded.is_default,
             config_json = excluded.config_json,
             secret_ref = excluded.secret_ref,
             updated_at = excluded.updated_at`,
        )
        .run(
          record.instanceId,
          record.adapterId,
          record.label,
          record.enabled ? 1 : 0,
          record.isDefault ? 1 : 0,
          JSON.stringify(record.config),
          record.secretRef,
          record.updatedAt,
        );
    });
    tx();
  }

  deleteAgentInstance(instanceId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM agent_instances WHERE instance_id = ?')
      .run(instanceId);
    return info.changes > 0;
  }

  // ---- director_threads / runs / events ----

  listThreads(seriesId: string, episodeId?: string | null): DirectorThreadRecord[] {
    if (episodeId !== undefined) {
      const rows = this.db
        .prepare(
          'SELECT * FROM director_threads WHERE series_id = ? AND episode_id IS ? ORDER BY updated_at DESC',
        )
        .all(seriesId, episodeId) as RawThreadRow[];
      return rows.map(mapThreadRow);
    }
    const rows = this.db
      .prepare('SELECT * FROM director_threads WHERE series_id = ? ORDER BY updated_at DESC')
      .all(seriesId) as RawThreadRow[];
    return rows.map(mapThreadRow);
  }

  getThread(threadId: string): DirectorThreadRecord | null {
    const row = this.db
      .prepare('SELECT * FROM director_threads WHERE thread_id = ?')
      .get(threadId) as RawThreadRow | undefined;
    return row ? mapThreadRow(row) : null;
  }

  upsertThread(thread: DirectorThreadRecord): void {
    this.db
      .prepare(
        `INSERT INTO director_threads (
          thread_id, series_id, episode_id, title, instance_id, model_id,
          native_session_id, continuation_key, archived, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (thread_id) DO UPDATE SET
          title = excluded.title,
          instance_id = excluded.instance_id,
          model_id = excluded.model_id,
          native_session_id = excluded.native_session_id,
          continuation_key = excluded.continuation_key,
          archived = excluded.archived,
          updated_at = excluded.updated_at`,
      )
      .run(
        thread.threadId,
        thread.seriesId,
        thread.episodeId,
        thread.title,
        thread.instanceId,
        thread.modelId,
        thread.nativeSessionId,
        thread.continuationKey,
        thread.archived ? 1 : 0,
        thread.createdAt,
        thread.updatedAt,
      );
  }

  deleteThread(threadId: string): boolean {
    const info = this.db
      .prepare('DELETE FROM director_threads WHERE thread_id = ?')
      .run(threadId);
    return info.changes > 0;
  }

  insertRun(run: DirectorRunRecord): void {
    this.db
      .prepare(
        `INSERT INTO director_runs (
          run_id, thread_id, status, prompt_text, turn_binding_json,
          usage_json, error_message, started_at, finished_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        run.runId,
        run.threadId,
        run.status,
        run.promptText,
        JSON.stringify(run.turnBinding),
        run.usage ? JSON.stringify(run.usage) : null,
        run.errorMessage,
        run.startedAt,
        run.finishedAt,
      );
  }

  updateRun(
    runId: string,
    patch: Partial<{
      status: DirectorRunRecord['status'];
      usage: Record<string, unknown> | null;
      errorMessage: string | null;
      finishedAt: number | null;
    }>,
  ): void {
    const existing = this.getRun(runId);
    if (!existing) {
      return;
    }
    this.db
      .prepare(
        `UPDATE director_runs SET status = ?, usage_json = ?, error_message = ?, finished_at = ?
         WHERE run_id = ?`,
      )
      .run(
        patch.status ?? existing.status,
        (patch.usage !== undefined ? patch.usage : existing.usage)
          ? JSON.stringify(patch.usage !== undefined ? patch.usage : existing.usage)
          : null,
        patch.errorMessage !== undefined ? patch.errorMessage : existing.errorMessage,
        patch.finishedAt !== undefined ? patch.finishedAt : existing.finishedAt,
        runId,
      );
  }

  getRun(runId: string): DirectorRunRecord | null {
    const row = this.db
      .prepare('SELECT * FROM director_runs WHERE run_id = ?')
      .get(runId) as RawRunRow | undefined;
    return row ? mapRunRow(row) : null;
  }

  listRuns(threadId: string): DirectorRunRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM director_runs WHERE thread_id = ? ORDER BY started_at ASC')
      .all(threadId) as RawRunRow[];
    return rows.map(mapRunRow);
  }

  appendDirectorEvent(event: {
    threadId: string;
    runId: string;
    kind: string;
    payload: unknown;
    createdAt?: number;
  }): DirectorEventRecord {
    const createdAt = event.createdAt ?? Date.now();
    const info = this.db
      .prepare(
        `INSERT INTO director_events (thread_id, run_id, kind, payload_json, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(event.threadId, event.runId, event.kind, JSON.stringify(event.payload), createdAt);
    return {
      seq: Number(info.lastInsertRowid),
      threadId: event.threadId,
      runId: event.runId,
      kind: event.kind,
      payload: event.payload,
      createdAt,
    };
  }

  listDirectorEvents(
    threadId: string,
    afterSeq = 0,
    limit = 500,
    view: 'raw' | 'panel' | 'dialog' = 'raw',
  ): DirectorEventRecord[] {
    // A real turn can emit hundreds of deltas before a single complete answer.
    // Keep raw paging stable. Panel reloads and context handoffs need the most recent messages.
    const kinds = view === 'dialog'
      ? "AND kind IN ('user-message','assistant-message')"
      : view === 'panel' ? "AND kind IN ('user-message','assistant-message','notice','tool-started')" : '';
    const rows = this.db
      .prepare(
        `SELECT * FROM director_events
         WHERE thread_id = ? AND seq > ? ${kinds}
         ORDER BY seq ${kinds ? 'DESC' : 'ASC'}
         LIMIT ?`,
      )
      .all(threadId, afterSeq, Math.max(1, Math.min(2000, limit))) as RawEventRow[];
    return (kinds ? rows.reverse() : rows).map(mapEventRow);
  }

  hasRunningDirectorRunForEpisode(seriesId: string, episodeId: string): boolean {
    const row = this.db
      .prepare(
        `SELECT 1 AS hit
         FROM director_runs r
         JOIN director_threads t ON r.thread_id = t.thread_id
         WHERE t.series_id = ? AND t.episode_id = ? AND r.status = 'running'
         LIMIT 1`,
      )
      .get(seriesId, episodeId) as { hit: number } | undefined;
    return Boolean(row);
  }

  reassignEpisodeSeries(fromSeriesId: string, toSeriesId: string, episodeId: string): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare('UPDATE video_orders SET series_id = ? WHERE series_id = ? AND episode_id = ?')
        .run(toSeriesId, fromSeriesId, episodeId);
      this.db
        .prepare('UPDATE usage_ledger SET series_id = ? WHERE series_id = ? AND episode_id = ?')
        .run(toSeriesId, fromSeriesId, episodeId);
      this.db
        .prepare('UPDATE director_threads SET series_id = ? WHERE series_id = ? AND episode_id = ?')
        .run(toSeriesId, fromSeriesId, episodeId);
    });
    tx();
  }

  close(): void {
    this.db.close();
  }
}

import { EventEmitter } from 'node:events';
import { isWebSession } from './colab-web';
import type { ColabGpuTier } from './types';

export type PoolSlotStatus = 'stopped' | 'starting' | 'running' | 'error' | 'unknown';

export interface ColabRunnerSession {
  name: string;
  status: PoolSlotStatus;
  gpu: string | null;
  forwardedUrl?: string | null;
  startedAt?: number | null;
  lastActiveAt?: number | null;
}

export interface ColabRunnerLike {
  listSessions(): Promise<ColabRunnerSession[]>;
  getStatus?(name: string): Promise<ColabRunnerSession & { raw?: string }>;
  startSession(opts: {
    name: string;
    gpu: ColabGpuTier;
    highMem?: boolean;
  }): Promise<ColabRunnerSession>;
  stopSession(name: string): Promise<ColabRunnerSession | void>;
}

export interface PoolSlot {
  name: string;
  gpu: string | null;
  status: PoolSlotStatus;
  busy: boolean;
  taskId: string | null;
  startedAt: number | null;
  lastActiveAt: number;
  forwardedUrl: string | null;
}

export interface ColabSessionPoolConfig {
  maxConcurrent: number;
  idleTimeoutMs: number;
  now?: () => number;
}

export interface PickOrStartSessionOptions {
  gpu: string;
  highMem?: boolean;
  preferredName?: string;
}

export interface ColabSessionPoolSnapshot {
  maxConcurrent: number;
  idleTimeoutMs: number;
  slots: PoolSlot[];
}

function isActiveStatus(status: PoolSlotStatus): boolean {
  return status === 'running' || status === 'starting';
}

export class ColabSessionPool extends EventEmitter {
  private readonly runner: ColabRunnerLike;
  private maxConcurrent: number;
  private idleTimeoutMs: number;
  private readonly managed = new Set<string>();
  private pending = Promise.resolve();
  private timer?: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly slots = new Map<string, PoolSlot>();

  constructor(runner: ColabRunnerLike, config: ColabSessionPoolConfig) {
    super();
    this.runner = runner;
    this.maxConcurrent = Math.max(0, Math.floor(config.maxConcurrent));
    this.idleTimeoutMs = Math.max(0, config.idleTimeoutMs);
    this.now = config.now ?? (() => Date.now());
  }

  configure(maxConcurrent: number, idleTimeoutMs: number) {
    this.maxConcurrent = maxConcurrent;
    this.idleTimeoutMs = idleTimeoutMs;
  }

  private exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.pending.then(operation);
    this.pending = result.then(() => {}, () => {});
    return result;
  }

  startWatchdog(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.managed.size) void this.sweepIdleSessions().catch(() => {});
    }, 30_000);
    this.timer.unref?.();
  }

  stopWatchdog(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  forget(name: string): void {
    this.managed.delete(name);
    this.slots.delete(name);
  }

  isBusy(name: string): boolean {
    return this.slots.get(name)?.busy ?? false;
  }

  owns(name: string): boolean {
    return this.managed.has(name);
  }

  private async syncFromRunner(): Promise<void> {
    const remote = await this.runner.listSessions();
    const now = this.now();
    const seen = new Set<string>();

    for (const s of remote) {
      seen.add(s.name);
      if (s.status === 'stopped') this.managed.delete(s.name);
      const prev = this.slots.get(s.name);
      if (prev) {
        const stillActive = isActiveStatus(s.status);
        const becameActive = !isActiveStatus(prev.status) && stillActive;
        this.slots.set(s.name, {
          name: s.name,
          gpu: s.gpu ?? prev.gpu,
          status: s.status,
          busy: stillActive ? prev.busy : false,
          taskId: stillActive ? prev.taskId : null,
          startedAt: s.startedAt ?? prev.startedAt,
          // Keep pool-tracked lastActiveAt while active so runner polls do not mask idleness
          lastActiveAt: becameActive ? (s.lastActiveAt ?? now) : prev.lastActiveAt,
          forwardedUrl: s.forwardedUrl !== undefined ? s.forwardedUrl : prev.forwardedUrl,
        });
      } else {
        this.slots.set(s.name, {
          name: s.name,
          gpu: s.gpu,
          status: s.status,
          busy: false,
          taskId: null,
          startedAt: s.startedAt ?? null,
          lastActiveAt: s.lastActiveAt ?? now,
          forwardedUrl: s.forwardedUrl ?? null,
        });
      }
    }

    for (const [name, prev] of this.slots.entries()) {
      if (!seen.has(name) && prev.status === 'running' && !prev.busy) {
        this.managed.delete(name);
        this.slots.set(name, {
          ...prev,
          status: 'stopped',
          busy: false,
          taskId: null,
          forwardedUrl: null,
        });
      }
    }
  }

  private allocateSessionName(gpu: string, preferredName?: string): string {
    const activeNames = new Set(
      [...this.slots.values()].filter((s) => isActiveStatus(s.status)).map((s) => s.name),
    );
    const trimmedPref = preferredName?.trim();
    if (trimmedPref && !activeNames.has(trimmedPref)) {
      return trimmedPref;
    }
    const slug = gpu.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '') || 'gpu';
    let index = 1;
    while (activeNames.has(`vf-${slug}-${index}`)) {
      index += 1;
    }
    return `vf-${slug}-${index}`;
  }

  pickOrStartSession(opts: PickOrStartSessionOptions, taskId?: string): Promise<PoolSlot> {
    return this.exclusive(async () => {
      const slot = await this.acquire(opts);
      if (taskId) this.markBusy(slot.name, taskId);
      return { ...this.slots.get(slot.name)! };
    });
  }

  /** Browser-owned assignments may only be picked explicitly. Never put them in managed. */
  attachWebSession(name: string, taskId: string): Promise<PoolSlot> {
    return this.exclusive(async () => {
      if (!isWebSession(name)) throw new Error('请选择已发现的网页 GPU');
      await this.syncFromRunner();
      const existing = this.slots.get(name);
      if (existing?.status !== 'running') throw new Error('网页运行时已断开，请刷新后重新选择');
      this.markBusy(name, taskId);
      return { ...existing };
    });
  }

  private async acquire(opts: PickOrStartSessionOptions): Promise<PoolSlot> {
    await this.syncFromRunner();
    const wantedGpu = opts.gpu.trim().toUpperCase();
    const preferred = opts.preferredName?.trim();
    const now = this.now();

    if (preferred && isWebSession(preferred)) throw new Error('请在算力中心使用「接入网页 GPU」');
    if (preferred) {
      const byName = this.slots.get(preferred);
      if (byName?.busy || byName?.status === 'starting') throw new Error(`Colab 会话「${preferred}」正在使用中`);
      if (byName && byName.status === 'running') {
        byName.lastActiveAt = now;
        return { ...byName };
      }
    }

    for (const slot of this.slots.values()) {
      if (!preferred && !isWebSession(slot.name) && slot.status === 'running' && !slot.busy && slot.gpu?.toUpperCase() === wantedGpu) {
        slot.lastActiveAt = now;
        return { ...slot };
      }
    }

    const activeCount = [...this.slots.values()].filter((s) => isActiveStatus(s.status)).length;
    if (activeCount >= this.maxConcurrent) {
      throw new Error(`Colab 会话池已达并发上限 (${this.maxConcurrent})`);
    }

    const name = this.allocateSessionName(opts.gpu, preferred);
    const placeholder: PoolSlot = {
      name,
      gpu: wantedGpu,
      status: 'starting',
      busy: false,
      taskId: null,
      startedAt: now,
      lastActiveAt: now,
      forwardedUrl: null,
    };
    this.slots.set(name, placeholder);

    try {
      const started = await this.runner.startSession({
        name,
        gpu: wantedGpu as ColabGpuTier,
        highMem: opts.highMem,
      });
      const finishTs = this.now();
      const slot: PoolSlot = {
        name: started.name || name,
        gpu: started.gpu ?? wantedGpu,
        status: started.status,
        busy: false,
        taskId: null,
        startedAt: started.startedAt ?? finishTs,
        lastActiveAt: finishTs,
        forwardedUrl: started.forwardedUrl ?? null,
      };
      if (slot.name !== name) {
        this.slots.delete(name);
      }
      this.slots.set(slot.name, slot);
      this.managed.add(slot.name);
      return { ...slot };
    } catch (err) {
      this.slots.delete(name);
      throw err;
    }
  }

  markBusy(name: string, taskId: string): void {
    const slot = this.slots.get(name);
    if (!slot) {
      throw new Error(`未找到 Colab 会话：${name}`);
    }
    if (slot.busy && slot.taskId !== taskId) throw new Error(`Colab 会话「${name}」正在使用中`);
    slot.busy = true;
    slot.taskId = taskId;
    slot.lastActiveAt = this.now();
  }

  markIdle(name: string, taskId?: string): void {
    const slot = this.slots.get(name);
    if (!slot || (taskId && slot.taskId !== taskId)) return;
    slot.busy = false;
    slot.taskId = null;
    slot.lastActiveAt = this.now();
    this.emit('idle', name);
  }

  sweepIdleSessions(): Promise<string[]> {
    return this.exclusive(() => this.sweep());
  }

  private async sweep(): Promise<string[]> {
    await this.syncFromRunner();
    const now = this.now();
    const stopped: string[] = [];

    for (const slot of this.slots.values()) {
      // A session discovered by "colab sessions" may belong to another client.
      if (this.managed.has(slot.name) && slot.status === 'running' && !slot.busy &&
          now - slot.lastActiveAt >= this.idleTimeoutMs) {
        const status = await this.runner.getStatus?.(slot.name);
        if (status && (status.status !== 'running' || /Status:\s*BUSY/i.test(status.raw ?? ''))) continue;
        if (slot.busy || !this.managed.has(slot.name) || now - slot.lastActiveAt < this.idleTimeoutMs) continue;
        slot.busy = true;
        let result;
        try {
          result = await this.runner.stopSession(slot.name);
        } finally {
          slot.busy = false;
        }
        if (result && result.status !== 'stopped') continue;
        this.managed.delete(slot.name);
        slot.status = 'stopped';
        slot.busy = false;
        slot.taskId = null;
        slot.forwardedUrl = null;
        stopped.push(slot.name);
      }
    }

    if (stopped.length > 0) {
      this.emit('swept', [...stopped]);
    }
    return stopped;
  }

  getSnapshot(): ColabSessionPoolSnapshot {
    return {
      maxConcurrent: this.maxConcurrent,
      idleTimeoutMs: this.idleTimeoutMs,
      slots: [...this.slots.values()].map((slot) => ({ ...slot })),
    };
  }
}

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { safeStorage } from 'electron';
import type { SecretStore } from './index';

interface StoredEntry {
  enc: 'safeStorage' | 'plain';
  value: string;
}

export class ElectronSecretStore implements SecretStore {
  private readonly filePath: string;
  private readonly onCorruptEntry?: (ref: string, err: unknown) => void;
  private entries: Record<string, StoredEntry> = {};

  constructor(filePath: string, onCorruptEntry?: (ref: string, err: unknown) => void) {
    this.filePath = filePath;
    this.onCorruptEntry = onCorruptEntry;
    this.load();
  }

  private unreadable = false;
  private pending = Promise.resolve();

  private load(): void {
    if (!existsSync(this.filePath)) return;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        !Object.values(parsed as Record<string, StoredEntry>).every(
          (entry) => entry && ['safeStorage', 'plain'].includes(entry.enc) && typeof entry.value === 'string',
        )
      ) {
        throw new Error('无效的凭据文件');
      }
      this.entries = parsed;
    } catch (error) {
      this.unreadable = true;
      this.onCorruptEntry?.('file', error);
    }
  }

  // The health endpoint must not prompt for Keychain access on startup.
  isEncrypted(): boolean {
    return !this.unreadable && Object.values(this.entries).every((entry) => entry.enc === 'safeStorage');
  }

  private async encryptionAvailable(): Promise<boolean> {
    const available = await safeStorage.isAsyncEncryptionAvailable().catch(() => false);
    return (
      available && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    );
  }

  has(ref: string): boolean {
    return Object.prototype.hasOwnProperty.call(this.entries, ref);
  }

  private async encrypted(value: string): Promise<StoredEntry> {
    if (!(await this.encryptionAvailable())) throw new Error('系统安全密钥环不可用，无法安全保存凭据');
    const bytes = await safeStorage.encryptStringAsync(value);
    return { enc: 'safeStorage', value: bytes.toString('base64') };
  }

  /** Write a new snapshot only after all legacy entries have been encrypted. */
  private update(ref: string, value?: string): Promise<boolean> {
    const result = this.pending.then(async () => {
      if (this.unreadable) throw new Error('凭据文件损坏，已保留原文件，请检查后重试');
      if (value === undefined && !this.has(ref)) return false;
      const next = { ...this.entries };
      if (value === undefined) delete next[ref];
      else next[ref] = await this.encrypted(value);
      for (const [name, entry] of Object.entries(next)) {
        if (entry.enc === 'plain') next[name] = await this.encrypted(entry.value);
      }
      mkdirSync(dirname(this.filePath), { recursive: true });
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600, flag: 'wx' });
      renameSync(tmp, this.filePath);
      this.entries = next;
      return true;
    });
    this.pending = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async get(ref: string): Promise<string | null> {
    await this.pending;
    const entry = this.entries[ref];
    if (!entry) return null;
    try {
      if (entry.enc === 'plain') {
        await this.update(ref, entry.value);
        return entry.value;
      }
      if (!(await this.encryptionAvailable())) throw new Error('系统凭据加密不可用');
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(entry.value, 'base64'));
      return result;
    } catch (err) {
      this.onCorruptEntry?.(ref, err);
      throw new Error('无法解密凭据，请检查系统密钥环或重新配置', { cause: err });
    }
  }

  async set(ref: string, value: string): Promise<void> {
    await this.update(ref, value);
  }

  delete(ref: string): Promise<boolean> {
    return this.update(ref);
  }
}

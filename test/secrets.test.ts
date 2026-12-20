import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { ElectronSecretStore } from '../src/main/secrets/electron';

const keyring = vi.hoisted(() => ({ available: true, probes: 0 }));
vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => keyring.available,
    isAsyncEncryptionAvailable: async () => {
      keyring.probes++;
      return keyring.available;
    },
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptStringAsync: async (s: string) => Buffer.from(s.split('').reverse().join('')),
    decryptStringAsync: async (b: Buffer) => ({
      result: b.toString().split('').reverse().join(''),
      shouldReEncrypt: false,
    }),
  },
}));
const dirs: string[] = [];
function location() {
  const root = mkdtempSync(join(tmpdir(), 'vf-keyring-'));
  dirs.push(root);
  return join(root, 'keys.json');
}
afterEach(() => {
  keyring.available = true;
  keyring.probes = 0;
  vi.unstubAllEnvs();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

it('密钥环不可用时不允许环境变量开启明文保存', async () => {
  const path = location();
  keyring.available = false;
  vi.stubEnv('VIDEOFLOW_PLAINTEXT_SECRETS', '1');
  const store = new ElectronSecretStore(path);
  await expect(async () => store.set('api', 'sample-fixture')).rejects.toThrow('密钥环');
  expect(existsSync(path)).toBe(false);
});
it('加密迁移旧凭据，再次打开能读取，损坏的凭据文件不会被覆盖', async () => {
  const path = location();
  writeFileSync(path, JSON.stringify({ old: { enc: 'plain', value: 'old-fixture' } }));
  const store = new ElectronSecretStore(path);
  await store.set('current', 'new-fixture');
  expect(readFileSync(path, 'utf8')).not.toContain('fixture');
  const reopened = new ElectronSecretStore(path);
  expect(await reopened.get('old')).toBe('old-fixture');
  expect(await reopened.get('current')).toBe('new-fixture');
  writeFileSync(path, '{bad');
  const corrupt = new ElectronSecretStore(path);
  await expect(async () => corrupt.set('x', 'sample')).rejects.toThrow('凭据');
  expect(readFileSync(path, 'utf8')).toBe('{bad');
});

it('启动读取存储状态不唤起系统钥匙串，只有主动使用凭据才访问密钥环', async () => {
  const path = location();
  writeFileSync(path, JSON.stringify({ old: { enc: 'plain', value: 'old-fixture' } }));
  const store = new ElectronSecretStore(path);
  expect(await store.isEncrypted()).toBe(false);
  expect(keyring.probes).toBe(0);
  await store.set('current', 'new-fixture');
  expect(keyring.probes).toBeGreaterThan(0);
  keyring.probes = 0;
  const reopened = new ElectronSecretStore(path);
  expect(await reopened.isEncrypted()).toBe(true);
  expect(keyring.probes).toBe(0);
});

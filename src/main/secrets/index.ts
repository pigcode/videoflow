export interface SecretStore {
  get(ref: string): Promise<string | null> | string | null;
  set(ref: string, value: string): Promise<void> | void;
  delete(ref: string): Promise<boolean> | boolean;
  has(ref: string): boolean;
  /** True when all stored entries are encrypted. This must be side-effect free. */
  isEncrypted(): boolean;
}

export class MemorySecretStore implements SecretStore {
  private readonly map = new Map<string, string>();

  get(ref: string): string | null {
    return this.map.get(ref) ?? null;
  }

  set(ref: string, value: string): void {
    this.map.set(ref, value);
  }

  delete(ref: string): boolean {
    return this.map.delete(ref);
  }

  has(ref: string): boolean {
    return this.map.has(ref);
  }

  isEncrypted(): boolean {
    return true;
  }
}

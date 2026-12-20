import { createHash } from 'node:crypto';
import { openSync, closeSync, readSync, readFileSync, statSync } from 'node:fs';
import { resolveAssetAbsPath } from '../studio/store';

const cache = new Map<string, { stat: string; value: string }>();
const MB = 1024 * 1024;
const imageFile = /[.](png|jpe?g|webp)$/i;
export function frameDigest(root: string, rel?: string | null) {
  return rel && imageFile.test(rel) ? mediaVersion(root, rel) : null;
}

/** Images are hashed in full. Take IDs and output digests are also in the
 * approval key. Sample large external media so restoring an archive keeps its
 * reviews and opening a long timeline never reads whole movies on the UI thread. */
export function mediaVersion(root: string, rel?: string | null) {
  if (!rel) return null;
  try {
    const path = resolveAssetAbsPath(root, rel);
    const s = statSync(path, { bigint: true });
    const size = Number(s.size);
    if (!s.isFile() || !size || (imageFile.test(rel) && size > 64 * MB)) return null;
    const marker = [s.ino, s.size, s.mtimeNs, s.ctimeNs].join('-');
    const prior = cache.get(path);
    if (prior?.stat === marker) return prior.value;
    const hash = createHash('sha256');
    if (imageFile.test(rel) || size <= MB) hash.update(readFileSync(path));
    else {
      const sample = Buffer.alloc(64 * 1024);
      const file = openSync(path, 'r');
      try {
        hash.update(String(size));
        for (let i = 0; i < 5; i++) {
          const offset = Math.floor(((size - sample.length) * i) / 4);
          const read = readSync(file, sample, 0, sample.length, offset);
          hash.update(sample.subarray(0, read));
        }
      } finally {
        closeSync(file);
      }
    }
    const value = hash.digest('hex');
    if (cache.size >= 512) cache.delete(cache.keys().next().value!);
    cache.set(path, { stat: marker, value });
    return value;
  } catch {
    return null;
  }
}

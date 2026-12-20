import { realpathSync, statSync } from 'node:fs';
import { extname, resolve, sep } from 'node:path';

export interface ResolvedMediaFile {
  filePath: string;
  mimeType: string;
  size: number;
}

const MIME_BY_EXT: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.wav': 'audio/wav',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.srt': 'text/plain; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export function guessMimeType(filePath: string): string {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

export function resolveMediaFilePath(
  requestUrl: string,
  lookupSeriesRoot: (seriesId: string) => string | null,
): ResolvedMediaFile | { errorStatus: number; errorMessage: string } {
  // Inspect raw path before WHATWG URL normalization collapses dot-segments (%2e%2e / ..)
  const schemeSep = requestUrl.indexOf('://');
  if (schemeSep >= 0) {
    const afterScheme = requestUrl.slice(schemeSep + 3);
    const slashIdx = afterScheme.indexOf('/');
    if (slashIdx >= 0) {
      const rawPathWithQuery = afterScheme.slice(slashIdx + 1);
      const rawPath = rawPathWithQuery.split(/[?#]/, 1)[0];
      const segments = rawPath.split('/');
      if (
        segments.some(
          (seg) =>
            /^(?:\.\.|%2e%2e|%2e\.|\.%2e)$/i.test(seg) ||
            /%2f|%5c|\\/i.test(seg),
        )
      ) {
        return { errorStatus: 403, errorMessage: 'Path traversal rejected' };
      }
    }
  }

  let parsed: URL;
  try {
    parsed = new URL(requestUrl);
  } catch {
    return { errorStatus: 400, errorMessage: 'Invalid media URL' };
  }
  if (parsed.protocol !== 'videoflow-media:') {
    return { errorStatus: 400, errorMessage: 'Unsupported protocol' };
  }
  if (parsed.hostname.toLowerCase() !== 'series') {
    return { errorStatus: 400, errorMessage: 'Invalid media host' };
  }

  const rawParts = parsed.pathname.split('/').filter((s) => s.length > 0);
  if (rawParts.length < 2) {
    return { errorStatus: 400, errorMessage: 'Missing seriesId or relative path' };
  }

  let seriesId: string;
  let relParts: string[];
  try {
    seriesId = decodeURIComponent(rawParts[0]);
    relParts = rawParts.slice(1).map(decodeURIComponent);
  } catch {
    return { errorStatus: 400, errorMessage: 'Malformed URL encoding' };
  }

  if (
    seriesId.includes('\0') ||
    relParts.some((seg) => seg.includes('\0') || seg === '..' || seg.includes('/') || seg.includes('\\'))
  ) {
    return { errorStatus: 403, errorMessage: 'Path traversal rejected' };
  }

  const rawRoot = lookupSeriesRoot(seriesId);
  if (!rawRoot) {
    return { errorStatus: 404, errorMessage: 'Series not registered' };
  }

  let realRoot: string;
  let realTarget: string;
  try {
    realRoot = realpathSync(rawRoot);
    const candidate = resolve(realRoot, ...relParts);
    realTarget = realpathSync(candidate);
  } catch {
    return { errorStatus: 404, errorMessage: 'Media file not found' };
  }

  if (realTarget !== realRoot && !realTarget.startsWith(realRoot + sep)) {
    return { errorStatus: 403, errorMessage: 'Resolved path escapes series root' };
  }

  const st = statSync(realTarget);
  if (!st.isFile()) {
    return { errorStatus: 404, errorMessage: 'Target is not a file' };
  }

  return {
    filePath: realTarget,
    mimeType: guessMimeType(realTarget),
    size: st.size,
  };
}

export function parseByteRange(
  rangeHeader: string | null,
  fileSize: number,
): { start: number; end: number } | 'none' | 'invalid' {
  if (!rangeHeader) {
    return 'none';
  }
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) {
    return 'invalid';
  }
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) {
    return 'invalid';
  }
  if (fileSize <= 0) {
    return 'invalid';
  }
  if (!rawStart) {
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) {
      return 'invalid';
    }
    const start = Math.max(0, fileSize - suffix);
    return { start, end: fileSize - 1 };
  }
  const start = Number(rawStart);
  const end = rawEnd ? Math.min(Number(rawEnd), fileSize - 1) : fileSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= fileSize) {
    return 'invalid';
  }
  return { start, end };
}

import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { protocol } from 'electron';
import type { VideoFlowDb } from '../db';
import { parseByteRange, resolveMediaFilePath } from './media-path';

export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: 'videoflow-media',
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        stream: true,
        corsEnabled: true,
      },
    },
  ]);
}

export function registerMediaProtocol(db: VideoFlowDb): void {
  protocol.handle('videoflow-media', (request) => {
    const resolved = resolveMediaFilePath(request.url, (seriesId) => {
      return db.getSeries(seriesId)?.rootPath ?? null;
    });
    if ('errorStatus' in resolved) {
      return new Response(resolved.errorMessage, { status: resolved.errorStatus });
    }

    const { filePath, mimeType, size } = resolved;
    const range = parseByteRange(request.headers.get('range'), size);

    if (range === 'invalid') {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: {
          'content-range': `bytes */${size}`,
          'accept-ranges': 'bytes',
        },
      });
    }

    if (range === 'none') {
      const nodeStream = createReadStream(filePath);
      const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
      return new Response(webStream, {
        status: 200,
        headers: {
          'content-type': mimeType,
          'content-length': String(size),
          'accept-ranges': 'bytes',
          'cache-control': 'no-cache',
        },
      });
    }

    const { start, end } = range;
    const chunkSize = end - start + 1;
    const nodeStream = createReadStream(filePath, { start, end });
    const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
    return new Response(webStream, {
      status: 206,
      headers: {
        'content-type': mimeType,
        'content-length': String(chunkSize),
        'content-range': `bytes ${start}-${end}/${size}`,
        'accept-ranges': 'bytes',
        'cache-control': 'no-cache',
      },
    });
  });
}

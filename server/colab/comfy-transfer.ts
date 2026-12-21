import { setTimeout as delay } from 'node:timers/promises';
import { loopbackFetch } from '../loopback-fetch.ts';

export type ComfyFetcher = (url: string, init: RequestInit) => Promise<Response>;

function isLoopbackHttpUrl(url: string): boolean {
  try {
    const target = new URL(url);
    return (
      target.protocol === 'http:' &&
      target.hostname === '127.0.0.1' &&
      !target.username &&
      !target.password
    );
  } catch (err) {
    // fail-closed: Non-URL or malformed input never uses the loopback HTTP helper.
    void err;
    return false;
  }
}

function withConnectionClose(headers: Record<string, string>): Record<string, string> {
  return { ...headers, Connection: 'close' };
}

function mergeTimeoutSignal(parent: AbortSignal | undefined, timeoutMs: number): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}

function isPermanentHttpStatus(status: number): boolean {
  return status >= 400 && status < 500 && status !== 408 && status !== 429;
}

async function readChunkWithInactivity<T>(
  reader: ReadableStreamDefaultReader<T>,
  inactivityMs: number,
  deadlineAt: number,
  parentSignal?: AbortSignal,
): Promise<ReadableStreamReadResult<T>> {
  const remainingMs = deadlineAt - Date.now();
  if (remainingMs <= 0) {
    throw new Error('Download stalled waiting for data from local server');
  }
  const waitMs = Math.max(1, Math.min(inactivityMs, remainingMs));
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error('Download stalled waiting for data from local server'));
    }, waitMs);
    if (parentSignal) {
      onAbort = () => reject(parentSignal.reason ?? new Error('Local generation cancelled'));
      if (parentSignal.aborted) {
        onAbort();
      } else {
        parentSignal.addEventListener('abort', onAbort, { once: true });
      }
    }
  });
  try {
    return await Promise.race([reader.read(), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
    if (parentSignal && onAbort) {
      parentSignal.removeEventListener('abort', onAbort);
    }
  }
}

export async function pollComfyHistory(opts: {
  baseUrl: string;
  promptId: string;
  headers: Record<string, string>;
  signal?: AbortSignal;
  fetcher: ComfyFetcher;
  extractOutputs: (entry: Record<string, unknown>, preferImages?: boolean) => unknown[];
  preferImages?: boolean;
  onProgress?: (status: string) => void | Promise<void>;
  deadlineMs?: number;
  pollTimeoutMs?: number;
  maxConsecutiveErrors?: number;
  initialDelayMs?: number;
  maxDelayMs?: number;
}): Promise<Record<string, unknown>> {
  const url = `${opts.baseUrl}/history/${encodeURIComponent(opts.promptId)}`;
  const deadline = Date.now() + (opts.deadlineMs ?? 30 * 60_000);
  const pollTimeoutMs = opts.pollTimeoutMs ?? 20_000;
  const maxConsecutiveErrors = opts.maxConsecutiveErrors ?? 8;
  const maxDelayMs = opts.maxDelayMs ?? 2_500;
  const requestHeaders = withConnectionClose(opts.headers);
  let pollDelayMs = opts.initialDelayMs ?? 150;
  let consecutiveErrors = 0;
  let useLoopbackFallback = false;

  while (Date.now() < deadline) {
    if (opts.signal?.aborted) {
      throw new Error('Local generation cancelled by user');
    }

    let histRes: Response | null = null;
    try {
      const doFetch: ComfyFetcher =
        useLoopbackFallback && isLoopbackHttpUrl(url) ? loopbackFetch : opts.fetcher;
      histRes = await doFetch(url, {
        method: 'GET',
        headers: requestHeaders,
        signal: mergeTimeoutSignal(opts.signal, pollTimeoutMs),
      });
    } catch (err) {
      if (opts.signal?.aborted) {
        throw new Error('Local generation cancelled by user');
      }
      consecutiveErrors += 1;
      if (isLoopbackHttpUrl(url)) {
        useLoopbackFallback = true;
      }
      if (consecutiveErrors >= maxConsecutiveErrors) {
        throw err;
      }
      await opts.onProgress?.(`Reconnecting to local server (${opts.promptId})...`);
      const backoffMs = Math.min(maxDelayMs, 500 * consecutiveErrors);
      await delay(backoffMs, undefined, { signal: opts.signal }).catch(() => {
        throw new Error('Local generation cancelled');
      });
      continue;
    }

    consecutiveErrors = 0;
    if (histRes.ok) {
      let histJson: Record<string, Record<string, unknown>> | null = null;
      try {
        histJson = (await histRes.json()) as Record<string, Record<string, unknown>>;
      } catch (err) {
        if (opts.signal?.aborted) {
          throw new Error('Local generation cancelled by user');
        }
        // fail-open: Transient truncated JSON over SSH tunnel; retry on next poll.
        void err;
        await delay(Math.min(maxDelayMs, 500), undefined, { signal: opts.signal }).catch(() => {
          throw new Error('Local generation cancelled');
        });
        continue;
      }
      const entry = histJson?.[opts.promptId];
      if (entry && typeof entry === 'object') {
        const statusObj = entry.status as
          | { status_str?: string; completed?: boolean; messages?: unknown[] }
          | undefined;
        const statusStr = statusObj?.status_str?.toLowerCase();
        if (statusStr === 'error' || statusStr === 'failed') {
          throw new Error(
            `Local generation failed (${opts.promptId}): ${JSON.stringify(statusObj?.messages ?? statusObj)}`,
          );
        }
        const items = opts.extractOutputs(entry, opts.preferImages);
        if (statusObj?.completed === true || statusStr === 'success' || items.length > 0) {
          return entry;
        }
      }
    }

    await opts.onProgress?.(`Generating locally (${opts.promptId})...`);
    await delay(pollDelayMs, undefined, { signal: opts.signal }).catch(() => {
      throw new Error('Local generation cancelled');
    });
    pollDelayMs = Math.min(maxDelayMs, Math.round(pollDelayMs * 1.6));
  }

  throw new Error(`Local generation timed out waiting for job ${opts.promptId}`);
}

export async function downloadComfyOutputWithRetry(opts: {
  url: string;
  headers: Record<string, string>;
  signal?: AbortSignal;
  fetcher: ComfyFetcher;
  onResponseError: (status: number) => Error;
  maxAttempts?: number;
  headerTimeoutMs?: number;
  chunkInactivityMs?: number;
  maxAttemptMs?: number;
  retryBaseDelayMs?: number;
}): Promise<{ buffer: Buffer; contentType: string | null }> {
  const maxAttempts = opts.maxAttempts ?? 4;
  const headerTimeoutMs = opts.headerTimeoutMs ?? 30_000;
  const chunkInactivityMs = opts.chunkInactivityMs ?? 25_000;
  const maxAttemptMs = opts.maxAttemptMs ?? 300_000;
  const retryBaseDelayMs = opts.retryBaseDelayMs ?? 500;
  const requestHeaders = withConnectionClose(opts.headers);
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    opts.signal?.throwIfAborted();
    const doFetch: ComfyFetcher =
      attempt > 1 && isLoopbackHttpUrl(opts.url) ? loopbackFetch : opts.fetcher;
    const attemptController = new AbortController();
    const headerTimer = setTimeout(() => {
      attemptController.abort(new DOMException('Download headers timed out', 'TimeoutError'));
    }, headerTimeoutMs);
    const reqSignal = opts.signal
      ? AbortSignal.any([opts.signal, attemptController.signal])
      : attemptController.signal;
    const deadlineAt = Date.now() + maxAttemptMs;
    try {
      const res = await doFetch(opts.url, {
        method: 'GET',
        headers: requestHeaders,
        signal: reqSignal,
      });
      clearTimeout(headerTimer);
      if (!res.ok) {
        await res.body?.cancel();
        const err = opts.onResponseError(res.status);
        if (isPermanentHttpStatus(res.status)) {
          throw Object.assign(err, { _nonRetryable: true });
        }
        throw err;
      }

      const contentLengthHeader = res.headers.get('content-length');
      const expectedLength =
        contentLengthHeader && /^\d+$/.test(contentLengthHeader.trim())
          ? Number.parseInt(contentLengthHeader.trim(), 10)
          : 0;
      const contentType = res.headers.get('content-type');

      let buffer: Buffer;
      if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        try {
          for (;;) {
            const { done, value } = await readChunkWithInactivity(
              reader,
              chunkInactivityMs,
              deadlineAt,
              opts.signal,
            );
            if (done) break;
            if (value) chunks.push(value);
          }
        } catch (err) {
          attemptController.abort(err instanceof Error ? err : undefined);
          await Promise.race([
            reader.cancel().catch((cancelErr: unknown) => {
              // fail-open: Stream already errored or aborted; keep the primary read failure.
              void cancelErr;
            }),
            delay(200),
          ]);
          throw err;
        }
        buffer = Buffer.concat(chunks);
      } else {
        buffer = Buffer.from(await res.arrayBuffer());
      }

      if (expectedLength > 0 && buffer.length < expectedLength) {
        throw new Error(
          `Incomplete download from local server (${buffer.length}/${expectedLength} bytes)`,
        );
      }
      return { buffer, contentType };
    } catch (err) {
      clearTimeout(headerTimer);
      attemptController.abort();
      opts.signal?.throwIfAborted();
      if (
        err &&
        typeof err === 'object' &&
        (err as { _nonRetryable?: boolean })._nonRetryable
      ) {
        throw err;
      }
      lastError = err;
      if (attempt >= maxAttempts) {
        throw err;
      }
      const waitMs = retryBaseDelayMs * Math.pow(2, attempt - 1);
      await delay(waitMs, undefined, { signal: opts.signal });
    }
  }

  throw lastError instanceof Error
    ? lastError
    : new Error('Failed to download output from local server');
}

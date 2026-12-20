import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';

const COMFY_EVENT_PREVIEW_IMAGE = 1;
const COMFY_IMAGE_TYPE_JPEG = 1;
const COMFY_IMAGE_TYPE_PNG = 2;
const COMFY_BINARY_HEADER_BYTES = 8;

export interface ComfyBinaryPreview {
  mimeType: 'image/jpeg' | 'image/png';
  dataUrl: string;
}

export interface ComfyProgressEvent {
  type: 'progress';
  value: number;
  max: number;
  promptId?: string;
  node?: string;
}

export interface ComfyExecutingEvent {
  type: 'executing';
  node: string | null;
  promptId?: string;
}

export interface ComfyExecutionErrorEvent {
  type: 'execution_error';
  promptId?: string;
  message: string;
}

export type ComfyWsEvent =
  | ComfyProgressEvent
  | ComfyExecutingEvent
  | ComfyExecutionErrorEvent;

export interface ComfyPreviewEvent {
  type: 'preview';
  mimeType: 'image/jpeg' | 'image/png';
  dataUrl: string;
}

export type ComfyMonitorEvent = ComfyWsEvent | ComfyPreviewEvent;

export interface ComfyWebSocketLike {
  binaryType?: string;
  readonly readyState?: number;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener?(type: string, listener: (event: unknown) => void): void;
}

export type ComfyWebSocketCtor = new (url: string) => ComfyWebSocketLike;

export interface ComfyWsMonitorOptions {
  baseUrl: string;
  clientId?: string;
  WebSocketCtor?: ComfyWebSocketCtor;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readOptionalString(record: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string') return val;
  }
  return undefined;
}

export function buildComfyWsUrl(baseUrl: string, clientId: string): string {
  const parsed = new URL(baseUrl);
  if (parsed.protocol === 'http:') {
    parsed.protocol = 'ws:';
  } else if (parsed.protocol === 'https:') {
    parsed.protocol = 'wss:';
  } else if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
    throw new Error(`不支持的 ComfyUI 地址协议：${parsed.protocol}`);
  }
  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = `${trimmedPath}/ws`;
  parsed.search = `?clientId=${encodeURIComponent(clientId)}`;
  parsed.hash = '';
  return parsed.toString();
}

export function parseComfyBinaryPreview(buf: ArrayBuffer | Uint8Array): ComfyBinaryPreview | null {
  const view =
    buf instanceof Uint8Array
      ? new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
      : new DataView(buf);

  if (view.byteLength < COMFY_BINARY_HEADER_BYTES + 1) {
    return null;
  }

  const eventType = view.getUint32(0, false);
  if (eventType !== COMFY_EVENT_PREVIEW_IMAGE) {
    return null;
  }

  const imageType = view.getUint32(4, false);
  const mimeType =
    imageType === COMFY_IMAGE_TYPE_JPEG
      ? 'image/jpeg'
      : imageType === COMFY_IMAGE_TYPE_PNG
        ? 'image/png'
        : null;
  if (!mimeType) {
    return null;
  }

  const payload = Buffer.from(
    view.buffer,
    view.byteOffset + COMFY_BINARY_HEADER_BYTES,
    view.byteLength - COMFY_BINARY_HEADER_BYTES,
  );
  return {
    mimeType,
    dataUrl: `data:${mimeType};base64,${payload.toString('base64')}`,
  };
}

export function parseComfyTextMessage(raw: string): ComfyWsEvent | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') {
    return null;
  }
  const data = isRecord(parsed.data) ? parsed.data : null;
  if (!data) {
    return null;
  }

  const promptId = readOptionalString(data, 'prompt_id', 'promptId');

  if (parsed.type === 'progress') {
    if (
      typeof data.value !== 'number' ||
      !Number.isFinite(data.value) ||
      typeof data.max !== 'number' ||
      !Number.isFinite(data.max)
    ) {
      return null;
    }
    const node = readOptionalString(data, 'node');
    const event: ComfyProgressEvent = { type: 'progress', value: data.value, max: data.max };
    if (promptId !== undefined) event.promptId = promptId;
    if (node !== undefined) event.node = node;
    return event;
  }

  if (parsed.type === 'executing') {
    if (data.node !== null && typeof data.node !== 'string') {
      return null;
    }
    const event: ComfyExecutingEvent = { type: 'executing', node: data.node };
    if (promptId !== undefined) event.promptId = promptId;
    return event;
  }

  if (parsed.type === 'execution_error') {
    const message =
      readOptionalString(data, 'exception_message', 'message', 'exception_type') ??
      'ComfyUI execution error';
    const event: ComfyExecutionErrorEvent = { type: 'execution_error', message };
    if (promptId !== undefined) event.promptId = promptId;
    return event;
  }

  return null;
}

export class ComfyWsMonitor extends EventEmitter {
  readonly baseUrl: string;
  readonly clientId: string;
  readonly url: string;
  private readonly WebSocketCtor: ComfyWebSocketCtor | undefined;
  private ws: ComfyWebSocketLike | null = null;
  private connected = false;

  constructor(opts: ComfyWsMonitorOptions) {
    super();
    this.baseUrl = opts.baseUrl;
    this.clientId = opts.clientId?.trim() || randomUUID();
    this.url = buildComfyWsUrl(this.baseUrl, this.clientId);
    this.WebSocketCtor = opts.WebSocketCtor;
  }

  private resolveWebSocketCtor(): ComfyWebSocketCtor {
    if (this.WebSocketCtor) return this.WebSocketCtor;
    const builtin = (globalThis as { WebSocket?: unknown }).WebSocket;
    if (typeof builtin !== 'function') {
      throw new Error('当前运行时不支持内置 WebSocket');
    }
    return builtin as ComfyWebSocketCtor;
  }

  connect(): void {
    if (this.ws) return;
    const Ctor = this.resolveWebSocketCtor();
    const ws = new Ctor(this.url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;
    this.connected = false;

    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.connected = true;
      this.emit('open');
    });

    ws.addEventListener('message', (event: unknown) => {
      if (this.ws !== ws) return;
      const payload = isRecord(event) ? event.data : undefined;
      if (typeof payload === 'string') {
        const parsed = parseComfyTextMessage(payload);
        if (parsed) this.emit('event', parsed);
        return;
      }
      if (payload instanceof ArrayBuffer) {
        const preview = parseComfyBinaryPreview(payload);
        if (preview) {
          this.emit('event', { type: 'preview', ...preview } satisfies ComfyPreviewEvent);
        }
        return;
      }
      if (ArrayBuffer.isView(payload)) {
        const view = new Uint8Array(payload.buffer, payload.byteOffset, payload.byteLength);
        const preview = parseComfyBinaryPreview(view);
        if (preview) {
          this.emit('event', { type: 'preview', ...preview } satisfies ComfyPreviewEvent);
        }
        return;
      }
      if (typeof Blob !== 'undefined' && payload instanceof Blob) {
        void payload.arrayBuffer().then((ab) => {
          if (this.ws !== ws) return;
          const preview = parseComfyBinaryPreview(ab);
          if (preview) {
            this.emit('event', { type: 'preview', ...preview } satisfies ComfyPreviewEvent);
          }
        });
      }
    });

    ws.addEventListener('close', () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      this.emit('close');
    });

    ws.addEventListener('error', (err: unknown) => {
      if (this.ws !== ws) return;
      if (this.listenerCount('error') > 0) {
        this.emit('error', err);
      }
    });
  }

  close(): void {
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    if (ws) {
      ws.close();
    }
  }

  isConnected(): boolean {
    return this.connected;
  }
}

export async function interruptComfyPrompt(
  baseUrl: string,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number }> {
  const url = `${baseUrl.replace(/\/+$/, '')}/interrupt`;
  const res = await fetchImpl(url, { method: 'POST' });
  return { ok: res.ok, status: res.status };
}

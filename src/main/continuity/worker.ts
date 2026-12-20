import { parentPort, workerData } from 'node:worker_threads';
import { scanMedia, type ScanSpec } from './scan';
const abort = new AbortController();
parentPort?.once('message', () => abort.abort());
scanMedia(workerData as ScanSpec, abort.signal)
  .then(
    (report) => parentPort?.postMessage({ report }),
    (error) => parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) }),
  )
  .finally(() => parentPort?.close());

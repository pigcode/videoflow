import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export type RemakeShotStatus = 'pending' | 'approved' | 'skip';

export interface RemakeShot {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  durationSec: number;
  keyframeRelPath?: string | null;
  notes: string;
  promptDraft: string;
  status: RemakeShotStatus;
}

export interface RemakeDocument {
  schemaVersion: 1;
  episodeId: string;
  sourceVideoRelPath: string | null;
  threshold: number;
  shots: RemakeShot[];
  updatedAt: string;
}

export interface CompiledRemakeEdge {
  fromNodeId: string;
  fromChannel: 'Video';
  toNodeId: string;
  toChannel: 'Video';
}

export interface CompiledRemakeCanvas {
  nodes: Array<Record<string, unknown>>;
  edges: CompiledRemakeEdge[];
}

const DEFAULT_THRESHOLD = 0.35;
const DEFAULT_FPS = 24;
const MIN_LENGTH_FRAMES = 12;
const REMAKE_FILENAME = 'remake.json';

function roundSec(value: number): number {
  return Math.round(value * 1000) / 1000;
}

async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${randomUUID()}.tmp`;
  const fh = await open(tmpPath, 'w');
  try {
    await fh.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => {});
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  await fh.close();
  try {
    await rename(tmpPath, filePath);
  } catch (err) {
    await rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

export function createDefaultRemakeDocument(episodeId: string): RemakeDocument {
  return {
    schemaVersion: 1,
    episodeId,
    sourceVideoRelPath: null,
    threshold: DEFAULT_THRESHOLD,
    shots: [],
    updatedAt: new Date().toISOString(),
  };
}

export function buildRemakeShots(
  cutTimestamps: number[],
  totalDurationSec: number,
  minShotSec = 0.5,
): RemakeShot[] {
  if (!Number.isFinite(totalDurationSec) || totalDurationSec <= 0) {
    return [];
  }
  const total = roundSec(totalDurationSec);
  if (total <= 0) {
    return [];
  }
  const minDur = Number.isFinite(minShotSec) && minShotSec > 0 ? minShotSec : 0;

  const uniqueCuts = new Set<number>();
  for (const raw of cutTimestamps) {
    if (!Number.isFinite(raw)) {
      continue;
    }
    const cut = roundSec(raw);
    if (cut > 0 && cut < total) {
      uniqueCuts.add(cut);
    }
  }
  const boundaries = [0, ...Array.from(uniqueCuts).sort((a, b) => a - b), total];

  const segments: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    segments.push({ start: boundaries[i], end: boundaries[i + 1] });
  }

  while (segments.length > 1) {
    let shortestIdx = -1;
    let shortestDur = Number.POSITIVE_INFINITY;
    for (let i = 0; i < segments.length; i += 1) {
      const dur = segments[i].end - segments[i].start;
      if (dur < minDur - 1e-9 && dur < shortestDur) {
        shortestDur = dur;
        shortestIdx = i;
      }
    }
    if (shortestIdx === -1) {
      break;
    }
    if (shortestIdx === 0) {
      segments[1].start = segments[0].start;
    } else if (shortestIdx === segments.length - 1) {
      segments[shortestIdx - 1].end = segments[shortestIdx].end;
    } else {
      const prevDur = segments[shortestIdx - 1].end - segments[shortestIdx - 1].start;
      const nextDur = segments[shortestIdx + 1].end - segments[shortestIdx + 1].start;
      if (prevDur <= nextDur) {
        segments[shortestIdx - 1].end = segments[shortestIdx].end;
      } else {
        segments[shortestIdx + 1].start = segments[shortestIdx].start;
      }
    }
    segments.splice(shortestIdx, 1);
  }

  return segments.map((seg, idx) => {
    const index = idx + 1;
    const startSec = roundSec(seg.start);
    const endSec = roundSec(seg.end);
    return {
      id: `remake-shot-${String(index).padStart(3, '0')}`,
      index,
      startSec,
      endSec,
      durationSec: roundSec(endSec - startSec),
      keyframeRelPath: null,
      notes: '',
      promptDraft: '',
      status: 'pending',
    };
  });
}

export function compileRemakeToCanvasNodes(
  doc: RemakeDocument,
  fps = DEFAULT_FPS,
): CompiledRemakeCanvas {
  const approved = doc.shots
    .filter((shot) => shot.status === 'approved')
    .sort((a, b) => a.index - b.index);

  if (approved.length === 0) {
    return { nodes: [], edges: [] };
  }

  const safeFps = Number.isFinite(fps) && fps > 0 ? fps : DEFAULT_FPS;
  const baseX = 120;
  const baseY = 120;
  const nodeW = 300;
  const nodeH = 220;
  const stepX = 340;
  const padX = 40;
  const padTop = 64;
  const padBottom = 40;

  const frameId = 'remake-frame';
  const editorId = 'remake-editor';
  const frameX = baseX - padX;
  const frameY = baseY - padTop;
  const frameWidth = padX * 2 + (approved.length - 1) * stepX + nodeW;
  const frameHeight = padTop + nodeH + padBottom;

  const nodes: Array<Record<string, unknown>> = [
    {
      id: frameId,
      kind: 'Frame',
      title: '拉片重拍分镜组',
      position: { x: frameX, y: frameY },
      prompt: '',
      frame: {
        width: frameWidth,
        height: frameHeight,
        color: '#2b2b2b',
      },
      takes: [],
      status: 'idle',
      stale: false,
    },
  ];
  const edges: CompiledRemakeEdge[] = [];
  const usedIds = new Set<string>([frameId, editorId]);

  for (let i = 0; i < approved.length; i += 1) {
    const shot = approved[i];
    let nodeId = `remake-video-${shot.id}`;
    if (usedIds.has(nodeId)) {
      nodeId = `${nodeId}-${i + 1}`;
    }
    usedIds.add(nodeId);

    const lengthFrames = Math.max(MIN_LENGTH_FRAMES, Math.round(shot.durationSec * safeFps));
    const firstFrame = shot.keyframeRelPath ?? null;

    nodes.push({
      id: nodeId,
      kind: 'Video',
      title: `镜头 ${String(shot.index).padStart(2, '0')} (${shot.startSec.toFixed(1)}s-${shot.endSec.toFixed(1)}s)`,
      position: { x: baseX + i * stepX, y: baseY },
      prompt: shot.promptDraft || shot.notes || '',
      outputPath: null,
      groupId: frameId,
      video: {
        mode: firstFrame ? 'I2v' : 'T2v',
        refImages: [],
        refAudios: [],
        firstFrame,
        lastFrame: null,
        nativeAudio: false,
        fps: safeFps,
        lengthFrames,
        durationSec: shot.durationSec,
        // A new take begins at zero. The original timecode stays in the shot title.
        trimStartSec: 0,
      },
      shotMeta: {
        shotIndex: i + 1,
        sceneLabel: `Remake #${shot.index}`,
        dialogue: shot.notes,
        subtitles: [],
        titleCard: null,
        approvedTakeId: null,
        audioDuckBgm: true,
      },
      takes: [],
      status: 'idle',
      stale: false,
    });

    edges.push({
      fromNodeId: nodeId,
      fromChannel: 'Video',
      toNodeId: editorId,
      toChannel: 'Video',
    });
  }

  nodes.push({
    id: editorId,
    kind: 'Editor',
    title: '拉片重拍成片',
    position: { x: frameX + frameWidth + 80, y: baseY },
    prompt: '',
    takes: [],
    status: 'idle',
    stale: false,
  });

  return { nodes, edges };
}

export async function loadRemakeDocument(
  episodeDir: string,
  episodeId: string,
): Promise<RemakeDocument> {
  const filePath = join(episodeDir, REMAKE_FILENAME);
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return createDefaultRemakeDocument(episodeId);
    }
    throw err;
  }
  const parsed = JSON.parse(raw) as Partial<RemakeDocument>;
  return {
    schemaVersion: 1,
    episodeId: typeof parsed.episodeId === 'string' && parsed.episodeId ? parsed.episodeId : episodeId,
    sourceVideoRelPath: typeof parsed.sourceVideoRelPath === 'string' ? parsed.sourceVideoRelPath : null,
    threshold: typeof parsed.threshold === 'number' && Number.isFinite(parsed.threshold)
      ? parsed.threshold
      : DEFAULT_THRESHOLD,
    shots: Array.isArray(parsed.shots) ? parsed.shots : [],
    updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
  };
}

export async function saveRemakeDocument(
  episodeDir: string,
  doc: RemakeDocument,
): Promise<RemakeDocument> {
  const next: RemakeDocument = {
    schemaVersion: 1,
    episodeId: doc.episodeId,
    sourceVideoRelPath: doc.sourceVideoRelPath ?? null,
    threshold: Number.isFinite(doc.threshold) ? doc.threshold : DEFAULT_THRESHOLD,
    shots: Array.isArray(doc.shots) ? doc.shots : [],
    updatedAt: new Date().toISOString(),
  };
  await writeJsonAtomic(join(episodeDir, REMAKE_FILENAME), next);
  return next;
}

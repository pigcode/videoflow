import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, readFile } from 'node:fs/promises';
import { basename, extname, join, relative, resolve } from 'node:path';
import { zipSync, type Zippable } from 'fflate';
import { uuidv7 } from '@shared/ids';
import type { CanvasNode, EpisodeRecord, NodeKind, NodeTake } from '@shared/studio-types';
import { resolveAssetAbsPath, sha256File, sha256String, type StudioStore, writeFileAtomic } from './store';

const PROJECT_DIRS = new Set(['episodes', 'library', 'batches']);
const MEDIA_FILE =
  /\.(?:mp4|mov|webm|m4v|glb|gltf|obj|sculta|svg|png|jpg|jpeg|gif|webp|wav|mp3|ogg|flac|aac|m4a|srt|vtt|ass)$/i;
const PROJECT_JSON =
  /^(?:series\.json|library\/(?:entities\.json|spaces\/space-[0-9a-f-]+-v\d+\.json|templates\/[^/]+\.json)|episodes\/[^/]+\/(?:episode\.json|screenplays\/draft-[a-f0-9-]+\.json|canvases\/[^/]+\.canvas\.json|interactive\.json|remake\.json|stage3d\/[^/]+\.json|assets\/assets-index\.json)|batches\/[^/]+\/(?:manifest|batch_jobs|part\d+|workflows\/[^/]+)\.json)$/;
const CONTROL_JSON = /^(?:library\/performance\/(?:versions|accepted)\/control-[\da-zA-Z_-]+\.json|episodes\/[^/]+\/assets\/controls\/control-[0-9a-f-]+\/(?:(?:scene|weights|control)|(?:workflows|checks|tracks|experiments|repairs)\/S\d+(?:_[a-z]+)?|keyframes\/still-[0-9a-f-]+|reviews\/take-[0-9a-f-]+\/review)\.json)$/;
const CONTROL_EDL = /^episodes\/[^/]+\/assets\/controls\/control-[0-9a-f-]+\/edit\.csv$/;
const PRIVATE_FIELD =
  /^(?:api[_-]?key|x-api-key|secret(?:ref|value)?|auth(?:orization|header(?:value|secretref)?)?|password|(?:access[_-]?|refresh[_-]?)?token|inlineScript|directorEvents|sessionHistory|cookie|client_secret)$/i;
const LOCAL_FIELD = /(?:path|dir|file|filename|hero_locked|voice_ref|sourceNote|firstFrame|lastFrame)$/i;
const LOCAL_LIST = /^(?:refImages|refAudios|refVideos|outputAssets|sourceFiles|inputPaths)$/i;
const isLocalPath = (v: unknown) => typeof v === 'string' && /^(?:[\\/]|[a-z]:[\\/]|file:|~\/)/i.test(v);

function stripAbsolutePathFields(value: unknown, depth = 0): unknown {
  if (depth > 100) throw new Error('作品配置嵌套层数过多');
  if (Array.isArray(value)) {
    return value.map((item) => stripAbsolutePathFields(item, depth + 1));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = Object.create(null);
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (PRIVATE_FIELD.test(k)) continue;
      if (LOCAL_FIELD.test(k) && k !== 'remoteOutDir' && isLocalPath(v)) continue;
      if (k === 'customWorkflowJson' && typeof v === 'string') {
        // The API graph itself is serialized JSON. Never pass a raw string through.
        if (!v.trim()) continue;
        out[k] = JSON.stringify(stripAbsolutePathFields(JSON.parse(v), depth + 1));
        continue;
      }
      const safe = LOCAL_LIST.test(k) && Array.isArray(v) ? v.filter((item) => !isLocalPath(item)) : v;
      out[k] = stripAbsolutePathFields(safe, depth + 1);
    }
    return out;
  }
  return value;
}

export async function exportSeriesZip(
  seriesRoot: string,
  outZipPath: string,
): Promise<{ outZipPath: string; fileCount: number; sizeBytes: number }> {
  const entries: Zippable = {};
  let fileCount = 0;

  const walk = async (dir: string): Promise<void> => {
    const list = await readdir(dir, { withFileTypes: true });
    for (const item of list) {
      if (item.name.startsWith('.') || item.name.endsWith('.tmp') || item.name.endsWith('.partial')) {
        continue;
      }
      if (item.isDirectory()) {
        if (
          (dir === seriesRoot && !PROJECT_DIRS.has(item.name)) ||
          ['sessions', 'node_modules'].includes(item.name)
        ) {
          continue;
        }
        await walk(join(dir, item.name));
        continue;
      }
      if (!item.isFile()) {
        continue;
      }
      const abs = join(dir, item.name);
      const rel = relative(seriesRoot, abs).replace(/\\/g, '/');
      if (resolve(abs) === resolve(outZipPath)) continue;
      if (
        rel !== 'series-bible.md' &&
        !PROJECT_JSON.test(rel) &&
        !CONTROL_JSON.test(rel) && !CONTROL_EDL.test(rel) &&
        !(rel.includes('/') && MEDIA_FILE.test(rel))
      )
        continue;
      const raw = await readFile(abs);
      if(CONTROL_EDL.test(rel)){
         const [header,...lines]=raw.toString('utf8').trim().split(/\r?\n/);
         if(header!=='shot,source_in,source_out_exclusive,generate_frames,keep_in,keep_out_exclusive,guide,seed'||
            lines.some(line=>!/^S\d+(?:,\d+){5},(?:depth|pose),\d+$/.test(line)))throw new Error('转绘回剪表无效');
      }
      if (rel.endsWith('.json')) {
        try {
          const parsed: unknown = JSON.parse(raw.toString('utf8'));
          const sanitized = stripAbsolutePathFields(parsed);
          if(CONTROL_JSON.test(rel)){
            // The release carries hashes of the original compact frame data.
            // Preserve those bytes only after the standard privacy filter passes.
            if(JSON.stringify(sanitized)!==JSON.stringify(parsed))throw new Error('转绘记录含私有配置');
            entries[rel]=raw;
          }else entries[rel] = Buffer.from(`${JSON.stringify(sanitized, null, 2)}\n`, 'utf8');
        } catch {
          throw new Error(`无法安全打包，作品 JSON 无效：${rel}`);
        }
      } else {
        entries[rel] = raw;
      }
      fileCount += 1;
    }
  };

  await walk(seriesRoot);
  const zipped = zipSync(entries, { level: 6 });
  await writeFileAtomic(outZipPath, zipped);
  return {
    outZipPath,
    fileCount,
    sizeBytes: zipped.byteLength,
  };
}

function mapOpenTvNodeType(rawType: string): NodeKind {
  switch (rawType.toLowerCase()) {
    case 'text':
      return 'Text';
    case 'script':
      return 'Script';
    case 'image':
      return 'Image';
    case 'video':
      return 'Video';
    case 'audio':
      return 'Audio';
    case 'editor':
      return 'Editor';
    default:
      return rawType;
  }
}

export async function importOpenTvProject(
  store: StudioStore,
  seriesId: string,
  openTvDir: string,
  episodeTitle?: string,
): Promise<{ episode: EpisodeRecord; importedNodes: number; copiedAssets: number }> {
  const projectJsonPath = resolveAssetAbsPath(openTvDir, 'project.json');
  if (!existsSync(projectJsonPath)) {
    throw new Error(`未找到 OpenTV project.json：${openTvDir}`);
  }
  const project = JSON.parse(await readFile(projectJsonPath, 'utf8')) as {
    name?: string;
    activeCanvasId?: string;
    canvases?: Array<{ id: string; file: string }>;
  };

  const activeCanvasEntry =
    project.canvases?.find((c) => c.id === project.activeCanvasId) ?? project.canvases?.[0];
  if (!activeCanvasEntry) {
    throw new Error('OpenTV 项目中未找到画布文件');
  }
  const canvasPath = resolveAssetAbsPath(openTvDir, activeCanvasEntry.file);
  if (!existsSync(canvasPath)) {
    throw new Error(`OpenTV 画布文件不存在：${canvasPath}`);
  }

  const rawCanvas = JSON.parse(await readFile(canvasPath, 'utf8')) as {
    nodes?: Array<{
      id: string;
      type?: string;
      position?: { x: number; y: number };
      data?: {
        label?: string;
        nodeType?: string;
        prompt?: string;
        text?: string;
        outputAssets?: Array<{
          relativePath?: string;
          kind?: string;
          name?: string;
        }>;
      };
    }>;
  };

  const { episode, canvas } = await store.createEpisode(
    seriesId,
    episodeTitle?.trim() || project.name || 'OpenTV 导入单集',
  );
  const seriesRoot = store.requireSeriesRoot(seriesId);
  const ops = [];
  let copiedAssets = 0;

  for (const srcNode of rawCanvas.nodes ?? []) {
    const kind = mapOpenTvNodeType(srcNode.data?.nodeType ?? srcNode.type ?? 'Text');
    const title = srcNode.data?.label ?? srcNode.id;
    const takes: NodeTake[] = [];
    const copiedRelPaths: string[] = [];

    for (const asset of srcNode.data?.outputAssets ?? []) {
      if (!asset.relativePath) {
        continue;
      }
      const srcAbs = resolveAssetAbsPath(openTvDir, asset.relativePath);
      if (!existsSync(srcAbs)) {
        continue;
      }
      const ext = extname(srcAbs).toLowerCase();
      const subDir =
        asset.kind === 'video' || ['.mp4', '.mov', '.webm'].includes(ext)
          ? 'clips'
          : asset.kind === 'audio' || ['.wav', '.mp3', '.m4a'].includes(ext)
            ? 'audio'
            : 'keyframes';
      const fileName = basename(srcAbs);
      const destDir = `episodes/${episode.id}/assets/${subDir}`;
      const destRel = existsSync(join(seriesRoot, destDir, fileName))
        ? `${destDir}/${uuidv7()}-${fileName}`
        : `${destDir}/${fileName}`;
      const destAbs = join(seriesRoot, destRel);
      await mkdir(join(seriesRoot, `episodes/${episode.id}/assets/${subDir}`), {
        recursive: true,
      });
      await copyFile(srcAbs, destAbs);
      copiedRelPaths.push(destRel);
      copiedAssets += 1;
    }

    if (copiedRelPaths.length > 0) {
      const firstAbs = join(seriesRoot, copiedRelPaths[0]);
      const digest = await sha256File(firstAbs);
      takes.push({
        takeId: uuidv7(),
        providerId: 'opentv-import',
        endpointId: null,
        modelId: 'imported',
        mode: kind === 'Video' ? 'Ref2va' : null,
        steps: null,
        seed: null,
        prompt: srcNode.data?.prompt ?? '',
        inputFingerprint: sha256String(`opentv:${srcNode.id}:${digest}`),
        outputAssets: copiedRelPaths,
        outputDigest: digest,
        durationMs: 0,
        costUsd: 0,
        computeUnits: 0,
        tags: [],
        origin: 'ManualImport',
        createdAt: new Date().toISOString(),
      });
    }

    const nodePartial: Partial<CanvasNode> & { kind: NodeKind; title: string } = {
      id: `otv-${srcNode.id}`,
      kind,
      title,
      position: srcNode.position ?? { x: 120, y: 120 },
      prompt: srcNode.data?.prompt ?? '',
      textContent: srcNode.data?.text,
      outputPath: copiedRelPaths[0] ?? null,
      takes,
      selectedTakeId: takes[0]?.takeId ?? null,
    };
    ops.push({ type: 'addNode' as const, node: nodePartial });
  }

  const updated = await store.mutateCanvas(seriesId, episode.id, canvas.revision, ops);
  return {
    episode: updated.episode,
    importedNodes: updated.canvas.nodes.length,
    copiedAssets,
  };
}

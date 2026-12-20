import { existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { zipSync, type Zippable } from 'fflate';
import { storyboardOrder } from '@shared/storyboard';
import { slugify, uuidv7 } from '@shared/ids';
import type {
  BatchImportResult,
  BatchJobItem,
  BatchManifest,
  BatchManifestItem,
  MediaProbeInfo,
  NodeTake,
  VideoMode,
} from '@shared/studio-types';
import type { VideoFlowDb } from '../db';
import {
  DEFAULT_H3_WEIGHTS,
  buildMinimaxH3Fl2vaWorkflow,
  buildMinimaxH3Ref2vaWorkflow,
  h3Dimensions,
  selectRef2vaLora,
} from '../providers/comfyui';
import {
  resolveAssetAbsPath,
  sha256File,
  type StudioStore,
  writeFileAtomic,
  writeJsonAtomic,
} from '../studio/store';
import { orderFingerprint } from './dependencies';
import { estimateOrderCu, groupQueueJobs, resolveNodeInputs, preflightShot } from './fingerprint';

export interface ExportBatchOptions {
  canvasId?: string;
  nodeIds?: string[];
  all?: boolean;
  shards?: number;
  autoUnassign?: boolean;
  createZip?: boolean;
  cuPerHour?: number;
}

export interface ExportBatchResult {
  batchId: string;
  batchDir: string;
  jobCount: number;
  shardFiles: string[];
  zipPath: string | null;
  totalEstimatedCu: number;
  deduplicatedInputs: number;
}

interface InternalJob extends BatchJobItem {
  inputs?: NodeTake['inputs'];
  mode: VideoMode;
  workflowKind: string;
  unet: string;
  loraName: string;
  nodeId: string;
  shotIndex: number;
  inputFingerprint: string;
  estimatedCu: number;
}

export async function exportBatchPackage(
  store: StudioStore,
  seriesId: string,
  episodeId: string,
  opts: ExportBatchOptions,
): Promise<ExportBatchResult> {
  const seriesRoot = store.requireSeriesRoot(seriesId);
  const episode = await store.getEpisode(seriesId, episodeId);
  const canvas = await store.getCanvas(seriesId, episodeId, opts.canvasId);
  const context = await store.generationContext(seriesId);
  const order = storyboardOrder(episode, canvas);
  const selectedIds = opts.all ? order : (opts.nodeIds ?? order);
  const nodeMap = new Map(canvas.nodes.map((n) => [n.id, n]));
  const batchId = `batch-${slugify(episode.title, 'ep')}-${uuidv7().slice(-6)}`;
  const batchDir = join(seriesRoot, 'batches', batchId);
  const inputsDir = join(batchDir, 'inputs');
  // Check every selected shot before leaving any partial files in batches/.
  const ready = selectedIds.flatMap((nodeId) => {
    const node = nodeMap.get(nodeId);
    if (
      node?.kind !== 'Video' ||
      node.stage3d?.role === 'move' ||
      !node.video ||
      node.video.offloadTarget === 'google_flow'
    )
      return [];
    const v = node.video;
    const resolved = resolveNodeInputs(node, canvas, context);
    const preflight = preflightShot(node, seriesRoot, 1, canvas, resolved, undefined, context);
    if (!preflight.ok) throw new Error(`${node.title}：${preflight.errors.join('；')}`);
    if (v.mode === 'Extend' || v.mode === 'Lipsync' || v.customWorkflowJson)
      throw new Error(`「${node.title}」使用了离线 H3 批处理暂不支持的模式或自定义工作流`);
    const framePair = v.mode === 'Fl2va' || v.mode === 'I2v';
    if (!framePair && resolved.refAudios.length > 3)
      throw new Error('H3 最多同时使用三条声线，请检查「' + node.title + '」的参考音频');
    return [{ nodeId, node, v, resolved, framePair }];
  });
  if (!ready.length) throw new Error('当前画布没有可导出的离线镜头');
  await mkdir(inputsDir, { recursive: true });

  const inputHashToName = new Map<string, string>();
  const zipEntries: Zippable = {};

  const stageInput = async (relPath: string): Promise<string> => {
    const abs = resolveAssetAbsPath(seriesRoot, relPath);
    if (!existsSync(abs)) {
      throw new Error(`批处理引用文件缺失：${relPath}`);
    }
    const digest = await sha256File(abs);
    const existing = inputHashToName.get(digest);
    if (existing) return existing;
    const ext = extname(abs).toLowerCase();
    const base = slugify(basename(abs, ext), 'input');
    const outName = `${base}_${digest.slice(0, 8)}${ext}`;
    const dest = join(inputsDir, outName);
    await copyFile(abs, dest);
    inputHashToName.set(digest, outName);
    if (opts.createZip) {
      zipEntries[`inputs/${outName}`] = await readFile(dest);
    }
    return outName;
  };

  const cuPerHour = opts.cuPerHour ?? 13.1;
  const collected: InternalJob[] = [];

  for (const { nodeId, node, v, resolved, framePair } of ready) {
    const steps = framePair ? 8 : (v.steps ?? 4);
    const shape = h3Dimensions(v.width, v.height, v.lengthFrames, v.fps);
    const seed = v.seed ?? 202601;
    const lora = framePair ? DEFAULT_H3_WEIGHTS.fl2vaLora8Step : selectRef2vaLora(steps);
    const epSlug = slugify(episode.title, episodeId.slice(0, 6));
    const shotIndex = node.shotMeta?.shotIndex ?? 0;

    const images: string[] = [];
    const imageRefs = new Set([resolved.firstFrame, resolved.lastFrame, ...resolved.refImages]);
    for (const rel of Array.from(imageRefs)
      .filter((p): p is string => Boolean(p))
      .slice(0, 9)) {
      images.push(await stageInput(rel));
    }
    const audios: string[] = [];
    for (const rel of resolved.refAudios) {
      audios.push(await stageInput(rel));
    }

    const guide = v.motion
      ? {
          ...v.motion,
          path: await stageInput(v.motion.path),
          ...(v.motion.actionGuide
            ? { actionGuide: { ...v.motion.actionGuide, path: await stageInput(v.motion.actionGuide.path) } }
            : {}),
          ...(v.motion.audioPath ? { audioPath: await stageInput(v.motion.audioPath) } : {}),
        }
      : null;
    const inputs = {
      ...(resolved.anchorIndex !== undefined ? { anchorIndex: resolved.anchorIndex } : {}),
      ...(v.motion ? { motion: v.motion } : {}),
      width: shape.width,
      height: shape.height,
      fps: shape.fps,
      lengthFrames: shape.length,
      nativeAudio: v.nativeAudio ?? true,
      refImages: resolved.refImages,
      refAudios: resolved.refAudios,
    };
    const inputFingerprint = await orderFingerprint(
      seriesRoot,
      'colab-batch',
      framePair ? 'minimax_h3_fl2va' : 'minimax_h3_ref2va',
      {
        ...inputs,
        mode: v.mode,
        prompt: resolved.effectivePrompt,
        steps,
        seed,
        modality: 'video',
        firstFrame: resolved.firstFrame,
        lastFrame: resolved.lastFrame,
        customWorkflowJson: null,
      },
    );
    const id = `${epSlug}_s${String(shotIndex).padStart(2, '0')}_${inputFingerprint.slice(0, 12)}_st${steps}_${seed}`;
    const shared = { prompt: resolved.effectivePrompt, steps, seed, ...shape, motion: guide };
    const workflow = framePair
      ? buildMinimaxH3Fl2vaWorkflow({
          ...shared,
          firstFrame: images[0],
          lastFrame: resolved.lastFrame ? await stageInput(resolved.lastFrame) : null,
        })
      : buildMinimaxH3Ref2vaWorkflow({
          ...shared,
          anchorIndex: resolved.anchorIndex,
          refImages: images,
          refAudios: audios,
        });
    for (const stage of Object.values(workflow)) {
      if (stage.class_type === 'SaveVideo') stage.inputs.filename_prefix = `video/${id}`;
    }
    const workflowPath = `workflows/${id}.json`;
    await writeJsonAtomic(join(batchDir, workflowPath), workflow);
    if (opts.createZip) zipEntries[workflowPath] = Buffer.from(JSON.stringify(workflow));
    const est = estimateOrderCu(steps, shape.length, cuPerHour);

    collected.push({
      inputs: !framePair && (steps === 4 || v.motion) ? inputs : undefined,
      mode: v.mode,
      id,
      prompt: resolved.effectivePrompt,
      images,
      audios,
      ...(guide
        ? {
            controls: [
              guide.path,
              ...(guide.audioPath ? [guide.audioPath] : []),
              ...(guide.actionGuide ? [guide.actionGuide.path] : []),
            ],
          }
        : {}),
      ...(resolved.anchorIndex !== undefined ? { anchorIndex: resolved.anchorIndex } : {}),
      steps,
      lora,
      width: shape.width,
      height: shape.height,
      length: shape.length,
      seed,
      workflowKind: framePair ? 'fl2va' : 'ref2va',
      unet: framePair ? DEFAULT_H3_WEIGHTS.fl2vaUnet : DEFAULT_H3_WEIGHTS.ref2vaUnet,
      loraName: lora,
      nodeId,
      shotIndex,
      inputFingerprint,
      estimatedCu: est.cu,
    });
  }

  const ordered = groupQueueJobs(collected);
  const stripToCell4 = (j: InternalJob): BatchJobItem => ({
    id: j.id,
    prompt: j.prompt,
    images: j.images,
    audios: j.audios,
    ...(j.controls ? { controls: j.controls } : {}),
    ...(j.anchorIndex !== undefined ? { anchorIndex: j.anchorIndex } : {}),
    steps: j.steps,
    lora: j.lora,
    width: j.width,
    height: j.height,
    length: j.length,
    seed: j.seed,
  });

  const allJobsJson = ordered.map(stripToCell4);
  await writeJsonAtomic(join(batchDir, 'batch_jobs.json'), allJobsJson);
  if (opts.createZip) {
    zipEntries['batch_jobs.json'] = Buffer.from(`${JSON.stringify(allJobsJson, null, 2)}\n`, 'utf8');
  }

  const shards = Math.max(1, Math.min(8, Math.floor(opts.shards ?? 1)));
  const shardFiles: string[] = [];
  const manifestItems: BatchManifestItem[] = [];

  if (shards === 1) {
    shardFiles.push('batch_jobs.json');
    for (const j of ordered) {
      manifestItems.push({
        id: j.id,
        nodeId: j.nodeId,
        prompt: j.prompt,
        inputs: j.inputs,
        mode: j.mode,
        shotIndex: j.shotIndex,
        inputFingerprint: j.inputFingerprint,
        steps: j.steps,
        seed: j.seed,
        estimatedCu: j.estimatedCu,
        shard: 1,
      });
    }
  } else {
    // Greedy load-balanced sharding by estimatedCu (preserving model grouping inside each shard)
    const buckets: InternalJob[][] = Array.from({ length: shards }, () => []);
    const bucketLoad = new Array<number>(shards).fill(0);
    const byCostDesc = [...ordered].sort((a, b) => b.estimatedCu - a.estimatedCu);
    for (const job of byCostDesc) {
      let minIdx = 0;
      for (let k = 1; k < shards; k += 1) {
        if (bucketLoad[k] < bucketLoad[minIdx]) minIdx = k;
      }
      buckets[minIdx].push(job);
      bucketLoad[minIdx] += job.estimatedCu;
    }
    for (let s = 0; s < shards; s += 1) {
      const groupedBucket = groupQueueJobs(buckets[s]);
      const name = `part${s + 1}.json`;
      const payload = groupedBucket.map(stripToCell4);
      await writeJsonAtomic(join(batchDir, name), payload);
      if (opts.createZip) {
        zipEntries[name] = Buffer.from(`${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      }
      shardFiles.push(name);
      for (const j of groupedBucket) {
        manifestItems.push({
          id: j.id,
          nodeId: j.nodeId,
          prompt: j.prompt,
          inputs: j.inputs,
          mode: j.mode,
          shotIndex: j.shotIndex,
          inputFingerprint: j.inputFingerprint,
          steps: j.steps,
          seed: j.seed,
          estimatedCu: j.estimatedCu,
          shard: s + 1,
        });
      }
    }
  }

  const autoUnassign = opts.autoUnassign ?? true;
  const manifest: BatchManifest = {
    schemaVersion: 1,
    batchId,
    seriesId,
    episodeId,
    canvasId: canvas.id,
    createdAt: new Date().toISOString(),
    autoUnassign,
    shards,
    shardFiles,
    items: manifestItems,
  };
  await writeJsonAtomic(join(batchDir, 'manifest.json'), manifest);
  if (opts.createZip) {
    zipEntries['manifest.json'] = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
  }

  let zipPath: string | null = null;
  if (opts.createZip) {
    zipPath = join(batchDir, `${batchId}.zip`);
    const zipped = zipSync(zipEntries, { level: 6 });
    await writeFileAtomic(zipPath, zipped);
  }

  return {
    batchId,
    batchDir,
    jobCount: ordered.length,
    shardFiles,
    zipPath,
    totalEstimatedCu: Number(ordered.reduce((acc, j) => acc + j.estimatedCu, 0).toFixed(3)),
    deduplicatedInputs: inputHashToName.size,
  };
}

export async function importBatchOutputs(
  store: StudioStore,
  db: VideoFlowDb,
  probeFn: (filePath: string) => Promise<MediaProbeInfo>,
  seriesId: string,
  batchId: string,
  outputDir: string,
  scope?: { episodeId: string; canvasId: string },
): Promise<BatchImportResult> {
  if (!batchId || /[\\/\0]/.test(batchId) || batchId === '.' || batchId === '..')
    throw new Error('非法批次 ID');
  const seriesRoot = store.requireSeriesRoot(seriesId);
  const manifestPath = join(seriesRoot, 'batches', batchId, 'manifest.json');
  if (!existsSync(manifestPath)) {
    throw new Error(`未找到批处理清单：${manifestPath}`);
  }
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as BatchManifest;
  const canvasId = manifest.canvasId ?? 'main';
  if (
    manifest.batchId !== batchId ||
    manifest.seriesId !== seriesId ||
    (scope && (manifest.episodeId !== scope.episodeId || canvasId !== scope.canvasId))
  ) {
    throw new Error('TurnGuard 拒绝跨系列、单集或画布导入批次');
  }
  const canvas = await store.getCanvas(seriesId, manifest.episodeId, canvasId);
  const result: BatchImportResult = {
    batchId,
    imported: [],
    skipped: [],
    invalid: [],
    missing: [],
  };

  const clipsDir = join(seriesRoot, 'episodes', manifest.episodeId, 'assets', 'clips');
  await mkdir(clipsDir, { recursive: true });

  for (const item of manifest.items) {
    if (
      !item.id ||
      /[\\/\0]/.test(item.id) ||
      !canvas.nodes.some((n) => n.id === item.nodeId && n.kind === 'Video')
    ) {
      result.invalid.push({ id: item.id, filePath: '', reason: '非法条目或镜头已被删除' });
      continue;
    }
    const srcMp4 = resolveAssetAbsPath(outputDir, `${item.id}.mp4`);
    if (!existsSync(srcMp4)) {
      result.missing.push(item.id);
      continue;
    }
    const st = await stat(srcMp4);
    if (st.size <= 50_000) {
      result.invalid.push({ id: item.id, filePath: srcMp4, reason: `文件过小（${st.size} B ≤ 50 KB）` });
      continue;
    }
    try {
      await probeFn(srcMp4);
    } catch (err) {
      result.invalid.push({
        id: item.id,
        filePath: srcMp4,
        reason: `ffprobe 校验失败：${err instanceof Error ? err.message : String(err)}`,
      });
      continue;
    }

    const digest = await sha256File(srcMp4);
    const destRel = `episodes/${manifest.episodeId}/assets/clips/${item.id}-${digest.slice(0, 6)}.mp4`;
    const destAbs = resolveAssetAbsPath(seriesRoot, destRel);
    const take: NodeTake = {
      takeId: uuidv7(),
      providerId: 'colab-batch',
      inputs: item.inputs,
      endpointId: null,
      modelId: item.mode === 'Fl2va' || item.mode === 'I2v' ? 'minimax_h3_fl2va' : 'minimax_h3_ref2va',
      mode: item.mode ?? 'Ref2va',
      steps: item.steps,
      seed: item.seed,
      prompt: item.prompt ?? '',
      inputFingerprint: item.inputFingerprint,
      outputAssets: [destRel],
      outputDigest: digest,
      durationMs: 0,
      costUsd: 0,
      computeUnits: item.estimatedCu,
      tags: [],
      origin: 'BatchImport',
      createdAt: new Date().toISOString(),
    };

    if (!existsSync(destAbs)) {
      await copyFile(srcMp4, destAbs);
    }
    const appendRes = await store.appendTake(
      seriesId,
      manifest.episodeId,
      item.nodeId,
      take,
      false,
      canvasId,
    );
    if (appendRes.skippedDuplicate) {
      result.skipped.push({ id: item.id, nodeId: item.nodeId, reason: 'outputDigest 已存在，跳过重复回流' });
    } else {
      db.insertUsage({
        entryId: uuidv7(),
        seriesId,
        episodeId: manifest.episodeId,
        orderId: null,
        providerId: 'colab-batch',
        modelId: item.mode === 'Fl2va' || item.mode === 'I2v' ? 'minimax_h3_fl2va' : 'minimax_h3_ref2va',
        modality: 'video',
        durationMs: 0,
        estimatedCu: item.estimatedCu,
        costUsd: 0,
        createdAt: Date.now(),
      });
      result.imported.push({ id: item.id, nodeId: item.nodeId, takeId: take.takeId, assetPath: destRel });
    }
  }

  return result;
}

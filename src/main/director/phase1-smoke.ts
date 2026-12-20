import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { BrowserWindow } from 'electron';
import { createMediaUrl } from '@shared/ids';
import type { FfmpegStatus } from '@shared/studio-types';
import type { VideoFlowDb } from '../db';
import { probeMedia, renderAnimatic, renderMaster, type SubtitlePngRenderer } from '../media/ffmpeg';
import type { LocalMcpServer } from '../mcp/server';
import { exportBatchPackage } from '../orders/batch';
import type { StudioStore } from '../studio/store';
import type { AgentWorkerClient } from './agent-client';
import type { DirectorRuntime } from './runtime';

export interface Phase1SmokeOptions {
  db: VideoFlowDb;
  store: StudioStore;
  mcpServer: LocalMcpServer;
  agentClient: AgentWorkerClient;
  director: DirectorRuntime;
  subtitleRenderer: SubtitlePngRenderer;
  getFfmpegStatus: () => Promise<FfmpegStatus>;
  nodeBin: string;
  mockAcpScript: string;
  tempRoot: string;
  preloadPath: string;
  rendererHtmlPath: string;
}

export async function runPhase1Smoke(opts: Phase1SmokeOptions) {
  const { db, store, mcpServer, agentClient, director, subtitleRenderer, tempRoot } = opts;

  // 1. Verify all 10 MCP tools fit <= 8192 bytes
  const mcpStatus = mcpServer.getStatus();
  assert.equal(mcpStatus.toolCount, 10, `expected 10 MCP tools, got ${mcpStatus.toolCount}`);
  assert.ok(mcpStatus.toolsSchemaBytes <= 8192, `MCP schema exceeded 8192 B: ${mcpStatus.toolsSchemaBytes}`);

  // 2. Create series + episode + 2 storyboard shots
  const detail = await store.createSeries({
    name: 'Phase1冒烟剧集',
    parentDir: join(tempRoot, 'series-parent'),
    aspectRatio: '16:9',
  });
  const seriesId = detail.series.id;
  const seriesRoot = detail.index.rootPath;
  const { episode, canvas } = await store.createEpisode(seriesId, 'EP01 冒烟测试');

  // Create tiny sample keyframe images if ffmpeg exists
  const ff = await opts.getFfmpegStatus();
  let keyframeRel: string | null = null;
  if (ff.ffmpegPath) {
    const kfDir = join(seriesRoot, 'episodes', episode.id, 'assets', 'keyframes');
    mkdirSync(kfDir, { recursive: true });
    const kfAbs = join(kfDir, 'kf_smoke.png');
    execFileSync(ff.ffmpegPath, [
      '-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x1e293b:s=640x360:d=1', '-frames:v', '1', kfAbs,
    ]);
    keyframeRel = `episodes/${episode.id}/assets/keyframes/kf_smoke.png`;
  }

  const mutated = await store.mutateCanvas(seriesId, episode.id, canvas.revision, [
    {
      type: 'addNode',
      node: {
        kind: 'Video',
        title: '镜 1 开场',
        prompt: '办公室全景',
        video: {
          mode: 'Ref2va',
          refImages: keyframeRel ? [keyframeRel] : [],
          refAudios: [],
          firstFrame: keyframeRel,
          lastFrame: null,
          nativeAudio: true,
          steps: 4,
          seed: 1001,
          fps: 24,
          lengthFrames: 24,
          width: 640,
          height: 360,
          offloadTarget: null,
        },
        shotMeta: {
          shotIndex: 1,
          sceneLabel: '办公室',
          dialogue: '明天上线？',
          subtitles: [{ id: 'c1', startSec: 0, endSec: 0.9, text: '明天上线？中文硬字幕测试' }],
          titleCard: { text: '老孙', subtitle: '资深架构师', startSec: 0, endSec: 0.9, position: 'bottom-left' },
          audioDuckBgm: true,
        },
      },
    },
    {
      type: 'addNode',
      node: {
        kind: 'Video',
        title: '镜 2 反打',
        prompt: '程序员抬头特写',
        video: {
          mode: 'Ref2va',
          refImages: keyframeRel ? [keyframeRel] : [],
          refAudios: [],
          firstFrame: keyframeRel,
          lastFrame: null,
          nativeAudio: true,
          steps: 8,
          seed: 1002,
          fps: 24,
          lengthFrames: 24,
          width: 640,
          height: 360,
          offloadTarget: null,
        },
        shotMeta: {
          shotIndex: 2,
          sceneLabel: '办公室',
          dialogue: 'Plan B 启动！',
          subtitles: [{ id: 'c2', startSec: 0, endSec: 0.9, text: 'Plan B 启动！' }],
          titleCard: null,
          audioDuckBgm: true,
        },
      },
    },
  ]);

  assert.equal(mutated.canvas.nodes.length, 2);

  // 3. Test 2-shard batch_jobs.json export
  const batchRes = await exportBatchPackage(store, seriesId, episode.id, {
    all: true,
    shards: 2,
    autoUnassign: true,
    createZip: true,
  });
  assert.equal(batchRes.jobCount, 2);
  assert.equal(batchRes.shardFiles.length, 2);
  assert.ok(batchRes.zipPath && existsSync(batchRes.zipPath));

  // 4. Test hidden-window ElectronSubtitleRenderer CJK PNG generation
  const subPng = join(tempRoot, 'cjk-sub.png');
  await subtitleRenderer.renderCue({
    width: 640,
    height: 360,
    text: '你好 VideoFlow 中文字幕',
    kind: 'cue',
    outPath: subPng,
  });
  const subBytes = readFileSync(subPng);
  assert.ok(subBytes.length > 500, `subtitle PNG too small: ${subBytes.length}`);
  assert.equal(subBytes.subarray(0, 4).toString('hex'), '89504e47', 'not a PNG file');

  // 5. Render real animatic & master (hard_png_overlay) when FFmpeg is available
  let masterOk = false;
  let animaticOk = false;
  let masterEffectiveMode: string | null = null;
  let mediaRelForRange = keyframeRel ?? 'series.json';

  if (ff.ffmpegPath && ff.ffprobePath && keyframeRel) {
    const kfAbs = join(seriesRoot, keyframeRel);
    const workDir = join(tempRoot, 'render-work');
    const animOut = join(seriesRoot, 'episodes', episode.id, 'assets', 'exports', 'animatic.mp4');
    const animSrt = join(seriesRoot, 'episodes', episode.id, 'assets', 'subtitles', 'animatic.srt');
    await renderAnimatic(ff.ffmpegPath, {
      shots: [{ id: 's1', keyframePath: kfAbs, durationSec: 1, subtitles: [{ id: 'c1', startSec: 0, endSec: 0.9, text: '预演测试' }] }],
      width: 640,
      height: 360,
      fps: 24,
      outPath: animOut,
      srtPath: animSrt,
      workDir: join(workDir, 'anim'),
      hasLibass: ff.hasLibass,
      preferredEncoder: ff.preferredEncoder,
      ffprobePath: ff.ffprobePath,
    });
    const animProbe = await probeMedia(ff.ffprobePath, animOut);
    assert.ok(animProbe.durationSec >= 0.8);
    animaticOk = true;

    const masterOut = join(seriesRoot, 'episodes', episode.id, 'assets', 'exports', 'master.mp4');
    const masterSrt = join(seriesRoot, 'episodes', episode.id, 'assets', 'subtitles', 'master.srt');
    const mRes = await renderMaster(ff.ffmpegPath, {
      shots: [
        {
          id: 's1',
          videoPath: animOut,
          keyframePath: kfAbs,
          durationSec: 1,
          subtitles: [{ id: 'c1', startSec: 0, endSec: 0.9, text: '中文硬字幕 PNG 叠加' }],
          titleCard: { text: '老孙', subtitle: '资深架构师', startSec: 0, endSec: 0.9 },
          hasNativeAudio: true,
        },
      ],
      width: 640,
      height: 360,
      fps: 24,
      outPath: masterOut,
      srtPath: masterSrt,
      workDir: join(workDir, 'master'),
      subtitleMode: 'hard_png_overlay',
      hasLibass: ff.hasLibass,
      preferredEncoder: ff.preferredEncoder,
      ffprobePath: ff.ffprobePath,
      subtitleRenderer,
    });
    const mProbe = await probeMedia(ff.ffprobePath, masterOut);
    assert.ok(mProbe.durationSec >= 0.8 && mProbe.hasAudio && statSync(masterOut).size > 1000);
    assert.equal(mRes.effectiveSubtitleMode, 'hard_png_overlay');
    assert.equal(mRes.overlayCount, 2);
    masterEffectiveMode = mRes.effectiveSubtitleMode;
    masterOk = true;
    mediaRelForRange = `episodes/${episode.id}/assets/exports/master.mp4`;
  }

  // 6. Test DirectorRuntime + utilityProcess mock-acp-mcp.mjs calling studio_doctor
  const mockInstId = 'smoke-mock-acp';
  db.upsertAgentInstance({
    instanceId: mockInstId,
    adapterId: 'acp',
    label: 'Mock ACP',
    enabled: true,
    isDefault: false,
    config: {
      binaryPath: opts.nodeBin,
      launchArgs: [opts.mockAcpScript],
    },
    secretRef: null,
    updatedAt: Date.now(),
  });
  const thread = director.createThread({
    seriesId,
    episodeId: episode.id,
    title: 'Phase 1 冒烟对话',
    instanceId: mockInstId,
  });
  director.on('interaction', ({ envelope }) => {
    if (envelope.kind === 'approval') {
      void director.resolveInteraction(envelope.requestId, { decision: 'allow-once' });
    }
  });
  const runRes = await director.startRun({
    threadId: thread.threadId,
    prompt: 'check studio doctor',
    autoApproveSpend: false,
    maxCuPerTurn: 5,
    maxUsdPerTurn: 1,
  });
  assert.equal(runRes.status, 'completed', `director run failed: ${runRes.error ?? 'unknown'}`);
  const events = db.listDirectorEvents(thread.threadId);
  const assistantMsg = events.find((e) => e.kind === 'assistant-message');
  assert.ok(assistantMsg, 'missing assistant-message event');
  assert.ok(
    JSON.stringify(assistantMsg.payload).includes(seriesId),
    `studio_doctor result missing seriesId: ${JSON.stringify(assistantMsg.payload)}`,
  );

  // 7. Real BrowserWindow load check + videoflow-media:// Range 206 fetch check
  const win = new BrowserWindow({
    width: 1120,
    height: 740,
    show: false,
    webPreferences: {
      preload: opts.preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  const consoleErrors: string[] = [];
  let loadFailed = false;
  win.webContents.on('did-fail-load', () => {
    loadFailed = true;
  });
  win.webContents.on('console-message', event => {
    if (event.level === 'error') consoleErrors.push(event.message);
  });
  await win.loadFile(opts.rendererHtmlPath);
  const mediaUrl = createMediaUrl(seriesId, mediaRelForRange);
  const rangeResult = (await win.webContents.executeJavaScript(
    `fetch(${JSON.stringify(mediaUrl)}, { headers: { Range: 'bytes=0-15' } }).then(async (r) => ({ status: r.status, contentRange: r.headers.get('content-range'), len: (await r.arrayBuffer()).byteLength }))`,
    true,
  )) as { status: number; contentRange: string | null; len: number };
  assert.equal(loadFailed, false, 'BrowserWindow did-fail-load');
  assert.equal(consoleErrors.length, 0, `BrowserWindow console errors: ${consoleErrors.join('; ')}`);
  assert.equal(rangeResult.status, 206, `expected HTTP 206 from videoflow-media://, got ${rangeResult.status}`);
  assert.equal(rangeResult.len, 16);
  win.destroy();

  // Confirm utilityProcess stayed healthy
  const adapters = await agentClient.listAdapters();
  assert.equal(adapters.length, 7);

  return {
    ok: true,
    mcpToolCount: mcpStatus.toolCount,
    mcpSchemaBytes: mcpStatus.toolsSchemaBytes,
    batchJobCount: batchRes.jobCount,
    batchShards: batchRes.shardFiles.length,
    subtitlePngBytes: subBytes.length,
    animaticOk,
    masterOk,
    masterEffectiveMode,
    directorRunStatus: runRes.status,
    rangeStatus: rangeResult.status,
    rangeLen: rangeResult.len,
    browserConsoleErrors: consoleErrors.length,
    adaptersCount: adapters.length,
  };
}

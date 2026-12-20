import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import {
  downloadManagedFfmpeg,
  extractAudioClip,
  prepareRehearsal,
  replacePicture,
  extractFrame,
  probeCapabilities,
  probeMedia,
  renderAnimatic,
  renderMaster,
  renderQcSheet,
  resolveFfmpeg,
  formatSrt,
  subtitleLayout,
  wrapCjkLine,
  videoEncoderArgs,
  type SubtitlePngRenderer,
} from '../src/main/media/ffmpeg';

const tempDirs: string[] = [];
const servers: Server[] = [];

// Minimal valid 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('FFmpeg resolution, managed download & media pipeline', () => {
  it('resolves binaries strictly in manual -> PATH -> managed order', () => {
    const root = mkdtempSync(join(tmpdir(), 'vf-ff-res-'));
    tempDirs.push(root);
    const manualDir = join(root, 'manual');
    const pathDir = join(root, 'path');
    const managedDir = join(root, 'managed');
    mkdirSync(manualDir, { recursive: true });
    mkdirSync(pathDir, { recursive: true });
    mkdirSync(join(managedDir, 'current'), { recursive: true });

    const touchExec = (p: string) => {
      writeFileSync(p, '#!/bin/sh\necho ok\n');
      chmodSync(p, 0o755);
    };
    const manualFf = join(manualDir, 'ffmpeg');
    const pathFf = join(pathDir, 'ffmpeg');
    const managedFf = join(managedDir, 'current', 'ffmpeg');
    touchExec(manualFf);
    touchExec(pathFf);
    touchExec(managedFf);

    expect(resolveFfmpeg({ manualFfmpeg: manualFf, pathEnv: pathDir, managedDir }).source).toBe('manual');
    expect(resolveFfmpeg({ pathEnv: pathDir, managedDir }).source).toBe('path');
    expect(resolveFfmpeg({ pathEnv: '', managedDir }).source).toBe('managed');
    const manualProbe = join(manualDir, 'ffprobe');
    touchExec(manualProbe);
    expect(resolveFfmpeg({ pathEnv: pathDir, managedDir, manualFfprobe: manualProbe }).ffprobePath).toBe(manualProbe);
  });

  it('validates SHA-256 on managed download, writes license text, and rejects mismatch', async () => {
    const root = mkdtempSync(join(tmpdir(), 'vf-ff-dl-'));
    tempDirs.push(root);
    const archive = Buffer.from(
      zipSync({
        'bin/ffmpeg': Buffer.from('#!/bin/sh\necho ff\n'),
        'bin/ffprobe': Buffer.from('#!/bin/sh\necho fp\n'),
      }),
    );
    const goodSha = createHash('sha256').update(archive).digest('hex');

    const srv = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/zip' });
      res.end(archive);
    });
    servers.push(srv);
    await new Promise<void>((resolve) => srv.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.address();
    if (!addr || typeof addr === 'string') throw new Error('bind failed');
    const url = `http://127.0.0.1:${addr.port}/ffmpeg.zip`;

    const managedRoot = join(root, 'tools');
    await expect(
      downloadManagedFfmpeg(
        {
          url,
          sha256: '0'.repeat(64),
          sizeBytes: archive.byteLength,
          licenseText: 'LGPL-2.1+',
          ffmpegRelPath: 'bin/ffmpeg',
          ffprobeRelPath: 'bin/ffprobe',
        },
        managedRoot,
        { allowLoopbackHttp: true },
      ),
    ).rejects.toThrow(/SHA-256/i);
    expect(existsSync(join(managedRoot, 'current'))).toBe(false);

    const installed = await downloadManagedFfmpeg(
      {
        url,
        sha256: goodSha,
        sizeBytes: archive.byteLength,
        licenseText: 'LGPL-2.1+',
        ffmpegRelPath: 'bin/ffmpeg',
        ffprobeRelPath: 'bin/ffprobe',
      },
      managedRoot,
      { allowLoopbackHttp: true },
    );
    expect(existsSync(installed.ffmpegPath)).toBe(true);
    expect(installed.ffprobePath && existsSync(installed.ffprobePath)).toBe(true);
    expect(readFileSync(join(managedRoot, 'current', 'THIRD_PARTY_FFMPEG_LICENSE.txt'), 'utf8')).toContain('LGPL-2.1+');
  });

  const sysFf = resolveFfmpeg({ managedDir: join(tmpdir(), 'nonexistent-managed-vf') });
  const runIfFfmpeg = sysFf.ffmpegPath && sysFf.ffprobePath ? it : it.skip;

  runIfFfmpeg('probes, extracts frame/audio, renders QC sheet, animatic, and soft/hard_png_overlay master via lavfi', async () => {
    const ffmpegPath = sysFf.ffmpegPath!;
    const ffprobePath = sysFf.ffprobePath!;
    const root = mkdtempSync(join(tmpdir(), 'vf-ff-lavfi-'));
    tempDirs.push(root);

    const caps = await probeCapabilities(ffmpegPath, ffprobePath, sysFf.source);
    expect(caps.ffmpegPath).toBe(ffmpegPath);

    // Build 1s synthetic clip (color bars + 440Hz sine)
    const clip = join(root, 'src.mp4');
    const kf = join(root, 'kf.png');
    execFileSync(ffmpegPath, [
      '-y', '-loglevel', 'error',
      '-f', 'lavfi', '-i', 'testsrc=duration=1:size=320x180:rate=24',
      '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
      '-shortest', '-c:v', caps.preferredEncoder ?? 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
      clip,
    ]);
    execFileSync(ffmpegPath, ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=0x223344:s=320x180:d=1', '-frames:v', '1', kf]);

    const probe = await probeMedia(ffprobePath, clip);
    expect(probe.videoCodec).toBeTruthy();
    expect(probe.hasAudio).toBe(true);
    expect(probe.durationSec).toBeGreaterThan(0.8);

    if (caps.preferredEncoder) {
      const silent = join(root, 'guide.mp4');
      await prepareRehearsal(caps, clip, silent, 320 / 180, 0.5);
      const checked = await probeMedia(ffprobePath, silent);
      expect(checked).toMatchObject({ hasAudio: false, width: 320, height: 180, fps: 24 });
      expect(checked.durationSec).toBeCloseTo(0.5, 1);
      expect((await probeMedia(ffprobePath, clip)).hasAudio).toBe(true);
      await expect(prepareRehearsal(caps, clip, join(root, 'wrong.mp4'), 9 / 16, 1)).rejects.toThrow('画幅');
    }

    if (caps.preferredEncoder) {
      const patch = join(root, 'blue.mp4'),
        result = join(root, 'repair.mp4');
      execFileSync(ffmpegPath, [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=blue:s=240x136:r=30:d=0.5',
        '-c:v',
        caps.preferredEncoder,
        '-pix_fmt',
        'yuv420p',
        patch,
      ]);
      const original = createHash('sha256').update(readFileSync(clip)).digest('hex');
      await replacePicture(caps, clip, patch, result, { startSec: 0.25, endSec: 0.75, sourceIn: 0 });
      const track = (src: string) =>
        execFileSync(ffmpegPath, [
          '-v',
          'error',
          '-i',
          src,
          '-map',
          '0:a:0',
          '-c',
          'copy',
          '-f',
          'hash',
          '-',
        ]).toString();
      expect(track(result)).toBe(track(clip));
      const frames = execFileSync(ffmpegPath, [
        '-v',
        'error',
        '-i',
        result,
        '-vf',
        'scale=1:1',
        '-f',
        'rawvideo',
        '-pix_fmt',
        'rgb24',
        '-',
      ]);
      expect(frames.length).toBe(24 * 3);
      for (let i = 0; i < 24; i++) {
        const blue = frames[i * 3 + 2] > 218 && frames[i * 3] < 32;
        expect(blue, 'frame ' + i).toBe(i >= 6 && i < 18);
      }
      await expect(
        replacePicture(caps, clip, patch, join(root, 'too-short.mp4'), {
          startSec: 0.1,
          endSec: 0.9,
          sourceIn: 0,
        }),
      ).rejects.toThrow('不足');
      expect(createHash('sha256').update(readFileSync(clip)).digest('hex')).toBe(original);
    }

    const frameOut = join(root, 'frame.png');
    await extractFrame(ffmpegPath, clip, 0.2, frameOut);
    expect(existsSync(frameOut)).toBe(true);

    const audioOut = join(root, 'voice.wav');
    await extractAudioClip(ffmpegPath, clip, 0, 0.5, audioOut);
    expect(existsSync(audioOut)).toBe(true);

    const qcOut = join(root, 'qc.png');
    await renderQcSheet(ffmpegPath, [frameOut, kf], qcOut, 2);
    expect(existsSync(qcOut)).toBe(true);

    const animOut = join(root, 'anim.mp4');
    await renderAnimatic(ffmpegPath, {
      shots: [{ id: 's1', keyframePath: kf, durationSec: 1, subtitles: [{ id: 'c1', startSec: 0, endSec: 0.8, text: '预演' }] }],
      width: 320,
      height: 180,
      fps: 24,
      outPath: animOut,
      srtPath: join(root, 'anim.srt'),
      workDir: join(root, 'anim-work'),
      hasLibass: caps.hasLibass,
      preferredEncoder: caps.preferredEncoder,
      ffprobePath,
    });
    expect((await probeMedia(ffprobePath, animOut)).durationSec).toBeGreaterThan(0.8);

    const mockRenderer: SubtitlePngRenderer = {
      renderCue: async (spec) => {
        writeFileSync(spec.outPath, TINY_PNG);
        return spec.outPath;
      },
      dispose: async () => {},
    };

    const softOut = join(root, 'master-soft.mp4');
    const softRes = await renderMaster(ffmpegPath, {
      shots: [{ id: 's1', videoPath: clip, keyframePath: kf, durationSec: 1, subtitles: [{ id: 'c1', startSec: 0, endSec: 0.8, text: '软字幕' }], hasNativeAudio: true }],
      width: 320,
      height: 180,
      fps: 24,
      outPath: softOut,
      srtPath: join(root, 'soft.srt'),
      workDir: join(root, 'soft-work'),
      subtitleMode: 'soft',
      hasLibass: caps.hasLibass,
      preferredEncoder: caps.preferredEncoder,
      ffprobePath,
    });
    expect(softRes.effectiveSubtitleMode).toBe('soft');
    expect((await probeMedia(ffprobePath, softOut)).hasAudio).toBe(true);

    const hardOut = join(root, 'master-hard.mp4');
    const hardRes = await renderMaster(ffmpegPath, {
      shots: [
        {
          id: 's1',
          videoPath: clip,
          keyframePath: kf,
          durationSec: 1,
          subtitles: [{ id: 'c1', startSec: 0, endSec: 0.8, text: '硬字幕中文' }],
          titleCard: { text: '老孙', subtitle: '架构师', startSec: 0, endSec: 0.8 },
          hasNativeAudio: true,
        },
      ],
      width: 320,
      height: 180,
      fps: 24,
      outPath: hardOut,
      srtPath: join(root, 'hard.srt'),
      workDir: join(root, 'hard-work'),
      subtitleMode: 'hard_png_overlay',
      hasLibass: caps.hasLibass,
      preferredEncoder: caps.preferredEncoder,
      ffprobePath,
      subtitleRenderer: mockRenderer,
    });
    expect(hardRes.effectiveSubtitleMode).toBe('hard_png_overlay');
    expect(hardRes.overlayCount).toBe(2);
    expect((await probeMedia(ffprobePath, hardOut)).videoCodec).toBeTruthy();

    // Keyframe-only master (kenBurns=false, -loop 1 flag order + silent audio without loudnorm NaN)
    const staticOut = join(root, 'master-static.mp4');
    const staticRes = await renderMaster(ffmpegPath, {
      shots: [
        {
          id: 's1',
          videoPath: null,
          keyframePath: kf,
          durationSec: 1,
          subtitles: [{ id: 'c1', startSec: 0, endSec: 0.8, text: '静帧字幕' }],
          hasNativeAudio: false,
        },
      ],
      width: 320,
      height: 180,
      fps: 24,
      outPath: staticOut,
      srtPath: join(root, 'static.srt'),
      workDir: join(root, 'static-work'),
      subtitleMode: 'soft',
      hasLibass: caps.hasLibass,
      preferredEncoder: caps.preferredEncoder,
      ffprobePath,
    });
    expect(staticRes.effectiveSubtitleMode).toBe('soft');
    const staticProbe = await probeMedia(ffprobePath, staticOut);
    expect(staticProbe.durationSec).toBeGreaterThan(0.8);
    expect(staticProbe.hasAudio).toBe(true);

    // trimStartSec trims head cleanly
    const trimOut = join(root, 'master-trim.mp4');
    const trimRes = await renderMaster(ffmpegPath, {
      shots: [
        {
          id: 's_trim',
          videoPath: clip,
          keyframePath: kf,
          durationSec: 0.7,
          trimStartSec: 0.2,
          hasNativeAudio: true,
        },
      ],
      width: 320,
      height: 180,
      fps: 24,
      outPath: trimOut,
      srtPath: join(root, 'trim.srt'),
      workDir: join(root, 'trim-work'),
      subtitleMode: 'soft',
      hasLibass: caps.hasLibass,
      preferredEncoder: caps.preferredEncoder,
      ffprobePath,
    });
    expect(trimRes.durationSec).toBeCloseTo(0.7, 1);
    const trimProbe = await probeMedia(ffprobePath, trimOut);
    expect(trimProbe.durationSec).toBeGreaterThan(0.5);
  }, 30_000);

  it('keeps CJK subtitles inside portrait frames without shrinking landscape text', () => {
    for (const [width, height] of [
      [540, 960],
      [720, 1280],
      [1080, 1920],
      [2160, 3840],
    ]) {
      const { fontSize, lineUnits, maxWidth } = subtitleLayout(width, height);
      const line = '一二三四五六七八九十甲乙丙！';
      expect(wrapCjkLine(line, lineUnits)).toBe(line);
      expect(lineUnits * fontSize).toBeLessThanOrEqual(maxWidth);
      expect(maxWidth).toBeLessThanOrEqual(width * 0.88);
      expect(wrapCjkLine(line + '下一句', lineUnits)).toContain('\n');
    }
    expect(subtitleLayout(1920, 1080)).toMatchObject({ fontSize: 48, lineUnits: 18 });
  });

  it('joins only the same uninterrupted line and speaker across cuts at SRT precision', () => {
    const a = { id: 'a', startSec: 0, endSec: 28 / 24, text: '台词', speaker: '甲' };
    const b = { ...a, id: 'b', startSec: 1.167, endSec: 2 };
    const c = { ...a, id: 'c', startSec: 2, endSec: 3 };
    const cuts = [a.endSec, b.endSec];
    expect(formatSrt([a, b, c], cuts)).toBe('1\n00:00:00,000 --> 00:00:03,000\n台词\n');
    expect(a.endSec).toBe(28 / 24);
    expect(formatSrt([a, b])).toContain('2\n00:00:01,167');
    for (const change of [{ speaker: '乙' }, { text: '嗯' }, { startSec: 1.17 }, { startSec: 1 }]) {
      expect(formatSrt([a, { ...b, ...change }], cuts)).toContain('\n2\n');
    }
  });

  it('wraps CJK and ASCII text by visual width without orphan characters', () => {
    expect(videoEncoderArgs('h264_videotoolbox',1080*1920)).toContain('12M');
    expect(videoEncoderArgs('h264_videotoolbox',576*1024)).toContain('4M');
    const noOrphan = wrapCjkLine('一二三四五六七八九十一二三四！',14).split('\n');
    expect(noOrphan).toHaveLength(2);
    expect(noOrphan[1].length).toBeGreaterThan(4);
    expect(wrapCjkLine('请确认，旧模块是否可以关闭了？', 12)).toContain('请确认，\n');
    expect(wrapCjkLine('准备发版！VideoFlow 实测完成', 18)).toBe('准备发版！VideoFlow 实测完成');
    expect(wrapCjkLine('一二三四五六七八九十一二三四五六七八九十', 18)).toContain('\n');
  });
});

const local = resolveFfmpeg({ managedDir: join(tmpdir(), 'vf-no-managed') });
it.skipIf(!local.ffmpegPath || !local.ffprobePath)('成片应用入出点、变速、黑白滤镜、转场、字幕偏移以及三条音轨', async () => {
  const ff = local.ffmpegPath!;
  const probe = local.ffprobePath!;
  const root = mkdtempSync(join(tmpdir(), 'vf-剪辑-'));
  tempDirs.push(root);
  const { preferredEncoder } = await probeCapabilities(ff, probe, local.source);
  const src = join(root, '原片.mp4');
  const bgm = join(root, '音乐.wav');
  const sfx = join(root, '效果.wav');
  const out = join(root, '成片.mp4');
  const run = (...args: string[]) => execFileSync(ff, ['-v', 'error', '-y', ...args]);
  run('-f','lavfi','-i','color=red:s=320x180:d=3:r=24','-f','lavfi','-i','sine=frequency=440:duration=3',
    '-c:v','mpeg4','-c:a','aac',src);
  run('-f','lavfi','-i','sine=frequency=880:duration=3',bgm);
  run('-f','lavfi','-i','sine=frequency=1760:duration=1',sfx);
  const result = await renderMaster(ff, {
    shots: [
      { id:'a', videoPath:src, durationSec:3, trimStartSec:0.5, trimEndSec:2.5,
        speed:2, colorFilter:'bw', transition:'fade', transitionDurationSec:0.25 },
      { id:'b', videoPath:src, durationSec:1, hasNativeAudio:false,
        subtitles:[{ id:'cue', startSec:0, endSec:0.8, text:'转场后' }] },
      { id:'c', videoPath:src, durationSec:0.5 },
    ],
    width:320, height:180, fps:24, outPath:out, srtPath:join(root,'字幕.srt'),
    workDir:join(root,'work'), subtitleMode:'soft', hasLibass:false, preferredEncoder,
    ffprobePath:probe, bgmPath:bgm, bgmVolume:0.45, sfxPath:sfx, sfxVolume:0.8,
  });
  expect(result.durationSec).toBeCloseTo(2.25, 2);
  expect(Math.abs((await probeMedia(probe, out)).durationSec - 2.25)).toBeLessThan(0.09);
  expect(readFileSync(result.srtPath, 'utf8')).toContain('00:00:00,750 --> 00:00:01,550');
  const pixel = (time: string) => run('-ss',time,'-i',out,'-frames:v','1','-vf','scale=1:1','-pix_fmt','rgb24','-f','rawvideo','-');
  const early = pixel('0.30');
  const middle = pixel('0.875');
  const later = pixel('1.40');
  expect(Math.abs(early[0] - early[1])).toBeLessThan(5);
  expect(middle[0]).toBeGreaterThan(early[0] + 15);
  expect(later[0]).toBeGreaterThan(middle[0] + 15);
  const tones = (time: string) => {
    const raw = run('-ss',time,'-i',out,'-t','0.25','-vn','-ac','1','-ar','8000','-f','f32le','-');
    return [440,880,1760].map(f => {
      let x=0, y=0;
      for(let i=0; i<raw.length/4; i++){
        const phase = 2*Math.PI*f*i/8000;
        x += raw.readFloatLE(i*4)*Math.sin(phase);
        y += raw.readFloatLE(i*4)*Math.cos(phase);
      }
      return Math.hypot(x,y);
    });
  };
  const first = tones('0.25');
  const last = tones('1.25');
  expect(Math.min(...first)).toBeGreaterThan(3);
  expect(last[0]).toBeLessThan(first[0] / 8);
  expect(last[1]).toBeGreaterThan(3);
  expect(last[2]).toBeLessThan(first[2] / 8);
}, 30_000);

it.skipIf(!local.ffmpegPath || !local.ffprobePath)('连续对白替换镜头原声，跨切点不重播，可补静音和独立混音', async () => {
  const ff = local.ffmpegPath!, probe = local.ffprobePath!;
  const root = mkdtempSync(join(tmpdir(), 'vf-dialogue-'));
  tempDirs.push(root);
  const { preferredEncoder } = await probeCapabilities(ff, probe, local.source);
  const src = join(root, '原片.mp4'), stem = join(root, '对白.wav'), sfx = join(root, '效果.wav');
  const run = (...args: string[]) => execFileSync(ff, ['-v', 'error', '-y', ...args]);
  run('-f', 'lavfi', '-i', 'color=blue:s=320x180:d=1:r=24', '-f', 'lavfi', '-i',
    'sine=frequency=440:duration=1', '-c:v', 'mpeg4', '-c:a', 'aac', src);
  run('-f', 'lavfi', '-i', 'sine=frequency=900:duration=0.5', '-f', 'lavfi', '-i',
    'sine=frequency=1300:duration=0.25', '-filter_complex', '[0:a][1:a]concat=n=2:v=0:a=1', stem);
  run('-f', 'lavfi', '-i', 'sine=frequency=1700:duration=2', sfx);
  const opts = {
    shots: ['a', 'b'].map((id, i) => ({ id, videoPath: src, durationSec: 0.5, hasNativeAudio: !i,
      subtitles: [{ id, text: id, startSec: 0, endSec: 0.4 }] })),
    width: 320, height: 180, fps: 24, dialoguePath: stem,
    outPath: join(root, 'out.mp4'), srtPath: join(root, 'out.srt'), workDir: join(root, 'work'),
    subtitleMode: 'soft' as const, hasLibass: false, preferredEncoder, ffprobePath: probe,
  };
  const tones = (t: string) => {
    const pcm = run('-ss', t, '-i', opts.outPath, '-vn', '-t', '0.1', '-ac', '1', '-ar', '8000', '-f', 'f32le', '-');
    return [440, 900, 1300, 1700].map(f => {
      let x = 0, y = 0;
      for (let i = 0; i < pcm.length / 4; i++) {
        const phase = 2 * Math.PI * f * i / 8000;
        x += pcm.readFloatLE(i * 4) * Math.sin(phase);
        y += pcm.readFloatLE(i * 4) * Math.cos(phase);
      }
      return Math.hypot(x, y);
    });
  };
  for (const withFx of [false, true]) {
    await renderMaster(ff, { ...opts, sfxPath: withFx ? sfx : null });
    expect((await probeMedia(probe, opts.outPath)).durationSec).toBeCloseTo(1, 1);
    const first = tones('0.16'), second = tones('0.58'), tail = tones('0.85');
    expect(first[1]).toBeGreaterThan(3);
    expect(second[2]).toBeGreaterThan(3);
    expect(Math.max(first[0], second[0], second[1], tail[2])).toBeLessThan(0.3);
    if (withFx) expect(tail[3]).toBeGreaterThan(3);
    else expect(Math.max(...tail)).toBeLessThan(0.3);
  }
  await expect(renderMaster(ff, { ...opts, dialoguePath: join(root, 'missing.wav') })).rejects.toThrow('对白文件缺失');
}, 30_000);

it('成片拒绝无画面镜头，保留独立的子画布剪辑和导出记录', async () => {
  const { VideoFlowDb } = await import('../src/main/db');
  const { StudioStore } = await import('../src/main/studio/store');
  const { exportEpisodeMedia } = await import('../src/main/media/episode-export');
  const root = mkdtempSync(join(tmpdir(), 'vf-export-'));
  tempDirs.push(root);
  const db = new VideoFlowDb(':memory:');
  try {
    const store = new StudioStore(db);
    store.setDefaultSeriesRoot(root);
    const {
      series: { id: sid },
      index,
    } = await store.createSeries({ name: '剪辑' });
    const {
      episode: { id: eid },
      canvas,
    } = await store.createEpisode(sid, 'EP01');
    await store.mutateCanvas(sid, eid, canvas.revision, [
      { type: 'addNode', node: { title: '没有画面', kind: 'Video' } },
    ]);
    const ff = await probeCapabilities(local.ffmpegPath, local.ffprobePath, local.source);
    await expect(
      exportEpisodeMedia(store, { ...ff, ffmpegPath: ff.ffmpegPath ?? 'ffmpeg' }, sid, eid, 'master'),
    ).rejects.toThrow('没有画面');
    expect((await store.getEpisode(sid, eid)).exports).toHaveLength(0);
    if (!ff.ffmpegPath || !ff.ffprobePath) return;
    const { canvas: sub } = await store.createCanvas(sid, eid, '精剪');
    const rel = `episodes/${eid}/assets/clips/sample.mp4`;
    execFileSync(ff.ffmpegPath, [
      '-v',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=blue:s=320x180:d=2:r=24',
      '-c:v',
      'mpeg4',
      join(index.rootPath, rel),
    ]);
    await store.updateEpisodeMaster(sid, eid, { width: 320, height: 180, fps: 24, subtitleMode: 'soft' });
    await store.mutateCanvas(
      sid,
      eid,
      sub.revision,
      [
        {
          type: 'addNode',
          node: {
            kind: 'Video',
            title: '精剪片段',
            outputPath: rel,
            shotMeta: {
              dialogue: '',
              sceneLabel: '',
              audioDuckBgm: true,
              shotIndex: 1,
              subtitles: [],
              trimStartSec: 0.5,
              trimEndSec: 1.5,
              speed: 2,
            },
          },
        },
      ],
      sub.id,
    );
    const result = await exportEpisodeMedia(store, ff, sid, eid, 'master', { canvasId: sub.id });
    expect((await store.getEpisode(sid, eid)).exports[0]).toMatchObject({
      canvasId: sub.id,
      kind: 'master',
      durationSec: 0.5,
    });
    const info = await probeMedia(ff.ffprobePath, join(index.rootPath, result.assetPath));
    expect(Math.abs(info.durationSec - 0.5)).toBeLessThan(0.09);
  } finally {
    db.close();
  }
}, 30000);

it.skipIf(!local.ffmpegPath)('从同一版本提取的衔接帧按时间区分，片尾之外不能返回空图', async () => {
  const { extractFrame, frameFileName } = await import('../src/main/media/ffmpeg');
  const root = mkdtempSync(join(tmpdir(), 'vf-frame-time-'));
  tempDirs.push(root);
  const file = join(root, 'motion.mp4');
  execFileSync(local.ffmpegPath!, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'testsrc2=s=320x180:r=24:d=1',
    '-c:v',
    'mpeg4',
    file,
  ]);
  const from = join(root, frameFileName('same-version', 0.125));
  const to = join(root, frameFileName('same-version', 0.75));
  expect(from).not.toEqual(to);
  await extractFrame(local.ffmpegPath!, file, 0.125, from);
  const initial = readFileSync(from);
  await extractFrame(local.ffmpegPath!, file, 0.75, to);
  expect(initial.equals(readFileSync(from))).toBe(true);
  expect(initial.equals(readFileSync(to))).toBe(false);
  await expect(extractFrame(local.ffmpegPath!, file, 2, to)).rejects.toThrow();
  expect(readFileSync(to).length).toBeGreaterThan(100);
});

it.skipIf(!local.ffmpegPath || !local.ffprobePath)(
  '逐帧剪辑后切点保持原帧，音频编码延迟不累加',
  async () => {
    const ff = local.ffmpegPath!;
    const probe = local.ffprobePath!;
    const root = mkdtempSync(join(tmpdir(), 'vf-frames-'));
    tempDirs.push(root);
    const { preferredEncoder } = await probeCapabilities(ff, probe, local.source);
    const src = join(root, 'steps.mov');
    const out = join(root, 'out.mp4');
    const run = (...args: string[]) => execFileSync(ff, ['-v', 'error', '-y', ...args]);
    // A brightness ramp makes an off-by-one edit visible independently of the output encoder.
    run(
      '-f',
      'lavfi',
      '-i',
      'nullsrc=size=320x180:rate=24:d=1,geq=lum=24+8*N:cb=128:cr=128',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=1',
      '-c:v',
      'mpeg4',
      '-q:v',
      '1',
      '-c:a',
      'pcm_s16le',
      src,
    );
    const cuts = [
      [2, 8],
      [1, 8],
      [7, 15],
      [17, 24],
      [4, 10],
      [10, 24],
    ];
    const shots = cuts.map(([first, end], i) => ({
      id: String(i),
      videoPath: src,
      durationSec: 1,
      trimStartSec: first / 24,
      trimEndSec: end / 24,
      subtitles: i === 5 ? [{ id: 'last', text: '末镜', startSec: 0, endSec: 0.25 }] : [],
    }));
    const result = await renderMaster(ff, {
      shots,
      width: 320,
      height: 180,
      fps: 24,
      outPath: out,
      srtPath: join(root, 'out.srt'),
      workDir: join(root, 'work'),
      subtitleMode: 'soft',
      hasLibass: false,
      preferredEncoder,
      ffprobePath: probe,
    });
    const frames = run(
      '-i',
      out,
      '-vf',
      'crop=2:2',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'yuv420p',
      '-f',
      'rawvideo',
      '-',
    );
    const decoded = [...frames].filter((_, i) => i % 6 === 0).map((y) => Math.round((y - 24) / 8));
    expect(decoded).toEqual(cuts.flatMap(([a, b]) => Array.from({ length: b - a }, (_, i) => i + a)));
    expect(result.durationSec).toBe(2);
    expect(readFileSync(result.srtPath, 'utf8')).toContain('00:00:01,417 --> 00:00:01,667');
    const streams = JSON.parse(
      execFileSync(probe, ['-v', 'error', '-show_streams', '-of', 'json', out], { encoding: 'utf8' }),
    ).streams;
    for (const s of streams.slice(0, 2)) {
      expect(Number(s.start_time)).toBe(0);
      expect(Number(s.duration)).toBeCloseTo(2, 3);
    }
    expect(streams[0].avg_frame_rate).toBe('24/1');
  },
  30_000,
);

it.skipIf(!local.ffmpegPath || !local.ffprobePath)(
  '硬切只在不连续的原声边界消除爆音，连续分割不打断声音',
  async () => {
    const ff = local.ffmpegPath!;
    const probe = local.ffprobePath!;
    const root = mkdtempSync(join(tmpdir(), 'vf-audiocut-'));
    tempDirs.push(root);
    const { preferredEncoder } = await probeCapabilities(ff, probe, local.source);
    const run = (...args: string[]) => execFileSync(ff, ['-v', 'error', '-y', ...args]);
    const src = join(root, 'native.mov');
    const out = join(root, 'cut.mp4');
    // A 440.25 Hz cosine crosses a one-second split smoothly but jumps at a two-second loop.
    run(
      '-f',
      'lavfi',
      '-i',
      'color=blue:s=320x192:d=2:r=24',
      '-f',
      'lavfi',
      '-i',
      'aevalsrc=0.25*cos(2*PI*440.25*t):s=48000:d=2',
      '-c:v',
      'mpeg4',
      '-c:a',
      'pcm_s16le',
      src,
    );
    await renderMaster(ff, {
      shots: [0, 1, 0].map((offset, i) => ({
        id: String(i),
        videoPath: src,
        durationSec: 2,
        trimStartSec: offset,
        trimEndSec: offset + 1,
      })),
      width: 320,
      height: 192,
      fps: 24,
      outPath: out,
      srtPath: join(root, 'cues.srt'),
      workDir: join(root, 'work'),
      subtitleMode: 'soft',
      hasLibass: false,
      ffprobePath: probe,
      preferredEncoder,
    });
    const samples = run('-i', out, '-vn', '-ac', '1', '-ar', '48000', '-f', 'f32le', '-');
    const rms = (sec: number) => {
      let squares = 0;
      for (let n = -72; n < 72; n++) squares += samples.readFloatLE(4 * (Math.round(sec * 48000) + n)) ** 2;
      return Math.sqrt(squares / 144);
    };
    expect(rms(1)).toBeGreaterThan(rms(0.5) * 0.7);
    expect(rms(2)).toBeLessThan(rms(1) * 0.35);
    expect(Number((await probeMedia(probe, out)).durationSec)).toBeCloseTo(3, 3);
  },
  30000,
);

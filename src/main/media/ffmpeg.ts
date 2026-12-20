import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, statSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat } from 'node:fs/promises';
import { delimiter, dirname, extname, join } from 'node:path';
import { promisify } from 'node:util';
import { unzipSync } from 'fflate';
import { repairSchema, type PictureRepair } from '@shared/continuity';
import { uuidv7 } from '@shared/ids';
import type {
  FfmpegSource,
  FfmpegStatus,
  MediaProbeInfo,
  SubtitleCue,
  SubtitleMode,
  TitleCard,
  TimelineClipEdits,
} from '@shared/studio-types';
import { isLoopbackHost } from '../providers/types';
import { writeFileAtomic } from '../studio/store';
import { clampClipEdits, computeEffectiveClipDuration, overlapSec } from '@shared/timeline';
import { buildAtempoChain, buildClipVideoFilter, buildThreeTrackAudioMix, parseSceneDetectTimestamps } from './timeline-filter';

const execFileAsync = promisify(execFile);

export interface FfmpegManifestEntry {
  url: string;
  sha256: string;
  sizeBytes: number;
  licenseText?: string;
  ffmpegRelPath?: string;
  ffprobeRelPath?: string;
}

export interface FfmpegManifest {
  version: number;
  platforms: Record<string, FfmpegManifestEntry | null>;
  note?: string;
}

export interface SubtitleRenderSpec {
  width: number;
  height: number;
  text: string;
  subtitle?: string | null;
  kind: 'cue' | 'titleCard';
  position?: 'bottom-left' | 'bottom-center' | 'top-left';
  outPath: string;
}

export interface SubtitlePngRenderer {
  renderCue(spec: SubtitleRenderSpec): Promise<string>;
  dispose(): Promise<void>;
}

const capabilityCache = new Map<string, FfmpegStatus>();

function binName(base: string): string {
  return process.platform === 'win32' ? `${base}.exe` : base;
}

function isExecutableFile(filePath: string | undefined): filePath is string {
  if (!filePath || !existsSync(filePath)) return false;
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findInPath(name: string, pathEnv?: string): string | null {
  const raw = pathEnv ?? process.env.PATH ?? '';
  const dirs = raw.split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    const candidate = join(dir, binName(name));
    if (isExecutableFile(candidate)) return candidate;
  }
  if (pathEnv === undefined && process.platform === 'darwin') {
    for (const extra of ['/opt/homebrew/bin', '/usr/local/bin']) {
      const candidate = join(extra, name);
      if (isExecutableFile(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveFfmpeg(opts: {
  manualFfmpeg?: string | null;
  manualFfprobe?: string | null;
  pathEnv?: string;
  managedDir: string;
}): { source: FfmpegSource; ffmpegPath: string | null; ffprobePath: string | null } {
  const managed = (tool: string) => join(opts.managedDir, 'current', binName(tool));
  const resolveTool = (name: string, manual?: string | null) => {
    if (manual && isExecutableFile(manual)) return { source: 'manual', path: manual } as const;
    const found = findInPath(name, opts.pathEnv);
    if (found) return { source: 'path', path: found } as const;
    if (isExecutableFile(managed(name))) return { source: 'managed', path: managed(name) } as const;
    return { source: 'missing', path: null } as const;
  };
  const ffmpeg = resolveTool('ffmpeg', opts.manualFfmpeg);
  const ffprobe = resolveTool('ffprobe', opts.manualFfprobe);
  return { source: ffmpeg.source, ffmpegPath: ffmpeg.path, ffprobePath: ffprobe.path };
}

export function pickPreferredEncoder(encoders: string[], platform = process.platform): string | null {
  const set = new Set(encoders);
  const order =
    platform === 'darwin'
      ? ['h264_videotoolbox', 'libx264', 'libopenh264']
      : platform === 'win32'
        ? ['h264_mf', 'libx264', 'libopenh264']
        : ['libx264', 'libopenh264'];
  return order.find((name) => set.has(name)) ?? null;
}

export async function probeCapabilities(
  ffmpegPath: string | null,
  ffprobePath: string | null,
  source: FfmpegSource,
  manifestNote?: string | null,
  managedAvailable = false,
): Promise<FfmpegStatus> {
  if (!ffmpegPath) {
    return {
      source: 'missing',
      ffmpegPath: null,
      ffprobePath: null,
      version: null,
      hasLibass: false,
      encoders: [],
      preferredEncoder: null,
      managedAvailable,
      manifestNote: manifestNote ?? null,
    };
  }
  const cacheKey = `${source}:${ffmpegPath}:${ffprobePath ?? ''}`;
  const cached = capabilityCache.get(cacheKey);
  if (cached) {
    return { ...cached, managedAvailable, manifestNote: manifestNote ?? cached.manifestNote };
  }

  let version: string | null = null;
  let hasLibass: boolean;
  const encoders: string[] = [];

  try {
    const { stdout } = await execFileAsync(ffmpegPath, ['-version'], { timeout: 8_000 });
    const first = stdout.split(/\r?\n/)[0] ?? '';
    version = first.trim() || null;
  } catch {
    // keep null
  }
  try {
    const { stdout } = await execFileAsync(ffmpegPath, ['-hide_banner', '-filters'], { timeout: 8_000 });
    hasLibass = /\b(subtitles|ass)\b/.test(stdout);
  } catch {
    hasLibass = false;
  }
  try {
    const { stdout } = await execFileAsync(ffmpegPath, ['-hide_banner', '-encoders'], { timeout: 8_000 });
    for (const candidate of ['h264_videotoolbox', 'h264_mf', 'libx264', 'libopenh264']) {
      if (new RegExp(`\\b${candidate}\\b`).test(stdout)) {
        encoders.push(candidate);
      }
    }
  } catch {
    // empty
  }

  const status: FfmpegStatus = {
    source,
    ffmpegPath,
    ffprobePath,
    version,
    hasLibass,
    encoders,
    preferredEncoder: pickPreferredEncoder(encoders),
    managedAvailable,
    manifestNote: manifestNote ?? null,
  };
  capabilityCache.set(cacheKey, status);
  return status;
}

export function clearCapabilityCache(): void {
  capabilityCache.clear();
}

export async function loadFfmpegManifest(manifestPath: string): Promise<FfmpegManifest> {
  const raw = await readFile(manifestPath, 'utf8');
  return JSON.parse(raw) as FfmpegManifest;
}

export function currentPlatformKey(): string {
  const plat = process.platform === 'darwin' ? 'darwin' : process.platform === 'win32' ? 'win32' : 'linux';
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  return `${plat}-${arch}`;
}

export async function downloadManagedFfmpeg(
  entry: FfmpegManifestEntry,
  managedRoot: string,
  opts?: { allowLoopbackHttp?: boolean; licenseFallback?: string },
): Promise<{ ffmpegPath: string; ffprobePath: string | null }> {
  const parsedUrl = new URL(entry.url);
  if (parsedUrl.protocol !== 'https:') {
    if (!(opts?.allowLoopbackHttp && parsedUrl.protocol === 'http:' && isLoopbackHost(parsedUrl.hostname))) {
      throw new Error(`托管下载仅允许 HTTPS 地址：${entry.url}`);
    }
  }

  const res = await fetch(entry.url);
  if (!res.ok) {
    throw new Error(`FFmpeg 托管包下载失败：HTTP ${res.status}`);
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.byteLength !== entry.sizeBytes) {
    throw new Error(
      `FFmpeg 托管包大小校验失败：期望 ${entry.sizeBytes} 字节，实际 ${bytes.byteLength} 字节`,
    );
  }
  const digest = createHash('sha256').update(bytes).digest('hex');
  if (digest.toLowerCase() !== entry.sha256.toLowerCase()) {
    throw new Error(`FFmpeg 托管包 SHA-256 校验失败：期望 ${entry.sha256}，实际 ${digest}`);
  }

  const stagingDir = join(managedRoot, `.staging-${uuidv7()}`);
  const currentDir = join(managedRoot, 'current');
  const backupDir = join(managedRoot, `.backup-${uuidv7()}`);
  await mkdir(stagingDir, { recursive: true });

  try {
    const files = unzipSync(new Uint8Array(bytes));
    const ffmpegTargetName = entry.ffmpegRelPath ?? binName('ffmpeg');
    const ffprobeTargetName = entry.ffprobeRelPath ?? binName('ffprobe');

    let extractedFfmpeg: string | null = null;
    let extractedFfprobe: string | null = null;

    for (const [rawEntryName, content] of Object.entries(files)) {
      const normalized = rawEntryName.replace(/\\/g, '/').replace(/^\/+/, '');
      if (normalized.endsWith('/') || normalized.split('/').includes('..')) {
        continue;
      }
      const isFfmpeg = normalized === ffmpegTargetName || normalized.endsWith(`/${binName('ffmpeg')}`);
      const isFfprobe = normalized === ffprobeTargetName || normalized.endsWith(`/${binName('ffprobe')}`);
      const isLicense = /license|copying/i.test(normalized);
      if (!isFfmpeg && !isFfprobe && !isLicense) {
        continue;
      }
      const outName = isFfmpeg ? binName('ffmpeg') : isFfprobe ? binName('ffprobe') : normalized.split('/').pop()!;
      const dest = join(stagingDir, outName);
      await writeFileAtomic(dest, content);
      if (process.platform !== 'win32' && (isFfmpeg || isFfprobe)) {
        chmodSync(dest, 0o755);
      }
      if (isFfmpeg) extractedFfmpeg = dest;
      if (isFfprobe) extractedFfprobe = dest;
    }

    if (!extractedFfmpeg || !extractedFfprobe) {
      throw new Error('托管压缩包必须同时包含 ffmpeg 和 ffprobe');
    }

    await writeFileAtomic(
      join(stagingDir, 'THIRD_PARTY_FFMPEG_LICENSE.txt'),
      entry.licenseText ??
        opts?.licenseFallback ??
        'This managed build uses FFmpeg (LGPL-2.1+) with optional OpenH264 (BSD-2-Clause), excluding GPL libx264.\n',
    );

    await mkdir(managedRoot, { recursive: true });
    if (existsSync(currentDir)) {
      await rename(currentDir, backupDir);
    }
    try {
      await rename(stagingDir, currentDir);
    } catch (error) {
      if (existsSync(backupDir) && !existsSync(currentDir)) await rename(backupDir, currentDir);
      throw error;
    }
    await rm(backupDir, { recursive: true, force: true }).catch(() => {});
    clearCapabilityCache();

    const finalFfmpeg = join(currentDir, binName('ffmpeg'));
    const finalFfprobe = extractedFfprobe ? join(currentDir, binName('ffprobe')) : null;
    return { ffmpegPath: finalFfmpeg, ffprobePath: finalFfprobe };
  } catch (err) {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}

export async function probeMedia(ffprobePath: string, filePath: string): Promise<MediaProbeInfo> {
  const st = await stat(filePath);
  const { stdout } = await execFileAsync(
    ffprobePath,
    ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', filePath],
    { timeout: 15_000 },
  );
  const data = JSON.parse(stdout) as {
    format?: { duration?: string };
    streams?: Array<{
      codec_type?: string;
      codec_name?: string;
      width?: number;
      height?: number;
      r_frame_rate?: string;
      avg_frame_rate?: string;
      side_data_list?: Array<{ rotation?: number }>;
      tags?: { rotate?: string };
    }>;
  };
  const vStream = data.streams?.find((s) => s.codec_type === 'video');
  const aStream = data.streams?.find((s) => s.codec_type === 'audio');
  const parseRate = (raw?: string): number => {
    if (!raw || !raw.includes('/')) return Number(raw) || 0;
    const [num, den] = raw.split('/').map(Number);
    return den ? num / den : 0;
  };
  const rotation = Number(
    vStream?.side_data_list?.find((s) => s.rotation != null)?.rotation ?? vStream?.tags?.rotate ?? 0,
  );
  const swap = Math.abs(rotation % 180) === 90;
  return {
    durationSec: Number(data.format?.duration ?? 0) || 0,
    width: (swap ? vStream?.height : vStream?.width) ?? 0,
    height: (swap ? vStream?.width : vStream?.height) ?? 0,
    fps: Number((parseRate(vStream?.avg_frame_rate) || parseRate(vStream?.r_frame_rate)).toFixed(3)),
    videoCodec: vStream?.codec_name ?? null,
    audioCodec: aStream?.codec_name ?? null,
    hasAudio: Boolean(aStream),
    sizeBytes: st.size,
  };
}

export function videoEncoderArgs(encoder: string | null, pixels = 0): string[] {
  const bitrate = pixels >= 1920 * 1080 ? '12M' : '4M';
  if (encoder === 'libx264') {
    return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p'];
  }
  if (encoder === 'h264_videotoolbox') {
    return ['-c:v', 'h264_videotoolbox', '-b:v', bitrate, '-pix_fmt', 'yuv420p'];
  }
  if (encoder === 'h264_mf') {
    return ['-c:v', 'h264_mf', '-b:v', bitrate, '-pix_fmt', 'yuv420p'];
  }
  if (encoder === 'libopenh264') {
    return ['-c:v', 'libopenh264', '-b:v', bitrate, '-pix_fmt', 'yuv420p'];
  }
  return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p'];
}

/** Keep the original private. The user can review this short, silent copy
 * before choosing to run SDPose at the configured ComfyUI endpoint. */
export async function prepareRehearsal(ff:FfmpegStatus,source:string,destination:string,aspect:number,duration:number){
 if(!ff.ffprobePath||!ff.ffmpegPath||!ff.preferredEncoder)throw new Error('导入排练需要 FFmpeg、FFprobe 和 H.264 编码器');
 if(!Number.isFinite(aspect+duration)||aspect<=0||duration<=0||duration>15.05)throw new Error('请在 15 秒以内的镜头上使用排练视频');
 const info=await probeMedia(ff.ffprobePath,source);
 if(!info.width||!info.height||!info.fps||info.durationSec<=0)throw new Error('排练视频没有可用画面');
 if(Math.abs(info.width/info.height/aspect-1)>.06)throw new Error('排练视频和本镜画幅不同，请先用相同画幅拍摄或裁剪');
 const scale=Math.min(1,1024/Math.max(info.width,info.height));
 const even=(x:number)=>Math.max(2,Math.round(x*scale/2)*2);
 const size=even(info.width)+':'+even(info.height);
 await mkdir(dirname(destination),{recursive:true});
 const tmp=destination+'.'+uuidv7()+'.mp4';
 try{
   await execFileAsync(ff.ffmpegPath,['-nostdin','-loglevel','error','-i',source,'-map','0:v:0','-an','-sn','-dn','-map_metadata','-1','-map_chapters','-1',
     '-vf','fps=24,scale='+size+':flags=lanczos,setsar=1','-frames:v',String(Math.ceil(duration*24)),...videoEncoderArgs(ff.preferredEncoder),
     '-movflags','+faststart',tmp],{timeout:120000});
   const exported=await probeMedia(ff.ffprobePath,tmp);
   if(exported.hasAudio||!exported.width||!exported.height||exported.durationSec<=0||Math.abs(exported.fps-24)>.06)throw new Error('排练视频转码失败');
   await rename(tmp,destination);
   return exported;
 }finally{
   await rm(tmp,{force:true}).catch(()=>{});
 }
}

/** Change a frame interval without changing the timeline or borrowing the
 * replacement's sound. AAC is remuxed, including its original priming. */
export async function replacePicture(ff:FfmpegStatus,original:string,insert:string,outPath:string,options:Omit<PictureRepair,'sourcePath'>){
 if(!ff.ffmpegPath||!ff.ffprobePath||!ff.preferredEncoder)throw new Error('本地补画面需要 FFmpeg、FFprobe 和 H.264 编码器');
 if(original===outPath||insert===outPath)throw new Error('请另存为新版本');
 const edit=repairSchema.parse({...options,sourcePath:insert});
 const [base,alt]=await Promise.all([probeMedia(ff.ffprobePath,original),probeMedia(ff.ffprobePath,insert)]);
 if(!base.width||!base.height||!alt.width||!alt.height||!base.fps||!alt.fps)throw new Error('请使用可解码的视频补画面');
 if(!base.hasAudio)throw new Error('本镜没有可保留的原声，请直接更换视频');
 const {width,height,fps}=base;
 if(Math.abs(alt.width/alt.height/(width/height)-1)>.06)throw new Error('补拍素材与本镜画幅不同，请先裁剪');
 const start=Math.round(edit.startSec*fps);
 const end=Math.round(edit.endSec*fps);
 if(end<=start||end>Math.round(base.durationSec*fps))throw new Error('替换区间超出视频或短于一帧');
 if(edit.sourceIn+(end-start)/fps>alt.durationSec+.5/fps)throw new Error('补画面素材长度不足，请提前补画面入点或缩短区间');
 const zoom=edit.zoom??1;
 const cropWidth=Math.floor(Math.min(alt.width,alt.height*width/height)/zoom/2)*2;
 const cropHeight=Math.floor(Math.min(alt.height,alt.width*height/width)/zoom/2)*2;
 const crop=`crop=${cropWidth}:${cropHeight}:(iw-ow)*${edit.panX??.5}:(ih-oh)*${edit.panY??.5}`;
 const filter=[
    `[0:v:0]setpts=PTS-STARTPTS,fps=${fps}:start_time=0,setsar=1[main]`,
    `[1:v:0]setpts=PTS-STARTPTS,fps=${fps}:start_time=0,trim=end_frame=${end-start},${crop},scale=${width}:${height}:flags=lanczos,setsar=1,setpts=PTS-STARTPTS+${start}[patch]`,
    `[main][patch]overlay=0:0:enable='between(n,${start},${end-1})'[out]`,
 ].join(';');
 const tmp=outPath+'.'+uuidv7()+'.mp4';
 await mkdir(dirname(outPath),{recursive:true});
 try{
   const args=['-nostdin','-v','error','-i',original,'-ss',String(edit.sourceIn),'-t',String((end-start)/fps),'-i',insert,
    '-filter_complex',filter,'-map','[out]','-map','0:a:0','-map_metadata','-1',
    ...videoEncoderArgs(ff.preferredEncoder,width*height),
    '-c:a',base.audioCodec==='aac'?'copy':'aac','-movflags','+faststart',tmp];
   await execFileAsync(ff.ffmpegPath,args,{timeout:300000});
   const info=await probeMedia(ff.ffprobePath,tmp);
   if(!info.hasAudio||info.width!==width||info.height!==height||Math.abs(info.durationSec-base.durationSec)>1.1/fps)
      throw new Error('补画面后的声音、画幅或时长校验失败');
   await rename(tmp,outPath);
   return {startSec:start/fps,endSec:end/fps};
 }finally{await rm(tmp,{force:true}).catch(()=>{})}
}

export function frameFileName(sourceId: string, timeSec: number): string {
  if (!Number.isFinite(timeSec) || timeSec < 0) throw new Error('抽帧时间无效');
  const source = createHash('sha256').update(sourceId).digest('hex').slice(0, 20);
  return `frame-${source}-${Math.round(timeSec * 1_000_000)}.png`;
}

// A seek rounded up by one microsecond can discard exactly the requested frame.
function seekTime(seconds: number): string {
  return (Math.floor(seconds * 1_000_000) / 1_000_000).toFixed(6);
}

export async function extractFrame(
  ffmpegPath: string,
  videoPath: string,
  timeSec: number,
  outImagePath: string,
): Promise<string> {
  if (!Number.isFinite(timeSec) || timeSec < 0) throw new Error('抽帧时间无效');
  return saveFrame(ffmpegPath, ['-ss', seekTime(timeSec), '-i', videoPath], outImagePath);
}

async function saveFrame(ffmpegPath: string, args: string[], outImagePath: string): Promise<string> {
  await mkdir(dirname(outImagePath), { recursive: true });
  // ffmpeg can exit successfully without writing a frame when seeking beyond EOF.
  const tmp = `${outImagePath}.${uuidv7()}${extname(outImagePath)}`;
  try {
    await execFileAsync(
      ffmpegPath,
      ['-y', '-loglevel', 'error', ...args, '-frames:v', '1', '-q:v', '2', tmp],
      { timeout: 30_000 },
    );
    if (!(await stat(tmp).catch(() => null))?.size) throw new Error('该时间点没有可用画面，请检查素材时长');
    await rename(tmp, outImagePath);
    return outImagePath;
  } finally {
    await rm(tmp, { force: true }).catch(() => {});
  }
}

export async function extractAudioClip(
  ffmpegPath: string,
  videoPath: string,
  startSec: number,
  endSec: number,
  outWavPath: string,
  sampleRate = 32000,
): Promise<string> {
  const duration = Math.max(0.2, endSec - startSec);
  await mkdir(join(outWavPath, '..'), { recursive: true });
  await execFileAsync(
    ffmpegPath,
    [
      '-y',
      '-loglevel',
      'error',
      '-ss',
      String(Math.max(0, startSec)),
      '-t',
      String(duration),
      '-i',
      videoPath,
      '-vn',
      '-acodec',
      'pcm_s16le',
      '-ar',
      String(sampleRate),
      '-ac',
      '1',
      outWavPath,
    ],
    { timeout: 30_000 },
  );
  return outWavPath;
}

/** Keep a fourteen-character line inside the portrait safe area, including its outline. */
export function subtitleLayout(width: number, height: number) {
  const maxWidth = Math.floor(width * 0.88);
  const fontSize = Math.max(14, Math.round(Math.min(height * 0.044, width * 0.059)));
  const lineUnits = Math.max(1, Math.min(18, Math.floor(maxWidth / fontSize)));
  return { fontSize, maxWidth, lineUnits };
}

export function wrapCjkLine(text: string, maxUnits = 18): string {
  const lines: string[] = [];
  for (const para of text.split(/\r?\n/)) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    const chars = Array.from(trimmed);
    const units = chars.map((ch) => ch.codePointAt(0)! <= 0x7f ? 0.55 : 1);
    let total = units.reduce((a, b) => a + b, 0);
    const limit = Math.max(1, maxUnits);
    let start = 0;
    while (total > limit + 1e-6) {
      const target = total / Math.ceil(total / limit);
      let best = Infinity, at = start + 1, used = 0;
      for (let j = start; j < chars.length - 1; j++) {
        used += units[j];
        if (used > limit + 1e-6) break;
        const a = chars[j], b = chars[j+1];
        // Prefer clauses and spaces. Leave room for a full last line, including punctuation.
        let penalty = Math.abs(target - used);
        if (/^[，。！？；：、…）》」』,.:;!?)]$/.test(b) || /^[（《「『(]$/.test(a)) penalty += limit * 2;
        if (/[a-z0-9_]/i.test(a) && /[a-z0-9_]/i.test(b)) penalty += limit;
        if (/[，。！？；：、,.?!\s]/.test(a)) penalty -= Math.min(4, used, total - used);
        if (total - used > (Math.ceil(total / limit) - 1) * limit + 1e-6) penalty += limit * 3;
        if (penalty < best) { best = penalty; at = j + 1; }
      }
      lines.push(chars.slice(start, at).join('').trim());
      for (let j = start; j < at; j++) total -= units[j];
      start = at;
    }
    const tail = chars.slice(start).join('').trim();
    if (tail) lines.push(tail);
  }
  return lines.join('\n');
}

function fmtSrtTime(sec: number): string {
  const totalMs = Math.round(Math.max(0, sec) * 1000);
  const h = Math.floor(totalMs / 3_600_000);
  const m = Math.floor(totalMs / 60_000) % 60;
  const s = Math.floor(totalMs / 1000) % 60;
  const ms = totalMs % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`;
}

export function formatSrt(cues: SubtitleCue[], cutTimes: number[] = []): string {
  const cuts = new Set(cutTimes.map((t) => Math.round(t * 1000)));
  const lines: SubtitleCue[] = [];
  for (const cue of cues) {
    const last = lines.at(-1);
    const start = Math.round(cue.startSec * 1000);
    // A continuous utterance split for per-shot rendering should remain one subtitle.
    if (
      last &&
      cuts.has(start) &&
      start === Math.round(last.endSec * 1000) &&
      last.text === cue.text &&
      (last.speaker ?? null) === (cue.speaker ?? null)
    ) {
      last.endSec = cue.endSec;
    } else {
      lines.push({ ...cue });
    }
  }
  return lines
    .map(
      (cue, idx) =>
        `${idx + 1}\n${fmtSrtTime(cue.startSec)} --> ${fmtSrtTime(cue.endSec)}\n${wrapCjkLine(cue.text)}\n`,
    )
    .join('\n');
}

export interface ShotRenderInput extends TimelineClipEdits {
  id: string;
  videoPath?: string | null;
  keyframePath?: string | null;
  durationSec: number;
  subtitles?: SubtitleCue[];
  titleCard?: TitleCard | null;
  hasNativeAudio?: boolean;
}

export async function renderQcSheet(
  ffmpegPath: string,
  imagePaths: string[],
  outPath: string,
  cols = 4,
): Promise<string> {
  if (imagePaths.length === 0) {
    throw new Error('生成质检拼图至少需要 1 张图片');
  }
  await mkdir(join(outPath, '..'), { recursive: true });
  const c = Math.max(1, Math.min(cols, imagePaths.length));
  const r = Math.ceil(imagePaths.length / c);
  const args = ['-y', '-loglevel', 'error'];
  for (const p of imagePaths) {
    args.push('-i', p);
  }
  const filters: string[] = [];
  const pads: string[] = [];
  for (let i = 0; i < imagePaths.length; i += 1) {
    filters.push(`[${i}:v]scale=480:270:force_original_aspect_ratio=decrease,pad=480:270:(ow-iw)/2:(oh-ih)/2,setsar=1[v${i}]`);
    pads.push(`[v${i}]`);
  }
  const totalSlots = c * r;
  if (imagePaths.length < totalSlots) {
    // Pad trailing slots cleanly with black frames via concat or pad
    filters.push(`color=c=black:s=480x270:d=1[blk]`);
    const extra = totalSlots - imagePaths.length;
    if (extra === 1) {
      pads.push('[blk]');
    } else {
      filters.push(`[blk]split=${extra}${Array.from({ length: extra }, (_, k) => `[b${k}]`).join('')}`);
      for (let k = 0; k < extra; k += 1) pads.push(`[b${k}]`);
    }
  }
  filters.push(`${pads.join('')}concat=n=${totalSlots}:v=1:a=0,tile=${c}x${r}[out]`);
  args.push('-filter_complex', filters.join(';'), '-map', '[out]', '-frames:v', '1', outPath);
  await execFileAsync(ffmpegPath, args, { timeout: 60_000 });
  return outPath;
}

function escapeFilterPath(filePath: string): string {
  return filePath
    .replace(/\\/g, '/')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/,/g, '\\,')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]');
}

export interface RenderMasterOptions {
  shots: ShotRenderInput[];
  width: number;
  height: number;
  fps: number;
  outPath: string;
  srtPath: string;
  workDir: string;
  subtitleMode: SubtitleMode;
  hasLibass: boolean;
  preferredEncoder: string | null;
  loudnessLufs?: number;
  dialoguePath?: string | null;
  bgmPath?: string | null;
  bgmVolume?: number;
  sfxPath?: string | null;
  sfxVolume?: number;
  ffprobePath?: string | null;
  subtitleRenderer?: SubtitlePngRenderer;
  onProgress?: (percent: number, stage: string) => void;
}

export interface RenderMasterResult {
  outPath: string;
  srtPath: string;
  effectiveSubtitleMode: SubtitleMode;
  durationSec: number;
  overlayCount: number;
}

function clipInput(shot: ShotRenderInput): string[] {
  const start = Math.max(0, shot.trimStartSec ?? 0);
  const length = shot.trimEndSec == null ? shot.durationSec * (shot.speed ?? 1) : shot.trimEndSec - start;
  return [...(start > 0 ? ['-ss', seekTime(start)] : []), '-t', String(length), '-i', shot.videoPath!];
}

function scaledVideo(width: number, height: number, fps: number): string {
  // An in point between source frames can leave a positive PTS, amplified by slow motion.
  // Set the output grid's origin explicitly so the first slot cannot go missing.
  return `scale=${width}:${height}:force_original_aspect_ratio=decrease:out_range=tv,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2,fps=${fps}:start_time=0,setsar=1,format=yuv420p`;
}

function clipPicture(shot: ShotRenderInput, base: string): string {
  const edits = buildClipVideoFilter({
    speed: shot.videoPath ? shot.speed : 1,
    colorFilter: shot.colorFilter,
  });
  return [edits, base, `tpad=stop_mode=clone:stop_duration=${shot.durationSec}`].filter(Boolean).join(',');
}

/** Sample the actual edited picture, without burning captions into the next shot's input. */
export async function extractClipBoundary(
  ffmpegPath: string,
  shot: ShotRenderInput,
  output: Pick<RenderMasterOptions, 'width' | 'height' | 'fps'>,
  side: 'first' | 'last',
  previewOnly: boolean,
): Promise<Buffer> {
  if (!shot.videoPath || !existsSync(shot.videoPath)) throw new Error('缺少衔接所需的视频素材');
  const { width, height, fps } = output;
  const frame = side === 'first' ? 0 : Math.max(0, Math.round(shot.durationSec * fps) - 1);
  const picture = clipPicture(shot, scaledVideo(width, height, fps));
  const previewScale = previewOnly ? ',scale=640:360:force_original_aspect_ratio=decrease' : '';
  const { stdout } = await execFileAsync(
    ffmpegPath,
    [
      '-v',
      'error',
      ...clipInput(shot),
      '-vf',
      `${picture},select=eq(n\\,${frame})${previewScale}`,
      '-frames:v',
      '1',
      '-an',
      '-c:v',
      previewOnly ? 'mjpeg' : 'png',
      '-f',
      'image2pipe',
      'pipe:1',
    ],
    { encoding: 'buffer', timeout: 45_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (!stdout.length) throw new Error('剪辑点没有可用画面，请检查素材时长');
  return stdout;
}

// A short envelope suppresses a sample discontinuity without changing picture or
// audio timing. Preserve the uninterrupted waveform when splitting one source.
function needsAudioFade(a: ShotRenderInput, b: ShotRenderInput, overlap: number): boolean {
  if (overlap > 0) return false;
  return (
    a.videoPath !== b.videoPath ||
    a.hasNativeAudio !== b.hasNativeAudio ||
    a.speed !== b.speed ||
    Math.abs((a.trimEndSec ?? a.durationSec) - (b.trimStartSec ?? 0)) > 1e-6
  );
}

async function normalizeShotSegment(
  ffmpegPath: string,
  shot: ShotRenderInput,
  segPath: string,
  width: number,
  height: number,
  fps: number,
  encoder: string | null,
  ffprobePath?: string | null,
  kenBurns = false,
  overlays: Array<{ path: string; start: number; end: number }> = [],
  fadeIn = false,
  fadeOut = false,
): Promise<number> {
  const safeDur = shot.durationSec;
  const frames = Math.max(1, Math.round(safeDur * fps));
  const args = ['-y', '-loglevel', 'error'];

  let nextInputIdx: number;
  let audioMap: string;
  let baseVf: string;

  if (shot.videoPath && existsSync(shot.videoPath)) {
    let hasAudio: boolean;
    if (ffprobePath) {
      try {
        const info = await probeMedia(ffprobePath, shot.videoPath);
        hasAudio = info.hasAudio;
      } catch {
        hasAudio = false;
      }
    } else {
      hasAudio = Boolean(shot.hasNativeAudio);
    }
    if (shot.hasNativeAudio === false) hasAudio = false;
    args.push(...clipInput(shot));
    if (!hasAudio) {
      args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
      nextInputIdx = 2;
      audioMap = '1:a:0';
    } else {
      nextInputIdx = 1;
      audioMap = '0:a:0';
    }
    baseVf = scaledVideo(width, height, fps);
  } else if (shot.keyframePath && existsSync(shot.keyframePath)) {
    if (!kenBurns) {
      // Loop single image for static duration
      args.push('-loop', '1');
    }
    args.push('-i', shot.keyframePath, '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
    nextInputIdx = 2;
    audioMap = '1:a:0';
    baseVf = kenBurns
      ? `scale=${width * 2}:${height * 2}:force_original_aspect_ratio=increase:out_range=tv,crop=${width * 2}:${height * 2},zoompan=z='min(zoom+0.0008,1.08)':d=${frames}:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${width}x${height}:fps=${fps},setsar=1,format=yuv420p`
      : scaledVideo(width, height, fps);
  } else {
    args.push(
      '-f',
      'lavfi',
      '-i',
      `color=c=0x18181b:s=${width}x${height}:r=${fps}:d=${safeDur}`,
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=stereo',
    );
    nextInputIdx = 2;
    audioMap = '1:a:0';
    baseVf = 'format=yuv420p';
  }

  baseVf = clipPicture(shot, baseVf);
  if (overlays.length === 0) {
    args.push('-vf', baseVf, '-map', '0:v:0', '-map', audioMap);
  } else {
    const parts: string[] = [`[0:v]${baseVf}[vbase]`];
    let currentLabel = '[vbase]';
    for (let i = 0; i < overlays.length; i += 1) {
      const idx = nextInputIdx++;
      args.push('-i', overlays[i].path);
      // Millisecond rounding can shift both edges one frame at 24 fps.
      const start = Math.max(0, Math.round(overlays[i].start * fps));
      const end = Math.min(frames, Math.max(start + 1, Math.round(overlays[i].end * fps)));
      const outLabel = i === overlays.length - 1 ? '[vout]' : `[vov${i}]`;
      parts.push(`${currentLabel}[${idx}:v]overlay=0:0:enable='gte(n,${start})*lt(n,${end})'${outLabel}`);
      currentLabel = outLabel;
    }
    args.push('-filter_complex', parts.join(';'), '-map', '[vout]', '-map', audioMap);
  }

  const audio = [buildAtempoChain(shot.speed ?? 1), 'apad'];
  if (audioMap === '0:a:0') {
    if (fadeIn) audio.push('afade=t=in:d=0.008:curve=qsin');
    if (fadeOut) audio.push(`afade=t=out:st=${safeDur - 0.008}:d=0.008:curve=qsin`);
  }
  args.push(
    '-af', audio.join(','),
    '-t',
    String(safeDur),
    '-ar',
    '48000',
    '-ac',
    '2',
    ...videoEncoderArgs(encoder, width * height),
    // Keep PCM until the final encode. Per-segment AAC priming otherwise moves every cut.
    '-c:a', 'pcm_s16le',
    '-movie_timescale', '48000',
    segPath,
  );

  await execFileAsync(ffmpegPath, args, { timeout: 180_000 });
  return safeDur;
}

async function detectMaxVolumeDb(ffmpegPath: string, filePath: string): Promise<number | null> {
  try {
    const { stderr } = await execFileAsync(
      ffmpegPath,
      ['-hide_banner', '-v', 'info', '-i', filePath, '-vn', '-af', 'volumedetect', '-f', 'null', '-'],
      { timeout: 30_000 },
    );
    const match = /max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/.exec(stderr);
    return match ? Number(match[1]) : null;
  } catch {
    return null;
  }
}

export async function renderAnimatic(
  ffmpegPath: string,
  opts: Omit<RenderMasterOptions, 'subtitleMode'> & { subtitleMode?: SubtitleMode },
): Promise<RenderMasterResult> {
  return renderMaster(ffmpegPath, {
    ...opts,
    shots: opts.shots.map((s) => ({ ...s, videoPath: null })),
    subtitleMode: opts.subtitleMode ?? 'soft',
  }, true);
}

export async function renderMaster(
  ffmpegPath: string,
  opts: RenderMasterOptions,
  kenBurns = false,
): Promise<RenderMasterResult> {
  if (opts.shots.length === 0) {
    throw new Error('没有可渲染的镜头');
  }
  await mkdir(opts.workDir, { recursive: true });
  await mkdir(join(opts.outPath, '..'), { recursive: true });
  await mkdir(join(opts.srtPath, '..'), { recursive: true });

  if (opts.dialoguePath) {
    if (!existsSync(opts.dialoguePath)) throw new Error('连续对白文件缺失，请重新导入或恢复镜头原声');
    if (opts.ffprobePath && !(await probeMedia(opts.ffprobePath, opts.dialoguePath)).hasAudio)
      throw new Error('连续对白文件没有可用音轨，请重新导入');
  }

  let effectiveSubtitleMode: SubtitleMode = opts.subtitleMode;
  if (effectiveSubtitleMode === 'hard_libass' && !opts.hasLibass) {
    effectiveSubtitleMode = opts.subtitleRenderer ? 'hard_png_overlay' : 'soft';
  }
  if (effectiveSubtitleMode === 'hard_png_overlay' && !opts.subtitleRenderer) {
    effectiveSubtitleMode = 'soft';
  }

  const shots = opts.shots.map(shot => {
    // With no explicit out point, legacy durationSec denotes the length after seeking.
    const rawDuration = shot.trimEndSec === undefined
      ? shot.durationSec + (shot.trimStartSec ?? 0) : shot.durationSec;
    const edits = clampClipEdits(shot, rawDuration);
    const durationSec = computeEffectiveClipDuration(rawDuration, edits, opts.fps);
    return {
      ...shot, ...edits, durationSec,
      ...(opts.dialoguePath ? { hasNativeAudio: false } : {}),
      subtitles: shot.subtitles?.map(cue => ({
        ...cue, startSec: Math.max(0, cue.startSec), endSec: Math.min(durationSec, cue.endSec),
      })).filter(cue => cue.endSec > cue.startSec),
    };
  });
  const overlaps = shots.map((shot, index) => index > 0
    ? overlapSec(shots[index - 1].durationSec, shot.durationSec, shots[index - 1], opts.fps) : 0);
  const segPaths: string[] = [];
  const globalCues: SubtitleCue[] = [];
  const cutTimes: number[] = [];
  const { lineUnits } = subtitleLayout(opts.width, opts.height);
  let overlayCount = 0;
  let cursor = 0;

  for (let i = 0; i < opts.shots.length; i += 1) {
    const shot = shots[i];
    cursor -= overlaps[i];
    if (i > 0 && overlaps[i] === 0) cutTimes.push(cursor);
    const segPath = join(opts.workDir, `seg_${String(i).padStart(3, '0')}.mov`);
    opts.onProgress?.(Math.round((i / opts.shots.length) * 55), `归一化镜头 ${i + 1}/${opts.shots.length}`);

    // Render hard PNG subtitle & titleCard overlays per shot before concat so FFmpeg never drops
    // exhausted 1-frame PNGs across concat shot boundaries or deadlocks on multi-loop filtergraphs.
    const shotOverlays: Array<{ path: string; start: number; end: number }> = [];
    if (effectiveSubtitleMode === 'hard_png_overlay' && opts.subtitleRenderer) {
      const cues = shot.subtitles ?? [];
      for (let c = 0; c < cues.length; c += 1) {
        const cue = cues[c];
        const pngPath = join(opts.workDir, `shot_${i}_cue_${c}.png`);
        await opts.subtitleRenderer.renderCue({
          width: opts.width,
          height: opts.height,
          text: wrapCjkLine(cue.text, lineUnits),
          subtitle: cue.speaker ?? null,
          kind: 'cue',
          outPath: pngPath,
        });
        shotOverlays.push({ path: pngPath, start: cue.startSec, end: cue.endSec });
      }
      if (shot.titleCard && shot.titleCard.text.trim()) {
        const pngPath = join(opts.workDir, `shot_${i}_card.png`);
        await opts.subtitleRenderer.renderCue({
          width: opts.width,
          height: opts.height,
          text: shot.titleCard.text,
          subtitle: shot.titleCard.subtitle ?? null,
          kind: 'titleCard',
          position: shot.titleCard.position ?? 'bottom-left',
          outPath: pngPath,
        });
        shotOverlays.push({ path: pngPath, start: shot.titleCard.startSec, end: shot.titleCard.endSec });
      }
      overlayCount += shotOverlays.length;
    }

    const segDur = await normalizeShotSegment(
      ffmpegPath,
      shot,
      segPath,
      opts.width,
      opts.height,
      opts.fps,
      opts.preferredEncoder,
      opts.ffprobePath,
      kenBurns,
      shotOverlays,
      i > 0 && needsAudioFade(shots[i - 1], shot, overlaps[i]),
      i + 1 < shots.length && needsAudioFade(shot, shots[i + 1], overlaps[i + 1]),
    );
    segPaths.push(segPath);
    for (const cue of shot.subtitles ?? []) {
      globalCues.push({
        ...cue,
        startSec: cursor + cue.startSec,
        endSec: cursor + Math.min(segDur, cue.endSec),
      });
    }
    cursor += segDur;
  }

  // Always write sidecar SRT
  globalCues.sort((a, b) => a.startSec - b.startSec);
  await writeFileAtomic(opts.srtPath, formatSrt(globalCues, cutTimes));

  // Concat normalized segments
  const concatPath = join(opts.workDir, 'concat.mov');
  opts.onProgress?.(60, '拼接镜头片段');
  if (overlaps.some(value => value > 0)) {
    const parts: string[] = [];
    const args = ['-y', '-loglevel', 'error'];
    let duration = shots[0].durationSec;
    for (const [i, path] of segPaths.entries()) {
      args.push('-i', path);
      const length = shots[i].durationSec;
      parts.push(`[${i}:v]fps=${opts.fps},settb=AVTB,trim=duration=${length},setpts=PTS-STARTPTS[v${i}]`);
      parts.push(`[${i}:a]aresample=48000,apad,atrim=duration=${length},asetpts=PTS-STARTPTS[a${i}]`);
      if (!i) continue;
      const v = i === 1 ? '[v0]' : `[mergedV${i-1}]`;
      const a = i === 1 ? '[a0]' : `[mergedA${i-1}]`;
      const overlap = overlaps[i];
      if (overlap > 0) {
        parts.push(`${v}[v${i}]xfade=transition=${shots[i-1].transition}:duration=${overlap}:offset=${(duration-overlap).toFixed(6)}[mergedV${i}]`);
        parts.push(`${a}[a${i}]acrossfade=d=${overlap}:c1=qsin:c2=qsin[mergedA${i}]`);
      } else {
        parts.push(`${v}[v${i}]concat=n=2:v=1:a=0,fps=${opts.fps},settb=AVTB[mergedV${i}]`);
        parts.push(`${a}[a${i}]concat=n=2:v=0:a=1[mergedA${i}]`);
      }
      duration += length - overlap;
    }
    const last = segPaths.length - 1;
    args.push('-filter_complex', parts.join(';'), '-map', `[mergedV${last}]`, '-map', `[mergedA${last}]`,
      ...videoEncoderArgs(opts.preferredEncoder, opts.width * opts.height), '-c:a', 'pcm_s16le', '-movie_timescale', '48000', '-t', String(cursor), concatPath);
    await execFileAsync(ffmpegPath, args, {timeout: 240_000});
  } else {
    const listPath = join(opts.workDir, 'concat.txt');
    const listContent = segPaths
      .map((p, i) => `file '${p.replace(/'/g, "'\\''")}'\nduration ${shots[i].durationSec.toFixed(9)}`)
      .join('\n');
    await writeFileAtomic(listPath, `${listContent}\n`);
    await execFileAsync(
      ffmpegPath,
      ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', '-movie_timescale', '48000', concatPath],
      { timeout: 120_000 },
    );
  }

  // Audio mix + loudnorm + subtitles
  const args = ['-y', '-loglevel', 'error', '-i', concatPath];
  const lufs = opts.loudnessLufs ?? -16;
  const filterParts: string[] = [];
  let audioMap: string;
  let videoMap = '0:v:0';
  let nextInputIdx = 1;

  // A separate A1 stem runs across cuts. Never mix the baked-in clip soundtrack under it.
  let dialogueIndex = 0;
  if (opts.dialoguePath) {
    dialogueIndex = nextInputIdx++;
    args.push('-i', opts.dialoguePath);
  }
  const stereo = 'aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo';
  const stem = `[${dialogueIndex}:a:0]${stereo}` +
    (opts.dialoguePath ? `,apad,atrim=end_sample=${Math.round(48000 * cursor)},asetpts=PTS-STARTPTS` : '');
  const hasBgm = Boolean(opts.bgmPath && (opts.bgmVolume ?? 0.25) > 0);
  const hasSfx = Boolean(opts.sfxPath && (opts.sfxVolume ?? 0.8) > 0);
  if (hasBgm || hasSfx) {
    filterParts.push(`${stem}${hasBgm ? ',asplit=2[vo][side]' : '[vo]'}`);
    if (hasBgm) {
      const idx = nextInputIdx++;
      args.push('-stream_loop', '-1', '-i', opts.bgmPath!);
      filterParts.push(`[${idx}:a]${stereo},atrim=duration=${cursor}[music]`);
      filterParts.push('[music][side]sidechaincompress=threshold=0.05:ratio=6:attack=20:release=250[bgm]');
    }
    if (hasSfx) {
      const idx = nextInputIdx++;
      args.push('-i', opts.sfxPath!);
      filterParts.push(`[${idx}:a]${stereo},atrim=duration=${cursor}[sfx]`);
    }
    const mix = buildThreeTrackAudioMix({
      hasVo: true, voVolume: 1, voLabel: 'vo',
      hasBgm, bgmVolume: opts.bgmVolume ?? 0.25, bgmLabel: 'bgm',
      hasSfx, sfxVolume: opts.sfxVolume ?? 0.8, sfxLabel: 'sfx',
    })!;
    filterParts.push(mix.filterGraph);
    filterParts.push(`${mix.outputLabel}loudnorm=I=${lufs}:TP=-1.5:LRA=11,aresample=48000:async=1[aout]`);
    audioMap = '[aout]';
  } else {
    // Skip normalization on digital silence to avoid non-finite AAC samples.
    const maxDb = await detectMaxVolumeDb(ffmpegPath, opts.dialoguePath ?? concatPath);
    if (maxDb !== null && maxDb > -70) {
      filterParts.push(`${stem},loudnorm=I=${lufs}:TP=-1.5:LRA=11,aresample=48000:async=1[aout]`);
      audioMap = '[aout]';
    } else {
      if (opts.dialoguePath) filterParts.push(`${stem}[aout]`);
      audioMap = opts.dialoguePath ? '[aout]' : '0:a:0';
    }
  }

  if (effectiveSubtitleMode === 'hard_libass' && globalCues.length > 0) {
    filterParts.push(`[0:v]subtitles='${escapeFilterPath(opts.srtPath)}'[vout]`);
    videoMap = '[vout]';
  }

  let softSrtIdx: number | null = null;
  if (effectiveSubtitleMode === 'soft' && globalCues.length > 0) {
    softSrtIdx = nextInputIdx;
    args.push('-i', opts.srtPath);
  }

  opts.onProgress?.(82, '合成音轨与字幕');
  if (filterParts.length > 0) {
    args.push('-filter_complex', filterParts.join(';'));
  }
  args.push('-map', videoMap, '-map', audioMap);
  if (softSrtIdx !== null) {
    args.push('-map', `${softSrtIdx}:s:0`, '-c:s', 'mov_text');
  }
  args.push(
    ...(videoMap === '0:v:0' ? ['-c:v', 'copy'] : videoEncoderArgs(opts.preferredEncoder, opts.width * opts.height)),
    '-c:a',
    'aac',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-b:a',
    '192k',
    '-movflags',
    '+faststart',
    '-t',
    String(cursor),
    opts.outPath,
  );

  await execFileAsync(ffmpegPath, args, { timeout: 240_000 });
  opts.onProgress?.(100, '完成');

  return {
    outPath: opts.outPath,
    srtPath: opts.srtPath,
    effectiveSubtitleMode,
    durationSec: Number(cursor.toFixed(3)),
    overlayCount,
  };
}

export type FfmpegExecFn = (
  file: string,
  args: string[],
  options: { timeout: number; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

export async function detectSceneCuts(
  ffmpegPath: string,
  videoPath: string,
  threshold = 0.35,
  execFn?: FfmpegExecFn,
): Promise<number[]> {
  const safeThreshold = Math.max(0.01, Math.min(1, Number.isFinite(threshold) ? threshold : 0.35));
  const args = ['-i', videoPath, '-vf', `select='gt(scene,${safeThreshold})',showinfo`, '-f', 'null', '-'];
  const options = { timeout: 120_000, maxBuffer: 16 * 1024 * 1024 };
  const { stderr } = execFn
    ? await execFn(ffmpegPath, args, options)
    : await execFileAsync(ffmpegPath, args, options);
  return parseSceneDetectTimestamps(String(stderr ?? ''));
}

export {
  buildAtempoChain,
  buildColorFilterExpr,
  buildClipVideoFilter,
  buildXfadeTransitions,
  buildThreeTrackAudioMix,
  parseSceneDetectTimestamps,
  type ColorFilterPreset,
  type TransitionPreset,
  type ClipVideoFilterOptions,
  type XfadeTransitionInput,
  type XfadeTransitionsResult,
  type ThreeTrackAudioMixOptions,
  type ThreeTrackAudioMixResult,
} from './timeline-filter';

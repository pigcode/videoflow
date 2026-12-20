import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { BrowserWindow, dialog, ipcMain, type WebContents } from 'electron';
import { IPC } from '@shared/ipc';
import type { FfmpegStatus } from '@shared/studio-types';
import { videoEncoderArgs } from './ffmpeg';

const fps = 10;
type Session = {
  owner: WebContents;
  path: string;
  since: number;
  stop: () => Promise<void>;
};
let active: Session | undefined;
let pending = false;

export async function stopRecording() {
  if (active) await active.stop();
}

// Only capture the application surface. File pickers, other windows and the
// microphone are deliberately outside this stream.
async function start(owner: WebContents, folder: string, media: FfmpegStatus) {
  if (!media.ffmpegPath || !media.preferredEncoder) throw Error('请先在设置中配置 FFmpeg 和 H.264 编码器');
  const path = join(
    folder,
    'VideoFlow-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 6) + '.mp4',
  );
  const capture = async () => {
    const image = await owner.capturePage(undefined, { stayHidden: true, stayAwake: true });
    if (image.isEmpty()) throw Error('未能获取窗口画面');
    const w = image.getSize().width;
    return (w > 1920 ? image.resize({ width: 1920, quality: 'good' }) : image).toJPEG(92);
  };
  let last = await capture();
  if (owner.isDestroyed()) throw Error('窗口已经关闭');
  const proc = spawn(
    media.ffmpegPath,
    [
      '-n',
      '-v',
      'error',
      '-f',
      'image2pipe',
      '-framerate',
      String(fps),
      '-vcodec',
      'mjpeg',
      '-i',
      'pipe:0',
      '-an',
      '-vf',
      'scale=1920:1200:force_original_aspect_ratio=decrease:force_divisible_by=2:out_range=tv,pad=1920:1200:(ow-iw)/2:(oh-ih)/2:color=0x131313,setsar=1',
      ...videoEncoderArgs(media.preferredEncoder),
      '-g',
      '20',
      '-movflags',
      '+frag_keyframe+empty_moov+default_base_moof',
      path,
    ],
    { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true },
  );
  let error = '';
  proc.stderr.on('data', (buf) => {
    error = (error + String(buf)).slice(-420);
  });
  proc.on('error', (e) => {
    error = e.message;
  });
  proc.stdin.on('error', (e) => {
    error = e.message;
  });
  let stopped = false;
  let capturing = false;
  let frames = 1;
  const since = Date.now();
  const startTime = performance.now();
  proc.stdin.write(last);
  const tick = async () => {
    if (stopped || capturing || proc.stdin.writableNeedDrain) return;
    capturing = true;
    try {
      if (owner.isDestroyed()) return;
      const next = await capture();
      if (stopped || !proc.stdin.writable) return;
      const target = 1 + Math.round(((performance.now() - startTime) * fps) / 1000);
      // Fill timing gaps without queuing unbounded buffers while the encoder is busy.
      const missing = target - frames;
      if (missing > 0) {
        if (missing > 1) {
          const hold = Math.min(10, missing - 1);
          proc.stdin.write(Buffer.concat(Array(hold).fill(last)));
          frames += hold;
        }
        proc.stdin.write(next);
        frames++;
      }
      last = next;
    } catch (e) {
      if (!stopped && !owner.isDestroyed()) {
        error = e instanceof Error ? e.message : String(e);
        finish();
      }
    } finally {
      capturing = false;
    }
  };
  const timer = setInterval(() => void tick(), 1000 / fps);
  const finish = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (proc.stdin.writable) proc.stdin.end();
  };
  owner.once('destroyed', finish);
  owner.once('render-process-gone', finish);
  owner.once('did-start-navigation', finish);
  const completion = new Promise<void>((resolve) => {
    proc.once('close', (code) => {
      finish();
      owner.off('destroyed', finish);
      owner.off('render-process-gone', finish);
      owner.off('did-start-navigation', finish);
      if (active?.path === path) active = undefined;
      if (code !== 0 && !error) error = '录屏编码器已退出';
      if (error && !owner.isDestroyed()) dialog.showErrorBox('录屏已中止', error);
      resolve();
    });
  });
  active = {
    path,
    owner,
    since,
    stop: async () => {
      finish();
      await completion;
    },
  };
}

export function registerRecording(status: () => Promise<FfmpegStatus>) {
  ipcMain.handle(IPC.windowRecording, async (event, action: unknown) => {
    const owner = event.sender;
    const window = BrowserWindow.fromWebContents(owner);
    if (!window || owner.mainFrame !== event.senderFrame) throw Error('只能录制当前应用窗口');
    if (action === 'status') return active?.owner === owner ? active.since : null;
    if (action === 'stop') {
      if (active?.owner === owner) await active.stop();
      return null;
    }
    if (action !== 'start' || pending || active) throw Error('已有窗口正在录制');
    pending = true;
    try {
      const result = await dialog.showOpenDialog(window, {
        title: '录制 VideoFlow 窗口 · 只保存本窗口画面，不录音',
        buttonLabel: '开始录制',
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || !result.filePaths[0]) return null;
      await start(owner, result.filePaths[0], await status());
      return (active as Session | undefined)?.since ?? null;
    } finally {
      pending = false;
    }
  });
}

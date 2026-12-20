import { BrowserWindow } from 'electron';
import { writeFileAtomic } from '../studio/store';
import { subtitleLayout, type SubtitlePngRenderer, type SubtitleRenderSpec } from './ffmpeg';

const RENDER_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8" /></head>
<body>
<canvas id="c"></canvas>
<script>
window.__renderSubtitle = (spec) => {
  const canvas = document.getElementById('c');
  canvas.width = spec.width;
  canvas.height = spec.height;
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, spec.width, spec.height);

  const fontStack = '"PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", "Hiragino Sans GB", sans-serif';
  if (spec.kind === 'titleCard') {
    const padX = Math.round(spec.width * 0.04);
    const padY = Math.round(spec.height * 0.14);
    const titleSize = Math.max(24, Math.round(spec.height * 0.042));
    const subSize = Math.max(16, Math.round(spec.height * 0.025));
    ctx.font = '700 ' + titleSize + 'px ' + fontStack;
    const titleW = ctx.measureText(spec.text).width;
    ctx.font = '500 ' + subSize + 'px ' + fontStack;
    const subW = spec.subtitle ? ctx.measureText(spec.subtitle).width : 0;
    const boxW = Math.max(titleW, subW) + 40;
    const boxH = spec.subtitle ? titleSize + subSize + 34 : titleSize + 26;
    const pos = spec.position || 'bottom-left';
    const x = pos === 'bottom-center' ? (spec.width - boxW) / 2 : padX;
    const y = pos === 'top-left' ? Math.round(spec.height * 0.07) : spec.height - padY - boxH;

    ctx.fillStyle = 'rgba(18, 18, 22, 0.78)';
    ctx.beginPath();
    ctx.roundRect(x, y, boxW, boxH, 12);
    ctx.fill();
    ctx.fillStyle = '#38bdf8';
    ctx.fillRect(x, y + 10, 4, boxH - 20);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = '700 ' + titleSize + 'px ' + fontStack;
    ctx.fillStyle = '#fafafa';
    ctx.fillText(spec.text, x + 20, y + 12);
    if (spec.subtitle) {
      ctx.font = '500 ' + subSize + 'px ' + fontStack;
      ctx.fillStyle = '#d4d4d8';
      ctx.fillText(spec.subtitle, x + 20, y + 16 + titleSize);
    }
  } else {
    const lines = String(spec.text || '').split('\\n').filter(Boolean);
    const { fontSize, maxWidth } = spec;
    const lineHeight = Math.round(fontSize * 1.28);
    ctx.font = '600 ' + fontSize + 'px ' + fontStack;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    const baseBottom = spec.height - Math.round(spec.height * 0.065);
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;

    for (let i = 0; i < lines.length; i++) {
      const y = baseBottom - (lines.length - 1 - i) * lineHeight;
      ctx.shadowColor = 'rgba(0,0,0,0.85)';
      ctx.shadowBlur = 8;
      ctx.shadowOffsetY = 2;
      ctx.lineWidth = Math.max(4, Math.round(fontSize * 0.14));
      ctx.strokeStyle = 'rgba(0,0,0,0.92)';
      ctx.strokeText(lines[i], spec.width / 2, y, maxWidth);
      ctx.shadowBlur = 0;
      ctx.shadowOffsetY = 0;
      ctx.fillStyle = '#ffffff';
      ctx.fillText(lines[i], spec.width / 2, y, maxWidth);
    }
  }

  return canvas.toDataURL('image/png');
};
</script>
</body>
</html>`;

export class ElectronSubtitleRenderer implements SubtitlePngRenderer {
  private win: BrowserWindow | null = null;
  private readyPromise: Promise<BrowserWindow> | null = null;

  private ensureWindow(): Promise<BrowserWindow> {
    if (this.win && !this.win.isDestroyed()) {
      return Promise.resolve(this.win);
    }
    if (this.readyPromise) {
      return this.readyPromise;
    }
    this.readyPromise = (async () => {
      const win = new BrowserWindow({
        width: 1344,
        height: 768,
        show: false,
        webPreferences: {
          offscreen: true,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      });
      await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(RENDER_HTML)}`);
      this.win = win;
      return win;
    })();
    void this.readyPromise.finally(() => {
      this.readyPromise = null;
    });
    return this.readyPromise;
  }

  async renderCue(spec: SubtitleRenderSpec): Promise<string> {
    const win = await this.ensureWindow();
    const payload = JSON.stringify({
      width: spec.width,
      height: spec.height,
      ...subtitleLayout(spec.width, spec.height),
      text: spec.text,
      subtitle: spec.subtitle ?? null,
      kind: spec.kind,
      position: spec.position ?? 'bottom-left',
    });
    const dataUrl = (await win.webContents.executeJavaScript(
      `window.__renderSubtitle(${payload})`,
      true,
    )) as string;
    const prefix = 'data:image/png;base64,';
    if (!dataUrl || !dataUrl.startsWith(prefix)) {
      throw new Error('Canvas 字幕 PNG 导出失败');
    }
    const buf = Buffer.from(dataUrl.slice(prefix.length), 'base64');
    await writeFileAtomic(spec.outPath, buf);
    return spec.outPath;
  }

  async dispose(): Promise<void> {
    if (this.win && !this.win.isDestroyed()) {
      this.win.destroy();
    }
    this.win = null;
  }
}

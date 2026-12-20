import * as T from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Stage3DScene, Stage3DCamera } from '@shared/staging';
import type { Score } from '@shared/acting/types';
import { validatePerformance } from '@shared/acting/score';
import type { DeskScope } from '@shared/stage-publish';
import { makeRenderer, Theater, type View } from './theater';
import { exportPlay } from './glb';

export interface Display {
  view: View;
  helpers: boolean;
  aspect: number;
}
const bytes = (canvas: HTMLCanvasElement) => {
  const encoded = canvas.toDataURL('image/jpeg', 0.967).split(',')[1];
  if (!encoded) throw new Error('无法读取 WebGL 画面');
  const buffer = atob(encoded),
    data = new Uint8Array(buffer.length);
  for (let i = 0; i < data.length; i++) data[i] = buffer.charCodeAt(i);
  return data;
};
export function outputSize(aspect: number) {
  const even = (x: number) => Math.round(x / 2) * 2;
  return aspect > 1 ? [1920, even(1920 / aspect)] : aspect === 1 ? [1080, 1080] : [even(1920 * aspect), 1920];
}
export class Player {
  private renderer = makeRenderer();
  private theater?: Theater;
  private orbit: OrbitControls;
  private camera = new T.PerspectiveCamera(40, 1, 0.012, 240);
  private size: ResizeObserver;
  private settings: Display = { view: 'stage', helpers: false, aspect: 16 / 9 };
  private time = 0;
  private width = 0;
  private height = 0;
  private key = '';
  private disposed = false;
  private exporting = false;
  constructor(
    private host: HTMLDivElement,
    private fail: (text: string) => void,
  ) {
    const el = this.renderer.domElement;
    el.setAttribute('aria-label', '三维表演画面');
    this.host.appendChild(el);
    this.orbit = new OrbitControls(this.camera, el);
    this.orbit.minDistance = 0.15;
    this.orbit.maxDistance = 60;
    this.orbit.enabled = false;
    this.orbit.addEventListener('change', this.render);
    this.size = new ResizeObserver(this.resize);
    this.size.observe(this.host);
    el.addEventListener('webglcontextlost', this.lost);
  }
  private lost = (e: Event) => {
    e.preventDefault();
    this.fail('图形上下文丢失，请关闭预演后重新进入');
  };
  load(series: string, scene: Stage3DScene, score: Score) {
    const k = JSON.stringify([
      scene.id,
      scene.camera,
      scene.cameras,
      scene.actors,
      scene.lights,
      scene.environment,
      score.stationery,
      score.style,
      score.actions.filter((a) => a.kind === 'move' || a.kind === 'receive'),
    ]);
    if (this.theater && k === this.key) {
      this.theater.score = score;
      this.render();
      return this.theater.ready;
    }
    const next = new Theater(series, scene, score, this.fail);
    this.theater?.dispose();
    this.theater = next;
    this.key = k;
    this.reset();
    this.resize();
    this.render();
    return next.ready.then(() => {
      if (this.theater === next) this.render();
    });
  }
  reset() {
    if (!this.theater) return;
    const preset = this.theater.master;
    this.camera.position.set(...preset.pos);
    this.camera.fov = preset.fov;
    this.orbit.target.set(...preset.target);
    this.camera.lookAt(this.orbit.target);
    this.orbit.update();
  }
  private free(): Stage3DCamera {
    return { pos: this.camera.position.toArray(), target: this.orbit.target.toArray(), fov: this.camera.fov };
  }
  private resize = () => {
    if (this.disposed) return;
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h) return;
    const aspect = this.settings.aspect;
    const scale = Math.min(2, window.devicePixelRatio || 1);
    this.width = Math.min(w, h * aspect);
    this.height = this.width / aspect;
    const source = this.renderer.domElement;
    const x = Math.max(2, Math.round(this.width * scale)),
      y = Math.max(2, Math.round(this.height * scale));
    if (x !== source.width || y !== source.height) {
      this.renderer.setSize(x, y, false);
      source.style.width = this.width + 'px';
      source.style.height = this.height + 'px';
      this.camera.aspect = aspect;
      this.camera.updateProjectionMatrix();
    }
    this.render();
  };
  seek(t: number, settings: Display) {
    this.time = t;
    this.orbit.enabled = settings.view === 'free';
    const fit = this.settings.aspect !== settings.aspect;
    this.settings = settings;
    if (fit) this.resize();
    else this.render();
  }
  private render = () => {
    if (this.disposed || !this.theater || this.exporting || !this.width) return;
    this.theater.draw(this.renderer, this.time, this.settings.view, this.settings.helpers, this.free());
  };
  async export(scope: DeskScope, kind: 'glb' | 'mp4', progress: (x: number) => void, stop: () => boolean) {
    const play = this.theater;
    const api = window.videoflow;
    if (!play || this.disposed || this.exporting) throw new Error('正在准备表演');
    const errors = validatePerformance(play.state, play.score);
    if (errors.length) throw new Error(errors.join('，'));
    const cancelled = () => this.disposed || stop();
    const check = () => {
      if (cancelled()) throw new Error('已取消导出');
    };
    this.exporting = true;
    this.orbit.enabled = false;
    const { view, helpers, aspect } = this.settings;
    const frozen = this.free();
    let renderer: T.WebGLRenderer | undefined, job: string | undefined;
    try {
      await play.ready;
      check();
      if (kind === 'glb') {
        const data = await exportPlay(play, progress, cancelled, aspect);
        check();
        const path = await api.savePlayGLB(scope, data);
        return { path };
      }
      const [width, height] = outputSize(aspect);
      const frames = Math.round(24 * play.score.seconds);
      const acting = { id: play.score.id, view, guides: helpers, audio: play.score.dialogue };
      renderer = makeRenderer();
      renderer.setSize(width, height, false);
      job = await api.beginCameraMove({ ...scope, width, height, from: 'play', to: 'play', frames, acting });
      for (let i = 0; i < frames; i++) {
        check();
        const time = i / 24;
        const frame = play.draw(renderer, time, view, helpers, frozen);
        play.checkFrame(frame.reports, i + 1);
        const rgb = bytes(renderer.domElement);
        play.draw(renderer, time, view, false, frozen, 5.6);
        const depth = bytes(renderer.domElement);
        await api.writeCameraFrame(job, i, rgb, depth);
        progress(((i + 1) / frames) * 0.94);
      }
      check();
      const res = await api.finishCameraMove(job);
      job = undefined;
      return { path: res.videoPath, node: res.nodeIds[0], depth: res.depthPath };
    } finally {
      if (job) await api.cancelCameraMove(job).catch(() => {});
      renderer?.dispose();
      renderer?.forceContextLoss();
      this.exporting = false;
      this.orbit.enabled = this.settings.view === 'free';
      if (this.disposed) play.dispose();
      else this.render();
    }
  }
  dispose() {
    this.disposed = true;
    this.size.disconnect();
    this.orbit.removeEventListener('change', this.render);
    this.orbit.dispose();
    if (!this.exporting) this.theater?.dispose();
    this.renderer.domElement.removeEventListener('webglcontextlost', this.lost);
    this.renderer.domElement.remove();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

import * as T from 'three';
import { TransformControls, type TransformControlsMode } from 'three/addons/controls/TransformControls.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  cameraList,
  currentCamera,
  eyeHeight,
  updateLiveCamera,
  type Stage3DScene,
  type Stage3DCamera,
  type CameraPreset,
  type Vec3,
} from '@shared/staging';
import { baseDirector, baseEnvironment, clamp, round, setPin } from '@shared/stage-tools';
import { DeskWorld } from './scene';
import { cameraMarker, seatMarker } from './overlays';
import { disposeMeshes } from './sets';

export type Focus = { kind: 'camera' | 'object'; id: string } | null;
export type DeskMode = 'director' | 'camera';
export type Axis = '+X' | '-X' | '+Y' | '+Z' | '-Z' | 'home';
export interface ViewState {
  stage: Stage3DScene;
  mode: DeskMode;
  tool: TransformControlsMode;
  focus: Focus;
  bright: boolean;
  busy: boolean;
  modelOnly?: boolean;
  commit: (s: Stage3DScene, coalesce?: string) => void;
  select: (f: Focus) => void;
}
const vec = (v: T.Vector3): Vec3 => [round(v.x, 5), round(v.y, 5), round(v.z, 5)];
const length = (c: Stage3DCamera) => Math.hypot(...c.pos.map((x, i) => x - c.target[i]));
const samePose = (a?: Stage3DCamera, b?: Stage3DCamera) =>
  a === b ||
  (!!a && !!b && a.fov === b.fov && a.pos.every((n, i) => n === b.pos[i] && a.target[i] === b.target[i]));
function applyPose(eye: T.PerspectiveCamera, pose: Stage3DCamera) {
  eye.position.set(...pose.pos);
  eye.fov = pose.fov;
  eye.lookAt(...pose.target);
  eye.updateProjectionMatrix();
  eye.updateMatrixWorld();
}
function imageBytes(canvas: HTMLCanvasElement) {
  const raw = atob(canvas.toDataURL('image/jpeg', 0.965).split(',')[1]);
  const frame = new Uint8Array(raw.length);
  for (let j = 0; j < raw.length; j++) frame[j] = raw.charCodeAt(j);
  return frame;
}
// All helpers share one hidden layer. Captures never take CSS overlays, camera
// markers, shadows of the gizmo, or a crop of the editor's current window.
export class Viewport {
  private renderer: T.WebGLRenderer;
  private world: DeskWorld;
  private eye = new T.PerspectiveCamera(46, 1, 0.015, 260);
  private shot = new T.PerspectiveCamera(46, 1, 0.015, 260);
  private orbit: OrbitControls;
  private transform: TransformControls;
  private observer: ResizeObserver;
  private helpers = new T.Group();
  private grid = new T.GridHelper(36, 72, 0x4c576c, 0x3e4656);
  private pins = new Map<string, T.Group>();
  private markers = new Map<string, { ring: T.Group; badge: HTMLButtonElement; color: string }>();
  private pointer?: { x: number; y: number };
  private activeDrag = false;
  private info?: ViewState;
  private pinKey = '';
  private frame = 0;
  private moving?: Stage3DCamera;
  private disposed = false;
  private scripted = false;
  private drawing = false;
  private dpr = 1;
  private outline = new T.Box3Helper(new T.Box3(), 0x79b6ff);
  private spot?: T.Object3D;
  constructor(
    private host: HTMLDivElement,
    seriesId: string,
    onError: (msg: string) => void,
  ) {
    const renderer = (this.renderer = new T.WebGLRenderer({
      antialias: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    }));
    renderer.outputColorSpace = T.SRGBColorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFShadowMap;
    renderer.domElement.tabIndex = 0;
    renderer.domElement.setAttribute('aria-label', '三维片场视口');
    host.appendChild(renderer.domElement);
    this.world = new DeskWorld(seriesId, this.request, onError);
    this.transform = new TransformControls(this.eye, renderer.domElement);
    this.transform.size = 0.83;
    this.transform.addEventListener('change', this.request);
    this.transform.addEventListener('dragging-changed', this.lockOrbit);
    this.transform.addEventListener('mouseUp', this.commitDrag);
    this.orbit = new OrbitControls(this.eye, renderer.domElement);
    this.orbit.minDistance = 0.08;
    this.orbit.maxDistance = 120;
    this.orbit.enableDamping = false;
    this.orbit.zoomSpeed = 0.81;
    this.orbit.rotateSpeed = 0.68;
    this.orbit.addEventListener('change', this.request);
    this.orbit.addEventListener('end', this.saveView);
    renderer.domElement.addEventListener('pointerdown', this.press);
    renderer.domElement.addEventListener('pointerup', this.release);
    renderer.domElement.addEventListener('webglcontextlost', this.contextLost);
    renderer.domElement.addEventListener('webglcontextrestored', this.request);
    this.grid.position.y = 0.011;
    this.grid.material.transparent = true;
    this.grid.material.opacity = 0.42;
    this.grid.material.depthWrite = false;
    this.helpers.add(this.grid, this.transform.getHelper(), this.outline);
    this.world.scene.add(this.helpers);
    this.observer = new ResizeObserver(this.resize);
    this.observer.observe(host);
    this.resize();
  }
  private contextLost = (e: Event) => {
    e.preventDefault();
    this.host.dataset.context = 'lost';
  };
  private resize = () => {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (!w || !h || this.disposed) return;
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(w, h, false);
    this.eye.aspect = w / h;
    this.eye.updateProjectionMatrix();
    this.request();
  };
  private lockOrbit = ({ value }: { value: unknown }) => {
    this.activeDrag = !!value;
    this.orbit.enabled = !value && !this.info?.busy;
    if (value) this.pointer = undefined;
  };
  private commitDrag = () => {
    const info = this.info,
      object = this.transform.object;
    if (!object || !info?.focus) return;
    const { stage, focus } = info;
    if (focus.kind === 'camera') {
      const pin = cameraList(stage).find((c) => c.id === focus.id);
      if (!pin) return;
      const target = object.position
        .clone()
        .add(new T.Vector3(0, 0, -Math.max(0.1, length(pin))).applyQuaternion(object.quaternion));
      const fov = clamp(pin.fov / Math.max(0.05, object.scale.x, object.scale.y, object.scale.z), 5, 130);
      info.commit(setPin(stage, pin.id, { pos: vec(object.position), target: vec(target), fov: round(fov) }));
    } else {
      const actors = stage.actors.map((a) => {
        if (a.id !== focus.id) return a;
        const scale = vec(object.scale).map((v) => clamp(v, 0.008, 100)) as Vec3;
        const main = scale.reduce(
          (v, x, i) => (Math.abs(x - a.scale[i]) > Math.abs(v - a.scale[0]) ? x : v),
          scale[0],
        );
        return {
          ...a,
          pos: vec(object.position),
          rot: vec(new T.Vector3().setFromEuler(object.rotation)),
          scale: a.kind === 'character' ? ([main, main, main] as Vec3) : scale,
        };
      });
      info.commit({ ...stage, actors });
    }
  };
  private press = (event: PointerEvent) => {
    if (event.button === 0 && !this.activeDrag) this.pointer = { x: event.clientX, y: event.clientY };
  };
  private release = (event: PointerEvent) => {
    const io = this.info,
      down = this.pointer;
    this.pointer = undefined;
    if (
      !io ||
      !down ||
      io.busy ||
      io.mode !== 'director' ||
      Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4
    )
      return;
    const bounds = this.host.getBoundingClientRect();
    const point = new T.Vector2(
      ((event.clientX - bounds.left) * 2) / bounds.width - 1,
      1 - ((event.clientY - bounds.top) * 2) / bounds.height,
    );
    const ray = new T.Raycaster();
    ray.params.Line!.threshold = 0.022;
    ray.setFromCamera(point, this.eye);
    const opts = [...this.world.pieces.values()]
      .filter((o) => o.root.visible)
      .map((o) => o.root)
      .concat([...this.pins.values()].filter((n) => n.visible));
    const picked = ray.intersectObjects(opts, true);
    let hit: T.Object3D | undefined =
      picked.find((o) => o.object instanceof T.Mesh)?.object ?? picked[0]?.object;
    while (hit && !hit.userData.stageId && !hit.userData.pinId) hit = hit.parent ?? undefined;
    if (hit?.userData.pinId) io.select({ kind: 'camera', id: hit.userData.pinId });
    else if (hit?.userData.stageId) io.select({ kind: 'object', id: hit.userData.stageId });
    else io.select(null);
  };
  pose(): Stage3DCamera {
    return { pos: vec(this.eye.position), target: vec(this.orbit.target), fov: this.eye.fov };
  }
  private saveView = () => {
    if (!this.info || this.activeDrag || this.scripted || this.info.busy) return;
    const { mode, stage } = this.info;
    const original = mode === 'director' ? (stage.director ?? baseDirector) : stage.camera;
    const updated = this.pose();
    if (!samePose(original, updated))
      this.info.commit(
        mode === 'director' ? { ...stage, director: updated } : updateLiveCamera(stage, updated),
        'orbit-' + mode,
      );
  };
  look(axis: Axis) {
    if (!this.info) return;
    const pose = this.pose(),
      r = length(pose);
    const map: Record<Exclude<Axis, 'home'>, Vec3> = {
      '+X': [1, 0, 0],
      '-X': [-1, 0, 0],
      '+Y': [0, 1, 0.0002],
      '+Z': [0, 0, 1],
      '-Z': [0, 0, -1],
    };
    this.info.commit({
      ...this.info.stage,
      director:
        axis === 'home'
          ? structuredClone(baseDirector)
          : { ...pose, pos: map[axis].map((n, i) => pose.target[i] + n * r) as Vec3 },
    });
  }
  private matchHelpers(stage: Stage3DScene) {
    const chars = stage.actors.filter((a) => a.kind === 'character' && !a.hidden);
    for (const [id, item] of this.markers)
      if (!chars.some((c) => c.id === id && item.color === c.color)) {
        item.badge.remove();
        this.helpers.remove(item.ring);
        disposeMeshes(item.ring);
        this.markers.delete(id);
      }
    for (const a of chars) {
      if (!this.markers.has(a.id)) {
        const badge = document.createElement('button');
        badge.className = 'vf-set-tag';
        badge.type = 'button';
        badge.style.setProperty('--actor-color', a.color);
        badge.dataset.marker = a.id;
        badge.onclick = () => this.info?.select({ kind: 'object', id: a.id });
        this.host.append(badge);
        const ring = seatMarker(a.color);
        this.helpers.add(ring);
        this.markers.set(a.id, { badge, ring, color: a.color });
      }
      this.markers.get(a.id)!.badge.textContent = a.name;
    }
    if (this.info?.modelOnly) return;
    const hash = JSON.stringify([cameraList(stage), stage.activeCameraId]);
    if (hash === this.pinKey) return;
    this.pinKey = hash;
    for (const n of this.pins.values()) {
      this.helpers.remove(n);
      disposeMeshes(n);
    }
    this.pins.clear();
    for (const pin of cameraList(stage)) {
      const mesh = cameraMarker(pin, pin.id === currentCamera(stage).id);
      mesh.userData.pinId = pin.id;
      this.helpers.add(mesh);
      this.pins.set(pin.id, mesh);
    }
  }
  private setOrbit(cam: Stage3DCamera) {
    this.scripted = true;
    this.orbit.target.set(...cam.target);
    applyPose(this.eye, cam);
    this.orbit.update();
    this.scripted = false;
  }
  sync(info: ViewState) {
    const prev = this.info;
    this.info = info;
    const { stage, mode, tool, focus, busy } = info;
    const cam = mode === 'director' ? (stage.director ?? baseDirector) : stage.camera;
    const old = prev?.mode === 'director' ? (prev.stage.director ?? baseDirector) : prev?.stage.camera;
    if (!this.moving && (prev?.mode !== mode || !samePose(cam, old))) this.setOrbit(cam);
    if (!this.activeDrag) {
      this.world.update(stage, info.bright);
      this.matchHelpers(stage);
      const handle =
        focus?.kind === 'camera'
          ? this.pins.get(focus.id)
          : focus
            ? this.world.pieces.get(focus.id)?.root
            : undefined;
      this.transform.setMode(tool);
      this.spot =
        focus?.kind === 'object' &&
        stage.actors.find((a) => a.id === focus.id)?.kind !== 'character' &&
        handle?.visible
          ? handle
          : undefined;
      if (
        mode === 'director' &&
        handle &&
        !(focus?.kind==='object'&&stage.space&&stage.actors.some(n=>n.id===focus.id&&(n.fixture||n.seatId))) &&
        !busy &&
        (focus?.kind === 'camera' ? !stage.environment?.hideCameras : handle.visible)
      )
        this.transform.attach(handle);
      else this.transform.detach();
    }
    this.grid.visible = (stage.environment ?? baseEnvironment).grid;
    this.orbit.enabled = !this.activeDrag && !busy;
    this.transform.enabled = !busy && mode === 'director';
    this.request();
  }
  private request = () => {
    if (this.frame || this.disposed) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.paint();
    });
  };
  private paint() {
    if (!this.info || this.drawing || this.disposed) return;
    const { mode, stage } = this.info;
    if (this.moving) applyPose(this.eye, this.moving);
    const decorate = mode === 'director' && !this.moving;
    this.helpers.visible = decorate;
    this.eye.updateMatrixWorld();
    if (decorate) {
      const projection = this.host.clientHeight / (2 * Math.tan(T.MathUtils.degToRad(this.eye.fov / 2)));
      for (const marker of this.pins.values()) {
        const z = -marker.position.clone().applyMatrix4(this.eye.matrixWorldInverse).z;
        // Scale the glyph, never the actual camera or its persisted pose.
        const visualScale = clamp((185 * z) / Math.max(1, projection), 0.025, 1);
        marker.visible = z > 0.24 && !stage.environment?.hideCameras;
        for (const child of marker.children) {
          child.scale.setScalar(visualScale);
          if (child instanceof T.Mesh && child.geometry.type === 'CylinderGeometry')
            child.position.z = -0.133 * visualScale;
        }
      }
    }
    if (this.spot) this.outline.box.setFromObject(this.spot);
    this.outline.visible = !!this.spot && !this.outline.box.isEmpty();
    for (const a of stage.actors) {
      const m = this.markers.get(a.id),
        root = this.world.pieces.get(a.id)?.root;
      if (!m || !root) continue;
      m.ring.position.copy(root.position);
      m.ring.position.y += 0.017;
      m.ring.rotation.y = root.rotation.y;
      m.ring.scale.setScalar(root.scale.x);
      const pos = root.localToWorld(new T.Vector3(0, eyeHeight(a) + 0.34, 0)).project(this.eye);
      m.badge.hidden = !(
        decorate &&
        pos.z < 1 &&
        pos.z > 0 &&
        Math.max(Math.abs(pos.x), Math.abs(pos.y)) < 1.07
      );
      m.badge.style.left = (1 + pos.x) * 50 + '%';
      m.badge.style.top = (1 - pos.y) * 50 + '%';
    }
    this.world.cutaway(this.eye);
    this.renderer.render(this.world.scene, this.eye);
  }
  preview(cam?: Stage3DCamera) {
    this.moving = cam;
    if (!cam && this.info)
      this.setOrbit(
        this.info.mode === 'director' ? (this.info.stage.director ?? baseDirector) : this.info.stage.camera,
      );
    this.request();
  }
  async ready() {
    await this.world.ready();
  }
  private shoot<TData>(
    pin: Stage3DCamera,
    width: number,
    height: number,
    fn: (el: HTMLCanvasElement) => TData,
  ) {
    if (this.disposed) throw new Error('视口已经关闭');
    const renderer = this.renderer,
      old = renderer.getSize(new T.Vector2());
    this.drawing = true;
    this.helpers.visible = false;
    try {
      this.shot.aspect = width / height;
      applyPose(this.shot, pin);
      renderer.setPixelRatio(1);
      renderer.setSize(width, height, false);
      this.world.drawClean(renderer, this.shot, pin);
      return fn(renderer.domElement);
    } finally {
      renderer.setPixelRatio(this.dpr);
      renderer.setSize(old.x, old.y, false);
      this.drawing = false;
      this.paint();
    }
  }
  snapshot(cam: CameraPreset, w: number, h: number) {
    return this.shoot(cam, w, h, (el) => el.toDataURL('image/png'));
  }
  record(cam: Stage3DCamera, w: number, h: number, depthSpan: number) {
    return this.shoot(cam, w, h, (el) => {
      const rgb = imageBytes(el);
      this.world.drawClean(this.renderer, this.shot, cam, depthSpan);
      return { rgb, depth: imageBytes(el) };
    });
  }
  dispose() {
    this.disposed = true;
    this.observer.disconnect();
    cancelAnimationFrame(this.frame);
    const node = this.renderer.domElement;
    node.removeEventListener('pointerdown', this.press);
    node.removeEventListener('pointerup', this.release);
    node.removeEventListener('webglcontextlost', this.contextLost);
    node.removeEventListener('webglcontextrestored', this.request);
    this.orbit.removeEventListener('end', this.saveView);
    this.orbit.removeEventListener('change', this.request);
    this.orbit.dispose();
    this.transform.detach();
    this.helpers.remove(this.transform.getHelper());
    this.transform.dispose();
    this.world.scene.remove(this.helpers);
    disposeMeshes(this.helpers);
    this.world.destroy();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
    for (const item of this.markers.values()) item.badge.remove();
    node.remove();
  }
}

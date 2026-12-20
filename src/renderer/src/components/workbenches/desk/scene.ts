import * as T from 'three';
import type { Stage3DScene, Stage3DCamera, Stage3DActor } from '@shared/staging';
import { baseEnvironment } from '@shared/stage-tools';
import { solidGroup, loadMesh, disposeMeshes } from './sets';
import { distanceMaterial } from './overlays';

const themes = {
  studio: { sky: 0x141821, ambient: 0xf2f5ff, floor: 0x697487, key: 0xfff4e3, rim: 0xbad7ff, fill: 0xe4f1ff },
  neon: { sky: 0x080d21, ambient: 0xb7c6ff, floor: 0x3b1f64, key: 0x79dcff, rim: 0xff45b0, fill: 0x7a91ff },
  sunset: { sky: 0x42303c, ambient: 0xffebcf, floor: 0x70504b, key: 0xffb064, rim: 0xffdfbd, fill: 0xc8ceff },
};
type Entry = { root: T.Group; fingerprint: string; error?: string; ready?: Promise<void> };
export class DeskWorld {
  readonly scene = new T.Scene();
  readonly pieces = new Map<string, Entry>();
  private illumination = new T.Group();
  private background?: T.Texture;
  private backgroundPromise?: Promise<T.Texture>;
  private backgroundPath?: string;
  private bright = false;
  private data?: Stage3DScene;
  private depth = distanceMaterial();
  private lightsKey = '';
  private disposed = false;
  private floor = new T.Mesh(new T.PlaneGeometry(90, 90), new T.ShadowMaterial({ opacity: 0.24 }));
  constructor(
    private series: string,
    private redraw: () => void,
    private report: (message: string) => void,
  ) {
    this.floor.rotation.x = -Math.PI / 2;
    this.floor.position.y = -0.006;
    this.floor.receiveShadow = true;
    this.scene.add(this.floor, this.illumination);
  }
  private setBackground(scene: Stage3DScene) {
    const env = scene.environment ?? baseEnvironment;
    if (this.backgroundPath !== env.panorama) {
      this.background?.dispose();
      this.background = undefined;
      this.backgroundPath = env.panorama;
      this.backgroundPromise = undefined;
      const path = env.panorama;
      if (path) {
        const promise = window.videoflow.readSetPanorama(this.series, path).then(async (bytes) => {
          // A media URL is fine for <img>, but a different origin cannot be
          // uploaded into WebGL. Decode an object URL owned by this renderer.
          const suffix = path.split('.').at(-1)?.toLowerCase();
          const type = suffix === 'png' ? 'image/png' : suffix === 'webp' ? 'image/webp' : 'image/jpeg';
          const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type }));
          try {
            const img = new Image();
            img.src = url;
            await img.decode();
            if (!img.naturalWidth || !img.naturalHeight) throw new Error('全景背景读取失败');
            const texture = new T.Texture(img);
            texture.colorSpace = T.SRGBColorSpace;
            texture.mapping = T.EquirectangularReflectionMapping;
            texture.needsUpdate = true;
            return texture;
          } finally {
            URL.revokeObjectURL(url);
          }
        });
        this.backgroundPromise = promise;
        void promise
          .then((tex) => {
            if (this.disposed || this.backgroundPromise !== promise) {
              tex.dispose();
              return;
            }
            this.background = tex;
            this.scene.background = tex;
            this.redraw();
          })
          .catch((e) => {
            if (!this.disposed && this.backgroundPromise === promise) this.report(String(e));
          });
      }
    }
    this.scene.background =
      this.background ??
      new T.Color(this.bright && env.light === 'studio' ? 0xd8dee7 : themes[env.light].sky);
    this.floor.visible = !this.background;
  }
  private lights(scene: Stage3DScene) {
    const env = scene.environment ?? baseEnvironment;
    const hash = JSON.stringify([env.light, env.ambient, env.azimuth, scene.lights]);
    if (hash === this.lightsKey) return;
    this.lightsKey = hash;
    for (const o of this.illumination.children) if (o instanceof T.DirectionalLight) o.dispose();
    this.illumination.clear();
    const scheme = themes[env.light];
    this.illumination.add(new T.HemisphereLight(scheme.ambient, scheme.floor, env.ambient * 1.69));
    const theta = T.MathUtils.degToRad(env.azimuth);
    for (const src of scene.lights) {
      const tint = scene.environment ? scheme[src.kind] : src.color;
      const lamp = new T.DirectionalLight(tint, src.intensity * (src.kind === 'key' ? 1.19 : 0.9));
      lamp.position.set(...src.pos);
      if (src.kind === 'key') {
        if (scene.environment)
          lamp.position.set(
            4.3 * Math.sin(theta),
            env.light === 'sunset' ? 2.56 : 5.81,
            4.3 * Math.cos(theta),
          );
        lamp.castShadow = true;
        lamp.shadow.mapSize.set(1024, 1024);
        lamp.shadow.bias = -0.00025;
        lamp.shadow.normalBias = 0.013;
        Object.assign(lamp.shadow.camera, { near: 0.02, far: 26, left: -5, right: 5, top: 5, bottom: -5 });
        lamp.shadow.camera.updateProjectionMatrix();
      }
      this.illumination.add(lamp);
    }
  }
  private create(actor: Stage3DActor, s: Stage3DScene, fingerprint: string) {
    const root = solidGroup(actor, s);
    root.userData.stageId = actor.id;
    const entry: Entry = { root, fingerprint };
    if (actor.shape === 'model' && actor.asset) {
      entry.ready = loadMesh(this.series, actor.asset)
        .then((mesh) => {
          if (this.disposed || this.pieces.get(actor.id) !== entry) {
            disposeMeshes(mesh);
            return;
          }
          if (actor.color !== '#ffffff')
            mesh.traverse((m) => {
              if (m instanceof T.Mesh) {
                for (const material of Array.isArray(m.material) ? m.material : [m.material])
                  material.color?.multiply(new T.Color(actor.color));
              }
            });
          root.add(mesh);
          this.redraw();
        })
        .catch((err) => {
          entry.error = '模型「' + actor.name + '」无法加载。' + String(err.message ?? err);
          if (!this.disposed && this.pieces.get(actor.id) === entry) this.report(entry.error);
        });
    }
    this.pieces.set(actor.id, entry);
    this.scene.add(root);
  }
  private discard(id: string) {
    const entry = this.pieces.get(id);
    if (entry) {
      this.scene.remove(entry.root);
      disposeMeshes(entry.root);
      this.pieces.delete(id);
    }
  }
  update(s: Stage3DScene, bright: boolean) {
    this.data = s;
    this.bright = bright;
    this.setBackground(s);
    this.lights(s);
    const index = new Map(s.actors.map((a) => [a.id, a]));
    for (const id of this.pieces.keys()) if (!index.has(id)) this.discard(id);
    for (const a of s.actors) {
      const anatomy =
        a.kind === 'character'
          ? [
              a.pose,
              a.performance,
              a.joints,
              a.pos,
              a.rot,
              a.scale,
              a.gazeAt,
              a.leftHand,
              a.rightHand,
              ...[a.gazeAt, a.leftHand, a.rightHand].map((id) =>
                id === '$camera' ? s.camera.pos : id && index.get(id),
              ),
            ]
          : [];
      const hash = JSON.stringify([a.kind, a.shape, a.asset, a.color, a.fixture,a.fixture?[a.scale,s.space?.floor.signature]:null, ...anatomy]);
      if (this.pieces.get(a.id)?.fingerprint !== hash) {
        this.discard(a.id);
        this.create(a, s, hash);
      }
      const obj = this.pieces.get(a.id)!.root;
      obj.position.set(...a.pos);
      obj.rotation.set(...a.rot);
      obj.scale.set(...a.scale);
      obj.visible = !a.hidden;
    }
  }
  cutaway(eye:T.PerspectiveCamera,depth=false){
    const s=this.data;
    if(!s?.space)return;
    const high=eye.position.y>=s.space.floor.survey.height-.05;
    const fromEnd=Math.abs(eye.position.z)>s.space.floor.survey.depth/2+.2;
    for(const a of s.actors){
      if(!a.fixture)continue;
      const root=this.pieces.get(a.id)?.root;
      if(!root)continue;
      if(a.fixture==='ceiling')root.visible=!high;
      if(a.fixture==='wall'&&a.id==='back')root.visible=!high||!fromEnd;
      if(a.fixture==='front'){
         root.traverse(node=>{
           if(node.userData.exterior)node.visible=!high&&eye.position.x < -s.space!.floor.survey.length/2;
           if(node.userData.interior)node.visible=!high&&eye.position.x> -s.space!.floor.survey.length/2;
         });
      }
      if(a.fixture==='window'||a.fixture==='glass'||a.fixture==='blinds'){
        root.traverse(node=>{
          if(node.userData.exterior)node.visible=!high;
          if(node.userData.glazing)node.visible=!depth;
        })
      }
    }
  }
  async ready() {
    await Promise.all([
      this.backgroundPromise,
      ...Array.from(this.pieces.values()).map((p) => (p.root.visible ? p.ready : undefined)),
    ]);
    for (const item of this.pieces.values()) if (item.root.visible && item.error) throw new Error(item.error);
  }
  // Only the export camera sees this pass. The manipulator and other helpers
  // belong to a separate group and never become reference or depth pixels.
  drawClean(
    renderer: T.WebGLRenderer,
    eye: T.PerspectiveCamera,
    cam: Stage3DCamera,
    depthSpan?: number,
    backdrop = true,
    depthNear = 0.025,
  ) {
    const old = this.scene.background;
    const ground = this.floor.visible;
    const replaced: [T.Group, T.Group][] = [];
    if (this.data?.actors.some((a) => a.gazeAt === '$camera')) {
      for (const a of this.data.actors.filter((a) => !a.hidden && a.gazeAt === '$camera')) {
        const original = this.pieces.get(a.id)!.root;
        if (!original.visible) continue;
        const temp = solidGroup(a, { ...this.data, camera: cam });
        original.visible = false;
        replaced.push([original, temp]);
        this.scene.add(temp);
      }
    }
    try {
      if (depthSpan) {
        this.depth.uniforms.span.value = depthSpan;
        this.depth.uniforms.nearPlane.value = depthNear;
        this.scene.background = new T.Color(0);
        this.scene.overrideMaterial = this.depth;
        this.floor.visible = false;
      } else if (!backdrop) this.scene.background = new T.Color(0x151925);
      this.cutaway(eye,!!depthSpan);
      renderer.render(this.scene, eye);
    } finally {
      for (const [a, b] of replaced) {
        a.visible = true;
        this.scene.remove(b);
        disposeMeshes(b);
      }
      this.scene.overrideMaterial = null;
      this.scene.background = old;
      this.floor.visible = ground;
    }
  }
  destroy() {
    this.disposed = true;
    for (const id of this.pieces.keys()) this.discard(id);
    this.background?.dispose();
    this.depth.dispose();
    for (const o of this.illumination.children) if (o instanceof T.DirectionalLight) o.dispose();
    this.floor.geometry.dispose();
    this.floor.material.dispose();
    this.scene.clear();
  }
}

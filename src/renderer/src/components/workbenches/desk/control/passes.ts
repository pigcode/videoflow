import * as T from 'three';
import { cameraFor, croppedTableFace, depthWindow, tracksFor, type ControlFrame } from '@shared/control/tracks';
import { frameInShot, type ControlShot } from '@shared/control/plan';
import type { FilmAspect } from '@shared/staging';
import type { Theater } from '../acting/theater';
import { makeRenderer } from '../acting/theater';

function drawing(width: number, height: number) {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c.getContext('2d', { willReadFrequently: true })!;
}
function jpeg(c: HTMLCanvasElement) {
  const raw = atob(c.toDataURL('image/jpeg', 0.98).split(',')[1]);
  if (!raw) throw new Error('读取控制画面失败');
  const data = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) data[i] = raw.charCodeAt(i);
  return data;
}
// The conditioning image is a clean pose raster. The interactive skeleton,
// camera helpers, gaze arrows, labels and subtitles never enter this pass.
export function paintPose(ctx: CanvasRenderingContext2D, frame: ControlFrame) {
  const { width: w, height: h } = ctx.canvas;
  const unit = Math.max(1, Math.min(w, h) / 512);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, w, h);
  ctx.lineCap = 'round';
  function dot(pts: number[], i: number, color: string, r: number) {
    const [x, y, visible] = pts.slice(3 * i, 3 * i + 3);
    if (!visible) return;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, unit * r, 0, Math.PI * 2);
    ctx.fill();
  }
  function edge(pts: number[], a: number, b: number, color: string, size: number) {
    const [x, y, ok] = pts.slice(3 * a, 3 * a + 3),
      [u, v, on] = pts.slice(3 * b, 3 * b + 3);
    // Keep a forearm clipped by the frame edge, while suppressing points
    // occluded by another actor, the table or other set geometry.
    const outside = (a: number, b: number) => a < 0 || a >= w || b < 0 || b >= h;
    if ((!ok && !on) || (!ok && !outside(x, y)) || (!on && !outside(u, v))) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = unit * size;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(u, v);
    ctx.stroke();
  }
  const hue = (i: number, count: number, lit = 50) => 'hsl(' + (360 * i) / count + ' 100% ' + lit + '%)';
  const links = [
    [1, 2],
    [1, 5],
    [2, 3],
    [3, 4],
    [5, 6],
    [6, 7],
    [1, 8],
    [8, 9],
    [9, 10],
    [1, 11],
    [11, 12],
    [12, 13],
    [1, 0],
    [0, 14],
    [14, 16],
    [0, 15],
    [15, 17],
  ];
  for (const p of frame.people) {
    const cropped = croppedTableFace(frame, p);
    const body = p.pose_keypoints_2d;
    // The last five links start with neck-to-nose, followed by eyes and ears.
    const joints = cropped ? links.slice(0, -5) : links;
    joints.forEach(([a, b], i) => edge(body, a, b, hue(i, 18, 33), 7));
    for (let i = cropped ? 1 : 0; i < (cropped ? 14 : 18); i++) dot(body, i, hue(i, 18), 3.8);
    for (let i = 0; i < 6; i++) dot(p.foot_keypoints_2d, i, hue(i, 6), 2.4);
    for (const palm of [p.hand_left_keypoints_2d, p.hand_right_keypoints_2d]) {
      for (let j = 0; j < 20; j++) edge(palm, j % 4 ? j : 0, j + 1, hue(j, 20), 2);
      for (let j = 0; j <= 20; j++) dot(palm, j, '#ec3335', 1.94);
    }
    if (!cropped) for (let j = 0; j < 70; j++) dot(p.face_keypoints_2d, j, 'white', 1.65);
  }
}
const flat = (color: string) => new T.MeshBasicMaterial({ color, side: T.DoubleSide, toneMapped: false });
class Matte {
  private black = flat('#000000');
  private hand = flat('#ff0000');
  private paper = flat('#ffff00');
  private head = flat('#0000ff');
  private skin = new T.ShaderMaterial({
    side: T.DoubleSide,
    vertexShader: `
     #include <common>
     #include <skinning_pars_vertex>
     attribute vec3 region;
     varying vec3 rgb;
     void main(){
       #include <skinbase_vertex>
       #include <begin_vertex>
       #include <skinning_vertex>
       rgb=region;
       gl_Position=projectionMatrix*modelViewMatrix*vec4(transformed,1.0);
     }`,
    fragmentShader: `varying vec3 rgb; void main(){gl_FragColor=vec4(step(vec3(.25),rgb),1.);}`,
  });
  private maskFor = new Map<T.Mesh, T.Material>();
  constructor(private scene: T.Scene) {
    scene.traverseVisible((node) => {
      if (!(node instanceof T.Mesh)) return;
      let color: T.Material = this.black;
      if (node instanceof T.SkinnedMesh) {
        const g = node.geometry,
          indices = g.getAttribute('skinIndex'),
          weights = g.getAttribute('skinWeight');
        const groups = node.skeleton.bones.map((b) =>
          /_(Left|Right)Hand/.test(b.name) ? 0 : /_(Head|Jaw|LeftEye|RightEye)$/.test(b.name) ? 2 : -1,
        );
        const region = new Float32Array(indices.count * 3);
        for (let i = 0; i < indices.count; i++)
          for (let k = 0; k < 4; k++) {
            const group = groups[indices.getComponent(i, k)];
            if (group >= 0) region[3 * i + group] += weights.getComponent(i, k);
          }
        g.setAttribute('region', new T.BufferAttribute(region, 3));
        color = this.skin;
      } else {
        for (let obj: T.Object3D | null = node; obj; obj = obj.parent) {
          if (obj.name === 'OriginalDocument') {
            color = this.paper;
            break;
          }
          if (obj.name === 'FountainPen' || obj.name === 'FileCover') {
            color = this.hand;
            break;
          }
          if (obj instanceof T.Bone && obj.name.endsWith('_Head')) {
            color = this.head;
            break;
          }
        }
      }
      this.maskFor.set(node, color);
    });
  }
  draw(renderer: T.WebGLRenderer, camera: T.PerspectiveCamera) {
    const saved = new Map<T.Mesh, T.Material | T.Material[]>(),
      bg = this.scene.background;
    try {
      this.scene.background = new T.Color(0);
      for (const [mesh, material] of this.maskFor) {
        saved.set(mesh, mesh.material);
        mesh.material = material;
      }
      renderer.render(this.scene, camera);
    } finally {
      this.scene.background = bg;
      for (const [mesh, material] of saved) mesh.material = material;
    }
  }
  dispose() {
    for (const [mesh, material] of this.maskFor)
      if (material === this.skin) mesh.geometry.deleteAttribute('region');
    for (const m of [this.black, this.hand, this.head, this.skin, this.paper]) m.dispose();
  }
}
export class ControlPasses {
  private matte: Matte;
  private renderer = makeRenderer();
  private pose: CanvasRenderingContext2D;
  private grey: CanvasRenderingContext2D;
  constructor(
    private play: Theater,
    private aspect: FilmAspect,
    width: number,
    height: number,
  ) {
    this.play.evaluate(0, this.play.master, false);
    this.matte = new Matte(this.play.world.scene);
    this.pose = drawing(width, height);
    this.grey = drawing(width, height);
    this.renderer.setSize(width, height, false);
    this.renderer.shadowMap.autoUpdate = false;
  }
  get(shot: ControlShot, index: number) {
    const { play, renderer } = this;
    const canvas = renderer.domElement,
      { width, height } = canvas;
    const { frame, cam } = frameInShot(play.state, play.score, shot, index, this.aspect);
    const { reports, q } = play.evaluate(frame / 24, cam);
    play.checkFrame(reports, frame + 1);
    const eye = cameraFor(play.camera, cam, width, height);
    renderer.shadowMap.enabled = false;
    const plane = depthWindow(cam);
    play.world.drawClean(renderer, eye, cam, plane.far, true, plane.near);
    this.grey.drawImage(canvas, 0, 0);
    const info = tracksFor(
      frame,
      index,
      cam,
      eye,
      width,
      height,
      play.cast,
      reports,
      q,
      this.grey.getImageData(0, 0, width, height).data,
    );
    const depth = jpeg(canvas);
    paintPose(this.pose, info);
    const pose = jpeg(this.pose.canvas);
    this.matte.draw(renderer, eye);
    const matte = jpeg(canvas);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.needsUpdate = true;
    play.world.drawClean(renderer, eye, cam);
    return { depth, pose, matte, clay: jpeg(canvas), info };
  }
  dispose() {
    this.matte.dispose();
    this.renderer.dispose();
    this.renderer.forceContextLoss();
  }
}

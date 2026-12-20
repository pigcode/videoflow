import * as T from 'three';
import { cameraFor, depthWindow } from '@shared/control/tracks';
import type { Stage3DScene, Stage3DCamera } from '@shared/staging';
import type { Score } from '@shared/acting/types';
import { tableAt } from '@shared/acting/step';
import { Performer } from '@shared/acting/body';
import { bindCostume } from '@shared/acting/bind';
import { disposeMeshes, loadMesh } from '../sets';
import { DeskWorld } from '../scene';
import { Guides } from './diagnostic';
import { Stationery } from './props';
import { dressRoom } from './decor';
import { masterShot, takeAt, type Take } from '@shared/control/lens';

export type View = 'stage' | 'cut' | 'free';
export class Theater {
  readonly world: DeskWorld;
  readonly cast: Performer[] = [];
  readonly marks: Guides[] = [];
  readonly live = new T.Group();
  readonly scenery = new T.Group();
  readonly camera = new T.PerspectiveCamera(40, 1, 0.009, 210);
  readonly station?: Stationery;
  readonly master: Take;
  readonly ready: Promise<void>;
  readonly state: Stage3DScene;
  private disposed = false;
  score: Score;
  constructor(series: string, state: Stage3DScene, score: Score, report: (error: string) => void) {
    this.state = state;
    this.score = score;
    this.world = new DeskWorld(series, () => {}, report);
    this.world.update(state, true);
    this.world.scene.add(this.live, this.scenery);
    const q = tableAt(state, score, 0);
    this.master = masterShot(state, q);
    const hidden = new Set<string>();
    const loading: Promise<void>[] = [];
    if (q && score.stationery) {
      this.station = new Stationery(score, q);
      this.live.add(this.station.root);
      const p = score.stationery;
      for (const id of [p.document, p.pen, p.folder, p.second]) if (id) hidden.add(id);
    }
    dressRoom(this.world, state, this.scenery);
    for (const actor of state.actors) {
      if (actor.hidden) continue;
      if (actor.kind === 'character') {
        hidden.add(actor.id);
        const rig = new Performer(actor, this.cast.length, score.style === 'clay');
        if(actor.seatId){
          const chair=this.world.pieces.get('chair-'+actor.seatId)?.root;
          if(chair)this.live.add(chair);
        }
        this.cast.push(rig);
        this.live.add(rig.root);
        const binding = actor.rig;
        if (binding)
          loading.push(
            loadMesh(series, binding.path).then((model) => {
              if (this.disposed) {
                disposeMeshes(model);
                return;
              }
              try {
                bindCostume(rig, model, binding);
              } catch (e) {
                disposeMeshes(model);
                throw e;
              }
            }),
          );
        const guide = new Guides(rig, score);
        this.marks.push(guide);
        this.world.scene.add(guide.root);
      }
    }
    for (const id of hidden) {
      const piece = this.world.pieces.get(id);
      if (piece) piece.root.visible = false;
    }
    this.ready = Promise.all([this.world.ready(), ...loading]).then(() => {});
    void this.ready.catch((e) => report(String(e)));
  }
  evaluate(time: number, cam: Stage3DCamera, helpers = false) {
    const q = tableAt(this.state, this.score, time);
    if (q) this.station?.update(q);
    const state = { ...this.state, camera: cam };
    const reports = this.cast.map((actor, i) => {
      const pose = actor.solve(state, this.score, time, q);
      const chair=actor.actor.seatId&&this.world.pieces.get('chair-'+actor.actor.seatId)?.root;
      if(chair)chair.rotation.y=pose.pose.seatYaw;
      this.marks[i].root.visible = helpers;
      if (helpers) this.marks[i].update(pose);
      return pose;
    });
    this.live.updateMatrixWorld(true);
    return { reports, q };
  }
  checkFrame(reports: ReturnType<Theater['evaluate']>['reports'], frame: number) {
    for (const [i, report] of reports.entries()) {
      const missed = report.contacts.find((c) => c.error > 0.025);
      if (missed) {
        const hand = missed.hand === 'Left' ? '左手' : '右手';
        throw new Error(
          '第 ' +
            frame +
            ' 帧，' +
            this.cast[i].actor.name +
            hand +
            '距目标还差 ' +
            (missed.error * 100).toFixed(1) +
            ' 厘米，请调整位置或探身幅度',
        );
      }
    }
  }
  draw(
    renderer: T.WebGLRenderer,
    time: number,
    view: View,
    helpers = false,
    free?: Stage3DCamera,
    depth?: number,
  ) {
    const aspect = renderer.domElement.width / renderer.domElement.height;
    const cam: Take =
      view === 'stage'
        ? this.master
        : view === 'free' && free
          ? { ...free, name: '自由视角' }
          : takeAt(this.state, this.score, tableAt(this.state, this.score, time), time, aspect);
    const sampled = this.evaluate(time, cam, helpers && !depth);
    const c = cameraFor(this.camera, cam, renderer.domElement.width, renderer.domElement.height);
    if (depth) {
      const { near, far } = depthWindow(cam);
      this.world.drawClean(renderer, c, cam, far, true, near);
    } else this.world.drawClean(renderer, c, cam);
    return { ...sampled, cam };
  }
  dispose() {
    this.disposed = true;
    for (const rig of this.cast) rig.dispose();
    for (const g of this.marks) disposeMeshes(g.root);
    disposeMeshes(this.live);
    disposeMeshes(this.scenery);
    this.world.destroy();
  }
}
export function makeRenderer() {
  const r = new T.WebGLRenderer({
    antialias: true,
    preserveDrawingBuffer: true,
    powerPreference: 'high-performance',
  });
  r.outputColorSpace = T.SRGBColorSpace;
  r.shadowMap.enabled = true;
  r.shadowMap.type = T.PCFShadowMap;
  return r;
}

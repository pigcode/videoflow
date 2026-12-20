import * as T from 'three';
import type { Performer, PoseReport } from '@shared/acting/body';
import type { Score } from '@shared/acting/types';
import type { Vec3 } from '@shared/staging';

function guide(color: string, opacity = 1) {
  return new T.MeshBasicMaterial({ color, transparent: true, depthTest: false, depthWrite: false, opacity });
}
const up = new T.Vector3(0, 1, 0);
function bar(root: T.Group, a: T.Vector3, b: T.Vector3, m: T.Mesh, r: number) {
  const d = b.clone().sub(a);
  m.position.copy(a).lerp(b, 0.5);
  m.scale.set(r, d.length(), r);
  m.quaternion.setFromUnitVectors(up, d.normalize());
  m.renderOrder = 20;
  m.frustumCulled = false;
  if (!m.parent) root.add(m);
}
export class Guides {
  readonly root = new T.Group();
  private links: { start: T.Bone; end: T.Bone; rod: T.Mesh; node: T.Mesh; size: number }[] = [];
  private gaze: T.Line;
  private end: T.Mesh;
  constructor(rig: Performer, score: Score) {
    const color = rig.index % 2 ? '#ff7040' : '#067eae',
      limb = guide(color, 0.9),
      joint = guide('#fee09b');
    const cone = new T.CylinderGeometry(0.8, 1, 1, 8),
      sphere = new T.SphereGeometry(1, 10, 8);
    for (const [key, link] of Object.entries(rig.bones)) {
      if (!(link.parent instanceof T.Bone)) continue;
      const node = new T.Mesh(sphere, joint),
        rod = new T.Mesh(cone, limb);
      const size = /Hand[A-Z]/.test(key) ? 0.002 : /Eye|Jaw/.test(key) ? 0.003 : 0.008;
      node.renderOrder = 21;
      node.scale.setScalar(size * 1.9);
      this.links.push({ start: link.parent, end: link, rod, node, size });
      this.root.add(node, rod);
    }
    const points = new T.BufferGeometry().setFromPoints([new T.Vector3(), new T.Vector3()]);
    this.gaze = new T.Line(
      points,
      new T.LineDashedMaterial({
        color,
        dashSize: 0.031,
        gapSize: 0.016,
        depthTest: false,
        depthWrite: false,
        transparent: true,
        opacity: 0.95,
      }),
    );
    this.gaze.renderOrder = 23;
    this.gaze.frustumCulled = false;
    this.end = new T.Mesh(sphere, limb);
    this.end.scale.setScalar(0.017);
    this.end.renderOrder = 24;
    this.root.add(this.gaze, this.end);
    let pos = rig.actor.pos;
    for (const cue of score.actions.filter((k) => k.actorId === rig.actor.id && k.kind === 'move' && k.to)) {
      const next = cue.to!;
      const line = new T.Mesh(cone, limb);
      const foot = (v: Vec3) => new T.Vector3(...v).addScaledVector(up, 0.015);
      bar(this.root, foot(pos), foot(next), line, 0.009);
      const ring = new T.Mesh(new T.TorusGeometry(0.145, 0.009, 8, 32), limb);
      ring.rotation.x = Math.PI / 2;
      ring.position.copy(foot(next));
      this.root.add(ring);
      pos = next;
    }
  }
  update(report: PoseReport) {
    const a = new T.Vector3(),
      b = new T.Vector3();
    for (const l of this.links) {
      a.setFromMatrixPosition(l.start.matrixWorld);
      b.setFromMatrixPosition(l.end.matrixWorld);
      l.node.position.copy(b);
      bar(this.root, a, b, l.rod, l.size);
    }
    const p = this.gaze.geometry.getAttribute('position');
    p.setXYZ(0, ...report.eye);
    p.setXYZ(1, ...report.look);
    p.needsUpdate = true;
    this.gaze.computeLineDistances();
    this.end.position.set(...report.look);
  }
}

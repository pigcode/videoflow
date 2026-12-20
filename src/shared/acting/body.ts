import * as T from 'three';
import { eyePoint, FREE, type Stage3DActor, type Stage3DScene, type Vec3 } from '../staging';
import { add3, blend, castAt, mix3, yawed, type TableSample, type CastSample } from './step';
import { handGoal, type Palm } from './hands';
import {
  armature,
  digits,
  dress,
  dressMaterials,
  fingerLengths,
  lower,
  SIDES,
  upper,
  type Bones,
  type Limb,
} from './anatomy';
import { addFeatures } from './features';
import type { Score } from './types';

const { clamp, degToRad } = T.MathUtils;
const up = new T.Vector3(0, 1, 0),
  down = new T.Vector3(0, -1, 0);
const vector = (v: Vec3) => new T.Vector3(...v);
const here = (bone: T.Object3D) => bone.getWorldPosition(new T.Vector3());
const worldQ = (bone: T.Object3D) => bone.getWorldQuaternion(new T.Quaternion());
const rotate = (x: number, y: number, z = 0) => new T.Quaternion().setFromEuler(new T.Euler(x, y, z, 'YXZ'));
function orient(link: T.Bone, q: T.Quaternion) {
  link.quaternion.copy(worldQ(link.parent!).invert()).multiply(q).normalize();
  link.updateWorldMatrix(false, false);
}

// Analytical two-link chain. Project the preferred elbow/knee direction onto
// the perpendicular plane, then solve the triangle at the closest legal reach.
function limb(
  first: T.Bone,
  second: T.Bone,
  from: T.Vector3,
  end: T.Vector3,
  pole: T.Vector3,
  a: number,
  b: number,
  axis: T.Vector3,
  basis: T.Quaternion,
  clear?: { height: number; side: number },
) {
  const v = end.clone().sub(from);
  const distance = clamp(v.length(), Math.abs(a - b) + 0.0001, a + b - 0.0001);
  if (v.lengthSq() < 1e-9) v.copy(down);
  else v.normalize();
  pole.addScaledVector(v, -v.dot(pole));
  if (pole.lengthSq() < 1e-9) pole.set(0, 0, 1).addScaledVector(v, -v.z);
  const h = (a * a - b * b + distance * distance) / (2 * distance);
  const len = Math.sqrt(Math.max(0, a * a - h * h));
  pole.normalize();
  // Keep sleeves above the real tabletop, rotating around the shoulder–wrist
  // line instead of lifting the wrist off the prop or changing bone lengths.
  if (clear && from.y + h * v.y + len * pole.y < clear.height && len > 0.0001) {
    const vert = up.clone().addScaledVector(v, -v.y).normalize();
    const horiz = new T.Vector3().crossVectors(up, v).normalize().multiplyScalar(clear.side);
    const need = clamp((clear.height - from.y - h * v.y) / Math.max(0.00001, len * vert.y), -1, 1);
    pole
      .copy(vert)
      .multiplyScalar(need)
      .addScaledVector(horiz, Math.sqrt(1 - need ** 2));
  }
  const fore = v.clone().multiplyScalar(h).addScaledVector(pole, len);
  const rest = axis.clone().applyQuaternion(basis);
  const direction = (ray: T.Vector3) =>
    new T.Quaternion().setFromUnitVectors(rest, ray.normalize()).multiply(basis);
  const after = v.multiplyScalar(distance).sub(fore);
  orient(first, direction(fore));
  orient(second, direction(after));
}
export type Contact = { label: string; hand: Limb; target: Vec3; actual: Vec3; error: number };
export type PoseReport = { contacts: Contact[]; eye: Vec3; look: Vec3; pose: CastSample };
export class Performer {
  readonly root = new T.Group();
  readonly bones: Bones;
  readonly skeleton: T.Skeleton;
  readonly skin: ReturnType<typeof dress>;
  readonly actor: Stage3DActor;
  readonly index: number;
  constructor(actor: Stage3DActor, index: number, decorated = true) {
    this.actor = actor;
    this.index = index;
    const prefix = 'Cast' + (index + 1);
    this.root.name = prefix;
    const b = (this.bones = armature(this.root, prefix));
    const first = actor.wardrobe?actor.wardrobe.hair==='short':index%2===0;
    const style = {...(first?dressMaterials.cool:dressMaterials.warm)};
    if(actor.wardrobe){
      style.cloth=actor.wardrobe.cloth;
      style.edge='#'+new T.Color(style.cloth).multiplyScalar(.72).getHexString();
      style.dark=first?'#283748':'#735e54';
    }
    const face = first ? '#f1dec2' : '#fae5ce';
    this.skin = dress(b, style, face);
    this.skin.name = prefix + '_Skin';
    this.root.add(this.skin);
    this.skeleton = new T.Skeleton(Object.values(b));
    this.skin.bind(this.skeleton);
    addFeatures(b, first, face, style.edge, decorated,actor.wardrobe);
  }
  private look(scene: Stage3DScene, score: Score, time: number, s: CastSample, q: TableSample | null) {
    const b = this.bones;
    const eye = here(b.Head);
    const target = (id: string): Vec3 => {
      if (id === '$camera') return scene.camera.pos;
      if (q && score.stationery) {
        const p = score.stationery;
        if (id === p.document) return q.penHeld ? q.nib : q.page;
        if (id === p.folder) return q.folder;
        if (id === p.pen) return q.handle;
      }
      const a = id !== FREE && scene.actors.find((n) => n.id === id);
      if (!a || a.id === this.actor.id) return add3(eye.toArray(), yawed(s.yaw, [0, 0, 2]));
      if (a.kind === 'character') return castAt(scene, score, a, time).eye;
      return eyePoint(a);
    };
    const old = target(s.previous),
      current = target(s.gaze);
    const look = mix3(old, current, s.turn);
    const angles = (to: Vec3) => {
      const d = vector(to).sub(eye).applyAxisAngle(up, -s.yaw);
      return { pitch: -Math.atan2(d.y, Math.hypot(d.x, d.z)), yaw: Math.atan2(d.x, d.z) };
    };
    const { pitch, yaw } = angles(look);
    const x = clamp(pitch * 0.83 + degToRad(s.nod), -0.58, 1.09);
    const y = clamp(yaw * 0.84, -1.23, 1.23);
    const roll = 0.035 * Math.sin(2.2 * time + this.index * 0.88) + 0.022 * s.talking;
    orient(b.Neck, rotate((degToRad(s.lean) + x) * 0.5, s.yaw + y * 0.48, roll * 0.5));
    orient(b.Head, rotate(x, s.yaw + y, roll));
    const aim = angles(mix3(old, current, clamp(s.turn * 1.75, 0, 1)));
    const blink = Math.exp(-Math.pow((((time + 1.4 + this.index * 1.14) % 3.17) - 1.58) * 21, 2));
    for (const side of SIDES) {
      const iris = b[side + 'Eye'];
      iris.rotation.set(clamp(aim.pitch - x, -0.42, 0.42), clamp(aim.yaw - y, -0.47, 0.47), 0, 'YXZ');
      iris.scale.y = 1 - 0.92 * blink;
    }
    const speaking = s.talking * (0.51 + 0.34 * Math.sin(time * 32) + 0.15 * Math.sin(time * 19));
    b.Jaw.rotation.x = speaking * 0.09;
    b.Jaw.scale.y = 1 + speaking * 0.71;
    return { eye: here(b.Head).toArray(), look };
  }
  private leg(name: Limb, s: CastSample, base: T.Quaternion, height: number) {
    const side = name === 'Left' ? 1 : -1;
    const b = this.bones,
      seat = s.seat;
    let lift = 0,
      offset = 0;
    if (s.gait) {
      const { n, advance, length } = s.gait;
      const j = Math.floor(advance),
        u = advance - j;
      const swing = (j % 2 === 0) === side > 0;
      // The supporting foot stays planted for the other leg's swing.
      const land = (index: number) => (index < 0 ? 0 : index >= n - 1 ? n : index + 1.5);
      const planted = swing ? blend(land(j - 2), land(j), u * u * (3 - 2 * u)) : land(j - 1);
      offset = (planted - advance) * length;
      lift = swing ? Math.sin(u * Math.PI) : 0;
    }
    const foot = vector(s.pos).add(
      new T.Vector3(
        side * blend(.098,.123,seat)*height,
        (0.082 + 0.085 * lift) * height,
        blend(.016*height+offset,(.44+.036*side)*height,seat),
      ).applyQuaternion(base),
    );
    const hip = b[name + 'UpLeg'];
    limb(
      hip,
      b[name + 'Leg'],
      here(hip),
      foot,
      new T.Vector3(0.073 * side, 0, 1).applyQuaternion(base),
      0.413 * height,
      0.399 * height,
      down,
      base,
    );
    orient(b[name + 'Foot'], rotate(lift * 0.22, s.yaw + side * 0.115));
    b[name + 'ToeBase'].rotation.x = -lift * 0.18;
  }
  private fingers(name: Limb, p: Palm) {
    const sign = name === 'Left' ? 1 : -1,
      h = name + 'Hand',
      b = this.bones;
    for (const [i, digit] of digits.entries()) {
      const base = h + digit;
      const bend = p.point && digit === 'Index' ? 0 : p.curl;
      for (let k = 0; k < 3; k++) {
        let x = [0.41, 1.03, 0.75][k] * bend;
        let y = k === 0 ? sign * (i - 2.5) * 0.046 : 0;
        if (digit === 'Thumb') {
          x = [0.45, 0.12, -0.09][k] * bend;
          y = sign * [-0.53, 0.12, 0.18][k];
        }
        if (p.hold) {
          if (digit === 'Thumb') {
            x = blend(x, [0.68, 0.15, -0.38][k], p.hold);
            y = blend(y, sign * [-0.21, 0.2, 0.34][k], p.hold);
          } else {
            x = blend(x, (digit === 'Index' ? [0.34, 0.96, 1.23] : [0.55, 1.31, 1.1])[k], p.hold);
            y *= 1 - p.hold;
          }
        }
        b[base + (k + 1)].rotation.set(x, y, 0, 'YXZ');
      }
    }
    const pad = (finger: keyof typeof fingerLengths) => {
      const tip = new T.Vector3(0, 0, fingerLengths[finger][2]);
      for (let i = 3; i >= 1; i--) {
        const part = b[h + finger + i];
        tip.applyQuaternion(part.quaternion).add(part.position);
      }
      return tip;
    };
    return pad('Index').lerp(pad('Thumb'), p.hold * 0.5);
  }
  private arm(
    name: Limb,
    p: Palm,
    base: T.Quaternion,
    height: number,
    contacts: Contact[],
    table: TableSample | null,
    seat:number,
  ) {
    const b = this.bones,
      side = name === 'Left' ? 1 : -1;
    const shoulder = b[name + 'Arm'],
      elbow = b[name + 'ForeArm'],
      hand = b[name + 'Hand'];
    const anchor = this.fingers(name, p);
    const palm = rotate(p.pitch, p.yaw, -side * 0.16 * p.hold);
    const aim = vector(p.tip);
    aim.y += (1 - p.hold) * 0.0115 * height;
    const wrist = aim.clone().sub(anchor.clone().multiplyScalar(height).applyQuaternion(palm));
    const clavicle = b[name + 'Shoulder'];
    clavicle.rotation.set(0, 0, 0);
    const dist = here(shoulder).distanceTo(wrist) / height;
    const reach = clamp((dist - 0.44) / 0.23, 0, 1);
    clavicle.rotation.set(0, -side * 0.39 * reach, -side * 0.046 * reach);
    const outward=blend(.21,1,seat);
    const pole = new T.Vector3(side * outward, -0.9, -0.81).applyQuaternion(base);
    limb(
      shoulder,
      elbow,
      here(shoulder),
      wrist,
      pole,
      upper * height,
      lower * height,
      new T.Vector3(side, 0, 0),
      base,
      table ? { height: table.origin[1] + 0.07 * height, side } : undefined,
    );
    orient(hand, palm);
    if (p.contact) {
      const pos = hand.localToWorld(anchor);
      contacts.push({
        label: p.contact,
        hand: name,
        actual: pos.toArray(),
        target: aim.toArray(),
        error: pos.distanceTo(aim),
      });
    }
  }
  solve(scene: Stage3DScene, score: Score, time: number, q: TableSample | null): PoseReport {
    const s = castAt(scene, score, this.actor, time);
    const h = this.actor.scale[1],
      seat = s.seat;
    const b = this.bones,
      lean = degToRad(s.lean);
    const base = rotate(0, s.yaw);
    this.root.scale.setScalar(h);
    this.root.position.set(...s.pos);
    this.root.quaternion.copy(base);
    b.Hips.position.set(
      s.sway,
      blend(.904,.538,seat) +
        s.breath -
        0.024 * s.speed -
        0.035 * s.speed * Math.cos(s.stride * Math.PI) ** 2,
      seat*Math.max(0,lean)*.075,
    );
    b.Hips.rotation.set(0.4 * lean, 0.51 * s.shift, -s.sway * 0.5);
    b.Spine.rotation.set(0.37 * lean, s.shift * 0.39, -s.shift * 0.39);
    b.Chest.rotation.set(0.23 * lean, 0.35 * s.shift, -s.shift * 0.31);
    const view = this.look(scene, score, time, s, q);
    const contacts: Contact[] = [];
    for (const side of SIDES) {
      this.leg(side, s, base, h);
      this.arm(side, handGoal(scene, score, this.actor, s, time, side === 'Left', q), base, h, contacts, q,s.seat);
    }
    this.root.updateMatrixWorld(true);
    this.skeleton.update();
    return { ...view, contacts, pose: s };
  }
  dispose() {
    this.skeleton.dispose();
  }
}

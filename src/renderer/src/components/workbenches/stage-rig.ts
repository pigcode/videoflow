import * as T from 'three';
import { eyePoint, LENS, type Stage3DActor, type Stage3DScene, type Vec3 } from '@shared/staging';
import { poseOf, articulation, clamp } from '@shared/stage-tools';

const V = T.Vector3,
  up = new V(0, 1, 0);
const rad = T.MathUtils.degToRad;
function joint(parent: T.Object3D, mat: T.Material, pt: T.Vector3, sizes: Vec3) {
  const mesh = new T.Mesh(new T.SphereGeometry(1, 20, 14), mat);
  mesh.position.copy(pt);
  mesh.scale.set(...sizes);
  parent.add(mesh);
}
function bone(parent: T.Object3D, mat: T.Material, a: T.Vector3, b: T.Vector3, top: number, bottom = top) {
  const axis = b.clone().sub(a);
  if (axis.length() < 0.0001) return;
  const mesh = new T.Mesh(new T.CylinderGeometry(bottom, top, axis.length(), 18), mat);
  mesh.position.lerpVectors(a, b, 0.5);
  mesh.quaternion.setFromUnitVectors(up, axis.normalize());
  parent.add(mesh);
}
function target(scene: Stage3DScene, anchor: T.Object3D, id?: string | null) {
  if (!id) return;
  const item = scene.actors.find((n) => n.id === id);
  const pt = id === LENS ? scene.camera.pos : item ? eyePoint(item) : null;
  if (pt) return anchor.worldToLocal(new V(...pt));
}
export function placeCharacter(
  group: T.Group,
  actor: Stage3DActor,
  scene: Stage3DScene,
  body: T.MeshStandardMaterial,
) {
  const dark = new T.MeshStandardMaterial({
    color: body.color.clone().multiplyScalar(0.44),
    roughness: 0.49,
    metalness: 0.12,
  });
  const highlight = new T.MeshStandardMaterial({
    color: body.color.clone().lerp(new T.Color('#ffffff'), 0.24),
    roughness: 0.38,
  });
  const pose = poseOf(actor);
  const j = actor.joints ?? articulation(pose);
  const seat = pose === 'sit',
    low = pose === 'crouch',
    sprint = pose === 'run',
    fight = pose === 'fight';
  const y = seat ? 0.53 : low ? 0.425 : sprint ? 0.793 : fight ? 0.795 : pose === 'walk' ? 0.838 : 0.872;
  const hips = new V(0, y, low ? -0.1 : 0);
  const spine = new V(0, Math.cos(rad(j.lean)), Math.sin(rad(j.lean)));
  const shoulder = hips.clone().addScaledVector(spine, seat ? 0.443 : 0.41);
  const skull = shoulder
    .clone()
    .addScaledVector(spine, 0.166)
    .add(new V(0, 0.098, 0));
  joint(group, dark, hips, [0.161, 0.105, 0.121]);
  const torso = new T.Group();
  torso.position.copy(hips);
  torso.rotation.x = rad(j.lean);
  group.add(torso);
  joint(torso, body, new V(0, 0.21, 0), [0.145, 0.182, 0.102]);
  bone(torso, body, new V(0, 0.145, 0), new V(0, 0.373, 0), 0.126, 0.178);
  joint(torso, body, new V(0, 0.353, 0), [0.182, 0.126, 0.154]);
  bone(group, dark, shoulder, skull, 0.065);
  const head = new T.Group();
  head.position.copy(skull);
  group.add(head);
  let yaw = 0,
    nod = 0;
  const focus = target(scene, group, actor.gazeAt);
  if (focus) {
    const delta = focus.sub(skull);
    yaw = clamp(Math.atan2(delta.x, delta.z), -1.38, 1.38);
    nod = clamp(Math.atan2(-delta.y, Math.hypot(delta.x, delta.z)), -0.68, 0.84);
  }
  head.rotation.set(clamp(nod + rad(j.nod), -1, 1), clamp(yaw + rad(j.neckYaw), -1.65, 1.65), 0, 'YXZ');
  joint(head, body, new V(), [0.137, 0.156, 0.142]);
  const nose = new T.Mesh(new T.ConeGeometry(0.039, 0.095, 5), highlight);
  nose.rotation.x = Math.PI / 2;
  nose.position.set(0, -0.004, 0.159);
  head.add(nose);
  for (const side of [-1, 1]) {
    joint(head, dark, new V(side * 0.049, 0.015, 0.132), [0.012, 0.013, 0.01]);
    const left = side > 0;
    const start = shoulder.clone().add(new V(side * 0.187, 0, 0));
    const raise = rad(left ? j.armL : j.armR),
      curl = rad(left ? j.elbowL : j.elbowR);
    const elbow = start.clone().add(new V(side * 0.029, -0.3 * Math.cos(raise), 0.3 * Math.sin(raise)));
    const hand = elbow
      .clone()
      .add(new V(0.005 * side, -0.287 * Math.cos(raise + curl), 0.287 * Math.sin(raise + curl)));
    const contact = target(scene, group, left ? actor.leftHand : actor.rightHand);
    if (seat && !actor.joints && !contact) contactPoint(hand, side);
    if (contact || (seat && !actor.joints)) {
      const line = (contact ?? hand).clone().sub(start);
      const distance = Math.min(0.665, line.length());
      line.normalize();
      hand.copy(start).addScaledVector(line, distance);
      const bend = new V(0.35 * side, -1, -0.46);
      bend.addScaledVector(line, -bend.dot(line)).normalize();
      elbow
        .lerpVectors(start, hand, 0.49)
        .addScaledVector(bend, Math.sqrt(Math.max(0.0001, 0.336 ** 2 - (distance / 2) ** 2)));
    }
    joint(group, dark, start, [0.069, 0.069, 0.069]);
    bone(group, body, start, elbow, 0.059, 0.046);
    joint(group, dark, elbow, [0.052, 0.052, 0.052]);
    bone(group, body, elbow, hand, 0.049, 0.035);
    const ray = hand.clone().sub(elbow).normalize();
    const palm = new T.Mesh(new T.BoxGeometry(0.069, 0.104, 0.066), dark);
    palm.position.copy(hand).addScaledVector(ray, contact ? 0 : 0.036);
    palm.quaternion.setFromUnitVectors(up, ray);
    group.add(palm);
    if (!left && pose === 'point')
      bone(
        group,
        highlight,
        hand.clone().addScaledVector(ray, 0.075),
        hand.clone().addScaledVector(ray, 0.165),
        0.017,
        0.011,
      );
    const hip = hips.clone().add(new V(side * 0.095, 0, 0));
    const swing = rad(left ? j.hipL : j.hipR);
    const knee = hip
      .clone()
      .add(new V(side * (low || fight ? 0.077 : 0.02), -0.39 * Math.cos(swing), 0.39 * Math.sin(swing)));
    const folded = low
      ? 1.92
      : seat
        ? Math.PI * 0.5
        : sprint
          ? left
            ? 1.22
            : 0.86
          : fight
            ? left
              ? 0.95
              : 0.03
            : pose === 'walk'
              ? left
                ? 0.16
                : 0.42
              : 0.02;
    const ankle = knee
      .clone()
      .add(new V(side * 0.014, -0.403 * Math.cos(swing - folded), 0.403 * Math.sin(swing - folded)));
    ankle.y = Math.max(0.081, ankle.y);
    if (seat || low || fight || (sprint && !left) || (pose === 'walk' && left)) ankle.y = 0.081;
    joint(group, dark, hip, [0.073, 0.073, 0.073]);
    bone(group, body, hip, knee, 0.075, 0.053);
    joint(group, dark, knee, [0.058, 0.058, 0.058]);
    bone(group, body, knee, ankle, 0.058, 0.038);
    joint(group, dark, ankle, [0.043, 0.043, 0.043]);
    const foot = new T.Mesh(new T.BoxGeometry(0.11, 0.08, 0.217), dark);
    foot.position.copy(ankle).add(new V(0, -0.039, 0.051));
    foot.rotation.y = side * 0.13;
    group.add(foot);
  }
}
function contactPoint(hand: T.Vector3, side: number) {
  hand.set(side * 0.188, 0.8, 0.462);
}

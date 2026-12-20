import * as T from 'three';
import { digits, fingerLengths, type Limb } from '../acting/anatomy';
import type { Performer, PoseReport } from '../acting/body';
import type { TableSample } from '../acting/step';
import type { Vec3 } from '../staging';
import type { Take } from './lens';

const V = T.Vector3;
const xyz = (v: T.Vector3) => v.toArray().map((x) => +x.toFixed(6)) as Vec3;
const rounded = (x: number) => +x.toFixed(2);
export function depthWindow(cam: Take) {
  if(cam.officeRange)return {near:.06,far:cam.officeRange};
  const focus = new V(...cam.pos).distanceTo(new V(...cam.target));
  const radius = Math.min(2.8, Math.max(0.2, focus * (focus < 1.5 ? 0.36 : 0.57)));
  return { near: Math.max(0.003, focus - radius), far: focus + radius };
}
export function cameraFor(camera: T.PerspectiveCamera, cam: Take, width: number, height: number) {
  camera.fov = cam.fov;
  camera.aspect = width / height;
  camera.up.set(...(cam.up ?? ([0, 1, 0] as const)));
  camera.position.set(...cam.pos);
  camera.lookAt(...cam.target);
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  return camera;
}

export function tracksFor(
  frame: number,
  index: number,
  cam: Take,
  camera: T.PerspectiveCamera,
  width: number,
  height: number,
  rigs: Performer[],
  reports: PoseReport[],
  q: TableSample | null,
  depth?: Uint8ClampedArray,
) {
  const plane = depthWindow(cam);
  function screen(v: T.Vector3, margin = 0.055): Vec3 {
    const d = -v.clone().applyMatrix4(camera.matrixWorldInverse).z;
    if (d <= camera.near || d >= camera.far) return [0, 0, 0];
    const pt = v.clone().project(camera),
      x = (pt.x + 1) * 0.5 * width,
      y = (1 - pt.y) * 0.5 * height;
    let visible = x >= 0 && y >= 0 && x < width && y < height;
    if (visible && depth) {
      const intensity = depth[(Math.floor(y) * width + Math.floor(x)) * 4] / 255;
      // Same monotonic encoding as the depth pass. Allow for joint radius:
      // a visible joint is just behind the skin but not behind a tabletop.
      const expected = 1 - T.MathUtils.smoothstep(d - margin, plane.near, plane.far);
      if (intensity > expected + 0.027) visible = false;
    }
    return [rounded(x), rounded(y), visible ? 1 : 0];
  }
  const sample = (v: Vec3) => screen(new V(...v));
  const people = rigs.map((rig, r) => {
    const b = rig.bones,
      report = reports[r],
      h = rig.actor.scale[1];
    const point = (name: string, shift: Vec3 = [0, 0, 0]) => b[name].localToWorld(new V(...shift));
    const joint = (name: string, extra: Vec3 = [0, 0, 0], limit = 0.124) =>
      screen(point(name, extra), limit * h);
    const hand = (side: Limb) => {
      const prefix = side + 'Hand',
        pts = [joint(prefix, [0, 0, 0], 0.058)];
      for (const digit of digits) {
        const n = prefix + digit;
        for (let part = 1; part <= 3; part++) pts.push(joint(n + part, [0, 0, 0], 0.033));
        pts.push(joint(n + 3, [0, 0, fingerLengths[digit][2]], 0.026));
      }
      return pts.flat();
    };
    const foot = (side: Limb, sign: number) => [
      joint(side + 'ToeBase', [-0.041 * sign, 0, 0.061]),
      joint(side + 'ToeBase', [0.045 * sign, 0, 0.044]),
      joint(side + 'Foot', [0, -0.036, -0.048]),
    ];
    const face = (x: number, y: number, z: number) => joint('Head', [x, y, z], 0.041);
    const nose = face(0, -0.018, 0.137),
      reye = joint('RightEye', [0, 0, 0.004], 0.029),
      leye = joint('LeftEye', [0, 0, 0.004], 0.029);
    const neck = screen(point('RightArm').lerp(point('LeftArm'), 0.5), 0.32 * h);
    const body = [
      nose,
      neck,
      ...['Right', 'Left'].flatMap((side) => [
        joint(side + 'Arm', [0, 0, 0], 0.18),
        joint(side + 'ForeArm'),
        joint(side + 'Hand', [0, 0, 0], 0.063),
      ]),
      ...['Right', 'Left'].flatMap((side) => [
        joint(side + 'UpLeg'),
        joint(side + 'Leg'),
        joint(side + 'Foot'),
      ]),
      reye,
      leye,
      face(-0.126, -0.017, 0),
      face(0.126, -0.017, 0),
    ];
    // Anatomical proxy landmarks, not landmarks fitted to a real identity.
    const around = (n: number, cx: number, cy: number, rx: number, ry: number, z: number) =>
      Array.from({ length: n }, (_, i) => {
        const theta = (2 * Math.PI * i) / n;
        return face(cx - rx * Math.cos(theta), cy + ry * Math.sin(theta), z);
      });
    const contour = Array.from({ length: 17 }, (_, i) => {
      const a = (i * Math.PI) / 16;
      return face(-0.116 * Math.cos(a), -0.006 - 0.127 * Math.sin(a), 0.041 + 0.026 * Math.sin(a));
    });
    const brow = (x: number) =>
      Array.from({ length: 5 }, (_, i) =>
        face(x + (i - 2) * 0.012, 0.041 + 0.004 * Math.sin((i * Math.PI) / 4), 0.112),
      );
    const open = (b.LeftEye.scale.y + b.RightEye.scale.y) * 0.5;
    const features = [
      ...contour,
      ...brow(-0.045),
      ...brow(0.045),
      ...Array.from({ length: 4 }, (_, i) => face(0, 0.02 - i * 0.013, 0.124)),
      ...around(5, 0, -0.02, 0.013, 0.004, 0.126),
      ...around(6, -0.044, 0.009, 0.019, 0.011 * open, 0.116),
      ...around(6, 0.044, 0.009, 0.019, 0.011 * open, 0.116),
      ...around(12, 0, -0.055, 0.022, 0.005 * b.Jaw.scale.y, 0.122),
      ...around(8, 0, -0.055, 0.016, 0.003 * b.Jaw.scale.y, 0.123),
      reye,
      leye,
    ];
    const focus = report.look;
    return {
      id: rig.actor.id,
      pose_keypoints_2d: body.flat(),
      hand_right_keypoints_2d: hand('Right'),
      hand_left_keypoints_2d: hand('Left'),
      foot_keypoints_2d: [...foot('Left', 1), ...foot('Right', -1)].flat(),
      face_keypoints_2d: features.flat(),
      root: report.pose.pos,
      yaw: report.pose.yaw,
      eyes: {
        target: report.pose.gaze,
        previous: report.pose.previous,
        lerp: report.pose.turn,
        world: focus,
        projected: sample(focus),
        origin: report.eye,
        direction: xyz(new V(...focus).sub(new V(...report.eye)).normalize()),
        left: xyz(b.LeftEye.getWorldDirection(new V())),
        right: xyz(b.RightEye.getWorldDirection(new V())),
        blink: 1 - open,
      },
      contacts: report.contacts.map((c) => ({
        side: c.hand,
        action: c.label,
        screen: sample(c.actual),
        distanceMm: rounded(c.error * 1000),
      })),
    };
  });
  return {
    frame,
    index,
    canvas_width: width,
    canvas_height: height,
    camera: cam,
    depth: plane,
    view: camera.matrixWorldInverse.toArray(),
    projection: camera.projectionMatrix.toArray(),
    people,
    props: q
      ? {
          stowed: q.stowed,
          owner: q.owner,
          penHeld: q.penHeld,
          ink: q.ink,
          open: q.open,
          pen: sample(q.nib),
          page: sample(q.page),
          cover: sample(q.coverEdge),
          corners: [
            sample(q.onPage(-0.11, 0.1485)),
            sample(q.onPage(0.11, 0.1485)),
            sample(q.onPage(0.11, -0.1485)),
            sample(q.onPage(-0.11, -0.1485)),
          ],
          world: { nib: q.nib, page: q.page, folder: q.folder },
        }
      : null,
  };
}
export type ControlFrame = ReturnType<typeof tracksFor>;

/** A cropped crown can have projected eyes behind it. Do not ask a hand insert
 * to show a complete face just because some of those landmarks are in bounds.
 * Work from the stored projection so older control packages get the same check. */
export function croppedTableFace(frame: ControlFrame, person: ControlFrame['people'][number]): boolean {
  if (!frame.props || !frame.camera) return false;
  const { pos, target } = frame.camera;
  if (pos[1] - target[1] <= Math.hypot(pos[0] - target[0], pos[2] - target[2])) return false;
  const points = person.face_keypoints_2d;
  let outside = 0;
  let visible = 0;
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i], y = points[i + 1];
    if (x < 0 || x >= frame.canvas_width || y < 0 || y >= frame.canvas_height) outside++;
    if (points[i + 2] > 0) visible++;
  }
  const total = points.length / 3;
  return total > 0 && outside >= total * 0.1 && visible < total * 0.8;
}

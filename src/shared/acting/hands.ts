import type { Stage3DActor, Stage3DScene, Vec3 } from '../staging';
import type { Score } from './types';
import { endOf } from './types';
import {
  arc,
  castAt,
  findCue,
  mix3,
  norm,
  vecScale,
  offset,
  progress,
  ramp,
  yawed,
  add3,
  type CastSample,
  type TableSample,
} from './step';
import { eyePoint } from '../staging';

export interface Palm {
  tip: Vec3;
  curl: number;
  point: boolean;
  yaw: number;
  pitch: number;
  /** Fraction of closed tripod grip on a pen. */
  hold: number;
  contact?: string;
}

export function handGoal(
  scene: Stage3DScene,
  score: Score,
  actor: Stage3DActor,
  body: CastSample,
  t: number,
  left: boolean,
  q: TableSample | null,
): Palm {
  const hand = left ? 'left' : 'right',
    side = left ? 1 : -1;
  const props = score.stationery;
  const seated=body.seat>.5;
  const h = actor.scale[1];
  const neutral = add3(
    body.pos,
    yawed(
      body.yaw,
      vecScale([side * 0.246, 0.684, 0.11 + side * 0.17 * Math.cos(body.stride * Math.PI) * body.speed], h),
    ),
  );
  let tip = mix3(neutral,add3(body.pos, yawed(body.yaw, vecScale([side * 0.164, 0.8, 0.426], h))),body.seat);
  if(actor.seatId){
    const swivel=Math.abs(Math.sin((body.seatYaw-actor.rot[1])/2));
    const lap=add3(body.pos,yawed(body.yaw,vecScale([side*.175,.593,.349],h)));
    tip=mix3(tip,lap,swivel*body.seat);
  }
  let contact: string | undefined,
    curl = .53-.43*body.seat,
    hold = 0,
    point = false;
  let angle = body.yaw,
    pitch = 1.31-1.13*body.seat;
  function aim(at: Vec3, weight: number, arcHeight: number, tag: string, clasp = 0) {
    if (weight < 0.0001) return;
    const p = mix3(tip, at, weight);
    tip = offset(p, 0, arcHeight * arc(weight), 0);
    if (weight > 0.999) contact = tag;
    hold = clasp * weight;
  }
  if (props && q && (actor.id === props.writer || actor.id === props.receiver)) {
    const writing = actor.id === props.writer;
    const sideX = writing ? -1 : 1;
    const frontZ = (left ? -1 : 1) * (writing ? 1 : -1);
    const rest = q.world(0.322 * sideX, 0.013, frontZ * (writing ? 0.208 : 0.123));
    const fraction = q.fraction;
    tip = offset(rest, 0, 0.0025 * Math.sin(t * 2 + side), 0);
    const pick = findCue(score, 'pick'),
      put = findCue(score, 'put'),
      file = findCue(score, 'file'),
      close = findCue(score, 'close');
    if (writing) {
      if (hand === q.dominant && pick) {
        const k = fraction(pick, 0, 0.317) * (1 - fraction(put, 0.66, 0.982));
        aim(q.handle, k, 0.066, 'pen', q.grip);
        pitch += k * 0.18;
      } else if (pick) {
        const weight = fraction(pick, 0.072, 0.677) * (1 - fraction(put, 0.19, 0.86));
        aim(q.press, weight, 0.054, 'press');
      }
      if (q.pass && q.pass.hand === hand) {
        const k =
          fraction(q.pass, 0, 0.23) *
          (1 -
            ramp(
              t,
              Math.max(q.transferAt, endOf(q.pass) - (0.122 * score.seconds) / 16),
              endOf(q.pass) + (0.456 * score.seconds) / 16,
            ));
        aim(q.push, k, 0.094, 'push');
      }
    } else if (hand === q.hand && q.receive) {
      const release = file
        ? fraction(file, 0.8, 1)
        : ramp(
            t,
            endOf(q.receive) + (0.18 * score.seconds) / 16,
            endOf(q.receive) + (0.85 * score.seconds) / 16,
          );
      const k = ramp(t, q.receive.start, q.transferAt - 0.089 * q.receive.duration) * (1 - release);
      aim(q.catchPoint, k, 0.084, 'receive');
      curl += 0.16 * arc(q.drawn) + 0.24 * arc(q.stowed);
    } else if (file && q.receive && close) {
      const k = fraction(q.receive, 0, 0.285) * (1 - fraction(close, 0.854, 1.38));
      aim(q.coverEdge, k, 0.049, 'cover');
    }
    const shoulder = add3(body.pos, yawed(body.yaw, [0.18 * side, 0, 0.22]));
    const towards = Math.atan2(tip[0] - shoulder[0], tip[2] - shoulder[2]);
    angle += Math.atan2(Math.sin(towards - angle), Math.cos(towards - angle)) * 0.78;
    if (hold) angle += (body.yaw - side * 1.035 - angle) * hold;
  }
  const active = body.active[hand];
  const previous = active?.kind === 'relax' ? body.last[hand] : undefined;
  const gesture = previous ?? active;
  if (gesture?.targetId && gesture.kind !== 'relax') {
    const target = scene.actors.find((a) => a.id === gesture.targetId);
    if (target) {
      const k = progress(gesture, t) * (previous ? 1 - progress(active, t) : 1);
      point = gesture.kind === 'point' && k > 0.04;
      const destination =
        target.kind === 'character' ? castAt(scene, score, target, t).eye : eyePoint(target);
      const shoulder = add3(
        body.pos,
        yawed(body.yaw, vecScale([0.19 * side, seated ? 0.995 : 1.33, 0.05], h)),
      );
      const delta = add3(destination, vecScale(shoulder, -1));
      const yaw = Math.atan2(delta[0], delta[2]);
      const elevation = -Math.atan2(delta[1], Math.hypot(delta[0], delta[2]));
      const dest = point ? add3(shoulder, vecScale(norm(delta), 0.669 * h)) : destination;
      tip = mix3(tip, dest, k);
      angle += Math.atan2(Math.sin(yaw - angle), Math.cos(yaw - angle)) * k;
      pitch += (elevation - pitch) * k;
      curl += (point ? 0.88 - curl : 0.1 - curl) * k;
      if (!point && k > 0.999) contact = 'reach';
    }
  }
  return { tip, curl, point, yaw: angle, pitch, hold, contact };
}

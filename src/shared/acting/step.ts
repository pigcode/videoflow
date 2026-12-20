import { type Stage3DScene, type Stage3DActor, type Vec3, eyeHeight, FREE } from '../staging';
import { clamp } from '../stage-tools';
import { type Cue, type Score, endOf } from './types';
import { tipOnPage } from './ink';

export const ease = (p: number) => {
  const u = clamp(p, 0, 1);
  return u * u * (3 - 2 * u);
};
export const blend = (a: number, b: number, k: number) => a + (b - a) * k;
export const mix3 = (a: Vec3, b: Vec3, k: number): Vec3 =>
  k <= 0 ? a : k >= 1 ? b : [blend(a[0], b[0], k), blend(a[1], b[1], k), blend(a[2], b[2], k)];
export const ramp = (t: number, from: number, to: number) => ease((t - from) / Math.max(0.00001, to - from));
export const progress = (act: Cue | undefined, time: number) => (act ? ramp(time, act.start, endOf(act)) : 0);
export const arc = (n: number) => Math.sin(n * Math.PI);
export const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const offset = (pos: Vec3, x: number, y: number, z: number): Vec3 => [
  pos[0] + x,
  pos[1] + y,
  pos[2] + z,
];
export const vecScale = (v: Vec3, k: number): Vec3 => [v[0] * k, v[1] * k, v[2] * k];
export const yawed = (yaw: number, [x, y, z]: Vec3): Vec3 => [
  Math.cos(yaw) * x + Math.sin(yaw) * z,
  y,
  Math.cos(yaw) * z - Math.sin(yaw) * x,
];
export const norm = (v: Vec3) => vecScale(v, 1 / (Math.hypot(...v) || 1));
export function findCue(score: Score, type: Cue['kind']) {
  return score.actions.find((a) => a.kind === type);
}
export function castAt(_scene: Stage3DScene, score: Score, actor: Stage3DActor, t: number) {
  const seated = actor.pose === 'seated';
  let seat=seated?1:0,seatYaw=actor.rot[1];
  let pos: Vec3 = actor.pos,
    yaw = actor.rot[1],
    lean = seated ? 5 : 0,
    nod = 0,
    stride = 0,
    step = 0,
    speed = 0;
  let gaze = actor.gazeAt ?? FREE,
    previous = gaze,
    turn = 1,
    talking = 0;
  const moves = score.actions
    .filter((a) => a.actorId === actor.id && a.start <= t)
    .sort((a, b) => a.start - b.start);
  const active: { left?: Cue; right?: Cue } = {},
    last: { left?: Cue; right?: Cue } = {};
  let gait: { n: number; length: number; advance: number } | undefined;
  for (const action of moves) {
    const k = progress(action, t);
    switch (action.kind) {
      case 'pivot':{
        const angle=action.yaw;
        if(angle!==undefined)yaw+=Math.atan2(Math.sin(angle-yaw),Math.cos(angle-yaw))*k;
        if(seat>.99)seatYaw=yaw;
        break;
      }
      case 'rise':
      case 'sit':{
        const up=action.kind==='rise';
        seat=up?1-k:k;
        const lift=arc(k);
        if(action.to)pos=mix3(pos,action.to,k);
        lean=5*seat+lift*17;
        break;
      }
      case 'move': {
        if (!action.to) break;
        const [dx, dz] = [action.to[0] - pos[0], action.to[2] - pos[2]];
        const dist = Math.hypot(dx, dz);
        if (dist > 0.0001) {
          const h = Math.atan2(dx, dz);
          yaw += Math.atan2(Math.sin(h - yaw), Math.cos(h - yaw)) * ease(k * 4);
          const steps = Math.max(2, Math.ceil(dist / (0.32 * actor.scale[1])) + 1);
          stride = steps * k;
          step = Math.sin(stride * Math.PI);
          speed = Math.min(1, k * 10, (1 - k) * 10);
          gait = { n: steps, length: dist / steps, advance: stride };
        }
        pos = mix3(pos, action.to, k);
        break;
      }
      case 'gaze':
        previous = gaze;
        gaze = action.targetId ?? FREE;
        turn = k;
        break;
      case 'lean':
        lean = blend(lean, action.value ?? 18, k);
        break;
      case 'nod':
        nod += arc(k) ** 2 * (action.value ?? 10);
        break;
      case 'speak':
        talking = clamp(Math.min(t - action.start, endOf(action) - t) * 9, 0, 1);
        break;
      case 'point':
      case 'reach':
      case 'relax': {
        const key = action.hand ?? 'right';
        last[key] = active[key];
        active[key] = action;
        break;
      }
    }
  }
  const rhythm = t * 2.08 + (actor.id.charCodeAt(actor.id.length - 1) % 5) * 1.6;
  const breath = Math.sin(rhythm) * 0.0036;
  const shift = Math.sin(rhythm * 0.71) * 0.006 + 0.023 * talking * Math.sin(4.6 * t) + step * speed * 0.05;
  const sway = speed * 0.028 * Math.cos(stride * Math.PI);
  return {
    pos,
    seat,seatYaw,
    yaw,
    lean: lean + 0.52 * Math.sin(rhythm) + talking * 1.1 * Math.cos(4.2 * t),
    nod: nod + 0.74 * Math.sin(rhythm * 0.63) + 1.3 * talking * Math.cos(4.9 * t),
    eye: offset(
      pos,
      Math.sin(yaw) * Math.sin((lean * Math.PI) / 180) * 0.62,
      (blend(seated?1.58:eyeHeight(actor)+.1,1.231,seat) - 0.62 * (1 - Math.cos((lean * Math.PI) / 180))) *
        actor.scale[1] +
        breath,
      Math.cos(yaw) * Math.sin((lean * Math.PI) / 180) * 0.62,
    ),
    gaze,
    previous,
    turn,
    stride,
    step,
    speed,
    breath,
    talking,
    sway,
    shift,
    active,
    last,
    gait,
  };
}
export type CastSample = ReturnType<typeof castAt>;

// Table coordinates use X from signer to receiver. +Z is the writer's right.
// Work in metres; changing seats or rotating the complete set preserves contacts.
export function tableAt(scene: Stage3DScene, score: Score, t: number) {
  const p = score.stationery;
  if (!p) return null;
  const find = (id: string) => scene.actors.find((a) => a.id === id);
  const w = find(p.writer),
    r = find(p.receiver),
    desk = find(p.desk);
  if (!w || !r || !desk) return null;
  const rotation = -Math.atan2(r.pos[2] - w.pos[2], r.pos[0] - w.pos[0]);
  const origin = offset(desk.pos, 0, (desk.shape === 'desk' ? 0.758 : 1) * desk.scale[1], 0);
  const world = (x: number, y: number, z: number) => add3(origin, yawed(rotation, [x, y, z]));
  const cue = (kind: Cue['kind']) => findCue(score, kind);
  const pick = cue('pick'),
    sign = cue('sign'),
    put = cue('put'),
    pass = cue('pass'),
    receive = cue('receive'),
    file = cue('file'),
    shut = cue('close');
  const dominant = sign?.hand ?? pick?.hand ?? 'right';
  const side = dominant === 'left' ? -1 : 1;
  const hand = receive?.hand ?? 'right';
  const foldSide = hand === 'right' ? 1 : -1;
  const fraction = (c: Cue | undefined, a = 0, b = 1) =>
    c ? ramp(t, c.start + a * c.duration, c.start + b * c.duration) : 0;
  const carried = fraction(pass, 0.245, 0.815),
    drawn = fraction(receive, 0.377, 1),
    stowed = fraction(file, 0.1, 0.84);
  const transferAt =
    pass && receive
      ? Math.min(
          endOf(pass) - Math.min(0.046, pass.duration * 0.07),
          receive.start + receive.duration * 0.216,
        )
      : Infinity;
  const held = t >= transferAt,
    owner = stowed === 1 ? p.folder : held ? r.id : w.id;
  const grip = pick ? fraction(pick, 0.266, 0.407) * (1 - fraction(put, 0.57, 0.77)) : 0;
  const ink = sign ? clamp((t - sign.start) / sign.duration, 0, 1) : 0;
  const x = -0.21 + 0.295 * carried + 0.108 * drawn + 0.065 * stowed;
  const z = foldSide * (-0.015 + 0.016 * carried - 0.02 * drawn + 0.331 * stowed);
  const lift = arc(stowed) * 0.082 + 0.007 * arc(drawn);
  const pitch = 0.061 * arc(drawn) + 0.085 * arc(stowed);
  const twist = -0.02 + 0.055 * carried - 0.035 * drawn + 0.06 * arc(stowed);
  const y = 0.004 + 0.021 * stowed + lift;
  const page = world(x, y, z);
  const onPage = (u: number, v: number, d = 0) =>
    world(
      x + v * Math.cos(twist) * Math.cos(pitch) + u * Math.sin(twist) - Math.sin(pitch) * d,
      y + v * Math.sin(pitch) + d * Math.cos(pitch),
      z + u * Math.cos(twist) - v * Math.sin(twist),
    );
  const hinge: Vec3 = [0.258, 0.029, 0.443 * foldSide];
  const open = file && receive ? fraction(receive, 0.295, 0.945) * (1 - fraction(shut, 0.06, 0.85)) : 0;
  const lidAngle = foldSide * open * 2.79;
  const coverEdge = world(
    hinge[0] + 0.066,
    hinge[1] + 0.248 * Math.sin(lidAngle) * foldSide + 0.01,
    hinge[2] - 0.248 * Math.cos(lidAngle) * foldSide,
  );
  const tip = tipOnPage(score, ink);
  const home = world(-0.232, 0.008, 0.287 * side);
  const place = world(-0.217, 0.008, 0.34 * side);
  const inkPoint = onPage(tip.u, tip.v, tip.lift + 0.001);
  const atWriting = world(
    -0.21 + tip.v * Math.cos(-0.02) + tip.u * Math.sin(-0.02),
    0.005 + tip.lift,
    -0.015 * foldSide + tip.u * Math.cos(-0.02) - tip.v * Math.sin(-0.02),
  );
  const raised = fraction(pick, 0.4, 1) * (1 - fraction(put, 0, 0.58));
  let nib = mix3(mix3(home, place, fraction(put, 0, 0.58)), atWriting, raised);
  if (sign && t >= sign.start && t <= endOf(sign)) nib = inkPoint;
  nib[1] += 0.078 * arc(raised);
  const penVector = yawed(
    rotation,
    norm(mix3([-0.9, 0, 0.415 * side], [-0.66 + 0.036 * Math.sin(t * 13.1), 0.73, 0.211 * side], raised)),
  );
  const handle = offset(
    nib,
    penVector[0] * 0.051,
    penVector[1] * 0.051 + 0.0145 * (1 - raised),
    penVector[2] * 0.051,
  );
  return {
    rotation,
    origin,
    world,
    onPage,
    open,
    lidAngle,
    hinge,
    coverEdge,
    owner,
    held,
    transferAt,
    pass,
    receive,
    dominant,
    foldSide,
    hand,
    side,
    penHeld: grip > 0.45,
    grip,
    raised,
    nib,
    inkPoint,
    penVector,
    handle,
    ink,
    stowed,
    drawn,
    carried,
    page,
    pitch,
    twist,
    press: world(-0.251, 0.005, -0.091 * side),
    push: onPage(0.041 * (pass?.hand === 'left' ? -1 : 1), -0.105, 0.003),
    catchPoint: onPage(-0.056 * foldSide, 0.102, 0.003),
    folder: world(0.258, 0.025, 0.312 * foldSide),
    fraction,
  };
}
export type TableSample = NonNullable<ReturnType<typeof tableAt>>;

/** Shared pose for the blue form in the stage renderer and keyframe projection. */
export function secondarySheet(q:TableSample){
  const origin=q.world(0.078,0.0035,-0.313*q.foldSide);
  const rotation=q.rotation+0.11;
  const point=(u:number,v:number)=>add3(origin,yawed(rotation,[v,0,u]));
  return {origin,rotation,point};
}

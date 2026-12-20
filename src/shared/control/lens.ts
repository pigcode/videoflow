import { cameraList,projectStagePoint,type CameraPreset, type Stage3DCamera, type Stage3DScene, type Vec3 } from '@shared/staging';
import { add3, castAt, findCue, mix3, ramp, yawed, type TableSample } from '@shared/acting/step';
import { endOf, type Score } from '@shared/acting/types';

export type Take = Stage3DCamera & { name: string; up?: Vec3; officeRange?:number };
export function masterShot(scene: Stage3DScene, q: TableSample | null): Take {
  if (!q) return { ...scene.camera, name: '当前机位' };
  const front = q.rotation + (Math.cos(q.rotation) < 0 ? Math.PI : 0);
  return {
    name: '固定全景',
    pos: add3(q.origin, yawed(front, [0, 0.79, 2.68])),
    target: add3(q.origin, [0, 0.105, 0]),
    fov: 32,
  };
}
// Portrait coverage is a change of lens / dolly, never a crop that relocates actors.
// Use a fixed set of marks so the focal length will not breathe mid-shot.
function frameOffice(cam:CameraPreset,scene:Stage3DScene,aspect:number):CameraPreset{
 if(!scene.space?.visit||aspect>=1.35)return cam;
 const widthGuard = aspect<.8?.875:.928;
 if(cam.id==='walk')return {...cam,fov:Math.max(cam.fov,aspect<.8?53:47)};
 if(cam.id==='host'||cam.id==='visitor')return {...cam,fov:Math.max(45,cam.fov)};
 if(!['wide','pair'].includes(cam.id))return cam;
 const roles=scene.actors.filter(a=>a.kind==='character'&&!a.hidden);
 const marks:Vec3[]=[];
 for(const a of roles){
   const pos=cam.id==='pair'&&a.seatId===scene.space.visit.from?scene.space.route?.at(-1)??a.pos:a.pos;
   marks.push([pos[0],1.33,pos[2]]);
   if(cam.id==='wide'&&a.seatId===scene.space.visit.from&&scene.space.route?.[1])marks.push(scene.space.route[1]);
 }
 const candidate={...cam,pos:[...cam.pos] as Vec3,fov:Math.max(cam.fov,cam.id==='wide'?60:52)};
 const dx=cam.pos[0]-cam.target[0],dz=cam.pos[2]-cam.target[2],len=Math.hypot(dx,dz)||1;
 for(let k=0;k<60;k++){
   if(marks.every(m=>{const p=projectStagePoint(candidate,m,aspect*1000,1000);
      return p.visible&&p.x>=1-widthGuard&&p.x<=widthGuard}))break;
   if(candidate.fov<73)candidate.fov+=1;
   else candidate.pos=add3(candidate.pos,[.13*dx/len,0,.13*dz/len]);
 }
 return candidate
}
export function takeAt(
  scene: Stage3DScene,
  score: Score,
  q: TableSample | null,
  t: number,
  aspect: number,
): Take {
  if (score.cuts.length) {
    const cut = score.cuts.filter((k) => k.start <= t).sort((a, b) => b.start - a.start)[0];
    const fixed = cameraList(scene).find((c) => c.id === cut?.cameraId);
    const cam=fixed&&frameOffice(fixed,scene,aspect);
    if(cam?.id==='walk'&&scene.space?.visit){
      const person=scene.actors.find(a=>a.kind==='character'&&a.seatId===scene.space?.visit?.from);
      if(person){
       const p=castAt(scene,score,person,t).pos;
       const translation:Vec3=[p[0]-cam.target[0],0,p[2]-cam.target[2]];
       return {...cam,name:cut.label||cam.name,pos:add3(cam.pos,translation),target:add3(cam.target,translation),officeRange:Math.min(16,scene.space.floor.survey.length)};
      }
    }
    if (cam) return { ...cam, name: cut.label || cam.name,...(scene.space?{officeRange:['host','visitor'].includes(cam.id)?8:Math.min(30,scene.space.floor.survey.length+2)}:{}) };
  }
  if (!q || score.cuts.length) return { ...scene.camera, name: '场景机位' };
  const side = Math.cos(q.rotation) < 0 ? -1 : 1;
  const shot = (name: string, pos: Vec3, at: Vec3, fov: number): Take => ({
    pos: q.world(pos[0], pos[1], side * pos[2]),
    target: q.world(at[0], at[1], side * at[2]),
    name,
    fov,
  });
  const portrait = aspect < 0.84,
    unit = score.seconds / 16;
  const sign = findCue(score, 'sign'),
    pass = findCue(score, 'pass'),
    file = findCue(score, 'file'),
    close = findCue(score, 'close');
  if (sign && t < sign.start * 0.43)
    return portrait ? shot('双人起幅', [0.54, 1.31, 3.78], [0, 0.164, 0], 53) : masterShot(scene, q);
  if (sign && t < sign.start - 0.28 * unit)
    return shot('低头执笔', [0.58, 0.63, 0.87], [-0.61, 0.31, 0.03], portrait ? 37 : 35);
  if (sign && t < endOf(sign) + 0.18 * unit) {
    const k = ramp(t, sign.start - 0.26 * unit, endOf(sign) + 0.18 * unit);
    const inkAngle = side * q.side;
    const detail = shot(
      '签字特写',
      mix3([-0.298, 0.465, -0.215 * inkAngle], [-0.191, 0.312, -0.311 * inkAngle], k),
      [-0.246, 0.004, (-0.008 + k * 0.032) * inkAngle],
      portrait ? 52 : 48,
    );
    return { ...detail, up: yawed(q.rotation, [1, 0, 0]) };
  }
  if (!pass) return masterShot(scene, q);
  if (t < pass.start + 0.24 * unit)
    return shot('放笔抬眼', [0.51, 0.63, 0.83], [-0.614, 0.36, 0.008], portrait ? 38 : 33);
  if (!file || t < file.start - 0.7 * unit) {
    const follow = q.carried * 0.285 + q.drawn * 0.065;
    return shot(
      '交接 · 连续镜头',
      [-0.205 + follow, 1.21, 0.602],
      [-0.166 + follow, 0.024, 0.037],
      portrait ? 59 : 42,
    );
  }
  if (t < file.start + 0.37 * unit)
    return shot('接表回话', [-0.532, 0.604, 1.08], [0.598, 0.277, 0.035], portrait ? 43 : 42);
  if (close && t < endOf(close) + 0.03 * unit) {
    const k = ramp(t, file.start - 0.25 * unit, endOf(close));
    return shot(
      '收表入夹',
      [0.229, 0.98 - k * 0.064, 0.69],
      [0.23, 0.045, (0.158 + k * 0.174) * side * q.foldSide],
      portrait ? 55 : 53,
    );
  }
  if (t < score.seconds - 0.97 * unit)
    return shot('回看对方', [-0.52, 0.625, 0.89], [0.682, 0.39, -0.025], portrait ? 31 : 29);
  return portrait ? shot('双人落幅', [-0.38, 1.17, 3.81], [0, 0.166, 0], 53) : masterShot(scene, q);
}
